"use client";

import { useEffect, useMemo, useRef } from "react";
import { MapContainer, TileLayer, Marker, Popup, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import type { LatLngTuple } from "leaflet";
import type { RestPoint } from "@/lib/types";

export interface MapMember {
  userId: string;
  displayName: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  isMe: boolean;
  updatedAt: number;
}

export interface MapProps {
  members: MapMember[];
  restPoint: RestPoint | null;
  pickingRestPoint: boolean;
  onPickRestPoint: (lat: number, lng: number) => void;
}

// Reasonable default if no fix is available yet (centre of the world).
const DEFAULT_CENTER: LatLngTuple = [20, 0];
const DEFAULT_ZOOM = 2;

/** SVG-based divIcon: avoids the broken default marker asset issue in bundlers. */
function makePinIcon(color: string, label: string, isMe = false): L.DivIcon {
  const ring = isMe ? "stroke=\"#1d4ed8\" stroke-width=\"3\"" : "stroke=\"white\" stroke-width=\"2\"";
  const html = `
    <div style="position:relative; transform: translate(-50%, -100%);">
      <svg width="36" height="48" viewBox="0 0 36 48" xmlns="http://www.w3.org/2000/svg">
        <path d="M18 0C8 0 0 8 0 18c0 13 18 30 18 30s18-17 18-30C36 8 28 0 18 0z"
              fill="${color}" ${ring}/>
        <circle cx="18" cy="18" r="6" fill="white"/>
      </svg>
      <div style="
        position:absolute; left:50%; top:-6px; transform: translateX(-50%);
        background: rgba(15,23,42,0.85); color:white; font:600 11px system-ui;
        padding: 2px 6px; border-radius: 6px; white-space: nowrap;
        pointer-events: none;
      ">${escapeHtml(label)}</div>
    </div>
  `;
  return L.divIcon({
    className: "tw-pin",
    html,
    iconSize: [36, 48],
    iconAnchor: [18, 48],
    popupAnchor: [0, -42],
  });
}

function makeRestIcon(): L.DivIcon {
  const html = `
    <div style="transform: translate(-50%, -100%);">
      <svg width="40" height="48" viewBox="0 0 40 48" xmlns="http://www.w3.org/2000/svg">
        <path d="M20 0C9 0 0 9 0 20c0 14 20 28 20 28s20-14 20-28C40 9 31 0 20 0z"
              fill="#10b981" stroke="white" stroke-width="2"/>
        <text x="20" y="26" text-anchor="middle" font-family="system-ui" font-size="18" font-weight="700" fill="white">D</text>
      </svg>
    </div>
  `;
  return L.divIcon({
    className: "tw-rest",
    html,
    iconSize: [40, 48],
    iconAnchor: [20, 48],
    popupAnchor: [0, -42],
  });
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" :
    c === "<" ? "&lt;" :
    c === ">" ? "&gt;" :
    c === "\"" ? "&quot;" : "&#39;"
  );
}

/** Deterministic-ish HSL colour from userId so each member has a stable colour. */
function colourForUser(userId: string): string {
  let h = 0;
  for (let i = 0; i < userId.length; i++) h = (h * 31 + userId.charCodeAt(i)) | 0;
  const hue = ((h % 360) + 360) % 360;
  return `hsl(${hue} 75% 45%)`;
}

/** Auto-fit on first data, then never again unless members go from 0 to >0. */
function FitOnFirst({ members, restPoint }: { members: MapMember[]; restPoint: RestPoint | null }) {
  const map = useMap();
  const fittedRef = useRef(false);

  useEffect(() => {
    if (fittedRef.current) return;
    const points: LatLngTuple[] = members.map((m) => [m.lat, m.lng]);
    if (restPoint) points.push([restPoint.lat, restPoint.lng]);
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView(points[0], 14, { animate: false });
    } else {
      map.fitBounds(points, { padding: [40, 40], animate: false });
    }
    fittedRef.current = true;
  }, [members, restPoint, map]);

  return null;
}

function ClickPicker({
  enabled,
  onPick,
}: {
  enabled: boolean;
  onPick: (lat: number, lng: number) => void;
}) {
  useMapEvents({
    click(e) {
      if (!enabled) return;
      onPick(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}

export default function Map({ members, restPoint, pickingRestPoint, onPickRestPoint }: MapProps) {
  const memberIcons = useMemo(() => {
    const out: Record<string, L.DivIcon> = {};
    for (const m of members) {
      out[m.userId] = makePinIcon(colourForUser(m.userId), m.displayName, m.isMe);
    }
    return out;
  }, [members]);

  const restIcon = useMemo(() => makeRestIcon(), []);

  const me = members.find((m) => m.isMe);
  const initialCenter: LatLngTuple = me
    ? [me.lat, me.lng]
    : restPoint
      ? [restPoint.lat, restPoint.lng]
      : members[0]
        ? [members[0].lat, members[0].lng]
        : DEFAULT_CENTER;
  const initialZoom = me || restPoint || members[0] ? 14 : DEFAULT_ZOOM;

  return (
    <MapContainer
      center={initialCenter}
      zoom={initialZoom}
      scrollWheelZoom
      style={{ width: "100%", height: "100%", cursor: pickingRestPoint ? "crosshair" : "" }}
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        maxZoom={19}
      />

      <FitOnFirst members={members} restPoint={restPoint} />
      <ClickPicker enabled={pickingRestPoint} onPick={onPickRestPoint} />

      {members.map((m) => {
        const icon = memberIcons[m.userId];
        if (!icon) return null;
        return (
          <Marker key={m.userId} position={[m.lat, m.lng]} icon={icon}>
            <Popup>
              <div className="text-sm">
                <div className="font-semibold">
                  {m.displayName}
                  {m.isMe ? " (you)" : ""}
                </div>
                {m.accuracy != null && (
                  <div className="text-slate-500">~{Math.round(m.accuracy)}m accuracy</div>
                )}
                <div className="text-slate-400">
                  Updated {new Date(m.updatedAt).toLocaleTimeString()}
                </div>
              </div>
            </Popup>
          </Marker>
        );
      })}

      {restPoint && (
        <Marker position={[restPoint.lat, restPoint.lng]} icon={restIcon}>
          <Popup>
            <div className="text-sm">
              <div className="font-semibold text-emerald-700">Destination</div>
              {restPoint.label && <div className="text-slate-600">{restPoint.label}</div>}
            </div>
          </Popup>
        </Marker>
      )}
    </MapContainer>
  );
}
