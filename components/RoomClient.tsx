"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import type { RealtimeChannel } from "@supabase/supabase-js";

import { getSupabaseBrowserClient } from "@/lib/supabaseClient";
import { logger } from "@/lib/logger";
import { startWatching, type WatchHandle } from "@/lib/geolocation";
import type { LocBroadcast, LocationRow, RestPoint, Room } from "@/lib/types";
import type { MapMember } from "./Map";

import RoomChat from "./RoomChat";
import MemberList from "./MemberList";
import RestPointPicker from "./RestPointPicker";

// Map must be client-only (Leaflet touches window).
const Map = dynamic(() => import("./Map"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center bg-slate-100 text-sm text-slate-500">
      Loading map...
    </div>
  ),
});

// How often to broadcast a fresh location to peers (ms).
const BROADCAST_INTERVAL_MS = 3_000;
// How often to upsert latest position into the locations table (ms).
// Cheaper than every tick; just enough to survive page reloads.
const DB_UPSERT_INTERVAL_MS = 15_000;

interface Me {
  userId: string;
  email: string | null;
  displayName: string;
}

interface PresenceMeta {
  userId: string;
  displayName: string;
}

export default function RoomClient({ roomId }: { roomId: string }) {
  const router = useRouter();

  const [me, setMe] = useState<Me | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [geoBlocked, setGeoBlocked] = useState<string | null>(null);
  const [membersById, setMembersById] = useState<Record<string, MapMember>>({});
  const [nameByUserId, setNameByUserId] = useState<Record<string, string>>({});
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());
  /** All `room_members` user ids (sidebar); map pins may be fewer until GPS works. */
  const [roomMemberIds, setRoomMemberIds] = useState<string[]>([]);
  const [pickingRestPoint, setPickingRestPoint] = useState(false);
  const [restPointBusy, setRestPointBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const watchRef = useRef<WatchHandle | null>(null);
  const lastFixRef = useRef<{ lat: number; lng: number; accuracy: number | null; ts: number } | null>(null);
  const broadcastTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const dbUpsertTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /* ----------------------------- Bootstrap ------------------------------ */

  useEffect(() => {
    let cancelled = false;
    setRoomMemberIds([]);
    (async () => {
      try {
        const supabase = getSupabaseBrowserClient();

        const { data: u, error: uErr } = await supabase.auth.getUser();
        if (uErr || !u.user) {
          logger.warn("room", "no user, redirect to login", { error: uErr?.message });
          router.replace("/login");
          return;
        }

        const { data: profile, error: pErr } = await supabase
          .from("profiles")
          .select("display_name")
          .eq("id", u.user.id)
          .maybeSingle();
        if (pErr) logger.error("room", "fetch own profile failed", { error: pErr.message });

        const meResolved: Me = {
          userId: u.user.id,
          email: u.user.email ?? null,
          displayName: profile?.display_name ?? u.user.email?.split("@")[0] ?? "Friend",
        };
        if (cancelled) return;
        setMe(meResolved);

        // Fetch room (RLS ensures we are a member or owner)
        const { data: rm, error: rErr } = await supabase
          .from("rooms")
          .select("*")
          .eq("id", roomId)
          .maybeSingle();
        if (rErr) {
          logger.error("room", "fetch room failed", { roomId, error: rErr.message });
          setErrorMsg(rErr.message);
          return;
        }
        if (!rm) {
          logger.warn("room", "room not found or not accessible", { roomId });
          setErrorMsg("Room not found, or you are not a member of it.");
          return;
        }
        if (!cancelled) setRoom(rm as Room);

        // Fetch members + their profiles for display names
        const { data: mems, error: mErr } = await supabase
          .from("room_members")
          .select("user_id")
          .eq("room_id", roomId);
        if (mErr) {
          logger.error("room", "fetch members failed", { error: mErr.message });
        }
        const memberIds = (mems ?? []).map((m) => m.user_id);
        if (!cancelled) setRoomMemberIds(memberIds);

        if (memberIds.length > 0) {
          const { data: profs, error: profErr } = await supabase
            .from("profiles")
            .select("id, display_name")
            .in("id", memberIds);
          if (profErr) logger.error("room", "fetch member profiles failed", { error: profErr.message });

          const nameMap: Record<string, string> = {};
          for (const p of profs ?? []) nameMap[p.id] = p.display_name;
          if (!cancelled) setNameByUserId(nameMap);
        }

        // Hydrate any persisted last-known positions
        const { data: locs, error: lErr } = await supabase
          .from("locations")
          .select("*")
          .eq("room_id", roomId);
        if (lErr) {
          logger.error("room", "fetch locations failed", { error: lErr.message });
        } else if (locs && !cancelled) {
          setMembersById((prev) => {
            const next = { ...prev };
            for (const l of locs as LocationRow[]) {
              next[l.user_id] = {
                userId: l.user_id,
                displayName: "", // filled after we have name map
                lat: l.lat,
                lng: l.lng,
                accuracy: l.accuracy,
                isMe: l.user_id === meResolved.userId,
                updatedAt: new Date(l.updated_at).getTime(),
              };
            }
            return next;
          });
        }
      } catch (e) {
        logger.error("room", "init threw", { error: e });
        setErrorMsg((e as Error)?.message ?? "Failed to load room");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [roomId, router]);

  /* ------------------- Realtime: presence + loc + rest ------------------ */

  useEffect(() => {
    if (!me || !room) return;
    const supabase = getSupabaseBrowserClient();

    const channel = supabase.channel(`room:${room.id}`, {
      config: {
        presence: { key: me.userId },
        broadcast: { self: false },
      },
    });

    channel
      .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState() as Record<string, PresenceMeta[]>;
        const online = new Set<string>();
        const nameUpdates: Record<string, string> = {};
        for (const userId of Object.keys(state)) {
          online.add(userId);
          const meta = state[userId]?.[0];
          if (meta?.displayName) nameUpdates[userId] = meta.displayName;
        }
        setOnlineUserIds(online);
        if (Object.keys(nameUpdates).length) {
          setNameByUserId((prev) => ({ ...prev, ...nameUpdates }));
        }
      })
      .on("broadcast", { event: "loc" }, (payload) => {
        const data = payload.payload as LocBroadcast;
        if (!data?.userId) return;
        setMembersById((prev) => ({
          ...prev,
          [data.userId]: {
            userId: data.userId,
            displayName: data.displayName ?? prev[data.userId]?.displayName ?? "",
            lat: data.lat,
            lng: data.lng,
            accuracy: data.accuracy,
            isMe: data.userId === me.userId,
            updatedAt: data.ts,
          },
        }));
        if (data.displayName) {
          setNameByUserId((prev) =>
            prev[data.userId] === data.displayName ? prev : { ...prev, [data.userId]: data.displayName },
          );
        }
      })
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "rooms", filter: `id=eq.${room.id}` },
        (payload) => {
          const next = payload.new as Room;
          setRoom((prev) => (prev ? { ...prev, ...next } : next));
        },
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "room_members", filter: `room_id=eq.${room.id}` },
        async (payload) => {
          const newRow = payload.new as { user_id: string };
          setRoomMemberIds((prev) =>
            prev.includes(newRow.user_id) ? prev : [...prev, newRow.user_id],
          );
          // Pull their profile so we have a display name to show.
          try {
            const { data, error } = await supabase
              .from("profiles")
              .select("id, display_name")
              .eq("id", newRow.user_id)
              .maybeSingle();
            if (error) {
              logger.error("room", "fetch new member profile failed", { error: error.message });
              return;
            }
            if (data?.display_name) {
              setNameByUserId((prev) => ({ ...prev, [data.id]: data.display_name }));
            }
          } catch (e) {
            logger.error("room", "fetch new member profile threw", { error: e });
          }
        },
      )
      .subscribe(async (status, err) => {
        logger.info("room", "realtime status", { status, err: err?.message });
        if (status === "SUBSCRIBED") {
          try {
            await channel.track({
              userId: me.userId,
              displayName: me.displayName,
              joinedAt: Date.now(),
            } satisfies PresenceMeta & { joinedAt: number });
          } catch (e) {
            logger.error("room", "presence track failed", { error: e });
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          logger.error("room", "realtime channel issue", { status, err: err?.message });
        }
      });

    channelRef.current = channel;

    return () => {
      try {
        supabase.removeChannel(channel);
      } catch (e) {
        logger.warn("room", "removeChannel failed", { error: e });
      }
      channelRef.current = null;
    };
  }, [me, room]);

  /* ----------------------- Geolocation + broadcast ---------------------- */

  useEffect(() => {
    if (!me || !room) return;

    const handle = startWatching(
      (tick) => {
        lastFixRef.current = { lat: tick.lat, lng: tick.lng, accuracy: tick.accuracy, ts: tick.ts };
        // Reflect own pin instantly on the local map.
        setMembersById((prev) => ({
          ...prev,
          [me.userId]: {
            userId: me.userId,
            displayName: me.displayName,
            lat: tick.lat,
            lng: tick.lng,
            accuracy: tick.accuracy,
            isMe: true,
            updatedAt: tick.ts,
          },
        }));
        setGeoBlocked(null);
      },
      (err) => {
        logger.error("room", "geolocation error", { reason: err.reason, message: err.message });
        setGeoBlocked(
          err.reason === "permission_denied"
            ? "Location permission denied. Enable it in your browser to share your location."
            : err.message,
        );
      },
    );
    watchRef.current = handle;

    // Periodic broadcast (only when we have a fix and a channel)
    broadcastTimerRef.current = setInterval(() => {
      const fix = lastFixRef.current;
      const ch = channelRef.current;
      if (!fix || !ch) return;
      void Promise.resolve(
        ch.send({
          type: "broadcast",
          event: "loc",
          payload: {
            userId: me.userId,
            displayName: me.displayName,
            lat: fix.lat,
            lng: fix.lng,
            accuracy: fix.accuracy,
            ts: fix.ts,
          } satisfies LocBroadcast,
        }),
      ).catch((e: unknown) => logger.error("room", "broadcast send failed", { error: e }));
    }, BROADCAST_INTERVAL_MS);

    // Periodic DB upsert (so a reload still sees last-known positions)
    dbUpsertTimerRef.current = setInterval(async () => {
      const fix = lastFixRef.current;
      if (!fix) return;
      try {
        const supabase = getSupabaseBrowserClient();
        const { error } = await supabase
          .from("locations")
          .upsert(
            {
              room_id: room.id,
              user_id: me.userId,
              lat: fix.lat,
              lng: fix.lng,
              accuracy: fix.accuracy ?? null,
              updated_at: new Date(fix.ts).toISOString(),
            },
            { onConflict: "room_id,user_id" },
          );
        if (error) logger.error("room", "locations upsert failed", { error: error.message });
      } catch (e) {
        logger.error("room", "locations upsert threw", { error: e });
      }
    }, DB_UPSERT_INTERVAL_MS);

    return () => {
      handle.stop();
      watchRef.current = null;
      if (broadcastTimerRef.current) clearInterval(broadcastTimerRef.current);
      if (dbUpsertTimerRef.current) clearInterval(dbUpsertTimerRef.current);
      broadcastTimerRef.current = null;
      dbUpsertTimerRef.current = null;
    };
  }, [me, room]);

  /* ------------------------------ Actions ------------------------------- */

  const onPickRestPoint = useCallback(
    async (lat: number, lng: number) => {
      if (!room || !me || me.userId !== room.owner_id) return;
      setPickingRestPoint(false);
      setRestPointBusy(true);
      const next: RestPoint = { lat, lng };
      // Optimistic local update
      setRoom((prev) => (prev ? { ...prev, rest_point: next } : prev));
      try {
        const supabase = getSupabaseBrowserClient();
        const { error } = await supabase
          .from("rooms")
          .update({ rest_point: next })
          .eq("id", room.id);
        if (error) {
          logger.error("room", "set rest_point failed", { error: error.message });
          setErrorMsg(error.message);
        } else {
          logger.info("room", "rest_point set", { roomId: room.id, lat, lng });
        }
      } catch (e) {
        logger.error("room", "set rest_point threw", { error: e });
      } finally {
        setRestPointBusy(false);
      }
    },
    [room, me],
  );

  const onClearRestPoint = useCallback(async () => {
    if (!room || !me || me.userId !== room.owner_id) return;
    setRestPointBusy(true);
    setRoom((prev) => (prev ? { ...prev, rest_point: null } : prev));
    try {
      const supabase = getSupabaseBrowserClient();
      const { error } = await supabase
        .from("rooms")
        .update({ rest_point: null })
        .eq("id", room.id);
      if (error) {
        logger.error("room", "clear rest_point failed", { error: error.message });
        setErrorMsg(error.message);
      }
    } catch (e) {
      logger.error("room", "clear rest_point threw", { error: e });
    } finally {
      setRestPointBusy(false);
    }
  }, [room, me]);

  const onCopyCode = useCallback(async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      logger.warn("room", "clipboard copy failed", { error: e });
    }
  }, [room]);

  const onLeaveRoom = useCallback(async () => {
    if (!me || !room) return;
    if (!confirm("Leave this room?")) return;
    setLeaving(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { error } = await supabase
        .from("room_members")
        .delete()
        .eq("room_id", room.id)
        .eq("user_id", me.userId);
      if (error) {
        logger.error("room", "leave failed", { error: error.message });
        setErrorMsg(error.message);
        setLeaving(false);
        return;
      }
      logger.info("room", "left room", { roomId: room.id });
      router.push("/");
    } catch (e) {
      logger.error("room", "leave threw", { error: e });
      setLeaving(false);
    }
  }, [me, room, router]);

  /* ------------------------------ Derived ------------------------------- */

  const members: MapMember[] = useMemo(() => {
    return Object.values(membersById).map((m) => ({
      ...m,
      displayName: nameByUserId[m.userId] ?? m.displayName ?? "Friend",
    }));
  }, [membersById, nameByUserId]);

  const isRoomOwner = useMemo(
    () => !!(room && me && me.userId === room.owner_id),
    [room, me],
  );

  useEffect(() => {
    if (!isRoomOwner) setPickingRestPoint(false);
  }, [isRoomOwner]);

  /* -------------------------------- UI ---------------------------------- */

  if (errorMsg && !room) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="max-w-md rounded-lg border border-red-200 bg-red-50 p-6 text-red-900 shadow">
          <h1 className="mb-2 text-lg font-semibold">Couldn&apos;t open room</h1>
          <p className="mb-4 text-sm">{errorMsg}</p>
          <button
            onClick={() => router.push("/")}
            className="rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700"
          >
            Back to home
          </button>
        </div>
      </div>
    );
  }

  if (!me || !room) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-slate-500">Loading room...</div>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col bg-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
        <div className="min-w-0">
          <div className="truncate text-base font-semibold text-slate-900">{room.name}</div>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span>Code:</span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-sm tracking-widest text-slate-800">
              {room.code}
            </span>
            <button
              type="button"
              onClick={onCopyCode}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-50"
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => router.push("/")}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
          >
            Home
          </button>
          <button
            type="button"
            onClick={onLeaveRoom}
            disabled={leaving}
            className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-60"
          >
            {leaving ? "Leaving..." : "Leave room"}
          </button>
        </div>
      </header>

      {geoBlocked && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          {geoBlocked}
        </div>
      )}
      {errorMsg && (
        <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-900">
          {errorMsg}
        </div>
      )}

      <div className="flex flex-1 flex-col overflow-hidden md:flex-row">
        <div className="relative flex-1">
          <Map
            members={members}
            restPoint={room.rest_point}
            pickingRestPoint={isRoomOwner && pickingRestPoint}
            onPickRestPoint={onPickRestPoint}
          />
        </div>

        <aside className="flex h-72 w-full flex-col border-t border-slate-200 bg-white md:h-auto md:w-96 md:border-l md:border-t-0">
          <RestPointPicker
            restPoint={room.rest_point}
            canEdit={isRoomOwner}
            picking={pickingRestPoint}
            onTogglePick={() => setPickingRestPoint((p) => !p)}
            onClear={onClearRestPoint}
            busy={restPointBusy}
          />
          <div className="border-b border-slate-200">
            <MemberList
              roomMemberIds={roomMemberIds}
              mapMembers={members}
              nameByUserId={nameByUserId}
              onlineUserIds={onlineUserIds}
              myUserId={me.userId}
            />
          </div>
          <div className="min-h-0 flex-1">
            <RoomChat roomId={room.id} myUserId={me.userId} nameByUserId={nameByUserId} />
          </div>
        </aside>
      </div>
    </div>
  );
}
