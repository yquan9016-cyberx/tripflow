import { randomUUID } from "node:crypto";

import type { Prisma, Trip, TripNode } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  addZonedDays,
  countZonedDays,
  startOfZonedDay,
  wallToUtc,
  zonedDayNumber,
  zonedParts,
} from "@/src/lib/timezone";
import { tripTimeZone } from "@/src/lib/trips";
import {
  getDirections,
  toStoredMode,
  type DirectionMode,
} from "@/src/services/directions";
import {
  originStartDate,
  resolveDailyOrigins,
  type ResolvedOrigin,
} from "@/src/services/dailyOrigin";

/* -------------------------------------------------------------------------- */
/*                                  常量与类型                                  */
/* -------------------------------------------------------------------------- */

const DAY_MS = 24 * 60 * 60 * 1000;
const BUFFER_WARNING_MIN = 15;
/** 锚点结束后剩余不足该分钟数时，视为当天收尾、不再在其后安排行程 */
const MIN_TAIL_MIN = 90;
const MAX_KMEANS_ITERATIONS = 60;
const MAX_OPT_PASSES = 60;
const OVERPASS_ENDPOINTS = [
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];
const SUPPLEMENT_USER_AGENT =
  "TripFlow/0.1 (travel itinerary demo; contact: dev@tripflow.local)";

export type PacePreference = "RELAXED" | "BALANCED" | "PACKED";
export type TransitPreference = "TRANSIT" | "WALK" | "TAXI";
export type TransitMode = "WALK" | "TRANSIT" | "TAXI";

export interface GeoPoint {
  lat: number;
  lng: number;
}

interface Leg {
  mode: TransitMode;
  durationMin: number;
  distanceMeters: number;
  walkingMeters: number;
}

interface PaceConfig {
  /** 交通耗时权重 */
  w1: number;
  /** 步行距离（折算分钟）权重 */
  w2: number;
  /** 折返向量角度惩罚权重 */
  w3: number;
  /** 时间冲突惩罚权重 */
  w4: number;
  /** 节点间额外缓冲（分钟） */
  extraBufferMin: number;
  /** 每日起始小时（首尔时间） */
  dayStartHour: number;
  /** 每日建议结束小时（首尔时间） */
  dayEndHour: number;
  /** 空闲等待权重（PACKED 更高，用于压缩空闲间隔） */
  idleWeight: number;
}

const PACE_CONFIG: Record<PacePreference, PaceConfig> = {
  RELAXED: {
    w1: 1.4,
    w2: 1.3,
    w3: 0.9,
    w4: 2.0,
    extraBufferMin: 10,
    dayStartHour: 10,
    dayEndHour: 21,
    idleWeight: 0.15,
  },
  BALANCED: {
    w1: 1.0,
    w2: 1.0,
    w3: 0.5,
    w4: 1.5,
    extraBufferMin: 5,
    dayStartHour: 9,
    dayEndHour: 22,
    idleWeight: 0.1,
  },
  PACKED: {
    w1: 0.8,
    w2: 0.6,
    w3: 0.25,
    w4: 1.2,
    extraBufferMin: 0,
    dayStartHour: 8,
    dayEndHour: 22,
    idleWeight: 0.35,
  },
};

const ZERO_LEG: Leg = {
  mode: "WALK",
  durationMin: 0,
  distanceMeters: 0,
  walkingMeters: 0,
};

const CATEGORY_LABEL: Record<string, string> = {
  FLIGHT: "航班",
  HOTEL: "酒店",
  EVENT: "演出",
  ATTRACTION: "景点",
  RESTAURANT: "餐饮",
  SHOPPING: "购物",
};

const MODE_LABEL: Record<TransitMode, string> = {
  WALK: "步行",
  TRANSIT: "公共交通",
  TAXI: "打车",
};

const WEEKDAY_KEY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export class RouteEngineError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "RouteEngineError";
    this.status = status;
  }
}

export interface PlannedItineraryItem {
  id: string;
  nodeId: string;
  node: TripNode;
  dayIndex: number;
  sequenceOrder: number;
  arrivalTime: Date;
  departureTime: Date;
  transitMode: string;
  transitDurationMin: number;
  transitDistanceMeters: number;
  riskWarning: string | null;
  aiExplanation: string | null;
}

export interface ItineraryDay {
  dayIndex: number;
  date: string;
  items: PlannedItineraryItem[];
}

export interface ClusterSummary {
  id: number;
  name: string;
  dayIndex: number;
  size: number;
  nodeIds: string[];
  centroid: GeoPoint;
}

export interface GenerateItineraryResult {
  tripId: string;
  generatedAt: string;
  days: ItineraryDay[];
  clusters: ClusterSummary[];
  warnings: string[];
}

export interface ReorderMove {
  id: string;
  dayIndex: number;
  sequenceOrder: number;
}

export interface RescheduleResult {
  tripId: string;
  updatedAt: string;
  days: ItineraryDay[];
  warnings: string[];
}

export type ReplanScenario = "DELAY" | "REMOVE" | "ADD" | "SIMPLIFY";

export interface ReplanAddNodeInput {
  name: string;
  lat: number;
  lng: number;
  estimatedDurationMin?: number;
  category?: string;
  address?: string | null;
}

export interface ReplanInput {
  scenario: ReplanScenario;
  /** 真实或模拟的当前时间（ISO） */
  currentTime?: string;
  /** 可选：指定要重排的日期（1 开始）。未提供时按 currentTime 落在哪一天 */
  dayIndex?: number;
  delayMinutes?: number;
  removeNodeId?: string;
  /** 支持一次勾选多个待剔除节点（与 removeNodeId 合并去重） */
  removeNodeIds?: string[];
  /** 剔除后是否自动从周边补充一个同类型备选店 */
  supplement?: boolean;
  addNode?: ReplanAddNodeInput;
}

export interface ReplanResult {
  tripId: string;
  dayIndex: number;
  day: ItineraryDay;
  lockedCount: number;
  removedNodes: { id: string; name: string }[];
  addedNode: { id: string; name: string } | null;
  warnings: string[];
  message: string;
}

interface OpeningWindow {
  open: Date;
  close: Date;
}

interface DayContext {
  dayIndex: number;
  date: Date;
  startTime: Date;
  endTime: Date;
  anchors: TripNode[];
  allowHead: boolean;
  allowTail: boolean;
  referencePoint: GeoPoint;
  /** 当日出发点是路线序列的 Sequence 0 */
  origin: ResolvedOrigin | null;
  /** 目的地时区（IANA）：所有「几点/第几天」都按它解释 */
  timeZone: string;
}

interface SimulatedItem {
  node: TripNode;
  arrivalTime: Date;
  departureTime: Date;
  leg: Leg;
  warnings: string[];
  conflictMinutes: number;
  waitMin: number;
  anchorLateMin: number;
}

interface Simulation {
  items: SimulatedItem[];
  transitMin: number;
  walkingMeters: number;
  conflictMinutes: number;
  waitMin: number;
  lateMin: number;
}

interface Evaluation extends Simulation {
  turnPenalty: number;
  score: number;
}

interface Cluster {
  id: number;
  centroid: GeoPoint;
  nodeIds: string[];
  name: string;
}

interface DayComputation {
  context: DayContext;
  sequence: TripNode[];
  evaluation: Evaluation;
  savingsMin: number;
  clusterByNodeId: Map<string, Cluster>;
  allClusters: Cluster[];
}

/* -------------------------------------------------------------------------- */
/*                                  时间工具                                    */
/* -------------------------------------------------------------------------- */

function startOfTripDay(value: Date, timeZone: string): Date {
  return startOfZonedDay(value, timeZone);
}

function localParts(value: Date, timeZone: string) {
  return zonedParts(value, timeZone);
}

function localWeekdayKey(value: Date, timeZone: string): string {
  return WEEKDAY_KEY[localParts(value, timeZone).weekday];
}

