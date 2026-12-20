"use client";

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type TouchEvent as ReactTouchEvent,
} from "react";
import Link from "next/link";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardPaste,
  Clock,
  CloudRain,
  GripVertical,
  Loader2,
  Map as MapIcon,
  MapPin,
  Pencil,
  PlusCircle,
  RefreshCw,
  Route,
  Share2,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";

import { TextImportPanel } from "@/components/dashboard/text-import-panel";
import { CoverPicker } from "@/components/dashboard/cover-picker";
import { ExportShareDialog } from "@/components/trip/export-share-dialog";
import { fallbackCoverFor } from "@/src/lib/landmark-covers";
import { coverObjectPosition } from "@/src/lib/cover-focus";
import {
  CITY_SWITCH_PREFIX,
  buildDayCityHints,
} from "@/src/lib/city-transition";
import { describeTimeZone } from "@/src/lib/timezone";
import { AddNodeDialog } from "@/components/trip/add-node-dialog";
import { DailyOriginDialog } from "@/components/trip/daily-origin-dialog";
import { EditNodeDialog } from "@/components/trip/edit-node-dialog";
import {
  SortableItineraryCard,
  TransitConnector,
} from "@/components/trip/itinerary-card";
import { ReplanDialog } from "@/components/trip/replan-dialog";
import type { UiDay, UiItem, UiOrigin, UiTrip } from "@/components/trip/types";
import { TripMap } from "@/components/trip/trip-map";
import {
  CATEGORY_EMOJI,
  CATEGORY_LABEL,
  formatDayLabel,
  formatLocalRange,
  formatLocalTime,
  formatMinutes,
  ORIGIN_TYPE_EMOJI,
  PACE_LABEL,
  TRANSIT_LABEL,
  type NearbyFacility,
} from "@/components/trip/utils";
import {
  TripTimeZoneProvider,
  useTripTimeZone,
} from "@/components/trip/trip-time-zone";
import { cn } from "@/lib/utils";

function normalizeDays(days: UiDay[]): UiDay[] {
  return [...days].sort((a, b) => a.dayIndex - b.dayIndex);
}

function DayPanel({
  day,
  origin,
  destination,
  open,
  onToggleOpen,
  cityNote,
  selectedId,
  expandedIds,
  quickFixes,
  onSelect,
  onToggleExpand,
  onQuickFix,
  onEdit,
  onDelete,
  onToggleComplete,
  onToggleLock,
  onEditOrigin,
  onSwitchTransit,
  onFocusLeg,
  addingNearbyId,
  onAddNearby,
  onAdd,
}: {
  day: UiDay;
  origin: UiOrigin | null;
  destination: string;
  open: boolean;
  onToggleOpen: () => void;
  /** 多城市行程的城市切换 / 当日驻留提示 */
  cityNote: string | null;
  selectedId: string | null;
  expandedIds: Set<string>;
  quickFixes: Record<string, "EARLIER" | "TAXI">;
  onSelect: (item: UiItem) => void;
  onToggleExpand: (id: string) => void;
  onQuickFix: (item: UiItem, action: "EARLIER" | "TAXI") => void;
  onEdit: (item: UiItem) => void;
  onDelete: (item: UiItem) => void;
  onToggleComplete: (item: UiItem) => void;
  onToggleLock: (item: UiItem) => void;
  onEditOrigin: () => void;
  onSwitchTransit: (
    item: UiItem,
    mode: "WALK" | "TRANSIT" | "TAXI",
  ) => Promise<void>;
  onFocusLeg: (index: number) => void;
  addingNearbyId: string | null;
  onAddNearby: (item: UiItem, facility: NearbyFacility) => void;
  onAdd: (dayIndex: number) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `day-${day.dayIndex}` });
  const timeZone = useTripTimeZone();
  const warningCount = day.items.filter((item) => item.riskWarning).length;

  return (
    <section
      ref={setNodeRef}
      id={`day-panel-${day.dayIndex}`}
      className={cn(
        "scroll-mt-24 rounded-2xl border bg-white/70 p-3 shadow-sm transition-all sm:scroll-mt-28 sm:p-4",
        isOver
          ? "border-violet-400 bg-violet-50/50 ring-2 ring-violet-200/70"
          : "border-slate-200",
      )}
    >
      <button
        type="button"
        onClick={onToggleOpen}
        className="flex w-full items-center justify-between gap-3 rounded-xl px-1 py-1.5 text-left"
      >
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-sm font-bold text-white">
            {day.dayIndex}
          </span>
          <div>
            <p className="text-sm font-semibold text-slate-900">
              Day {day.dayIndex}
              <span className="ml-2 font-normal text-slate-500">
                {formatDayLabel(day.date, timeZone)}
              </span>
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {day.items.length} 个节点
              {warningCount > 0 && (
                <span className="ml-2 inline-flex items-center gap-1 text-amber-600">
                  <AlertTriangle className="h-3 w-3" />
                  {warningCount} 条预警
                </span>
              )}
            </p>
            {cityNote && (
              <span
                className={cn(
                  "mt-1 inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[10px] font-medium backdrop-blur",
                  cityNote.startsWith(CITY_SWITCH_PREFIX)
                    ? "border-violet-200/80 bg-violet-50/90 text-violet-700"
                    : "border-white/70 bg-white/85 text-slate-600",
                )}
              >
                <MapPin className="h-2.5 w-2.5 shrink-0" />
                {cityNote}
              </span>
            )}
          </div>
        </div>
        {open ? (
          <ChevronUp className="h-4 w-4 text-slate-400" />
        ) : (
          <ChevronDown className="h-4 w-4 text-slate-400" />
        )}
      </button>

      {isOver && (
        <p className="mt-2 rounded-lg bg-violet-100/80 px-2.5 py-1 text-center text-[11px] font-medium text-violet-700">
          松手放到 Day {day.dayIndex}
        </p>
      )}

      {open && (
        <div className="mt-2">
          <div className="mb-2 rounded-xl border border-dashed border-amber-300 bg-amber-50/60 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                  🚩 当日出发点
                </p>
                {origin ? (
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-700">
                    <span className="text-sm font-semibold text-slate-900">
                      {origin.name}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-white px-1.5 py-0.5 text-[10px] text-amber-700">
                      {ORIGIN_TYPE_EMOJI[origin.type] ?? "📍"} {origin.startTime} 出发
                    </span>
                  </p>
                ) : (
                  <p className="mt-0.5 text-xs text-slate-500">
                    还没有设置出发地，可设置为酒店 / 机场 / 民宿
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onEditOrigin();
                }}
                className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-700 transition hover:bg-amber-100"
              >
                {origin ? "更换起点 / 修改时间" : "设置出发点"}
              </button>
            </div>
          </div>

          {day.items.length === 0 ? (
            <div
              className={cn(
                "flex flex-col items-center justify-center rounded-xl border border-dashed px-4 py-8 text-center",
                isOver
                  ? "border-indigo-400 bg-indigo-50/60"
                  : "border-slate-200 bg-slate-50/60",
              )}
            >
              <Route className="h-5 w-5 text-slate-300" />
              <p className="mt-2 text-xs text-slate-500">
                这一天还没有节点，可把左侧卡片拖到这里
              </p>
            </div>
          ) : (
            <SortableContext
              items={day.items.map((item) => item.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-1">
                {day.items.map((item, index) => {
                  const isPast =
                    new Date(item.departureTime).getTime() < Date.now();
                  return (
                    <div key={item.id}>
                      {(index > 0 || origin) && (
                        <TransitConnector
                          mode={item.transitMode}
                          durationMin={item.transitDurationMin}
                          distanceMeters={item.transitDistanceMeters}
                          fromLabel={index === 0 ? "出发点" : undefined}
                          fromName={
                            index === 0
                              ? origin?.name ?? "出发点"
                              : day.items[index - 1].node.name
                          }
                          toName={item.node.name}
                          from={
                            index === 0
                              ? origin
                                ? { lat: origin.lat, lng: origin.lng }
                                : undefined
                              : {
                                  lat: day.items[index - 1].node.lat,
                                  lng: day.items[index - 1].node.lng,
                                }
                          }
                          to={{ lat: item.node.lat, lng: item.node.lng }}
                          destination={destination}
                          onSwitchMode={(mode) =>
                            onSwitchTransit(item, mode)
                          }
                          onFocus={() => onFocusLeg(index)}
                        />
                      )}
                      <SortableItineraryCard
                        item={item}
                        dayDate={day.date}
                        expanded={expandedIds.has(item.id)}
                        selected={selectedId === item.id}
                        isPast={isPast}
                        quickFix={quickFixes[item.id] ?? null}
                        onSelect={() => onSelect(item)}
                        onToggle={() => onToggleExpand(item.id)}
                        onQuickFix={(action) => onQuickFix(item, action)}
                        onEdit={() => onEdit(item)}
                        onDelete={() => onDelete(item)}
                        onToggleComplete={() => onToggleComplete(item)}
                        onToggleLock={() => onToggleLock(item)}
                        destination={destination}
                        addingNearbyId={addingNearbyId}
                        onAddNearby={(facility) => onAddNearby(item, facility)}
                      />
                    </div>
                  );
                })}
              </div>
            </SortableContext>
          )}
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onAdd(day.dayIndex);
            }}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-200 bg-white/60 px-3 py-2 text-xs font-medium text-slate-500 transition hover:border-indigo-300 hover:bg-indigo-50/60 hover:text-indigo-600"
          >
            <PlusCircle className="h-3.5 w-3.5" />
            添加到当天
          </button>
        </div>
      )}
    </section>
  );
}

