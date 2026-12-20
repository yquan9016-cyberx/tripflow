import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  insertNodeIntoSchedule,
  removeNodeFromItinerary,
  rescheduleItinerary,
  RouteEngineError,
} from "@/src/services/routeEngine";
import { tripTimeZone } from "@/src/lib/trips";
import { zonedDateKey, zonedDayNumber, zonedParts } from "@/src/lib/timezone";

type Body = Record<string, unknown>;

/** 按目的地时区格式化的日期时间标签 */
function localLabel(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export async function PATCH(
  request: Request,
  { params }: { params: { id: string; nodeId: string } },
) {
  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body) {
    return NextResponse.json({ error: "请求体必须是合法的 JSON" }, { status: 400 });
  }

  const trip = await prisma.trip.findUnique({
    where: { id: params.id },
    include: { nodes: true },
  });
  if (!trip) {
    return NextResponse.json({ error: "旅行不存在" }, { status: 404 });
  }
  const timeZone = tripTimeZone(trip);
  const node = trip.nodes.find((item) => item.id === params.nodeId);
  if (!node) {
    return NextResponse.json({ error: "节点不属于该旅行" }, { status: 404 });
  }

  const data: Prisma.TripNodeUpdateInput = {};

  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return NextResponse.json({ error: "name 不能为空" }, { status: 400 });
    }
    if (body.name.trim().length > 80) {
      return NextResponse.json({ error: "name 不能超过 80 个字符" }, { status: 400 });
    }
    const nextName = body.name.trim();
    data.name = nextName;
    // 地点改名后清空旧封面图，让前端按新地点自动重新取图（显式传 imageUrl 时以其为准）
    if (nextName !== node.name && body.imageUrl === undefined) {
      data.imageUrl = null;
    }
  }

  if (body.address !== undefined) {
    if (body.address !== null && typeof body.address !== "string") {
      return NextResponse.json(
        { error: "address 必须是字符串或 null" },
        { status: 400 },
      );
    }
    data.address =
      typeof body.address === "string" && body.address.trim()
        ? body.address.trim()
        : null;
  }

  if (body.imageUrl !== undefined) {
    if (body.imageUrl !== null && typeof body.imageUrl !== "string") {
      return NextResponse.json(
        { error: "imageUrl 必须是字符串或 null" },
        { status: 400 },
      );
    }
    const url = typeof body.imageUrl === "string" ? body.imageUrl.trim() : "";
    if (url && !/^https?:\/\//i.test(url)) {
      return NextResponse.json(
        { error: "imageUrl 需以 http(s):// 开头" },
        { status: 400 },
      );
    }
    if (url.length > 2000) {
      return NextResponse.json(
        { error: "imageUrl 不能超过 2000 个字符" },
        { status: 400 },
      );
    }
    data.imageUrl = url || null;
  }

  if (body.estimatedDurationMin !== undefined) {
    const duration = body.estimatedDurationMin;
    if (
      typeof duration !== "number" ||
      !Number.isInteger(duration) ||
      duration < 5 ||
      duration > 720
    ) {
      return NextResponse.json(
        { error: "estimatedDurationMin 需为 5-720 的整数" },
        { status: 400 },
      );
    }
    data.estimatedDurationMin = duration;
  }

  if (body.status !== undefined) {
    if (
      typeof body.status !== "string" ||
      !["PENDING", "COMPLETED", "SKIPPED"].includes(body.status)
    ) {
      return NextResponse.json(
        { error: "status 必须是 PENDING / COMPLETED / SKIPPED" },
        { status: 400 },
      );
    }
    data.status = body.status;
  }

  if (
    body.fixedStartTime !== undefined ||
    body.fixedEndTime !== undefined
  ) {
    if (node.nodeType !== "FIXED_ANCHOR") {
      return NextResponse.json(
        { error: "只有固定锚点可以修改固定时间" },
        { status: 400 },
      );
    }
    if (
      body.fixedStartTime === undefined ||
      body.fixedEndTime === undefined
    ) {
      return NextResponse.json(
        { error: "fixedStartTime 与 fixedEndTime 需同时提供" },
        { status: 400 },
      );
    }
    const start = new Date(String(body.fixedStartTime));
    const end = new Date(String(body.fixedEndTime));
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return NextResponse.json(
        { error: "固定时间不是合法日期" },
        { status: 400 },
      );
    }
    if (end.getTime() <= start.getTime()) {
      return NextResponse.json(
        { error: "结束时间必须晚于开始时间" },
        { status: 400 },
      );
    }
    if (
      zonedDayNumber(start, timeZone) <
        zonedDayNumber(trip.startDate, timeZone) ||
      zonedDayNumber(start, timeZone) > zonedDayNumber(trip.endDate, timeZone)
    ) {
      return NextResponse.json(
        {
          error: `固定锚点时间 ${localLabel(start, timeZone)} 超出旅行日期范围（${localLabel(trip.startDate, timeZone)} ~ ${localLabel(trip.endDate, timeZone)}，当地时间）`,
        },
        { status: 400 },
      );
    }
    data.fixedStartTime = start;
    data.fixedEndTime = end;
  }

  const hasLat = body.lat !== undefined;
  const hasLng = body.lng !== undefined;
  if (hasLat !== hasLng) {
    return NextResponse.json(
      { error: "lat 与 lng 需同时提供" },
      { status: 400 },
    );
  }
  if (hasLat && hasLng) {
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
    data.lat = lat;
    data.lng = lng;
  }

  if (body.placeId !== undefined) {
    if (body.placeId !== null && typeof body.placeId !== "string") {
      return NextResponse.json(
        { error: "placeId 必须是字符串或 null" },
        { status: 400 },
      );
    }
    data.placeId =
      typeof body.placeId === "string" && body.placeId.trim()
        ? body.placeId.trim()
        : null;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "没有需要更新的字段" }, { status: 400 });
  }

  const previousStart = node.fixedStartTime;
  await prisma.tripNode.update({ where: { id: node.id }, data });

  // 同步重算行程：保持现有顺序，重新推演时间轴、交通耗时与缓冲预警
  let days = null;
  let warnings: string[] = [];
  try {
    const newStart =
      data.fixedStartTime instanceof Date
        ? data.fixedStartTime
        : previousStart;
    const fixedDayChanged =
      node.nodeType === "FIXED_ANCHOR" &&
      previousStart !== null &&
      newStart !== null &&
      zonedDateKey(previousStart, timeZone) !==
      zonedDateKey(newStart, timeZone);

    if (fixedDayChanged) {
      // 锚点换天：先移出旧日期，再按新的固定时间重新插回行程
      await prisma.itineraryItem.deleteMany({
        where: { tripId: params.id, nodeId: node.id },
      });
      const result = await insertNodeIntoSchedule(params.id, node.id);
      days = result.days;
      warnings = result.warnings;
    } else {
      const items = await prisma.itineraryItem.findMany({
        where: { tripId: params.id },
        orderBy: [{ dayIndex: "asc" }, { sequenceOrder: "asc" }],
      });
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
    }
  } catch (error) {
    if (error instanceof RouteEngineError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("[nodes:update] reschedule failed", error);
    return NextResponse.json(
      { error: "节点已保存，但重新计算行程失败" },
      { status: 500 },
    );
  }

  const updated = await prisma.tripNode.findUnique({ where: { id: node.id } });
  return NextResponse.json({ node: updated, days, warnings });
}

export async function DELETE(
  _request: Request,
  { params }: { params: { id: string; nodeId: string } },
) {
  try {
    const result = await removeNodeFromItinerary(params.id, params.nodeId);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof RouteEngineError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("[nodes:delete] failed", error);
    return NextResponse.json(
      { error: "删除节点时发生服务器内部错误" },
      { status: 500 },
    );
  }
}
