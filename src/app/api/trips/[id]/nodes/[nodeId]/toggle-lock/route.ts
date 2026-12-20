import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  rescheduleItinerary,
  RouteEngineError,
} from "@/src/services/routeEngine";

/**
 * 一键切换节点锁定状态：
 * - ADJUSTABLE → FIXED_ANCHOR：把当前排期时间固化为固定时间窗；
 * - FIXED_ANCHOR → ADJUSTABLE：清空固定时间，恢复算法调度自由。
 */
export async function PATCH(
  _request: Request,
  { params }: { params: { id: string; nodeId: string } },
) {
  try {
    const trip = await prisma.trip.findUnique({ where: { id: params.id } });
    if (!trip) {
      return NextResponse.json({ error: "行程不存在" }, { status: 404 });
    }

    const node = await prisma.tripNode.findUnique({
      where: { id: params.nodeId },
    });
    if (!node || node.tripId !== params.id) {
      return NextResponse.json({ error: "节点不存在" }, { status: 404 });
    }

    const item = await prisma.itineraryItem.findFirst({
      where: { tripId: params.id, nodeId: node.id },
    });
    if (!item) {
      return NextResponse.json(
        { error: "该节点尚未排入行程，无法切换锁定状态" },
        { status: 400 },
      );
    }

    const locking = node.nodeType !== "FIXED_ANCHOR";
    let fixedStartTime: Date | null = null;
    let fixedEndTime: Date | null = null;

    if (locking) {
      fixedStartTime = item.arrivalTime;
      fixedEndTime = item.departureTime;
      if (fixedEndTime.getTime() <= fixedStartTime.getTime()) {
        fixedEndTime = new Date(
          fixedStartTime.getTime() + node.estimatedDurationMin * 60_000,
        );
      }
      if (
        fixedStartTime.getTime() < trip.startDate.getTime() ||
        fixedStartTime.getTime() > trip.endDate.getTime()
      ) {
        return NextResponse.json(
          { error: "当前排期时间超出旅行日期范围，无法锁定为锚点" },
          { status: 400 },
        );
      }
    }

    await prisma.tripNode.update({
      where: { id: node.id },
      data: {
        nodeType: locking ? "FIXED_ANCHOR" : "ADJUSTABLE",
        fixedStartTime,
        fixedEndTime,
      },
    });

    // 立即按最新 nodeType 重算行程；失败则回滚，避免状态与时间轴不一致
    let days = null;
    let warnings: string[] = [];
    try {
      const items = await prisma.itineraryItem.findMany({
        where: { tripId: params.id },
        orderBy: [{ dayIndex: "asc" }, { sequenceOrder: "asc" }],
      });
      if (items.length > 0) {
        const result = await rescheduleItinerary(
          params.id,
          items.map((entry) => ({
            id: entry.id,
            dayIndex: entry.dayIndex,
            sequenceOrder: entry.sequenceOrder,
          })),
        );
        days = result.days;
        warnings = result.warnings;
      }
    } catch (error) {
      await prisma.tripNode.update({
        where: { id: node.id },
        data: {
          nodeType: node.nodeType,
          fixedStartTime: node.fixedStartTime,
          fixedEndTime: node.fixedEndTime,
        },
      });
      throw error;
    }

    return NextResponse.json({
      nodeType: locking ? "FIXED_ANCHOR" : "ADJUSTABLE",
      days,
      warnings,
      message: locking
        ? "已锁定为固定锚点，后续自动重排或动态调整时将严格保留此时间点"
        : "已取消锁定，该地点现在可自由拖动或参与智能重排",
    });
  } catch (error) {
    if (error instanceof RouteEngineError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("[nodes:toggle-lock] failed", error);
    return NextResponse.json(
      { error: "切换锁定状态时发生服务器内部错误" },
      { status: 500 },
    );
  }
}
