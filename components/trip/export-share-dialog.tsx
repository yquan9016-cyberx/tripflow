"use client";

import { useMemo, useState } from "react";
import {
  Check,
  Copy,
  Download,
  FileText,
  Loader2,
  Printer,
  Share2,
  X,
} from "lucide-react";

import type { UiDay } from "@/components/trip/types";
import {
  CATEGORY_LABEL,
  formatDayLabel,
  formatLocalRange,
  formatLocalTime,
} from "@/components/trip/utils";
import { useTripTimeZone } from "@/components/trip/trip-time-zone";
import { cn } from "@/lib/utils";

/**
 * 导出 / 分享面板（零依赖方案）：
 * - 导出 PDF：走浏览器打印（@media print 已排版为 A4 逐日手册）
 * - 下载分享图：生成内联 SVG 海报 → canvas 转 PNG，无第三方库、无跨域图
 * - 复制文案：纯文本行程，可直接粘贴到微信 / 备忘录
 */

const POSTER_WIDTH = 900;
const POSTER_HEIGHT = 1200;
const FONT_STACK =
  "'PingFang SC','Microsoft YaHei','Noto Sans SC','Noto Sans KR',Arial,sans-serif";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 中文按 1em、西文按 0.56em 粗略估宽，用于换行与省略 */
function textWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) {
    width += /[\u3000-\u9fff\uff00-\uffef]/.test(char)
      ? fontSize
      : fontSize * 0.56;
  }
  return width;
}

function wrapText(
  text: string,
  fontSize: number,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let current = "";
  let truncated = false;
  for (const char of text) {
    if (lines.length === maxLines) {
      truncated = true;
      break;
    }
    const next = current + char;
    if (textWidth(next, fontSize) > maxWidth && current) {
      lines.push(current);
      current = char;
      if (lines.length === maxLines) {
        truncated = true;
        break;
      }
    } else {
      current = next;
    }
  }
  if (!truncated && current && lines.length < maxLines) lines.push(current);
  if (truncated && lines.length > 0) {
    lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, -1)}…`;
  }
  return lines.length > 0 ? lines : [""];
}

function truncateText(text: string, fontSize: number, maxWidth: number): string {
  if (textWidth(text, fontSize) <= maxWidth) return text;
  let out = "";
  for (const char of text) {
    if (textWidth(`${out}${char}…`, fontSize) > maxWidth) break;
    out += char;
  }
  return `${out}…`;
}

function buildPosterSvg({
  title,
  destination,
  dateRange,
  days,
  totalItems,
}: {
  title: string;
  destination: string;
  dateRange: string;
  days: UiDay[];
  totalItems: number;
}): string {
  const titleLines = wrapText(title, 54, 760, 3);
  const titleStart = 208;
  let cursor = titleStart;

  const titleSvg = titleLines
    .map((line, index) => {
      cursor = titleStart + index * 70;
      return `<text x="64" y="${cursor}" font-family="${FONT_STACK}" font-size="54" font-weight="700" fill="#241a4d">${escapeXml(line)}</text>`;
    })
    .join("");

  const metaY = titleStart + (titleLines.length - 1) * 70 + 58;

  const chips: { label: string; width: number }[] = [
    { label: `${days.length} 天`, width: 0 },
    { label: `${totalItems} 个节点`, width: 0 },
  ].map((chip) => ({
    ...chip,
    width: Math.round(textWidth(chip.label, 22)) + 48,
  }));

  let chipX = 64;
  const chipSvg = chips
    .map((chip) => {
      const rect = `<rect x="${chipX}" y="${metaY + 44}" width="${chip.width}" height="46" rx="23" fill="#ffffff" fill-opacity="0.86" stroke="#ddd6fe" stroke-width="1.5"/>`;
      const text = `<text x="${chipX + chip.width / 2}" y="${metaY + 74}" font-family="${FONT_STACK}" font-size="22" font-weight="600" fill="#6d28d9" text-anchor="middle">${escapeXml(chip.label)}</text>`;
      chipX += chip.width + 14;
      return rect + text;
    })
    .join("");

  const dividerY = metaY + 128;
  const sectionY = dividerY + 58;

  const rows = days.slice(0, 8).map((day, index) => {
    const highlights = day.items
      .slice(0, 2)
      .map((item) => item.node.name)
      .join(" · ");
    const rowY = sectionY + 58 + index * 56;
    const body = truncateText(highlights || "自由活动 / 机动安排", 24, 600);
    return (
      `<g><rect x="64" y="${rowY - 26}" width="64" height="30" rx="8" fill="#ede9fe"/>` +
      `<text x="96" y="${rowY - 5}" font-family="${FONT_STACK}" font-size="17" font-weight="700" fill="#7c3aed" text-anchor="middle">D${day.dayIndex}</text>` +
      `<text x="146" y="${rowY - 5}" font-family="${FONT_STACK}" font-size="24" fill="#334155">${escapeXml(body)}</text></g>`
    );
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${POSTER_WIDTH}" height="${POSTER_HEIGHT}" viewBox="0 0 ${POSTER_WIDTH} ${POSTER_HEIGHT}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#faf5ff"/>
      <stop offset="0.55" stop-color="#f5f3ff"/>
      <stop offset="1" stop-color="#eef2ff"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#7c3aed"/>
      <stop offset="1" stop-color="#a78bfa"/>
    </linearGradient>
  </defs>
  <rect width="${POSTER_WIDTH}" height="${POSTER_HEIGHT}" fill="url(#bg)"/>
  <circle cx="792" cy="128" r="232" fill="#c4b5fd" fill-opacity="0.26"/>
  <circle cx="86" cy="1058" r="206" fill="#a5b4fc" fill-opacity="0.2"/>
  <circle cx="828" cy="962" r="118" fill="#f5d0fe" fill-opacity="0.24"/>
  <text x="64" y="104" font-family="${FONT_STACK}" font-size="20" font-weight="600" letter-spacing="6" fill="#7c3aed">TRIPFLOW</text>
  <text x="836" y="104" font-family="${FONT_STACK}" font-size="20" letter-spacing="2" fill="#a78bfa" text-anchor="end">旅程海报</text>
  ${titleSvg}
  <text x="64" y="${metaY}" font-family="${FONT_STACK}" font-size="24" fill="#6d28d9">${escapeXml(truncateText(`${destination} · ${dateRange}`, 24, 760))}</text>
  ${chipSvg}
  <rect x="64" y="${dividerY}" width="772" height="1.5" fill="#ddd6fe"/>
  <text x="64" y="${sectionY}" font-family="${FONT_STACK}" font-size="20" font-weight="600" letter-spacing="4" fill="#a78bfa">逐日行程</text>
  ${rows.join("")}
  <rect x="64" y="1096" width="772" height="1" fill="#ede9fe"/>
  <text x="64" y="1140" font-family="${FONT_STACK}" font-size="20" fill="#8b8ba7">拖动即重排 · 随时出发</text>
  <text x="836" y="1140" font-family="${FONT_STACK}" font-size="20" font-weight="600" fill="#7c3aed" text-anchor="end">tripflow</text>
  <rect x="0" y="1188" width="${POSTER_WIDTH}" height="12" fill="url(#accent)"/>
</svg>`;
}

