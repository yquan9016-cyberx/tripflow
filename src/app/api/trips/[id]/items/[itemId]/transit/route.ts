import { NextResponse } from "next/server";

import {
  RouteEngineError,
  updateItemTransitMode,
} from "@/src/services/routeEngine";

/** 切换某段行程的交通方式：WALK / TRANSIT / DRIVING(TAXI) 并立即重算时间轴 */
export async function PATCH(
  request: Request,
  { params }: { params: { id: string; itemId: string } },
) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const mode = body?.mode;
  if (typeof mode !== "string") {
    return NextResponse.json(
      { error: "mode 必须是 WALK / TRANSIT / DRIVING" },
      { status: 400 },
    );
  }

  try {
    const result = await updateItemTransitMode(params.id, params.itemId, mode);
    const modeLabel =
      result.transitMode === "WALK"
        ? "步行"
        : result.transitMode === "TRANSIT"
          ? "公共交通"
          : "驾车/打车";
    return NextResponse.json({
      ...result,
      message: `已切换为${modeLabel}，后续时间轴与风险预警已重算`,
    });
  } catch (error) {
    if (error instanceof RouteEngineError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("[transit-mode] failed", error);
    return NextResponse.json(
      { error: "切换交通方式时发生服务器内部错误" },
      { status: 500 },
    );
  }
}
