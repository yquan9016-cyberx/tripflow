import { cn } from "@/lib/utils";

export type MapBrand = "google" | "naver" | "amap" | "apple";

/** 外部导航链接 id → 品牌；非保留品牌返回 null（用于过滤旧数据里的 KakaoMap / 百度地图） */
export function brandFromId(id: string): MapBrand | null {
  if (id === "google" || id === "naver" || id === "amap" || id === "apple") {
    return id;
  }
  return null;
}

/** 手机端极简短词，避免只剩图标无法分辨 */
export const MAP_BRAND_SHORT: Record<MapBrand, string> = {
  google: "Google",
  naver: "Naver",
  amap: "高德",
  apple: "Apple",
};

/**
 * 外部地图品牌徽标：Google 彩色图钉 / Naver 翠绿 N / 高德蓝底「高」/ Apple 标志。
 * 尺寸由 className 传入（如 `h-3.5 w-3.5`），字母徽标会跟随同尺寸。
 */
export function MapBrandIcon({
  brand,
  className,
}: {
  brand: MapBrand;
  className?: string;
}) {
  if (brand === "google") {
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className={cn("shrink-0", className)}
      >
        <path
          d="M12 2C7.58 2 4 5.58 4 10c0 5.5 8 12 8 12s8-6.5 8-12c0-4.42-3.58-8-8-8z"
          fill="#EA4335"
        />
        <circle cx="12" cy="10" r="3" fill="#fff" />
      </svg>
    );
  }

  if (brand === "naver") {
    return (
      <span
        aria-hidden
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-[3px] bg-[#03C75A] font-black leading-none text-white",
          className,
        )}
      >
        N
      </span>
    );
  }

  if (brand === "amap") {
    return (
      <span
        aria-hidden
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-[3px] bg-[#1677FF] font-bold leading-none text-white",
          className,
        )}
      >
        高
      </span>
    );
  }

  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn("shrink-0", className)}
      fill="currentColor"
    >
      <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.53 4.08zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
    </svg>
  );
}
