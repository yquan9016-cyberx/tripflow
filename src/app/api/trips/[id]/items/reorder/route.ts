import { NextResponse } from "next/server";

import {
  rescheduleItinerary,
  RouteEngineError,
  type ReorderMove,
} from "@/src/services/routeEngine";

export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
) {
  const body = (await request.json().catch(() => null)) as {
    items?: unknown;
  } | null;
  if (!body || !Array.isArray(body.items)) {
    return NextResponse.json(
      { error: "请求体需包含 items 数组" },
      { status: 400 },
    );
  }

  const moves: ReorderMove[] = [];
  for (const raw of body.items) {
    if (!raw || typeof raw !== "object") {
      return NextResponse.json(
        { error: "items 元素格式不正确" },
        { status: 400 },
      );
    }
    const item = raw as Record<string, unknown>;
    if (
      typeof item.id !== "string" ||
      typeof item.dayIndex !== "number" ||
      typeof item.sequenceOrder !== "number"
    ) {
      return NextResponse.json(
        { error: "items 元素需包含 id / dayIndex / sequenceOrder" },
        { status: 400 },
      );
    }
    moves.push({
      id: item.id,
      dayIndex: item.dayIndex,
      sequenceOrder: item.sequenceOrder,
    });
  }

  try {
    const result = await rescheduleItinerary(params.id, moves);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof RouteEngineError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("[reorder] unexpected error", error);
    return NextResponse.json(
      { error: "重排行程时发生服务器内部错误" },
      { status: 500 },
    );
  }
}