function formatLocalTime(value: Date, timeZone: string): string {
  const p = localParts(value, timeZone);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

function formatLocalDate(value: Date, timeZone: string): string {
  const p = localParts(value, timeZone);
  return `${p.month}月${p.day}日`;
}

function countTripDaysIn(
  start: Date,
  end: Date,
  timeZone: string,
): number {
  return countZonedDays(start, end, timeZone);
}

function dayIndexOf(
  date: Date,
  tripStart: Date,
  totalDays: number,
  timeZone: string,
): number {
  const diff = zonedDayNumber(date, timeZone) - zonedDayNumber(tripStart, timeZone);
  return Math.min(totalDays, Math.max(1, diff + 1));
}

/* -------------------------------------------------------------------------- */
/*                              距离与交通过程模型                               */
/* -------------------------------------------------------------------------- */

const EARTH_RADIUS_M = 6_371_000;

/** Haversine 球面距离（米） */
export function haversine(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

function pointOf(node: Pick<TripNode, "lat" | "lng">): GeoPoint {
  return { lat: node.lat, lng: node.lng };
}

function walkLeg(distanceMeters: number): Leg {
  const roadMeters = distanceMeters * 1.15;
  return {
    mode: "WALK",
    durationMin: Math.max(1, Math.ceil((roadMeters / 1000 / 4.5) * 60)),
    distanceMeters: Math.round(roadMeters),
    walkingMeters: Math.round(roadMeters),
  };
}

function transitLeg(distanceMeters: number): Leg {
  const roadMeters = distanceMeters * 1.2;
  // 分段速度模型：市区地铁 / 跨区干线 / 机场轨道
  let speedKmh = 22;
  let overheadMin = 6;
  if (distanceMeters > 20_000) {
    speedKmh = 55;
    overheadMin = 12;
  } else if (distanceMeters > 5_000) {
    speedKmh = 32;
    overheadMin = 8;
  }
  return {
    mode: "TRANSIT",
    durationMin: Math.max(
      overheadMin,
      Math.ceil((roadMeters / 1000 / speedKmh) * 60) + overheadMin,
    ),
    distanceMeters: Math.round(roadMeters),
    walkingMeters: Math.round(Math.min(700, roadMeters * 0.2)),
  };
}

function taxiLeg(distanceMeters: number): Leg {
  const roadMeters = distanceMeters * 1.3;
  const speedKmh = distanceMeters > 20_000 ? 60 : 28;
  const overheadMin = distanceMeters > 20_000 ? 5 : 4;
  return {
    mode: "TAXI",
    durationMin: Math.max(
      overheadMin,
      Math.ceil((roadMeters / 1000 / speedKmh) * 60) + overheadMin,
    ),
    distanceMeters: Math.round(roadMeters),
    walkingMeters: Math.round(Math.min(200, roadMeters * 0.1)),
  };
}

/**
 * 预估两点间交通：确定性速度模型。
 * 后续接入地图 API 时，只需替换本函数实现（签名保持稳定）。
 */
export function estimateLeg(
  from: GeoPoint,
  to: GeoPoint,
  preference: TransitPreference,
): Leg {
  const distance = haversine(from, to);
  if (distance < 40) {
    return {
      mode: "WALK",
      durationMin: 0,
      distanceMeters: Math.round(distance),
      walkingMeters: 0,
    };
  }

  if (preference === "WALK") {
    return distance <= 2200 ? walkLeg(distance) : transitLeg(distance);
  }
  if (preference === "TAXI") {
    return distance <= 600 ? walkLeg(distance) : taxiLeg(distance);
  }
  // TRANSIT
  return distance <= 900 ? walkLeg(distance) : transitLeg(distance);
}

/** 折返向量角度：0° 表示笔直顺路，180° 表示原地掉头 */
function turnAngle(a: GeoPoint, b: GeoPoint, c: GeoPoint): number {
  const latRad = (((a.lat + b.lat + c.lat) / 3) * Math.PI) / 180;
  const v1 = { x: (b.lng - a.lng) * Math.cos(latRad), y: b.lat - a.lat };
  const v2 = { x: (c.lng - b.lng) * Math.cos(latRad), y: c.lat - b.lat };
  const n1 = Math.hypot(v1.x, v1.y);
  const n2 = Math.hypot(v2.x, v2.y);
  if (n1 === 0 || n2 === 0) return 0;
  const cosine = Math.max(
    -1,
    Math.min(1, (v1.x * v2.x + v1.y * v2.y) / (n1 * n2)),
  );
  return (Math.acos(cosine) * 180) / Math.PI;
}

/* -------------------------------------------------------------------------- */
/*                              营业时间解析                                    */
/* -------------------------------------------------------------------------- */

function resolveOpeningWindows(
  node: TripNode,
  dayDate: Date,
  timeZone: string,
): OpeningWindow[] | null {
  const raw = node.openingHours;
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = (raw as Record<string, unknown>)[localWeekdayKey(dayDate, timeZone)];
  if (!Array.isArray(value)) return null;

  const day = zonedParts(dayDate, timeZone);
  const windows: OpeningWindow[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const match = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(
      entry.trim(),
    );
    if (!match) continue;
    const open = wallToUtc(
      day.year,
      day.month,
      day.day,
      Number(match[1]),
      Number(match[2]),
      timeZone,
    );
    let close = wallToUtc(
      day.year,
      day.month,
      day.day,
      Number(match[3]),
      Number(match[4]),
      timeZone,
    );
    if (close.getTime() <= open.getTime()) {
      close = new Date(close.getTime() + DAY_MS);
    }
    windows.push({ open, close });
  }
  return windows;
}

function describeOpening(
  node: TripNode,
  dayDate: Date,
  timeZone: string,
): string {
  const windows = resolveOpeningWindows(node, dayDate, timeZone);
  if (windows === null) return "营业时间未设置";
  if (windows.length === 0) return "当日闭馆";
  return windows
    .map((w) => {
      const crossesDay =
        localParts(w.close, timeZone).day !== localParts(w.open, timeZone).day;
      return `${formatLocalTime(w.open, timeZone)}-${crossesDay ? "24:00" : formatLocalTime(w.close, timeZone)}`;
    })
    .join(" / ");
}

/* -------------------------------------------------------------------------- */
/*                              K-Means 地理聚类                                */
/* -------------------------------------------------------------------------- */

function nearestCentroidIndex(point: GeoPoint, centroids: GeoPoint[]): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  centroids.forEach((centroid, index) => {
    const distance = haversine(point, centroid);
    if (distance < bestDistance - 1e-9) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

/** 确定性 K-Means（最远点初始化 + Haversine 距离） */
function kMeansClusters(nodes: TripNode[], k: number): Cluster[] {
  if (nodes.length === 0 || k <= 0) return [];
  const clusterCount = Math.min(k, nodes.length);
  const ordered = [...nodes].sort((a, b) => a.id.localeCompare(b.id));

  const centroids: GeoPoint[] = [pointOf(ordered[0])];
  while (centroids.length < clusterCount) {
    let candidate = ordered[0];
    let farthest = -1;
    for (const node of ordered) {
      const nearest = Math.min(
        ...centroids.map((centroid) => haversine(pointOf(node), centroid)),
      );
      if (
        nearest > farthest + 1e-9 ||
        (Math.abs(nearest - farthest) <= 1e-9 &&
          node.id.localeCompare(candidate.id) < 0)
      ) {
        farthest = nearest;
        candidate = node;
      }
    }
    centroids.push(pointOf(candidate));
  }

  const assignments = new Array<number>(ordered.length).fill(0);

  for (let iteration = 0; iteration < MAX_KMEANS_ITERATIONS; iteration++) {
    let changed = false;
    ordered.forEach((node, index) => {
      const next = nearestCentroidIndex(pointOf(node), centroids);
      if (assignments[index] !== next) {
        assignments[index] = next;
        changed = true;
      }
    });

    // 空簇修复：把离自身簇中心最远的点迁移到空簇
    for (let c = 0; c < clusterCount; c++) {
      if (assignments.includes(c)) continue;
      let candidateIndex = -1;
      let candidateDistance = -1;
      ordered.forEach((node, index) => {
        const own = assignments[index];
        if (assignments.filter((v) => v === own).length <= 1) return;
        const distance = haversine(pointOf(node), centroids[own]);
        if (distance > candidateDistance) {
          candidateDistance = distance;
          candidateIndex = index;
        }
      });
      if (candidateIndex >= 0) {
        assignments[candidateIndex] = c;
        changed = true;
      }
    }

    const sums = Array.from({ length: clusterCount }, () => ({
      lat: 0,
      lng: 0,
      count: 0,
    }));
    ordered.forEach((node, index) => {
      const bucket = sums[assignments[index]];
      bucket.lat += node.lat;
      bucket.lng += node.lng;
      bucket.count += 1;
    });
    sums.forEach((bucket, index) => {
      if (bucket.count > 0) {
        centroids[index] = {
          lat: bucket.lat / bucket.count,
          lng: bucket.lng / bucket.count,
        };
      }
    });

    if (!changed) break;
  }

  // 簇规模均衡：避免单日被塞入过多节点，同时保留 K-Means 的地理结构
  const capacity = Math.ceil(ordered.length / clusterCount);
  for (let guard = 0; guard < ordered.length * clusterCount; guard++) {
    const sizes = new Array<number>(clusterCount).fill(0);
    assignments.forEach((clusterId) => {
      sizes[clusterId] += 1;
    });

    let overloaded = -1;
    sizes.forEach((size, clusterId) => {
      if (
        size > capacity &&
        (overloaded === -1 || size > sizes[overloaded])
      ) {
        overloaded = clusterId;
      }
    });
    if (overloaded === -1) break;

    const targets = sizes
      .map((size, clusterId) => ({ size, clusterId }))
      .filter((entry) => entry.size < capacity)
      .map((entry) => entry.clusterId);
    if (targets.length === 0) break;

    let moveIndex = -1;
    let moveTarget = -1;
    let moveDistance = Number.POSITIVE_INFINITY;
    ordered.forEach((node, index) => {
      if (assignments[index] !== overloaded) return;
      for (const target of targets) {
        const distance = haversine(pointOf(node), centroids[target]);
        if (distance < moveDistance - 1e-9) {
          moveDistance = distance;
          moveIndex = index;
          moveTarget = target;
        }
      }
    });
    if (moveIndex < 0) break;
    assignments[moveIndex] = moveTarget;
  }

  // 以最终归属重算簇中心
  for (let clusterId = 0; clusterId < clusterCount; clusterId++) {
    const members = ordered.filter((_, index) => assignments[index] === clusterId);
    if (members.length === 0) continue;
    centroids[clusterId] = {
      lat: members.reduce((sum, node) => sum + node.lat, 0) / members.length,
      lng: members.reduce((sum, node) => sum + node.lng, 0) / members.length,
    };
  }

  const clusters: Cluster[] = Array.from({ length: clusterCount }, (_, id) => ({
    id,
    centroid: centroids[id],
    nodeIds: [],
    name: "",
  }));
  ordered.forEach((node, index) => {
    clusters[assignments[index]].nodeIds.push(node.id);
  });
  clusters.forEach((cluster) => {
    const members = ordered.filter((node) => cluster.nodeIds.includes(node.id));
    const nearest = [...members].sort(
      (a, b) =>
        haversine(pointOf(a), cluster.centroid) -
          haversine(pointOf(b), cluster.centroid) ||
        a.id.localeCompare(b.id),
    )[0];
    cluster.name = nearest ? `${nearest.name}商圈` : "未命名商圈";
  });
  return clusters;
}

/** 将簇一对一分配到日期：最小化「簇中心 → 当日锚点」距离之和 */
function assignClustersToDays(
  clusters: Cluster[],
  contexts: DayContext[],
): Map<number, number> {
  const assignment = new Map<number, number>();
  if (clusters.length === 0) return assignment;

  const dayCapacity = (context: DayContext): number => {
    const first = context.anchors[0];
    return first?.category === "FLIGHT" ? 2 : 3;
  };

  const dayCost = (cluster: Cluster, context: DayContext): number => {
    const points =
      context.anchors.length > 0
        ? context.anchors.map(pointOf)
        : [context.referencePoint];
    const distance = Math.min(
      ...points.map((point) => haversine(cluster.centroid, point)),
    );
    // 容量惩罚：抵达日等容量有限，避免把过大的簇塞进锚点密集的一天
    const overflow = Math.max(0, cluster.nodeIds.length - dayCapacity(context));
    return distance + overflow * 6000;
  };

  if (contexts.length <= 7) {
    let bestCost = Number.POSITIVE_INFINITY;
    let best: number[] = [];
    const used = new Set<number>();
    const current: number[] = [];

    const search = (clusterIndex: number, total: number) => {
      if (clusterIndex === clusters.length) {
        if (total < bestCost - 1e-6) {
          bestCost = total;
          best = [...current];
        }
        return;
      }
      for (const context of contexts) {
        if (used.has(context.dayIndex)) continue;
        used.add(context.dayIndex);
        current.push(context.dayIndex);
        search(
          clusterIndex + 1,
          total + dayCost(clusters[clusterIndex], context),
        );
        current.pop();
        used.delete(context.dayIndex);
      }
    };
    search(0, 0);
    clusters.forEach((cluster, index) => {
      if (best[index] !== undefined) assignment.set(cluster.id, best[index]);
    });
    return assignment;
  }

  // 天数较多时退化为贪心，避免阶乘搜索
  const sorted = [...clusters].sort(
    (a, b) => b.nodeIds.length - a.nodeIds.length || a.id - b.id,
  );
  const used = new Set<number>();
  for (const cluster of sorted) {
    let bestDay = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const context of contexts) {
      if (used.has(context.dayIndex)) continue;
      const distance = dayCost(cluster, context);
      if (distance < bestDistance - 1e-9) {
        bestDistance = distance;
        bestDay = context.dayIndex;
      }
    }
    if (bestDay >= 0) {
      assignment.set(cluster.id, bestDay);
      used.add(bestDay);
    }
  }
  return assignment;
}

/* -------------------------------------------------------------------------- */
/*                              日程上下文构建                                  */
/* -------------------------------------------------------------------------- */

function getPaceConfig(value: string): PaceConfig {
  return PACE_CONFIG[value as PacePreference] ?? PACE_CONFIG.BALANCED;
}

/** 行程中心坐标（无坐标时保留默认参考点，仅作最后兜底） */
function tripCenterOf(trip: Trip): GeoPoint {
  if (
    typeof trip.centerLat === "number" &&
    typeof trip.centerLng === "number"
  ) {
    return { lat: trip.centerLat, lng: trip.centerLng };
  }
  return { lat: 37.5665, lng: 126.978 };
}

function buildDayContexts(
  trip: Trip,
  totalDays: number,
  timeZone: string,
  origins: Map<number, ResolvedOrigin> = new Map(),
): DayContext[] {
  const pace = getPaceConfig(trip.pacePreference);
  const firstDay = startOfTripDay(trip.startDate, timeZone);
  return Array.from({ length: totalDays }, (_, index) => index + 1).map(
    (dayIndex) => {
      // 按当地日历日推进，跨夏令时切换也不会错位
      const date = addZonedDays(firstDay, dayIndex - 1, timeZone);
      const origin = origins.get(dayIndex) ?? null;
      let startTime = new Date(
        date.getTime() + pace.dayStartHour * 60 * 60 * 1000,
      );
      if (origin) {
        // 出发点出发时间晚于日常起始时间时，以出发点时间为准
        const originStart = originStartDate(date, origin.startTime, timeZone);
        if (originStart.getTime() > startTime.getTime()) {
          startTime = originStart;
        }
      }
      const endTime = new Date(
        date.getTime() + pace.dayEndHour * 60 * 60 * 1000,
      );
      return {
        dayIndex,
        date,
        startTime,
        endTime,
        anchors: [],
        allowHead: true,
        allowTail: true,
        referencePoint: origin
          ? { lat: origin.lat, lng: origin.lng }
          : tripCenterOf(trip),
        origin,
        timeZone,
      };
    },
  );
}

function finalizeDayContexts(
  trip: Trip,
  contexts: DayContext[],
  nodes: TripNode[],
  totalDays: number,
): DayContext[] {
  const pace = getPaceConfig(trip.pacePreference);
  const hotel = nodes.find((node) => node.category === "HOTEL") ?? null;
  // 兜底参考点绝不写死首尔：优先用行程中心坐标，其次用节点质心，
  // 避免无酒店 / 无出发点的多城行程被首尔拉出「跨洲 8 天通勤」的错误时间轴。
  const tripCenter: GeoPoint | null =
    typeof trip.centerLat === "number" && typeof trip.centerLng === "number"
      ? { lat: trip.centerLat, lng: trip.centerLng }
      : null;
  const nodeCentroid: GeoPoint | null =
    nodes.length > 0
      ? {
          lat: nodes.reduce((sum, node) => sum + node.lat, 0) / nodes.length,
          lng: nodes.reduce((sum, node) => sum + node.lng, 0) / nodes.length,
        }
      : null;
  const fallback: GeoPoint = tripCenter ??
    nodeCentroid ?? { lat: 37.5665, lng: 126.978 };

  const anchorsByDay = new Map<number, TripNode[]>();
  for (const node of nodes) {
    if (node.nodeType !== "FIXED_ANCHOR") continue;
    if (!node.fixedStartTime || !node.fixedEndTime) {
      throw new RouteEngineError(
        `固定锚点「${node.name}」缺少 fixedStartTime / fixedEndTime，无法生成行程`,
        422,
      );
    }
    const dayIndex = dayIndexOf(
      node.fixedStartTime,
      trip.startDate,
      totalDays,
      tripTimeZone(trip),
    );
    const list = anchorsByDay.get(dayIndex) ?? [];
    list.push(node);
    anchorsByDay.set(dayIndex, list);
  }

  return contexts.map((context) => {
    const anchors = (anchorsByDay.get(context.dayIndex) ?? []).sort(
      (a, b) =>
        (a.fixedStartTime?.getTime() ?? 0) -
        (b.fixedStartTime?.getTime() ?? 0),
    );

    let startTime = new Date(
      context.date.getTime() + pace.dayStartHour * 60 * 60 * 1000,
    );
    let endTime = new Date(
      context.date.getTime() + pace.dayEndHour * 60 * 60 * 1000,
    );
    let allowHead = true;
    let allowTail = true;

    const first = anchors[0];
    const last = anchors[anchors.length - 1];

    if (first?.fixedStartTime) {
      if (first.fixedStartTime.getTime() < startTime.getTime()) {
        startTime = first.fixedStartTime;
      }
      const gapFromWindowStart =
        first.fixedStartTime.getTime() - startTime.getTime();
      if (first.category === "FLIGHT" && gapFromWindowStart <= 120 * 60_000) {
        allowHead = false;
        const anchorEnd =
          first.fixedEndTime?.getTime() ?? first.fixedStartTime.getTime();
        startTime = new Date(Math.max(startTime.getTime(), anchorEnd));
      }
    }

    if (last?.fixedEndTime) {
      endTime = new Date(
        Math.max(endTime.getTime(), last.fixedEndTime.getTime()),
      );
      // 只有当锚点结束时间已贴近当天收尾（剩余不足 MIN_TAIL_MIN 分钟）时才禁止在其后继续安排行程。
      // 白天抵达的交通锚点（如 17:00 抵达米兰的火车）之后仍可安排晚间活动，
      // 否则所有景点会被强行塞到锚点之前，造成「锚点排在更晚的行程之后」的次序冲突。
      if (
        last.fixedEndTime.getTime() >=
        endTime.getTime() - MIN_TAIL_MIN * 60_000
      ) {
        allowTail = false;
      }
    }

    if (context.origin) {
      // 出发点时间作为当天最早可出发时间（晚于行程窗口起点时生效）
      const originStart = originStartDate(
        context.date,
        context.origin.startTime,
        context.timeZone,
      );
      if (originStart.getTime() > startTime.getTime()) {
        startTime = originStart;
      }
    }

    return {
      ...context,
      anchors,
      startTime,
      endTime,
      allowHead,
      allowTail,
      referencePoint: context.origin
        ? { lat: context.origin.lat, lng: context.origin.lng }
        : hotel
          ? pointOf(hotel)
          : anchors[0]
            ? pointOf(anchors[0])
            : fallback,
    };
  });
}

/* -------------------------------------------------------------------------- */
/*                              时间轴推演                                      */
/* -------------------------------------------------------------------------- */

const MAX_WAIT_MIN = 180;

export interface LegOverride {
  mode?: TransitMode;
  durationMin?: number;
  distanceMeters?: number;
  walkingMeters?: number;
}

/** 按指定交通方式计算一段行程（用于用户手动切换模式） */
export function legForMode(
  from: GeoPoint,
  to: GeoPoint,
  mode: TransitMode,
): Leg {
  const distance = haversine(from, to);
  if (distance < 40) {
    return {
      mode,
      durationMin: 0,
      distanceMeters: Math.round(distance),
      walkingMeters: 0,
    };
  }
  if (mode === "WALK") return walkLeg(distance);
  if (mode === "TAXI") return taxiLeg(distance);
  return transitLeg(distance);
}

function resolveLeg(
  from: GeoPoint,
  to: GeoPoint,
  preference: TransitPreference,
  override?: LegOverride,
): Leg {
  if (!override) return estimateLeg(from, to, preference);
  const mode = override.mode ?? toStoredMode(preference) ?? "TRANSIT";
  if (
    override.durationMin !== undefined &&
    override.distanceMeters !== undefined
  ) {
    return {
      mode,
      durationMin: override.durationMin,
      distanceMeters: override.distanceMeters,
      walkingMeters: override.walkingMeters ?? 0,
    };
  }
  return legForMode(from, to, mode);
}

function simulateDay(
  trip: Trip,
  context: DayContext,
  sequence: TripNode[],
  legOverrides: Map<string, LegOverride> = new Map(),
): Simulation {
  const pace = getPaceConfig(trip.pacePreference);
  const preference = (trip.transitPreference as TransitPreference) ?? "TRANSIT";
  const items: SimulatedItem[] = [];

  let cursor = context.startTime.getTime();
  let lastPoint: GeoPoint | null = context.origin
    ? { lat: context.origin.lat, lng: context.origin.lng }
    : null;
  let lastBuffer = 0;

  for (const node of sequence) {
    const isFixed = node.nodeType === "FIXED_ANCHOR";
    const warnings: string[] = [];
    let conflictMinutes = 0;
    let waitMin = 0;
    let anchorLateMin = 0;
    let leg = ZERO_LEG;

    if (isFixed) {
      const fixedStart = node.fixedStartTime;
      const fixedEnd =
        node.fixedEndTime ??
        (fixedStart
          ? new Date(fixedStart.getTime() + node.estimatedDurationMin * 60_000)
          : new Date(cursor));
      if (!fixedStart) {
        throw new RouteEngineError(
          `固定锚点「${node.name}」缺少固定开始时间`,
          422,
        );
      }

      if (lastPoint) {
        leg = resolveLeg(
          lastPoint,
          pointOf(node),
          preference,
          legOverrides.get(node.id),
        );
        const estimatedArrival =
          cursor +
          leg.durationMin * 60_000 +
          (lastBuffer + pace.extraBufferMin) * 60_000;
        const bufferMin = Math.round(
          (fixedStart.getTime() - estimatedArrival) / 60_000,
        );
        if (bufferMin < 0) {
          anchorLateMin = Math.abs(bufferMin);
          conflictMinutes += Math.abs(bufferMin) * 2;
          warnings.push(
            `⚠️ 预计迟到 ${Math.abs(bufferMin)} 分钟抵达固定锚点「${node.name}」，建议改乘打车或提前出发`,
          );
        } else if (bufferMin < BUFFER_WARNING_MIN) {
          warnings.push(
            `⚠️ 仅剩 ${bufferMin} 分钟缓冲时间，建议提前 ${BUFFER_WARNING_MIN} 分钟出发或改乘打车`,
          );
        }
      }

      items.push({
        node,
        arrivalTime: fixedStart,
        departureTime: fixedEnd,
        leg,
        warnings,
        conflictMinutes,
        waitMin,
        anchorLateMin,
      });
      cursor = fixedEnd.getTime();
      lastPoint = pointOf(node);
      lastBuffer = node.bufferMin;
      continue;
    }

    const from = lastPoint ?? context.referencePoint;
    leg = resolveLeg(
      from,
      pointOf(node),
      preference,
      legOverrides.get(node.id),
    );
    const earliestArrival =
      cursor +
      leg.durationMin * 60_000 +
      (lastPoint ? lastBuffer + pace.extraBufferMin : pace.extraBufferMin) *
        60_000;

    let arrival = earliestArrival;
    const windows = resolveOpeningWindows(node, context.date, context.timeZone);

    if (windows && windows.length === 0) {
      conflictMinutes += 240;
      warnings.push(
        `⚠️ ${formatLocalDate(context.date, context.timeZone)}（${WEEKDAY_CN[localParts(context.date, context.timeZone).weekday]}）「${node.name}」闭馆，当前排期存在营业时间冲突，建议调整到其他日期`,
      );
    } else if (windows && windows.length > 0) {
      const suitable = windows.find(
        (window) => earliestArrival <= window.close.getTime(),
      );
      if (!suitable) {
        const lastClose = windows[windows.length - 1].close;
        const overrun = Math.max(
          0,
          Math.ceil((earliestArrival - lastClose.getTime()) / 60_000),
        );
        conflictMinutes += 60 + overrun * 2;
        warnings.push(
          `⚠️ 预计 ${formatLocalTime(new Date(earliestArrival), context.timeZone)} 抵达「${node.name}」，已晚于结束营业时间 ${formatLocalTime(lastClose, context.timeZone)}，建议调整顺序或改天`,
        );
        arrival = earliestArrival;
      } else {
        if (earliestArrival < suitable.open.getTime()) {
          waitMin = Math.ceil(
            (suitable.open.getTime() - earliestArrival) / 60_000,
          );
          if (waitMin > MAX_WAIT_MIN) {
            conflictMinutes += (waitMin - MAX_WAIT_MIN) * 0.5;
            warnings.push(
              `⚠️ 需等待约 ${waitMin} 分钟才到「${node.name}」营业时间，建议先安排周边节点`,
            );
          }
          arrival = suitable.open.getTime();
        }
        const departure = arrival + node.estimatedDurationMin * 60_000;
        if (departure > suitable.close.getTime()) {
          const overrun = Math.ceil(
            (departure - suitable.close.getTime()) / 60_000,
          );
          conflictMinutes += overrun * 2;
          warnings.push(
            `⚠️ 预计游览至 ${formatLocalTime(new Date(departure), context.timeZone)}，超出「${node.name}」营业结束时间 ${formatLocalTime(suitable.close, context.timeZone)} ${overrun} 分钟`,
          );
        }
      }
    }

    const departure = arrival + node.estimatedDurationMin * 60_000;
    items.push({
      node,
      arrivalTime: new Date(arrival),
      departureTime: new Date(departure),
      leg,
      warnings,
      conflictMinutes,
      waitMin,
      anchorLateMin,
    });
    cursor = departure;
    lastPoint = pointOf(node);
    lastBuffer = node.bufferMin;
  }

  return {
    items,
    transitMin: items.reduce((sum, item) => sum + item.leg.durationMin, 0),
    walkingMeters: items.reduce(
      (sum, item) => sum + item.leg.walkingMeters,
      0,
    ),
    conflictMinutes: items.reduce(
      (sum, item) => sum + item.conflictMinutes,
      0,
    ),
    waitMin: items.reduce((sum, item) => sum + item.waitMin, 0),
    lateMin: items.reduce((sum, item) => sum + item.anchorLateMin, 0),
  };
}

function evaluateDay(
  trip: Trip,
  context: DayContext,
  sequence: TripNode[],
): Evaluation {
  const pace = getPaceConfig(trip.pacePreference);
  const simulation = simulateDay(trip, context, sequence);

  let turnPenalty = 0;
  for (let index = 1; index < simulation.items.length - 1; index++) {
    const angle = turnAngle(
      pointOf(simulation.items[index - 1].node),
      pointOf(simulation.items[index].node),
      pointOf(simulation.items[index + 1].node),
    );
    turnPenalty += ((angle / 180) ** 2) * 30;
  }

  const walkingMinutes = simulation.walkingMeters / 80;
  const score =
    pace.w1 * simulation.transitMin +
    pace.w2 * walkingMinutes +
    pace.w3 * turnPenalty +
    pace.w4 * simulation.conflictMinutes +
    pace.idleWeight * simulation.waitMin +
    // 固定锚点迟到属于强约束违背，用大权重优先消除
    500 * simulation.lateMin;

  return {
    ...simulation,
    turnPenalty,
    score,
  };
}

/* -------------------------------------------------------------------------- */
/*                          贪心插入 + 2-opt 路径优化                           */
/* -------------------------------------------------------------------------- */

function precedenceOk(
  sequence: TripNode[],
  dayIndex: number,
  dayByNodeId: Map<string, number>,
  satisfiedPrevIds: Set<string> = new Set(),
): boolean {
  const positions = new Map(sequence.map((node, index) => [node.id, index]));
  for (const node of sequence) {
    if (!node.prevNodeConstraintId) continue;
    const prevDay = dayByNodeId.get(node.prevNodeConstraintId);
    if (prevDay === undefined) continue;
    if (prevDay > dayIndex) return false;
    if (prevDay === dayIndex) {
      const prevPosition = positions.get(node.prevNodeConstraintId);
      const position = positions.get(node.id);
      if (prevPosition === undefined) {
        if (satisfiedPrevIds.has(node.prevNodeConstraintId)) continue;
        return false;
      }
      if (position === undefined) return false;
      if (prevPosition > position) return false;
    }
  }
  return true;
}

function allowedInsertPositions(
  sequence: TripNode[],
  context: DayContext,
): number[] {
  let min = 0;
  let max = sequence.length;

  if (!context.allowHead) {
    const firstFixed = sequence.findIndex(
      (node) => node.nodeType === "FIXED_ANCHOR",
    );
    if (firstFixed >= 0) min = firstFixed + 1;
  }
  if (!context.allowTail) {
    const lastFixedIndex = sequence.reduce(
      (last, node, index) =>
        node.nodeType === "FIXED_ANCHOR" ? index : last,
      -1,
    );
    if (lastFixedIndex >= 0) max = Math.min(max, lastFixedIndex);
  }

  if (min > max) {
    return Array.from({ length: sequence.length + 1 }, (_, index) => index);
  }
  return Array.from({ length: max - min + 1 }, (_, index) => min + index);
}

function optimizeDaySequence(
  trip: Trip,
  context: DayContext,
  dayAdjustables: TripNode[],
  dayByNodeId: Map<string, number>,
  satisfiedPrevIds: Set<string> = new Set(),
): { sequence: TripNode[]; evaluation: Evaluation } {
  let sequence: TripNode[] = [...context.anchors];

  for (const node of dayAdjustables) {
    let bestSequence: TripNode[] | null = null;
    let bestEvaluation: Evaluation | null = null;

    for (const position of allowedInsertPositions(sequence, context)) {
      const candidate = [
        ...sequence.slice(0, position),
        node,
        ...sequence.slice(position),
      ];
      if (!precedenceOk(candidate, context.dayIndex, dayByNodeId, satisfiedPrevIds)) continue;
      const evaluation = evaluateDay(trip, context, candidate);
      if (!bestEvaluation || evaluation.score < bestEvaluation.score - 1e-9) {
        bestEvaluation = evaluation;
        bestSequence = candidate;
      }
    }

    if (!bestSequence || !bestEvaluation) {
      // 理论上不会走到这里；兜底保证节点不丢失
      const candidate = [...sequence, node];
      sequence = candidate;
    } else {
      sequence = bestSequence;
    }
  }

  // 2-opt：仅反转连续的「可调整节点」片段，锚点位置保持固定
  let bestEvaluation = evaluateDay(trip, context, sequence);
  let improved = true;
  let passes = 0;
  while (improved && passes < MAX_OPT_PASSES) {
    improved = false;
    passes += 1;
    for (let i = 0; i < sequence.length - 1; i++) {
      for (let j = i + 1; j < sequence.length; j++) {
        const segment = sequence.slice(i, j + 1);
        if (segment.some((node) => node.nodeType === "FIXED_ANCHOR")) continue;
        const candidate = [
          ...sequence.slice(0, i),
          ...segment.slice().reverse(),
          ...sequence.slice(j + 1),
        ];
        if (!precedenceOk(candidate, context.dayIndex, dayByNodeId, satisfiedPrevIds)) continue;
        const evaluation = evaluateDay(trip, context, candidate);
        if (evaluation.score < bestEvaluation.score - 0.01) {
          sequence = candidate;
          bestEvaluation = evaluation;
          improved = true;
        }
      }
    }
  }

  // 单点迁移：允许节点跨越固定锚点换槽位，修复贪心插入的早期锁定
  let relocateImproved = true;
  let relocatePasses = 0;
  while (relocateImproved && relocatePasses < MAX_OPT_PASSES) {
    relocateImproved = false;
    relocatePasses += 1;
    for (let index = 0; index < sequence.length; index++) {
      const node = sequence[index];
      if (node.nodeType === "FIXED_ANCHOR") continue;
      const rest = [
        ...sequence.slice(0, index),
        ...sequence.slice(index + 1),
      ];
      let accepted = false;
      for (const position of allowedInsertPositions(rest, context)) {
        if (position === index) continue;
        const candidate = [
          ...rest.slice(0, position),
          node,
          ...rest.slice(position),
        ];
        if (!precedenceOk(candidate, context.dayIndex, dayByNodeId, satisfiedPrevIds)) continue;
        const evaluation = evaluateDay(trip, context, candidate);
        if (evaluation.score < bestEvaluation.score - 0.01) {
          sequence = candidate;
          bestEvaluation = evaluation;
          relocateImproved = true;
          accepted = true;
          break;
        }
      }
      if (accepted) break;
    }
  }

  // 跨槽位交换：修复「两个节点分别落在锚点两侧但顺序不理想」的情况
  let swapImproved = true;
  let swapPasses = 0;
  while (swapImproved && swapPasses < MAX_OPT_PASSES) {
    swapImproved = false;
    swapPasses += 1;
    for (let i = 0; i < sequence.length - 1; i++) {
      if (sequence[i].nodeType === "FIXED_ANCHOR") continue;
      for (let j = i + 1; j < sequence.length; j++) {
        if (sequence[j].nodeType === "FIXED_ANCHOR") continue;
        const candidate = [...sequence];
        candidate[i] = sequence[j];
        candidate[j] = sequence[i];
        if (!precedenceOk(candidate, context.dayIndex, dayByNodeId, satisfiedPrevIds)) continue;
        const evaluation = evaluateDay(trip, context, candidate);
        if (evaluation.score < bestEvaluation.score - 0.01) {
          sequence = candidate;
          bestEvaluation = evaluation;
          swapImproved = true;
          break;
        }
      }
      if (swapImproved) break;
    }
  }

  return { sequence, evaluation: bestEvaluation };
}

/* -------------------------------------------------------------------------- */
/*                              解释文案生成                                    */
/* -------------------------------------------------------------------------- */

function buildExplanation(
  context: DayContext,
  item: SimulatedItem,
  previous: SimulatedItem | null,
  cluster: Cluster | undefined,
  clusterMembers: string[],
  savingsMin: number,
  isFirstAdjustable: boolean,
): string {
  const node = item.node;
  const dayLabel = `Day ${context.dayIndex}（${formatLocalDate(context.date, context.timeZone)}）`;

  if (node.nodeType === "FIXED_ANCHOR") {
    const start = item.arrivalTime;
    const end = item.departureTime;
    const pieces = [
      `${dayLabel} 固定锚点（${CATEGORY_LABEL[node.category] ?? node.category}）：${formatLocalTime(start, context.timeZone)}–${formatLocalTime(end, context.timeZone)} 时间不可移动`,
    ];
    if (previous) {
      pieces.push(
        `从「${previous.node.name}」${MODE_LABEL[item.leg.mode]}约 ${item.leg.durationMin} 分钟（${(item.leg.distanceMeters / 1000).toFixed(1)} km）抵达`,
      );
    }
    pieces.push(`后续衔接需预留 ${node.bufferMin} 分钟缓冲`);
    if (item.warnings.length > 0) pieces.push(item.warnings.join("；"));
    return pieces.join("；");
  }

  const pieces = [dayLabel];
  if (cluster && clusterMembers.length > 0) {
    pieces.push(
      `与「${clusterMembers.join("、")}」同属「${cluster.name}」地理簇，按相邻顺序串联，避免跨区折返`,
    );
  } else if (cluster) {
    pieces.push(`安排在「${cluster.name}」地理簇内，作为独立停留点`);
  } else {
    pieces.push("独立于其他停留点安排");
  }

  if (isFirstAdjustable && savingsMin > 0) {
    pieces.push(`较逐点往返基准减少约 ${savingsMin} 分钟折返交通`);
  }
  if (previous) {
    pieces.push(
      `由「${previous.node.name}」${MODE_LABEL[item.leg.mode]}约 ${item.leg.durationMin} 分钟（${(item.leg.distanceMeters / 1000).toFixed(1)} km）抵达`,
    );
  }
  pieces.push(
    `营业时间 ${describeOpening(node, context.date, context.timeZone)}`,
  );
  if (item.waitMin > 0) {
    pieces.push(`开门前等待约 ${item.waitMin} 分钟，已计入时间轴`);
  }
  if (item.warnings.length > 0) pieces.push(item.warnings.join("；"));
  return pieces.join("；");
}

/* -------------------------------------------------------------------------- */
/*                                核心规划流程                                  */
/* -------------------------------------------------------------------------- */

function topologicalAdjustables(nodes: TripNode[]): TripNode[] {
  const adjustable = nodes.filter((node) => node.nodeType !== "FIXED_ANCHOR");
  const byId = new Map(adjustable.map((node) => [node.id, node]));
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const node of adjustable) {
    indegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const node of adjustable) {
    if (
      node.prevNodeConstraintId &&
      byId.has(node.prevNodeConstraintId)
    ) {
      indegree.set(node.id, (indegree.get(node.id) ?? 0) + 1);
      outgoing.get(node.prevNodeConstraintId)?.push(node.id);
    }
  }

  const queue = adjustable
    .filter((node) => (indegree.get(node.id) ?? 0) === 0)
    .sort((a, b) => a.id.localeCompare(b.id));
  const result: TripNode[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    result.push(current);
    for (const nextId of outgoing.get(current.id) ?? []) {
      const next = indegree.get(nextId) ?? 0;
      indegree.set(nextId, next - 1);
      if (next - 1 === 0) {
        const node = byId.get(nextId);
        if (node) queue.push(node);
        queue.sort((a, b) => a.id.localeCompare(b.id));
      }
    }
  }

  if (result.length !== adjustable.length) {
    throw new RouteEngineError(
      "可调整节点之间存在循环偏序约束，无法生成行程",
      422,
    );
  }
  return result;
}

function buildDayPlans(
  trip: Trip,
  nodes: TripNode[],
  origins: Map<number, ResolvedOrigin> = new Map(),
  existingDay: Map<string, number> = new Map(),
): {
  computations: DayComputation[];
  clusters: Cluster[];
  nodeDay: Map<string, number>;
  totalDays: number;
} {
  const totalDays = countTripDaysIn(
    trip.startDate,
    trip.endDate,
    tripTimeZone(trip),
  );
  const baseContexts = buildDayContexts(
    trip,
    totalDays,
    tripTimeZone(trip),
    origins,
  );
  const contexts = finalizeDayContexts(trip, baseContexts, nodes, totalDays);

  const adjustableNodes = topologicalAdjustables(nodes);
  const clusters = kMeansClusters(
    adjustableNodes,
    Math.min(totalDays, adjustableNodes.length),
  );
  const clusterDay = assignClustersToDays(clusters, contexts);

  const nodeDay = new Map<string, number>();
  for (const context of contexts) {
    for (const anchor of context.anchors) nodeDay.set(anchor.id, context.dayIndex);
  }
  for (const cluster of clusters) {
    const day = clusterDay.get(cluster.id);
    if (day === undefined) continue;
    for (const nodeId of cluster.nodeIds) nodeDay.set(nodeId, day);
  }

  // 已有排期优先：节点保留在原定日期，只重排当天顺序；
  // 新增节点（没有既有排期）才使用聚类结果。固定锚点的日期由 fixedStartTime 决定，不参与改写。
  const anchorIds = new Set(
    contexts.flatMap((context) => context.anchors.map((anchor) => anchor.id)),
  );
  existingDay.forEach((day, nodeId) => {
    if (anchorIds.has(nodeId)) return;
    if (day >= 1 && day <= totalDays) nodeDay.set(nodeId, day);
  });

  // 偏序约束：后继节点的日期不得早于前驱节点
  for (const node of adjustableNodes) {
    if (!node.prevNodeConstraintId) continue;
    const prevDay = nodeDay.get(node.prevNodeConstraintId);
    const currentDay = nodeDay.get(node.id);
    if (prevDay !== undefined && currentDay !== undefined && prevDay > currentDay) {
      nodeDay.set(node.id, prevDay);
    }
  }

  const clusterByNodeId = new Map<string, Cluster>();
  for (const cluster of clusters) {
    for (const nodeId of cluster.nodeIds) clusterByNodeId.set(nodeId, cluster);
  }

  // 当天参考点：没有已知出发点（origin）时，用当天实际节点的质心，
  // 避免沿用「锚点所在城市」或行程中心，导致米兰的一天从罗马出发。
  const scheduledContexts = contexts.map((context) => {
    if (context.origin) return context;
    const points = nodes
      .filter(
        (node) =>
          node.nodeType !== "FIXED_ANCHOR" &&
          nodeDay.get(node.id) === context.dayIndex,
      )
      .map(pointOf);
    if (points.length === 0) return context;
    return {
      ...context,
      referencePoint: {
        lat: points.reduce((sum, point) => sum + point.lat, 0) / points.length,
        lng: points.reduce((sum, point) => sum + point.lng, 0) / points.length,
      },
    };
  });

  const computations: DayComputation[] = scheduledContexts.map((context) => {
    const dayAdjustables = adjustableNodes.filter(
      (node) => nodeDay.get(node.id) === context.dayIndex,
    );
    const { sequence, evaluation } = optimizeDaySequence(
      trip,
      context,
      dayAdjustables,
      nodeDay,
    );

    const reference = context.referencePoint;
    const preference = (trip.transitPreference as TransitPreference) ?? "TRANSIT";
    const baseline = dayAdjustables.reduce(
      (sum, node) => sum + 2 * estimateLeg(reference, pointOf(node), preference).durationMin,
      0,
    );
    const actual = evaluation.items
      .filter((item) => item.node.nodeType !== "FIXED_ANCHOR")
      .reduce((sum, item) => sum + item.leg.durationMin, 0);
    const savingsMin = Math.max(0, Math.round(baseline - actual));

    return {
      context,
      sequence,
      evaluation,
      savingsMin,
      clusterByNodeId,
      allClusters: clusters,
    };
  });

  return { computations, clusters, nodeDay, totalDays };
}

function buildItineraryDays(
  computations: DayComputation[],
  nodeNames: Map<string, string>,
): ItineraryDay[] {
  return computations.map((computation) => {
    const { context, evaluation, savingsMin, clusterByNodeId } = computation;
    let adjustableIndex = 0;

    const items: PlannedItineraryItem[] = evaluation.items.map(
      (item, index, all) => {
        const previous = index > 0 ? all[index - 1] : null;
        const cluster = clusterByNodeId.get(item.node.id);
        const isAdjustable = item.node.nodeType !== "FIXED_ANCHOR";
        if (isAdjustable) adjustableIndex += 1;
        const clusterMembers = cluster
          ? cluster.nodeIds
              .filter((id) => id !== item.node.id)
              .map((id) => nodeNames.get(id) ?? id)
          : [];

        return {
          id: randomUUID(),
          nodeId: item.node.id,
          node: item.node,
          dayIndex: context.dayIndex,
          sequenceOrder: index + 1,
          arrivalTime: item.arrivalTime,
          departureTime: item.departureTime,
          transitMode: item.leg.mode,
          transitDurationMin: item.leg.durationMin,
          transitDistanceMeters: item.leg.distanceMeters,
          riskWarning:
            item.warnings.length > 0 ? item.warnings.join("；") : null,
          aiExplanation: buildExplanation(
            context,
            item,
            previous,
            cluster,
            clusterMembers,
            savingsMin,
            isAdjustable && adjustableIndex === 1,
          ),
        };
      },
    );

    return {
      dayIndex: context.dayIndex,
      date: context.date.toISOString(),
      items,
    };
  });
}

/* -------------------------------------------------------------------------- */
/*                                 对外 API                                     */
/* -------------------------------------------------------------------------- */

/** 读取已保存的每日出发点，缺失日期按航班/酒店推导 */
async function loadOrigins(
  trip: Trip,
  nodes: TripNode[],
): Promise<Map<number, ResolvedOrigin>> {
  const timeZone = tripTimeZone(trip);
  const totalDays = countTripDaysIn(trip.startDate, trip.endDate, timeZone);
  const stored = await prisma.dailyOrigin.findMany({
    where: { tripId: trip.id },
    orderBy: { dayIndex: "asc" },
  });
  return resolveDailyOrigins({
    nodes: nodes.map((node) => ({
      name: node.name,
      category: node.category,
      lat: node.lat,
      lng: node.lng,
      fixedStartTime: node.fixedStartTime,
    })),
    totalDays,
    startDate: trip.startDate,
    timeZone,
    stored: stored.map((row) => ({
      dayIndex: row.dayIndex,
      originName: row.originName,
      originType: row.originType,
      lat: row.lat,
      lng: row.lng,
      startTime: row.startTime,
    })),
  });
}

export async function generateItinerary(
  tripId: string,
): Promise<GenerateItineraryResult> {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      nodes: true,
      itineraryItems: { select: { nodeId: true, dayIndex: true } },
    },
  });
  if (!trip) {
    throw new RouteEngineError(`旅行 ${tripId} 不存在`, 404);
  }
  if (trip.nodes.length === 0) {
    throw new RouteEngineError("该旅行还没有任何节点，无法生成行程", 422);
  }

  const origins = await loadOrigins(trip, trip.nodes);
  // 已有排期时保留「节点属于哪一天」，重排只重新推演当天顺序与时间，
  // 避免多城行程被地理聚类打乱城市顺序（罗马的景点跑到米兰那天）。
  const existingDay = new Map<string, number>();
  for (const item of trip.itineraryItems ?? []) {
    existingDay.set(item.nodeId, item.dayIndex);
  }
  const { computations, clusters, nodeDay } = buildDayPlans(
    trip,
    trip.nodes,
    origins,
    existingDay,
  );
  const nodeNames = new Map(trip.nodes.map((node) => [node.id, node.name]));
  const days = buildItineraryDays(computations, nodeNames);
  const warnings = days.flatMap((day) =>
    day.items
      .filter((item) => item.riskWarning)
      .map(
        (item) =>
          `Day ${day.dayIndex} · ${item.node.name}：${item.riskWarning}`,
      ),
  );

  const rows = days.flatMap((day) =>
    day.items.map((item) => ({
      id: item.id,
      tripId,
      nodeId: item.nodeId,
      dayIndex: item.dayIndex,
      sequenceOrder: item.sequenceOrder,
      arrivalTime: item.arrivalTime,
      departureTime: item.departureTime,
      transitMode: item.transitMode,
      transitDurationMin: item.transitDurationMin,
      transitDistanceMeters: item.transitDistanceMeters,
      riskWarning: item.riskWarning,
      aiExplanation: item.aiExplanation,
    })),
  );

  await prisma.$transaction(async (tx) => {
    await tx.itineraryItem.deleteMany({ where: { tripId } });
    if (rows.length > 0) {
      await tx.itineraryItem.createMany({ data: rows });
    }
  });

  return {
    tripId,
    generatedAt: new Date().toISOString(),
    days,
    clusters: clusters.map((cluster) => {
      const daysOfMembers = cluster.nodeIds
        .map((nodeId) => nodeDay.get(nodeId))
        .filter((value): value is number => value !== undefined);
      const dayCounts = new Map<number, number>();
      for (const day of daysOfMembers) {
        dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
      }
      const dominantDay =
        Array.from(dayCounts.entries()).sort(
          (a, b) => b[1] - a[1] || a[0] - b[0],
        )[0]?.[0] ?? 1;
      return {
        id: cluster.id,
        name: cluster.name,
        dayIndex: dominantDay,
        size: cluster.nodeIds.length,
        nodeIds: cluster.nodeIds,
        centroid: cluster.centroid,
      };
    }),
    warnings,
  };
}

