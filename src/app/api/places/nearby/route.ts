import { NextResponse } from "next/server";

import {
  GOOGLE_NEARBY_CATEGORIES,
  googleMapsFallbackNotice,
  googleMapsStatus,
  googleNearbySearch,
  isGoogleNearbyCategory,
  type GoogleNearbyCategory,
} from "@/src/lib/google-maps";

export const dynamic = "force-dynamic";

const NOMINATIM_ENDPOINT = "https://nominatim.openstreetmap.org/search";

const USER_AGENT =
  "TripFlowNearby/1.0 (travel planner; +https://tripflow.app)";

const DEFAULT_RADIUS_M = 800;
const MAX_RADIUS_M = 5000;
const MAX_RESULTS = 8;
const CACHE_TTL_MS = 30 * 60 * 1000;

/** Nominatim 支持的特殊短语（类别检索，仅 Google 不可用时的兜底） */
const CATEGORY_QUERIES = [
  "restaurant",
  "cafe",
  "convenience store",
  "bus stop",
];

type FacilityCategory =
  | "SHOPPING"
  | "RESTAURANT"
  | "ATTRACTION"
  | "TRANSPORT"
  | "SHOW"
  | "HOTEL";

interface Facility {
  id: string;
  /** 展示类型，如 餐厅 / 景点 / 地铁站 */
  type: string;
  name: string;
  nameEn: string;
  address: string;
  distanceMeters: number;
  walkMinutes: number;
  openStatus: string;
  lat: number;
  lng: number;
  category: FacilityCategory;
  recommendedStayMin: number;
  /** Google 评分（0-5），仅 Google Places 返回 */
  rating?: number | null;
  ratingCount?: number | null;
  /** Google Place ID，加入行程时落库，便于后续导航与详情 */
  placeId?: string | null;
  source: "google" | "osm";
}

const memoryCache = new Map<
  string,
  { facilities: Facility[]; source: string; expiresAt: number }
>();

function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.sqrt(h)));
}

function walkMinutes(meters: number): number {
  return Math.max(1, Math.round(meters / 75));
}

/** Google 类型 → 展示类型 / 节点分类 / 建议停留 */
function classifyGoogle(
  types: string[],
  primaryType: string | null,
): { type: string; category: FacilityCategory; stayMin: number } {
  const all = [primaryType ?? "", ...types].join(",");
  if (/subway_station|light_rail_station/.test(all)) {
    return { type: "地铁站", category: "TRANSPORT", stayMin: 10 };
  }
  if (/train_station/.test(all)) {
    return { type: "车站", category: "TRANSPORT", stayMin: 15 };
  }
  if (/bus_station|bus_stop|transit_station/.test(all)) {
    return { type: "公交站", category: "TRANSPORT", stayMin: 10 };
  }
  if (/airport/.test(all)) {
    return { type: "机场", category: "TRANSPORT", stayMin: 60 };
  }
  if (/hotel|lodging|guest_house|hostel/.test(all)) {
    return { type: "酒店", category: "HOTEL", stayMin: 60 };
  }
  if (/cafe|bakery/.test(all)) {
    return { type: "咖啡馆", category: "RESTAURANT", stayMin: 30 };
  }
  if (/restaurant|meal_takeaway|meal_delivery|bar/.test(all)) {
    return { type: "餐厅", category: "RESTAURANT", stayMin: 60 };
  }
  if (/shopping_mall|department_store/.test(all)) {
    return { type: "商场", category: "SHOPPING", stayMin: 90 };
  }
  if (/supermarket|grocery_store|convenience_store/.test(all)) {
    return { type: "超市", category: "SHOPPING", stayMin: 25 };
  }
  if (/store|market/.test(all)) {
    return { type: "商店", category: "SHOPPING", stayMin: 20 };
  }
  if (/performing_arts_theater|movie_theater|concert_hall/.test(all)) {
    return { type: "演出场馆", category: "SHOW", stayMin: 120 };
  }
  if (/museum/.test(all)) {
    return { type: "博物馆", category: "ATTRACTION", stayMin: 90 };
  }
  if (/park|garden/.test(all)) {
    return { type: "公园", category: "ATTRACTION", stayMin: 45 };
  }
  return { type: "景点", category: "ATTRACTION", stayMin: 60 };
}

