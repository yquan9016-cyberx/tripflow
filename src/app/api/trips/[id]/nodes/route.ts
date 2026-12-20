import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  NODE_CATEGORIES,
  normalizeCategory,
  toDbCategory,
} from "@/src/lib/categories";
import {
  insertNodeIntoSchedule,
  RouteEngineError,
} from "@/src/services/routeEngine";
import { tripTimeZone } from "@/src/lib/trips";
import { zonedDayNumber, zonedParts } from "@/src/lib/timezone";

const NODE_TYPE_VALUES = ["FIXED_ANCHOR", "ADJUSTABLE"] as const;
const WEEKDAY_KEYS = new Set([
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
]);

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 按目的地时区格式化的日期时间标签 */
function localLabel(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

function isOpeningHours(value: unknown): value is Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(
    ([key, ranges]) =>
      WEEKDAY_KEYS.has(key) &&
      Array.isArray(ranges) &&
      ranges.every((range) => typeof range === "string"),
  );
}

export async function POST(
  request: Request,
  { params }: { params: { id: string } },
) {
  const trip = await prisma.trip.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      destination: true,
      startDate: true,
      endDate: true,
      centerLat: true,
      centerLng: true,
    },
  });
  if (!trip) {
    return NextResponse.json({ error: "旅行不存在" }, { status: 404 });
  }
  const timeZone = tripTimeZone(trip);

  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) return badRequest("请求体必须是合法的 JSON");

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return badRequest("name 不能为空");

  const rawCategory = typeof body.category === "string" ? body.category : "";
  const categoryKey = normalizeCategory(rawCategory);
  if (!categoryKey) {
    return badRequest(`category 必须是 ${NODE_CATEGORIES.join(" / ")}`);
  }
  const category = toDbCategory(categoryKey);

  const nodeType = typeof body.nodeType === "string" ? body.nodeType : "";
  if (!NODE_TYPE_VALUES.includes(nodeType as (typeof NODE_TYPE_VALUES)[number])) {
    return badRequest(`nodeType 必须是 ${NODE_TYPE_VALUES.join(" / ")}`);
  }

  if (
    typeof body.lat !== "number" ||
    !Number.isFinite(body.lat) ||
    body.lat < -90 ||
    body.lat > 90
  ) {
    return badRequest("lat 必须是 -90 到 90 之间的数字");
  }
  if (
    typeof body.lng !== "number" ||
    !Number.isFinite(body.lng) ||
    body.lng < -180 ||
    body.lng > 180
  ) {
    return badRequest("lng 必须是 -180 到 180 之间的数字");
  }

  const estimatedDurationMin =
    body.estimatedDurationMin === undefined
      ? 60
      : body.estimatedDurationMin;
  if (
    typeof estimatedDurationMin !== "number" ||
    !Number.isInteger(estimatedDurationMin) ||
    estimatedDurationMin <= 0 ||
    estimatedDurationMin > 1440
  ) {
    return badRequest("estimatedDurationMin 必须是 1-1440 的整数");
  }

  const bufferMin = body.bufferMin === undefined ? 15 : body.bufferMin;
  if (
    typeof bufferMin !== "number" ||
    !Number.isInteger(bufferMin) ||
    bufferMin < 0 ||
    bufferMin > 120
  ) {
    return badRequest("bufferMin 必须是 0-120 的整数");
  }

  let fixedStartTime: Date | null = null;
  let fixedEndTime: Date | null = null;
  if (body.fixedStartTime !== undefined && body.fixedStartTime !== null) {
    fixedStartTime = parseDate(body.fixedStartTime);
    if (!fixedStartTime) return badRequest("fixedStartTime 不是合法日期");
  }
  if (body.fixedEndTime !== undefined && body.fixedEndTime !== null) {
    fixedEndTime = parseDate(body.fixedEndTime);
    if (!fixedEndTime) return badRequest("fixedEndTime 不是合法日期");
  }

  if (nodeType === "FIXED_ANCHOR") {
    if (!fixedStartTime || !fixedEndTime) {
      return badRequest("固定锚点必须提供 fixedStartTime 与 fixedEndTime");
    }
    if (fixedEndTime.getTime() <= fixedStartTime.getTime()) {
      return badRequest("fixedEndTime 必须晚于 fixedStartTime");
    }
    // 按目的地时区的「当地日」比较，避免最后一天下午被误判为越界
    const anchorDay = zonedDayNumber(fixedStartTime, timeZone);
    const firstDay = zonedDayNumber(trip.startDate, timeZone);
    const lastDay = zonedDayNumber(trip.endDate, timeZone);
    if (anchorDay < firstDay || anchorDay > lastDay) {
      return badRequest(
        `固定锚点时间 ${localLabel(fixedStartTime, timeZone)} 超出旅行日期范围（${localLabel(trip.startDate, timeZone)} ~ ${localLabel(trip.endDate, timeZone)}，当地时间），请检查日期是否选错`,
      );
    }
  } else if (
    fixedStartTime &&
    fixedEndTime &&
    fixedEndTime.getTime() <= fixedStartTime.getTime()
  ) {
    return badRequest("fixedEndTime 必须晚于 fixedStartTime");
  }

  let openingHours: Prisma.InputJsonValue | undefined;
  if (body.openingHours !== undefined && body.openingHours !== null) {
    if (!isOpeningHours(body.openingHours)) {
      return badRequest(
        "openingHours 必须是 { mon: [\"09:00-18:00\"], tue: [] } 形式的对象",
      );
    }
    openingHours = body.openingHours;
  }

  let prevNodeConstraintId: string | null = null;
  if (
    body.prevNodeConstraintId !== undefined &&
    body.prevNodeConstraintId !== null
  ) {
    if (typeof body.prevNodeConstraintId !== "string") {
      return badRequest("prevNodeConstraintId 必须是字符串");
    }
    const prevNode = await prisma.tripNode.findFirst({
      where: { id: body.prevNodeConstraintId, tripId: params.id },
      select: { id: true },
    });
    if (!prevNode) {
      return badRequest("prevNodeConstraintId 对应的节点不属于该旅行");
    }
    prevNodeConstraintId = prevNode.id;
  }

  let afterNodeId: string | null = null;
  if (typeof body.afterNodeId === "string" && body.afterNodeId.trim()) {
    const anchor = await prisma.tripNode.findFirst({
      where: { id: body.afterNodeId, tripId: params.id },
      select: { id: true },
    });
    if (!anchor) {
      return badRequest("afterNodeId 对应的节点不属于该旅行");
    }
    afterNodeId = anchor.id;
  }

  const node = await prisma.tripNode.create({
    data: {
      tripId: params.id,
      name,
      category,
      nodeType,
      address:
        typeof body.address === "string" && body.address.trim()
          ? body.address.trim()
          : null,
      lat: body.lat,
      lng: body.lng,
      placeId:
        typeof body.placeId === "string" && body.placeId.trim()
          ? body.placeId.trim()
          : null,
      fixedStartTime,
      fixedEndTime,
      estimatedDurationMin,
      openingHours,
      bufferMin,
      prevNodeConstraintId,
    },
  });

  const dayIndexRaw = body.dayIndex;
  let requestedDay: number | "AUTO" | null = null;
  if (dayIndexRaw === "AUTO") {
    requestedDay = "AUTO";
  } else if (typeof dayIndexRaw === "number") {
    requestedDay = dayIndexRaw;
  } else if (dayIndexRaw !== undefined && dayIndexRaw !== null) {
    return badRequest('dayIndex 需为数字或 "AUTO"');
  }

  const itemCount = await prisma.itineraryItem.count({
    where: { tripId: params.id },
  });
  if (itemCount === 0) {
    return NextResponse.json({ node }, { status: 201 });
  }

  try {
    const schedule = await insertNodeIntoSchedule(
      params.id,
      node.id,
      requestedDay,
      afterNodeId,
    );
    return NextResponse.json(
      {
        node,
        days: schedule.days,
        warnings: schedule.warnings,
        dayIndex: schedule.dayIndex,
      },
      { status: 201 },
    );
  } catch (error) {
    await prisma.tripNode
      .delete({ where: { id: node.id } })
      .catch(() => undefined);
    if (error instanceof RouteEngineError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("[nodes:create] insert failed", error);
    return NextResponse.json(
      { error: "节点已创建，但插入行程失败" },
      { status: 500 },
    );
  }
}
