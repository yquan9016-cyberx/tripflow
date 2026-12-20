"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { MapPin } from "lucide-react";

import type {
  UiDirectionMode,
  UiDirections,
  UiItem,
  UiOrigin,
} from "@/components/trip/types";
import {
  CATEGORY_LABEL,
  formatLocalTime,
  TRANSIT_LABEL,
} from "@/components/trip/utils";
import { useTripTimeZone } from "@/components/trip/trip-time-zone";
import { cn } from "@/lib/utils";

const WIDTH = 720;
const HEIGHT = 520;
const PADDING = 58;

const MAP_PROVIDER = process.env.NEXT_PUBLIC_MAP_PROVIDER ?? "mock";
const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN ?? "";

const MapboxTripMap = dynamic(
  () =>
    import("@/components/trip/mapbox-map").then((mod) => mod.MapboxTripMap),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-[340px] w-full items-center justify-center bg-slate-50 text-xs text-slate-500 sm:h-[420px]">
        正在加载 Mapbox 地图…
      </div>
    ),
  },
);

export interface MapLeg {
  index: number;
  mode: UiDirectionMode;
  coordinates: [number, number][];
  segments?: { mode: UiDirectionMode; coordinates: [number, number][] }[];
  durationMin: number;
  distanceMeters: number;
  summary: string;
}

const directionCache = new Map<string, UiDirections>();

function toDirectionMode(mode: string): UiDirectionMode {
  if (mode === "WALK") return "WALK";
  if (mode === "TRANSIT") return "TRANSIT";
  return "DRIVING";
}

function cacheKey(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  destination: string,
) {
  return `${from.lat.toFixed(5)},${from.lng.toFixed(5)}|${to.lat.toFixed(5)},${to.lng.toFixed(5)}|${destination}`;
}

type Projected = UiItem & { x: number; y: number };

function project(
  items: UiItem[],
  origin: UiOrigin | null,
): { projected: Projected[]; originPoint: { x: number; y: number } | null } {
  const points = [
    ...(origin ? [{ lat: origin.lat, lng: origin.lng }] : []),
    ...items.map((item) => ({ lat: item.node.lat, lng: item.node.lng })),
  ];
  if (points.length === 0) return { projected: [], originPoint: null };

  const lats = points.map((point) => point.lat);
  const lngs = points.map((point) => point.lng);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const spanLat = maxLat - minLat || 0.01;
  const spanLng = maxLng - minLng || 0.01;

  const toXY = (point: { lat: number; lng: number }) => ({
    x: PADDING + ((point.lng - minLng) / spanLng) * (WIDTH - PADDING * 2),
    y: PADDING + ((maxLat - point.lat) / spanLat) * (HEIGHT - PADDING * 2),
  });

  return {
    projected: items.map((item) => ({
      ...item,
      ...toXY({ lat: item.node.lat, lng: item.node.lng }),
    })),
    originPoint: origin ? toXY({ lat: origin.lat, lng: origin.lng }) : null,
  };
}