/**
 * 拖拽重排后重新推演时间轴：
 * 1. 按前端提交的 dayIndex / sequenceOrder 重建每日顺序；
 * 2. 保留固定锚点的日期与时间硬约束；
 * 3. 重新计算交通、到达/离开时间、营业时间冲突与缓冲预警。
 */
export async function rescheduleItinerary(
  tripId: string,
  moves: ReorderMove[],
  legFixes: Map<string, LegOverride> = new Map(),
): Promise<RescheduleResult> {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: { nodes: true, itineraryItems: true },
  });
  if (!trip) {
    throw new RouteEngineError(`旅行 ${tripId} 不存在`, 404);
  }
  if (trip.itineraryItems.length === 0) {
    throw new RouteEngineError("该旅行尚未生成行程，请先调用 plan 接口", 422);
  }
  if (!Array.isArray(moves) || moves.length === 0) {
    throw new RouteEngineError("items 不能为空", 400);
  }

  const totalDays = countTripDaysIn(
    trip.startDate,
    trip.endDate,
    tripTimeZone(trip),
  );
  const nodeById = new Map(trip.nodes.map((node) => [node.id, node]));
  const itemById = new Map(
    trip.itineraryItems.map((item) => [item.id, item]),
  );

  const targetDay = new Map<string, number>();
  const targetOrder = new Map<string, number>();
  for (const item of trip.itineraryItems) {
    targetDay.set(item.id, item.dayIndex);
    targetOrder.set(item.id, item.sequenceOrder);
  }

  const seen = new Set<string>();
  for (const move of moves) {
    if (
      !move ||
      typeof move.id !== "string" ||
      !Number.isInteger(move.dayIndex) ||
      !Number.isInteger(move.sequenceOrder)
    ) {
      throw new RouteEngineError("items 元素需包含 id / dayIndex / sequenceOrder", 400);
    }
    if (seen.has(move.id)) {
      throw new RouteEngineError(`重复的 item id：${move.id}`, 400);
    }
    seen.add(move.id);
    const item = itemById.get(move.id);
    if (!item) {
      throw new RouteEngineError(`行程条目 ${move.id} 不属于该旅行`, 400);
    }
    if (move.dayIndex < 1 || move.dayIndex > totalDays) {
      throw new RouteEngineError(
        `dayIndex 需在 1-${totalDays} 之间`,
        400,
      );
    }
    const node = nodeById.get(item.nodeId);
    if (!node) {
      throw new RouteEngineError(`节点 ${item.nodeId} 不存在`, 400);
    }
    if (
      node.nodeType === "FIXED_ANCHOR" &&
      move.dayIndex !== item.dayIndex
    ) {
      throw new RouteEngineError(
        `固定锚点「${node.name}」不可跨天移动`,
        409,
      );
    }
    targetDay.set(move.id, move.dayIndex);
    targetOrder.set(move.id, move.sequenceOrder);
  }

  const origins = await loadOrigins(trip, trip.nodes);
  const baseContexts = buildDayContexts(
    trip,
    totalDays,
    tripTimeZone(trip),
    origins,
  );
  const contexts = finalizeDayContexts(trip, baseContexts, trip.nodes, totalDays);

  // 保留用户手动选择的交通方式；本次显式指定的路段优先
  const legOverrides = new Map<string, LegOverride>();
  for (const item of trip.itineraryItems) {
    const mode = toStoredMode(item.transitMode) as TransitMode | null;
    if (mode) legOverrides.set(item.nodeId, { mode });
  }
  legFixes.forEach((value, nodeId) => legOverrides.set(nodeId, value));

  const itemsByDay = new Map<number, typeof trip.itineraryItems>();
  for (const item of trip.itineraryItems) {
    const day = targetDay.get(item.id) ?? item.dayIndex;
    const list = itemsByDay.get(day) ?? [];
    list.push(item);
    itemsByDay.set(day, list);
  }

  // 顺序校验：固定锚点必须保持时间先后
  for (const [day, dayItems] of Array.from(itemsByDay.entries())) {
    const anchors = [...dayItems]
      .sort(
        (a, b) =>
          (targetOrder.get(a.id) ?? a.sequenceOrder) -
          (targetOrder.get(b.id) ?? b.sequenceOrder),
      )
      .map((item) => nodeById.get(item.nodeId))
      .filter(
        (node): node is TripNode =>
          node !== undefined && node.nodeType === "FIXED_ANCHOR",
      );
    for (let i = 1; i < anchors.length; i++) {
      const prev = anchors[i - 1].fixedStartTime?.getTime() ?? 0;
      const next = anchors[i].fixedStartTime?.getTime() ?? 0;
      if (next < prev) {
        throw new RouteEngineError(
          `Day ${day} 的固定锚点顺序与固定时间冲突，无法重排`,
          409,
        );
      }
    }
  }

  // 偏序硬约束校验
  const dayByNode = new Map<string, number>();
  const positionByNode = new Map<string, number>();
  for (const [day, dayItems] of Array.from(itemsByDay.entries())) {
    const sorted = [...dayItems].sort(
      (a, b) =>
        (targetOrder.get(a.id) ?? a.sequenceOrder) -
          (targetOrder.get(b.id) ?? b.sequenceOrder) ||
        a.id.localeCompare(b.id),
    );
    sorted.forEach((item, index) => {
      dayByNode.set(item.nodeId, day);
      positionByNode.set(item.nodeId, index);
    });
  }
  for (const node of trip.nodes) {
    if (!node.prevNodeConstraintId) continue;
    const prevDay = dayByNode.get(node.prevNodeConstraintId);
    const currentDay = dayByNode.get(node.id);
    if (prevDay === undefined || currentDay === undefined) continue;
    if (prevDay > currentDay) {
      throw new RouteEngineError(
        `「${node.name}」必须在「${nodeById.get(node.prevNodeConstraintId)?.name ?? "前置节点"}」之后，当前拖拽结果违反偏序约束`,
        409,
      );
    }
    if (
      prevDay === currentDay &&
      (positionByNode.get(node.prevNodeConstraintId) ?? -1) >
        (positionByNode.get(node.id) ?? -1)
    ) {
      throw new RouteEngineError(
        `「${node.name}」必须排在「${nodeById.get(node.prevNodeConstraintId)?.name ?? "前置节点"}」之后，当前拖拽结果违反偏序约束`,
        409,
      );
    }
  }

  const oldDayByItem = new Map(
    trip.itineraryItems.map((item) => [item.id, item.dayIndex]),
  );
  const days: ItineraryDay[] = [];
  const rows: Prisma.ItineraryItemCreateManyInput[] = [];

  for (const context of contexts) {
    const dayItems = itemsByDay.get(context.dayIndex) ?? [];
    if (dayItems.length === 0) {
      days.push({ dayIndex: context.dayIndex, date: context.date.toISOString(), items: [] });
      continue;
    }

    const sorted = [...dayItems].sort(
      (a, b) =>
        (targetOrder.get(a.id) ?? a.sequenceOrder) -
          (targetOrder.get(b.id) ?? b.sequenceOrder) ||
        a.id.localeCompare(b.id),
    );
    const sequence = sorted.map((item) => {
      const node = nodeById.get(item.nodeId);
      if (!node) {
        throw new RouteEngineError(`节点 ${item.nodeId} 不存在`, 400);
      }
      return node;
    });

    const simulation = simulateDay(trip, context, sequence, legOverrides);
    const plannedItems: PlannedItineraryItem[] = simulation.items.map(
      (simItem, index) => {
        const original = sorted[index];
        const moved = oldDayByItem.get(original.id) !== context.dayIndex;
        return {
          id: original.id,
          nodeId: original.nodeId,
          node: simItem.node,
          dayIndex: context.dayIndex,
          sequenceOrder: index + 1,
          arrivalTime: simItem.arrivalTime,
          departureTime: simItem.departureTime,
          transitMode: simItem.leg.mode,
          transitDurationMin: simItem.leg.durationMin,
          transitDistanceMeters: simItem.leg.distanceMeters,
          riskWarning:
            simItem.warnings.length > 0 ? simItem.warnings.join("；") : null,
          aiExplanation: moved
            ? `手动拖拽调整至 Day ${context.dayIndex}（${formatLocalDate(context.date, context.timeZone)}），时间轴已重新推演。`
            : original.aiExplanation,
        };
      },
    );

    for (const item of plannedItems) {
      rows.push({
        id: item.id,
        tripId,
        nodeId: item.nodeId,
        dayIndex: item.dayIndex,
        sequenceOrder: item.sequenceOrder,
        arrivalTime: item.arrivalTime,
        departureTime: item.departureTime,
        transitMode: item.transitMode,
        transitDurationMin: item.transitDurationMin,
        transitDistanceMeters: item.transitDistanceMeters,
        riskWarning: item.riskWarning,
        aiExplanation: item.aiExplanation,
      });
    }

    days.push({
      dayIndex: context.dayIndex,
      date: context.date.toISOString(),
      items: plannedItems,
    });
  }

  await prisma.$transaction(async (tx) => {
    await tx.itineraryItem.deleteMany({ where: { tripId } });
    if (rows.length > 0) {
      await tx.itineraryItem.createMany({ data: rows });
    }
  });

  const warnings = days.flatMap((day) =>
    day.items
      .filter((item) => item.riskWarning)
      .map(
        (item) =>
          `Day ${day.dayIndex} · ${item.node.name}：${item.riskWarning}`,
      ),
  );

  return {
    tripId,
    updatedAt: new Date().toISOString(),
    days,
    warnings,
  };
}

