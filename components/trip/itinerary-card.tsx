"use client";

import { useEffect, useState, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlertTriangle,
  CarTaxiFront,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  CreditCard,
  Footprints,
  GripVertical,
  Loader2,
  Lock,
  MapPin,
  MoreHorizontal,
  Pencil,
  PlusCircle,
  Sparkles,
  Store,
  TimerReset,
  TrainFront,
  Trash2,
  Unlock,
  Utensils,
} from "lucide-react";

import type {
  UiDirectionMode,
  UiDirections,
  UiDirectionStep,
  UiItem,
  UiNavigationLink,
} from "@/components/trip/types";
import { buildExternalNavLinks } from "@/src/lib/navLinks";
import {
  MAP_BRAND_SHORT,
  MapBrandIcon,
  brandFromId,
} from "@/components/trip/map-brand-icon";
import {
  CATEGORY_EMOJI,
  CATEGORY_LABEL,
  describeOpeningHours,
  formatDistance,
  formatLocalTime,
  formatMinutes,
  riskLevel,
  TRANSIT_LABEL,
  type NearbyFacility,
} from "@/components/trip/utils";
import { useTripTimeZone } from "@/components/trip/trip-time-zone";
import { cn } from "@/lib/utils";

const RoutePreviewMap = dynamic(
  () =>
    import("@/components/trip/route-preview-map").then(
      (mod) => mod.RoutePreviewMap,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-44 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-[10px] text-slate-400">
        路线地图加载中…
      </div>
    ),
  },
);

const FACILITY_ICON: Record<string, typeof Store> = {
  便利店: Store,
  超市: Store,
  餐厅: Utensils,
  咖啡馆: Utensils,
  药房: CreditCard,
  ATM: CreditCard,
  加油站: CarTaxiFront,
  公交站: TrainFront,
  车站: TrainFront,
};

/** 右下清晰 → 左上方向，到卡片中线（50%）即完全透明的斜向遮罩 */
const PHOTO_MASK =
  "linear-gradient(315deg, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.45) 25%, rgba(0,0,0,0) 50%)";

/** 图片加载失败时的静态渐变兜底 */
const PHOTO_GRADIENT =
  "linear-gradient(135deg, #f8fafc 0%, #eef2ff 45%, #e0f2fe 70%, #fce7f3 100%)";

/** 同一节点在会话内只请求一次配图 */
const photoCache = new Map<string, string>();
const photoInFlight = new Map<string, Promise<string | null>>();

