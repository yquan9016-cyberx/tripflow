import { NextResponse } from "next/server";

import {
  geocodeProviderStatus,
  searchDestinations,
} from "@/src/services/geocode";
import { googleMapsFallbackNotice } from "@/src/lib/google-maps";

export const dynamic = "force-dynamic";

/**
 * 全球目的地联想检索。
 * GET /api/places/geocode?q=东京
 * 返回标准城市名、国家、当地语言名与中心经纬度。
 * 数据源优先级：Google Geocoding → Mapbox → Nominatim → 内置城市表。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = (searchParams.get("q") ?? "").trim();
  if (query.length < 1) {
    return NextResponse.json({ places: [] });
  }

  const places = await searchDestinations(query);
  const provider = places.some((place) => place.source === "google")
    ? "google"
    : "fallback";
  return NextResponse.json({
    places,
    provider,
    notice: googleMapsFallbackNotice(),
    meta: {
      query,
      hasMapboxToken: geocodeProviderStatus().mapbox,
      hasGoogleKey: geocodeProviderStatus().google.configured,
      googleKeySource: geocodeProviderStatus().google.keySource,
    },
  });
}
