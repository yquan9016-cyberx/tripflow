"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CloudRain,
  Loader2,
  MapPin,
  PlusCircle,
  Sparkles,
  Timer,
  Trash2,
  X,
} from "lucide-react";

import { PlaceSearchInput } from "@/components/trip/place-search";
import type { PlaceSuggestion } from "@/components/trip/place-search";
import type { ReplanResponse, UiDay } from "@/components/trip/types";
import { formatLocalTime } from "@/components/trip/utils";
import { useTripTimeZone } from "@/components/trip/trip-time-zone";
import { cn } from "@/lib/utils";

type Scenario = "DELAY" | "REMOVE" | "ADD" | "SIMPLIFY";

const SCENARIOS: {
  key: Scenario;
  title: string;
  description: string;
  icon: typeof Timer;
}[] = [
  {
    key: "DELAY",
    title: "我迟到 / 多逛了",
    description: "选择当前位置与延迟分钟，顺延当天剩余行程",
    icon: Timer,
  },
  {
    key: "REMOVE",
    title: "地点停业 / 不想去",
    description: "勾选要剔除的节点，可选周边同类补位",
    icon: Trash2,
  },
  {
    key: "ADD",
    title: "临时想加点",
    description: "多语言搜索新地点，插入当天最顺路位置",
    icon: PlusCircle,
  },
  {
    key: "SIMPLIFY",
    title: "太累 / 下雨",
    description: "保留固定锚点，砍掉 1~2 个最远户外节点",
    icon: CloudRain,
  },
];