export function SortableItineraryCard({
  item,
  dayDate,
  expanded,
  selected,
  isPast,
  quickFix,
  onSelect,
  onToggle,
  onQuickFix,
  onEdit,
  onDelete,
  onToggleComplete,
  onToggleLock,
  destination,
  addingNearbyId,
  onAddNearby,
}: {
  item: UiItem;
  dayDate: string;
  expanded: boolean;
  selected: boolean;
  isPast: boolean;
  quickFix: "EARLIER" | "TAXI" | null;
  onSelect: () => void;
  onToggle: () => void;
  onQuickFix: (action: "EARLIER" | "TAXI") => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleComplete: () => void;
  onToggleLock: () => void;
  destination?: string;
  addingNearbyId?: string | null;
  onAddNearby?: (facility: NearbyFacility) => void;
}) {
  const anchor = item.node.nodeType === "FIXED_ANCHOR";
  const timeZone = useTripTimeZone();
  // 配图按「地点名 + 类别 + 目的地 + 坐标」缓存：地点被改名/挪位后会自然重新取图
  const photoKey =
    `${item.node.name}|${item.node.category}|${destination ?? ""}` +
    `|${item.node.lat.toFixed(4)},${item.node.lng.toFixed(4)}`;
  const [photo, setPhoto] = useState<{ key: string; url: string | null }>(
    () => ({ key: photoKey, url: item.node.imageUrl ?? null }),
  );
  const [photoFailed, setPhotoFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{
    top: number;
    right: number;
  } | null>(null);
  const imageUrl = photo.key === photoKey ? photo.url : null;

  useEffect(() => {
    setPhotoFailed(false);
  }, [photoKey, item.node.imageUrl]);

  useEffect(() => {
    if (item.node.imageUrl) {
      photoCache.set(photoKey, item.node.imageUrl);
      setPhoto({ key: photoKey, url: item.node.imageUrl });
      return;
    }
    const cached = photoCache.get(photoKey);
    if (cached) {
      setPhoto({ key: photoKey, url: cached });
      return;
    }
    let active = true;
    const existing = photoInFlight.get(photoKey);
    const request =
      existing ??
      (async () => {
        const response = await fetch(
          `/api/places/photo?name=${encodeURIComponent(item.node.name)}` +
            `&category=${encodeURIComponent(item.node.category)}` +
            `&destination=${encodeURIComponent(destination ?? "")}` +
            `&lat=${item.node.lat}&lng=${item.node.lng}` +
            `&nodeId=${encodeURIComponent(item.node.id)}`,
        );
        const data = (await response.json()) as { imageUrl?: string };
        return data.imageUrl ?? null;
      })();
    photoInFlight.set(photoKey, request);
    request
      .then((url) => {
        if (!url) return;
        photoCache.set(photoKey, url);
        if (active) setPhoto({ key: photoKey, url });
      })
      .catch(() => undefined)
      .finally(() => photoInFlight.delete(photoKey));
    return () => {
      active = false;
    };
  }, [photoKey, item.node.imageUrl, item.node.name, item.node.category, item.node.id, destination]);

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: item.id,
    disabled: anchor,
  });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 40 : undefined,
  };

  const [facilities, setFacilities] = useState<NearbyFacility[]>([]);
  const [nearbyLoading, setNearbyLoading] = useState(false);
  const [nearbyFailed, setNearbyFailed] = useState(false);
  /** 附近搜索：6 类节点标签筛选（空 = 综合） */
  const [nearbyCategory, setNearbyCategory] = useState("");
  /** 附近搜索：检索半径（米） */
  const [nearbyRadius, setNearbyRadius] = useState(800);
  /** 结果来源：google / osm / empty / unavailable */
  const [nearbySource, setNearbySource] = useState("");

  // 展开时才向 Google Places / OpenStreetMap 实时检索周边设施，避免一次性打满请求
  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    setNearbyLoading(true);
    setNearbyFailed(false);
    const params = new URLSearchParams({
      lat: String(item.node.lat),
      lng: String(item.node.lng),
      radius: String(nearbyRadius),
    });
    if (nearbyCategory) params.set("category", nearbyCategory);
    fetch(`/api/places/nearby?${params.toString()}`)
      .then((response) => (response.ok ? response.json() : null))
      .then(
        (
          json: {
            facilities?: NearbyFacility[];
            source?: string;
          } | null,
        ) => {
          if (cancelled) return;
          setFacilities(json?.facilities ?? []);
          setNearbySource(json?.source ?? "");
          setNearbyFailed(!json || json.source === "unavailable");
        },
      )
      .catch(() => {
        if (!cancelled) setNearbyFailed(true);
      })
      .finally(() => {
        if (!cancelled) setNearbyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    expanded,
    item.node.lat,
    item.node.lng,
    nearbyRadius,
    nearbyCategory,
  ]);

  const copyAddress = async () => {
    if (!item.node.address) return;
    try {
      await navigator.clipboard.writeText(item.node.address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // 浏览器未授权剪贴板时静默忽略
    }
  };

  const openMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenuPos({
      top: rect.bottom + 6,
      right: Math.max(8, window.innerWidth - rect.right),
    });
    setMenuOpen(true);
  };

  return (
    <div ref={setNodeRef} id={`item-${item.id}`} style={style}>
      <article
        onClick={onSelect}
        className={cn(
          "group relative cursor-pointer overflow-hidden rounded-2xl border bg-white p-4 shadow-sm transition-all",
          anchor
            ? "border-rose-200 bg-gradient-to-br from-rose-50/70 via-white to-white"
            : "border-slate-200 hover:border-indigo-200 hover:shadow-md",
          selected && "ring-2 ring-indigo-500 ring-offset-2",
          // 拖拽时原位变成虚线占位，真正的卡片由 DragOverlay 跟随手指
          isDragging &&
            "border-2 border-dashed border-violet-300 bg-violet-50/50 shadow-none",
          isPast && "opacity-80",
        )}
      >
        {anchor && (
          <span
            aria-hidden
            className="absolute inset-y-0 left-0 w-1 rounded-l-2xl bg-rose-500"
          />
        )}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 h-full w-full overflow-hidden"
          style={{
            maskImage: PHOTO_MASK,
            WebkitMaskImage: PHOTO_MASK,
          }}
        >
          {photoFailed && (
            <div
              className="h-full w-full opacity-80"
              style={{ backgroundImage: PHOTO_GRADIENT }}
            />
          )}
          {imageUrl && !photoFailed && (
            <img
              src={imageUrl}
              alt=""
              loading="lazy"
              onError={() => setPhotoFailed(true)}
              className={cn(
                "h-full w-full object-cover object-center contrast-105 transition-transform duration-700 ease-out will-change-transform group-hover:scale-105",
                item.node.status === "COMPLETED"
                  ? "saturate-[.85]"
                  : "saturate-110",
                isDragging && "opacity-0",
              )}
            />
          )}
        </div>
        {isDragging && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <span className="rounded-full border border-violet-200/80 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-violet-700 shadow-sm backdrop-blur">
              松手后自动重排
            </span>
          </div>
        )}
        <div className="relative z-10 flex items-start justify-between gap-2 sm:gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-2 sm:gap-3">
            <div className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[10px] font-semibold sm:flex sm:h-11 sm:w-11">
              <span className="text-sm leading-none sm:text-base">
                {CATEGORY_EMOJI[item.node.category] ?? "📍"}
              </span>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="whitespace-nowrap font-mono text-[13px] font-semibold text-slate-900 sm:text-sm">
                  {formatLocalTime(item.arrivalTime, timeZone)} –{" "}
                  {formatLocalTime(item.departureTime, timeZone)}
                </span>
                {anchor ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                    <Lock className="h-3 w-3" />
                    固定锚点
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                    可调整
                  </span>
                )}
                <span className="rounded-full border border-slate-200 px-2 py-0.5 text-[10px] text-slate-600">
                  {CATEGORY_LABEL[item.node.category] ?? item.node.category}
                </span>
                {item.node.placeId ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700"
                    title={`Google Place ID：${item.node.placeId}`}
                  >
                    <MapPin className="h-3 w-3" />
                    真实坐标
                  </span>
                ) : (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-500"
                    title="坐标来自兜底数据源，可在「编辑节点」中重新搜索地点获取真实坐标"
                  >
                    <MapPin className="h-3 w-3" />
                    估算坐标
                  </span>
                )}
                {item.node.role === "HOTEL_CHECKOUT" && (
                  <span className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                    退房寄存
                  </span>
                )}
                {item.node.transitionNote && (
                  <span className="inline-flex items-center rounded-full border border-violet-200/80 bg-violet-50 px-2 py-0.5 text-[10px] font-medium text-violet-700">
                    {item.node.transitionNote}
                  </span>
                )}
                {item.node.status === "COMPLETED" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" />
                    已完成
                  </span>
                )}
                {isPast && item.node.status !== "COMPLETED" && (
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-500">
                    已锁定
                  </span>
                )}
              </div>
              <h3 className="mt-1 truncate text-base font-semibold text-slate-900">
                {item.node.name}
              </h3>
              {item.node.address && (
                <p className="mt-0.5 flex items-start gap-1 text-xs text-slate-500">
                  <MapPin className="mt-0.5 h-3 w-3 shrink-0" />
                  <span className="min-w-0 break-keep sm:whitespace-nowrap">
                    {item.node.address}
                  </span>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      void copyAddress();
                    }}
                    className={cn(
                      "shrink-0 rounded-md p-0.5 transition",
                      copied
                        ? "text-emerald-600"
                        : "text-slate-400 hover:bg-slate-100 hover:text-slate-600",
                    )}
                    aria-label={copied ? "已复制地址" : "复制地址"}
                    title={copied ? "已复制地址" : "复制地址"}
                  >
                    {copied ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                </p>
              )}
            </div>
          </div>

          <div className="relative flex shrink-0 items-center gap-0.5 rounded-xl border border-white/40 bg-white/75 p-1 shadow-sm backdrop-blur-md sm:gap-1 dark:border-slate-700/50 dark:bg-slate-900/75">
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onToggleComplete();
              }}
              className={cn(
                "inline-flex h-9 w-9 items-center justify-center gap-1 rounded-lg border text-[11px] font-medium transition sm:h-auto sm:w-auto sm:px-2 sm:py-1",
                item.node.status === "COMPLETED"
                  ? "border-emerald-500 bg-emerald-500 text-white sm:border-emerald-200 sm:bg-emerald-50 sm:text-emerald-700 sm:hover:bg-emerald-100"
                  : "border-slate-200 bg-white text-slate-500 hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700",
              )}
              aria-label={
                item.node.status === "COMPLETED" ? "取消打卡" : "打卡完成"
              }
              title={
                item.node.status === "COMPLETED"
                  ? "撤销打卡，恢复为未完成"
                  : "标记该节点已打卡完成，动态重排时将锁定"
              }
            >
              <CheckCircle2 className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              <span className="hidden sm:inline">
                {item.node.status === "COMPLETED" ? "已打卡" : "打卡完成"}
              </span>
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onEdit();
              }}
              className="hidden items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 text-slate-400 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-600 sm:inline-flex"
              aria-label="编辑节点"
              title="编辑节点"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onDelete();
              }}
              className="hidden items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 text-slate-400 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600 sm:inline-flex"
              aria-label="删除节点"
              title="删除节点"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onToggleLock();
              }}
              className={cn(
                "inline-flex h-9 w-9 items-center justify-center gap-1 rounded-lg border text-[11px] font-medium transition sm:h-auto sm:w-auto sm:px-2 sm:py-1",
                anchor
                  ? "border-rose-500 bg-rose-500 text-white sm:border-rose-200 sm:bg-rose-50 sm:text-rose-600 sm:hover:bg-rose-100"
                  : "border-slate-200 bg-white text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600",
              )}
              aria-label={anchor ? "取消锁定，恢复为可调整节点" : "锁定为固定锚点"}
              title={
                anchor
                  ? "取消锁定后可自由拖动或参与智能重排"
                  : "锁定为固定锚点，保留当前时间点"
              }
            >
              {anchor ? (
                <>
                  <Lock className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                  <span className="hidden sm:inline">已锁定为锚点</span>
                </>
              ) : (
                <>
                  <Unlock className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                  <span className="hidden sm:inline">锁定为锚点</span>
                </>
              )}
            </button>
            {anchor ? (
              <span className="hidden items-center gap-1 rounded-lg border border-dashed border-rose-200 bg-white px-2 py-1 text-[11px] text-rose-300 sm:inline-flex">
                <Lock className="h-3.5 w-3.5" />
                不可拖动
              </span>
            ) : (
              <button
                type="button"
                {...attributes}
                {...listeners}
                onClick={(event) => event.stopPropagation()}
                className="inline-flex h-9 w-9 cursor-grab touch-none items-center justify-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 text-[11px] font-medium text-indigo-600 transition hover:border-indigo-300 hover:bg-indigo-100 active:cursor-grabbing sm:h-auto sm:w-auto sm:px-2 sm:py-1"
                aria-label="拖拽调整顺序"
                title="按住拖动：同天排序或跨天移动"
              >
                <GripVertical className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                <span className="hidden sm:inline">拖动</span>
              </button>
            )}
            <button
              type="button"
              onClick={openMenu}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 sm:hidden"
              aria-label="更多操作"
              aria-expanded={menuOpen}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="relative z-10 mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600 [text-shadow:0_1px_2px_rgba(255,255,255,0.9)] dark:text-slate-300">
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" />
            建议停留 {formatMinutes(item.node.estimatedDurationMin)}
          </span>
          <span className="inline-flex items-center gap-1">
            <TimerReset className="h-3.5 w-3.5" />
            {describeOpeningHours(item.node.openingHours, dayDate, timeZone)}
          </span>
          {item.transitDurationMin > 0 && (
            <span className="inline-flex items-center gap-1">
              <TrainFront className="h-3.5 w-3.5" />
              上一站 {TRANSIT_LABEL[item.transitMode] ?? item.transitMode}{" "}
              {item.transitDurationMin} 分钟 ·{" "}
              {formatDistance(item.transitDistanceMeters)}
            </span>
          )}
        </div>

        {item.riskWarning && (
          <div
            className={cn(
              "relative z-10 mt-3 rounded-xl border px-3 py-2.5 shadow-sm backdrop-blur-md",
              riskLevel(item.riskWarning) === "danger"
                ? "border-red-200 bg-red-50/90 text-red-800"
                : "border-amber-200 bg-amber-50/90 text-amber-800",
            )}
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-xs leading-relaxed">{item.riskWarning}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onQuickFix("EARLIER");
                    }}
                    className="rounded-lg border border-current/20 bg-white/70 px-2 py-1 text-[11px] font-medium transition hover:bg-white"
                  >
                    {quickFix === "EARLIER" ? "已标记提前出发" : "提前出发"}
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onQuickFix("TAXI");
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-current/20 bg-white/70 px-2 py-1 text-[11px] font-medium transition hover:bg-white"
                  >
                    <CarTaxiFront className="h-3 w-3" />
                    {quickFix === "TAXI" ? "已标记打车" : "改乘打车"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onToggle();
          }}
          className="relative z-10 mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 transition hover:text-indigo-600 dark:text-slate-300 dark:hover:text-indigo-300"
        >
          <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
          为什么这么安排？
          {expanded ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </button>

        {expanded && (
          <div className="relative z-10 mt-3 space-y-3 rounded-xl border border-white/40 bg-white/80 p-3 shadow-sm backdrop-blur-md dark:border-slate-700/50 dark:bg-slate-900/75">
            <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 p-3">
              <p className="text-[11px] font-semibold text-indigo-700">
                AI 规划理由
              </p>
              <p className="mt-1 text-xs leading-relaxed text-slate-700">
                {item.aiExplanation ?? "该节点暂未生成解释。"}
              </p>
            </div>
            <div>
              <p className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                附近设施
                <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-normal text-slate-400">
                  {nearbySource === "google"
                    ? "Google Places 实时"
                    : "OpenStreetMap 实时"}
                </span>
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1">
                {[
                  { value: "", label: "综合" },
                  { value: "ATTRACTION", label: "景点" },
                  { value: "RESTAURANT", label: "餐厅" },
                  { value: "SHOPPING", label: "购物" },
                  { value: "SHOW", label: "演出" },
                  { value: "HOTEL", label: "酒店" },
                  { value: "TRANSPORT", label: "交通" },
                ].map((option) => (
                  <button
                    key={option.value || "all"}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setNearbyCategory(option.value);
                    }}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[10px] transition",
                      nearbyCategory === option.value
                        ? "border-indigo-300 bg-indigo-50 text-indigo-600"
                        : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50",
                    )}
                  >
                    {option.label}
                  </button>
                ))}
                <select
                  value={nearbyRadius}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => setNearbyRadius(Number(event.target.value))}
                  className="ml-auto h-6 rounded-full border border-slate-200 bg-white px-1.5 text-[10px] text-slate-500 focus:border-indigo-400 focus:outline-none"
                  title="检索半径"
                >
                  <option value={300}>300 m</option>
                  <option value={800}>800 m</option>
                  <option value={1500}>1.5 km</option>
                  <option value={3000}>3 km</option>
                </select>
              </div>
              {nearbyLoading && (
                <p className="mt-2 flex items-center gap-1.5 text-[10px] text-slate-400">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  正在检索真实周边设施…
                </p>
              )}
              {!nearbyLoading && facilities.length === 0 && (
                <p className="mt-2 rounded-lg border border-dashed border-slate-200 bg-slate-50/60 px-2.5 py-2 text-[10px] text-slate-400">
                  {nearbyFailed
                    ? "周边检索暂不可用，请稍后重试"
                    : `当前数据源未收录该位置 ${nearbyRadius} 米内的设施，可扩大检索半径`}
                </p>
              )}
              <div className="mt-2 space-y-2">
                {facilities.map((facility) => {
                  const Icon = FACILITY_ICON[facility.type] ?? MapPin;
                  const links = buildExternalNavLinks({
                    from: { lat: item.node.lat, lng: item.node.lng },
                    to: { lat: facility.lat, lng: facility.lng },
                    fromName: item.node.name,
                    toName: facility.nameEn || facility.name,
                    destination,
                    mode: "WALK",
                  });
                  const primary =
                    links.find((link) => link.id === "google") ?? links[0];
                  const secondary = links.filter(
                    (link) => link.id !== "google",
                  );
                  const adding = addingNearbyId === facility.id;
                  return (
                    <div
                      key={facility.id}
                      className="rounded-lg border border-slate-100 bg-white p-2.5"
                    >
                      <div className="flex items-start gap-2">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-600">
                          <Icon className="h-3.5 w-3.5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[11px] font-semibold text-slate-700">
                            {facility.name}
                          </p>
                          {(facility.address || facility.nameEn !== facility.name) && (
                            <p className="truncate text-[9px] text-slate-400">
                              {facility.address || facility.nameEn}
                            </p>
                          )}
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10px] text-slate-400">
                            <span>{facility.type}</span>
                            {typeof facility.rating === "number" && (
                              <span className="rounded bg-amber-50 px-1 py-0.5 text-[9px] text-amber-600">
                                ★ {facility.rating.toFixed(1)}
                                {facility.ratingCount
                                  ? ` (${facility.ratingCount})`
                                  : ""}
                              </span>
                            )}
                            <span>
                              距此 {formatDistance(facility.distanceMeters)} ·
                              步行约 {facility.walkMinutes} 分钟
                            </span>
                            <span className="rounded bg-emerald-50 px-1 py-0.5 text-[9px] text-emerald-600">
                              {facility.openStatus}
                            </span>
                          </p>
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1">
                        {primary && (
                          <a
                            href={primary.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-1 text-[10px] font-semibold text-white transition hover:bg-slate-800"
                          >
                            <MapBrandIcon
                              brand="google"
                              className="h-3.5 w-3.5"
                            />
                            <span className="hidden sm:inline">
                              Google 导航
                            </span>
                            <span className="sm:hidden">Google</span>
                          </a>
                        )}
                        {secondary.map((link) => {
                          const brand = brandFromId(link.id);
                          if (!brand) return null;
                          return (
                            <a
                              key={link.id}
                              href={link.url}
                              target="_blank"
                              rel="noreferrer"
                              title={link.label}
                              className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[9px] text-slate-600 transition hover:bg-slate-50"
                            >
                              <MapBrandIcon
                                brand={brand}
                                className="h-3 w-3 text-[8px]"
                              />
                              <span className="hidden sm:inline">
                                {link.label}
                              </span>
                              <span className="sm:hidden">
                                {MAP_BRAND_SHORT[brand]}
                              </span>
                            </a>
                          );
                        })}
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            onAddNearby?.(facility);
                          }}
                          disabled={!onAddNearby || adding}
                          className="ml-auto inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-medium text-indigo-600 transition hover:bg-indigo-100 disabled:opacity-60"
                        >
                          {adding ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <PlusCircle className="h-3 w-3" />
                          )}
                          顺路加入
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </article>

      {menuOpen &&
        menuPos &&
        createPortal(
          <>
            <button
              type="button"
              aria-label="关闭更多操作菜单"
              onClick={() => setMenuOpen(false)}
              className="fixed inset-0 z-[190] cursor-default"
            />
            <div
              className="fixed z-[200] w-48 overflow-hidden rounded-xl border border-slate-200 bg-white/95 shadow-xl backdrop-blur-md"
              style={{ top: menuPos.top, right: menuPos.right }}
            >
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onEdit();
                }}
                className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs text-slate-700 transition hover:bg-slate-50"
              >
                <Pencil className="h-3.5 w-3.5 text-slate-500" />
                编辑地点与时间
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onDelete();
                }}
                className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs text-rose-600 transition hover:bg-rose-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除此节点
              </button>
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}