/** 行程摘要卡：桌面放在右侧栏，移动端收进底部抽屉 */
function TripSummaryCard({
  totalItems,
  totalAnchors,
  totalWarnings,
}: {
  totalItems: number;
  totalAnchors: number;
  totalWarnings: number;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
          <Sparkles className="h-4 w-4" />
        </span>
        <div>
          <p className="text-sm font-semibold text-slate-900">本次行程摘要</p>
          <p className="text-[11px] text-slate-500">
            Route Engine 确定性计算 · LLM 只负责解释文案
          </p>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-slate-50 px-2 py-2.5">
          <p className="text-lg font-semibold tabular-nums text-slate-900">
            {totalItems}
          </p>
          <p className="text-[10px] text-slate-500">总节点</p>
        </div>
        <div className="rounded-xl bg-slate-50 px-2 py-2.5">
          <p className="text-lg font-semibold tabular-nums text-rose-600">
            {totalAnchors}
          </p>
          <p className="text-[10px] text-slate-500">固定锚点</p>
        </div>
        <div className="rounded-xl bg-slate-50 px-2 py-2.5">
          <p className="text-lg font-semibold tabular-nums text-amber-600">
            {totalWarnings}
          </p>
          <p className="text-[10px] text-slate-500">缓冲预警</p>
        </div>
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-slate-400">
        拖拽卡片可调整同天顺序或跨天移动；松手后自动调用重排接口并刷新时间轴。
      </p>
    </div>
  );
}

