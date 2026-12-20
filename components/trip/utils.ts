import { DEFAULT_TIMEZONE, zonedParts } from "@/src/lib/timezone";

export const CATEGORY_LABEL: Record<string, string> = {
  ATTRACTION: "景点",
  RESTAURANT: "餐厅",
  SHOPPING: "购物",
  SHOW: "演出",
  HOTEL: "酒店",
  TRANSPORT: "交通",
  // 数据库历史值兼容
  FLIGHT: "交通",
  EVENT: "演出",
};

export const CATEGORY_EMOJI: Record<string, string> = {
  ATTRACTION: "🏞️",
  RESTAURANT: "🍽️",
  SHOPPING: "🛍️",
  SHOW: "🎭",
  HOTEL: "🏨",
  TRANSPORT: "🚄",
  // 数据库历史值兼容
  FLIGHT: "✈️",
  EVENT: "🎤",
};

export const TRANSIT_LABEL: Record<string, string> = {
  WALK: "步行",
  TRANSIT: "公共交通",
  TAXI: "驾车/打车",
  DRIVING: "驾车/打车",
};

export const DIRECTION_MODE_EMOJI: Record<string, string> = {
  WALK: "🚶",
  TRANSIT: "🚇",
  DRIVING: "🚗",
  TAXI: "🚗",
};

export const ORIGIN_TYPE_EMOJI: Record<string, string> = {
  AIRPORT: "✈️",
  HOTEL: "🏨",
  CUSTOM: "📍",
};

export const PACE_LABEL: Record<string, string> = {
  RELAXED: "松弛",
  BALANCED: "均衡",
  PACKED: "紧凑",
};

const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

function zonedPartsOf(value: string | Date, timeZone: string) {
  return zonedParts(typeof value === "string" ? new Date(value) : value, timeZone);
}

export function formatLocalTime(
  value: string | Date,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const parts = zonedPartsOf(value, timeZone);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

export function formatLocalDate(
  value: string | Date,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const parts = zonedPartsOf(value, timeZone);
  return `${parts.month}月${parts.day}日`;
}

export function formatLocalRange(
  start: string,
  end: string,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  return `${formatLocalDate(start, timeZone)} — ${formatLocalDate(end, timeZone)}`;
}

export function formatDayLabel(
  date: string,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const parts = zonedPartsOf(date, timeZone);
  const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][
    parts.weekday
  ];
  return `${parts.month}月${parts.day}日 · ${weekday}`;
}

export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${meters} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

/** 按指定日期（目的地时区）解析营业时间 */
export function describeOpeningHours(
  openingHours: Record<string, string[]> | null,
  dateISO?: string,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  if (!openingHours) return "全天开放 / 未设置";
  const keys = Object.keys(openingHours);
  if (!keys.length) return "营业时间未设置";

  if (dateISO) {
    const key = WEEKDAY_KEYS[zonedPartsOf(dateISO, timeZone).weekday];
    const ranges = openingHours[key];
    if (!Array.isArray(ranges)) return "营业时间未设置";
    if (ranges.length === 0) return "当日闭馆";
    return ranges.join(" / ");
  }

  const signature = (value: string[]) => value.join(",");
  const all = WEEKDAY_KEYS.map((key) =>
    Array.isArray(openingHours[key]) ? openingHours[key] : [],
  );
  if (all.every((ranges) => signature(ranges) === signature(all[0]))) {
    const first = all[0];
    if (first.length === 0) return "每日休息";
    return `每日 ${first.join(" / ")}`;
  }
  return "分时段营业";
}

export type RiskLevel = "danger" | "warning";

export function riskLevel(warning: string): RiskLevel {
  return /迟到|闭馆|超出|错过|营业结束/.test(warning) ? "danger" : "warning";
}

/** 周边设施：来自 /api/places/nearby 的真实检索结果（Google Places 优先，OSM 兜底） */
export interface NearbyFacility {
  id: string;
  /** 展示类型：餐厅 / 咖啡馆 / 景点 / 地铁站 …（Google 与 OSM 文案不同，统一按字符串展示） */
  type: string;
  name: string;
  nameEn: string;
  address: string;
  distanceMeters: number;
  walkMinutes: number;
  openStatus: string;
  lat: number;
  lng: number;
  category: "SHOPPING" | "RESTAURANT" | "ATTRACTION" | "TRANSPORT" | "SHOW" | "HOTEL";
  recommendedStayMin: number;
  /** Google 评分（0-5）与评价数，仅 Google Places 返回 */
  rating?: number | null;
  ratingCount?: number | null;
  /** Google Place ID，加入行程时一并落库 */
  placeId?: string | null;
  source?: "google" | "osm";
}

