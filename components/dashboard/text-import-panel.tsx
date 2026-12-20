"use client";

import { useMemo, useState } from "react";
import {
  CalendarDays,
  CheckCircle2,
  ClipboardPaste,
  Loader2,
  Lock,
  MapPin,
  Pencil,
  Sparkles,
  Trash2,
  Unlock,
  Wand2,
} from "lucide-react";

import {
  TEXT_TYPE_LABEL,
  type ParsedNode,
  type ParsedTextType,
  type ParsedTrip,
} from "@/src/services/textParser";
import {
  CATEGORY_META,
  NODE_CATEGORIES,
  type NodeCategory,
} from "@/src/lib/categories";
import { resolveTripTitle } from "@/src/lib/smart-title";
import { CITY_SWITCH_PREFIX } from "@/src/lib/city-transition";
import { cn } from "@/lib/utils";

const TEXT_TYPE_OPTIONS: ParsedTextType[] = [
  "BOOKING_CONFIRMATION",
  "ITINERARY_GUIDE",
  "FRAGMENT_WISHLIST",
];

const EXAMPLE_TEXT = `东京 3 日 · 涩谷浅草经典线（2027年3月11日 - 3月13日）

Day 1 3月11日
09:30 涩谷十字路口（60分钟）
11:00 明治神宫 理由：离涩谷步行可达，上午人少
13:00 一兰拉面 涩谷店（75分钟）
15:00 SHIBUYA SKY 门票预约 17:00-18:00

Day 2 3月12日
09:00 浅草寺（90分钟）
11:30 上野公园（60分钟）
14:00 阿美横町 购物（120分钟）

Day 3 3月13日
10:00 筑地场外市场（90分钟）
13:00 银座 三越百货（120分钟）
16:00 羽田机场 航班（90分钟）`;

const CATEGORY_LABEL: Record<string, string> = Object.fromEntries(
  NODE_CATEGORIES.map((value) => [value, CATEGORY_META[value].label]),
);

function nodeKey(dayIndex: number, index: number): string {
  return `${dayIndex}:${index}`;
}