/* -------------------------------------------------------------------------- */
/*                          添加 / 删除节点并重算                               */
/* -------------------------------------------------------------------------- */

export interface InsertNodeResult extends RescheduleResult {
  dayIndex: number;
}

export interface RemoveNodeResult {
  tripId: string;
  days: ItineraryDay[];
  warnings: string[];
  removed: { id: string; name: string };
  dayIndex: number | null;
}

type ItemWithNode = {
  id: string;
  nodeId: string;
  dayIndex: number;
  sequenceOrder: number;
  arrivalTime: Date;
  node: TripNode;
};

/** 计算新节点在某一天的最优插入位置（最小绕路成本 / 锚点按固定时间排序） */
function chooseInsertIndex(
  dayItems: ItemWithNode[],
  node: TripNode,
  preference: TransitPreference,
): number {
  if (node.nodeType === "FIXED_ANCHOR" && node.fixedStartTime) {
    const start = node.fixedStartTime.getTime();
    const index = dayItems.findIndex(
      (item) => item.arrivalTime.getTime() > start,
    );
    return index === -1 ? dayItems.length : index;
  }

  const point = pointOf(node);
  let bestIndex = dayItems.length;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= dayItems.length; i += 1) {
    const prev = i > 0 ? pointOf(dayItems[i - 1].node) : null;
    const next = i < dayItems.length ? pointOf(dayItems[i].node) : null;
    let cost = 0;
    if (prev) cost += estimateLeg(prev, point, preference).durationMin;
    if (next) cost += estimateLeg(point, next, preference).durationMin;
    if (prev && next) {
      cost -= estimateLeg(prev, next, preference).durationMin;
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/**
 * 将已创建的节点插入行程：按指定日期或 AI 自动分配，
 * 在当天寻找最优顺路位置后重算时间轴、交通与预警。
 */
export async function insertNodeIntoSchedule(
  tripId: string,
  nodeId: string,
  requestedDay?: number | "AUTO" | null,
  afterNodeId?: string | null,
): Promise<InsertNodeResult> {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      nodes: true,
      itineraryItems: {
        include: { node: true },
        orderBy: [{ dayIndex: "asc" }, { sequenceOrder: "asc" }],
      },
    },
  });
  if (!trip) throw new RouteEngineError(`旅行 ${tripId} 不存在`, 404);
  const node = trip.nodes.find((item) => item.id === nodeId);
  if (!node) throw new RouteEngineError("要插入的节点不存在", 404);
  if (trip.itineraryItems.length === 0) {
    throw new RouteEngineError("该旅行尚未生成行程，请先生成行程", 422);
  }
  if (trip.itineraryItems.some((item) => item.nodeId === nodeId)) {
    throw new RouteEngineError("该节点已在行程中", 409);
  }

  // 固定锚点时间必须落在旅行日期范围内，否则会被误排到第一天
  const timeZone = tripTimeZone(trip);
  const totalDays = countTripDaysIn(trip.startDate, trip.endDate, timeZone);
  if (node.nodeType === "FIXED_ANCHOR" && node.fixedStartTime) {
    const anchorDay = zonedDayNumber(node.fixedStartTime, timeZone);
    const firstDay = zonedDayNumber(trip.startDate, timeZone);
    const lastDay = firstDay + totalDays - 1;
    if (anchorDay < firstDay || anchorDay > lastDay) {
      throw new RouteEngineError(
        `固定锚点时间 ${formatLocalDate(node.fixedStartTime, timeZone)} ${formatLocalTime(node.fixedStartTime, timeZone)} 超出旅行日期范围，无法排入行程`,
        400,
      );
    }
  }

  let dayIndex: number;
  if (typeof requestedDay === "number") {
    if (
      !Number.isInteger(requestedDay) ||
      requestedDay < 1 ||
      requestedDay > totalDays
    ) {
      throw new RouteEngineError(`dayIndex 需为 1-${totalDays} 的整数`, 400);
    }
    dayIndex = requestedDay;
  } else if (node.nodeType === "FIXED_ANCHOR" && node.fixedStartTime) {
    dayIndex = dayIndexOf(
      node.fixedStartTime,
      trip.startDate,
      totalDays,
      timeZone,
    );
  } else {
    const origins = await loadOrigins(trip, trip.nodes);
    const plans = buildDayPlans(trip, trip.nodes, origins);
    dayIndex = plans.nodeDay.get(nodeId) ?? 1;
  }

  const dayItems = trip.itineraryItems
    .filter((item) => item.dayIndex === dayIndex)
    .sort((a, b) => a.sequenceOrder - b.sequenceOrder);
  const preference =
    (trip.transitPreference as TransitPreference) ?? "TRANSIT";
  const insertIndex = (() => {
    const chosen = chooseInsertIndex(dayItems, node, preference);
    if (!afterNodeId) return chosen;
    // 「顺路加入」：强制插到指定节点之后
    const anchorIndex = dayItems.findIndex(
      (item) => item.nodeId === afterNodeId,
    );
    return anchorIndex >= 0 ? anchorIndex + 1 : chosen;
  })();

  const placeholder = await prisma.itineraryItem.create({
    data: {
      tripId,
      nodeId,
      dayIndex,
      sequenceOrder: dayItems.length + 1,
      arrivalTime: node.fixedStartTime ?? new Date(),
      departureTime: node.fixedEndTime ?? node.fixedStartTime ?? new Date(),
      transitMode: "WALK",
      transitDurationMin: 0,
      transitDistanceMeters: 0,
    },
  });

  const moves: ReorderMove[] = [];
  for (let day = 1; day <= totalDays; day += 1) {
    let ids: string[];
    if (day === dayIndex) {
      ids = dayItems.map((item) => item.id);
      ids.splice(insertIndex, 0, placeholder.id);
    } else {
      ids = trip.itineraryItems
        .filter((item) => item.dayIndex === day)
        .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
        .map((item) => item.id);
    }
    ids.forEach((id, index) => {
      moves.push({ id, dayIndex: day, sequenceOrder: index + 1 });
    });
  }

  try {
    const result = await rescheduleItinerary(tripId, moves);
    return { ...result, dayIndex };
  } catch (error) {
    await prisma.itineraryItem
      .delete({ where: { id: placeholder.id } })
      .catch(() => undefined);
    throw error;
  }
}

