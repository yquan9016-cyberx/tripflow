import { NextResponse } from "next/server";

import {
  buildNavigationLinksByMode,
  getDirections,
  type TransitPreferenceLike,
} from "@/src/services/directions";
import {
  googleMapsFallbackNotice,
  googleMapsStatus,
} from "@/src/lib/google-maps";

function parsePoint(value: unknown): { lat: number; lng: number } | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const lat = record.lat;
  const lng = record.lng;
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
    return null;
  }
  return { lat, lng };
}

/**
 * 多模式真实导航：一次返回 WALK / TRANSIT / DRIVING 三种方案。
 * - WALK：Mapbox walking 真实步道折线；
 * - DRIVING：Mapbox driving 真实车行道折线；
 * - TRANSIT：最近地铁站拼接（步行 + 地铁 + 步行），无拓扑时用路网折线承载公交走线。
 */
export async function POST(request: Request) {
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

  const from = parsePoint(body.from);
  const to = parsePoint(body.to);
  if (!from || !to) {
    return NextResponse.json(
      { error: "from / to 需包含合法的 lat / lng" },
      { status: 400 },
    );
  }

  const rawPreference = typeof body.preference === "string"
    ? body.preference
    : "TRANSIT";
  const preference: TransitPreferenceLike =
    rawPreference === "WALK" || rawPreference === "TAXI"
      ? rawPreference
      : "TRANSIT";

  try {
    const destination =
      typeof body.destination === "string" ? body.destination : undefined;
    const fromName =
      typeof body.fromName === "string" ? body.fromName : undefined;
    const toName = typeof body.toName === "string" ? body.toName : undefined;
    const result = await getDirections(from, to, preference, destination);
    const navigationLinks = buildNavigationLinksByMode({
      from,
      to,
      fromName,
      toName,
      destination,
    });
    // 数据来源标记：任一步行 / 驾车 / 公交方案来自 Google 即视为 google
    const usedGoogle = Object.values(result.modes).some(
      (option) => option.source === "google",
    );
    return NextResponse.json({
      ...result,
      navigationLinks,
      provider: usedGoogle ? "google" : "fallback",
      notice: usedGoogle ? null : googleMapsFallbackNotice(),
      google: googleMapsStatus(),
    });
  } catch (error) {
    console.error("[directions] unexpected error", error);
    return NextResponse.json(
      { error: "计算导航路线时发生服务器内部错误" },
      { status: 500 },
    );
  }
}
