import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  inferCategory,
  normalizeCategory,
  toDbCategory,
} from "@/src/lib/categories";
import { buildDestinationLabel, splitDestination } from "@/src/lib/trips";
import {
  resolveTripTimezone,
  wallToUtc,
  zonedDateKey,
} from "@/src/lib/timezone";
import { resolveTripTitle } from "@/src/lib/smart-title";
import { DEFAULT_COVER_FOCUS } from "@/src/lib/cover-focus";
import { resolveAutoCover } from "@/src/services/cover";
import { geocodeNearby, type GeoPlace } from "@/src/services/geocode";
import { estimateLeg, type GeoPoint } from "@/src/services/routeEngine";
import { normalizeParsedTrip } from "@/src/services/textParser";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;
const PHOTO_BUDGET_MS = 25_000;

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

/** 日期键（YYYY-MM-DD）→ UTC 日历毫秒：只用于纯日历减法，与时区无关 */
function keyMs(key: string): number {
  return Date.parse(`${key.slice(0, 10)}T00:00:00.000Z`);
}

function diffDays(a: string, b: string): number {
  return Math.round((keyMs(a) - keyMs(b)) / DAY_MS);
}

function shiftKey(key: string, days: number): string {
  return new Date(keyMs(key) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 日期键 → 目的地时区的当天零点 */
function localMidnight(key: string, timeZone: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return wallToUtc(year, month, day, 0, 0, timeZone);
}

/** 当地墙面时钟 → UTC 瞬时（按目的地时区解释） */
function storedTime(
  dayKey: string,
  hhmm: string | null,
  timeZone: string,
): Date | null {
  if (!hhmm) return null;
  const [hour, minute] = hhmm.split(":").map(Number);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  const [year, month, day] = dayKey.split("-").map(Number);
  return wallToUtc(year, month, day, hour, minute, timeZone);
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 自动封面：统一走 src/services/cover，保证与「恢复自动匹配封面」得到同一张基准图。
 */

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) return badRequest("请求体必须是合法的 JSON");

  const parsed = normalizeParsedTrip(body.parsed);
  if (!parsed) return badRequest("解析结果为空，请重新识别或手动补充节点");

  const existingTripId =
    typeof body.tripId === "string" && body.tripId.trim()
      ? body.tripId.trim()
      : null;

  const existing = existingTripId
    ? await prisma.trip.findUnique({
        where: { id: existingTripId },
        select: {
          id: true,
          title: true,
          destination: true,
          startDate: true,
          endDate: true,
          centerLat: true,
          centerLng: true,
          transitPreference: true,
        },
      })
    : null;
  if (existingTripId && !existing) return badRequest("目标行程不存在");

  // 目的地与中心坐标
  let destination = parsed.destination;
  let center: GeoPoint | null = null;
  let resolved: GeoPlace | null = null;

  if (existing) {
    destination = existing.destination;
    if (
      typeof existing.centerLat === "number" &&
      typeof existing.centerLng === "number"
    ) {
      center = { lat: existing.centerLat, lng: existing.centerLng };
    }
  } else if (destination) {
    resolved = await geocodeNearby(destination).catch(() => null);
    if (resolved) {
      destination = buildDestinationLabel(resolved.name, resolved.country);
      center = { lat: resolved.lat, lng: resolved.lng };
    }
  }
  if (!destination) destination = "自定义行程";

  const transitPreference = existing?.transitPreference ?? parsed.transportPreference;

  // 目的地时区：已有行程沿用其目的地，新行程用地理编码后的城市/国家
  const destinationParts = splitDestination(destination);
  const timeZone = resolveTripTimezone(
    destinationParts.city,
    destinationParts.country,
    center,
  );

  const parsedDays = [...parsed.days].sort((a, b) => a.dayIndex - b.dayIndex);
  const lastParsedDate = parsedDays
    .map((day) => day.date)
    .filter((date): date is string => Boolean(date))
    .sort()
    .at(-1);

  // 统一用「日期键」做日历算术，避免跨时区时整体错一天
  const parsedStartKey = parsed.startDate ? parsed.startDate.slice(0, 10) : null;
  const startKey = existing
    ? zonedDateKey(existing.startDate, timeZone)
    : (parsedStartKey ?? shiftKey(zonedDateKey(new Date(), timeZone), 1));
  const spanDays = parsed.endDate
    ? diffDays(parsed.endDate, startKey) + 1
    : parsedDays.length;
  const endKey = existing
    ? zonedDateKey(existing.endDate, timeZone)
    : shiftKey(startKey, Math.max(parsedDays.length, spanDays, 1) - 1);

  const totalDays = diffDays(endKey, startKey) + 1;
  const existingDayCount = existing ? totalDays : 0;

  // 计算每个解析日对应的 dayIndex
  const dayMapping = parsedDays.map((day, index) => {
    if (day.date) {
      const diff = diffDays(day.date, startKey);
      if (diff >= 0) return diff + 1;
    }
    if (lastParsedDate && parsedStartKey) {
      const diff = diffDays(day.date ?? startKey, startKey);
      if (diff >= 0) return diff + 1;
    }
    return existingDayCount > 0
      ? existingDayCount + index + 1
      : index + 1;
  });

  const maxDayIndex = Math.max(
    ...dayMapping,
    existingDayCount,
    ...(existing ? [existingDayCount] : [1]),
  );
  const maxOriginDay = parsed.dailyOrigins.reduce(
    (max, origin) => Math.max(max, origin.dayIndex),
    0,
  );

  // 追加模式下超出现有日期范围则顺延结束日期
  let finalEndKey = endKey;
  if (existing && Math.max(maxDayIndex, maxOriginDay) > totalDays) {
    finalEndKey = shiftKey(startKey, Math.max(maxDayIndex, maxOriginDay) - 1);
  } else if (
    !existing &&
    Math.max(parsedDays.length, maxOriginDay) > totalDays
  ) {
    finalEndKey = shiftKey(
      startKey,
      Math.max(parsedDays.length, maxOriginDay) - 1,
    );
  }
  const startDate = localMidnight(startKey, timeZone);
  const endDate = localMidnight(finalEndKey, timeZone);
  const finalTotalDays = diffDays(finalEndKey, startKey) + 1;
  const origin = new URL(request.url).origin;
  const city = destination.split(/[,，]/)[0]?.trim() || destination;

  // 智能标题 + 地标封面：只在新建时计算（追加模式保持用户既有标题不变）
  const parsedNodeNames = parsedDays.flatMap((day) =>
    day.nodes.map((node) => node.name),
  );
  const attractionNames = parsedDays.flatMap((day) =>
    day.nodes.filter((node) => node.category === "ATTRACTION").map((node) => node.name),
  );
  const landmarkNames = (attractionNames.length > 0 ? attractionNames : parsedNodeNames).slice(0, 3);
  const smartTitle = resolveTripTitle({
    destination,
    days: Math.max(parsedDays.length, finalTotalDays),
    nodeNames: parsedNodeNames,
    rawTitle: parsed.title,
  });

  // 新建行程
  const autoCoverImage = existing
    ? null
    : await resolveAutoCover(origin, city, landmarkNames);
  const tripId = existing
    ? existing.id
    : (
        await prisma.trip.create({
          data: {
            title: smartTitle,
            destination,
            centerLat: center?.lat ?? null,
            centerLng: center?.lng ?? null,
            startDate,
            endDate,
            pacePreference: "BALANCED",
            transitPreference,
            coverImage: autoCoverImage,
            coverSource: "AUTO",
            coverFocus: DEFAULT_COVER_FOCUS,
            // 保留系统自动匹配的基准封面，用户换自定义封面后仍可一键恢复
            autoCoverImage,
            autoCoverFocus: DEFAULT_COVER_FOCUS,
          },
          select: { id: true },
        })
      ).id;

  if (existing) {
    await prisma.trip.update({
      where: { id: tripId },
      data: { endDate, centerLat: center?.lat ?? undefined, centerLng: center?.lng ?? undefined },
    });
  }

  // 追加模式：记录每天已有条目数，避免序列号冲突
  const existingCounts = new Map<number, number>();
  if (existing) {
    const groups = await prisma.itineraryItem.groupBy({
      by: ["dayIndex"],
      where: { tripId },
      _count: { _all: true },
    });
    for (const group of groups) {
      existingCounts.set(group.dayIndex, group._count._all);
    }
  }

  const flat = parsedDays.flatMap((day, dayIdx) =>
    day.nodes.map((node) => ({ node, dayIndex: dayMapping[dayIdx] })),
  );

  // 缺坐标的节点按「节点所属城市」补全坐标：多城市行程里优先用该节点的城市上下文，
  // 而不是死板沿用全文第一个主城市，避免同名地标 / 街道被搜偏。
  const primaryCity = splitDestination(destination).city || city;
  const cityCenters = new Map<string, { lat: number; lng: number } | null>();
  const resolveCityCenter = async (
    cityName: string,
  ): Promise<{ lat: number; lng: number } | null> => {
    const key = cityName.trim();
    if (!key) return null;
    if (cityCenters.has(key)) return cityCenters.get(key) ?? null;
    const place = await geocodeNearby(key).catch(() => null);
    const point = place ? { lat: place.lat, lng: place.lng } : null;
    cityCenters.set(key, point);
    return point;
  };

  const geocoded = await mapLimit(flat, 2, async (entry) => {
    if (entry.node.lat !== null && entry.node.lng !== null) {
      return {
        lat: entry.node.lat,
        lng: entry.node.lng,
        placeId: null as string | null,
        approximate: false,
      };
    }
    const nodeCity = entry.node.city?.trim() || null;
    const localCenter =
      nodeCity && nodeCity !== primaryCity
        ? ((await resolveCityCenter(nodeCity)) ?? center)
        : center;
    // 跨城交通节点（如「高铁 罗马 → 米兰」）没有具体地址时按出发城市中心定位，
    // 避免名称里的目的地车站被放到另一座城市，进而让当天行程排到交通之后。
    const isTransitLeg =
      !entry.node.address && /[→]|->|至|前往/.test(entry.node.name);
    // 出发城市的交通节点直接用城市中心坐标，保证「罗马 → 米兰」落在罗马车站一带
    if (isTransitLeg && localCenter) {
      return {
        lat: localCenter.lat,
        lng: localCenter.lng,
        placeId: null as string | null,
        approximate: false,
      };
    }
    const query = isTransitLeg
      ? nodeCity ?? entry.node.name
      : [entry.node.name, entry.node.address, nodeCity]
          .filter(Boolean)
          .join(" ");
    const place = await geocodeNearby(query, localCenter).catch(() => null);
    if (place) {
      center = center ?? { lat: place.lat, lng: place.lng };
      return {
        lat: place.lat,
        lng: place.lng,
        placeId: place.placeId ?? null,
        approximate: false,
      };
    }
    const base = localCenter ?? center ?? { lat: 0, lng: 0 };
    return {
      lat: Number((base.lat + 0.0015).toFixed(6)),
      lng: Number((base.lng + 0.0015).toFixed(6)),
      placeId: null as string | null,
      approximate: true,
    };
  });

  const createdNodes: { id: string; name: string; category: string; lat: number; lng: number }[] = [];
  let approximateCount = 0;

  for (let index = 0; index < flat.length; index += 1) {
    const entry = flat[index];
    const { node, dayIndex } = entry;
    const coords = geocoded[index];
    if (coords.approximate) approximateCount += 1;

    const dayKey = shiftKey(startKey, dayIndex - 1);
    const dayStartTime = localMidnight(dayKey, timeZone);
    const start = storedTime(dayKey, node.startTime, timeZone);
    const end =
      storedTime(dayKey, node.endTime, timeZone) ??
      (start ? new Date(start.getTime() + node.durationMinutes * 60_000) : null);
    const locked = node.isLocked && start !== null;

    const category = toDbCategory(
      normalizeCategory(node.category) ?? inferCategory(node.name),
    );

    const created = await prisma.tripNode.create({
      data: {
        tripId,
        name: node.name,
        category,
        nodeType: locked ? "FIXED_ANCHOR" : "ADJUSTABLE",
        address: node.address || null,
        lat: coords.lat,
        lng: coords.lng,
        placeId: coords.placeId ?? null,
        city: node.city?.trim() || null,
        transitionNote: node.transitionNote?.trim() || null,
        role: node.role ?? null,
        fixedStartTime: locked ? start : null,
        fixedEndTime: locked ? end : null,
        estimatedDurationMin: node.durationMinutes,
        bufferMin: 15,
        status: "PENDING",
      },
      select: { id: true, name: true, category: true, lat: true, lng: true },
    });
    createdNodes.push(created);

    const sequenceOrder = (existingCounts.get(dayIndex) ?? 0) + 1;
    existingCounts.set(dayIndex, sequenceOrder);

    // 交通段：与同一天上一个节点（或城市中心）估算
    const previous = flat
      .slice(0, index)
      .reverse()
      .find((item) => item.dayIndex === dayIndex);
    const previousPoint = (() => {
      if (!previous) return center;
      const previousIndex = flat.indexOf(previous);
      const coordsOfPrevious = geocoded[previousIndex];
      return coordsOfPrevious
        ? { lat: coordsOfPrevious.lat, lng: coordsOfPrevious.lng }
        : center;
    })();
    const leg = estimateLeg(
      previousPoint ?? { lat: coords.lat, lng: coords.lng },
      { lat: coords.lat, lng: coords.lng },
      transitPreference as "TRANSIT" | "WALK" | "TAXI",
    );

    await prisma.itineraryItem.create({
      data: {
        tripId,
        nodeId: created.id,
        dayIndex,
        sequenceOrder,
        arrivalTime: start ?? dayStartTime,
        departureTime: end ?? start ?? dayStartTime,
        transitMode: leg.mode,
        transitDurationMin: leg.durationMin,
        transitDistanceMeters: leg.distanceMeters,
        aiExplanation: node.reason || null,
      },
    });
  }

  // 跨天住宿：把酒店写为中途每天的默认出发点（坐标取酒店节点）
  let originCount = 0;
  if (parsed.dailyOrigins.length > 0) {
    const hotelNodes = await prisma.tripNode.findMany({
      where: { tripId, category: "HOTEL" },
      select: { name: true, lat: true, lng: true },
    });
    for (const origin of parsed.dailyOrigins) {
      if (origin.dayIndex < 1 || origin.dayIndex > finalTotalDays) continue;
      const matched =
        hotelNodes.find((node) => node.name === origin.name) ??
        hotelNodes.find(
          (node) =>
            node.name.includes(origin.name) || origin.name.includes(node.name),
        );
      const point = matched ?? center;
      if (!point) continue;
      await prisma.dailyOrigin.upsert({
        where: {
          tripId_dayIndex: { tripId, dayIndex: origin.dayIndex },
        },
        create: {
          tripId,
          dayIndex: origin.dayIndex,
          originName: origin.name,
          originType: origin.type,
          lat: point.lat,
          lng: point.lng,
          startTime: origin.startTime,
        },
        update: {},
      });
      originCount += 1;
    }
  }

  // 触发实景图检索（受时间预算限制，未完成的卡片会在页面上按需加载）
  let photoCount = 0;
  const deadline = Date.now() + PHOTO_BUDGET_MS;
  await mapLimit(createdNodes, 3, async (node) => {
    if (Date.now() > deadline) return;
    const params = new URLSearchParams({
      name: node.name,
      category: node.category,
      destination,
      lat: String(node.lat),
      lng: String(node.lng),
      nodeId: node.id,
    });
    try {
      const response = await fetch(
        `${origin}/api/places/photo?${params.toString()}`,
        { signal: AbortSignal.timeout(12_000) },
      );
      if (!response.ok) return;
      const json = (await response.json()) as {
        imageUrl?: string | null;
        source?: string;
      };
      if (json.imageUrl && json.source !== "fallback") photoCount += 1;
    } catch {
      // 图片失败不影响入库
    }
  });

  return NextResponse.json({
    tripId,
    destination,
    nodeCount: createdNodes.length,
    approximateCount,
    photoCount,
    originCount,
    mode: existing ? "append" : "create",
  });
}