/** 删除节点并重算剩余行程 */
export async function removeNodeFromItinerary(
  tripId: string,
  nodeId: string,
): Promise<RemoveNodeResult> {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: { itineraryItems: true },
  });
  if (!trip) throw new RouteEngineError(`旅行 ${tripId} 不存在`, 404);

  const node = await prisma.tripNode.findFirst({
    where: { id: nodeId, tripId },
  });
  if (!node) throw new RouteEngineError("节点不属于该旅行", 404);

  const affected = trip.itineraryItems.find((item) => item.nodeId === nodeId);
  await prisma.tripNode.delete({ where: { id: nodeId } });

  const remaining = await prisma.itineraryItem.findMany({
    where: { tripId },
    orderBy: [{ dayIndex: "asc" }, { sequenceOrder: "asc" }],
  });

  let days: ItineraryDay[];
  let warnings: string[] = [];
  if (remaining.length > 0) {
    const result = await rescheduleItinerary(
      tripId,
      remaining.map((item) => ({
        id: item.id,
        dayIndex: item.dayIndex,
        sequenceOrder: item.sequenceOrder,
      })),
    );
    days = result.days;
    warnings = result.warnings;
  } else {
    const totalDays = countTripDaysIn(
      trip.startDate,
      trip.endDate,
      tripTimeZone(trip),
    );
    days = buildDayContexts(trip, totalDays, tripTimeZone(trip)).map(
      (context) => ({
        dayIndex: context.dayIndex,
        date: context.date.toISOString(),
        items: [],
      }),
    );
  }

  return {
    tripId,
    days,
    warnings,
    removed: { id: node.id, name: node.name },
    dayIndex: affected?.dayIndex ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/*                          切换路段交通方式并重算                              */
/* -------------------------------------------------------------------------- */

export interface TransitModeUpdateResult extends RescheduleResult {
  itemId: string;
  nodeId: string;
  transitMode: TransitMode;
}

/**
 * 切换某段行程的交通方式（步行 / 公共交通 / 驾车），
 * 使用真实导航耗时重算该段，并立即重排后续所有到达/离开时间与风险预警。
 */
export async function updateItemTransitMode(
  tripId: string,
  itemId: string,
  modeInput: string,
): Promise<TransitModeUpdateResult> {
  const mode = toStoredMode(modeInput);
  if (!mode) {
    throw new RouteEngineError(
      "transitMode 必须是 WALK / TRANSIT / DRIVING（TAXI）",
      400,
    );
  }

  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      nodes: true,
      itineraryItems: {
        orderBy: [{ dayIndex: "asc" }, { sequenceOrder: "asc" }],
      },
    },
  });
  if (!trip) throw new RouteEngineError(`旅行 ${tripId} 不存在`, 404);

  const item = trip.itineraryItems.find((entry) => entry.id === itemId);
  if (!item) throw new RouteEngineError("该行程条目不属于该旅行", 404);
  const node = trip.nodes.find((entry) => entry.id === item.nodeId);
  if (!node) throw new RouteEngineError("行程节点不存在", 404);

  const dayItems = trip.itineraryItems.filter(
    (entry) => entry.dayIndex === item.dayIndex,
  );
  const index = dayItems.findIndex((entry) => entry.id === itemId);
  const previous = index > 0 ? dayItems[index - 1] : null;
  const previousNode = previous
    ? trip.nodes.find((entry) => entry.id === previous.nodeId) ?? null
    : null;

  const origins = await loadOrigins(trip, trip.nodes);
  const origin = origins.get(item.dayIndex) ?? null;
  const fromPoint = previousNode
    ? pointOf(previousNode)
    : origin
      ? { lat: origin.lat, lng: origin.lng }
      : null;

  const legFixes = new Map<string, LegOverride>();
  if (fromPoint) {
    const preference =
      (trip.transitPreference as TransitPreference) ?? "TRANSIT";
    try {
      const directions = await getDirections(
        fromPoint,
        pointOf(node),
        preference,
        trip.destination,
      );
      const option =
        directions.modes[
          mode === "TAXI" ? ("DRIVING" as DirectionMode) : mode
        ];
      legFixes.set(node.id, {
        mode,
        durationMin: option.durationMin,
        distanceMeters: option.distanceMeters,
        walkingMeters: option.walkingMeters,
      });
    } catch {
      legFixes.set(node.id, { mode });
    }
  } else {
    legFixes.set(node.id, { mode });
  }

  const result = await rescheduleItinerary(
    tripId,
    trip.itineraryItems.map((entry) => ({
      id: entry.id,
      dayIndex: entry.dayIndex,
      sequenceOrder: entry.sequenceOrder,
    })),
    legFixes,
  );

  return {
    ...result,
    itemId,
    nodeId: node.id,
    transitMode: mode,
  };
}

