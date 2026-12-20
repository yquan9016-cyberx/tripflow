"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Compass, Plus, Sparkles } from "lucide-react";

import { CreateTripModal } from "@/components/dashboard/create-trip-modal";
import { CoverPicker } from "@/components/dashboard/cover-picker";
import { TemplateCardStack } from "@/components/dashboard/template-card-stack";
import { TripCard } from "@/components/dashboard/trip-card";
import type { DashboardTrip } from "@/src/lib/trips";
import type { TripTemplateSummary } from "@/src/lib/trip-templates";

type Toast = { message: string; tone: "success" | "error" };

export function DashboardShell({
  initialTrips,
  templates,
}: {
  initialTrips: DashboardTrip[];
  templates: TripTemplateSummary[];
}) {
  const router = useRouter();
  const [trips, setTrips] = useState<DashboardTrip[]>(initialTrips);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cloningId, setCloningId] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  /** 正在更换封面的旅程 */
  const [coverTrip, setCoverTrip] = useState<DashboardTrip | null>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/trips", { cache: "no-store" });
      if (!response.ok) return;
      const json = (await response.json()) as { trips?: DashboardTrip[] };
      setTrips(json.trips ?? []);
    } catch {
      // 列表刷新失败时保留当前数据
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const handleDuplicate = async (id: string) => {
    setBusyId(id);
    try {
      const response = await fetch(`/api/trips/${id}`, { method: "POST" });
      if (!response.ok) throw new Error("复制失败");
      setToast({ message: "已复制行程，可在下方卡片继续编辑", tone: "success" });
      await refresh();
    } catch {
      setToast({ message: "复制行程失败，请重试", tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      const response = await fetch(`/api/trips/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error("删除失败");
      setTrips((current) => current.filter((trip) => trip.id !== id));
      setToast({ message: "旅程已删除", tone: "success" });
      await refresh();
    } catch {
      setToast({ message: "删除旅程失败，请重试", tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleCloneTemplate = async (templateId: string) => {
    setCloningId(templateId);
    try {
      const response = await fetch("/api/trips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId }),
      });
      const json = (await response.json().catch(() => null)) as
        | { trip?: DashboardTrip; error?: string }
        | null;
      if (!response.ok || !json?.trip) {
        throw new Error(json?.error ?? "克隆失败");
      }
      router.push(`/trips/${json.trip.id}`);
    } catch {
      setToast({ message: "克隆灵感路线失败，请重试", tone: "error" });
      setCloningId(null);
    }
  };

  const totalNodes = trips.reduce((sum, trip) => sum + trip.nodeCount, 0);
  const totalExplored = trips.reduce(
    (sum, trip) => sum + trip.completedCount,
    0,
  );

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-slate-100 bg-white/60 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-slate-900 via-indigo-950 to-violet-700 shadow-xs">
              <svg viewBox="0 0 24 24" aria-hidden className="h-3.5 w-3.5">
                <path d="M12 2.6 19.2 21l-7.2-4.1L4.8 21 12 2.6Z" fill="#ffffff" />
              </svg>
            </span>
            <span className="text-sm font-semibold tracking-tight text-slate-800">
              TripFlow
            </span>
            <span className="rounded-full border border-violet-200/60 bg-violet-50/90 px-2 py-0.5 text-[11px] font-medium text-violet-700">
              全球旅程工作台
            </span>
          </div>

          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-violet-600 px-3.5 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-violet-700"
          >
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">新建全球旅程</span>
            <span className="sm:hidden">新建</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8">
        <section>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-[26px]">
                我的全球旅程
              </h1>
              <p className="mt-1 text-[13px] tabular-nums text-slate-500">
                共 {trips.length} 段旅程 · {totalNodes} 个节点 · 已探索{" "}
                {totalExplored} 站
              </p>
            </div>
            <p className="hidden items-center gap-1.5 text-[11px] text-slate-400 sm:flex">
              <Compass className="h-3.5 w-3.5" />
              点击卡片进入行程规划工作台
            </p>
          </div>

          {trips.length === 0 ? (
            <div className="mt-6 flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white/70 px-6 py-14 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-50 text-violet-500">
                <Sparkles className="h-5 w-5" />
              </span>
              <h2 className="mt-3 text-base font-semibold text-slate-900">
                还没有旅程，从一段新的出发开始
              </h2>
              <p className="mt-1 max-w-md text-[13px] text-slate-500">
                新建一趟全球旅程，或直接克隆下方的精选灵感路线，立刻体验多城市切换与智能排期。
              </p>
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-violet-700"
              >
                <Plus className="h-4 w-4" />
                新建全球旅程
              </button>
            </div>
          ) : (
            <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {trips.map((trip) => (
                <TripCard
                  key={trip.id}
                  trip={trip}
                  busy={busyId === trip.id}
                  onDuplicate={(id) => void handleDuplicate(id)}
                  onDelete={(id) => void handleDelete(id)}
                  onPickCover={(target) => setCoverTrip(target)}
                />
              ))}
            </div>
          )}
        </section>

        <section className="mt-12">
          <div className="flex flex-col items-center text-center">
            <div className="flex flex-wrap items-center justify-center gap-2">
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                全球灵感路线模板
              </h2>
              <span className="rounded-full border border-slate-200/70 bg-slate-50/90 px-2.5 py-0.5 text-[11px] text-slate-500">
                {templates.length} 条精选路线
              </span>
            </div>
            <p className="mt-1 text-[13px] text-slate-500">
              预置真实坐标与节点的精选路线，一键克隆到你的工作台
            </p>
          </div>

          <div className="mt-6 flex justify-center sm:mt-5">
            <TemplateCardStack
              templates={templates}
              cloningId={cloningId}
              onClone={(id) => void handleCloneTemplate(id)}
            />
          </div>
        </section>

        <footer className="mt-12 border-t border-slate-100 pt-4 text-[11px] text-slate-400">
          LLM 仅负责语义解析与文案生成；距离、时间窗、冲突检测均由 Route Engine
          纯代码计算。
        </footer>
      </main>

      <CreateTripModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={(trip) => {
          setModalOpen(false);
          router.push(`/trips/${trip.id}`);
        }}
      />

      {coverTrip && (
        <CoverPicker
          open
          trip={{
            id: coverTrip.id,
            title: coverTrip.title,
            city: coverTrip.city,
            destination: coverTrip.destination,
            coverImage: coverTrip.coverImage,
            coverFocus: coverTrip.coverFocus,
            autoCoverImage: coverTrip.autoCoverImage,
            autoCoverFocus: coverTrip.autoCoverFocus,
          }}
          onClose={() => setCoverTrip(null)}
          onSaved={(cover) => {
            setTrips((current) =>
              current.map((item) =>
                item.id === coverTrip.id
                  ? {
                      ...item,
                      coverImage: cover.coverImage,
                      coverSource: cover.coverSource,
                      coverFocus: cover.coverFocus,
                      autoCoverImage: cover.autoCoverImage,
                      autoCoverFocus: cover.autoCoverFocus,
                    }
                  : item,
              ),
            );
            setToast({
              message:
                cover.coverSource === "AUTO"
                  ? "已恢复系统自动匹配封面"
                  : "旅程封面已更新",
              tone: "success",
            });
          }}
        />
      )}

      {toast && (
        <div className="pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2">
          <div
            className={
              toast.tone === "success"
                ? "rounded-full bg-slate-900/95 px-4 py-2 text-xs text-white shadow-lg"
                : "rounded-full bg-rose-600/95 px-4 py-2 text-xs text-white shadow-lg"
            }
          >
            {toast.message}
          </div>
        </div>
      )}
    </div>
  );
}
