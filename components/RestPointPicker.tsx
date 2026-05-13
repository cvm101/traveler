"use client";

import type { RestPoint } from "@/lib/types";

interface Props {
  restPoint: RestPoint | null;
  /** Only the room creator can set or change the destination. */
  canEdit: boolean;
  picking: boolean;
  onTogglePick: () => void;
  onClear: () => void;
  busy?: boolean;
}

/**
 * UI for the shared trip destination (stored as `rooms.rest_point`).
 * Map click handling lives in the parent Map when `picking` is true.
 */
export default function RestPointPicker({
  restPoint,
  canEdit,
  picking,
  onTogglePick,
  onClear,
  busy,
}: Props) {
  return (
    <div className="border-b border-slate-200 bg-white px-4 py-3">
      <div className="mb-2 text-sm font-semibold text-slate-700">Destination</div>
      <p className="mb-2 text-xs text-slate-500">
        Everyone in the room sees this on the map. Live pins show each person&apos;s current
        location.
      </p>

      {restPoint ? (
        <div className="mb-2 rounded-lg bg-emerald-50 p-2 text-xs text-emerald-900 ring-1 ring-emerald-200">
          <div className="font-medium">Set</div>
          {restPoint.label && <div className="mb-1 text-emerald-800">{restPoint.label}</div>}
          <div className="font-mono">
            {restPoint.lat.toFixed(5)}, {restPoint.lng.toFixed(5)}
          </div>
        </div>
      ) : (
        <div className="mb-2 text-xs text-slate-500">
          {canEdit ? "No destination yet — set one on the map." : "The host has not set a destination yet."}
        </div>
      )}

      {canEdit ? (
        <>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onTogglePick}
              disabled={busy}
              className={[
                "flex-1 rounded-lg px-3 py-1.5 text-sm font-medium transition",
                picking
                  ? "bg-amber-500 text-white hover:bg-amber-600"
                  : "bg-emerald-600 text-white hover:bg-emerald-700",
                busy ? "opacity-60" : "",
              ].join(" ")}
            >
              {picking ? "Tap on map..." : restPoint ? "Move destination" : "Set on map"}
            </button>
            {restPoint && (
              <button
                type="button"
                onClick={onClear}
                disabled={busy}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                Clear
              </button>
            )}
          </div>

          {picking && (
            <div className="mt-2 text-xs text-amber-700">
              Tap the map where the group should meet. Tap the button again to cancel.
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
