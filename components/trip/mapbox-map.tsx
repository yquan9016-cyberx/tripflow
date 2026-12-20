"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import mapboxgl from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import { Loader2 } from "lucide-react";

import type { MapLeg } from "@/components/trip/trip-map";
import type { UiDirectionMode, UiItem, UiOrigin } from "@/components/trip/types";

const ANCHOR_COLOR = "#e11d48";
const ADJUSTABLE_COLOR = "#4f46e5";
const ORIGIN_COLOR = "#f59e0b";
/** 已打卡：翠绿 */
const COMPLETED_COLOR = "#10b981";
/** 下一站：琥珀橙 */
const NEXT_COLOR = "#f59e0b";
/** 已走过路段的轨迹色 */
const DONE_ROUTE_COLOR = "#10b981";
const ROUTE_SOURCE_PREFIX = "trip-route";
const ROUTE_LAYER_PREFIX = "trip-route-line";

const MODE_COLOR: Record<UiDirectionMode, string> = {
  WALK: "#10b981",
  TRANSIT: "#7c3aed",
  DRIVING: "#2563eb",
};

const MODE_DASH: Record<UiDirectionMode, number[] | undefined> = {
  WALK: [1.6, 1.4],
  TRANSIT: undefined,
  DRIVING: undefined,
};

/** 路段三级状态：已走过 / 正在前往 / 尚未出发 */
type LegState = "done" | "current" | "upcoming";

type MarkerEntry = {
  id: string;
  marker: mapboxgl.Marker;
  bubble: HTMLSpanElement;
  halo: HTMLSpanElement;
};

type MarkerVisual = {
  color: string;
  label: string;
  completed: boolean;
  next: boolean;
};

/** 按打卡状态推导标记点视觉：绿色✓ / 琥珀呼吸 / 常规序号 */
function markerVisual(
  item: UiItem,
  index: number,
  nextId: string | null,
): MarkerVisual {
  const completed = item.node.status === "COMPLETED";
  return {
    color:
      item.node.nodeType === "FIXED_ANCHOR" ? ANCHOR_COLOR : ADJUSTABLE_COLOR,
    label: String(index + 1),
    completed,
    next: !completed && item.id === nextId,
  };
}

function createMarkerElement(item: UiItem, index: number) {
  const element = document.createElement("button");
  element.type = "button";
  element.setAttribute("aria-label", `${index + 1}. ${item.node.name}`);
  Object.assign(element.style, {
    padding: "0",
    border: "0",
    background: "transparent",
    lineHeight: "0",
    cursor: "pointer",
    position: "relative",
  });

  // 下一站的呼吸脉冲光环
  const halo = document.createElement("span");
  Object.assign(halo.style, {
    position: "absolute",
    inset: "0",
    borderRadius: "999px",
    background: NEXT_COLOR,
    opacity: "0",
    animation: "tf-marker-pulse 1.8s cubic-bezier(0, 0, 0.2, 1) infinite",
    display: "none",
    pointerEvents: "none",
  });

  const bubble = document.createElement("span");
  bubble.textContent = String(index + 1);
  element.appendChild(halo);
  element.appendChild(bubble);

  return { element, bubble, halo };
}

function paintBubble(
  bubble: HTMLSpanElement,
  halo: HTMLSpanElement,
  visual: MarkerVisual,
  selected: boolean,
) {
  const color = visual.completed
    ? COMPLETED_COLOR
    : visual.next
      ? NEXT_COLOR
      : visual.color;
  bubble.textContent = visual.completed ? "✓" : visual.label;
  Object.assign(bubble.style, {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: selected ? "34px" : "28px",
    height: selected ? "34px" : "28px",
    borderRadius: "999px",
    background: color,
    color: "#ffffff",
    fontSize: visual.completed ? "16px" : "12px",
    fontWeight: "700",
    lineHeight: "1",
    border: "2px solid #ffffff",
    boxShadow: selected
      ? `0 0 0 6px ${color}33, 0 6px 14px rgba(15, 23, 42, 0.35)`
      : "0 4px 10px rgba(15, 23, 42, 0.25)",
    transition:
      "width .15s ease, height .15s ease, box-shadow .15s ease, background .3s ease",
  });
  halo.style.background = NEXT_COLOR;
  halo.style.display = visual.next ? "block" : "none";
}