export function TripWorkspace({
  trip,
  initialDays,
  initialOrigins,
}: {
  trip: UiTrip;
  initialDays: UiDay[];
  initialOrigins: UiOrigin[];
}) {
  const [days, setDays] = useState<UiDay[]>(() => normalizeDays(initialDays));
  const timeZone = trip.timeZone;
  const daysRef = useRef(days);
  const [origins, setOrigins] = useState<Record<number, UiOrigin>>(() =>
    Object.fromEntries(
      initialOrigins.map((origin) => [origin.dayIndex, origin]),
    ),
  );
  const [originDialogDay, setOriginDialogDay] = useState<number | null>(null);
  const [focusedLeg, setFocusedLeg] = useState<{
    dayIndex: number;
    index: number;
  } | null>(null);
  const dragSnapshotRef = useRef<UiDay[] | null>(null);
  const [activeDay, setActiveDay] = useState<number>(() => {
    const firstWithItems = initialDays.find((day) => day.items.length > 0);
    return firstWithItems?.dayIndex ?? 1;
  });
  const [openDays, setOpenDays] = useState<Set<number>>(() => {
    const open = initialDays
      .filter((day) => day.items.length > 0)
      .map((day) => day.dayIndex);
    return new Set(open.length ? open : [1]);
  });
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<UiItem | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addDefaultDay, setAddDefaultDay] = useState<number | null>(null);
  const [quickFixes, setQuickFixes] = useState<
    Record<string, "EARLIER" | "TAXI">
  >({});
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [replanOpen, setReplanOpen] = useState(false);
  const [title, setTitle] = useState(trip.title);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(trip.title);
  const [cover, setCover] = useState<string | null>(trip.coverImage);
  /** 封面构图焦点（object-position），与「我的全球旅程」卡片保持一致 */
  const [coverFocus, setCoverFocus] = useState(trip.coverFocus);
  const [coverOpen, setCoverOpen] = useState(false);
  const [coverBroken, setCoverBroken] = useState(false);
  const [mobileMapOpen, setMobileMapOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [dragOverDay, setDragOverDay] = useState<number | null>(null);
  /** 移动端左右滑动切天：记录起点与主轴方向，纵向滚动时不抢占手势 */
  const swipeRef = useRef<{ x: number; y: number; axis: "x" | "y" | null } | null>(
    null,
  );
  const [addingNearbyId, setAddingNearbyId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"append" | "create">("append");
  const router = useRouter();
  const [toast, setToast] = useState<{
    message: string;
    tone: "success" | "error" | "info";
  } | null>(null);

  useEffect(() => {
    daysRef.current = days;
  }, [days]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // 没有自定义封面时，按目的地自动取一张地标实景图作为横幅
  useEffect(() => {
    if (trip.coverImage) return;
    let cancelled = false;
    const params = new URLSearchParams({
      city: trip.city,
      destination: trip.destination,
    });
    fetch(`/api/places/cover?${params.toString()}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((json: { imageUrl?: string | null } | null) => {
        if (cancelled || !json?.imageUrl) return;
        setCover(json.imageUrl);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [trip.city, trip.destination, trip.coverImage]);

  const activeDayData =
    days.find((day) => day.dayIndex === activeDay) ?? days[0] ?? null;
  const totalWarnings = days.reduce(
    (sum, day) => sum + day.items.filter((item) => item.riskWarning).length,
    0,
  );
  const totalItems = days.reduce((sum, day) => sum + day.items.length, 0);
  const totalAnchors = days.reduce(
    (sum, day) =>
      sum +
      day.items.filter((item) => item.node.nodeType === "FIXED_ANCHOR").length,
    0,
  );

  // 多城市 / 跨城行程：按天聚合节点城市，生成「城市切换 / 当日驻留」胶囊文案
  const dayCityHints = useMemo(
    () =>
      buildDayCityHints(
        days.map((day) => day.items.map((item) => item.node.city)),
        trip.city || null,
      ),
    [days, trip.city],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const findDayIndex = (id: string): number | null => {
    if (id.startsWith("day-")) return Number(id.slice(4));
    for (const day of daysRef.current) {
      if (day.items.some((item) => item.id === id)) return day.dayIndex;
    }
    return null;
  };

  const updateDays = (next: UiDay[]) => {
    daysRef.current = next;
    setDays(next);
  };

  const persistOrder = async (nextDays: UiDay[], snapshot: UiDay[]) => {
    const payload = nextDays.flatMap((day) =>
      day.items.map((item, index) => ({
        id: item.id,
        dayIndex: day.dayIndex,
        sequenceOrder: index + 1,
      })),
    );
    if (payload.length === 0) return;

    setReordering(true);
    try {
      const response = await fetch(`/api/trips/${trip.id}/items/reorder`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: payload }),
      });
      const data = (await response.json()) as {
        days?: UiDay[];
        warnings?: string[];
        error?: string;
      };
      if (!response.ok || !data.days) {
        throw new Error(data.error ?? "重排失败");
      }
      updateDays(normalizeDays(data.days));
      setToast({
        message:
          (data.warnings?.length ?? 0) > 0
            ? `时间轴已更新，仍有 ${data.warnings?.length} 条预警`
            : "时间轴已更新",
        tone: "success",
      });
    } catch (error) {
      updateDays(snapshot);
      setToast({
        message: error instanceof Error ? error.message : "重排失败",
        tone: "error",
      });
    } finally {
      setReordering(false);
    }
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveDragId(String(event.active.id));
    setDragOverDay(null);
    dragSnapshotRef.current = daysRef.current;
  };

  const handleDragOver = (event: DragOverEvent) => {
    const { active, over } = event;
    if (!over) return;
    const activeId = String(active.id);
    const overId = String(over.id);
    setDragOverDay(findDayIndex(overId));
    const fromDay = findDayIndex(activeId);
    const toDay = findDayIndex(overId);
    if (fromDay === null || toDay === null || fromDay === toDay) return;

    const current = daysRef.current;
    const from = current.find((day) => day.dayIndex === fromDay);
    const item = from?.items.find((entry) => entry.id === activeId);
    if (!from || !item) return;
    if (item.node.nodeType === "FIXED_ANCHOR") return;

    const next = current.map((day) => {
      if (day.dayIndex === fromDay) {
        return {
          ...day,
          items: day.items.filter((entry) => entry.id !== activeId),
        };
      }
      if (day.dayIndex === toDay) {
        const items = [...day.items];
        const overIndex = overId.startsWith("day-")
          ? items.length
          : items.findIndex((entry) => entry.id === overId);
        items.splice(overIndex < 0 ? items.length : overIndex, 0, item);
        return { ...day, items };
      }
      return day;
    });

    updateDays(next);
    setActiveDay(toDay);
    setOpenDays((previous) => new Set(previous).add(toDay));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    const snapshot = dragSnapshotRef.current;
    setActiveDragId(null);
    setDragOverDay(null);
    dragSnapshotRef.current = null;
    if (!over || !snapshot) return;

    const activeId = String(active.id);
    const overId = String(over.id);
    const containerDay = findDayIndex(activeId);
    const overDay = findDayIndex(overId);
    if (containerDay === null) return;

    let next = daysRef.current;
    if (!overId.startsWith("day-") && overDay === containerDay) {
      const day = next.find((entry) => entry.dayIndex === containerDay);
      if (day) {
        const oldIndex = day.items.findIndex((item) => item.id === activeId);
        const newIndex = day.items.findIndex((item) => item.id === overId);
        if (oldIndex >= 0 && newIndex >= 0 && oldIndex !== newIndex) {
          next = next.map((entry) =>
            entry.dayIndex === containerDay
              ? { ...entry, items: arrayMove(entry.items, oldIndex, newIndex) }
              : entry,
          );
          updateDays(next);
        }
      }
    }

    void persistOrder(next, snapshot);
  };

  const handleDragCancel = () => {
    setActiveDragId(null);
    setDragOverDay(null);
    if (dragSnapshotRef.current) {
      updateDays(dragSnapshotRef.current);
      dragSnapshotRef.current = null;
    }
  };

  const handlePlan = async () => {
    setPlanning(true);
    try {
      const response = await fetch(`/api/trips/${trip.id}/plan`, {
        method: "POST",
      });
      const data = (await response.json()) as {
        days?: UiDay[];
        warnings?: string[];
        error?: string;
      };
      if (!response.ok || !data.days) {
        throw new Error(data.error ?? "生成行程失败");
      }
      const next = normalizeDays(data.days);
      updateDays(next);
      const first = next.find((day) => day.items.length > 0);
      if (first) {
        setActiveDay(first.dayIndex);
        setOpenDays(new Set(next.filter((day) => day.items.length > 0).map((day) => day.dayIndex)));
      }
      setSelectedId(null);
      setToast({
        message:
          (data.warnings?.length ?? 0) > 0
            ? `行程已生成，检测到 ${data.warnings?.length} 条风险预警`
            : "行程已生成",
        tone: "success",
      });
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : "生成行程失败",
        tone: "error",
      });
    } finally {
      setPlanning(false);
    }
  };

  const scrollToItem = (id: string) => {
    setSelectedId(id);
    const day = days.find((entry) =>
      entry.items.some((item) => item.id === id),
    );
    if (day) {
      setActiveDay(day.dayIndex);
      setOpenDays((previous) => new Set(previous).add(day.dayIndex));
    }
    window.setTimeout(() => {
      document
        .getElementById(`item-${id}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
  };

  /** 移动端切天：更新激活日，并把该天面板滚进视野 */
  const jumpToDay = (dayIndex: number) => {
    setActiveDay(dayIndex);
    setOpenDays((previous) => new Set(previous).add(dayIndex));
    window.setTimeout(() => {
      document
        .getElementById(`day-panel-${dayIndex}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  };

  const shiftDay = (step: number) => {
    const indexes = days.map((day) => day.dayIndex);
    const next = indexes[indexes.indexOf(activeDay) + step];
    if (typeof next === "number") jumpToDay(next);
  };

  const handleTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (activeDragId) return;
    const touch = event.touches[0];
    swipeRef.current = { x: touch.clientX, y: touch.clientY, axis: null };
  };

  const handleTouchMove = (event: ReactTouchEvent<HTMLDivElement>) => {
    const start = swipeRef.current;
    if (!start || activeDragId) return;
    const touch = event.touches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    // 先判定主轴：纵向滚动优先，不抢占页面上下滑动
    if (!start.axis && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
      start.axis = Math.abs(dx) > Math.abs(dy) * 1.4 ? "x" : "y";
    }
  };

  const handleTouchEnd = (event: ReactTouchEvent<HTMLDivElement>) => {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start || start.axis !== "x" || activeDragId) return;
    const dx = (event.changedTouches[0]?.clientX ?? start.x) - start.x;
    if (Math.abs(dx) < 56) return;
    shiftDay(dx < 0 ? 1 : -1);
  };

  const handleSelect = (item: UiItem) => {
    setSelectedId(item.id);
    setActiveDay(item.dayIndex);
    setOpenDays((previous) => new Set(previous).add(item.dayIndex));
  };

  const handleDelete = async (item: UiItem) => {
    if (item.node.nodeType === "FIXED_ANCHOR") {
      const confirmed = window.confirm(
        "该节点为固定锚点，确定要删除吗？删除后会重新串联当天剩余行程。",
      );
      if (!confirmed) return;
    }
    try {
      const response = await fetch(
        `/api/trips/${trip.id}/nodes/${item.nodeId}`,
        { method: "DELETE" },
      );
      const data = (await response.json()) as {
        days?: UiDay[];
        warnings?: string[];
        removed?: { id: string; name: string };
        error?: string;
      };
      if (!response.ok || !data.days) {
        throw new Error(data.error ?? "删除失败");
      }
      updateDays(normalizeDays(data.days));
      if (selectedId === item.id) setSelectedId(null);
      setToast({
        message:
          (data.warnings?.length ?? 0) > 0
            ? `已删除「${data.removed?.name ?? item.node.name}」，路线重算完成（${data.warnings?.length} 条预警）`
            : `已删除「${data.removed?.name ?? item.node.name}」并重新计算路线`,
        tone: "success",
      });
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : "删除失败",
        tone: "error",
      });
    }
  };

  const handleToggleExpand = (id: string) => {
    setExpandedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleQuickFix = (item: UiItem, action: "EARLIER" | "TAXI") => {
    setQuickFixes((previous) => ({ ...previous, [item.id]: action }));
    setToast({
      message:
        action === "EARLIER"
          ? `已标记「${item.node.name}」提前 15 分钟出发，下次重排将优先生效`
          : `已标记「${item.node.name}」优先打车，下次重排将优先生效`,
      tone: "info",
    });
  };

  const handleToggleComplete = async (item: UiItem) => {
    const nextStatus =
      item.node.status === "COMPLETED" ? "PENDING" : "COMPLETED";
    try {
      const response = await fetch(
        `/api/trips/${trip.id}/nodes/${item.nodeId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      const data = (await response.json()) as {
        days?: UiDay[];
        warnings?: string[];
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "打卡失败");
      }
      if (data.days) updateDays(normalizeDays(data.days));
      setToast({
        message:
          nextStatus === "COMPLETED"
            ? `已打卡「${item.node.name}」，动态重排时会锁定该节点`
            : `已撤销「${item.node.name}」的完成状态`,
        tone: "success",
      });
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : "打卡失败",
        tone: "error",
      });
    }
  };

  const handleToggleLock = async (item: UiItem) => {
    try {
      const response = await fetch(
        `/api/trips/${trip.id}/nodes/${item.nodeId}/toggle-lock`,
        { method: "PATCH" },
      );
      const data = (await response.json()) as {
        days?: UiDay[];
        warnings?: string[];
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "切换锁定状态失败");
      }
      if (data.days) updateDays(normalizeDays(data.days));
      setToast({
        message: data.message ?? "已更新锁定状态",
        tone: "success",
      });
    } catch (error) {
      setToast({
        message:
          error instanceof Error ? error.message : "切换锁定状态失败",
        tone: "error",
      });
    }
  };

  const handleSwitchTransit = async (
    item: UiItem,
    mode: "WALK" | "TRANSIT" | "TAXI",
  ) => {
    setReordering(true);
    try {
      const response = await fetch(
        `/api/trips/${trip.id}/items/${item.id}/transit`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode }),
        },
      );
      const data = (await response.json()) as {
        days?: UiDay[];
        message?: string;
        error?: string;
      };
      if (!response.ok || !data.days) {
        throw new Error(data.error ?? "切换交通方式失败");
      }
      const next = normalizeDays(data.days);
      updateDays(next);
      const targetDay = next.find((day) => day.dayIndex === item.dayIndex);
      const index =
        targetDay?.items.findIndex((entry) => entry.id === item.id) ?? -1;
      if (index >= 0) {
        setFocusedLeg({ dayIndex: item.dayIndex, index });
      }
      setToast({
        message: data.message ?? "已切换交通方式，时间轴已重算",
        tone: "success",
      });
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : "切换交通方式失败",
        tone: "error",
      });
    } finally {
      setReordering(false);
    }
  };

  const handleAddNearby = async (item: UiItem, facility: NearbyFacility) => {
    if (addingNearbyId) return;
    setAddingNearbyId(facility.id);
    try {
      const shortName = facility.name.split(" · ")[0] ?? facility.name;
      const response = await fetch(`/api/trips/${trip.id}/nodes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: shortName,
          address: facility.address || facility.nameEn,
          category: facility.category,
          nodeType: "ADJUSTABLE",
          lat: facility.lat,
          lng: facility.lng,
          placeId: facility.placeId ?? null,
          estimatedDurationMin: facility.recommendedStayMin,
          bufferMin: 5,
          dayIndex: item.dayIndex,
          afterNodeId: item.node.id,
        }),
      });
      const data = (await response.json()) as {
        days?: UiDay[];
        dayIndex?: number;
        error?: string;
      };
      if (!response.ok || !data.days) {
        throw new Error(data.error ?? "顺路加入失败");
      }
      updateDays(normalizeDays(data.days));
      setToast({
        message: `已把「${shortName}」加入 Day ${data.dayIndex ?? item.dayIndex}，后续时间已自动重算`,
        tone: "success",
      });
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : "顺路加入失败",
        tone: "error",
      });
    } finally {
      setAddingNearbyId(null);
    }
  };

  const handleOriginSaved = (
    origin: UiOrigin,
    nextDays: UiDay[] | null,
    message: string,
  ) => {
    setOrigins((previous) => ({ ...previous, [origin.dayIndex]: origin }));
    if (nextDays && nextDays.length > 0) {
      updateDays(normalizeDays(nextDays));
    }
    setActiveDay(origin.dayIndex);
    setOpenDays((previous) => new Set(previous).add(origin.dayIndex));
    setToast({ message, tone: "success" });
  };

  const handleReplanApplied = (day: UiDay, message: string) => {
    updateDays(
      normalizeDays(
        daysRef.current.map((entry) =>
          entry.dayIndex === day.dayIndex ? day : entry,
        ),
      ),
    );
    setActiveDay(day.dayIndex);
    setOpenDays((previous) => new Set(previous).add(day.dayIndex));
    setSelectedId(null);
    setToast({ message, tone: "success" });
  };

  const activeItem = activeDragId
    ? days
        .flatMap((day) => day.items)
        .find((item) => item.id === activeDragId)
    : null;

  const saveTitle = async () => {
    const next = titleDraft.trim();
    setEditingTitle(false);
    if (!next || next === title) {
      setTitleDraft(title);
      return;
    }
    const previous = title;
    setTitle(next);
    try {
      const response = await fetch(`/api/trips/${trip.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: next }),
      });
      if (!response.ok) throw new Error("保存失败");
      setToast({ message: "旅程标题已更新", tone: "success" });
    } catch {
      setTitle(previous);
      setTitleDraft(previous);
      setToast({ message: "标题保存失败，请重试", tone: "error" });
    }
  };

  return (
    <TripTimeZoneProvider timeZone={timeZone}>
      <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      autoScroll={{ acceleration: 12, threshold: { x: 0.18, y: 0.14 } }}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      {/* 打印 / 导出 PDF 专用排版：屏幕上隐藏，打印时替代交互界面 */}
      <div className="print-only print-doc">
        <p className="print-brand">TripFlow · 旅程手册</p>
        <h1>{title}</h1>
        <p className="print-sub">
          {trip.destination} ·{" "}
          {formatLocalRange(trip.startDate, trip.endDate, timeZone)} ·{" "}
          {totalItems} 个节点
        </p>
        <hr className="print-divider" />
        {days.map((day) => {
          const origin = origins[day.dayIndex] ?? null;
          return (
            <section key={`print-${day.dayIndex}`}>
              <h2>
                Day {day.dayIndex} · {formatDayLabel(day.date, timeZone)}
              </h2>
              {origin && (
                <p className="print-origin">
                  🚩 出发点：{origin.name}（{origin.startTime} 出发）
                </p>
              )}
              <ul>
                {day.items.map((item) => (
                  <li key={`print-${item.id}`}>
                    <span className="print-time">
                      {formatLocalTime(item.arrivalTime, timeZone)}–
                      {formatLocalTime(item.departureTime, timeZone)}
                    </span>
                    <span className="print-name">{item.node.name}</span>
                    <span className="print-meta">
                      {CATEGORY_LABEL[item.node.category] ?? "地点"}
                      {item.transitDurationMin > 0
                        ? ` · ${TRANSIT_LABEL[item.transitMode] ?? "步行"} ${formatMinutes(item.transitDurationMin)}`
                        : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        <p className="print-foot">
          由 TripFlow 生成 · 时间均为当地时间 · 共 {days.length} 天
        </p>
      </div>

      <div className="min-h-screen overflow-x-clip print-hide">
        {/* 封面横幅：目的地地标实景 / 用户自定义 */}
        <div className="relative h-36 w-full overflow-hidden bg-violet-50 sm:h-52">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={
              coverBroken || !cover ? fallbackCoverFor(trip.city) : cover
            }
            alt={`${trip.city} 旅程封面`}
            onError={() => setCoverBroken(true)}
            className="h-full w-full object-cover transition-[object-position] duration-300"
            style={{ objectPosition: coverObjectPosition(coverFocus) }}
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-white via-white/30 to-slate-900/10" />
          <div className="absolute right-3 top-3 flex items-center gap-2 sm:right-6 sm:top-5">
            <button
              type="button"
              onClick={() => setCoverOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/60 bg-white/40 px-3 py-1.5 text-[11.5px] font-medium text-slate-700 shadow-sm backdrop-blur-md transition hover:bg-white/70 hover:text-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60"
            >
              <Camera className="h-3.5 w-3.5" />
              自定义封面
            </button>
          </div>
        </div>

      <header className="relative z-40 border-b border-slate-100 bg-white/60 backdrop-blur-md lg:sticky lg:top-0">
        <div className="mx-auto max-w-[1440px] px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/"
                  title="← 返回全部旅程"
                  aria-label="← 返回全部旅程"
                  className="group/logo flex items-center gap-1.5 rounded-lg transition hover:opacity-85"
                >
                  <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-slate-900 via-indigo-950 to-violet-700 shadow-xs transition group-hover/logo:scale-105">
                    <svg
                      viewBox="0 0 24 24"
                      aria-hidden
                      className="h-3.5 w-3.5"
                    >
                      <path
                        d="M12 2.6 19.2 21l-7.2-4.1L4.8 21 12 2.6Z"
                        fill="#ffffff"
                      />
                    </svg>
                  </span>
                  <span className="text-sm font-semibold tracking-tight text-slate-800">
                    TripFlow
                  </span>
                  <ArrowLeft className="h-3.5 w-3.5 -translate-x-1 text-slate-400 opacity-0 transition-all group-hover/logo:translate-x-0 group-hover/logo:opacity-100" />
                </Link>
                <span className="rounded-full border border-violet-200/60 bg-violet-50/90 px-2 py-0.5 text-[11px] font-medium text-violet-700">
                  行程工作台
                </span>
                {reordering && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] text-indigo-600">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    时间轴更新中
                  </span>
                )}
              </div>
              <div className="group/title mt-1 flex min-w-0 items-center gap-1.5">
                {editingTitle ? (
                  <input
                    autoFocus
                    value={titleDraft}
                    maxLength={80}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onBlur={() => void saveTitle()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void saveTitle();
                      if (event.key === "Escape") {
                        setTitleDraft(title);
                        setEditingTitle(false);
                      }
                    }}
                    className="w-full max-w-xl rounded-lg border border-indigo-200 bg-white px-2 py-1 text-2xl font-bold leading-tight tracking-tight text-slate-900 outline-none focus:ring-2 focus:ring-indigo-100 sm:text-[26px]"
                  />
                ) : (
                  <>
                    <h1 className="truncate text-2xl font-bold leading-tight tracking-tight text-slate-900 sm:text-[26px]">
                      {title.split("·").map((part, index) => (
                        <Fragment key={`${index}-${part}`}>
                          {index > 0 && (
                            <span className="mx-1.5 font-normal text-slate-300">
                              ·
                            </span>
                          )}
                          {part.trim()}
                        </Fragment>
                      ))}
                    </h1>
                    <button
                      type="button"
                      onClick={() => {
                        setTitleDraft(title);
                        setEditingTitle(true);
                      }}
                      className="shrink-0 rounded-md p-1 text-slate-400 opacity-0 transition hover:bg-slate-100 hover:text-slate-600 focus-visible:opacity-100 group-hover/title:opacity-100"
                      aria-label="编辑旅程标题"
                      title="编辑旅程标题"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] tabular-nums text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-slate-400" />
                  {trip.destination}
                </span>
                <span className="text-slate-300">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <CalendarDays className="h-3.5 w-3.5 text-slate-400" />
                  {formatLocalRange(trip.startDate, trip.endDate, timeZone)}
                </span>
                <span className="text-slate-300">·</span>
                <span
                  className="inline-flex items-center gap-1.5"
                  title="所有时间均按目的地当地时间展示与输入"
                >
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                  当地时间 · {describeTimeZone(timeZone, new Date(trip.startDate))}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <span className="rounded-full border border-slate-200/70 bg-slate-50/90 px-2.5 py-0.5 text-xs">
                  <span className="mr-1 text-slate-400">节奏</span>
                  <span className="font-medium text-slate-700">
                    {PACE_LABEL[trip.pacePreference] ?? trip.pacePreference}
                  </span>
                </span>
                <span className="rounded-full border border-slate-200/70 bg-slate-50/90 px-2.5 py-0.5 text-xs">
                  <span className="mr-1 text-slate-400">交通</span>
                  <span className="font-medium text-slate-700">
                    {TRANSIT_LABEL[trip.transitPreference] ??
                      trip.transitPreference}
                  </span>
                </span>
                <span className="rounded-full border border-slate-200/70 bg-slate-50/90 px-2.5 py-0.5 text-xs">
                  <span className="font-medium text-slate-700">
                    {totalItems} 个节点
                  </span>
                </span>
                {totalWarnings > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-medium text-amber-700">
                    <AlertTriangle className="h-3 w-3" />
                    {totalWarnings} 条预警
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                href="/"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-600 shadow-sm transition hover:border-slate-300 hover:bg-slate-50"
              >
                <ArrowLeft className="h-4 w-4" />
                返回首页
              </Link>
              <button
                type="button"
                onClick={() => {
                  setImportMode("append");
                  setImportOpen(true);
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-violet-200 bg-white px-3.5 py-2.5 text-sm font-medium text-violet-700 shadow-sm transition hover:border-violet-300 hover:bg-violet-50"
              >
                <ClipboardPaste className="h-4 w-4" />
                导入文本 / 攻略
              </button>
              <button
                type="button"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  setAddDefaultDay(null);
                  setAddOpen(true);
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-sm font-medium text-indigo-700 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-100"
              >
                <PlusCircle className="h-4 w-4" />
                添加地点 / 锚点
              </button>
              <button
                type="button"
                onClick={handlePlan}
                disabled={planning}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {planning ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                一键智能生成 / 重排
              </button>
              <button
                type="button"
                onClick={() => setReplanOpen(true)}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-3.5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-slate-800"
              >
                <CloudRain className="h-4 w-4" />
                遇到变化 · 动态重排
              </button>
              <button
                type="button"
                onClick={() => setExportOpen(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-violet-300 bg-white px-3.5 py-2.5 text-sm font-medium text-violet-700 shadow-sm transition hover:border-violet-400 hover:bg-violet-50"
              >
                <Share2 className="h-4 w-4" />
                导出 / 分享
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(380px,0.82fr)]">
          <div
            className="min-w-0 space-y-4"
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
          >
            {totalItems === 0 && (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 px-6 py-12 text-center">
                <Wand2 className="mx-auto h-7 w-7 text-indigo-400" />
                <p className="mt-3 text-sm font-medium text-slate-700">
                  还没有排期
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  点击右上角「一键智能生成 / 重排」，Route Engine 会按锚点、营业时间与地理聚类生成行程。
                </p>
              </div>
            )}

            {days.map((day) => (
              <DayPanel
                key={day.dayIndex}
                day={day}
                origin={origins[day.dayIndex] ?? null}
                destination={trip.destination}
                open={openDays.has(day.dayIndex)}
                cityNote={dayCityHints[day.dayIndex - 1]?.transitionNote ?? null}
                onToggleOpen={() =>
                  setOpenDays((previous) => {
                    const next = new Set(previous);
                    if (next.has(day.dayIndex)) next.delete(day.dayIndex);
                    else next.add(day.dayIndex);
                    return next;
                  })
                }
                selectedId={selectedId}
                expandedIds={expandedIds}
                quickFixes={quickFixes}
                onSelect={handleSelect}
                onToggleExpand={handleToggleExpand}
                onQuickFix={handleQuickFix}
                onEdit={setEditingItem}
                onDelete={handleDelete}
                onToggleComplete={handleToggleComplete}
                onToggleLock={handleToggleLock}
                onEditOrigin={() => setOriginDialogDay(day.dayIndex)}
                onSwitchTransit={handleSwitchTransit}
                onFocusLeg={(index) =>
                  setFocusedLeg({ dayIndex: day.dayIndex, index })
                }
                addingNearbyId={addingNearbyId}
                onAddNearby={handleAddNearby}
                onAdd={(dayIndex) => {
                  setAddDefaultDay(dayIndex);
                  setAddOpen(true);
                }}
              />
            ))}
          </div>

          <aside className="hidden min-w-0 space-y-4 lg:sticky lg:top-28 lg:block lg:self-start">
            <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
              <div className="flex gap-1 overflow-x-auto pb-1">
                {days.map((day) => (
                  <button
                    key={day.dayIndex}
                    type="button"
                    onClick={() => setActiveDay(day.dayIndex)}
                    className={cn(
                      "shrink-0 rounded-xl px-3 py-1.5 text-xs font-medium transition",
                      activeDay === day.dayIndex
                        ? "bg-slate-900 text-white shadow-sm"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200",
                    )}
                  >
                    Day {day.dayIndex}
                    <span
                      className={cn(
                        "ml-1.5 rounded-full px-1.5 text-[10px]",
                        activeDay === day.dayIndex
                          ? "bg-white/20 text-white"
                          : "bg-white text-slate-500",
                      )}
                    >
                      {day.items.length}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="hidden lg:block">
              {activeDayData && (
                <TripMap
                  items={activeDayData.items}
                  origin={origins[activeDayData.dayIndex] ?? null}
                  center={
                    trip.centerLat !== null && trip.centerLng !== null
                      ? { lat: trip.centerLat, lng: trip.centerLng }
                      : null
                  }
                  focusedLegIndex={
                    focusedLeg?.dayIndex === activeDayData.dayIndex
                      ? focusedLeg.index
                      : null
                  }
                  selectedId={selectedId}
                  onSelect={scrollToItem}
                  dayLabel={`Day ${activeDayData.dayIndex} · ${formatDayLabel(activeDayData.date, timeZone)}`}
                  destination={trip.destination}
                />
              )}
            </div>

            <TripSummaryCard
              totalItems={totalItems}
              totalAnchors={totalAnchors}
              totalWarnings={totalWarnings}
            />
          </aside>
        </div>
      </main>

      <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.18,0.67,0.6,1.2)" }}>
        {activeItem ? (
          <div className="w-[min(84vw,420px)] rotate-[0.6deg] rounded-2xl border border-violet-200/80 bg-white/95 px-3.5 py-3 shadow-[0_24px_60px_-20px_rgba(124,58,237,0.45)] backdrop-blur">
            <div className="flex items-center gap-2">
              <span className="text-base leading-none">
                {CATEGORY_EMOJI[activeItem.node.category] ?? "📍"}
              </span>
              <span className="font-mono text-[12.5px] font-semibold text-slate-900">
                {formatLocalTime(activeItem.arrivalTime, timeZone)} –{" "}
                {formatLocalTime(activeItem.departureTime, timeZone)}
              </span>
              <span className="ml-auto rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-700">
                Day {dragOverDay ?? activeItem.dayIndex}
              </span>
            </div>
            <p className="mt-1 truncate text-sm font-semibold text-slate-900">
              {activeItem.node.name}
            </p>
            <p className="mt-0.5 text-[10.5px] text-slate-500">
              松手后自动重排时间轴
            </p>
          </div>
        ) : null}
      </DragOverlay>

      {/* 拖拽浮层提示：当前悬停到哪一天 */}
      {activeDragId && activeItem && (
        <div className="pointer-events-none fixed inset-x-0 top-3 z-[140] flex justify-center px-4">
          <div className="flex items-center gap-1.5 rounded-full border border-violet-200/80 bg-white/92 px-3.5 py-1.5 text-[11.5px] font-medium text-violet-700 shadow-[0_12px_30px_-14px_rgba(124,58,237,0.55)] backdrop-blur">
            <GripVertical className="h-3.5 w-3.5" />
            正在移动「{activeItem.node.name}」
            <span className="text-slate-300">·</span>
            <span className="text-slate-600">
              {dragOverDay
                ? `放到 Day ${dragOverDay}`
                : "拖到其他日期可跨天移动"}
            </span>
          </div>
        </div>
      )}

      {importOpen && (
        <div className="fixed inset-0 z-[150] flex items-end justify-center bg-slate-900/30 backdrop-blur-sm sm:items-center sm:p-6">
          <button
            type="button"
            aria-label="关闭导入弹窗"
            onClick={() => setImportOpen(false)}
            className="absolute inset-0 h-full w-full cursor-default"
          />
          <div className="relative z-10 flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-white/70 bg-white/95 shadow-2xl backdrop-blur-xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div>
                <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-violet-600">
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  Text to trip
                </p>
                <h2 className="mt-0.5 text-lg font-semibold tracking-tight text-slate-900">
                  导入文本 / 攻略
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-1 border-b border-slate-100 px-5 py-2.5">
              {(
                [
                  { value: "append", label: "追加到当前行程" },
                  { value: "create", label: "生成独立行程" },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setImportMode(option.value)}
                  className={cn(
                    "rounded-lg px-2.5 py-1 text-[11px] font-medium transition",
                    importMode === option.value
                      ? "bg-violet-50 text-violet-700"
                      : "text-slate-500 hover:bg-slate-50 hover:text-slate-700",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              <TextImportPanel
                key={importMode}
                mode={importMode}
                tripId={trip.id}
                onCancel={() => setImportOpen(false)}
                onDone={(result) => {
                  setImportOpen(false);
                  if (result.mode === "append") {
                    window.location.reload();
                  } else {
                    router.push(`/trips/${result.tripId}`);
                  }
                }}
              />
            </div>
          </div>
        </div>
      )}

      <CoverPicker
        open={coverOpen}
        trip={{
          id: trip.id,
          title,
          city: trip.city,
          destination: trip.destination,
          coverImage: cover,
          coverFocus,
          autoCoverImage: trip.autoCoverImage,
          autoCoverFocus: trip.autoCoverFocus,
        }}
        landmarks={days
          .flatMap((day) => day.items)
          .filter((item) => item.node.category === "ATTRACTION")
          .map((item) => item.node.name)
          .slice(0, 4)}
        onClose={() => setCoverOpen(false)}
        onSaved={(next) => {
          setCover(next.coverImage);
          setCoverFocus(next.coverFocus);
          setCoverBroken(false);
          setToast({
            message:
              next.coverSource === "AUTO"
                ? "已恢复系统自动匹配封面"
                : "旅程封面已更新",
            tone: "success",
          });
        }}
      />

      <ExportShareDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        title={title}
        destination={trip.destination}
        startDate={trip.startDate}
        endDate={trip.endDate}
        days={days}
        onToast={(message, tone) => setToast({ message, tone })}
      />

      <ReplanDialog
        open={replanOpen}
        onClose={() => setReplanOpen(false)}
        tripId={trip.id}
        destination={trip.destination}
        days={days}
        activeDay={activeDay}
        onApplied={handleReplanApplied}
      />

      <DailyOriginDialog
        open={originDialogDay !== null}
        tripId={trip.id}
        destination={trip.destination}
        day={days.find((day) => day.dayIndex === originDialogDay) ?? null}
        origin={
          originDialogDay !== null ? origins[originDialogDay] ?? null : null
        }
        days={days}
        onClose={() => setOriginDialogDay(null)}
        onSaved={handleOriginSaved}
      />

      <EditNodeDialog
        open={editingItem !== null}
        item={editingItem}
        tripId={trip.id}
        destination={trip.destination}
        days={days}
        onClose={() => setEditingItem(null)}
        onSaved={(nextDays, message) => {
          if (nextDays.length > 0) updateDays(normalizeDays(nextDays));
          setToast({ message, tone: "success" });
        }}
      />

      <AddNodeDialog
        open={addOpen}
        tripId={trip.id}
        destination={trip.destination}
        days={days}
        defaultDay={addDefaultDay}
        onClose={() => setAddOpen(false)}
        onSaved={(nextDays, message, dayIndex) => {
          if (nextDays.length > 0) updateDays(normalizeDays(nextDays));
          if (typeof dayIndex === "number") {
            setActiveDay(dayIndex);
            setOpenDays((previous) => new Set(previous).add(dayIndex));
          }
          setToast({ message, tone: "success" });
        }}
      />

      {/* 移动端：底部切天胶囊（左右滑动或点按切换，与地图入口并排不重叠） */}
      <div
        className="fixed bottom-4 left-3 z-40 flex items-center gap-0.5 rounded-full border border-white/70 bg-white/85 px-1.5 py-1.5 shadow-[0_10px_30px_-12px_rgba(124,58,237,0.35)] backdrop-blur-md lg:hidden"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        <button
          type="button"
          onClick={() => shiftDay(-1)}
          disabled={days.findIndex((day) => day.dayIndex === activeDay) <= 0}
          className="flex h-7 w-7 items-center justify-center rounded-full text-slate-500 transition hover:bg-violet-50 hover:text-violet-700 disabled:opacity-30"
          aria-label="上一天"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => jumpToDay(activeDay)}
          className="px-1 text-[11.5px] font-semibold text-slate-800"
        >
          Day {activeDay}
          <span className="ml-1 font-normal text-slate-400">
            / {days.length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => shiftDay(1)}
          disabled={
            days.findIndex((day) => day.dayIndex === activeDay) >=
            days.length - 1
          }
          className="flex h-7 w-7 items-center justify-center rounded-full text-slate-500 transition hover:bg-violet-50 hover:text-violet-700 disabled:opacity-30"
          aria-label="下一天"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {/* 移动端：悬浮地图入口 + 底部抽屉（避免滚到页面最底部） */}
      <button
        type="button"
        onClick={() => setMobileMapOpen(true)}
        className="fixed bottom-5 right-4 z-40 inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-4 py-3 text-xs font-semibold text-white shadow-lg transition hover:bg-slate-800 lg:hidden"
        aria-label="打开路线地图"
      >
        <MapIcon className="h-4 w-4" />
        地图
      </button>

      {mobileMapOpen && (
        <div className="fixed inset-0 z-[120] lg:hidden">
          <div
            className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
            onClick={() => setMobileMapOpen(false)}
          />
          <div className="absolute inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto rounded-t-2xl bg-white p-3 pb-5 shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-sm font-semibold text-slate-900">路线地图</p>
              <button
                type="button"
                onClick={() => setMobileMapOpen(false)}
                className="rounded-full p-1.5 text-slate-500 transition hover:bg-slate-100"
                aria-label="关闭地图"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mb-2 flex gap-1 overflow-x-auto pb-1">
              {days.map((day) => (
                <button
                  key={day.dayIndex}
                  type="button"
                  onClick={() => setActiveDay(day.dayIndex)}
                  className={cn(
                    "shrink-0 rounded-xl px-3 py-1.5 text-xs font-medium transition",
                    activeDay === day.dayIndex
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-600",
                  )}
                >
                  Day {day.dayIndex}
                </button>
              ))}
            </div>
            {activeDayData && (
              <TripMap
                items={activeDayData.items}
                origin={origins[activeDayData.dayIndex] ?? null}
                center={
                  trip.centerLat !== null && trip.centerLng !== null
                    ? { lat: trip.centerLat, lng: trip.centerLng }
                    : null
                }
                focusedLegIndex={
                  focusedLeg?.dayIndex === activeDayData.dayIndex
                    ? focusedLeg.index
                    : null
                }
                selectedId={selectedId}
                onSelect={(id) => {
                  setMobileMapOpen(false);
                  scrollToItem(id);
                }}
                dayLabel={`Day ${activeDayData.dayIndex} · ${formatDayLabel(activeDayData.date, timeZone)}`}
                destination={trip.destination}
              />
            )}
            <div className="mt-3">
              <TripSummaryCard
                totalItems={totalItems}
                totalAnchors={totalAnchors}
                totalWarnings={totalWarnings}
              />
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-20 left-1/2 z-[130] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 lg:bottom-5">
          <div
            className={cn(
              "flex items-start gap-2 rounded-2xl border px-4 py-3 text-sm shadow-xl backdrop-blur",
              toast.tone === "error"
                ? "border-red-200 bg-red-50/95 text-red-800"
                : toast.tone === "success"
                  ? "border-emerald-200 bg-emerald-50/95 text-emerald-800"
                  : "border-indigo-200 bg-indigo-50/95 text-indigo-800",
            )}
          >
            {toast.tone === "error" ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <p className="leading-relaxed">{toast.message}</p>
          </div>
        </div>
      )}
      </div>
    </DndContext>
    </TripTimeZoneProvider>
  );
}
