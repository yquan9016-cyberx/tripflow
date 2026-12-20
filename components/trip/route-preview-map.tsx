"use client";

import { useEffect, useRef, useState } from "react";
import mapboxgl from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";

import type { UiDirectionMode } from "@/components/trip/types";

const TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN ?? "";

const MODE_COLOR: Record<UiDirectionMode, string> = {
  WALK: "#10b981",
  TRANSIT: "#7c3aed",
  DRIVING: "#2563eb",
};

interface Segment {
  mode: UiDirectionMode;
  coordinates: [number, number][];
}

/**
 * 内嵌在左侧导航详情中的单段路线地图：
 * 只渲染当前两节点之间的真实路网折线（公交按步行/乘车分段着色），自动 fitBounds。
 */
export function RoutePreviewMap({
  from,
  to,
  mode,
  geometry,
  segments,
  height = 190,
}: {
  from: { lat: number; lng: number };
  to: { lat: number; lng: number };
  mode: UiDirectionMode;
  geometry: [number, number][];
  segments?: Segment[];
  height?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (!TOKEN) {
      setFailed(true);
      return;
    }
    mapboxgl.accessToken = TOKEN;

    let map: mapboxgl.Map;
    try {
      map = new mapboxgl.Map({
        container,
        style: "mapbox://styles/mapbox/streets-v12",
        center: [from.lng, from.lat],
        zoom: 12,
        attributionControl: false,
        scrollZoom: false,
      });
    } catch {
      setFailed(true);
      return;
    }

    let styleReady = false;
    const styleTimer = window.setTimeout(() => {
      if (!styleReady) setFailed(true);
    }, 8000);
    map.on("error", () => {
      if (!styleReady) setFailed(true);
    });

    map.on("load", () => {
      styleReady = true;
      window.clearTimeout(styleTimer);
      const pieces: Segment[] =
        segments && segments.length > 0
          ? segments
          : [{ mode, coordinates: geometry }];

      pieces.forEach((piece, index) => {
        if (piece.coordinates.length < 2) return;
        const sourceId = `leg-preview-source-${index}`;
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
          id: `leg-preview-line-${index}`,
          type: "line",
          source: sourceId,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": MODE_COLOR[piece.mode],
            "line-width": piece.mode === "WALK" ? 4 : 5,
            "line-opacity": 0.95,
            ...(piece.mode === "WALK"
              ? { "line-dasharray": [1.6, 1.4] }
              : {}),
          },
        });
      });

      addEndpoint(map, from, "#10b981", "A");
      addEndpoint(map, to, "#ef4444", "B");

      const bounds = new mapboxgl.LngLatBounds();
      for (const piece of pieces) {
        for (const coordinate of piece.coordinates) {
          bounds.extend(coordinate);
        }
      }
      if (!bounds.isEmpty()) {
        map.fitBounds(bounds, {
          padding: { top: 26, bottom: 26, left: 26, right: 26 },
          duration: 0,
          maxZoom: 15,
        });
      }
    });

    return () => {
      window.clearTimeout(styleTimer);
      map.remove();
    };
  }, [from.lat, from.lng, to.lat, to.lng, mode, geometry, segments]);

  return (
    <div
      className="relative w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100"
      style={{ height }}
    >
      <div ref={containerRef} className="absolute inset-0" />
      {failed && (
        <div className="absolute inset-0 flex items-center justify-center px-3 text-center text-[10px] text-slate-400">
          地图加载失败，可点击「去导航」在外部地图查看完整路线
        </div>
      )}
    </div>
  );
}

function addEndpoint(
  map: mapboxgl.Map,
  point: { lat: number; lng: number },
  color: string,
  label: string,
) {
  const element = document.createElement("div");
  element.textContent = label;
  Object.assign(element.style, {
    width: "22px",
    height: "22px",
    borderRadius: "999px",
    background: color,
    border: "3px solid #ffffff",
    boxShadow: "0 2px 8px rgba(15, 23, 42, 0.35)",
    color: "#ffffff",
    fontSize: "10px",
    fontWeight: "700",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  });
  new mapboxgl.Marker({ element }).setLngLat([point.lng, point.lat]).addTo(map);
}
