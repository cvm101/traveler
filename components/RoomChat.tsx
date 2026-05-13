"use client";

import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "@/lib/supabaseClient";
import { logger } from "@/lib/logger";
import type { MessageRow } from "@/lib/types";

interface ChatMessage extends MessageRow {
  /** Optimistic-only flag; not persisted. */
  pending?: boolean;
}

interface ChatProps {
  roomId: string;
  myUserId: string;
  /** map of userId -> displayName (for header in chat bubbles). */
  nameByUserId: Record<string, string>;
}

export default function RoomChat({ roomId, myUserId, nameByUserId }: ChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Initial load + realtime subscription
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    let cancelled = false;
    let channel: RealtimeChannel | null = null;

    (async () => {
      logger.info("chat", "fetch initial messages", { roomId });
      const { data, error } = await supabase
        .from("messages")
        .select("*")
        .eq("room_id", roomId)
        .order("created_at", { ascending: true })
        .limit(200);

      if (error) {
        logger.error("chat", "fetch messages failed", { roomId, error: error.message });
        setErrorMsg(error.message);
      } else if (!cancelled && data) {
        setMessages(data as ChatMessage[]);
      }

      // React Strict Mode (dev) runs cleanup before this async finishes; subscribing then
      // would attach to a channel topic that may already be SUBSCRIBED → Supabase error:
      // "cannot add postgres_changes callbacks ... after subscribe()".
      if (cancelled) return;

      channel = supabase
        .channel(`chat:${roomId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "messages",
            filter: `room_id=eq.${roomId}`,
          },
          (payload) => {
            const row = payload.new as MessageRow;
            setMessages((prev) => {
              // Drop the optimistic placeholder we sent, if any.
              const filtered = prev.filter(
                (m) => !(m.pending && m.user_id === row.user_id && m.body === row.body),
              );
              if (filtered.some((m) => m.id === row.id)) return filtered;
              return [...filtered, row];
            });
          },
        )
        .subscribe((status, err) => {
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            logger.error("chat", "realtime channel issue", { roomId, status, err: err?.message });
          } else {
            logger.info("chat", "realtime channel status", { roomId, status });
          }
        });

      if (cancelled && channel) {
        try {
          supabase.removeChannel(channel);
        } catch (e) {
          logger.warn("chat", "removeChannel after cancelled subscribe", { error: e });
        }
        channel = null;
      }
    })();

    return () => {
      cancelled = true;
      if (channel) {
        try {
          supabase.removeChannel(channel);
        } catch (e) {
          logger.warn("chat", "removeChannel failed", { error: e });
        }
      }
    };
  }, [roomId]);

  // Autoscroll on new messages
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  async function onSend(e: React.FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!body) return;
    setErrorMsg(null);
    setSending(true);

    // Optimistic add
    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const optimistic: ChatMessage = {
      id: tempId,
      room_id: roomId,
      user_id: myUserId,
      body,
      created_at: new Date().toISOString(),
      pending: true,
    };
    setMessages((prev) => [...prev, optimistic]);
    setDraft("");

    try {
      const supabase = getSupabaseBrowserClient();
      const { error } = await supabase
        .from("messages")
        .insert({ room_id: roomId, user_id: myUserId, body });
      if (error) {
        logger.error("chat", "send failed", { roomId, error: error.message });
        setErrorMsg(error.message);
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
      }
    } catch (e) {
      logger.error("chat", "send threw", { error: e });
      setErrorMsg((e as Error)?.message ?? "Failed to send");
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700">
        Chat
      </div>

      <div ref={scrollRef} className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
        {messages.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-400">
            No messages yet. Say hi!
          </div>
        ) : (
          messages.map((m) => {
            const mine = m.user_id === myUserId;
            const name = nameByUserId[m.user_id] ?? "Unknown";
            return (
              <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                <div
                  className={[
                    "max-w-[80%] rounded-2xl px-3 py-1.5 text-sm shadow-sm",
                    mine
                      ? "bg-brand-600 text-white"
                      : "bg-white text-slate-900 ring-1 ring-slate-200",
                    m.pending ? "opacity-60" : "",
                  ].join(" ")}
                >
                  {!mine && (
                    <div className="mb-0.5 text-xs font-semibold text-slate-500">{name}</div>
                  )}
                  <div className="whitespace-pre-wrap break-words">{m.body}</div>
                  <div
                    className={[
                      "mt-0.5 text-[10px]",
                      mine ? "text-brand-100" : "text-slate-400",
                    ].join(" ")}
                  >
                    {new Date(m.created_at).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                    {m.pending ? " • sending..." : ""}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {errorMsg && (
        <div className="border-t border-red-200 bg-red-50 px-4 py-2 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      <form onSubmit={onSend} className="flex gap-2 border-t border-slate-200 p-3">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Message your group..."
          maxLength={2000}
          className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />
        <button
          type="submit"
          disabled={sending || !draft.trim()}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-60"
        >
          Send
        </button>
      </form>
    </div>
  );
}