/* -------------------------------------------------------------------------- */
/*                            旅途中动态重排                                    */
/* -------------------------------------------------------------------------- */

const REPLAN_SCENARIO_LABEL: Record<ReplanScenario, string> = {
  DELAY: "延迟",
  REMOVE: "剔除地点",
  ADD: "临时加点",
  SIMPLIFY: "精简行程",
};

function buildAdjustableNode(
  tripId: string,
  input: {
    name: string;
    lat: number;
    lng: number;
    category: string;
    address?: string | null;
    durationMin: number;
  },
): TripNode {
  return {
    id: randomUUID(),
    tripId,
    name: input.name,
    category: input.category,
    nodeType: "ADJUSTABLE",
    address: input.address ?? null,
    lat: input.lat,
    lng: input.lng,
    fixedStartTime: null,
    fixedEndTime: null,
    estimatedDurationMin: input.durationMin,
    openingHours: null,
    bufferMin: 15,
    status: "PENDING",
    prevNodeConstraintId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as TripNode;
}

const SUPPLEMENT_OSM_FILTERS: Record<string, string[]> = {
  RESTAURANT: ['node["amenity"~"^(cafe|restaurant|fast_food)$"]'],
  FOOD: ['node["amenity"~"^(cafe|restaurant|fast_food)$"]'],
  SHOPPING: ['node["shop"]'],
  EVENT: ['node["tourism"~"^(attraction|gallery)$"]'],
  ATTRACTION: ['node["tourism"~"^(attraction|museum|viewpoint)$"]'],
};

type SupplementCandidate = {
  name: string;
  lat: number;
  lng: number;
  address: string | null;
};

const SUPPLEMENT_SEARCH_TERM: Record<string, string> = {
  RESTAURANT: "카페",
  FOOD: "카페",
  SHOPPING: "쇼핑",
  EVENT: "공연장",
  ATTRACTION: "관광지",
};

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) return null;
    const text = await response.text();
    const head = text.trim()[0];
    if (head !== "{" && head !== "[") return null;
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function searchOverpassCandidates(
  category: string,
  point: GeoPoint,
): Promise<SupplementCandidate[]> {
  const filters =
    SUPPLEMENT_OSM_FILTERS[category] ?? SUPPLEMENT_OSM_FILTERS.ATTRACTION;
  const query = `[out:json][timeout:8];(${filters
    .map((filter) => `${filter}(around:900,${point.lat},${point.lng});`)
    .join("")});out center 30;`;

  const responses = await Promise.all(
    OVERPASS_ENDPOINTS.map((endpoint) =>
      fetchJsonWithTimeout(
        endpoint,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": SUPPLEMENT_USER_AGENT,
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        5000,
      ),
    ),
  );

  const candidates: SupplementCandidate[] = [];
  for (const json of responses) {
    const elements = ((json as { elements?: unknown } | null)?.elements ??
      []) as {
      lat?: number;
      lon?: number;
      center?: { lat: number; lon: number };
      tags?: Record<string, string>;
    }[];
    for (const element of elements) {
      const tags = element.tags ?? {};
      const name = tags["name:zh"] ?? tags.name ?? tags["name:en"];
      const lat = element.lat ?? element.center?.lat;
      const lng = element.lon ?? element.center?.lon;
      if (!name || lat === undefined || lng === undefined) continue;
      candidates.push({
        name,
        lat,
        lng,
        address: tags["addr:full"] ?? tags["addr:street"] ?? null,
      });
    }
  }
  return candidates;
}