/** Nominatim type → 展示类型 / 节点分类 / 建议停留 */
function classify(osmType: string): {
  type: string;
  category: FacilityCategory;
  stayMin: number;
} {
  switch (osmType) {
    case "restaurant":
    case "fast_food":
      return { type: "餐厅", category: "RESTAURANT", stayMin: 60 };
    case "cafe":
      return { type: "咖啡馆", category: "RESTAURANT", stayMin: 30 };
    case "convenience":
      return { type: "便利店", category: "SHOPPING", stayMin: 15 };
    case "supermarket":
    case "marketplace":
      return { type: "超市", category: "SHOPPING", stayMin: 25 };
    case "pharmacy":
      return { type: "药房", category: "SHOPPING", stayMin: 15 };
    case "atm":
    case "bank":
      return { type: "ATM", category: "SHOPPING", stayMin: 10 };
    case "fuel":
      return { type: "加油站", category: "TRANSPORT", stayMin: 15 };
    case "bus_stop":
      return { type: "公交站", category: "TRANSPORT", stayMin: 10 };
    case "station":
    case "halt":
      return { type: "车站", category: "TRANSPORT", stayMin: 10 };
    default:
      return { type: "周边地点", category: "ATTRACTION", stayMin: 30 };
  }
}

/* ----------------------------- Google Nearby ---------------------------- */

async function googleFacilities(
  lat: number,
  lng: number,
  radius: number,
  category: GoogleNearbyCategory | null,
): Promise<Facility[]> {
  const places = await googleNearbySearch({
    lat,
    lng,
    radius,
    category,
    languageCode: "zh-CN",
    maxResults: 16,
  });
  const origin = { lat, lng };
  const facilities: Facility[] = places.map((place) => {
    const rule = classifyGoogle(place.types, place.primaryType);
    const distance = haversineMeters(origin, { lat: place.lat, lng: place.lng });
    const openStatus =
      place.openNow === true
        ? "营业中"
        : place.openNow === false
          ? "已打烊"
          : "营业时间未知";
    return {
      id: `gg-${place.placeId}`,
      type: rule.type,
      name: place.name,
      nameEn: place.name,
      address: place.address,
      distanceMeters: distance,
      walkMinutes: walkMinutes(distance),
      openStatus,
      lat: place.lat,
      lng: place.lng,
      category: rule.category,
      recommendedStayMin: rule.stayMin,
      rating: place.rating,
      ratingCount: place.ratingCount,
      placeId: place.placeId,
      source: "google",
    };
  });

  return facilities
    .filter((facility) => facility.distanceMeters <= radius)
    .sort((a, b) => {
      // 综合评分与评价数（避免「1 条评价 5.0」压过「80 条评价 4.6」），再按距离微调
      const weight = (facility: Facility) => {
        const rating = facility.rating ?? 3.8;
        const confidence = Math.min(
          1,
          Math.log10((facility.ratingCount ?? 0) + 1) / 1.5,
        );
        return rating * 20 * confidence - facility.distanceMeters / 100;
      };
      return weight(b) - weight(a);
    })
    .slice(0, MAX_RESULTS);
}

/* ------------------------------ Nominatim 兜底 --------------------------- */

interface NominatimPlace {
  osm_type?: string;
  osm_id?: number;
  name?: string;
  display_name?: string;
  lat: string;
  lon: string;
  type?: string;
}

