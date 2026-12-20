"use client";

import { useEffect, useState } from "react";
import {
  CalendarDays,
  Camera,
  Copy,
  Loader2,
  MapPin,
  Trash2,
  X,
} from "lucide-react";

import {
  TRANSIT_LABEL,
  formatLocalRange,
} from "@/components/trip/utils";
import { fallbackCoverFor } from "@/src/lib/landmark-covers";
import { coverObjectPosition } from "@/src/lib/cover-focus";
import type { DashboardTrip } from "@/src/lib/trips";
import { cn } from "@/lib/utils";

const TRANSIT_EMOJI: Record<string, string> = {
  TRANSIT: "🚇",
  WALK: "🚶",
  TAXI: "🚗",
};

export function TripCard({
  trip,
  busy,
  onDuplicate,
  onDelete,
  onPickCover,
}: {
  trip: DashboardTrip;
  busy: boolean;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onPickCover: (trip: DashboardTrip) => void;
}) {
  const [imageUrl, setImageUrl] = useState<string | null>(trip.coverImage);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    // 已保存自定义封面时直接用，不再额外请求
    setImageUrl(trip.coverImage);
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
        setImageUrl(json.imageUrl);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [trip.city, trip.destination, trip.coverImage]);

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  const progress =
    trip.nodeCount > 0
      ? Math.round((trip.completedCount / trip.nodeCount) * 100)
      : 0;
  const titleParts = trip.title.split("·");

  return (
    <article className="group relative flex flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-lg">
      <a
        href={`/trips/${trip.id}`}
        className="absolute inset-0 z-10 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-offset-2"
        aria-label={`进入 ${trip.title}`}
      />

      <div className="relative h-40 w-full overflow-hidden bg-slate-100">
        {imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl}
            alt={`${trip.city} 城市风光`}
            loading="lazy"
            onError={() => setImageUrl(fallbackCoverFor(trip.city))}
            className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.04]"
            style={{ objectPosition: coverObjectPosition(trip.coverFocus) }}
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-slate-200 via-slate-100 to-violet-100/70" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-900/60 via-slate-900/5 to-slate-900/25" />

        <div className="absolute left-3 top-3 z-20 flex max-w-[calc(100%-8.5rem)] flex-wrap items-center gap-1.5">
          {trip.country && (
            <span className="rounded-full border border-white/30 bg-white/20 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-md">
              {trip.country}
            </span>
          )}
          <span className="inline-flex items-center gap-1 rounded-full border border-white/30 bg-white/20 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-md">
            <MapPin className="h-3 w-3" />
            {trip.city}
          </span>
        </div>

        <div className="absolute right-2 top-2 z-20 flex items-center gap-0.5 rounded-full border border-white/40 bg-white/25 p-0.5 shadow-sm backdrop-blur-md">
          {confirming ? (
            <>
              <button
                type="button"
                onClick={() => onDelete(trip.id)}
                disabled={busy}
                className="flex h-8 items-center gap-1 rounded-full bg-rose-500 px-2.5 text-[11px] font-medium text-white transition hover:bg-rose-600 disabled:opacity-60"
              >
                {busy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Trash2 className="h-3 w-3" />
                )}
                确认删除
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white/90 transition hover:bg-white/25"
                aria-label="取消删除"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onPickCover(trip)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white/90 transition hover:bg-white/25 focus-visible:bg-white/25 focus-visible:outline-none"
                title="更换封面"
                aria-label="更换封面"
              >
                <Camera className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onDuplicate(trip.id)}
                disabled={busy}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white/90 transition hover:bg-white/25 disabled:opacity-60"
                title="复制行程"
                aria-label="复制行程"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(true)}
                disabled={busy}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white/90 transition hover:bg-white/25 disabled:opacity-60"
                title="删除行程"
                aria-label="删除行程"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-1 flex-col p-4">
        <h3 className="truncate text-[15px] font-semibold leading-tight tracking-tight text-slate-900">
          {titleParts.map((part, index) => (
            <span key={`${index}-${part}`}>
              {index > 0 && (
                <span className="mx-1 font-normal text-slate-300">·</span>
              )}
              {part.trim()}
            </span>
          ))}
        </h3>

        <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] tabular-nums text-slate-500">
          <CalendarDays className="h-3.5 w-3.5 text-slate-400" />
          <span>{formatLocalRange(trip.startDate, trip.endDate, trip.timeZone)}</span>
          <span className="text-slate-300">·</span>
          <span>{trip.totalDays} 天</span>
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-200/70 bg-slate-50/90 px-2.5 py-0.5 text-[11px]">
            <span aria-hidden>
              {TRANSIT_EMOJI[trip.transitPreference] ?? "🚇"}
            </span>
            <span className="text-slate-400">交通</span>
            <span className="font-medium text-slate-700">
              {TRANSIT_LABEL[trip.transitPreference] ?? trip.transitPreference}
            </span>
          </span>
          <span className="inline-flex items-center rounded-full border border-slate-200/70 bg-slate-50/90 px-2.5 py-0.5 text-[11px]">
            <span className="text-slate-400">节奏</span>
            <span className="ml-1 font-medium text-slate-700">
              {trip.pacePreference === "RELAXED"
                ? "松弛"
                : trip.pacePreference === "PACKED"
                  ? "紧凑"
                  : "均衡"}
            </span>
          </span>
        </div>

        <div className="mt-auto pt-3.5">
          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span>
              已探索{" "}
              <span className="font-medium tabular-nums text-slate-700">
                {trip.completedCount}
              </span>{" "}
              / {trip.nodeCount} 站
            </span>
            <span className="tabular-nums text-slate-400">{progress}%</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={cn(
                "h-full rounded-full bg-gradient-to-r from-violet-500 via-violet-400 to-fuchsia-400 transition-[width] duration-500",
              )}
              style={{ width: `${Math.max(progress, trip.nodeCount > 0 ? 3 : 0)}%` }}
            />
          </div>
        </div>
      </div>
    </article>
  );
}