async function searchMapboxCandidates(
  category: string,
  point: GeoPoint,
): Promise<SupplementCandidate[]> {
  const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
  if (!token) return [];
  const term = encodeURIComponent(
    SUPPLEMENT_SEARCH_TERM[category] ?? "관광지",
  );
  const url =
    `https://api.mapbox.com/search/searchbox/v1/forward?q=${term}` +
    `&access_token=${encodeURIComponent(token)}&language=ko&limit=10` +
    `&proximity=${point.lng},${point.lat}&types=poi`;
  const json = (await fetchJsonWithTimeout(url, { method: "GET" }, 4000)) as {
    features?: {
      properties?: { name?: string; full_address?: string; place_formatted?: string };
      geometry?: { coordinates?: [number, number] };
    }[];
  } | null;
  const features = json?.features ?? [];
  return features
    .filter((feature) => feature.properties?.name && feature.geometry?.coordinates)
    .map((feature) => ({
      name: feature.properties?.name as string,
      lng: (feature.geometry?.coordinates as [number, number])[0],
      lat: (feature.geometry?.coordinates as [number, number])[1],
      address:
        feature.properties?.full_address ??
        feature.properties?.place_formatted ??
        null,
    }));
}

async function searchNominatimCandidates(
  category: string,
  point: GeoPoint,
): Promise<SupplementCandidate[]> {
  const term = SUPPLEMENT_SEARCH_TERM[category] ?? "attraction";
  const viewbox = [
    (point.lng - 0.012).toFixed(4),
    (point.lat + 0.012).toFixed(4),
    (point.lng + 0.012).toFixed(4),
    (point.lat - 0.012).toFixed(4),
  ].join(",");
  const params = new URLSearchParams({
    format: "jsonv2",
    q: term,
    viewbox,
    bounded: "1",
    limit: "10",
    "accept-language": "ko,zh-CN,en",
  });
  const json = await fetchJsonWithTimeout(
    `https://nominatim.openstreetmap.org/search?${params.toString()}`,
    { method: "GET", headers: { "User-Agent": SUPPLEMENT_USER_AGENT } },
    4000,
  );
  if (!Array.isArray(json)) return [];
  return (json as {
    name?: string;
    display_name?: string;
    lat: string;
    lon: string;
  }[])
    .filter((item) => item.lat && item.lon)
    .map((item) => ({
      name: item.name ?? item.display_name?.split(",")[0] ?? "",
      lat: Number(item.lat),
      lng: Number(item.lon),
      address: item.display_name ?? null,
    }));
}

function pickNearestCandidate(
  candidates: SupplementCandidate[],
  point: GeoPoint,
  excludedNames: Set<string>,
  excludedPoints: GeoPoint[],
): SupplementCandidate | null {
  let best: SupplementCandidate | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (!candidate.name) continue;
    if (
      excludedNames.has(candidate.name.replace(/\s+/g, "").toLowerCase())
    ) {
      continue;
    }
    const distance = haversine(point, candidate);
    // 跳过被剔除节点自身，并限制在步行可达范围内
    if (distance < 80 || distance > 1200) continue;
    if (
      excludedPoints.some(
        (excluded) => haversine(excluded, candidate) < 100,
      )
    ) {
      continue;
    }
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}

/**
 * 从被剔除节点周边（约 900m）检索一个同类备选店，
 * 用于「某个地点停业」场景下的自动补位；
 * 依次尝试 Overpass（双镜像）→ Mapbox POI → Nominatim，全部失败时静默降级为 null。
 */
async function findNearbyAlternative(
  category: string,
  point: GeoPoint,
  excludedNames: Set<string>,
  excludedPoints: GeoPoint[],
): Promise<SupplementCandidate | null> {
  const overpass = await searchOverpassCandidates(category, point);
  const fromOverpass = pickNearestCandidate(
    overpass,
    point,
    excludedNames,
    excludedPoints,
  );
  if (fromOverpass) return fromOverpass;

  const mapbox = await searchMapboxCandidates(category, point);
  const fromMapbox = pickNearestCandidate(
    mapbox,
    point,
    excludedNames,
    excludedPoints,
  );
  if (fromMapbox) return fromMapbox;

  const nominatim = await searchNominatimCandidates(category, point);
  return pickNearestCandidate(
    nominatim,
    point,
    excludedNames,
    excludedPoints,
  );
}


/**
 * 旅途中动态重排：
 * - 锁定当前时间点之前以及状态为 COMPLETED 的节点；
 * - 仅对当天剩余未完成节点重新优化，并保持未来固定锚点时间窗；
 * - 支持延迟、剔除、临时加点、精简四种高频场景。
 */