export function TextImportPanel({
  mode,
  tripId,
  onDone,
  onCancel,
}: {
  mode: "create" | "append";
  tripId?: string;
  onDone: (result: {
    tripId: string;
    mode: "create" | "append";
    nodeCount: number;
    approximateCount: number;
  }) => void;
  onCancel?: () => void;
}) {
  const [text, setText] = useState("");
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedTrip | null>(null);
  const [engine, setEngine] = useState<"llm" | "rules" | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [textType, setTextType] = useState<ParsedTextType>("ITINERARY_GUIDE");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [step, setStep] = useState<"input" | "preview">("input");
  const [titleDraft, setTitleDraft] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);

  /** 智能标题：原文无高辨识度标题时按「城市 + 天数 + 地标特征」生成 */
  const smartTitle = useMemo(() => {
    if (!parsed) return "";
    return resolveTripTitle({
      destination: parsed.destination,
      days: parsed.days.length,
      nodeNames: parsed.days.flatMap((day) => day.nodes.map((node) => node.name)),
      rawTitle: parsed.title,
    });
  }, [parsed]);

  const displayTitle = titleDraft.trim() || smartTitle;

  const totalNodes = useMemo(
    () =>
      parsed?.days.reduce((sum, day) => sum + day.nodes.length, 0) ?? 0,
    [parsed],
  );
  const pendingCoords = useMemo(() => {
    if (!parsed) return 0;
    let count = 0;
    parsed.days.forEach((day) => {
      day.nodes.forEach((node, index) => {
        if (selected.has(nodeKey(day.dayIndex, index)) && node.lat === null) {
          count += 1;
        }
      });
    });
    return count;
  }, [parsed, selected]);

  const handleParse = async (forcedType?: ParsedTextType) => {
    if (!text.trim()) {
      setError("请先粘贴行程文本");
      return;
    }
    setParsing(true);
    setError(null);
    try {
      const response = await fetch("/api/trips/parse-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, textType: forcedType }),
      });
      const json = (await response.json().catch(() => null)) as
        | {
            parsed?: ParsedTrip;
            engine?: "llm" | "rules";
            textType?: ParsedTextType;
            notes?: string[];
            error?: string;
            warning?: string;
          }
        | null;
      if (!response.ok || !json?.parsed) {
        throw new Error(json?.error ?? "识别失败，请稍后重试");
      }
      const nextType = json.textType ?? json.parsed.textType;
      if (nextType) setTextType(nextType);
      if (json.parsed.days.length === 0) {
        setParsed(json.parsed);
        setEngine(json.engine ?? "rules");
        setNotes(json.notes ?? []);
        setStep("preview");
        setError(json.warning ?? "未能识别出可用节点，可切换文本类型或返回修改文本");
        return;
      }
      setParsed(json.parsed);
      setEngine(json.engine ?? "rules");
      setNotes(json.notes ?? []);
      const nextSelected = new Set<string>();
      json.parsed.days.forEach((day) => {
        day.nodes.forEach((_, index) => {
          nextSelected.add(nodeKey(day.dayIndex, index));
        });
      });
      setSelected(nextSelected);
      // 重新解析后清空旧的标题改写，让智能标题重新计算
      setTitleDraft("");
      setEditingTitle(false);
      setStep("preview");
    } catch (parseError) {
      setError(
        parseError instanceof Error ? parseError.message : "识别失败",
      );
    } finally {
      setParsing(false);
    }
  };

  const updateNode = (
    dayIndex: number,
    index: number,
    patch: Partial<ParsedNode>,
  ) => {
    setParsed((current) => {
      if (!current) return current;
      return {
        ...current,
        days: current.days.map((day) =>
          day.dayIndex !== dayIndex
            ? day
            : {
                ...day,
                nodes: day.nodes.map((node, nodeIndex) =>
                  nodeIndex === index ? { ...node, ...patch } : node,
                ),
              },
        ),
      };
    });
  };

  const removeNode = (dayIndex: number, index: number) => {
    setParsed((current) => {
      if (!current) return current;
      return {
        ...current,
        days: current.days
          .map((day) =>
            day.dayIndex !== dayIndex
              ? day
              : {
                  ...day,
                  nodes: day.nodes.filter((_, nodeIndex) => nodeIndex !== index),
                },
          )
          .filter((day) => day.nodes.length > 0),
      };
    });
    setSelected((current) => {
      const next = new Set<string>();
      current.forEach((key) => {
        if (key !== nodeKey(dayIndex, index)) next.add(key);
      });
      return next;
    });
  };

  const toggleNode = (dayIndex: number, index: number) => {
    const key = nodeKey(dayIndex, index);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSubmit = async () => {
    if (!parsed) return;
    const days = parsed.days
      .map((day) => ({
        ...day,
        nodes: day.nodes.filter((_, index) =>
          selected.has(nodeKey(day.dayIndex, index)),
        ),
      }))
      .filter((day) => day.nodes.length > 0);
    if (days.length === 0) {
      setError("请至少保留一个节点");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/trips/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parsed: {
            ...parsed,
            days,
            // 预览页可内联改名，最终标题以用户确认的为准
            title: displayTitle || parsed.title,
          },
          tripId: mode === "append" ? tripId : undefined,
        }),
      });
      const json = (await response.json().catch(() => null)) as
        | {
            tripId?: string;
            nodeCount?: number;
            approximateCount?: number;
            mode?: "create" | "append";
            error?: string;
          }
        | null;
      if (!response.ok || !json?.tripId) {
        throw new Error(json?.error ?? "导入失败，请稍后重试");
      }
      onDone({
        tripId: json.tripId,
        mode: json.mode ?? mode,
        nodeCount: json.nodeCount ?? days.reduce((sum, day) => sum + day.nodes.length, 0),
        approximateCount: json.approximateCount ?? 0,
      });
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : "导入失败",
      );
      setSubmitting(false);
    }
  };

  if (step === "input") {
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <ClipboardPaste className="h-3.5 w-3.5 text-violet-500" />
            支持攻略、行程单、聊天记录，自动识别日期 / 时间 / 地点
          </p>
          <button
            type="button"
            onClick={() => setText(EXAMPLE_TEXT)}
            className="rounded-lg border border-violet-200 bg-violet-50/80 px-2 py-1 text-[11px] font-medium text-violet-700 transition hover:bg-violet-100"
          >
            一键填入示例
          </button>
        </div>

        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={`把行程攻略粘贴到这里，例如：\n\nDay 1 3月11日\n09:30 涩谷十字路口\n13:00 一兰拉面 涩谷店\n15:00 SHIBUYA SKY 门票预约 17:00-18:00`}
          className="h-52 w-full resize-y rounded-xl border border-slate-200 bg-white/90 p-3 text-xs leading-relaxed text-slate-700 outline-none transition focus:border-violet-400 focus:ring-2 focus:ring-violet-100"
        />

        {error && (
          <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-600">
            {error}
          </p>
        )}

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] tabular-nums text-slate-400">
            {text.trim().length} 字
          </span>
          <div className="flex items-center gap-2">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
              >
                取消
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleParse()}
              disabled={parsing || !text.trim()}
              className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {parsing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Wand2 className="h-4 w-4" />
              )}
              {parsing ? "正在识别…" : "开始智能识别"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const activeParsed = parsed;

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-violet-100 bg-violet-50/60 p-3">
        <div className="flex flex-wrap items-center gap-2">
          {editingTitle ? (
            <input
              autoFocus
              value={titleDraft}
              maxLength={80}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={() => setEditingTitle(false)}
              onKeyDown={(event) => {
                if (event.key === "Enter") setEditingTitle(false);
                if (event.key === "Escape") {
                  setTitleDraft("");
                  setEditingTitle(false);
                }
              }}
              className="min-w-0 flex-1 rounded-md border border-violet-200 bg-white px-1.5 py-0.5 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-violet-100"
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setTitleDraft(displayTitle);
                setEditingTitle(true);
              }}
              title="点击编辑标题"
              className="group/preview-title inline-flex min-w-0 items-center gap-1 text-xs font-semibold text-slate-800"
            >
              <span className="truncate">{displayTitle || "未命名行程"}</span>
              <Pencil className="h-3 w-3 shrink-0 text-slate-300 transition group-hover/preview-title:text-violet-500" />
            </button>
          )}
          <span className="rounded-full bg-white px-1.5 py-0.5 text-[10px] font-normal text-violet-600">
            {engine === "llm" ? "LLM 解析" : "规则解析"}
          </span>
          {smartTitle !== (activeParsed?.title ?? "") && (
            <span className="rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] font-normal text-violet-700">
              智能特征标题
            </span>
          )}
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] tabular-nums text-slate-500">
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3 w-3 text-slate-400" />
            {activeParsed?.destination || "目的地待确认"}
          </span>
          <span className="inline-flex items-center gap-1">
            <CalendarDays className="h-3 w-3 text-slate-400" />
            {activeParsed?.startDate ?? "日期待确认"}
            {activeParsed?.endDate ? ` — ${activeParsed.endDate}` : ""}
          </span>
          <span>
            共 {activeParsed?.days.length ?? 0} 天 · {totalNodes} 个节点
          </span>
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-violet-100 pt-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-violet-700">
            <Sparkles className="h-2.5 w-2.5" />
            识别为：{TEXT_TYPE_LABEL[textType]}
          </span>
          {TEXT_TYPE_OPTIONS.filter((option) => option !== textType).map(
            (option) => (
              <button
                key={option}
                type="button"
                disabled={parsing}
                onClick={() => void handleParse(option)}
                className="rounded-full border border-violet-200 bg-white/70 px-2 py-0.5 text-[10px] text-slate-500 transition hover:border-violet-300 hover:text-violet-700 disabled:opacity-50"
              >
                {parsing ? "解析中…" : `按${TEXT_TYPE_LABEL[option]}重解析`}
              </button>
            ),
          )}
        </div>
        {notes.length > 0 && (
          <ul className="mt-1.5 space-y-0.5">
            {notes.map((note) => (
              <li key={note} className="text-[10px] text-amber-600">
                · {note}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="max-h-[42vh] space-y-3 overflow-y-auto pr-1">
        {activeParsed?.days.map((day) => (
          <div
            key={day.dayIndex}
            className="rounded-xl border border-slate-200/80 bg-white/80 p-2.5"
          >
            <p className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-semibold text-slate-600">
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                Day {day.dayIndex}
                {day.date ? (
                  <span className="font-normal tabular-nums text-slate-400">
                    {day.date}
                  </span>
                ) : null}
                {day.transitionNote && (
                  <span
                    className={cn(
                      "rounded-full border px-1.5 py-0.5 text-[9px] font-medium",
                      day.transitionNote.startsWith(CITY_SWITCH_PREFIX)
                        ? "border-violet-200/80 bg-violet-50 text-violet-700"
                        : "border-white/70 bg-white/85 text-slate-500",
                    )}
                  >
                    {day.transitionNote}
                  </span>
                )}
              </span>
              <span className="font-normal text-slate-400">
                {day.nodes.length} 个节点
              </span>
            </p>
            <div className="mt-1.5 space-y-1.5">
              {day.nodes.map((node, index) => {
                const key = nodeKey(day.dayIndex, index);
                const checked = selected.has(key);
                return (
                  <div
                    key={key}
                    className={cn(
                      "rounded-lg border px-2 py-1.5 transition",
                      checked
                        ? "border-violet-200 bg-white"
                        : "border-slate-200 bg-slate-50/70 opacity-60",
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleNode(day.dayIndex, index)}
                        className="mt-0.5 h-3.5 w-3.5 accent-violet-600"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-slate-800">
                            {node.name}
                          </span>
                          <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-500">
                            {CATEGORY_LABEL[node.category] ?? node.category}
                          </span>
                          {node.isLocked && (
                            <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[9px] text-amber-600">
                              锚点
                            </span>
                          )}
                          {node.role === "HOTEL_CHECKOUT" && (
                            <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[9px] text-amber-600">
                              退房寄存
                            </span>
                          )}
                          {node.transitionNote && (
                            <span className="rounded-full bg-violet-50 px-1.5 py-0.5 text-[9px] text-violet-600">
                              {node.transitionNote}
                            </span>
                          )}
                          {node.lat === null && (
                            <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[9px] text-rose-500">
                              坐标待确认
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <input
                            type="time"
                            value={node.startTime ?? ""}
                            onChange={(event) =>
                              updateNode(day.dayIndex, index, {
                                startTime: event.target.value || null,
                              })
                            }
                            className="h-6 rounded-md border border-slate-200 bg-white px-1 text-[10px] tabular-nums text-slate-600 outline-none focus:border-violet-400"
                          />
                          <span className="text-[10px] text-slate-300">→</span>
                          <input
                            type="time"
                            value={node.endTime ?? ""}
                            onChange={(event) =>
                              updateNode(day.dayIndex, index, {
                                endTime: event.target.value || null,
                              })
                            }
                            className="h-6 rounded-md border border-slate-200 bg-white px-1 text-[10px] tabular-nums text-slate-600 outline-none focus:border-violet-400"
                          />
                          <select
                            value={node.category}
                            onChange={(event) =>
                              updateNode(day.dayIndex, index, {
                                category: event.target.value as NodeCategory,
                              })
                            }
                            className="h-6 rounded-md border border-slate-200 bg-white px-1 text-[10px] text-slate-600 outline-none focus:border-violet-400"
                          >
                            {NODE_CATEGORIES.map((value) => (
                              <option key={value} value={value}>
                                {CATEGORY_META[value].label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() =>
                              updateNode(day.dayIndex, index, {
                                isLocked: !node.isLocked,
                              })
                            }
                            className={cn(
                              "inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[9px] transition",
                              node.isLocked
                                ? "border-amber-200 bg-amber-50 text-amber-600"
                                : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50",
                            )}
                          >
                            {node.isLocked ? (
                              <Lock className="h-2.5 w-2.5" />
                            ) : (
                              <Unlock className="h-2.5 w-2.5" />
                            )}
                            {node.isLocked ? "锁定" : "可调整"}
                          </button>
                          <button
                            type="button"
                            onClick={() => removeNode(day.dayIndex, index)}
                            className="ml-auto rounded-md p-0.5 text-slate-300 transition hover:bg-rose-50 hover:text-rose-500"
                            aria-label="删除该节点"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                        {node.reason && (
                          <p className="mt-1 line-clamp-2 text-[10px] text-slate-400">
                            {node.reason}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {error && (
        <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-600">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <p className="min-w-0 flex-1 break-words text-[11px] leading-snug text-slate-400">
          {pendingCoords > 0
            ? `${pendingCoords} 个节点将按目的地自动补全坐标`
            : "坐标已全部识别"}
        </p>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setStep("input");
              setError(null);
            }}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
          >
            返回修改文本
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={submitting || totalNodes === 0}
            className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <CheckCircle2 className="h-4 w-4" />
            )}
            {submitting
              ? "正在写入…"
              : mode === "append"
                ? "确认并追加到当前行程"
                : "确认并生成行程"}
          </button>
        </div>
      </div>
      <p className="flex items-center gap-1 text-[10px] text-slate-400">
        <Sparkles className="h-3 w-3 text-violet-400" />
        导入后会自动补全坐标、交通段与实景配图
      </p>
    </div>
  );
}
