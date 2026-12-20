"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, Loader2, MapPin, PlusCircle, X } from "lucide-react";

import { PlaceSearchInput } from "@/components/trip/place-search";
import type { UiDay } from "@/components/trip/types";
import { formatLocalDate } from "@/components/trip/utils";
import { useTripTimeZone } from "@/components/trip/trip-time-zone";
import { parseZonedInput, zonedInputValue } from "@/src/lib/timezone";
import {
  CATEGORY_META,
  NODE_CATEGORIES,
  defaultDurationFor,
  inferCategory,
  toDbCategory,
  type NodeCategory,
} from "@/src/lib/categories";
import { cn } from "@/lib/utils";

const CATEGORY_OPTIONS = NODE_CATEGORIES.map((value) => ({
  value,
  label: CATEGORY_META[value].label,
}));

/** ISO 时间 → datetime-local 需要的当地日期时间 */
function toLocalInput(iso: string, time: string, timeZone: string): string {
  const dateKey = zonedInputValue(new Date(iso), timeZone).slice(0, 10);
  return `${dateKey}T${time}`;
}

export function AddNodeDialog({
  open,
  tripId,
  destination,
  days,
  defaultDay,
  onClose,
  onSaved,
}: {
  open: boolean;
  tripId: string;
  destination: string;
  days: UiDay[];
  defaultDay: number | null;
  onClose: () => void;
  onSaved: (days: UiDay[], message: string, dayIndex?: number) => void;
}) {
  const [mounted, setMounted] = useState(false);
  const timeZone = useTripTimeZone();
  const [nodeType, setNodeType] = useState<"ADJUSTABLE" | "FIXED_ANCHOR">(
    "ADJUSTABLE",
  );
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(
    null,
  );
  /** 选中 Google 地点时记录 Place ID，用于坐标来源标识与后续导航 */
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [category, setCategory] = useState<NodeCategory>("ATTRACTION");
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [duration, setDuration] = useState("90");
  const [durationTouched, setDurationTouched] = useState(false);
  const [daySelect, setDaySelect] = useState<string>("AUTO");
  const [anchorStart, setAnchorStart] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  /** 名称/地址变化时自动预选分类与默认时长；用户手动改过分类后不再覆盖 */
  const applyInference = (nextName: string, nextAddress: string) => {
    const text = `${nextName} ${nextAddress}`.trim();
    if (!text) return;
    const inferred = inferCategory(text);
    if (!categoryTouched) setCategory(inferred);
    if (!durationTouched) {
      setDuration(
        String(defaultDurationFor(categoryTouched ? category : inferred, text)),
      );
    }
  };

  const proximity = useMemo(() => {
    const items = days.flatMap((day) => day.items);
    const hotel = items.find((item) => item.node.category === "HOTEL");
    const anchor =
      items.find((item) => item.node.nodeType === "FIXED_ANCHOR") ?? items[0];
    const source = hotel ?? anchor;
    return source
      ? { lat: source.node.lat, lng: source.node.lng }
      : { lat: 37.5665, lng: 126.978 };
  }, [days]);

  /** 旅行日期范围（目的地时区），用于约束固定锚点时间 */
  const tripDateRange = useMemo(() => {
    if (days.length === 0) return null;
    const sorted = [...days].sort((a, b) => a.dayIndex - b.dayIndex);
    return {
      min: toLocalInput(sorted[0].date, "00:00", timeZone),
      max: toLocalInput(sorted[sorted.length - 1].date, "23:59", timeZone),
    };
  }, [days, timeZone]);

  const selectNodeType = (value: "ADJUSTABLE" | "FIXED_ANCHOR") => {
    setNodeType(value);
    if (value === "FIXED_ANCHOR" && !anchorStart) {
      const target =
        days.find((day) => day.dayIndex === defaultDay) ?? days[0];
      if (target) setAnchorStart(toLocalInput(target.date, "19:00", timeZone));
    }
  };

  useEffect(() => {
    if (!open) return;
    setNodeType("ADJUSTABLE");
    setName("");
    setAddress("");
    setCoords(null);
    setPlaceId(null);
    setCategory("ATTRACTION");
    setCategoryTouched(false);
    setDuration("90");
    setDurationTouched(false);
    setDaySelect(defaultDay ? String(defaultDay) : "AUTO");
    setAnchorStart("");
    setError(null);
    setLoading(false);
  }, [open, defaultDay]);

  if (!open || !mounted) return null;

  const submit = async () => {
    setError(null);
    if (!name.trim()) {
      setError("请输入地点名称");
      return;
    }
    if (!coords) {
      setError("请选择地址建议，或使用目的地中心坐标继续");
      return;
    }
    const durationValue = Number(duration);
    if (
      !Number.isInteger(durationValue) ||
      durationValue < 5 ||
      durationValue > 720
    ) {
      setError("停留时长需为 5-720 的整数分钟");
      return;
    }
    let fixedStartTime: string | undefined;
    let fixedEndTime: string | undefined;
    if (nodeType === "FIXED_ANCHOR") {
      if (!anchorStart) {
        setError("固定锚点需要填写开始时间");
        return;
      }
      if (
        tripDateRange &&
        (anchorStart < tripDateRange.min || anchorStart > tripDateRange.max)
      ) {
        setError("固定锚点时间超出旅行日期范围，请检查日期是否选错");
        return;
      }
      const start = parseZonedInput(anchorStart, timeZone);
      if (!start) {
        setError("开始时间格式不正确");
        return;
      }
      fixedStartTime = start.toISOString();
      fixedEndTime = new Date(
        start.getTime() + durationValue * 60_000,
      ).toISOString();
    }

    setLoading(true);
    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
        category: toDbCategory(category),
        nodeType,
        address: address.trim() || null,
        lat: coords.lat,
        lng: coords.lng,
        placeId: placeId,
        estimatedDurationMin: durationValue,
        dayIndex: daySelect === "AUTO" ? "AUTO" : Number(daySelect),
      };
      if (fixedStartTime && fixedEndTime) {
        body.fixedStartTime = fixedStartTime;
        body.fixedEndTime = fixedEndTime;
      }
      const response = await fetch(`/api/trips/${tripId}/nodes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json()) as {
        days?: UiDay[];
        warnings?: string[];
        dayIndex?: number;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "添加节点失败");
      }
      if (data.days) {
        onSaved(
          data.days,
          (data.warnings?.length ?? 0) > 0
            ? `已添加「${name.trim()}」，路线重算完成（${data.warnings?.length} 条预警）`
            : `已添加「${name.trim()}」并重新计算路线`,
          data.dayIndex,
        );
      } else {
        onSaved([], `已添加「${name.trim()}」，请先生成行程后自动排入`);
      }
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : "添加失败，请重试",
      );
    } finally {
      setLoading(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-sm sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="关闭添加弹窗"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div className="relative z-10 max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5">
          <div>
            <p className="flex items-center gap-2 text-lg font-semibold text-slate-900">
              <PlusCircle className="h-4 w-4 text-indigo-500" />
              添加地点 / 锚点
            </p>
            <p className="mt-1 text-xs text-slate-500">
              自动插入当天最优顺路位置，并重算时间轴、交通耗时与缓冲预警。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 px-6 py-5">
          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-slate-100 p-1">
            {(
              [
                { value: "ADJUSTABLE", label: "可调整地点" },
                { value: "FIXED_ANCHOR", label: "固定锚点" },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => selectNodeType(option.value)}
                className={cn(
                  "rounded-xl px-3 py-2 text-sm font-medium transition",
                  nodeType === option.value
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-500 hover:text-slate-700",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div>
            <span className="text-xs font-medium text-slate-600">
              地点搜索（多语言 + 店名/地址）
            </span>
            <div className="mt-2">
              <PlaceSearchInput
                value={address}
                onChange={(next) => {
                  setAddress(next);
                  setCoords(null);
                  setPlaceId(null);
                  applyInference(name, next);
                }}
                onPick={(suggestion) => {
                  const nextName = name.trim() || suggestion.title;
                  setAddress(suggestion.subtitle);
                  setCoords({ lat: suggestion.lat, lng: suggestion.lng });
                  setPlaceId(suggestion.placeId ?? null);
                  setName(nextName);
                  applyInference(nextName, suggestion.subtitle);
                }}
                proximity={proximity}
                destination={destination}
              />
            </div>
            {coords && (
              <p className="mt-2 flex items-center gap-1 text-[11px] text-emerald-600">
                <MapPin className="h-3 w-3" />
                已同步坐标 {coords.lat.toFixed(5)}, {coords.lng.toFixed(5)}
                <span className="text-slate-400">
                  {placeId ? "· Google 真实地点" : "· 兜底数据源"}
                </span>
              </p>
            )}
          </div>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">地点名称</span>
            <input
              value={name}
              onChange={(event) => {
                const next = event.target.value;
                setName(next);
                applyInference(next, address);
              }}
              placeholder="选择地址后自动填充，可手动修改"
              className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-slate-600">类别</span>
              <select
                value={category}
                onChange={(event) => {
                  const next = event.target.value as NodeCategory;
                  setCategory(next);
                  setCategoryTouched(true);
                  if (!durationTouched) {
                    setDuration(
                      String(defaultDurationFor(next, `${name} ${address}`)),
                    );
                  }
                }}
                className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              >
                {CATEGORY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">
                预计停留（分钟）
              </span>
              <input
                type="number"
                min={5}
                max={720}
                value={duration}
                onChange={(event) => {
                  setDuration(event.target.value);
                  setDurationTouched(true);
                }}
                className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
            </label>
          </div>

          <label className="block">
            <span className="flex items-center gap-1 text-xs font-medium text-slate-600">
              <CalendarDays className="h-3.5 w-3.5" />
              插入日期
            </span>
            <select
              value={daySelect}
              onChange={(event) => setDaySelect(event.target.value)}
              className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
            >
              <option value="AUTO">AI 自动分配最顺路的一天</option>
              {days.map((day) => (
                <option key={day.dayIndex} value={String(day.dayIndex)}>
                  Day {day.dayIndex} · {formatLocalDate(day.date, timeZone)}
                </option>
              ))}
            </select>
          </label>

          {nodeType === "FIXED_ANCHOR" && (
            <label className="block">
              <span className="text-xs font-medium text-slate-600">
                固定开始时间（当地时间）
              </span>
              <input
                type="datetime-local"
                value={anchorStart}
                onChange={(event) => setAnchorStart(event.target.value)}
                min={tripDateRange?.min}
                max={tripDateRange?.max}
                className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
              <span className="mt-1 block text-[11px] text-slate-400">
                结束时间按停留时长自动计算，锚点将按固定时间窗排期。
                {tripDateRange &&
                  `时间需落在旅行日期 ${tripDateRange.min.slice(0, 10)} ~ ${tripDateRange.max.slice(0, 10)}（当地时间）内。`}
              </span>
            </label>
          )}

          {error && (
            <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-sm text-slate-500 transition hover:bg-slate-100"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={loading}
            className={cn(
              "inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700",
              loading && "cursor-not-allowed opacity-60",
            )}
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <PlusCircle className="h-4 w-4" />
            )}
            确认添加
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