export function ReplanDialog({
  open,
  onClose,
  tripId,
  destination,
  days,
  activeDay,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  tripId: string;
  destination: string;
  days: UiDay[];
  activeDay: number;
  onApplied: (day: UiDay, message: string) => void;
}) {
  const [scenario, setScenario] = useState<Scenario>("DELAY");
  const timeZone = useTripTimeZone();
  const [delayBase, setDelayBase] = useState("now");
  const [delayMinutes, setDelayMinutes] = useState("30");
  const [removeIds, setRemoveIds] = useState<string[]>([]);
  const [supplement, setSupplement] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  const [addPlace, setAddPlace] = useState<PlaceSuggestion | null>(null);
  const [addDuration, setAddDuration] = useState("60");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    message: string;
    warnings: string[];
    dayIndex: number;
    lockedCount: number;
  } | null>(null);

  const day = days.find((item) => item.dayIndex === activeDay);

  const removable = useMemo(
    () =>
      (day?.items ?? []).filter(
        (item) =>
          item.node.nodeType !== "FIXED_ANCHOR" &&
          item.node.status !== "COMPLETED",
      ),
    [day],
  );

  const proximity = useMemo(() => {
    const items = days.flatMap((entry) => entry.items);
    const hotel = items.find((item) => item.node.category === "HOTEL");
    const anchor =
      items.find((item) => item.node.nodeType === "FIXED_ANCHOR") ?? items[0];
    const source = hotel ?? anchor;
    return source
      ? { lat: source.node.lat, lng: source.node.lng }
      : { lat: 37.5665, lng: 126.978 };
  }, [days]);

  useEffect(() => {
    if (!open) return;
    setScenario("DELAY");
    setDelayBase("now");
    setDelayMinutes("30");
    setRemoveIds([]);
    setSupplement(false);
    setAddQuery("");
    setAddPlace(null);
    setAddDuration("60");
    setError(null);
    setResult(null);
    setLoading(false);
  }, [open]);

  if (!open) return null;

  const toggleRemove = (nodeId: string) => {
    setRemoveIds((previous) =>
      previous.includes(nodeId)
        ? previous.filter((id) => id !== nodeId)
        : [...previous, nodeId],
    );
  };

  const submit = async () => {
    setError(null);
    if (scenario === "REMOVE" && removeIds.length === 0) {
      setError("请至少勾选一个要剔除的地点");
      return;
    }
    if (scenario === "ADD" && !addPlace) {
      setError("请先搜索并选择一个新地点");
      return;
    }

    setLoading(true);
    try {
      const selectedBase =
        delayBase === "now"
          ? null
          : (day?.items ?? []).find((item) => item.nodeId === delayBase);
      const body: Record<string, unknown> = {
        scenario,
        dayIndex: activeDay,
        currentTime:
          scenario === "DELAY" && selectedBase
            ? selectedBase.arrivalTime
            : new Date().toISOString(),
      };
      if (scenario === "DELAY") {
        body.delayMinutes = Number(delayMinutes);
      } else if (scenario === "REMOVE") {
        body.removeNodeIds = removeIds;
        body.supplement = supplement;
      } else if (scenario === "ADD" && addPlace) {
        body.addNode = {
          name: addPlace.title,
          lat: addPlace.lat,
          lng: addPlace.lng,
          address: addPlace.subtitle,
          estimatedDurationMin: Number(addDuration),
        };
      }
      const response = await fetch(`/api/trips/${tripId}/replan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json()) as ReplanResponse & {
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "重排失败");
      }
      onApplied(data.day, data.message);
      if ((data.warnings?.length ?? 0) > 0) {
        setResult({
          message: data.message,
          warnings: data.warnings,
          dayIndex: data.dayIndex,
          lockedCount: data.lockedCount,
        });
        return;
      }
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : "重排失败，请稍后再试",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-sm sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="关闭弹窗"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div className="relative z-10 max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5">
          <div>
            <p className="text-lg font-semibold text-slate-900">
              {result ? "重排结果" : "遇到变化？重新规划当天行程"}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {result
                ? `Day ${result.dayIndex} 已更新，已锁定 ${result.lockedCount} 个已完成 / 已过节点。`
                : `已完成的节点将被锁定，仅重排 Day ${activeDay} 剩余未完成节点。`}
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

        {result ? (
          <div className="space-y-4 px-6 py-5">
            <p className="flex items-start gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              {result.message}
            </p>
            <div className="rounded-2xl border border-red-200 bg-red-50/70 p-4">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-red-700">
                <AlertTriangle className="h-3.5 w-3.5" />
                重排后仍有 {result.warnings.length} 条风险，请优先处理
              </p>
              <ul className="mt-2 space-y-1.5">
                {result.warnings.map((warning) => (
                  <li
                    key={warning}
                    className="text-xs leading-relaxed text-red-800"
                  >
                    · {warning}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-slate-800"
              >
                <Check className="h-4 w-4" />
                知道了
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="space-y-5 px-6 py-5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {SCENARIOS.map((option) => {
                  const Icon = option.icon;
                  const selected = scenario === option.key;
                  return (
                    <button
                      key={option.key}
                      type="button"
                      onClick={() => setScenario(option.key)}
                      className={cn(
                        "flex items-start gap-3 rounded-2xl border p-3.5 text-left transition",
                        selected
                          ? "border-indigo-500 bg-indigo-50/70 shadow-sm"
                          : "border-slate-200 hover:border-slate-300 hover:bg-slate-50",
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                          selected
                            ? "bg-indigo-600 text-white"
                            : "bg-slate-100 text-slate-500",
                        )}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <span>
                        <span className="block text-sm font-medium text-slate-900">
                          {option.title}
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-500">
                          {option.description}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
                {scenario === "DELAY" && (
                  <div className="space-y-3">
                    <label className="block">
                      <span className="text-xs font-medium text-slate-600">
                        你当前在哪里？
                      </span>
                      <select
                        value={delayBase}
                        onChange={(event) => setDelayBase(event.target.value)}
                        className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                      >
                        <option value="now">按当前真实时间起算</option>
                        {(day?.items ?? []).map((item) => (
                          <option key={item.nodeId} value={item.nodeId}>
                            {item.node.name}（
                            {formatLocalTime(item.arrivalTime, timeZone)} 抵达）
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-600">
                        延迟分钟数
                      </span>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={480}
                          value={delayMinutes}
                          onChange={(event) =>
                            setDelayMinutes(event.target.value)
                          }
                          className="h-10 w-28 rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                        />
                        {[30, 60, 90].map((minutes) => (
                          <button
                            key={minutes}
                            type="button"
                            onClick={() => setDelayMinutes(String(minutes))}
                            className={cn(
                              "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition",
                              Number(delayMinutes) === minutes
                                ? "border-indigo-300 bg-indigo-100 text-indigo-700"
                                : "border-slate-200 bg-white text-slate-600 hover:border-indigo-200 hover:bg-indigo-50",
                            )}
                          >
                            +{minutes} 分钟
                          </button>
                        ))}
                      </div>
                    </label>
                    <p className="text-[11px] text-slate-400">
                      之前已抵达或已打卡的节点保持锁定，仅顺延剩余节点。
                    </p>
                  </div>
                )}

                {scenario === "REMOVE" && (
                  <div className="space-y-3">
                    <div>
                      <span className="text-xs font-medium text-slate-600">
                        勾选要跳过 / 剔除的地点（固定锚点不可选）
                      </span>
                      {removable.length === 0 ? (
                        <p className="mt-2 rounded-xl border border-dashed border-slate-200 bg-white px-3 py-4 text-center text-xs text-slate-400">
                          当天没有可剔除的可调整节点
                        </p>
                      ) : (
                        <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto pr-1">
                          {removable.map((item) => {
                            const checked = removeIds.includes(item.nodeId);
                            return (
                              <button
                                key={item.nodeId}
                                type="button"
                                onClick={() => toggleRemove(item.nodeId)}
                                className={cn(
                                  "flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition",
                                  checked
                                    ? "border-red-300 bg-red-50"
                                    : "border-slate-200 bg-white hover:border-slate-300",
                                )}
                              >
                                <span
                                  className={cn(
                                    "flex h-4 w-4 items-center justify-center rounded border",
                                    checked
                                      ? "border-red-500 bg-red-500 text-white"
                                      : "border-slate-300 bg-white",
                                  )}
                                >
                                  {checked && <Check className="h-3 w-3" />}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-xs text-slate-700">
                                  {item.node.name}
                                </span>
                                <span className="shrink-0 text-[10px] text-slate-400">
                                  {formatLocalTime(item.arrivalTime, timeZone)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-600">
                      <input
                        type="checkbox"
                        checked={supplement}
                        onChange={(event) =>
                          setSupplement(event.target.checked)
                        }
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      自动从周边补充一个同类型备选店
                    </label>
                  </div>
                )}

                {scenario === "ADD" && (
                  <div className="space-y-3">
                    <div>
                      <span className="text-xs font-medium text-slate-600">
                        搜索要加入的新地点（支持中文 / 英文 / 韩文）
                      </span>
                      <div className="mt-2">
                        <PlaceSearchInput
                          value={addQuery}
                          onChange={(next) => {
                            setAddQuery(next);
                            setAddPlace(null);
                          }}
                          onPick={(suggestion) => {
                            setAddQuery(suggestion.subtitle);
                            setAddPlace(suggestion);
                          }}
                          proximity={proximity}
                          destination={destination}
                        />
                      </div>
                    </div>
                    {addPlace ? (
                      <p className="flex items-center gap-1 text-[11px] text-emerald-600">
                        <MapPin className="h-3 w-3" />
                        已选「{addPlace.title}」 {addPlace.lat.toFixed(5)},{" "}
                        {addPlace.lng.toFixed(5)}
                      </p>
                    ) : (
                      <p className="text-[11px] text-slate-400">
                        选中搜索结果后，系统会自动插入当天最顺路的位置。
                      </p>
                    )}
                    <label className="block">
                      <span className="text-xs font-medium text-slate-600">
                        计划停留（分钟）
                      </span>
                      <input
                        type="number"
                        min={15}
                        max={480}
                        value={addDuration}
                        onChange={(event) => setAddDuration(event.target.value)}
                        className="mt-2 h-10 w-28 rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                      />
                    </label>
                  </div>
                )}

                {scenario === "SIMPLIFY" && (
                  <div className="flex items-start gap-2.5">
                    <Sparkles className="mt-0.5 h-4 w-4 text-indigo-500" />
                    <p className="text-xs leading-relaxed text-slate-600">
                      所有固定锚点（航班、演出、预约餐厅）保持不变，自动砍掉当天距离最远或户外性质的
                      1~2 个可调整节点，再重新计算时间轴与交通。
                    </p>
                  </div>
                )}
              </div>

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
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                重新规划剩余行程
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