export function TransitConnector({
  mode,
  durationMin,
  distanceMeters,
  fromLabel,
  fromName,
  toName,
  from,
  to,
  destination,
  onSwitchMode,
  onFocus,
}: {
  mode: string;
  durationMin: number;
  distanceMeters: number;
  fromLabel?: string;
  fromName?: string;
  toName?: string;
  from?: { lat: number; lng: number };
  to?: { lat: number; lng: number };
  destination?: string;
  onSwitchMode: (
    next: "WALK" | "TRANSIT" | "TAXI",
  ) => Promise<void> | void;
  onFocus?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [details, setDetails] = useState<UiDirections | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [activeTab, setActiveTab] = useState<"steps" | "map">("map");
  const normalized = mode === "DRIVING" ? "TAXI" : mode;
  const currentMode: UiDirectionMode =
    normalized === "WALK"
      ? "WALK"
      : normalized === "TRANSIT"
        ? "TRANSIT"
        : "DRIVING";
  const Icon =
    normalized === "WALK"
      ? Footprints
      : normalized === "TAXI"
        ? CarTaxiFront
        : TrainFront;
  const tone =
    normalized === "WALK"
      ? "border-emerald-200 bg-emerald-50/70 text-emerald-700"
      : normalized === "TAXI"
        ? "border-blue-200 bg-blue-50/70 text-blue-700"
        : "border-indigo-200 bg-indigo-50/70 text-indigo-700";

  const fromLat = from?.lat;
  const fromLng = from?.lng;
  const toLat = to?.lat;
  const toLng = to?.lng;

  // 展开时拉取三种模式的真实导航耗时与路线详情
  useEffect(() => {
    if (!open || details || detailLoading) return;
    if (
      fromLat === undefined ||
      fromLng === undefined ||
      toLat === undefined ||
      toLng === undefined
    ) {
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    fetch("/api/directions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from: { lat: fromLat, lng: fromLng },
        to: { lat: toLat, lng: toLng },
        destination,
        fromName,
        toName,
      }),
    })
      .then((response) =>
        response.ok
          ? (response.json() as Promise<UiDirections>)
          : Promise.reject(new Error("导航详情获取失败")),
      )
      .then((data) => {
        if (!cancelled) setDetails(data);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setDetailError(
            error instanceof Error ? error.message : "导航详情获取失败",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    details,
    detailLoading,
    fromLat,
    fromLng,
    toLat,
    toLng,
    destination,
    fromName,
    toName,
  ]);

  const options = [
    { value: "WALK" as const, key: "WALK" as const, label: "步行", emoji: "🚶" },
    {
      value: "TRANSIT" as const,
      key: "TRANSIT" as const,
      label: "公交/地铁",
      emoji: "🚇",
    },
    {
      value: "TAXI" as const,
      key: "DRIVING" as const,
      label: "打车",
      emoji: "🚗",
    },
  ];

  const switchTo = async (next: "WALK" | "TRANSIT" | "TAXI") => {
    if (next === normalized) {
      setOpen(false);
      return;
    }
    setPending(next);
    try {
      await onSwitchMode(next);
      setDetails(null);
      setOpen(false);
    } finally {
      setPending(null);
    }
  };

  const option = details?.modes[currentMode] ?? null;
  const navLinks: UiNavigationLink[] =
    details?.navigationLinks?.[currentMode] ??
    (from && to
      ? [
          {
            id: "google",
            label: "Google Maps",
            emoji: "🗺️",
            url: googleNavUrl(from, to, currentMode),
          },
        ]
      : []);
  const primaryNav =
    navLinks.find((link) => link.id === "google") ?? navLinks[0] ?? null;
  const googleEmbedKey =
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? "";
  const embedUrl =
    from && to && googleEmbedKey
      ? "https://www.google.com/maps/embed/v1/directions" +
        `?key=${encodeURIComponent(googleEmbedKey)}` +
        `&origin=${from.lat},${from.lng}&destination=${to.lat},${to.lng}` +
        `&mode=${currentMode === "WALK" ? "walking" : currentMode === "TRANSIT" ? "transit" : "driving"}` +
        `&language=zh-CN&zoom=13`
      : null;

  const navLinkButtons =
    navLinks.length > 0 ? (
      <div className="flex flex-wrap gap-1">
        {navLinks.map((link) => {
          const brand = brandFromId(link.id);
          if (!brand) return null;
          const primary = brand === "google";
          return (
            <a
              key={link.id}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              title={link.label}
              className={cn(
                "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-medium transition",
                primary
                  ? "border-slate-900 bg-slate-900 text-white hover:bg-slate-800"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50",
              )}
            >
              <MapBrandIcon brand={brand} className="h-3.5 w-3.5 text-[9px]" />
              <span className="hidden sm:inline">
                {primary ? "Google 导航" : link.label}
              </span>
              <span className="sm:hidden">{MAP_BRAND_SHORT[brand]}</span>
            </a>
          );
        })}
      </div>
    ) : null;

  const primaryCta =
    currentMode !== "TRANSIT" && primaryNav ? (
      <a
        href={primaryNav.url}
        target="_blank"
        rel="noreferrer"
        className="flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-2 py-1.5 text-[10px] font-semibold text-white transition hover:bg-slate-800"
      >
        <MapBrandIcon brand="google" className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">
          {currentMode === "DRIVING"
            ? "打开 Google Maps 开始实时语音导航"
            : "打开 Google Maps 开始实时导航"}
        </span>
        <span className="sm:hidden">Google 导航</span>
      </a>
    ) : null;
  const toggleKey = (key: string) => {
    setExpandedKeys((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div className="relative py-1 pl-4">
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          onFocus?.();
          setOpen((previous) => !previous);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onFocus?.();
            setOpen((previous) => !previous);
          }
        }}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-xl border px-2.5 py-1.5 text-left transition hover:shadow-sm",
          tone,
        )}
        title="点击查看导航详情 / 切换交通方式"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/70 bg-white shadow-sm">
          <Icon className="h-3.5 w-3.5" />
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium">
          {fromLabel ? `${fromLabel} → ` : ""}
          {TRANSIT_LABEL[normalized] ?? normalized} · 约 {durationMin} 分钟 ·{" "}
          {formatDistance(distanceMeters)}
        </span>
        {from && to && (
          <a
            href={googleNavUrl(from, to, currentMode)}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => event.stopPropagation()}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-medium text-slate-600 shadow-sm transition hover:text-indigo-600"
            title="在 Google Maps 中打开实时导航"
          >
            <MapBrandIcon brand="google" className="h-3 w-3" />
            去导航
          </a>
        )}
        <span className="shrink-0 rounded-full bg-white/80 px-2 py-0.5 text-[10px] text-slate-500">
          查看详情
        </span>
      </div>

      {open && (
        <div className="mt-1.5 space-y-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            {options.map((option) => {
              const active = option.value === normalized;
              const loading = pending === option.value;
              const optionDuration = details?.modes[option.key]?.durationMin;
              return (
                <button
                  key={option.value}
                  type="button"
                  disabled={pending !== null}
                  onClick={(event) => {
                    event.stopPropagation();
                    void switchTo(option.value);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition disabled:opacity-60",
                    active
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:bg-indigo-50",
                  )}
                >
                  {loading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <span>{option.emoji}</span>
                  )}
                  {option.label}
                  {optionDuration !== undefined && (
                    <span className="text-[10px] opacity-80">
                      {optionDuration}m
                    </span>
                  )}
                  {active && <span className="text-[10px] opacity-70">当前</span>}
                </button>
              );
            })}
            <span className="ml-auto text-[10px] text-slate-400">
              {pending !== null
                ? "正在重算时间轴…"
                : "切换后自动重算后续时间"}
            </span>
          </div>

          {detailLoading && (
            <p className="flex items-center gap-1 text-[10px] text-slate-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              正在获取真实路网导航…
            </p>
          )}
          {detailError && (
            <p className="text-[10px] text-rose-500">{detailError}</p>
          )}
          {details && option && (
            <div className="space-y-1.5 border-t border-slate-100 pt-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-medium text-slate-600">
                  {option.summary}
                </p>
                {option.source === "estimate" && (
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[9px] text-amber-600">
                    估算数据
                  </span>
                )}
              </div>

              <div className="flex gap-1 rounded-lg bg-slate-100 p-0.5">
                {(
                  [
                    { key: "steps" as const, label: "🧭 分步导航" },
                    { key: "map" as const, label: "🗺️ 实景路线" },
                  ]
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setActiveTab(tab.key);
                    }}
                    className={cn(
                      "flex-1 rounded-md px-2 py-1 text-[10px] font-medium transition",
                      activeTab === tab.key
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-500 hover:text-slate-700",
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {activeTab === "steps" && (
                <>
              {navLinkButtons}
              {primaryCta}

              <ol className="space-y-1.5">
                {option.steps.map((step, index) => {
                  const key = `${index}-${step.mode}`;
                  const expanded = expandedKeys.has(key);
                  const expandedStops = expandedKeys.has(`${key}-stops`);
                  const isTransit =
                    step.mode === "SUBWAY" || step.mode === "BUS";
                  return (
                    <li
                      key={key}
                      className={cn(
                        "rounded-lg border p-1.5",
                        isTransit
                          ? "border-indigo-200 bg-indigo-50/50"
                          : "border-slate-100 bg-slate-50/60",
                      )}
                    >
                      <div className="flex items-start gap-1.5">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white text-[10px] shadow-sm">
                          {stepDirectionIcon(step)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p
                            className={cn(
                              "text-[11px] font-medium",
                              isTransit ? "text-indigo-900" : "text-slate-700",
                            )}
                          >
                            {step.instruction}
                          </p>
                          <p className="mt-0.5 text-[10px] text-slate-500">
                            {formatDistance(step.distanceMeters)} · 约{" "}
                            {step.durationMin} 分钟
                          </p>

                          {isTransit && (
                            <div className="mt-1 space-y-0.5 text-[10px] text-slate-600">
                              {step.lineName && (
                                <p>
                                  线路：
                                  <span className="font-semibold text-indigo-700">
                                    {step.lineName}
                                  </span>
                                  {step.headsign ? ` · ${step.headsign}` : ""}
                                </p>
                              )}
                              {(step.boardStop || step.alightStop) && (
                                <p>
                                  {step.boardStop ?? "上车站"}
                                  <span className="mx-1 text-slate-400">→</span>
                                  {step.alightStop ?? "下车站"}
                                </p>
                              )}
                              {step.stopCount !== undefined && (
                                <p>共 {step.stopCount} 站</p>
                              )}
                              {step.stops && step.stops.length > 0 ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      toggleKey(`${key}-stops`);
                                    }}
                                    className="text-[10px] font-medium text-indigo-600 hover:underline"
                                  >
                                    {expandedStops
                                      ? "收起途经站"
                                      : `展开查看途经 ${step.stops.length} 站`}
                                  </button>
                                  {expandedStops && (
                                    <p className="rounded bg-white/80 px-1.5 py-1 text-[10px] leading-relaxed text-slate-600">
                                      {step.stops.join(" → ")}
                                    </p>
                                  )}
                                </>
                              ) : step.stopsNote ? (
                                <p className="text-[10px] text-slate-400">
                                  {step.stopsNote}
                                </p>
                              ) : null}
                            </div>
                          )}

                          {step.mode === "WALK" &&
                            step.subSteps &&
                            step.subSteps.length > 0 && (
                              <>
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    toggleKey(key);
                                  }}
                                  className="mt-0.5 text-[10px] font-medium text-slate-500 hover:underline"
                                >
                                  {expanded
                                    ? "收起路口提示"
                                    : `展开 ${step.subSteps.length} 条步行提示`}
                                </button>
                                {expanded && (
                                  <ol className="mt-0.5 space-y-0.5">
                                    {step.subSteps.map((sub, subIndex) => (
                                      <li
                                        key={`${key}-sub-${subIndex}`}
                                        className="text-[10px] leading-relaxed text-slate-500"
                                      >
                                        {subIndex + 1}.{" "}
                                        {turnArrow(sub.instruction)}{" "}
                                        {sub.instruction}
                                        <span className="ml-1 text-slate-400">
                                          ({formatDistance(sub.distanceMeters)})
                                        </span>
                                      </li>
                                    ))}
                                  </ol>
                                )}
                              </>
                            )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
                </>
              )}

              {activeTab === "map" && (
                <div className="space-y-1.5">
                  {embedUrl ? (
                    <iframe
                      title="Google Maps 实景路线"
                      src={embedUrl}
                      loading="lazy"
                      referrerPolicy="no-referrer-when-downgrade"
                      allowFullScreen
                      className="h-56 w-full rounded-lg border border-slate-200"
                    />
                  ) : (
                    <>
                      {from && to && option ? (
                        <>
                          <RoutePreviewMap
                            from={from}
                            to={to}
                            mode={currentMode}
                            geometry={option.geometry.coordinates}
                            segments={option.segments}
                          />
                          <p className="text-[10px] leading-relaxed text-slate-400">
                            未配置 NEXT_PUBLIC_GOOGLE_MAPS_API_KEY，当前展示 Mapbox 真实路网；配置后此处会替换为 Google 实时路况视图。
                          </p>
                        </>
                      ) : (
                        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-6 text-center text-[10px] text-slate-400">
                          路线地图暂不可用
                        </div>
                      )}
                    </>
                  )}
                  {navLinkButtons}
                  {primaryCta}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Google Maps 通用导航深链（与后端生成规则保持一致） */
function googleNavUrl(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  mode: UiDirectionMode,
): string {
  const travelmode =
    mode === "WALK" ? "walking" : mode === "TRANSIT" ? "transit" : "driving";
  return (
    `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}` +
    `&destination=${to.lat},${to.lng}&travelmode=${travelmode}&dir_action=navigate`
  );
}

/** 步骤主图标：公交/驾车直接用车种，步行按转弯方向显示 */
function stepDirectionIcon(step: UiDirectionStep): string {
  if (step.mode === "SUBWAY") return "🚇";
  if (step.mode === "BUS") return "🚌";
  if (step.mode === "DRIVE") return "🚗";
  const text = `${step.instruction} ${(step.subSteps ?? [])
    .map((sub) => sub.instruction)
    .join(" ")}`;
  return turnArrow(text);
}

/** 路口/步行提示的方向箭头 */
function turnArrow(instruction: string): string {
  if (/左转|向左|靠左|left/i.test(instruction)) return "⬅️";
  if (/右转|向右|靠右|right/i.test(instruction)) return "➡️";
  if (/掉头|回转|u.?turn/i.test(instruction)) return "🔄";
  if (/到达|抵达|destination/i.test(instruction)) return "🏁";
  if (/楼梯|stairs|上坡|下坡/i.test(instruction)) return "🪜";
  return "⬆️";
}
