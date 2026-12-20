import { NextResponse } from "next/server";

import {
  generateItinerary,
  RouteEngineError,
} from "@/src/services/routeEngine";

export async function POST(
  _request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const result = await generateItinerary(params.id);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof RouteEngineError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("[plan] unexpected error", error);
    return NextResponse.json(
      { error: "生成行程时发生服务器内部错误" },
      { status: 500 },
    );
  }
}
