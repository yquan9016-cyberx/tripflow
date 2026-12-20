"use client";

import { useEffect, useRef, useState } from "react";
import {
  CalendarDays,
  ClipboardPaste,
  Loader2,
  MapPin,
  Plane,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";

import { TextImportPanel } from "@/components/dashboard/text-import-panel";
import type { DashboardTrip } from "@/src/lib/trips";
import type { GeoPlace } from "@/src/services/geocode";
import { buildDestinationLabel } from "@/src/lib/trips";
import { cn } from "@/lib/utils";

const TRANSIT_OPTIONS = [
  { value: "TRANSIT", emoji: "🚇", label: "公共交通优先" },
  { value: "WALK", emoji: "🚶", label: "步行探索为主" },
  { value: "TAXI", emoji: "🚗", label: "自驾 / 打车优先" },
] as const;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function toDateInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function countDays(start: string, end: string): number {
  const a = new Date(`${start}T00:00:00Z`).getTime();
  const b = new Date(`${end}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return 0;
  return Math.round((b - a) / 86_400_000) + 1;
}

export function CreateTripModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (trip: DashboardTrip) => void;
}) {
  const today = new Date();
  const defaultStart = toDateInput(addDays(today, 14));
  const defaultEnd = toDateInput(addDays(today, 17));

  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"manual" | "text">("manual");
  const router = useRouter();
  const [results, setResults] = useState<GeoPlace[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<GeoPlace | null>(null);
  const [title, setTitle] = useState("");
  const [startDate, setStartDate] = useState(defaultStart);
  const [endDate, setEndDate] = useState(defaultEnd);
  const [transitPreference, setTransitPreference] = useState<string>("TRANSIT");
  const [arrivalName, setArrivalName] = useState("");
  const [hotelName, setHotelName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const skipSearchRef = useRef(false);
  const requestIdRef = useRef(0);

  const totalDays = countDays(startDate, endDate);
  const cityLabel = selected?.name ?? "";

  // 关闭时重置表单
  useEffect(() => {
    if (open) return;
    setQuery("");
    setTab("manual");
    setResults([]);
    setSelected(null);
    setTitle("");
    setStartDate(defaultStart);
    setEndDate(defaultEnd);
    setTransitPreference("TRANSIT");
    setArrivalName("");
    setHotelName("");
    setError(null);
    setSubmitting(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", handleKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  // 目的地联想（300ms 防抖）
  useEffect(() => {
    if (!open) return;
    const keyword = query.trim();
    if (skipSearchRef.current) {
      skipSearchRef.current = false;
      return;
    }
    if (keyword.length < 1) {
      setResults([]);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const requestId = ++requestIdRef.current;
      try {
        const response = await fetch(
          `/api/places/geocode?q=${encodeURIComponent(keyword)}`,
          { signal: controller.signal },
        );
        if (!response.ok) throw new Error("目的地检索失败");
        const json = (await response.json()) as { places?: GeoPlace[] };
        if (requestId !== requestIdRef.current) return;
        setResults(json.places ?? []);
        setError(null);
      } catch {
        if (controller.signal.aborted) return;
        setResults([]);
      } finally {
        if (requestId === requestIdRef.current) setSearching(false);
      }
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, open]);

  const pickDestination = (place: GeoPlace) => {
    skipSearchRef.current = true;
    setSelected(place);
    setQuery(place.name);
    setResults([]);
    setSearching(false);
    setError(null);
  };

  const handleSubmit = async () => {
    if (!selected) {
      setError("请先检索并选择目的地城市");
      return;
    }
    if (totalDays < 1) {
      setError("结束日期不能早于开始日期");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      // 直接传日历日期（YYYY-MM-DD），由服务端按目的地时区解析成当地零点
      const response = await fetch("/api/trips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim() || undefined,
          destination: buildDestinationLabel(selected.name, selected.country),
          centerLat: selected.lat,
          centerLng: selected.lng,
          startDate,
          endDate,
          transitPreference,
          arrivalName: arrivalName.trim() || undefined,
          hotelName: hotelName.trim() || undefined,
        }),
      });
      const json = (await response.json().catch(() => null)) as
        | { trip?: DashboardTrip; error?: string }
        | null;
      if (!response.ok || !json?.trip) {
        throw new Error(json?.error ?? "创建行程失败，请稍后重试");
      }
      onCreated(json.trip);
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : "创建行程失败",
      );
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/30 p-0 backdrop-blur-sm sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="关闭弹窗"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default"
      />
      <div className="relative z-10 flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-white/70 bg-white/90 shadow-2xl backdrop-blur-xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-violet-600">
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">Create a new journey</span>
            </p>
            <h2 className="mt-0.5 text-lg font-semibold tracking-tight text-slate-900">
              新建全球旅程
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl bg-slate-100/80 p-1">
            <button
              type="button"
              onClick={() => setTab("manual")}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium transition",
                tab === "manual"
                  ? "bg-white text-slate-800 shadow-sm"
                  : "text-slate-500 hover:text-slate-700",
              )}
            >
              <MapPin className="h-3.5 w-3.5" />
              空白 / 手动创建
            </button>
            <button
              type="button"
              onClick={() => setTab("text")}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium transition",
                tab === "text"
                  ? "bg-white text-violet-700 shadow-sm"
                  : "text-slate-500 hover:text-slate-700",
              )}
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              粘贴文字智能导入
            </button>
          </div>

          {tab === "text" ? (
            <TextImportPanel
              mode="create"
              onCancel={onClose}
              onDone={({ tripId }) => {
                onClose();
                router.push(`/trips/${tripId}`);
              }}
            />
          ) : (
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600">
                全球目的地
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  autoFocus
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setSelected(null);
                  }}
                  placeholder="输入城市或国家，如 东京 / Paris / 首尔 / 雷克雅未克"
                  className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-9 text-sm text-slate-800 outline-none transition focus:border-violet-400 focus:ring-2 focus:ring-violet-100"
                />
                {searching && (
                  <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-slate-400" />
                )}
              </div>

              {results.length > 0 && (
                <div className="relative">
                  <ul className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
                    {results.map((place) => (
                      <li key={place.id}>
                        <button
                          type="button"
                          onClick={() => pickDestination(place)}
                          className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left transition hover:bg-violet-50"
                        >
                          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-500" />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-slate-800">
                                {place.name}
                              </span>
                              {place.country && (
                                <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                                  {place.country}
                                </span>
                              )}
                            </span>
                            {place.localName && (
                              <span className="mt-0.5 block truncate text-[11px] text-violet-500/80">
                                {place.localName}
                              </span>
                            )}
                            <span className="mt-0.5 block truncate text-[11px] text-slate-400">
                              {place.region
                                ? `${place.region} · ${place.address}`
                                : place.address}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {selected && (
                <p className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-violet-50 px-2.5 py-1 text-[11px] text-violet-700">
                  <MapPin className="h-3 w-3" />
                  已锁定 {selected.name}
                  {selected.country ? ` · ${selected.country}` : ""}
                  <span className="tabular-nums text-violet-400">
                    {selected.lat.toFixed(3)}, {selected.lng.toFixed(3)}
                  </span>
                </p>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600">
                旅程名称
              </label>
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={80}
                placeholder={
                  cityLabel && totalDays > 0
                    ? `留空自动生成：${cityLabel} ${totalDays} 日漫步`
                    : "留空将按目的地与天数自动生成"
                }
                className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none transition focus:border-violet-400 focus:ring-2 focus:ring-violet-100"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-600">
                  出行日期
                </label>
                <span className="inline-flex items-center gap-1 text-[11px] tabular-nums text-slate-500">
                  <CalendarDays className="h-3 w-3 text-slate-400" />
                  共 {totalDays > 0 ? totalDays : 0} 天
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={startDate}
                  onChange={(event) => {
                    setStartDate(event.target.value);
                    if (event.target.value > endDate) {
                      setEndDate(event.target.value);
                    }
                  }}
                  className="h-10 w-full rounded-xl border border-slate-200 bg-white px-2.5 text-sm tabular-nums text-slate-800 outline-none transition focus:border-violet-400 focus:ring-2 focus:ring-violet-100"
                />
                <input
                  type="date"
                  value={endDate}
                  min={startDate}
                  onChange={(event) => setEndDate(event.target.value)}
                  className="h-10 w-full rounded-xl border border-slate-200 bg-white px-2.5 text-sm tabular-nums text-slate-800 outline-none transition focus:border-violet-400 focus:ring-2 focus:ring-violet-100"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600">
                默认交通偏好
              </label>
              <div className="grid grid-cols-3 gap-2">
                {TRANSIT_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setTransitPreference(option.value)}
                    className={cn(
                      "rounded-xl border px-2 py-2 text-center text-[11px] transition",
                      transitPreference === option.value
                        ? "border-violet-300 bg-violet-50 text-violet-700 shadow-sm"
                        : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50",
                    )}
                  >
                    <span className="block text-base leading-none">
                      {option.emoji}
                    </span>
                    <span className="mt-1 block font-medium">
                      {option.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-3">
              <p className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
                <Plane className="h-3.5 w-3.5 text-slate-400" />
                每日默认出发点（可选）
              </p>
              <p className="mt-1 text-[11px] text-slate-400">
                填写首日抵达机场 / 车站与入住酒店，系统会自动解析坐标并写入每日出发点，也可稍后在工作台设置。
              </p>
              <div className="mt-2 grid gap-2">
                <input
                  value={arrivalName}
                  onChange={(event) => setArrivalName(event.target.value)}
                  placeholder="首日抵达：如 仁川国际机场 T1 / 成田机场"
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800 outline-none transition focus:border-violet-400 focus:ring-2 focus:ring-violet-100"
                />
                <input
                  value={hotelName}
                  onChange={(event) => setHotelName(event.target.value)}
                  placeholder="入住酒店：如 明洞乐天酒店"
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800 outline-none transition focus:border-violet-400 focus:ring-2 focus:ring-violet-100"
                />
              </div>
            </div>

            {error && (
              <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-600">
                {error}
              </p>
            )}
          </div>
          )}
        </div>

        {tab === "manual" && (
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 bg-white/80 px-5 py-3.5">
          <p className="min-w-0 flex-1 break-words text-[11px] leading-snug text-slate-400">
            {selected
              ? `${selected.name}${selected.country ? ` · ${selected.country}` : ""} · ${totalDays > 0 ? totalDays : 0} 天`
              : "选择目的地后即可创建"}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={submitting || !selected}
              className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {submitting ? "正在创建…" : "创建并进入工作台"}
            </button>
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
