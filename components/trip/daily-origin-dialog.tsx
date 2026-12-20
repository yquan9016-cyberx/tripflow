"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Clock, Loader2, MapPin, X } from "lucide-react";

import { PlaceSearchInput } from "@/components/trip/place-search";
import type { UiDay, UiOrigin } from "@/components/trip/types";
import { ORIGIN_TYPE_EMOJI, formatDayLabel } from "@/components/trip/utils";
import { cn } from "@/lib/utils";

const ORIGIN_TYPES = [
  { value: "AIRPORT", label: "机场" },
  { value: "HOTEL", label: "酒店" },
  { value: "CUSTOM", label: "自定义" },
] as const;

/** 每日出发点：更换起点 / 修改出发时间 */
export function DailyOriginDialog({
  open,
  tripId,
  destination,
  day,
  origin,
  days,
  onClose,
  onSaved,
}: {
  open: boolean;
  tripId: string;
  destination: string;
  day: UiDay | null;
  origin: UiOrigin | null;
  days: UiDay[];
  onClose: () => void;
  onSaved: (origin: UiOrigin, days: UiDay[] | null, message: string) => void;
}) {
  const [mounted, setMounted] = useState(false);
  const [name, setName] = useState("");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(
    null,
  );
  const [originType, setOriginType] = useState<string>("CUSTOM");
  const [startTime, setStartTime] = useState("09:30");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    setName(origin?.name ?? "");
    setCoords(origin ? { lat: origin.lat, lng: origin.lng } : null);
    setOriginType(origin?.type ?? "CUSTOM");
    setStartTime(origin?.startTime ?? (day?.dayIndex === 1 ? "14:00" : "09:30"));
    setError(null);
    setLoading(false);
  }, [open, origin, day?.dayIndex]);

  const proximity = useMemo(() => {
    if (origin) return { lat: origin.lat, lng: origin.lng };
    const items = days.flatMap((entry) => entry.items);
    const hotel = items.find((item) => item.node.category === "HOTEL");
    const anchor = items.find((item) => item.node.nodeType === "FIXED_ANCHOR");
    const source = hotel ?? anchor ?? items[0];
    return source
      ? { lat: source.node.lat, lng: source.node.lng }
      : { lat: 37.5665, lng: 126.978 };
  }, [origin, days]);

  if (!open || !mounted || !day) return null;

  const submit = async () => {
    setError(null);
    if (!name.trim()) {
      setError("请输入出发点名称，或从搜索建议中选择");
      return;
    }
    if (!coords) {
      setError("请从搜索建议中选择出发点坐标");
      return;
    }
    if (!/^\d{1,2}:\d{2}$/.test(startTime)) {
      setError("出发时间格式需为 HH:mm");
      return;
    }

    setLoading(true);
    try {
      const response = await fetch(`/api/trips/${tripId}/origins`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dayIndex: day.dayIndex,
          originName: name.trim(),
          originType,
          lat: coords.lat,
          lng: coords.lng,
          startTime,
        }),
      });
      const data = (await response.json()) as {
        origin?: {
          dayIndex: number;
          originName: string;
          originType: string;
          lat: number;
          lng: number;
          startTime: string;
        };
        days?: UiDay[] | null;
        message?: string;
        error?: string;
      };
      if (!response.ok || !data.origin) {
        throw new Error(data.error ?? "保存出发点失败");
      }
      onSaved(
        {
          dayIndex: data.origin.dayIndex,
          name: data.origin.originName,
          type: data.origin.originType,
          lat: data.origin.lat,
          lng: data.origin.lng,
          startTime: data.origin.startTime,
        },
        data.days ?? null,
        data.message ?? "出发点已更新",
      );
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : "保存出发点失败",
      );
    } finally {
      setLoading(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/40 px-4 py-8 backdrop-blur-sm">
      <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <p className="text-sm font-semibold text-slate-900">
              🚩 Day {day.dayIndex} 当日出发点
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {formatDayLabel(day.date)} · 出发点会作为当天路线的第一站（Sequence 0）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div>
            <label className="text-[11px] font-medium text-slate-500">
              出发点名称
            </label>
            <div className="mt-1">
              <PlaceSearchInput
                value={name}
                onChange={setName}
                onPick={(suggestion) => {
                  setName(suggestion.title);
                  setCoords({ lat: suggestion.lat, lng: suggestion.lng });
                  setOriginType("CUSTOM");
                }}
                proximity={proximity}
                destination={destination}
                placeholder="搜索机场 / 酒店 / 民宿，例如：仁川国际机场、明洞酒店"
              />
            </div>
            {coords && (
              <p className="mt-1.5 inline-flex items-center gap-1 rounded-lg bg-slate-50 px-2 py-1 text-[11px] text-slate-500">
                <MapPin className="h-3 w-3" />
                {coords.lat.toFixed(5)}, {coords.lng.toFixed(5)}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] font-medium text-slate-500">
                出发点类型
              </label>
              <div className="mt-1 flex gap-1">
                {ORIGIN_TYPES.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setOriginType(option.value)}
                    className={cn(
                      "flex-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition",
                      originType === option.value
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:bg-indigo-50",
                    )}
                  >
                    {ORIGIN_TYPE_EMOJI[option.value]} {option.label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="text-[11px] font-medium text-slate-500">
                出发时间（当地时间）
              </label>
              <div className="relative mt-1">
                <Clock className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="time"
                  value={startTime}
                  onChange={(event) => setStartTime(event.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                />
              </div>
            </div>
          </div>

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-600">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-60"
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
            保存并重算当天行程
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
