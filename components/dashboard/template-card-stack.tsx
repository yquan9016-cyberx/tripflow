"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Loader2,
  MapPin,
} from "lucide-react";

import type { TripTemplateSummary } from "@/src/lib/trip-templates";

/** 空闲自动切牌间隔 */
const AUTO_CYCLE_MS = 3800;
/** 当前牌滑出动画时长，与 CSS 过渡保持一致 */
const EXIT_MS = 560;
/** 触摸横滑判定阈值（px） */
const SWIPE_THRESHOLD = 44;

interface Pose {
  x: number;
  y: number;
  scale: number;
  rotate: number;
  opacity: number;
  z: number;
}

/** 第 0 张在最前，1/2 张在后方错落露出边缘；更深的牌隐藏。
 *  偏移量与缩放逐层递减，形成柔和的「呼吸感」叠层。 */
function poseForRank(rank: number, compact: boolean): Pose {
  if (rank === 0) return { x: 0, y: 0, scale: 1, rotate: 0, opacity: 1, z: 40 };
  if (rank === 1) {
    return compact
      ? { x: 14, y: 13, scale: 0.96, rotate: 1.5, opacity: 0.95, z: 30 }
      : { x: 22, y: 17, scale: 0.96, rotate: 1.8, opacity: 0.95, z: 30 };
  }
  if (rank === 2) {
    return compact
      ? { x: 26, y: 24, scale: 0.92, rotate: 2.9, opacity: 0.86, z: 20 }
      : { x: 42, y: 32, scale: 0.92, rotate: 3.4, opacity: 0.86, z: 20 };
  }
  return compact
    ? { x: 34, y: 33, scale: 0.9, rotate: 4.0, opacity: 0, z: 10 }
    : { x: 58, y: 44, scale: 0.885, rotate: 4.8, opacity: 0, z: 10 };
}

/** 被切走的牌：向左上方优雅滑出并淡出 */
const EXIT_POSE: Pose = {
  x: -230,
  y: -46,
  scale: 0.92,
  rotate: -8,
  opacity: 0,
  z: 45,
};

/** 订阅媒体查询，首帧统一按 false 渲染，避免 SSR/水合不一致 */
function useMatchMedia(query: string): boolean {
  const [matched, setMatched] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const apply = () => setMatched(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [query]);
  return matched;
}

