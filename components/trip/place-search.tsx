"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";

import { formatDistance } from "@/components/trip/utils";

export type PlaceSuggestion = {
  id: string;
  title: string;
  localName: string | null;
  subtitle: string;
  categoryLabel: string;
  emoji: string;
  group: string;
  lat: number;
  lng: number;
  distanceMeters: number;
  /** Google Place ID（真实地点结果才有值） */
  placeId?: string | null;
  /** 数据来源：google / mapbox / dictionary / osm / amap */
  source?: string;
};

/** 楼层文本归一化：忽略空格、大小写与「层 / 층」差异，避免重复拼接 */
function normalizeFloorText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/층/g, "层")
    .replace(/[~～\-–—]/g, "~");
}

type ApiPlace = {
  id: string;
  name: string;
  localName: string | null;
  address: string;
  lat: number;
  lng: number;
  categoryLabel: string;
  emoji: string;
  group: string;
  distanceMeters: number;
  placeId?: string | null;
  source?: string;
};

export function PlaceSearchInput({
  value,
  onChange,
  onPick,
  proximity,
  destination,
  placeholder = "输入中文 / 英文 / 韩文，例如：圣水洞、성수역、Seongsu",
}: {
  value: string;
  onChange: (value: string) => void;
  onPick: (suggestion: PlaceSuggestion) => void;
  proximity: { lat: number; lng: number };
  destination?: string;
  placeholder?: string;
}) {
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const requestIdRef = useRef(0);
  const skipNextSearchRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // 点击组件外部（或其他输入框/按钮）时立即收起模糊联想列表
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return;
      requestIdRef.current += 1;
      setDismissed(true);
      setSuggestions([]);
      setSearching(false);
      setError(null);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, []);

  useEffect(() => {
    const query = value.trim();
    if (dismissed || query.length < 1) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    if (skipNextSearchRef.current) {
      skipNextSearchRef.current = false;
      setSuggestions([]);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const requestId = ++requestIdRef.current;
      try {
        const params = new URLSearchParams({
          q: query,
          lat: String(proximity.lat),
          lng: String(proximity.lng),
        });
        if (destination) params.set("destination", destination);
        const response = await fetch(`/api/places/search?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`地点搜索失败（${response.status}）`);
        }
        const json = (await response.json()) as {
          items?: ApiPlace[];
          floorNote?: string | null;
          notice?: string | null;
        };
        if (requestId !== requestIdRef.current) return;
        setNotice(json.notice?.trim() || null);
        const floorNote = json.floorNote?.trim() ?? "";
        const normalizedFloor = floorNote ? normalizeFloorText(floorNote) : "";
        setSuggestions(
          (json.items ?? []).map((item) => ({
            id: item.id,
            title: item.name,
            localName: item.localName,
            subtitle: (() => {
              if (!floorNote) return item.address;
              if (!item.address.trim()) return floorNote;
              return normalizeFloorText(item.address).includes(normalizedFloor)
                ? item.address
                : `${item.address} · ${floorNote}`;
            })(),
            categoryLabel: item.categoryLabel,
            emoji: item.emoji,
            group: item.group,
            lat: item.lat,
            lng: item.lng,
            distanceMeters: item.distanceMeters,
            placeId: item.placeId ?? null,
            source: item.source,
          })),
        );
        setError(null);
      } catch (fetchError) {
        if (controller.signal.aborted) return;
        setSuggestions([]);
        setError(
          fetchError instanceof Error ? fetchError.message : "地点搜索失败",
        );
      } finally {
        if (requestId === requestIdRef.current) setSearching(false);
      }
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [value, proximity.lat, proximity.lng, destination, dismissed]);

  const grouped = useMemo(() => {
    const map = new Map<string, PlaceSuggestion[]>();
    for (const suggestion of suggestions) {
      const bucket = map.get(suggestion.group) ?? [];
      bucket.push(suggestion);
      map.set(suggestion.group, bucket);
    }
    return Array.from(map.entries());
  }, [suggestions]);

  const pick = (suggestion: PlaceSuggestion) => {
    skipNextSearchRef.current = true;
    setSuggestions([]);
    setError(null);
    onPick(suggestion);
  };

  const query = value.trim();
  const showFallback =
    !dismissed &&
    query.length >= 2 &&
    !searching &&
    !error &&
    suggestions.length === 0;

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          value={value}
          onChange={(event) => {
            setDismissed(false);
            onChange(event.target.value);
          }}
          onFocus={() => setDismissed(false)}
          placeholder={placeholder}
          className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-9 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
        />
        {searching && (
          <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-slate-400" />
        )}
      </div>

      {grouped.length > 0 && (
        <div className="absolute z-30 mt-1 max-h-80 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
          {grouped.map(([group, groupItems]) => (
            <div key={group} className="mb-1 last:mb-0">
              <p className="px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-slate-400">
                {group}
              </p>
              <ul>
                {groupItems.map((suggestion) => (
                  <li key={suggestion.id}>
                    <button
                      type="button"
                      onClick={() => pick(suggestion)}
                      className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left transition hover:bg-indigo-50"
                    >
                      <span className="mt-0.5 text-sm leading-none">
                        {suggestion.emoji}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-slate-800">
                            {suggestion.title}
                          </span>
                          <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                            {suggestion.categoryLabel}
                          </span>
                          <span className="ml-auto shrink-0 text-[10px] tabular-nums text-slate-400">
                            {formatDistance(suggestion.distanceMeters)}
                          </span>
                        </span>
                        {suggestion.localName &&
                          suggestion.localName !== suggestion.title && (
                            <span className="mt-0.5 block truncate text-[11px] text-indigo-500/80">
                              {suggestion.localName}
                            </span>
                          )}
                        <span className="mt-0.5 block truncate text-[11px] text-slate-400">
                          {suggestion.subtitle}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {showFallback && (
        <div className="mt-2 rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-3 py-2">
          <p className="text-[11px] text-slate-500">
            没有匹配到结果，可以保留手动输入的名称，直接使用目的地中心坐标继续。
          </p>
          <button
            type="button"
            onClick={() =>
              pick({
                id: `manual-${Date.now()}`,
                title: query,
                localName: null,
                subtitle: "使用目的地中心坐标（手动地点）",
                categoryLabel: "手动输入",
                emoji: "📌",
                group: "手动",
                lat: proximity.lat,
                lng: proximity.lng,
                distanceMeters: 0,
              })
            }
            className="mt-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-medium text-indigo-600 transition hover:bg-indigo-50"
          >
            使用目的地中心坐标继续
          </button>
        </div>
      )}

      {error && (
        <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-600">
          {error}
        </p>
      )}

      {notice && !error && !dismissed && query.length >= 2 && (
        <p className="mt-1.5 text-[10px] leading-relaxed text-slate-400">
          {notice}
        </p>
      )}
    </div>
  );
}
