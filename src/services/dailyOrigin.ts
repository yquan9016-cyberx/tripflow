/* -------------------------------------------------------------------------- */
/*                          每日专属出发点（Daily Origin）                      */
/* -------------------------------------------------------------------------- */

import {
  DEFAULT_TIMEZONE,
  wallToUtc,
  zonedDayNumber,
  zonedParts,
} from "@/src/lib/timezone";

export type OriginType = "AIRPORT" | "HOTEL" | "CUSTOM";

export const ORIGIN_TYPE_LABEL: Record<string, string> = {
  AIRPORT: "机场",
  HOTEL: "酒店",
  CUSTOM: "自定义",
};

export interface ResolvedOrigin {
  dayIndex: number;
  originName: string;
  originType: OriginType;
  lat: number;
  lng: number;
  /** 目的地当地时间 HH:mm */
  startTime: string;
}

export interface StoredOriginRow {
  dayIndex: number;
  originName: string;
  originType: string;
  lat: number;
  lng: number;
  startTime: string;
}

export interface OriginNodeLike {
  name: string;
  category: string;
  lat: number;
  lng: number;
  fixedStartTime: Date | null;
}

export function isValidOriginType(value: string): value is OriginType {
  return value === "AIRPORT" || value === "HOTEL" || value === "CUSTOM";
}

/** 校验并归一化 HH:mm */
export function normalizeStartTime(value: string): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** 目的地当地时间的 HH:mm */
export function localHHmm(
  value: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const parts = zonedParts(value, timeZone);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

/** 把某天（当地零点 Date）的 HH:mm 转成绝对时间 */
export function originStartDate(
  dayDate: Date,
  startTime: string,
  timeZone: string = DEFAULT_TIMEZONE,
): Date {
  const normalized = normalizeStartTime(startTime) ?? "09:30";
  const [hour, minute] = normalized.split(":").map(Number);
  const parts = zonedParts(dayDate, timeZone);
  return wallToUtc(parts.year, parts.month, parts.day, hour, minute, timeZone);
}

function defaultStartTime(value: string, fallback: string): string {
  return normalizeStartTime(value) ?? fallback;
}

/** 真正的「抵达」交通：不能是出发 / 跨城移动节点（如「高铁 罗马 → 米兰」） */
const ARRIVAL_PATTERN = /抵达|到达|入境|降落|落地|arrival|landing/i;
const DEPARTURE_PATTERN = /出发|前往|飞往|离境|出境|departure|→|->/i;

function isArrivalNode(node: OriginNodeLike): boolean {
  return (
    ARRIVAL_PATTERN.test(node.name) && !DEPARTURE_PATTERN.test(node.name)
  );
}

/**
 * 缺省出发点：
 * - Day 1 优先「当天抵达的航班机场」，其次行程内机场，最后退回酒店；
 * - 其余日期继承已录入酒店（优先入住酒店，忽略退房卡片）；
 * - 没有可用节点时不自动生成，由用户在 UI 中设置。
 */
export function buildDefaultOrigins(
  nodes: OriginNodeLike[],
  totalDays: number,
  startDate?: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): Map<number, ResolvedOrigin> {
  const result = new Map<number, ResolvedOrigin>();
  const flights = nodes.filter((node) => node.category === "FLIGHT");
  const hotels = nodes.filter((node) => node.category === "HOTEL");

  const arrivalFlight =
    (startDate
      ? flights.find(
          (node) =>
            node.fixedStartTime !== null &&
            isArrivalNode(node) &&
            zonedDayNumber(node.fixedStartTime, timeZone) ===
              zonedDayNumber(startDate, timeZone),
        )
      : undefined) ??
    flights.find(isArrivalNode) ??
    null;

  // 只有真正的抵达航班才作为首日出发机场；跨城出发节点（含「→」）不作为出发点
  const airport =
    arrivalFlight ??
    flights.find((node) => !DEPARTURE_PATTERN.test(node.name)) ??
    null;
  const hotel =
    hotels.find((node) => !/check-?out|退房/i.test(node.name)) ??
    hotels[0] ??
    null;

  for (let dayIndex = 1; dayIndex <= totalDays; dayIndex += 1) {
    if (dayIndex === 1 && airport) {
      result.set(dayIndex, {
        dayIndex,
        // 地标名优先（去掉「· 返程值机」等行程备注）
        originName: airport.name.split("·")[0].trim() || airport.name,
        originType: "AIRPORT",
        lat: airport.lat,
        lng: airport.lng,
        startTime:
          arrivalFlight && arrivalFlight.fixedStartTime
            ? localHHmm(arrivalFlight.fixedStartTime, timeZone)
            : "10:00",
      });
      continue;
    }
    if (hotel) {
      result.set(dayIndex, {
        dayIndex,
        originName: hotel.name,
        originType: "HOTEL",
        lat: hotel.lat,
        lng: hotel.lng,
        startTime: dayIndex === 1 ? "10:00" : defaultStartTime("09:30", "09:30"),
      });
    }
  }
  return result;
}

/**
 * 合并数据库中的出发点与默认出发点：
 * 已保存的记录优先，缺失的日期按航班/酒店推导。
 */
export function resolveDailyOrigins(input: {
  nodes: OriginNodeLike[];
  totalDays: number;
  stored: StoredOriginRow[];
  startDate?: Date;
  timeZone?: string;
}): Map<number, ResolvedOrigin> {
  const merged = buildDefaultOrigins(
    input.nodes,
    input.totalDays,
    input.startDate,
    input.timeZone ?? DEFAULT_TIMEZONE,
  );
  for (const row of input.stored) {
    if (row.dayIndex < 1 || row.dayIndex > input.totalDays) continue;
    merged.set(row.dayIndex, {
      dayIndex: row.dayIndex,
      originName: row.originName,
      originType: isValidOriginType(row.originType)
        ? row.originType
        : "CUSTOM",
      lat: row.lat,
      lng: row.lng,
      startTime: defaultStartTime(row.startTime, "09:30"),
    });
  }
  return merged;
}