function createOriginElement(origin: UiOrigin) {
  const element = document.createElement("div");
  element.title = `Day ${origin.dayIndex} 出发点：${origin.name}（${origin.startTime} 出发）`;
  Object.assign(element.style, {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    padding: "3px 8px 3px 4px",
    borderRadius: "999px",
    background: "#fffbeb",
    border: `1.5px solid ${ORIGIN_COLOR}`,
    boxShadow: "0 4px 10px rgba(15, 23, 42, 0.25)",
    fontSize: "12px",
    fontWeight: "600",
    color: "#92400e",
    whiteSpace: "nowrap",
  });
  const flag = document.createElement("span");
  flag.textContent = "🚩";
  flag.style.fontSize = "14px";
  flag.style.lineHeight = "1";
  const label = document.createElement("span");
  label.textContent = origin.name;
  label.style.maxWidth = "120px";
  label.style.overflow = "hidden";
  label.style.textOverflow = "ellipsis";
  element.appendChild(flag);
  element.appendChild(label);
  return element;
}

/** 三级路段样式：已走过灰绿实线 / 正在前往加粗高饱和 / 未出发柔化 */
function linePaint(
  mode: UiDirectionMode,
  state: LegState,
  focused: boolean,
): mapboxgl.LinePaint {
  if (state === "done") {
    return {
      "line-color": DONE_ROUTE_COLOR,
      "line-width": focused ? 6 : 4,
      "line-opacity": 0.85,
    };
  }
  if (state === "current") {
    return {
      "line-color": MODE_COLOR[mode],
      "line-width": focused ? 7 : 5,
      "line-opacity": 1,
    };
  }
  const paint: mapboxgl.LinePaint = {
    "line-color": MODE_COLOR[mode],
    "line-width": focused ? 6 : mode === "WALK" ? 3 : 4,
    "line-opacity": 0.55,
  };
  const dash = MODE_DASH[mode];
  if (dash) paint["line-dasharray"] = dash;
  return paint;
}