function buildShareText({
  title,
  destination,
  dateRange,
  days,
  timeZone,
}: {
  title: string;
  destination: string;
  dateRange: string;
  days: UiDay[];
  timeZone: string;
}): string {
  const total = days.reduce((sum, day) => sum + day.items.length, 0);
  const lines: string[] = [
    `【${title}】`,
    `${destination} · ${dateRange} · ${days.length} 天 ${total} 个节点`,
    "",
  ];
  days.forEach((day) => {
    lines.push(`Day ${day.dayIndex}｜${formatDayLabel(day.date, timeZone)}`);
    day.items.forEach((item) => {
      lines.push(
        `  ${formatLocalTime(item.arrivalTime, timeZone)}-${formatLocalTime(item.departureTime, timeZone)}  ` +
          `${item.node.name}（${CATEGORY_LABEL[item.node.category] ?? "地点"}）`,
      );
    });
    lines.push("");
  });
  lines.push("由 TripFlow 生成 · 时间均为当地时间");
  return lines.join("\n");
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("海报渲染失败"));
    image.src = source;
  });
}

export function ExportShareDialog({
  open,
  onClose,
  title,
  destination,
  startDate,
  endDate,
  days,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  days: UiDay[];
  onToast?: (message: string, tone: "success" | "error") => void;
}) {
  const [busy, setBusy] = useState<"image" | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timeZone = useTripTimeZone();

  const dateRange = useMemo(
    () => formatLocalRange(startDate, endDate, timeZone),
    [startDate, endDate, timeZone],
  );
  const totalItems = useMemo(
    () => days.reduce((sum, day) => sum + day.items.length, 0),
    [days],
  );
  const svg = useMemo(
    () => buildPosterSvg({ title, destination, dateRange, days, totalItems }),
    [title, destination, dateRange, days, totalItems],
  );
  const previewSrc = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    [svg],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(
        buildShareText({ title, destination, dateRange, days, timeZone }),
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("浏览器未授权剪贴板，请手动选择复制");
    }
  };

  const handleDownload = async () => {
    setBusy("image");
    setError(null);
    try {
      const image = await loadImage(previewSrc);
      const canvas = document.createElement("canvas");
      canvas.width = POSTER_WIDTH * 2;
      canvas.height = POSTER_HEIGHT * 2;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("浏览器不支持导出图片");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (result) => (result ? resolve(result) : reject(new Error("生成失败"))),
          "image/png",
        );
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `TripFlow-${destination.replace(/[\\/:*?"<>|\s]+/g, "-")}-行程.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      onToast?.("分享图已生成，请在下载目录查看", "success");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "分享图生成失败";
      setError(message);
      onToast?.(message, "error");
    } finally {
      setBusy(null);
    }
  };

  const handlePrint = () => {
    onClose();
    // 等弹窗卸载后再唤起打印，避免遮罩被打进 PDF
    window.setTimeout(() => window.print(), 160);
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[160] flex items-end justify-center sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="关闭导出分享"
        onClick={onClose}
        className="absolute inset-0 bg-slate-900/35 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="导出或分享行程"
        className="relative z-10 w-full max-w-[520px] overflow-hidden rounded-t-3xl border border-white/70 bg-white/90 shadow-[0_-10px_60px_-20px_rgba(76,29,149,0.45)] backdrop-blur-2xl sm:rounded-3xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-violet-600">
              <Share2 className="h-3.5 w-3.5" />
              Export &amp; Share
            </p>
            <h2 className="mt-0.5 text-lg font-semibold tracking-tight text-slate-900">
              导出 / 分享行程
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {days.length} 天 · {totalItems} 个节点 · 全部为当地时间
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

        <div className="max-h-[70vh] overflow-y-auto px-5 py-4">
          <div className="rounded-2xl border border-violet-100 bg-gradient-to-br from-violet-50/80 via-white to-indigo-50/60 p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewSrc}
              alt="分享图预览"
              className="mx-auto max-h-56 w-auto rounded-xl shadow-[0_16px_36px_-18px_rgba(124,58,237,0.55)] ring-1 ring-white/70"
            />
            <p className="mt-2 text-center text-[11px] text-slate-500">
              分享图预览 · 900 × 1200 PNG（2 倍分辨率导出）
            </p>
          </div>

          <div className="mt-3 space-y-2">
            <button
              type="button"
              onClick={handlePrint}
              className="flex w-full items-center gap-3 rounded-2xl border border-slate-200 bg-white/80 px-3.5 py-3 text-left transition hover:border-violet-200 hover:bg-violet-50/50"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
                <Printer className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-slate-900">
                  导出 PDF
                </span>
                <span className="block text-[11px] text-slate-500">
                  A4 逐日手册，打印对话框里选择「另存为 PDF」
                </span>
              </span>
              <FileText className="h-4 w-4 shrink-0 text-slate-300" />
            </button>

            <button
              type="button"
              onClick={handleCopy}
              className="flex w-full items-center gap-3 rounded-2xl border border-slate-200 bg-white/80 px-3.5 py-3 text-left transition hover:border-violet-200 hover:bg-violet-50/50"
            >
              <span
                className={cn(
                  "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                  copied
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-indigo-100 text-indigo-700",
                )}
              >
                {copied ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-slate-900">
                  {copied ? "已复制到剪贴板" : "复制行程文案"}
                </span>
                <span className="block text-[11px] text-slate-500">
                  纯文本，可直接粘贴到微信 / 备忘录
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleDownload()}
              disabled={busy !== null}
              className="flex w-full items-center gap-3 rounded-2xl border border-violet-200 bg-violet-50/70 px-3.5 py-3 text-left transition hover:border-violet-300 hover:bg-violet-100/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-600 text-white">
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-slate-900">
                  {busy ? "正在生成分享图…" : "下载分享图"}
                </span>
                <span className="block text-[11px] text-slate-500">
                  薰衣草紫海报，适合发朋友圈 / 群聊
                </span>
              </span>
            </button>
          </div>

          {error && (
            <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-[11.5px] text-rose-700">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}