export async function replanDay(
  tripId: string,
  input: ReplanInput,
): Promise<ReplanResult> {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      nodes: true,
      itineraryItems: {
        include: { node: true },
        orderBy: [{ dayIndex: "asc" }, { sequenceOrder: "asc" }],
      },
    },
  });
  if (!trip) throw new RouteEngineError(`旅行 ${tripId} 不存在`, 404);
  if (trip.itineraryItems.length === 0) {
    throw new RouteEngineError("该旅行尚未生成行程，请先生成行程", 422);
  }

  const now = input.currentTime ? new Date(input.currentTime) : new Date();
  if (Number.isNaN(now.getTime())) {
    throw new RouteEngineError("currentTime 不是合法时间", 400);
  }

  const timeZone = tripTimeZone(trip);
  const totalDays = countTripDaysIn(trip.startDate, trip.endDate, timeZone);
  const requestedDay = input.dayIndex;
  if (
    requestedDay !== undefined &&
    (!Number.isInteger(requestedDay) ||
      requestedDay < 1 ||
      requestedDay > totalDays)
  ) {
    throw new RouteEngineError(`dayIndex 需为 1-${totalDays} 的整数`, 400);
  }
  const dayIndex =
    requestedDay ?? dayIndexOf(now, trip.startDate, totalDays, timeZone);
  const origins = await loadOrigins(trip, trip.nodes);
  const contexts = finalizeDayContexts(
    trip,
    buildDayContexts(trip, totalDays, timeZone, origins),
    trip.nodes,
    totalDays,
  );
  const context = contexts.find((item) => item.dayIndex === dayIndex);
  if (!context) throw new RouteEngineError("未找到当日行程上下文", 422);

  // 指定日期且真实时间不落在该日时，以当天行程起点作为「模拟当前时间」，
  // 便于对尚未开始的行程日进行重排（锁定条件与起点统一使用该时间）。
  const outsideDay =
    now.getTime() < context.startTime.getTime() ||
    now.getTime() > context.endTime.getTime();
  const effectiveNow =
    requestedDay !== undefined && outsideDay ? context.startTime : now;

  const todayItems = trip.itineraryItems
    .filter((item) => item.dayIndex === dayIndex)
    .sort((a, b) => a.sequenceOrder - b.sequenceOrder);
  if (todayItems.length === 0) {
    throw new RouteEngineError("今天还没有已排期节点", 422);
  }

  const locked = todayItems.filter(
    (item) =>
      // 早于当天起点的条目属于异常数据（如锚点日期不在旅行范围内），不参与锁定
      item.arrivalTime.getTime() >= context.startTime.getTime() &&
      (item.arrivalTime.getTime() <= effectiveNow.getTime() ||
        item.node.status === "COMPLETED"),
  );
  const lockedIds = new Set(locked.map((item) => item.id));
  const activeItems = todayItems.filter((item) => !lockedIds.has(item.id));
  const futureAnchors = activeItems.filter(
    (item) => item.node.nodeType === "FIXED_ANCHOR",
  );
  let remainingNodes = activeItems
    .filter((item) => item.node.nodeType !== "FIXED_ANCHOR")
    .map((item) => item.node);

  const removedNodes: TripNode[] = [];
  let addedNode: TripNode | null = null;
  let supplementMissing = false;

  const lastLocked = locked[locked.length - 1] ?? null;
  const lockedEndMs = locked.reduce(
    (max, item) => Math.max(max, item.departureTime.getTime()),
    0,
  );
  let startMs = Math.max(
    effectiveNow.getTime(),
    context.startTime.getTime(),
    lockedEndMs,
  );

  switch (input.scenario) {
    case "DELAY": {
      const delay = input.delayMinutes ?? 0;
      if (!Number.isInteger(delay) || delay <= 0 || delay > 480) {
        throw new RouteEngineError("delayMinutes 需为 1-480 的整数", 400);
      }
      startMs += delay * 60_000;
      break;
    }
    case "REMOVE": {
      const requestedIds = Array.from(
        new Set([
          ...(input.removeNodeIds ?? []),
          ...(input.removeNodeId ? [input.removeNodeId] : []),
        ]),
      );
      if (requestedIds.length === 0) {
        throw new RouteEngineError("请至少选择一个要剔除的节点", 400);
      }
      const targets = requestedIds.map((id) => {
        const target = activeItems.find((item) => item.nodeId === id);
        if (!target) {
          throw new RouteEngineError(
            "所选节点不在今日剩余行程中（可能已完成或被锁定）",
            400,
          );
        }
        if (target.node.nodeType === "FIXED_ANCHOR") {
          throw new RouteEngineError("固定锚点不可剔除", 409);
        }
        return target;
      });
      removedNodes.push(...targets.map((target) => target.node));
      const removedIds = new Set(targets.map((target) => target.nodeId));
      remainingNodes = remainingNodes.filter(
        (node) => !removedIds.has(node.id),
      );

      // 可选：从被剔除节点周边补充一个同类型备选店
      if (input.supplement && targets[0]) {
        const primary = targets[0].node;
        const excludedNames = new Set(
          trip.nodes.map((node) =>
            node.name.replace(/\s+/g, "").toLowerCase(),
          ),
        );
        const alternative = await findNearbyAlternative(
          primary.category,
          pointOf(primary),
          excludedNames,
          trip.nodes.map((node) => pointOf(node)),
        );
        if (alternative) {
          addedNode = buildAdjustableNode(tripId, {
            name: alternative.name,
            lat: alternative.lat,
            lng: alternative.lng,
            category: primary.category,
            address: alternative.address,
            durationMin: primary.estimatedDurationMin,
          });
          remainingNodes.push(addedNode);
        } else {
          supplementMissing = true;
        }
      }
      break;
    }
    case "ADD": {
      const payload = input.addNode;
      if (!payload || typeof payload.name !== "string" || !payload.name.trim()) {
        throw new RouteEngineError("addNode.name 不能为空", 400);
      }
      if (
        typeof payload.lat !== "number" ||
        !Number.isFinite(payload.lat) ||
        payload.lat < -90 ||
        payload.lat > 90 ||
        typeof payload.lng !== "number" ||
        !Number.isFinite(payload.lng) ||
        payload.lng < -180 ||
        payload.lng > 180
      ) {
        throw new RouteEngineError("addNode 坐标不合法", 400);
      }
      const duration = payload.estimatedDurationMin ?? 60;
      if (
        !Number.isInteger(duration) ||
        duration < 15 ||
        duration > 480
      ) {
        throw new RouteEngineError(
          "estimatedDurationMin 需为 15-480 的整数",
          400,
        );
      }
      const category =
        payload.category &&
        ["ATTRACTION", "RESTAURANT", "SHOPPING", "EVENT"].includes(
          payload.category,
        )
          ? payload.category
          : "ATTRACTION";
      addedNode = buildAdjustableNode(tripId, {
        name: payload.name.trim(),
        lat: payload.lat,
        lng: payload.lng,
        category,
        address:
          typeof payload.address === "string" && payload.address.trim()
            ? payload.address.trim()
            : null,
        durationMin: duration,
      });
      remainingNodes.push(addedNode);
      break;
    }
    case "SIMPLIFY": {
      if (remainingNodes.length <= 1) {
        throw new RouteEngineError("剩余可调整节点不足，无需精简", 422);
      }
      const reference = lastLocked
        ? pointOf(lastLocked.node)
        : context.referencePoint;
      // 优先砍掉户外类（景点/演出）与距离当前位置最远的 1~2 个可调整节点
      const ranked = remainingNodes
        .map((node) => ({
          node,
          distance: haversine(reference, pointOf(node)),
          outdoor:
            node.category === "ATTRACTION" || node.category === "EVENT",
        }))
        .sort(
          (a, b) =>
            Number(b.outdoor) - Number(a.outdoor) ||
            b.distance - a.distance ||
            a.node.id.localeCompare(b.node.id),
        );
      const dropCount = Math.min(2, Math.max(1, remainingNodes.length - 1));
      const dropped = ranked.slice(0, dropCount).map((entry) => entry.node);
      removedNodes.push(...dropped);
      const droppedIds = new Set(dropped.map((node) => node.id));
      remainingNodes = remainingNodes.filter(
        (node) => !droppedIds.has(node.id),
      );
      break;
    }
    default:
      throw new RouteEngineError("未知的重排场景", 400);
  }

  // 构建节点 → 日期映射，供偏序校验使用
  const itemDay = new Map(
    trip.itineraryItems.map((item) => [item.nodeId, item.dayIndex]),
  );
  const dayByNodeId = new Map<string, number>();
  for (const node of trip.nodes) {
    if (node.fixedStartTime) {
      dayByNodeId.set(
        node.id,
        dayIndexOf(
          node.fixedStartTime,
          trip.startDate,
          totalDays,
          timeZone,
        ),
      );
    } else {
      dayByNodeId.set(node.id, itemDay.get(node.id) ?? dayIndex);
    }
  }
  if (addedNode) dayByNodeId.set(addedNode.id, dayIndex);

  const optimizationIds = new Set<string>([
    ...remainingNodes.map((node) => node.id),
    ...futureAnchors.map((item) => item.nodeId),
  ]);
  const satisfiedPrevIds = new Set<string>();
  for (const item of todayItems) {
    if (!optimizationIds.has(item.nodeId)) satisfiedPrevIds.add(item.nodeId);
  }
  for (const node of removedNodes) satisfiedPrevIds.add(node.id);

  const replanContext: DayContext = {
    ...context,
    anchors: futureAnchors.map((item) => item.node),
    startTime: new Date(startMs),
    referencePoint: lastLocked
      ? pointOf(lastLocked.node)
      : context.referencePoint,
    allowHead: true,
  };

  const orderedRemaining = topologicalAdjustables(remainingNodes);
  const { evaluation } = optimizeDaySequence(
    trip,
    replanContext,
    orderedRemaining,
    dayByNodeId,
    satisfiedPrevIds,
  );

  const existingItemByNode = new Map(
    todayItems.map((item) => [item.nodeId, item]),
  );
  const lockedPlanned: PlannedItineraryItem[] = locked.map((item, index) => ({
    id: item.id,
    nodeId: item.nodeId,
    node: item.node,
    dayIndex,
    sequenceOrder: index + 1,
    arrivalTime: item.arrivalTime,
    departureTime: item.departureTime,
    transitMode: item.transitMode,
    transitDurationMin: item.transitDurationMin,
    transitDistanceMeters: item.transitDistanceMeters,
    riskWarning: item.riskWarning,
    aiExplanation: item.aiExplanation,
  }));

  const scenarioLabel = REPLAN_SCENARIO_LABEL[input.scenario];
  const anchorLateById = new Map<string, number>();
  const futurePlanned: PlannedItineraryItem[] = evaluation.items.map(
    (simItem, index) => {
      const original = existingItemByNode.get(simItem.node.id);
      const isAnchor = simItem.node.nodeType === "FIXED_ANCHOR";
      if (isAnchor && simItem.anchorLateMin > 0) {
        anchorLateById.set(simItem.node.id, simItem.anchorLateMin);
      }
      const warnings = [...simItem.warnings];
      if (
        isAnchor &&
        simItem.node.fixedStartTime &&
        simItem.node.fixedStartTime.getTime() < startMs
      ) {
        warnings.unshift(
          `⚠️ 固定锚点「${simItem.node.name}」固定时间为 ${formatLocalTime(simItem.node.fixedStartTime, timeZone)}，早于本次重排起点 ${formatLocalTime(new Date(startMs), timeZone)}，可能已错过`,
        );
      }
      return {
        id: original?.id ?? randomUUID(),
        nodeId: simItem.node.id,
        node: simItem.node,
        dayIndex,
        sequenceOrder: lockedPlanned.length + index + 1,
        arrivalTime: simItem.arrivalTime,
        departureTime: simItem.departureTime,
        transitMode: simItem.leg.mode,
        transitDurationMin: simItem.leg.durationMin,
        transitDistanceMeters: simItem.leg.distanceMeters,
        riskWarning: warnings.length > 0 ? warnings.join("；") : null,
        aiExplanation: isAnchor
          ? (original?.aiExplanation ??
            `固定锚点（${CATEGORY_LABEL[simItem.node.category] ?? simItem.node.category}）：时间窗在动态重排中保持不变。`)
          : `动态重排（${scenarioLabel}）：以 ${formatLocalTime(effectiveNow, timeZone)} 为当前起点，重新优化当天剩余 ${orderedRemaining.length} 个可调整节点；${describeOpening(simItem.node, context.date, timeZone)}`,
      };
    },
  );

  // 重排后仍赶不上晚间固定锚点：给出红色预警 + 明确的「删哪个节点」建议
  futurePlanned.forEach((anchorItem, index) => {
    const node = anchorItem.node;
    if (node.nodeType !== "FIXED_ANCHOR" || !node.fixedStartTime) return;
    const simulationLate = anchorLateById.get(node.id) ?? 0;
    const overdueStart = Math.max(
      0,
      Math.ceil((startMs - node.fixedStartTime.getTime()) / 60_000),
    );
    const lateMinutes = Math.max(simulationLate, overdueStart);
    if (lateMinutes <= 0) return;
    const candidates = futurePlanned
      .slice(0, index)
      .filter((entry) => entry.node.nodeType !== "FIXED_ANCHOR");
    const suggestion =
      candidates.length > 0
        ? [...candidates].sort(
            (a, b) =>
              b.node.estimatedDurationMin - a.node.estimatedDurationMin ||
              a.departureTime.getTime() - b.departureTime.getTime(),
          )[0]
        : null;
    const advice = suggestion
      ? `建议直接删除「${suggestion.node.name}」节点（可节省约 ${suggestion.node.estimatedDurationMin} 分钟），即可准时抵达。`
      : "建议改乘打车或压缩前序节点停留时间。";
    const text = `🚨 无法准时赶上 ${formatLocalTime(node.fixedStartTime, timeZone)} 的固定锚点「${node.name}」：预计迟到 ${lateMinutes} 分钟。${advice}`;
    anchorItem.riskWarning = anchorItem.riskWarning
      ? `${anchorItem.riskWarning}；${text}`
      : text;
  });

  const plannedItems = [...lockedPlanned, ...futurePlanned];
  const warnings = plannedItems
    .filter((item) => item.riskWarning)
    .map(
      (item) =>
        `Day ${dayIndex} · ${item.node.name}：${item.riskWarning}`,
    );

  const rows: Prisma.ItineraryItemCreateManyInput[] = plannedItems.map(
    (item) => ({
      id: item.id,
      tripId,
      nodeId: item.nodeId,
      dayIndex: item.dayIndex,
      sequenceOrder: item.sequenceOrder,
      arrivalTime: item.arrivalTime,
      departureTime: item.departureTime,
      transitMode: item.transitMode,
      transitDurationMin: item.transitDurationMin,
      transitDistanceMeters: item.transitDistanceMeters,
      riskWarning: item.riskWarning,
      aiExplanation: item.aiExplanation,
    }),
  );

  await prisma.$transaction(async (tx) => {
    if (addedNode) {
      await tx.tripNode.create({
        data: {
          id: addedNode.id,
          tripId,
          name: addedNode.name,
          category: addedNode.category,
          nodeType: addedNode.nodeType,
          address: addedNode.address,
          lat: addedNode.lat,
          lng: addedNode.lng,
          fixedStartTime: null,
          fixedEndTime: null,
          estimatedDurationMin: addedNode.estimatedDurationMin,
          bufferMin: addedNode.bufferMin,
          status: "PENDING",
          prevNodeConstraintId: null,
        },
      });
    }
    if (removedNodes.length > 0) {
      await tx.tripNode.updateMany({
        where: { tripId, id: { in: removedNodes.map((node) => node.id) } },
        data: { status: "SKIPPED" },
      });
    }
    await tx.itineraryItem.deleteMany({ where: { tripId, dayIndex } });
    if (rows.length > 0) {
      await tx.itineraryItem.createMany({ data: rows });
    }
  });

  const message =
    input.scenario === "DELAY"
      ? `已将当天剩余行程整体顺延 ${input.delayMinutes} 分钟并重新计算`
      : input.scenario === "REMOVE"
        ? `已剔除「${removedNodes[0]?.name ?? "节点"}」${
            removedNodes.length > 1 ? ` 等 ${removedNodes.length} 个节点` : ""
          }并重排当天剩余行程${
            addedNode
              ? `，已从周边补充「${addedNode.name}」`
              : supplementMissing
                ? "，周边暂未找到同类备选店"
                : ""
          }`
        : input.scenario === "ADD"
          ? `已加入「${addedNode?.name ?? "新地点"}」并重排当天剩余行程`
          : `已精简 ${removedNodes.length} 个剩余节点并重排`;

  return {
    tripId,
    dayIndex,
    day: {
      dayIndex,
      date: context.date.toISOString(),
      items: plannedItems,
    },
    lockedCount: locked.length,
    removedNodes: removedNodes.map((node) => ({
      id: node.id,
      name: node.name,
    })),
    addedNode: addedNode
      ? { id: addedNode.id, name: addedNode.name }
      : null,
    warnings,
    message,
  };
}
