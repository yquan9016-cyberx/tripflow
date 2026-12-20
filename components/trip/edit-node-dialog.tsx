"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, MapPin, Pencil, X } from "lucide-react";

import { PlaceSearchInput } from "@/components/trip/place-search";
import type { UiDay, UiItem } from "@/components/trip/types";
import { formatLocalTime } from "@/components/trip/utils";
import { useTripTimeZone } from "@/components/trip/trip-time-zone";
import { parseZonedInput, zonedInputValue } from "@/src/lib/timezone";
import { cn } from "@/lib/utils";

/** ISO 时间 → datetime-local 需要的当地日期时间 */
function toLocalInput(value: string, timeZone: string): string {
  return zonedInputValue(new Date(value), timeZone);
}

export function EditNodeDialog({
  open,
  item,
  tripId,
  destination,
  days,
  onClose,
  onSaved,
}: {
  open: boolean;
  item: UiItem | null;
  tripId: string;
  destination: string;
  days: UiDay[];
  onClose: () => void;
  onSaved: (days: UiDay[], message: string) => void;
}) {
  const [mounted, setMounted] = useState(false);
  const timeZone = useTripTimeZone();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [duration, setDuration] = useState("60");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(
    null,
  );
  /** 重新选中 Google 地点时记录 Place ID */
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [imageUrl, setImageUrl] = useState("");
  const [imageTouched, setImageTouched] = useState(false);
  const [photoLoading, setPhotoLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const originalAddress = useMemo(() => item?.node.address ?? "", [item]);

  /** 旅行日期范围（目的地时区），用于约束固定锚点时间 */
  const tripDateRange = useMemo(() => {
    if (days.length === 0) return null;
    const sorted = [...days].sort((a, b) => a.dayIndex - b.dayIndex);
    const toDay = (iso: string) => zonedInputValue(new Date(iso), timeZone).slice(0, 10);
    return {
      min: `${toDay(sorted[0].date)}T00:00`,
      max: `${toDay(sorted[sorted.length - 1].date)}T23:59`,
    };
  }, [days, timeZone]);

  useEffect(() => {
    if (!open || !item) return;
    setName(item.node.name);
    setAddress(item.node.address ?? "");
    setImageUrl(item.node.imageUrl ?? "");
    setImageTouched(false);
    setDuration(String(item.node.estimatedDurationMin));
    setStartTime(toLocalInput(item.arrivalTime, timeZone));
    setEndTime(toLocalInput(item.departureTime, timeZone));
    setCoords(null);
    setPlaceId(null);
    setError(null);
    setLoading(false);
  }, [open, item, timeZone]);

  if (!open || !item || !mounted) return null;

  const refreshPhoto = async () => {
    setPhotoLoading(true);
    try {
      const response = await fetch(
        `/api/places/photo?name=${encodeURIComponent(name.trim() || item.node.name)}` +
          `&category=${encodeURIComponent(item.node.category)}` +
          `&destination=${encodeURIComponent(destination)}` +
          `&lat=${item.node.lat}&lng=${item.node.lng}&refresh=1`,
      );
      const data = (await response.json()) as { imageUrl?: string };
      if (data.imageUrl) {
        setImageUrl(data.imageUrl);
        setImageTouched(true);
      }
    } catch {
      // 静默失败，保留原图
    } finally {
      setPhotoLoading(false);
    }
  };

  const submit = async () => {
    setError(null);
    if (!name.trim()) {
      setError("地点名称不能为空");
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
    if (address.trim() !== originalAddress.trim() && !coords) {
      setError("地址已修改，请从建议中选择一项，或使用目的地中心坐标继续");
      return;
    }

    let fixedStartIso: string | undefined;
    let fixedEndIso: string | undefined;
    if (item.node.nodeType === "FIXED_ANCHOR") {
      if (!startTime || !endTime) {
        setError("固定锚点需要填写开始与结束时间");
        return;
      }
      if (
        tripDateRange &&
        (startTime < tripDateRange.min ||
          startTime > tripDateRange.max ||
          endTime < tripDateRange.min ||
          endTime > tripDateRange.max)
      ) {
        setError("固定锚点时间超出旅行日期范围，请检查日期");
        return;
      }
      const start = parseZonedInput(startTime, timeZone);
      const end = parseZonedInput(endTime, timeZone);
      if (!start || !end) {
        setError("时间格式不正确");
        return;
      }
      if (end.getTime() <= start.getTime()) {
        setError("结束时间必须晚于开始时间");
        return;
      }
      fixedStartIso = start.toISOString();
      fixedEndIso = end.toISOString();
    }

    setLoading(true);
    try {
      // 未手动改图时：改名则清空旧配图（由卡片按新地点自动重新取图），否则保留原图
      const nextImageUrl = imageTouched
        ? imageUrl.trim() || null
        : name.trim() !== item.node.name
          ? null
          : (item.node.imageUrl ?? null);
      const body: Record<string, unknown> = {
        name: name.trim(),
        address: address.trim() || null,
        imageUrl: nextImageUrl,
        estimatedDurationMin: durationValue,
      };
      if (fixedStartIso && fixedEndIso) {
        body.fixedStartTime = fixedStartIso;
        body.fixedEndTime = fixedEndIso;
      }
      if (coords) {
        body.lat = coords.lat;
        body.lng = coords.lng;
        body.placeId = placeId;
      }
      const response = await fetch(
        `/api/trips/${tripId}/nodes/${item.node.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const data = (await response.json()) as {
        days?: UiDay[];
        warnings?: string[];
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "保存失败");
      }
      if (data.days) {
        onSaved(
          data.days,
          (data.warnings?.length ?? 0) > 0
            ? `节点已更新，路线重新计算完成（${data.warnings?.length} 条预警）`
            : "节点已更新，路线与时间轴已重新计算",
        );
      } else {
        onSaved([], "节点已更新");
      }
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : "保存失败，请重试",
      );
    } finally {
      setLoading(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-sm sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="关闭编辑弹窗"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div className="relative z-10 max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5">
          <div>
            <p className="flex items-center gap-2 text-lg font-semibold text-slate-900">
              <Pencil className="h-4 w-4 text-indigo-500" />
              编辑行程节点
            </p>
            <p className="mt-1 text-xs text-slate-500">
              修改名称、地址、停留时长或时间；保存后自动重算当天路线与时间轴。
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
          <label className="block">
            <span className="text-xs font-medium text-slate-600">地点名称</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
            />
          </label>

          <div>
            <span className="text-xs font-medium text-slate-600">
              地址（多语言模糊搜索）
            </span>
            <div className="mt-2">
              <PlaceSearchInput
                value={address}
                onChange={(next) => {
                  setAddress(next);
                  setCoords(null);
                  setPlaceId(null);
                }}
                onPick={(suggestion) => {
                  setAddress(suggestion.subtitle);
                  setCoords({ lat: suggestion.lat, lng: suggestion.lng });
                  setPlaceId(suggestion.placeId ?? null);
                }}
                proximity={{
                  lat: item.node.lat,
                  lng: item.node.lng,
                }}
                destination={destination}
              />
            </div>
            {coords ? (
              <p className="mt-2 flex items-center gap-1 text-[11px] text-emerald-600">
                <MapPin className="h-3 w-3" />
                已同步坐标 {coords.lat.toFixed(5)}, {coords.lng.toFixed(5)}
                <span className="text-slate-400">
                  {placeId ? "· Google 真实地点" : "· 兜底数据源"}
                </span>
              </p>
            ) : (
              <p className="mt-2 flex items-center gap-1 text-[11px] text-slate-400">
                <MapPin className="h-3 w-3" />
                当前坐标 {item.node.lat.toFixed(5)}, {item.node.lng.toFixed(5)}
                <span>
                  {item.node.placeId ? "· Google 真实坐标" : "· 兜底估算坐标"}
                </span>
              </p>
            )}
          </div>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">
              封面配图（可粘贴图片链接）
            </span>
            <div className="mt-2 flex gap-2">
              <input
                value={imageUrl}
                onChange={(event) => {
                  setImageUrl(event.target.value);
                  setImageTouched(true);
                }}
                placeholder="https://..."
                className="h-10 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
              <button
                type="button"
                onClick={refreshPhoto}
                disabled={photoLoading}
                className="shrink-0 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-600 transition hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-600 disabled:opacity-60"
              >
                {photoLoading ? "获取中…" : "换一张"}
              </button>
            </div>
            {imageUrl && (
              <img
                src={imageUrl}
                alt="节点封面预览"
                className="mt-2 h-24 w-full rounded-xl border border-slate-200 object-cover"
              />
            )}
          </label>

          <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-3.5">
            <p className="text-xs font-medium text-slate-600">时间安排</p>
            {item.node.nodeType === "FIXED_ANCHOR" ? (
              <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-[11px] text-slate-500">
                    开始时间（当地时间）
                  </span>
                  <input
                    type="datetime-local"
                    value={startTime}
                    onChange={(event) => setStartTime(event.target.value)}
                    min={tripDateRange?.min}
                    max={tripDateRange?.max}
                    className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-slate-500">
                    结束时间（当地时间）
                  </span>
                  <input
                    type="datetime-local"
                    value={endTime}
                    onChange={(event) => setEndTime(event.target.value)}
                    min={tripDateRange?.min}
                    max={tripDateRange?.max}
                    className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                  />
                </label>
                <p className="text-[11px] leading-relaxed text-slate-400 sm:col-span-2">
                  固定锚点时间不可被路线引擎移动；改到其他日期会自动移到当天并重排。
                  {tripDateRange &&
                    `时间需在 ${tripDateRange.min.slice(0, 10)} ~ ${tripDateRange.max.slice(0, 10)} 内。`}
                </p>
              </div>
            ) : (
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                当前 {formatLocalTime(item.arrivalTime, timeZone)} –{" "}
                {formatLocalTime(item.departureTime, timeZone)}，由路线引擎按顺序计算；
                可调整停留时长或拖动卡片顺序，保存后自动重算。
              </p>
            )}
          </div>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">
              建议停留（分钟）
            </span>
            <input
              type="number"
              min={5}
              max={720}
              value={duration}
              onChange={(event) => setDuration(event.target.value)}
              className="mt-2 h-10 w-32 rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
            />
          </label>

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
              <Pencil className="h-4 w-4" />
            )}
            保存并重算路线
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