export function MapboxTripMap({
  items,
  origin,
  center,
  legs,
  focusedLegIndex,
  selectedId,
  onSelect,
  onUnavailable,
  token,
}: {
  items: UiItem[];
  origin: UiOrigin | null;
  center?: { lat: number; lng: number } | null;
  legs: MapLeg[];
  focusedLegIndex: number | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onUnavailable?: (reason?: string) => void;
  token: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const markersRef = useRef<MarkerEntry[]>([]);
  const originMarkerRef = useRef<mapboxgl.Marker | null>(null);
  const layerIdsRef = useRef<string[]>([]);
  const sourceIdsRef = useRef<string[]>([]);
  const itemsRef = useRef(items);
  const originRef = useRef(origin);
  const centerRef = useRef(center);
  const legsRef = useRef(legs);
  const focusedLegRef = useRef(focusedLegIndex);
  const onSelectRef = useRef(onSelect);
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  const styleReadyRef = useRef(false);
  const lastFitKeyRef = useRef<string>("");
  const drawRef = useRef<(() => void) | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  itemsRef.current = items;
  originRef.current = origin;
  centerRef.current = center;
  legsRef.current = legs;
  focusedLegRef.current = focusedLegIndex;
  onSelectRef.current = onSelect;

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !token) return;

    if (
      typeof mapboxgl.supported === "function" &&
      !mapboxgl.supported()
    ) {
      setError("当前浏览器不支持 WebGL，无法渲染 Mapbox 地图");
      onUnavailableRef.current?.("当前浏览器不支持 WebGL");
      return;
    }

    let cancelled = false;
    let map: mapboxgl.Map | null = null;
    let loadTimer: number | null = null;

    const start = () => {
      if (cancelled) return;
      mapboxgl.accessToken = token;
      let created: mapboxgl.Map;
      try {
        created = new mapboxgl.Map({
          container,
          style: "mapbox://styles/mapbox/streets-v12",
          center: [
            centerRef.current?.lng ?? 126.98,
            centerRef.current?.lat ?? 37.55,
          ],
          zoom: centerRef.current ? 12 : 10,
        });
      } catch (initError) {
        setError(
          initError instanceof Error ? initError.message : "Mapbox 初始化失败",
        );
        onUnavailableRef.current?.("Mapbox 初始化失败");
        return;
      }
      map = created;

      loadTimer = window.setTimeout(() => {
        if (!styleReadyRef.current) {
          setError("Mapbox 样式加载超时（可能是网络或 Token 域名限制）");
          onUnavailableRef.current?.("Mapbox 样式加载超时");
        }
      }, 5000);

      created.addControl(
        new mapboxgl.NavigationControl({ showCompass: false }),
        "top-right",
      );
      created.on("load", () => {
        if (loadTimer !== null) window.clearTimeout(loadTimer);
        styleReadyRef.current = true;
        setReady(true);
        // 地图样式就绪前 apply 会被跳过，这里补画一次，避免首屏没有标记点
        drawRef.current?.();
      });
      created.on("error", (event) => {
        const message =
          event.error instanceof Error
            ? event.error.message
            : "Mapbox 地图资源加载失败";
        const status = (event.error as { status?: number } | undefined)?.status;
        setError(message);
        if (status === 401 || status === 403) {
          onUnavailableRef.current?.("Mapbox Token 被拒绝（401/403）");
          return;
        }
        // 样式/底图请求失败时不再无限等待
        if (
          !styleReadyRef.current &&
          /style|fetch|load|network/i.test(message)
        ) {
          onUnavailableRef.current?.("浏览器无法访问 Mapbox 地图服务");
        }
      });
      mapRef.current = created;
    };

    // 先用轻量请求探测浏览器能否直连 Mapbox（服务端可达不代表浏览器可达）
    const styleProbe = `https://api.mapbox.com/styles/v1/mapbox/streets-v12?access_token=${encodeURIComponent(token)}`;
    fetch(styleProbe, {
      cache: "no-store",
      signal: AbortSignal.timeout(3500),
    })
      .then((response) => {
        if (cancelled) return;
        if (!response.ok) {
          setError(
            `浏览器无法访问 Mapbox（HTTP ${response.status}），已切换示意地图`,
          );
          onUnavailableRef.current?.(`Mapbox HTTP ${response.status}`);
          return;
        }
        start();
      })
      .catch(() => {
        if (cancelled) return;
        setError(
          "浏览器无法访问 api.mapbox.com（网络或代理限制），已切换示意地图",
        );
        onUnavailableRef.current?.("浏览器无法访问 api.mapbox.com");
      });

    return () => {
      cancelled = true;
      if (loadTimer !== null) window.clearTimeout(loadTimer);
      markersRef.current.forEach((entry) => entry.marker.remove());
      markersRef.current = [];
      originMarkerRef.current?.remove();
      originMarkerRef.current = null;
      layerIdsRef.current = [];
      sourceIdsRef.current = [];
      if (map) map.remove();
      mapRef.current = null;
      styleReadyRef.current = false;
      lastFitKeyRef.current = "";
      setReady(false);
    };
  }, [token]);

  const draw = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    // 样式未就绪时直接跳过，由地图 load 事件再补画
    if (!styleReadyRef.current && !map.isStyleLoaded()) return;

    const items = itemsRef.current;
    const origin = originRef.current;
    const legs = legsRef.current;
    const focusedLegIndex = focusedLegRef.current;

    const apply = () => {
      markersRef.current.forEach((entry) => entry.marker.remove());
      markersRef.current = [];
      originMarkerRef.current?.remove();
      originMarkerRef.current = null;

      layerIdsRef.current.forEach((id) => {
        if (map.getLayer(id)) map.removeLayer(id);
      });
      layerIdsRef.current = [];
      sourceIdsRef.current.forEach((id) => {
        if (map.getSource(id)) map.removeSource(id);
      });
      sourceIdsRef.current = [];

      if (origin) {
        const marker = new mapboxgl.Marker({
          element: createOriginElement(origin),
          anchor: "bottom",
        })
          .setLngLat([origin.lng, origin.lat])
          .addTo(map);
        originMarkerRef.current = marker;
      }

      const nextId =
        items.find((item) => item.node.status !== "COMPLETED")?.id ?? null;

      items.forEach((item, index) => {
        const { element, bubble, halo } = createMarkerElement(item, index);
        paintBubble(
          bubble,
          halo,
          markerVisual(item, index, nextId),
          item.id === selectedIdRef.current,
        );
        element.addEventListener("click", (event) => {
          event.stopPropagation();
          onSelectRef.current(item.id);
        });
        const marker = new mapboxgl.Marker({ element, anchor: "center" })
          .setLngLat([item.node.lng, item.node.lat])
          .addTo(map);
        markersRef.current.push({ id: item.id, marker, bubble, halo });
      });

      const bounds = new mapboxgl.LngLatBounds();
      if (origin) bounds.extend([origin.lng, origin.lat]);
      items.forEach((item) => bounds.extend([item.node.lng, item.node.lat]));

      const focused = legs.find((leg) => leg.index === focusedLegIndex) ?? null;

      if (legs.length > 0) {
        legs.forEach((leg) => {
          const focused = leg.index === focusedLegIndex;
          // leg 的终点节点：有出发点时为 items[index]，否则为 items[index + 1]
          const destinationItem =
            items[origin ? leg.index : leg.index + 1] ?? null;
          const state: LegState =
            destinationItem?.node.status === "COMPLETED"
              ? "done"
              : destinationItem && destinationItem.id === nextId
                ? "current"
                : "upcoming";
          // 公交方案按「步行接驳（虚线） + 乘车段（实线）」分别绘制
          const pieces =
            leg.mode === "TRANSIT" && leg.segments && leg.segments.length > 0
              ? leg.segments
              : [{ mode: leg.mode, coordinates: leg.coordinates }];

          pieces.forEach((piece, pieceIndex) => {
            const sourceId = `${ROUTE_SOURCE_PREFIX}-${leg.index}-${pieceIndex}`;
            const layerId = `${ROUTE_LAYER_PREFIX}-${leg.index}-${pieceIndex}`;
            map.addSource(sourceId, {
              type: "geojson",
              data: {
                type: "Feature",
                properties: {},
                geometry: {
                  type: "LineString",
                  coordinates: piece.coordinates,
                },
              },
            });
            map.addLayer({
              id: layerId,
              type: "line",
              source: sourceId,
              layout: { "line-cap": "round", "line-join": "round" },
              paint: linePaint(piece.mode, state, focused),
            });
            layerIdsRef.current.push(layerId);
            sourceIdsRef.current.push(sourceId);
          });
        });
      } else if (origin || items.length > 1) {
        // 导航几何尚未返回时，先画一条过渡虚线
        const sourceId = ROUTE_SOURCE_PREFIX;
        const layerId = ROUTE_LAYER_PREFIX;
        const coordinates: [number, number][] = [
          ...(origin ? [[origin.lng, origin.lat] as [number, number]] : []),
          ...items.map((item) => [item.node.lng, item.node.lat] as [number, number]),
        ];
        map.addSource(sourceId, {
          type: "geojson",
          data: {
            type: "Feature",
            properties: {},
            geometry: { type: "LineString", coordinates },
          },
        });
        map.addLayer({
          id: layerId,
          type: "line",
          source: sourceId,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#6366f1",
            "line-width": 3,
            "line-opacity": 0.6,
            "line-dasharray": [2, 1.4],
          },
        });
        layerIdsRef.current.push(layerId);
        sourceIdsRef.current.push(sourceId);
      }

      // 仅在节点集合/出发点/聚焦路段变化时重置视野，打卡状态切换不打断视角
      const fitKey = `${origin ? `${origin.dayIndex}:${origin.startTime}` : "-"}|${items
        .map((item) => item.id)
        .join(",")}|${focusedLegIndex ?? "-"}`;
      if (fitKey === lastFitKeyRef.current) return;
      lastFitKeyRef.current = fitKey;

      if (focused && focused.coordinates.length > 1) {
        const legBounds = new mapboxgl.LngLatBounds();
        focused.coordinates.forEach((coordinate) =>
          legBounds.extend(coordinate),
        );
        map.fitBounds(legBounds, {
          padding: 96,
          maxZoom: 15,
          duration: 600,
        });
      } else if (!bounds.isEmpty()) {
        map.fitBounds(bounds, {
          padding: 70,
          maxZoom: 13,
          duration: 500,
        });
      } else if (centerRef.current) {
        // 当天还没有节点时，回到目的地城市中心，避免停留在默认首尔视野
        map.jumpTo({
          center: [centerRef.current.lng, centerRef.current.lat],
          zoom: 12,
        });
      }
    };

    apply();
  }, []);

  // 地图 load 事件晚于数据就绪时，用最新引用补画一次
  drawRef.current = draw;

  useEffect(() => {
    draw();
  }, [items, origin, legs, focusedLegIndex, draw]);

  useEffect(() => {
    const nextId =
      items.find((item) => item.node.status !== "COMPLETED")?.id ?? null;
    markersRef.current.forEach((entry) => {
      const index = items.findIndex((candidate) => candidate.id === entry.id);
      const item = items[index];
      if (!item) return;
      const selected = entry.id === selectedId;
      paintBubble(
        entry.bubble,
        entry.halo,
        markerVisual(item, index, nextId),
        selected,
      );
      entry.marker.getElement().style.zIndex = selected ? "10" : "0";
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  return (
    <div className="relative">
      <style>{`@keyframes tf-marker-pulse{0%{transform:scale(.85);opacity:.5}70%{transform:scale(2.2);opacity:0}100%{transform:scale(2.2);opacity:0}}`}</style>
      <div
        ref={containerRef}
        className="h-[340px] w-full sm:h-[420px]"
        aria-label="Mapbox 路线地图"
      />
      {!ready && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-50/80 text-xs text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          正在加载 Mapbox 地图…
        </div>
      )}
      {error && (
        <div className="absolute left-3 top-3 max-w-[80%] rounded-lg bg-rose-50/95 px-3 py-2 text-[11px] leading-relaxed text-rose-700 shadow">
          Mapbox 加载失败：{error}
        </div>
      )}
      <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-white/85 px-2.5 py-1 text-[10px] text-slate-500 shadow-sm backdrop-blur">
        Mapbox · 真实路网轨迹（步行虚线 / 公交主题色 / 驾车深蓝）
      </div>
    </div>
  );
}
