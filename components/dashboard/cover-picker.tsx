"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  ImagePlus,
  Link2,
  Loader2,
  RotateCcw,
  Sparkles,
  Upload,
  X,
} from "lucide-react";

import {
  COVER_FOCUS_GRID,
  COVER_FOCUS_PRESETS,
  coverObjectPosition,
  isFocusPresetActive,
} from "@/src/lib/cover-focus";
import { fallbackCoverFor, type CoverOption, type CoverSource } from "@/src/lib/landmark-covers";
import { cn } from "@/lib/utils";

/** 保存 / 恢复后回传给父组件的封面配置 */
export interface SavedCover {
  coverImage: string | null;
  coverSource: CoverSource;
  coverFocus: string;
  autoCoverImage: string | null;
  autoCoverFocus: string;
}

type TabKey = "library" | "upload" | "url";

const TABS: { key: TabKey; label: string; icon: typeof Sparkles }[] = [
  { key: "library", label: "地标精选", icon: Sparkles },
  { key: "upload", label: "本地上传", icon: Upload },
  { key: "url", label: "图片链接", icon: Link2 },
];

/** 读取本地图片并等比压缩，转成 DataURL（默认最长边 1600px，JPEG 0.82） */
async function fileToDataUrl(file: File, maxEdge = 1600, quality = 0.82): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("图片读取失败"));
      element.src = objectUrl;
    });
    const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器不支持图片处理");
    context.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", quality);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function CoverPicker({
  open,
  trip,
  landmarks = [],
  onClose,
  onSaved,
}: {
  open: boolean;
  trip: {
    id: string;
    title: string;
    city: string;
    destination: string;
    coverImage: string | null;
    /** 当前封面构图焦点 */
    coverFocus?: string;
    /** 系统自动匹配的基准封面（恢复用的兜底预览） */
    autoCoverImage?: string | null;
    autoCoverFocus?: string;
  };
  landmarks?: string[];
  onClose: () => void;
  onSaved: (cover: SavedCover) => void;
}) {
  const [tab, setTab] = useState<TabKey>("library");
  const [options, setOptions] = useState<CoverOption[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [focusDraft, setFocusDraft] = useState(trip.coverFocus ?? "center");
  const [urlDraft, setUrlDraft] = useState("");
  const [previewBroken, setPreviewBroken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fallback = fallbackCoverFor(trip.city);
  // 用字符串做依赖，避免父组件每次渲染传入新数组导致重复请求
  const landmarkKey = landmarks.slice(0, 4).join(",");

  // 打开时拉取该目的地/地标的地标精选图
  useEffect(() => {
    if (!open) return;
    setError(null);
    setPreviewBroken(false);
    setTab("library");
    setSelected(trip.coverImage);
    setFocusDraft(trip.coverFocus ?? "center");
    setUrlDraft(/^https?:\/\//i.test(trip.coverImage ?? "") ? (trip.coverImage as string) : "");
    let cancelled = false;
    setLoadingOptions(true);
    const params = new URLSearchParams({
      city: trip.city,
      destination: trip.destination,
      landmarks: landmarkKey,
    });
    fetch(`/api/places/covers?${params.toString()}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((json: { options?: CoverOption[] } | null) => {
        if (cancelled) return;
        setOptions(json?.options ?? []);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoadingOptions(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, trip.city, trip.destination, trip.coverImage, landmarkKey]);

  const save = useCallback(
    async (
      coverImage: string | null,
      coverSource: CoverSource,
      coverFocus: string,
    ) => {
      setBusy(true);
      setError(null);
      try {
        const response = await fetch(`/api/trips/${trip.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ coverImage, coverSource, coverFocus }),
        });
        if (!response.ok) {
          const json = (await response.json().catch(() => null)) as
            | { error?: string }
            | null;
          throw new Error(json?.error ?? "保存失败");
        }
        const json = (await response.json().catch(() => null)) as
          | {
              coverImage?: string | null;
              coverSource?: string | null;
              coverFocus?: string | null;
              autoCoverImage?: string | null;
              autoCoverFocus?: string | null;
            }
          | null;
        onSaved({
          coverImage: json?.coverImage ?? coverImage,
          coverSource: (json?.coverSource as CoverSource) ?? coverSource,
          coverFocus: json?.coverFocus ?? coverFocus,
          autoCoverImage: json?.autoCoverImage ?? trip.autoCoverImage ?? null,
          autoCoverFocus: json?.autoCoverFocus ?? trip.autoCoverFocus ?? "center",
        });
        onClose();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "封面保存失败，请重试");
      } finally {
        setBusy(false);
      }
    },
    [onClose, onSaved, trip.autoCoverFocus, trip.autoCoverImage, trip.id],
  );

  /** 一键恢复系统自动匹配封面（同时重置自定义覆盖与焦点） */
  const restoreAutoCover = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/trips/${trip.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restoreAutoCover: true }),
      });
      const json = (await response.json().catch(() => null)) as
        | {
            coverImage?: string | null;
            coverSource?: string | null;
            coverFocus?: string | null;
            autoCoverImage?: string | null;
            autoCoverFocus?: string | null;
            error?: string;
          }
        | null;
      if (!response.ok) throw new Error(json?.error ?? "恢复失败，请重试");
      onSaved({
        coverImage: json?.coverImage ?? null,
        coverSource: "AUTO",
        coverFocus: json?.coverFocus ?? "center",
        autoCoverImage: json?.autoCoverImage ?? null,
        autoCoverFocus: json?.autoCoverFocus ?? "center",
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "恢复失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("请选择图片文件");
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      setError("图片不能大于 12MB");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const dataUrl = await fileToDataUrl(file);
      setSelected(dataUrl);
      setPreviewBroken(false);
    } catch {
      setError("图片处理失败，请换一张试试");
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  const previewSrc = selected || options[0]?.url || fallback;

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center p-0 sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="关闭封面选择"
        onClick={onClose}
        className="absolute inset-0 bg-slate-900/35 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="更换旅程封面"
        className="relative w-full max-w-[560px] overflow-hidden rounded-t-3xl border border-white/70 bg-white/85 shadow-[0_-10px_60px_-20px_rgba(76,29,149,0.45)] backdrop-blur-2xl sm:rounded-3xl"
      >
        {/* 顶部预览 */}
        <div className="relative h-32 w-full overflow-hidden bg-violet-50">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={previewBroken ? fallback : previewSrc}
            alt="封面预览"
            onError={() => setPreviewBroken(true)}
            className="h-full w-full object-cover transition-[object-position] duration-300"
            style={{ objectPosition: coverObjectPosition(focusDraft) }}
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-white/90 via-white/20 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-3">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-violet-700">更换旅程封面</p>
              <p className="truncate text-[12px] text-slate-600">{trip.title}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/70 bg-white/70 text-slate-500 backdrop-blur transition hover:bg-white hover:text-slate-700"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 构图焦点微调：防止裁掉穹顶 / 塔尖 / 街道主体 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-white/60 px-3 py-2">
          <span className="text-[11px] font-medium text-slate-500">构图焦点</span>
          {COVER_FOCUS_PRESETS.map((preset) => {
            const active = isFocusPresetActive(focusDraft, preset.key);
            return (
              <button
                key={preset.key}
                type="button"
                onClick={() => setFocusDraft(preset.key)}
                title={preset.hint}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[11px] font-medium transition",
                  active
                    ? "border-violet-300 bg-violet-50 text-violet-700 shadow-[0_0_0_2px_rgba(167,139,250,0.18)]"
                    : "border-slate-200 bg-white/80 text-slate-500 hover:border-violet-200 hover:text-violet-600",
                )}
              >
                {preset.label}
              </button>
            );
          })}
          <div
            className="ml-auto grid grid-cols-3 gap-1 rounded-lg border border-slate-200 bg-white/80 p-1"
            role="group"
            aria-label="3×3 构图焦点"
          >
            {COVER_FOCUS_GRID.map((cell) => {
              const active =
                coverObjectPosition(focusDraft) === `${cell.x}% ${cell.y}%`;
              return (
                <button
                  key={`${cell.x}-${cell.y}`}
                  type="button"
                  onClick={() => setFocusDraft(`${cell.x}% ${cell.y}%`)}
                  title={`焦点：${cell.label}`}
                  aria-label={`焦点${cell.label}`}
                  className={cn(
                    "h-2.5 w-2.5 rounded-full transition",
                    active
                      ? "bg-violet-500 shadow-[0_0_0_2px_rgba(167,139,250,0.28)]"
                      : "bg-slate-200 hover:bg-violet-300",
                  )}
                />
              );
            })}
          </div>
        </div>

        {/* Tab 切换 */}
        <div className="flex items-center gap-1 border-b border-slate-100 px-3 pt-2">
          {TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-t-lg px-3 py-2 text-[12px] font-medium transition",
                  active
                    ? "border-b-2 border-violet-500 text-violet-700"
                    : "border-b-2 border-transparent text-slate-400 hover:text-slate-600",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="max-h-[52vh] overflow-y-auto p-3">
          {tab === "library" && (
            <>
              {loadingOptions ? (
                <div className="flex items-center justify-center gap-2 py-10 text-[12px] text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  正在检索 {trip.city} 的地标实景图…
                </div>
              ) : options.length === 0 ? (
                <p className="py-8 text-center text-[12px] text-slate-400">
                  暂时未取到该目的地的实景图，试试本地上传或图片链接
                </p>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {options.map((option) => {
                    const active = selected === option.url;
                    return (
                      <button
                        key={option.url}
                        type="button"
                        onClick={() => {
                          setSelected(option.url);
                          setPreviewBroken(false);
                        }}
                        className={cn(
                          "group relative aspect-[4/3] overflow-hidden rounded-xl border-2 transition",
                          active
                            ? "border-violet-500 shadow-[0_0_0_3px_rgba(139,92,246,0.18)]"
                            : "border-transparent hover:border-violet-300",
                        )}
                        title={option.label}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={option.url}
                          alt={option.label}
                          loading="lazy"
                          onError={(event) => {
                            event.currentTarget.src = fallback;
                          }}
                          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                        />
                        {active && (
                          <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-violet-500 text-white shadow">
                            <Check className="h-3 w-3" />
                          </span>
                        )}
                        <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-slate-900/70 to-transparent px-1.5 py-1 text-left text-[9px] text-white/90">
                          {option.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {tab === "upload" && (
            <div className="space-y-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(event) => {
                  void handleFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy}
                className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-violet-200 bg-violet-50/40 py-10 text-violet-600 transition hover:border-violet-300 hover:bg-violet-50 disabled:opacity-60"
              >
                {busy ? (
                  <Loader2 className="h-6 w-6 animate-spin" />
                ) : (
                  <ImagePlus className="h-6 w-6" />
                )}
                <span className="text-[12.5px] font-medium">
                  {busy ? "正在压缩图片…" : "从电脑或相册选择图片"}
                </span>
                <span className="text-[11px] text-slate-400">
                  支持 JPG / PNG / WebP，自动压缩后点「保存封面」生效
                </span>
              </button>
            </div>
          )}

          {tab === "url" && (
            <div className="space-y-3">
              <label className="block text-[11.5px] font-medium text-slate-500">
                粘贴高清实景图链接
              </label>
              <input
                value={urlDraft}
                onChange={(event) => {
                  setUrlDraft(event.target.value);
                  setSelected(event.target.value.trim());
                  setPreviewBroken(false);
                }}
                placeholder="https://images.example.com/city.jpg"
                className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-[12.5px] text-slate-700 outline-none transition focus:border-violet-300 focus:ring-2 focus:ring-violet-100"
              />
              <p className="text-[11px] text-slate-400">
                链接打不开时会自动回退到该目的地的默认地标实景图。
              </p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewBroken ? fallback : urlDraft.trim() || fallback}
                alt="链接预览"
                onError={() => setPreviewBroken(true)}
                className="h-32 w-full rounded-xl object-cover"
                style={{ objectPosition: coverObjectPosition(focusDraft) }}
              />
            </div>
          )}

          {error && (
            <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11.5px] text-rose-600">
              {error}
            </p>
          )}
        </div>

        {/* 底部操作 */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-white/70 px-3 py-2.5">
          <button
            type="button"
            onClick={() => void restoreAutoCover()}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-violet-600 transition hover:bg-violet-50 hover:text-violet-700 disabled:opacity-40"
            title="还原为系统按目的地与地标自动匹配的实景封面"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            恢复自动匹配封面
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl px-3 py-2 text-[12px] text-slate-500 transition hover:bg-slate-100"
            >
              取消
            </button>
            <button
              type="button"
              disabled={
              busy ||
              !selected ||
              (selected === trip.coverImage &&
                focusDraft === (trip.coverFocus ?? "center"))
            }
            onClick={() => {
              if (!selected) return;
              const source: CoverSource =
                selected.startsWith("data:image/")
                  ? "UPLOAD"
                  : /^https?:\/\//i.test(selected)
                    ? "URL"
                    : "LANDMARK";
              void save(selected, source, focusDraft);
            }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[linear-gradient(135deg,#7c3aed_0%,#a78bfa_100%)] px-4 py-2 text-[12.5px] font-medium text-white shadow-[0_8px_20px_-10px_rgba(109,40,217,0.8)] transition hover:-translate-y-0.5 hover:shadow-[0_12px_26px_-10px_rgba(109,40,217,0.9)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              保存封面
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}