async function searchCategory(
  query: string,
  lat: number,
  lng: number,
  radius: number,
): Promise<NominatimPlace[]> {
  const halfDeg = radius / 111_000;
  const viewbox = [
    lng - halfDeg,
    lat + halfDeg,
    lng + halfDeg,
    lat - halfDeg,
  ].join(",");
  const params = new URLSearchParams({
    q: query,
    format: "jsonv2",
    limit: "8",
    bounded: "1",
    viewbox,
    "accept-language": "zh-CN,en",
  });
  try {
    const response = await fetch(`${NOMINATIM_ENDPOINT}?${params.toString()}`, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    if (!response.ok) return [];
    const json = (await response.json()) as NominatimPlace[];
    return Array.isArray(json) ? json : [];
  } catch {
    return [];
  }
}

async function osmFacilities(
  lat: number,
  lng: number,
  radius: number,
): Promise<{ facilities: Facility[]; answered: boolean }> {
  const batches: NominatimPlace[][] = [];
  for (const query of CATEGORY_QUERIES) {
    batches.push(await searchCategory(query, lat, lng, radius));
  }

  const origin = { lat, lng };
  const seen = new Set<string>();
  const facilities: Facility[] = [];
  const answered = batches.some((batch) => batch.length > 0);

  for (const place of batches.flat()) {
    const name = place.name?.trim() || place.display_name?.split(",")[0]?.trim();
    const placeLat = Number(place.lat);
    const placeLng = Number(place.lon);
    if (!name || !Number.isFinite(placeLat) || !Number.isFinite(placeLng)) {
      continue;
    }

    const dedupeKey = `${name}@${Math.round(placeLat * 1000)},${Math.round(placeLng * 1000)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const rule = classify(place.type ?? "");
    const distance = haversineMeters(origin, { lat: placeLat, lng: placeLng });
    const address =
      place.display_name?.startsWith(name) &&
      place.display_name.length > name.length
        ? place.display_name.slice(name.length).replace(/^[,，\s]+/, "")
        : (place.display_name ?? "");

    facilities.push({
      id: `osm-${place.osm_type ?? "node"}-${place.osm_id ?? `${placeLat},${placeLng}`}`,
      type: rule.type,
      name,
      nameEn: name,
      address,
      distanceMeters: distance,
      walkMinutes: walkMinutes(distance),
      openStatus: "营业时间未知",
      lat: placeLat,
      lng: placeLng,
      category: rule.category,
      recommendedStayMin: rule.stayMin,
      source: "osm",
    });
  }

  facilities.sort((a, b) => a.distanceMeters - b.distanceMeters);

  // 同类最多 2 个，保持结果多样；超出半径的不再展示
  const perType = new Map<string, number>();
  const picked: Facility[] = [];
  for (const facility of facilities) {
    if (facility.distanceMeters > radius) continue;
    const used = perType.get(facility.type) ?? 0;
    if (used >= 2) continue;
    perType.set(facility.type, used + 1);
    picked.push(facility);
    if (picked.length >= MAX_RESULTS) break;
  }
  return { facilities: picked, answered };
}

/**
 * 周边设施：优先 Google Places Nearby Search（半径 + 6 类标签，含评分 / 营业状态），
 * 未配置 Key 或请求失败时回退 OpenStreetMap 真实检索；查不到就如实返回空列表。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const lat = Number(searchParams.get("lat"));
  const lng = Number(searchParams.get("lng"));
  const radiusRaw = Number(searchParams.get("radius"));
  const radius = Number.isFinite(radiusRaw)
    ? Math.min(Math.max(Math.round(radiusRaw), 100), MAX_RADIUS_M)
    : DEFAULT_RADIUS_M;
  const categoryParam = (searchParams.get("category") ?? "").trim().toUpperCase();
  const category = isGoogleNearbyCategory(categoryParam)
    ? (categoryParam as GoogleNearbyCategory)
    : null;

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return NextResponse.json({ error: "lat / lng 不合法" }, { status: 400 });
  }

  const googleConfigured = googleMapsStatus().configured;
  const cacheKey = `${lat.toFixed(3)},${lng.toFixed(3)}|${radius}|${category ?? "all"}|${googleConfigured ? "gg" : "osm"}`;
  const cached = memoryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json({
      facilities: cached.facilities,
      source: cached.source,
      provider: cached.source === "google" ? "google" : "fallback",
      notice: googleMapsFallbackNotice(),
      cached: true,
    });
  }

  let facilities: Facility[] = [];
  let source = "unavailable";

  if (googleConfigured) {
    facilities = await googleFacilities(lat, lng, radius, category).catch(
      () => [],
    );
    if (facilities.length > 0) source = "google";
  }

  // Google 未配置 / 失败 / 无结果：回退 OpenStreetMap
  if (facilities.length === 0) {
    const osm = await osmFacilities(lat, lng, radius).catch(() => ({
      facilities: [] as Facility[],
      answered: false,
    }));
    facilities = osm.facilities;
    source = !osm.answered ? "unavailable" : facilities.length === 0 ? "empty" : "osm";
  }

  memoryCache.set(cacheKey, {
    facilities,
    source,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });

  return NextResponse.json({
    facilities,
    source,
    provider: source === "google" ? "google" : "fallback",
    notice: googleMapsFallbackNotice(),
    radius,
    category: category ?? null,
    categories: Object.entries(GOOGLE_NEARBY_CATEGORIES).map(
      ([value, meta]) => ({ value, label: meta.label }),
    ),
    cached: false,
  });
}