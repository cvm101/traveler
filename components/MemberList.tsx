"use client";

import { useMemo } from "react";
import type { MapMember } from "./Map";

interface Props {
  /** Everyone in `room_members` for this room (includes you). */
  roomMemberIds: string[];
  /** People with a pin on the map (live or last saved position). */
  mapMembers: MapMember[];
  nameByUserId: Record<string, string>;
  onlineUserIds: Set<string>;
  myUserId: string;
}

export default function MemberList({
  roomMemberIds,
  mapMembers,
  nameByUserId,
  onlineUserIds,
  myUserId,
}: Props) {
  const mapByUserId = useMemo(() => {
    const m: Record<string, MapMember> = {};
    for (const x of mapMembers) m[x.userId] = x;
    return m;
  }, [mapMembers]);

  const sortedIds = useMemo(() => {
    const ids =
      roomMemberIds.length > 0
        ? [...roomMemberIds]
        : mapMembers.map((m) => m.userId);
    const uniq = [...new Set(ids)];
    uniq.sort((a, b) => {
      if (a === myUserId) return -1;
      if (b === myUserId) return 1;
      const ao = onlineUserIds.has(a) ? 0 : 1;
      const bo = onlineUserIds.has(b) ? 0 : 1;
      if (ao !== bo) return ao - bo;
      const na = nameByUserId[a] ?? "Friend";
      const nb = nameByUserId[b] ?? "Friend";
      return na.localeCompare(nb);
    });
    return uniq;
  }, [roomMemberIds, mapMembers, myUserId, onlineUserIds, nameByUserId]);

  return (
    <div className="flex flex-col">
      <div className="border-b border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700">
        Members ({sortedIds.length})
      </div>
      <ul className="divide-y divide-slate-100">
        {sortedIds.map((userId) => {
          const online = onlineUserIds.has(userId);
          const onMap = mapByUserId[userId];
          const displayName = nameByUserId[userId] ?? onMap?.displayName ?? "Friend";
          return (
            <li key={userId} className="flex items-center gap-3 px-4 py-2">
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full ${
                  online ? "bg-emerald-500" : "bg-slate-300"
                }`}
                title={online ? "Online" : "Offline"}
              />
              <div className="flex-1">
                <div className="text-sm font-medium text-slate-900">
                  {displayName}
                  {userId === myUserId ? " (you)" : ""}
                </div>
                <div className="text-xs text-slate-500">
                  {onMap ? (
                    <>
                      On map
                      {online &&
                        ` · ${new Date(onMap.updatedAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}`}
                    </>
                  ) : online ? (
                    "Online · no live location yet (allow location in the browser)"
                  ) : (
                    "Offline · no map position"
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
