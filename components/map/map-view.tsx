"use client";

import { useMemo, useState } from "react";

import {
  DEFAULT_MAP_PROVIDER,
  MAP_PROVIDER_OPTIONS,
  isMapProviderConfigured,
  type MapProvider,
} from "@/lib/map/config";
import { cn } from "@/lib/utils";

export type MapViewNode = {
  id: string;
  name: string;
  category: string;
  nodeType: string;
  lat: number;
  lng: number;
  dayIndex?: number | null;
};

const WIDTH = 880;
const HEIGHT = 460;
const PADDING = 56;

const CATEGORY_LABEL: Record<string, string> = {
  ATTRACTION: "景点",
  RESTAURANT: "餐厅",
  SHOPPING: "购物",
  SHOW: "演出",
  HOTEL: "酒店",
  TRANSPORT: "交通",
  // 数据库历史值兼容
  FLIGHT: "交通",
  EVENT: "演出",
};

type Projected = MapViewNode & { x: number; y: number; index: number };

/** Mock 视图使用示意投影（经纬度各自归一化），仅用于展示相对位置，不做距离计算 */
function project(nodes: MapViewNode[]): Projected[] {
  if (nodes.length === 0) return [];
  const lats = nodes.map((n) => n.lat);
  const lngs = nodes.map((n) => n.lng);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const spanLat = maxLat - minLat || 1e-6;
  const spanLng = maxLng - minLng || 1e-6;

  const seen = new Map<string, number>();

  return nodes.map((node, index) => {
    const key = `${node.lat.toFixed(5)},${node.lng.toFixed(5)}`;
    const duplicateIndex = seen.get(key) ?? 0;
    seen.set(key, duplicateIndex + 1);

    const baseX =
      PADDING + ((node.lng - minLng) / spanLng) * (WIDTH - PADDING * 2);
    const baseY =
      PADDING + ((maxLat - node.lat) / spanLat) * (HEIGHT - PADDING * 2);

    // 同一坐标的多个节点（如酒店 Check-in/out）做环形偏移，避免完全重叠
    const offset = duplicateIndex === 0 ? 0 : 18 + duplicateIndex * 6;
    const angle = duplicateIndex * (Math.PI / 2);
    return {
      ...node,
      x: baseX + Math.cos(angle) * offset,
      y: baseY + Math.sin(angle) * offset,
      index,
    };
  });
}

export function MapView({
  nodes,
  className,
}: {
  nodes: MapViewNode[];
  className?: string;
}) {
  const [provider, setProvider] = useState<MapProvider>(DEFAULT_MAP_PROVIDER);
  const [activeId, setActiveId] = useState<string | null>(null);
  const projected = useMemo(() => project(nodes), [nodes]);
  const active = projected.find((n) => n.id === activeId) ?? null;

  const routePath = useMemo(
    () =>
      projected
        .map((n, i) => `${i === 0 ? "M" : "L"} ${n.x.toFixed(1)} ${n.y.toFixed(1)}`)
        .join(" "),
    [projected],
  );

  const providerConfigured = isMapProviderConfigured(provider);

  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-xl border bg-gradient-to-b from-slate-50 to-slate-100",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-white/80 px-4 py-2 backdrop-blur">
        <div className="flex flex-wrap items-center gap-1">
          {MAP_PROVIDER_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setProvider(option.value)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                provider === option.value
                  ? "bg-slate-900 text-white"
                  : "text-slate-500 hover:bg-slate-200",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
            固定锚点
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-indigo-500" />
            可调整节点
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-[380px] w-full sm:h-[460px]"
        role="img"
        aria-label="行程节点示意地图"
      >
        <defs>
          <pattern
            id="map-grid"
            width="44"
            height="44"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 44 0 L 0 0 0 44"
              fill="none"
              stroke="#e2e8f0"
              strokeWidth="1"
            />
          </pattern>
          <linearGradient id="map-river" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#bae6fd" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#7dd3fc" stopOpacity="0.7" />
          </linearGradient>
        </defs>

        <rect width={WIDTH} height={HEIGHT} fill="url(#map-grid)" />
        {/* 汉江示意 */}
        <path
          d={`M -40 ${HEIGHT * 0.62} C ${WIDTH * 0.22} ${HEIGHT * 0.48}, ${WIDTH * 0.36} ${HEIGHT * 0.82}, ${WIDTH * 0.56} ${HEIGHT * 0.64} S ${WIDTH * 0.86} ${HEIGHT * 0.5}, ${WIDTH + 40} ${HEIGHT * 0.6}`}
          fill="none"
          stroke="url(#map-river)"
          strokeWidth="34"
          strokeLinecap="round"
        />

        {projected.length > 1 && (
          <path
            d={routePath}
            fill="none"
            stroke="#94a3b8"
            strokeWidth="2"
            strokeDasharray="6 6"
            strokeLinecap="round"
          />
        )}

        {projected.map((node) => {
          const isAnchor = node.nodeType === "FIXED_ANCHOR";
          const isActive = node.id === activeId;
          return (
            <g
              key={node.id}
              transform={`translate(${node.x} ${node.y})`}
              onMouseEnter={() => setActiveId(node.id)}
              onMouseLeave={() => setActiveId(null)}
              onClick={() => setActiveId(node.id)}
              className="cursor-pointer"
            >
              <circle
                r={isActive ? 20 : 17}
                fill={isAnchor ? "#f43f5e" : "#6366f1"}
                opacity="0.18"
              />
              <circle
                r={13}
                fill={isAnchor ? "#e11d48" : "#4f46e5"}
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
                {node.index + 1}
              </text>
            </g>
          );
        })}

        {active && (
          <g
            transform={`translate(${Math.min(Math.max(active.x, 150), WIDTH - 150)} ${Math.max(active.y - 44, 26)})`}
            pointerEvents="none"
          >
            <rect
              x={-140}
              y={-20}
              width={280}
              height={30}
              rx={8}
              fill="#0f172a"
              opacity="0.92"
            />
            <text
              textAnchor="middle"
              y={0}
              fontSize="12"
              fill="white"
              dominantBaseline="middle"
            >
              {`${active.index + 1}. ${active.name} · ${CATEGORY_LABEL[active.category] ?? active.category}`}
            </text>
          </g>
        )}

        {projected.length === 0 && (
          <text
            x={WIDTH / 2}
            y={HEIGHT / 2}
            textAnchor="middle"
            fill="#94a3b8"
            fontSize="14"
          >
            暂无节点数据，请先执行 npm run db:seed
          </text>
        )}
      </svg>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-white/80 px-4 py-2 text-xs text-slate-500 backdrop-blur">
        <span>Mock 示意投影 · 仅用于预览，非真实地理比例</span>
        {provider !== "mock" && (
          <span
            className={cn(
              "font-medium",
              providerConfigured ? "text-emerald-600" : "text-amber-600",
            )}
          >
            {providerConfigured
              ? `${provider} 已检测到 API Key，SDK 渲染位待接入`
              : `${provider} 未配置 API Key，当前展示 Mock 预览`}
          </span>
        )}
      </div>
    </div>
  );
}
