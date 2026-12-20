import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  isValidOriginType,
  normalizeStartTime,
} from "@/src/services/dailyOrigin";
import {
  rescheduleItinerary,
  RouteEngineError,
} from "@/src/services/routeEngine";

/** 每日出发点：新增 / 更换起点 / 修改出发时间，并立即重算当天时间轴 */
export async function POST(
  request: Request,
  { params }: { params: { id: string } },
) {
  const trip = await prisma.trip.findUnique({
    where: { id: params.id },
    select: { id: true },
  });
  if (!trip) {
    return NextResponse.json({ error: "旅行不存在" }, { status: 404 });
  }

  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) {
    return NextResponse.json(
      { error: "请求体必须是合法的 JSON" },
      { status: 400 },
    );
  }

  const dayIndex = body.dayIndex;
  if (typeof dayIndex !== "number" || !Number.isInteger(dayIndex)) {
    return NextResponse.json(
      { error: "dayIndex 必须是整数" },
      { status: 400 },
    );
  }

  const originName =
    typeof body.originName === "string" ? body.originName.trim() : "";
  if (!originName) {
    return NextResponse.json({ error: "originName 不能为空" }, { status: 400 });
  }

  const originType = typeof body.originType === "string" ? body.originType : "";
  if (!isValidOriginType(originType)) {
    return NextResponse.json(
      { error: "originType 必须是 AIRPORT / HOTEL / CUSTOM" },
      { status: 400 },
    );
  }

  const lat = body.lat;
  const lng = body.lng;
  if (
    typeof lat !== "number" ||
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    typeof lng !== "number" ||
    !Number.isFinite(lng) ||
    lng < -180 ||
    lng > 180
  ) {
    return NextResponse.json({ error: "坐标不合法" }, { status: 400 });
  }

  const startTime = normalizeStartTime(
    typeof body.startTime === "string" ? body.startTime : "",
  );
  if (!startTime) {
    return NextResponse.json(
      { error: "startTime 必须是 HH:mm 格式" },
      { status: 400 },
    );
  }

  try {
    const origin = await prisma.dailyOrigin.upsert({
      where: { tripId_dayIndex: { tripId: params.id, dayIndex } },
      create: {
        tripId: params.id,
        dayIndex,
        originName,
        originType,
        lat,
        lng,
        startTime,
      },
      update: { originName, originType, lat, lng, startTime },
    });

    const items = await prisma.itineraryItem.findMany({
      where: { tripId: params.id },
      orderBy: [{ dayIndex: "asc" }, { sequenceOrder: "asc" }],
    });
    let days = null;
    let warnings: string[] = [];
    if (items.length > 0) {
      const result = await rescheduleItinerary(
        params.id,
        items.map((item) => ({
          id: item.id,
          dayIndex: item.dayIndex,
          sequenceOrder: item.sequenceOrder,
        })),
      );
      days = result.days;
      warnings = result.warnings;
    }

    return NextResponse.json({
      origin,
      days,
      warnings,
      message: `Day ${dayIndex} 出发点已更新为「${originName}」${startTime} 出发，时间轴已重算`,
    });
  } catch (error) {
    if (error instanceof RouteEngineError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("[origins] failed", error);
    return NextResponse.json(
      { error: "更新出发点时发生服务器内部错误" },
      { status: 500 },
    );
  }
}
