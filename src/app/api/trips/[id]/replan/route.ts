import { NextResponse } from "next/server";

import {
  replanDay,
  RouteEngineError,
  type ReplanAddNodeInput,
  type ReplanInput,
  type ReplanScenario,
} from "@/src/services/routeEngine";

const SCENARIOS: ReplanScenario[] = ["DELAY", "REMOVE", "ADD", "SIMPLIFY"];

export async function POST(
  request: Request,
  { params }: { params: { id: string } },
) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) {
    return NextResponse.json({ error: "请求体必须是合法的 JSON" }, { status: 400 });
  }

  const scenario = body.scenario;
  if (
    typeof scenario !== "string" ||
    !SCENARIOS.includes(scenario as ReplanScenario)
  ) {
    return NextResponse.json(
      { error: `scenario 必须是 ${SCENARIOS.join(" / ")}` },
      { status: 400 },
    );
  }

  if (
    body.currentTime !== undefined &&
    typeof body.currentTime !== "string"
  ) {
    return NextResponse.json(
      { error: "currentTime 必须是 ISO 时间字符串" },
      { status: 400 },
    );
  }

  if (
    body.dayIndex !== undefined &&
    (typeof body.dayIndex !== "number" || !Number.isInteger(body.dayIndex))
  ) {
    return NextResponse.json(
      { error: "dayIndex 必须是整数" },
      { status: 400 },
    );
  }

  if (body.delayMinutes !== undefined && typeof body.delayMinutes !== "number") {
    return NextResponse.json(
      { error: "delayMinutes 必须是数字" },
      { status: 400 },
    );
  }

  if (body.removeNodeId !== undefined && typeof body.removeNodeId !== "string") {
    return NextResponse.json(
      { error: "removeNodeId 必须是字符串" },
      { status: 400 },
    );
  }

  if (
    body.removeNodeIds !== undefined &&
    (!Array.isArray(body.removeNodeIds) ||
      body.removeNodeIds.some((id) => typeof id !== "string"))
  ) {
    return NextResponse.json(
      { error: "removeNodeIds 必须是字符串数组" },
      { status: 400 },
    );
  }

  if (body.supplement !== undefined && typeof body.supplement !== "boolean") {
    return NextResponse.json(
      { error: "supplement 必须是布尔值" },
      { status: 400 },
    );
  }

  let addNode: ReplanAddNodeInput | undefined;
  if (body.addNode !== undefined) {
    if (typeof body.addNode !== "object" || body.addNode === null) {
      return NextResponse.json(
        { error: "addNode 格式不正确" },
        { status: 400 },
      );
    }
    addNode = body.addNode as ReplanAddNodeInput;
  }

  const input: ReplanInput = {
    scenario: scenario as ReplanScenario,
    currentTime:
      typeof body.currentTime === "string" ? body.currentTime : undefined,
    dayIndex:
      typeof body.dayIndex === "number" ? body.dayIndex : undefined,
    delayMinutes:
      typeof body.delayMinutes === "number" ? body.delayMinutes : undefined,
    removeNodeId:
      typeof body.removeNodeId === "string" ? body.removeNodeId : undefined,
    removeNodeIds: Array.isArray(body.removeNodeIds)
      ? (body.removeNodeIds as string[])
      : undefined,
    supplement:
      typeof body.supplement === "boolean" ? body.supplement : undefined,
    addNode,
  };

  try {
    const result = await replanDay(params.id, input);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof RouteEngineError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("[replan] unexpected error", error);
    return NextResponse.json(
      { error: "动态重排时发生服务器内部错误" },
      { status: 500 },
    );
  }
}
