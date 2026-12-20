import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { DEFAULT_COVER_FOCUS } from "@/src/lib/cover-focus";
import { resolveTripTitle } from "@/src/lib/smart-title";
import {
  countTripDays,
  splitDestination,
  toDashboardTrip,
} from "@/src/lib/trips";
import {
  addZonedDays,
  parseTripCalendarDate,
  resolveTripTimezone,
  startOfZonedDay,
} from "@/src/lib/timezone";
import {
  findTripTemplate,
  templateDestination,
} from "@/src/lib/trip-templates";
import { generateItinerary } from "@/src/services/routeEngine";
import { geocodeNearby } from "@/src/services/geocode";
import { resolveAutoCover } from "@/src/services/cover";
import { googleMapsEnabled, googleTextSearch } from "@/src/lib/google-maps";

export const dynamic = "force-dynamic";

const PACE_VALUES = ["RELAXED", "BALANCED", "PACKED"] as const;
const TRANSIT_VALUES = ["TRANSIT", "WALK", "TAXI"] as const;

/** 模板克隆后的地点回填：并发数（Google Places 有 QPS 限制，3 路足够） */
const PLACE_BACKFILL_CONCURRENCY = 3;

/**
 * 模板节点只有内置坐标，没有 Google Place ID。
 * 这里用「节点名 + 城市」做带坐标偏置的文本检索，仅在命中位置与原坐标
 * 相距 800m 内时写入 placeId，避免张冠李戴；任何失败都静默跳过。
 */
async function backfillPlaceIds(
  tripId: string,
  nodes: { name: string; lat: number; lng: number }[],
  city: string,
): Promise<void> {
  if (!googleMapsEnabled() || nodes.length === 0) return;

  const queue = [...nodes];
  const matched: { name: string; lat: number; lng: number; placeId: string }[] =
    [];

  const worker = async () => {
    for (;;) {
      const node = queue.shift();
      if (!node) return;
      const hits = await googleTextSearch({
        query: city ? `${node.name} ${city}` : node.name,
        center: { lat: node.lat, lng: node.lng },
        radius: 1500,
        maxResults: 1,
        languageCode: "zh-CN",
      }).catch(() => []);
      const hit = hits[0];
      if (!hit) continue;
      // 经纬度 0.008 / 0.01 约等于 800m，超出则认为不是同一地点
      if (
        Math.abs(hit.lat - node.lat) > 0.008 ||
        Math.abs(hit.lng - node.lng) > 0.01
      ) {
        continue;
      }
      matched.push({ ...node, placeId: hit.placeId });
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(PLACE_BACKFILL_CONCURRENCY, nodes.length) },
      worker,
    ),
  );

  for (const item of matched) {
    await prisma.tripNode
      .updateMany({
        where: { tripId, name: item.name, lat: item.lat, lng: item.lng },
        data: { placeId: item.placeId },
      })
      .catch(() => undefined);
  }
}

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseCoordinate(value: unknown, limit: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (Math.abs(value) > limit) return null;
  return value;
}

/**
 * 自动封面：统一走 src/services/cover，保证与「恢复自动匹配封面」得到同一张基准图。
 */

/** 列表：主页旅程网格数据 */
export async function GET() {
  const trips = await prisma.trip.findMany({
    orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
    include: { nodes: { select: { status: true, lat: true, lng: true } } },
  });
  return NextResponse.json({ trips: trips.map(toDashboardTrip) });
}