export function TemplateCardStack({
  templates,
  cloningId,
  onClone,
}: {
  templates: TripTemplateSummary[];
  cloningId: string | null;
  onClone: (templateId: string) => void;
}) {
  const total = templates.length;
  const [active, setActive] = useState(0);
  const [outgoing, setOutgoing] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const compact = useMatchMedia("(max-width: 640px)");
  const reduceMotion = useMatchMedia("(prefers-reduced-motion: reduce)");

  const activeRef = useRef(0);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  /** 切换：把目标牌提前，同时让旧的前牌滑出 */
  const goTo = useCallback(
    (next: number) => {
      if (total <= 1) return;
      const target = ((next % total) + total) % total;
      const from = activeRef.current;
      if (from === target) return;
      activeRef.current = target;
      setOutgoing(from);
      setActive(target);
    },
    [total],
  );

  // 滑出动画结束后收回，交由叠放姿态接管
  useEffect(() => {
    if (outgoing === null) return;
    const timer = window.setTimeout(() => setOutgoing(null), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [outgoing]);

  // 未悬停/未触摸时自动轮播；每次切牌后重新计时
  useEffect(() => {
    if (paused || reduceMotion || total <= 1) return;
    const timer = window.setTimeout(
      () => goTo(activeRef.current + 1),
      AUTO_CYCLE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [paused, active, reduceMotion, total, goTo]);

  const touchStartX = useRef<number | null>(null);

  const handleTouchStart = (event: React.TouchEvent) => {
    touchStartX.current = event.touches[0]?.clientX ?? null;
    setPaused(true);
  };

  const handleTouchEnd = (event: React.TouchEvent) => {
    const start = touchStartX.current;
    touchStartX.current = null;
    const end = event.changedTouches[0]?.clientX;
    if (start !== null && typeof end === "number") {
      const delta = end - start;
      if (Math.abs(delta) > SWIPE_THRESHOLD) {
        goTo(activeRef.current + (delta < 0 ? 1 : -1));
      }
    }
    setPaused(false);
  };

  if (total === 0) return null;

  return (
    <div
      role="region"
      aria-roledescription="carousel"
      aria-label="全球灵感路线模板"
      className="w-full select-none"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <div
        className="relative mx-auto h-[452px] w-full max-w-[470px] overflow-hidden sm:h-[520px]"
        style={{ perspective: "1200px" }}
      >
        {/* 卡牌叠背后的柔和光晕 */}
        <div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 h-[300px] w-[300px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgba(167,139,250,0.35),rgba(167,139,250,0)_70%)] blur-2xl"
        />

        {templates.map((template, index) => {
          const rank = ((index - active) % total + total) % total;
          const isLeaving = outgoing === index;
          const isFront = rank === 0 && !isLeaving;
          const pose = isLeaving ? EXIT_POSE : poseForRank(rank, compact);
          // 露出的第 2、3 张可点击提前切到最前；滑出中与完全隐藏的牌不接收事件
          const interactive = isFront || (!isLeaving && rank < 3);

          // 最前牌用更深的薰衣草投影，后方的牌统一用柔和的紫色光晕
          const cardShadow = isFront
            ? "shadow-[0_26px_60px_-20px_rgba(124,92,255,0.34),0_8px_20px_-12px_rgba(76,29,149,0.16)]"
            : "shadow-[0_20px_50px_rgba(124,92,255,0.12)]";

          return (
            <article
              key={template.id}
              aria-hidden={!isFront}
              className="absolute left-1/2 top-1/2 h-[380px] w-[286px] origin-center sm:h-[424px] sm:w-[350px]"
              style={{
                zIndex: pose.z,
                opacity: pose.opacity,
                transform: `translate(-50%, -50%) translate(${pose.x}px, ${pose.y}px) scale(${pose.scale}) rotate(${pose.rotate}deg)`,
                transition: reduceMotion
                  ? "none"
                  : "transform 560ms cubic-bezier(0.22, 0.61, 0.36, 1), opacity 480ms ease-out",
                willChange: "transform, opacity",
                pointerEvents: interactive ? "auto" : "none",
              }}
            >
              <div
                className={`relative flex h-full w-full flex-col overflow-hidden rounded-[26px] border border-white/80 bg-white/[0.94] ring-1 ring-violet-200/45 ${cardShadow}`}
              >
                {/* 上半部分：切合主题的实景风光大图 */}
                <div className="relative h-52 w-full shrink-0 overflow-hidden sm:h-60">
                  <Image
                    src={template.image}
                    alt={template.imageAlt}
                    fill
                    priority={isFront}
                    sizes="(max-width: 640px) 286px, 350px"
                    className="object-cover"
                  />
                  {/* 从透明到珍珠白 / 淡紫毛玻璃的平滑渐变，与文字区自然融合 */}
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-white via-white/55 to-transparent"
                  />
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-violet-100/40 to-transparent"
                  />

                  {/* 左上角：半透明毛玻璃徽章（国家代码 / 天数 / 节点数） */}
                  <div className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full border border-white/70 bg-white/55 px-2.5 py-1 text-[10.5px] font-medium leading-none text-slate-700 shadow-[0_2px_10px_-4px_rgba(76,29,149,0.4)] backdrop-blur-md">
                    <span className="font-semibold tracking-wider text-violet-700">
                      {template.countryCode}
                    </span>
                    <span aria-hidden className="text-violet-200">
                      ·
                    </span>
                    <span className="tabular-nums">{template.days}天</span>
                    <span aria-hidden className="text-violet-200">
                      ·
                    </span>
                    <span className="tabular-nums">
                      {template.nodeCount}个节点
                    </span>
                  </div>

                  {/* 右下角：极简城市标签 */}
                  <div className="absolute bottom-2.5 right-3 inline-flex items-center gap-1 rounded-full border border-white/60 bg-white/45 px-2 py-0.5 text-[10px] font-medium tracking-wide text-slate-600 backdrop-blur-md">
                    <MapPin className="h-2.5 w-2.5 text-violet-400" />
                    {template.city}
                  </div>
                </div>

                {/* 下半部分：标题 / 路线亮点 / 主操作 */}
                <div className="relative flex flex-1 flex-col px-4 pb-4 pt-2">
                  <h3 className="line-clamp-2 text-[14.5px] font-semibold leading-snug tracking-tight text-slate-900">
                    {template.title}
                  </h3>
                  <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-slate-500">
                    {template.blurb}
                  </p>

                  <button
                    type="button"
                    onClick={() => onClone(template.id)}
                    disabled={cloningId !== null}
                    aria-label={`添加到我的工作台：${template.title}`}
                    className="group/cta mt-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-[linear-gradient(135deg,#7c3aed_0%,#a78bfa_100%)] px-3 py-2.5 text-[12.5px] font-medium text-white shadow-[0_6px_16px_-8px_rgba(109,40,217,0.7),inset_0_1px_0_rgba(255,255,255,0.28)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_26px_-10px_rgba(109,40,217,0.85),inset_0_1px_0_rgba(255,255,255,0.32)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0 disabled:hover:shadow-none"
                  >
                    {cloningId === template.id ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        正在导入…
                      </>
                    ) : (
                      <>
                        添加到我的工作台
                        <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover/cta:translate-x-0.5" />
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* 后方卡牌：点击露出的边缘即可提前切到最前 */}
              {!isFront && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`将「${template.title}」切换到最前`}
                  onClick={() => goTo(index)}
                  className="absolute inset-0 z-10 cursor-pointer rounded-[26px] focus-visible:outline-none"
                />
              )}
            </article>
          );
        })}
      </div>

      {/* 指示器 + 左右微调 */}
      <div className="mt-1 flex items-center justify-center gap-3">
        <button
          type="button"
          aria-label="上一条路线"
          onClick={() => goTo(active - 1)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-violet-200/70 bg-white/70 text-violet-600 shadow-sm backdrop-blur transition hover:border-violet-300 hover:bg-violet-50 hover:text-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/50"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-0.5">
          {templates.map((template, index) => {
            const isActive = index === active;
            return (
              <button
                key={template.id}
                type="button"
                aria-label={`查看 ${template.title}`}
                aria-current={isActive ? "true" : undefined}
                onClick={() => goTo(index)}
                className="group/dot flex h-6 items-center justify-center px-1 focus-visible:outline-none"
              >
                <span
                  className={
                    isActive
                      ? "block h-1.5 w-5 rounded-full bg-[linear-gradient(90deg,#7c3aed,#a78bfa)] transition-all duration-300"
                      : "block h-1.5 w-1.5 rounded-full bg-violet-200 transition-all duration-300 group-hover/dot:bg-violet-300 group-focus-visible/dot:ring-2 group-focus-visible/dot:ring-violet-400/50"
                  }
                />
              </button>
            );
          })}
        </div>

        <button
          type="button"
          aria-label="下一条路线"
          onClick={() => goTo(active + 1)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-violet-200/70 bg-white/70 text-violet-600 shadow-sm backdrop-blur transition hover:border-violet-300 hover:bg-violet-50 hover:text-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/50"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
