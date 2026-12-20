import type { Trip, TripNode } from "@prisma/client";

import { normalizeCoverFocus } from "@/src/lib/cover-focus";
import {
  DEFAULT_TIMEZONE,
  countZonedDays,
  resolveTripTimezone,
  startOfZonedDay,
} from "@/src/lib/timezone";

/** 目的地中心坐标（用于地图初始定位与实景封面检索） */
export interface TripCenter {
  lat: number;
  lng: number;
}

/** 主页旅程卡片所需的轻量数据结构（同时用于 SSR 与 GET /api/trips） */
export interface DashboardTrip {
  id: string;
  title: string;
  destination: string;
  city: string;
  country: string | null;
  startDate: string;
  endDate: string;
  totalDays: number;
  pacePreference: string;
  transitPreference: string;
  nodeCount: number;
  completedCount: number;
  center: TripCenter | null;
  /** 旅程封面（自动匹配或用户自定义） */
  coverImage: string | null;
  coverSource: string | null;
  /** 封面构图焦点（CSS object-position），旧数据回退 center */
  coverFocus: string;
  /** 系统自动匹配的基准封面，用于一键恢复 */
  autoCoverImage: string | null;
  autoCoverFocus: string;
  /** 用户是否手动锁定过标题 */
  titleLocked: boolean;
  /** 目的地时区（IANA），用于按当地时间展示日期 */
  timeZone: string;
}

type TripNodeSummary = Pick<TripNode, "status" | "lat" | "lng">;

export function startOfTripDay(
  value: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): Date {
  return startOfZonedDay(value, timeZone);
}

export function countTripDays(
  start: Date,
  end: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): number {
  return countZonedDays(start, end, timeZone);
}

/** 行程所属目的地时区：城市/国家精确匹配，未收录时按经度兜底 */
export function tripTimeZone(trip: {
  destination: string;
  centerLat?: number | null;
  centerLng?: number | null;
}): string {
  const { city, country } = splitDestination(trip.destination);
  const center =
    typeof trip.centerLat === "number" && typeof trip.centerLng === "number"
      ? { lat: trip.centerLat, lng: trip.centerLng }
      : null;
  return resolveTripTimezone(city, country, center);
}

/**
 * 目的地文案统一为「城市, 国家」。
 * 兼容旧的纯城市写法（如「首尔」），此时国家为空。
 */
export function splitDestination(destination: string): {
  city: string;
  country: string | null;
} {
  const [city, ...rest] = destination
    .split(/[,，]\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  const country = rest.join(", ").trim();
  return {
    city: city || destination.trim(),
    country: country ? country : null,
  };
}

export function buildDestinationLabel(city: string, country?: string | null) {
  return country ? `${city}, ${country}` : city;
}

export function resolveTripCenter(
  trip: Pick<Trip, "centerLat" | "centerLng">,
  nodes: TripNodeSummary[],
): TripCenter | null {
  if (
    typeof trip.centerLat === "number" &&
    typeof trip.centerLng === "number" &&
    Number.isFinite(trip.centerLat) &&
    Number.isFinite(trip.centerLng)
  ) {
    return { lat: trip.centerLat, lng: trip.centerLng };
  }
  if (nodes.length === 0) return null;
  const lat =
    nodes.reduce((sum, node) => sum + node.lat, 0) / nodes.length;
  const lng =
    nodes.reduce((sum, node) => sum + node.lng, 0) / nodes.length;
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
  };
}

export function toDashboardTrip(
  trip: Trip & { nodes: TripNodeSummary[] },
): DashboardTrip {
  const { city, country } = splitDestination(trip.destination);
  const timeZone = tripTimeZone(trip);
  return {
    id: trip.id,
    title: trip.title,
    destination: trip.destination,
    city,
    country,
    startDate: trip.startDate.toISOString(),
    endDate: trip.endDate.toISOString(),
    totalDays: countTripDays(trip.startDate, trip.endDate, timeZone),
    pacePreference: trip.pacePreference,
    transitPreference: trip.transitPreference,
    nodeCount: trip.nodes.length,
    completedCount: trip.nodes.filter((node) => node.status === "COMPLETED")
      .length,
    center: resolveTripCenter(trip, trip.nodes),
    coverImage: trip.coverImage ?? null,
    coverSource: trip.coverSource ?? null,
    coverFocus: normalizeCoverFocus(trip.coverFocus),
    autoCoverImage: trip.autoCoverImage ?? null,
    autoCoverFocus: normalizeCoverFocus(trip.autoCoverFocus),
    titleLocked: trip.titleLocked,
    timeZone,
  };
}