/** 新建：支持空白行程创建与灵感模板一键克隆 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) return badRequest("请求体必须是合法的 JSON");

  const templateId =
    typeof body.templateId === "string" ? body.templateId.trim() : "";

  if (templateId) {
    const template = findTripTemplate(templateId);
    if (!template) return badRequest("灵感路线模板不存在");

    // 模板克隆：从明天开始，连续 days 天（按目的地时区的当地零点对齐）
    const templateDestinationLabel = templateDestination(template);
    const templateParts = splitDestination(templateDestinationLabel);
    const templateTimeZone = resolveTripTimezone(
      templateParts.city,
      templateParts.country,
      template.center,
    );
    const startDate = addZonedDays(new Date(), 1, templateTimeZone);
    const endDate = addZonedDays(
      startDate,
      template.days - 1,
      templateTimeZone,
    );

    const trip = await prisma.trip.create({
      data: {
        title: template.title,
        destination: templateDestination(template),
        centerLat: template.center.lat,
        centerLng: template.center.lng,
        startDate,
        endDate,
        pacePreference: template.pacePreference,
        transitPreference: template.transitPreference,
        // 模板自带策展封面，直接作为克隆后的默认封面
        coverImage: template.image,
        coverSource: "AUTO",
        coverFocus: DEFAULT_COVER_FOCUS,
        autoCoverImage: template.image,
        autoCoverFocus: DEFAULT_COVER_FOCUS,
        nodes: {
          create: template.nodes.map((node) => ({
            name: node.name,
            category: node.category,
            nodeType: "ADJUSTABLE",
            address: node.address,
            lat: node.lat,
            lng: node.lng,
            estimatedDurationMin: node.estimatedDurationMin,
            openingHours: node.openingHours ?? undefined,
            bufferMin: 15,
          })),
        },
      },
      include: { nodes: { select: { status: true, lat: true, lng: true } } },
    });

    // 克隆后立即按 Route Engine 生成可编辑行程；失败也不影响副本本身
    await generateItinerary(trip.id).catch(() => undefined);

    // 回填 Google Place ID：模板节点直接显示「真实坐标」，失败不影响克隆结果
    await backfillPlaceIds(
      trip.id,
      template.nodes,
      templateParts.city,
    ).catch(() => undefined);

    return NextResponse.json({ trip: toDashboardTrip(trip) }, { status: 201 });
  }

  const destination =
    typeof body.destination === "string" ? body.destination.trim() : "";
  if (!destination) return badRequest("destination 不能为空");

  const rawStart = parseDate(body.startDate);
  const rawEnd = parseDate(body.endDate);
  if (!rawStart) return badRequest("startDate 不是合法日期");
  if (!rawEnd) return badRequest("endDate 不是合法日期");
  if (rawEnd.getTime() < rawStart.getTime()) {
    return badRequest("endDate 不能早于 startDate");
  }

  // 目的地时区：先按「城市, 国家」解析，坐标作为兜底
  const destinationParts = splitDestination(destination);
  const centerGuessLat = parseCoordinate(body.centerLat, 90);
  const centerGuessLng = parseCoordinate(body.centerLng, 180);
  const timeZone = resolveTripTimezone(
    destinationParts.city,
    destinationParts.country,
    centerGuessLat !== null && centerGuessLng !== null
      ? { lat: centerGuessLat, lng: centerGuessLng }
      : null,
  );
  // 旅行日期按当地零点存储，避免西半球时区整体错一天
  const startDate =
    typeof body.startDate === "string"
      ? (parseTripCalendarDate(body.startDate, timeZone) ?? rawStart)
      : startOfZonedDay(rawStart, timeZone);
  const endDate =
    typeof body.endDate === "string"
      ? (parseTripCalendarDate(body.endDate, timeZone) ?? rawEnd)
      : startOfZonedDay(rawEnd, timeZone);

  const totalDays = countTripDays(startDate, endDate, timeZone);
  const city = destinationParts.city;

  const rawTitle = typeof body.title === "string" ? body.title.trim() : "";
  if (rawTitle.length > 80) return badRequest("title 不能超过 80 个字符");
  // 智能标题：原文标题有辨识度则润色保留，否则按「城市 + 天数 + 特征」生成
  const title = resolveTripTitle({
    destination,
    days: totalDays,
    rawTitle,
  });

  const pacePreference =
    typeof body.pacePreference === "string" ? body.pacePreference : "BALANCED";
  if (!PACE_VALUES.includes(pacePreference as (typeof PACE_VALUES)[number])) {
    return badRequest(`pacePreference 必须是 ${PACE_VALUES.join(" / ")}`);
  }

  const transitPreference =
    typeof body.transitPreference === "string"
      ? body.transitPreference
      : "TRANSIT";
  if (
    !TRANSIT_VALUES.includes(
      transitPreference as (typeof TRANSIT_VALUES)[number],
    )
  ) {
    return badRequest(`transitPreference 必须是 ${TRANSIT_VALUES.join(" / ")}`);
  }

  const centerLat = parseCoordinate(body.centerLat, 90);
  const centerLng = parseCoordinate(body.centerLng, 180);
  const center =
    centerLat !== null && centerLng !== null
      ? { lat: centerLat, lng: centerLng }
      : null;

  const arrivalName =
    typeof body.arrivalName === "string" ? body.arrivalName.trim() : "";
  const hotelName =
    typeof body.hotelName === "string" ? body.hotelName.trim() : "";

  // 可选：解析首日抵达机场/车站与入住酒店，写入每日出发点
  const [arrivalPlace, hotelPlace] = await Promise.all([
    arrivalName ? geocodeNearby(arrivalName, center) : Promise.resolve(null),
    hotelName ? geocodeNearby(hotelName, center) : Promise.resolve(null),
  ]);

  const originRows: {
    dayIndex: number;
    originName: string;
    originType: string;
    lat: number;
    lng: number;
    startTime: string;
  }[] = [];

  if (arrivalName && (arrivalPlace || center)) {
    originRows.push({
      dayIndex: 1,
      originName: arrivalName,
      originType: "AIRPORT",
      lat: arrivalPlace?.lat ?? center!.lat,
      lng: arrivalPlace?.lng ?? center!.lng,
      startTime: "10:00",
    });
  }

  if (hotelName && (hotelPlace || center)) {
    const startDay = originRows.length > 0 ? 2 : 1;
    for (let dayIndex = startDay; dayIndex <= totalDays; dayIndex += 1) {
      originRows.push({
        dayIndex,
        originName: hotelName,
        originType: "HOTEL",
        lat: hotelPlace?.lat ?? center!.lat,
        lng: hotelPlace?.lng ?? center!.lng,
        startTime: dayIndex === 1 ? "10:00" : "09:30",
      });
    }
  }

  const autoCoverImage = await resolveAutoCover(
    new URL(request.url).origin,
    city,
    [arrivalName, hotelName].filter(Boolean),
  );
  const trip = await prisma.trip.create({
    data: {
      title,
      destination,
      centerLat: center?.lat ?? null,
      centerLng: center?.lng ?? null,
      startDate,
      endDate,
      pacePreference,
      transitPreference,
      coverImage: autoCoverImage,
      coverSource: "AUTO",
      coverFocus: DEFAULT_COVER_FOCUS,
      autoCoverImage,
      autoCoverFocus: DEFAULT_COVER_FOCUS,
      dailyOrigins:
        originRows.length > 0 ? { create: originRows } : undefined,
    },
    include: { nodes: { select: { status: true, lat: true, lng: true } } },
  });

  return NextResponse.json({ trip: toDashboardTrip(trip) }, { status: 201 });
}