export function TripMap({
  items,
  origin,
  center,
  focusedLegIndex,
  selectedId,
  onSelect,
  dayLabel,
  destination,
}: {
  items: UiItem[];
  origin: UiOrigin | null;
  center?: { lat: number; lng: number } | null;
  focusedLegIndex: number | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  dayLabel: string;
  destination: string;
}) {
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [mapboxFailed, setMapboxFailed] = useState(false);
  const [mapboxError, setMapboxError] = useState<string | null>(null);
  const [legs, setLegs] = useState<MapLeg[]>([]);
  const useMapbox =
    MAP_PROVIDER === "mapbox" &&
    MAPBOX_TOKEN.trim().length > 0 &&
    !mapboxFailed;
  const { projected, originPoint } = useMemo(
    () => project(items, origin),
    [items, origin],
  );

  // 出发点存在时：leg i = 出发点/上一站 → items[i]；否则 leg i = items[i] → items[i+1]
  useEffect(() => {
    const points: { lat: number; lng: number }[] = [];
    if (origin) points.push({ lat: origin.lat, lng: origin.lng });
    items.forEach((item) =>
      points.push({ lat: item.node.lat, lng: item.node.lng }),
    );
    if (points.length < 2) {
      setLegs([]);
      return;
    }

    let cancelled = false;
    const total = points.length - 1;
    const collected: MapLeg[] = [];

    const fetchLeg = async (index: number): Promise<MapLeg | null> => {
      const from = points[index];
      const to = points[index + 1];
      const destinationIndex = origin ? index : index + 1;
      const mode = toDirectionMode(
        items[destinationIndex]?.transitMode ?? "TRANSIT",
      );
      const key = cacheKey(from, to, destination);
      let payload = directionCache.get(key);
      if (!payload) {
        try {
          const response = await fetch("/api/directions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from, to, destination }),
          });
          if (!response.ok) return null;
          payload = (await response.json()) as UiDirections;
          // 仅在真实路网（步行 + 驾车均命中）时缓存，估算结果下次重试
          if (
            payload.modes.WALK?.source === "mapbox" &&
            payload.modes.DRIVING?.source === "mapbox"
          ) {
            directionCache.set(key, payload);
          }
        } catch {
          return null;
        }
      }
      const option = payload.modes[mode];
      if (!option) return null;
      return {
        index,
        mode,
        coordinates: option.geometry.coordinates,
        segments: option.segments,
        durationMin: option.durationMin,
        distanceMeters: option.distanceMeters,
        summary: option.summary,
      } satisfies MapLeg;
    };

    // 限制并发为 2，避免一次性打到地图服务导致超时
    let cursor = 0;
    const worker = async () => {
      while (!cancelled) {
        const index = cursor;
        cursor += 1;
        if (index >= total) return;
        const leg = await fetchLeg(index);
        if (cancelled || !leg) continue;
        const position = collected.findIndex(
          (entry) => entry.index === leg.index,
        );
        if (position >= 0) collected[position] = leg;
        else collected.push(leg);
        setLegs(
          [...collected].sort((a, b) => a.index - b.index),
        );
      }
    };
    void Promise.all([worker(), worker()]);

    return () => {
      cancelled = true;
    };
  }, [items, origin, destination]);

  const selected =
    projected.find((item) => item.id === selectedId) ??
    projected.find((item) => item.id === hoverId) ??
    null;
  const timeZone = useTripTimeZone();

  const routePath = [
    ...(originPoint ? [originPoint] : []),
    ...projected.map((item) => ({ x: item.x, y: item.y })),
  ]
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`,
    )
    .join(" ");

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <div>
          <p className="text-sm font-semibold text-slate-900">路线地图</p>
          <p className="text-xs text-slate-500">
            {dayLabel} · 出发点旗帜 + 真实路网轨迹
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
            出发点
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
            步行
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-violet-600" />
            公交/地铁
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-blue-600" />
            驾车
          </span>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[10px] font-medium",
              useMapbox
                ? "bg-emerald-50 text-emerald-600"
                : MAP_PROVIDER === "mapbox"
                  ? "bg-amber-50 text-amber-600"
                  : "bg-slate-100 text-slate-500",
            )}
          >
            {MAP_PROVIDER === "mapbox"
              ? useMapbox
                ? "Mapbox 实时"
                : mapboxFailed
                  ? "Mock · Mapbox 不可用"
                  : "Mock · 未配置 Token"
              : "Mock"}
          </span>
        </div>
      </div>

      {useMapbox ? (
        <MapboxTripMap
          items={items}
          origin={origin}
          legs={legs}
          center={center ?? null}
          focusedLegIndex={
            focusedLegIndex === null
              ? null
              : origin
                ? focusedLegIndex
                : focusedLegIndex - 1
          }
          selectedId={selectedId}
          onSelect={onSelect}
          onUnavailable={(reason) => {
            setMapboxFailed(true);
            if (reason) setMapboxError(reason);
          }}
          token={MAPBOX_TOKEN}
        />
      ) : (
        <div className="relative bg-gradient-to-b from-slate-50 to-slate-100">
          <svg
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            className="h-[340px] w-full sm:h-[420px]"
            role="img"
            aria-label={`${dayLabel} 路线地图`}
          >
            <defs>
              <pattern
                id="trip-map-grid"
                width="40"
                height="40"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 40 0 L 0 0 0 40"
                  fill="none"
                  stroke="#e6ebf2"
                  strokeWidth="1"
                />
              </pattern>
              <linearGradient id="trip-map-river" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#bae6fd" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#7dd3fc" stopOpacity="0.65" />
              </linearGradient>
            </defs>

            <rect width={WIDTH} height={HEIGHT} fill="url(#trip-map-grid)" />
            <path
              d={`M -40 ${HEIGHT * 0.64} C ${WIDTH * 0.24} ${HEIGHT * 0.5}, ${WIDTH * 0.38} ${HEIGHT * 0.82}, ${WIDTH * 0.6} ${HEIGHT * 0.66} S ${WIDTH * 0.9} ${HEIGHT * 0.52}, ${WIDTH + 40} ${HEIGHT * 0.62}`}
              fill="none"
              stroke="url(#trip-map-river)"
              strokeWidth="30"
              strokeLinecap="round"
            />

            {projected.length + (originPoint ? 1 : 0) > 1 && (
              <path
                d={routePath}
                fill="none"
                stroke="#6366f1"
                strokeOpacity="0.55"
                strokeWidth="2.5"
                strokeDasharray="7 7"
                strokeLinecap="round"
              />
            )}

            {originPoint && (
              <g transform={`translate(${originPoint.x} ${originPoint.y})`}>
                <circle r="15" fill="#f59e0b" opacity="0.2" />
                <circle
                  r="11"
                  fill="#f59e0b"
                  stroke="white"
                  strokeWidth="2.5"
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize="11"
                  fill="white"
                >
                  🚩
                </text>
              </g>
            )}

            {projected.map((item, index) => {
              const isAnchor = item.node.nodeType === "FIXED_ANCHOR";
              const isSelected = item.id === selectedId;
              const isHover = item.id === hoverId;
              const color = isAnchor ? "#e11d48" : "#4f46e5";
              return (
                <g
                  key={item.id}
                  transform={`translate(${item.x} ${item.y})`}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoverId(item.id)}
                  onMouseLeave={() => setHoverId(null)}
                  onClick={() => onSelect(item.id)}
                >
                  {(isSelected || isHover) && (
                    <circle r="24" fill={color} opacity="0.15" />
                  )}
                  <circle
                    r={isSelected ? 16 : 13}
                    fill={color}
                    stroke="white"
                    strokeWidth="2.5"
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="11"
                    fontWeight="700"
                    fill="white"
                  >
                    {index + 1}
                  </text>
                </g>
              );
            })}

            {projected.length === 0 && !originPoint && (
              <g>
                <text
                  x={WIDTH / 2}
                  y={HEIGHT / 2 - 10}
                  textAnchor="middle"
                  fill="#94a3b8"
                  fontSize="14"
                >
                  这一天还没有排期节点
                </text>
                <text
                  x={WIDTH / 2}
                  y={HEIGHT / 2 + 14}
                  textAnchor="middle"
                  fill="#cbd5e1"
                  fontSize="12"
                >
                  点击顶部「一键智能生成 / 重排」
                </text>
              </g>
            )}
          </svg>

          <div className="pointer-events-none absolute left-3 top-3 rounded-lg bg-white/85 px-3 py-2 text-[11px] text-slate-500 shadow-sm backdrop-blur">
            Mock 示意投影 · 非真实地理比例
          </div>
          {mapboxError && (
            <div className="pointer-events-none absolute right-3 top-3 max-w-[72%] rounded-lg bg-rose-50/95 px-3 py-2 text-[11px] leading-relaxed text-rose-700 shadow">
              Mapbox 地图未能加载：{mapboxError}。已切换为示意地图，路线耗时仍来自真实导航计算。
            </div>
          )}
        </div>
      )}

      <div className="border-t border-slate-100 px-4 py-3">
        {selected ? (
          <div className="flex items-start gap-3">
            <span
              className={cn(
                "mt-0.5 rounded-full px-2 py-1 text-[11px] font-semibold text-white",
                selected.node.nodeType === "FIXED_ANCHOR"
                  ? "bg-rose-500"
                  : "bg-indigo-500",
              )}
            >
              {selected.sequenceOrder}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-slate-900">
                {selected.node.name}
              </p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                <span>
                  {formatLocalTime(selected.arrivalTime, timeZone)}–
                  {formatLocalTime(selected.departureTime, timeZone)}
                </span>
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3 w-3" />
                  {CATEGORY_LABEL[selected.node.category] ??
                    selected.node.category}
                </span>
                {selected.transitDurationMin > 0 && (
                  <span>
                    {TRANSIT_LABEL[selected.transitMode] ??
                      selected.transitMode}{" "}
                    {selected.transitDurationMin} 分钟
                  </span>
                )}
              </p>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            点击地图 Marker 或左侧交通连接条，联动定位对应路段与节点。
          </p>
        )}
      </div>
    </div>
  );
}
