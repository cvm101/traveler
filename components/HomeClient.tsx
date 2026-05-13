"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabaseClient";
import { logger } from "@/lib/logger";
import { generateRoomCode, normaliseRoomCode } from "@/lib/roomCode";

interface Me {
  userId: string;
  email: string | null;
  displayName: string;
}

export default function HomeClient() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const [roomName, setRoomName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  /** Optional GPS point saved as the room's shared destination when the room is created. */
  const [createDestination, setCreateDestination] = useState<{
    lat: number;
    lng: number;
    label: string;
  } | null>(null);
  const [locatingDest, setLocatingDest] = useState(false);
  const [busyCreate, setBusyCreate] = useState(false);
  const [busyJoin, setBusyJoin] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const supabase = getSupabaseBrowserClient();
        const { data: u, error: uErr } = await supabase.auth.getUser();
        if (uErr || !u.user) {
          logger.warn("home", "no user, redirecting to login", { error: uErr?.message });
          router.replace("/login");
          return;
        }

        const { data: profile, error: pErr } = await supabase
          .from("profiles")
          .select("display_name")
          .eq("id", u.user.id)
          .maybeSingle();

        if (pErr) logger.error("home", "fetch profile failed", { error: pErr.message });

        if (cancelled) return;
        setMe({
          userId: u.user.id,
          email: u.user.email ?? null,
          displayName:
            profile?.display_name ??
            (u.user.email?.split("@")[0] ?? "Friend"),
        });
      } catch (e) {
        logger.error("home", "init threw", { error: e });
        setErrorMsg((e as Error)?.message ?? "Failed to load");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  function onUseMyLocationAsDestination() {
    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      setErrorMsg("Location is not available in this browser.");
      return;
    }
    setErrorMsg(null);
    setLocatingDest(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCreateDestination({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          label: "Trip destination",
        });
        setLocatingDest(false);
      },
      () => {
        setErrorMsg("Could not read your location. You can set the destination on the map after creating the room.");
        setLocatingDest(false);
      },
      { enableHighAccuracy: false, maximumAge: 120_000, timeout: 20_000 },
    );
  }

  async function onCreateRoom(e: React.FormEvent) {
    e.preventDefault();
    if (!me) return;
    setErrorMsg(null);
    setBusyCreate(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const name = roomName.trim() || "Untitled trip";

      // Try a few codes in case of an unlikely collision.
      let createdRoomId: string | null = null;
      let lastErr: string | null = null;
      for (let attempt = 0; attempt < 5 && !createdRoomId; attempt++) {
        const code = generateRoomCode(6);
        logger.info("home", "createRoom attempt", { attempt, code, name });
        const insertRow: {
          code: string;
          name: string;
          owner_id: string;
          rest_point?: { lat: number; lng: number; label: string };
        } = { code, name, owner_id: me.userId };
        if (createDestination) {
          insertRow.rest_point = createDestination;
        }

        const { data, error } = await supabase
          .from("rooms")
          .insert(insertRow)
          .select("id, code")
          .single();
        if (error) {
          lastErr = error.message;
          logger.warn("home", "createRoom insert failed", { attempt, error: error.message });
          // 23505 is unique_violation -- retry with a new code
          if (!error.message.toLowerCase().includes("duplicate")) break;
          continue;
        }
        createdRoomId = data.id;
        setCreateDestination(null);

        const { error: memErr } = await supabase
          .from("room_members")
          .insert({ room_id: data.id, user_id: me.userId });
        if (memErr && !memErr.message.toLowerCase().includes("duplicate")) {
          logger.error("home", "createRoom membership insert failed", { error: memErr.message });
          setErrorMsg(memErr.message);
          return;
        }
      }

      if (!createdRoomId) {
        logger.error("home", "createRoom exhausted retries", { lastErr });
        setErrorMsg(lastErr ?? "Could not create room. Try again.");
        return;
      }
      router.push(`/room/${createdRoomId}`);
    } catch (e) {
      logger.error("home", "createRoom threw", { error: e });
      setErrorMsg((e as Error)?.message ?? "Failed to create room");
    } finally {
      setBusyCreate(false);
    }
  }

  async function onJoinRoom(e: React.FormEvent) {
    e.preventDefault();
    if (!me) return;
    setErrorMsg(null);
    setBusyJoin(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const code = normaliseRoomCode(joinCode);
      if (code.length < 4) {
        setErrorMsg("Please enter a valid room code.");
        return;
      }
      logger.info("home", "joinRoom lookup", { code });

      const { data: lookupRows, error } = await supabase.rpc("lookup_room_by_code", {
        p_code: code,
      });

      if (error) {
        logger.error("home", "joinRoom lookup failed", { code, error: error.message });
        setErrorMsg(error.message);
        return;
      }
      const room = Array.isArray(lookupRows) ? lookupRows[0] : lookupRows;
      if (!room?.id) {
        setErrorMsg("No room with that code.");
        return;
      }

      const { error: memErr } = await supabase
        .from("room_members")
        .insert({ room_id: room.id, user_id: me.userId });

      if (memErr && !memErr.message.toLowerCase().includes("duplicate")) {
        logger.error("home", "joinRoom membership insert failed", { error: memErr.message });
        setErrorMsg(memErr.message);
        return;
      }

      logger.info("home", "joinRoom ok", { roomId: room.id, code });
      router.push(`/room/${room.id}`);
    } catch (e) {
      logger.error("home", "joinRoom threw", { error: e });
      setErrorMsg((e as Error)?.message ?? "Failed to join room");
    } finally {
      setBusyJoin(false);
    }
  }

  async function onLogout() {
    try {
      const supabase = getSupabaseBrowserClient();
      logger.info("home", "signOut");
      await supabase.auth.signOut();
      router.replace("/login");
      router.refresh();
    } catch (e) {
      logger.error("home", "signOut threw", { error: e });
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-slate-500">Loading...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-brand-50 to-slate-100">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
        <h1 className="text-xl font-bold text-slate-900">Travel with Friends</h1>
        <div className="flex items-center gap-3 text-sm">
          <span className="text-slate-600">
            Signed in as <span className="font-medium text-slate-900">{me?.displayName}</span>
          </span>
          <button
            onClick={onLogout}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-slate-700 hover:bg-slate-50"
          >
            Log out
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl p-6">
        {errorMsg && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            {errorMsg}
          </div>
        )}

        <div className="grid gap-6 md:grid-cols-2">
          {/* Create */}
          <form
            onSubmit={onCreateRoom}
            className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200"
          >
            <h2 className="mb-1 text-lg font-semibold text-slate-900">Create a room</h2>
            <p className="mb-4 text-sm text-slate-600">
              You&apos;re the host: set a destination for the group, then share the 6-character code.
              Everyone sees live locations on the map.
            </p>
            <label htmlFor="room_name" className="mb-1 block text-sm font-medium text-slate-700">
              Trip name
            </label>
            <input
              id="room_name"
              type="text"
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              placeholder="Weekend in Goa"
              maxLength={80}
              className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />
            <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="mb-2 text-xs font-medium text-slate-700">Destination (optional)</div>
              {createDestination ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
                  <span className="font-mono">
                    {createDestination.lat.toFixed(4)}, {createDestination.lng.toFixed(4)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCreateDestination(null)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-700 hover:bg-slate-100"
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={onUseMyLocationAsDestination}
                  disabled={locatingDest || busyCreate}
                  className="w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-60"
                >
                  {locatingDest ? "Getting location…" : "Use my current location as destination"}
                </button>
              )}
              <p className="mt-2 text-[11px] leading-snug text-slate-500">
                You can also set or move the destination on the map after the room opens.
              </p>
            </div>
            <button
              type="submit"
              disabled={busyCreate}
              className="w-full rounded-lg bg-brand-600 px-4 py-2.5 font-medium text-white hover:bg-brand-700 disabled:opacity-60"
            >
              {busyCreate ? "Creating..." : "Create room"}
            </button>
          </form>

          {/* Join */}
          <form
            onSubmit={onJoinRoom}
            className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200"
          >
            <h2 className="mb-1 text-lg font-semibold text-slate-900">Join a room</h2>
            <p className="mb-4 text-sm text-slate-600">
              Got a code from a friend? Enter it below.
            </p>
            <label htmlFor="room_code" className="mb-1 block text-sm font-medium text-slate-700">
              Room code
            </label>
            <input
              id="room_code"
              type="text"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="K7QXB2"
              maxLength={12}
              className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase tracking-widest outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />
            <button
              type="submit"
              disabled={busyJoin}
              className="w-full rounded-lg bg-slate-900 px-4 py-2.5 font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {busyJoin ? "Joining..." : "Join room"}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
