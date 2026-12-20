/* -------------------------------------------------------------------------- */
/*                     多模式真实导航（步行 / 公共交通 / 驾车）                  */
/* -------------------------------------------------------------------------- */

import {
  DIRECTIONS_CACHE_TTL_MS,
  readApiCache,
  writeApiCache,
} from "@/src/services/apiCache";
import {
  buildExternalNavLinks,
  type ExternalNavLink,
} from "@/src/lib/navLinks";
import {
  googleMapsEnabled,
  googleRoute,
  type GoogleRouteLeg,
} from "@/src/lib/google-maps";
import {
  gcj02ToWgs84,
  isMainlandChina,
  wgs84ToGcj02,
} from "@/src/services/geoRegion";

export type DirectionMode = "WALK" | "TRANSIT" | "DRIVING";
export type TransitPreferenceLike = "TRANSIT" | "WALK" | "TAXI";

export interface LatLng {
  lat: number;
  lng: number;
}

export interface RouteGeometry {
  type: "LineString";
  coordinates: [number, number][];
}

export interface DirectionStep {
  mode: "WALK" | "SUBWAY" | "BUS" | "DRIVE";
  instruction: string;
  durationMin: number;
  distanceMeters: number;
  /** 步行段的路口转弯提示（Mapbox maneuver.instruction） */
  subSteps?: { instruction: string; distanceMeters: number }[];
  /** 乘车段：线路名称 / 编号，如「地铁 2号线」「301路公交」 */
  lineName?: string;
  lineShortName?: string;
  /** 开往方向 */
  headsign?: string;
  boardStop?: string;
  alightStop?: string;
  /** 上/下车站出口提示 */
  boardExit?: string;
  alightExit?: string;
  /** 乘坐站数 */
  stopCount?: number;
  /** 途经站点（官方数据可用时） */
  stops?: string[];
  /** 途经站数据缺失时的说明 */
  stopsNote?: string;
}

export interface DirectionSegment {
  mode: "WALK" | "TRANSIT";
  coordinates: [number, number][];
}

export interface DirectionOption {
  mode: DirectionMode;
  durationMin: number;
  distanceMeters: number;
  walkingMeters: number;
  geometry: RouteGeometry;
  summary: string;
  steps: DirectionStep[];
  /** 公交方案的拆分几何：步行接驳段与乘车段分别渲染（虚线/实线） */
  segments?: DirectionSegment[];
  source: "mapbox" | "hybrid" | "estimate" | "google" | "amap";
}

export interface DirectionsResult {
  from: LatLng;
  to: LatLng;
  recommendedMode: DirectionMode;
  modes: Record<DirectionMode, DirectionOption>;
}

const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN ?? "";
const AMAP_KEY =
  process.env.AMAP_WEB_KEY ?? process.env.NEXT_PUBLIC_AMAP_KEY ?? "";
const EARTH_RADIUS_M = 6_371_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 240;
const OVERPASS_ENDPOINTS = ["https://overpass-api.de/api/interpreter"];
const USER_AGENT =
  "TripFlow/0.1 (travel itinerary demo; contact: dev@tripflow.local)";

const directionsCache = new Map<
  string,
  { expiresAt: number; value: DirectionsResult }
>();
/** 同一路段并发请求去重（地图与连接条详情会同时请求） */
const pendingDirections = new Map<string, Promise<DirectionsResult>>();
const stationCache = new Map<
  string,
  { expiresAt: number; value: Station[] }
>();

export function haversineMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

function roundKey(point: LatLng): string {
  return `${point.lat.toFixed(5)},${point.lng.toFixed(5)}`;
}

function getCached<T>(
  cache: Map<string, { expiresAt: number; value: T }>,
  key: string,
): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached<T>(
  cache: Map<string, { expiresAt: number; value: T }>,
  key: string,
  value: T,
  max = MAX_CACHE_ENTRIES,
) {
  if (cache.size >= max) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

async function fetchJson(url: string, timeoutMs: number): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: { "User-Agent": USER_AGENT },
    });
    if (!response.ok) return null;
    const text = await response.text();
    const head = text.trim()[0];
    if (head !== "{" && head !== "[") return null;
    return JSON.parse(text) as unknown;
  } catch (error) {
    console.warn(
      "[directions] fetch failed:",
      url.split("?")[0],
      error instanceof Error ? error.name : error,
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOverpass(query: string, timeoutMs: number): Promise<unknown | null> {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        signal: controller.signal,
        cache: "no-store",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": USER_AGENT,
        },
        body: `data=${encodeURIComponent(query)}`,
      });
      if (!response.ok) continue;
      const text = await response.text();
      if (text.trim()[0] !== "{") continue;
      return JSON.parse(text) as unknown;
    } catch {
      // 尝试下一个镜像
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/*                                Mapbox 路线                                  */
/* -------------------------------------------------------------------------- */

interface MapboxManeuver {
  instruction: string;
  distanceMeters: number;
}

interface MapboxRoute {
  durationMin: number;
  distanceMeters: number;
  coordinates: [number, number][];
  maneuvers: MapboxManeuver[];
}

async function mapboxRoute(
  from: LatLng,
  to: LatLng,
  profile: "walking" | "driving",
  timeoutMs = 6500,
): Promise<MapboxRoute | null> {
  if (!MAPBOX_TOKEN) return null;
  const coords = `${from.lng},${from.lat};${to.lng},${to.lat}`;
  const url =
    `https://api.mapbox.com/directions/v5/mapbox/${profile}/${coords}` +
    `?overview=full&geometries=geojson&steps=true&language=zh-Hans` +
    `&access_token=${encodeURIComponent(MAPBOX_TOKEN)}`;
  const json = (await fetchJson(url, timeoutMs)) as {
    routes?: {
      distance?: number;
      duration?: number;
      geometry?: { coordinates?: number[][] };
      legs?: {
        steps?: {
          distance?: number;
          maneuver?: { instruction?: string };
        }[];
      }[];
    }[];
  } | null;
  const route = json?.routes?.[0];
  const coordinates = route?.geometry?.coordinates;
  if (!route || !Array.isArray(coordinates) || coordinates.length < 2) {
    return null;
  }
  return {
    durationMin: Math.max(1, Math.round((route.duration ?? 0) / 60)),
    distanceMeters: Math.round(route.distance ?? 0),
    coordinates: coordinates.map(
      (pair) => [Number(pair[0]), Number(pair[1])] as [number, number],
    ),
    maneuvers: (route.legs?.[0]?.steps ?? [])
      .filter((step) => Boolean(step.maneuver?.instruction))
      .map((step) => ({
        instruction: String(step.maneuver?.instruction ?? ""),
        distanceMeters: Math.round(step.distance ?? 0),
      }))
      .slice(0, 24),
  };
}

/** 无 Mapbox 结果时的平滑弧线，避免生硬直线 */
export function fallbackGeometry(
  from: LatLng,
  to: LatLng,
  bend = 0.12,
): [number, number][] {
  const steps = 24;
  const dx = to.lng - from.lng;
  const dy = to.lat - from.lat;
  const controlX = from.lng + dx / 2 - dy * bend;
  const controlY = from.lat + dy / 2 + dx * bend;
  const coordinates: [number, number][] = [];
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const oneMinus = 1 - t;
    coordinates.push([
      oneMinus * oneMinus * from.lng +
        2 * oneMinus * t * controlX +
        t * t * to.lng,
      oneMinus * oneMinus * from.lat +
        2 * oneMinus * t * controlY +
        t * t * to.lat,
    ]);
  }
  return coordinates;
}

function walkEstimate(distanceMeters: number) {
  const roadMeters = distanceMeters * 1.15;
  return {
    durationMin: Math.max(1, Math.ceil((roadMeters / 1000 / 4.5) * 60)),
    distanceMeters: Math.round(roadMeters),
  };
}

function drivingEstimate(distanceMeters: number) {
  const roadMeters = distanceMeters * 1.3;
  const speedKmh = distanceMeters > 20_000 ? 60 : 28;
  const overheadMin = distanceMeters > 20_000 ? 5 : 4;
  return {
    durationMin: Math.max(
      overheadMin,
      Math.ceil((roadMeters / 1000 / speedKmh) * 60) + overheadMin,
    ),
    distanceMeters: Math.round(roadMeters),
  };
}

function transitEstimate(distanceMeters: number) {
  const roadMeters = distanceMeters * 1.2;
  let speedKmh = 22;
  let overheadMin = 6;
  if (distanceMeters > 20_000) {
    speedKmh = 55;
    overheadMin = 12;
  } else if (distanceMeters > 5_000) {
    speedKmh = 32;
    overheadMin = 8;
  }
  return {
    durationMin: Math.max(
      overheadMin,
      Math.ceil((roadMeters / 1000 / speedKmh) * 60) + overheadMin,
    ),
    distanceMeters: Math.round(roadMeters),
  };
}

function formatKm(meters: number): string {
  return meters < 1000 ? `${meters} m` : `${(meters / 1000).toFixed(1)} km`;
}

/* -------------------------------------------------------------------------- */
/*                              最近地铁站检索                                  */
/* -------------------------------------------------------------------------- */

interface Station {
  name: string;
  lat: number;
  lng: number;
}

/** 按目的地推断地铁站检索词与语言（中 / 韩 / 日 / 泰 / 其他） */
function stationQueries(destination?: string): { q: string; language: string }[] {
  const value = (destination ?? "").toLowerCase();
  if (/首尔|서울|seoul|韩国|korea|부산|busan|인천|incheon|대구|daegu/.test(value)) {
    return [{ q: "지하철역", language: "ko" }];
  }
  if (
    /东京|東京|tokyo|日本|japan|大阪|osaka|京都|kyoto|札幌|sapporo|福冈|후쿠오카|fukuoka|名古屋|nagoya|冲绳|okinawa/.test(
      value,
    )
  ) {
    return [{ q: "駅", language: "ja" }];
  }
  if (
    /北京|上海|广州|深圳|成都|杭州|西安|重庆|南京|武汉|中国|china|天津|苏州|青岛/.test(
      value,
    )
  ) {
    return [{ q: "地铁站", language: "zh-Hans" }];
  }
  if (/曼谷|bangkok|泰国|thailand|清迈|chiang mai/.test(value)) {
    return [{ q: "สถานีรถไฟฟ้า", language: "th" }];
  }
  if (/新加坡|singapore/.test(value)) {
    return [{ q: "MRT station", language: "en" }];
  }
  return [
    { q: "subway station", language: "en" },
    { q: "metro station", language: "en" },
  ];
}

/** Mapbox Search Box 地铁站检索（韩国 / 日本等海外城市覆盖稳定） */
async function searchMapboxStations(
  point: LatLng,
  destination?: string,
): Promise<Station[]> {
  if (!MAPBOX_TOKEN) return [];
  const queries = stationQueries(destination);
  const results = await Promise.all(
    queries.map(async ({ q, language }) => {
      const url =
        `https://api.mapbox.com/search/searchbox/v1/forward?q=${encodeURIComponent(q)}` +
        `&access_token=${encodeURIComponent(MAPBOX_TOKEN)}&language=${language}&limit=10` +
        `&proximity=${point.lng},${point.lat}&types=poi`;
      const json = (await fetchJson(url, 3000)) as {
        features?: {
          properties?: {
            name?: string;
            poi_category?: string[] | string;
          };
          geometry?: { coordinates?: number[] };
        }[];
      } | null;
      return json?.features ?? [];
    }),
  );

  const stations: Station[] = [];
  const seen = new Set<string>();
  for (const feature of results.flat()) {
    const name = feature.properties?.name;
    const coordinates = feature.geometry?.coordinates;
    if (!name || !Array.isArray(coordinates) || coordinates.length < 2) {
      continue;
    }
    const candidates = Array.isArray(feature.properties?.poi_category)
      ? feature.properties?.poi_category.join(" ")
      : feature.properties?.poi_category ?? "";
    const category = String(candidates).toLowerCase();
    if (/bus|gas|parking|restaurant|ferry|hotel/.test(category)) continue;
    const looksStation =
      /(역|駅|站|station|metro|subway|rail|transit)/i.test(
        `${name} ${category}`,
      );
    if (!looksStation) continue;
    const lng = Number(coordinates[0]);
    const lat = Number(coordinates[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (haversineMeters(point, { lat, lng }) > 1600) continue;
    const key = `${name.replace(/\s+/g, "").toLowerCase()}:${lat.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    stations.push({ name, lat, lng });
  }
  return stations;
}

async function findNearbyStations(
  point: LatLng,
  destination?: string,
): Promise<Station[]> {
  const key = `${roundKey(point)}:${destination ?? ""}`;
  const cached = getCached(stationCache, key);
  if (cached) return cached;

  const fromMapbox = await searchMapboxStations(point, destination);
  if (fromMapbox.length > 0) {
    setCached(stationCache, key, fromMapbox, 400);
    return fromMapbox;
  }

  const query =
    `[out:json][timeout:8];(` +
    `node["railway"~"^(station|halt|subway_entrance)$"](around:1300,${point.lat},${point.lng});` +
    `node["station"="subway"](around:1300,${point.lat},${point.lng});` +
    `node["public_transport"="station"](around:1300,${point.lat},${point.lng});` +
    `);out center 24;`;
  const json = (await fetchOverpass(query, 2000)) as {
    elements?: {
      lat?: number;
      lon?: number;
      tags?: Record<string, string>;
    }[];
  } | null;

  const stations: Station[] = [];
  for (const element of json?.elements ?? []) {
    const tags = element.tags ?? {};
    const name = tags["name:zh"] ?? tags.name ?? tags["name:en"];
    if (!name || element.lat === undefined || element.lon === undefined) continue;
    stations.push({ name, lat: element.lat, lng: element.lon });
  }
  setCached(stationCache, key, stations, 400);
  return stations;
}

function nearestStation(
  stations: Station[],
  point: LatLng,
): Station | null {
  let best: Station | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const station of stations) {
    const distance = haversineMeters(point, station);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = station;
    }
  }
  return best;
}

/* -------------------------------------------------------------------------- */
/*                                 模式构建                                    */
/* -------------------------------------------------------------------------- */

async function buildWalk(from: LatLng, to: LatLng, straight: number): Promise<DirectionOption> {
  // Google Directions 优先（配置 Key 时）：真实步道 + 官方耗时；失败静默回退 Mapbox
  const google: GoogleRouteLeg | null =
    googleMapsEnabled() && !isMainlandChina(from.lat, from.lng)
      ? await googleRoute({ from, to, mode: "WALK" }).catch(() => null)
      : null;
  const route = google ? null : await mapboxRoute(from, to, "walking");
  const estimate = walkEstimate(straight);
  const coordinates =
    google?.coordinates ?? route?.coordinates ?? fallbackGeometry(from, to, 0.18);
  const distanceMeters =
    google?.distanceMeters ?? route?.distanceMeters ?? estimate.distanceMeters;
  const durationMin =
    google?.durationMin ?? route?.durationMin ?? estimate.durationMin;
  const googleSteps: DirectionStep[] = (google?.steps ?? []).map((step) => ({
    mode: "WALK" as const,
    instruction: step.instruction,
    distanceMeters: step.distanceMeters,
    durationMin: step.durationMin,
  }));
  return {
    mode: "WALK",
    durationMin,
    distanceMeters,
    walkingMeters: distanceMeters,
    geometry: { type: "LineString", coordinates },
    summary: `步行 · 约 ${durationMin} 分钟 · ${formatKm(distanceMeters)}`,
    steps:
      googleSteps.length > 0
        ? googleSteps
        : route && route.maneuvers.length > 0
          ? route.maneuvers.map((maneuver) => ({
              mode: "WALK" as const,
              instruction: maneuver.instruction,
              distanceMeters: maneuver.distanceMeters,
              durationMin: Math.max(
                1,
                Math.round(maneuver.distanceMeters / 80),
              ),
            }))
          : [
              {
                mode: "WALK",
                instruction: `沿真实步道路网步行全程（${formatKm(distanceMeters)}）`,
                durationMin,
                distanceMeters,
              },
            ],
    source: google ? "google" : route ? "mapbox" : "estimate",
  };
}

async function buildDriving(from: LatLng, to: LatLng, straight: number): Promise<DirectionOption> {
  // Google Directions 优先（配置 Key 时）：真实车行道 + 官方耗时
  const google: GoogleRouteLeg | null =
    googleMapsEnabled() && !isMainlandChina(from.lat, from.lng)
      ? await googleRoute({ from, to, mode: "DRIVING" }).catch(() => null)
      : null;
  const route = google ? null : await mapboxRoute(from, to, "driving");
  const estimate = drivingEstimate(straight);
  const coordinates =
    google?.coordinates ?? route?.coordinates ?? fallbackGeometry(from, to, 0.1);
  const distanceMeters =
    google?.distanceMeters ?? route?.distanceMeters ?? estimate.distanceMeters;
  // Google / Mapbox 驾车耗时可能包含实时拥堵；按自由流模型取更快的估计，避免打车反而比地铁慢
  const durationMin = Math.min(
    google?.durationMin ?? route?.durationMin ?? estimate.durationMin,
    estimate.durationMin,
  );
  const googleSteps: DirectionStep[] = (google?.steps ?? []).map((step) => ({
    mode: "DRIVE" as const,
    instruction: step.instruction,
    distanceMeters: step.distanceMeters,
    durationMin: step.durationMin,
  }));
  return {
    mode: "DRIVING",
    durationMin,
    distanceMeters,
    walkingMeters: 0,
    geometry: { type: "LineString", coordinates },
    summary: `驾车/打车 · 约 ${durationMin} 分钟 · ${formatKm(distanceMeters)}`,
    steps:
      googleSteps.length > 0
        ? googleSteps
        : route && route.maneuvers.length > 0
          ? route.maneuvers.map((maneuver) => ({
              mode: "DRIVE" as const,
              instruction: maneuver.instruction,
              distanceMeters: maneuver.distanceMeters,
              durationMin: Math.max(
                1,
                Math.round(maneuver.distanceMeters / 500),
              ),
            }))
          : [
              {
                mode: "DRIVE",
                instruction: `沿真实车行道路网行驶（${formatKm(distanceMeters)}）`,
                durationMin,
                distanceMeters,
              },
            ],
    source: google ? "google" : route ? "mapbox" : "estimate",
  };
}

function concatCoordinates(
  parts: [number, number][][],
): [number, number][] {
  const result: [number, number][] = [];
  for (const part of parts) {
    for (const coordinate of part) {
      const previous = result[result.length - 1];
      if (
        previous &&
        Math.abs(previous[0] - coordinate[0]) < 1e-9 &&
        Math.abs(previous[1] - coordinate[1]) < 1e-9
      ) {
        continue;
      }
      result.push(coordinate);
    }
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/*                       通道 A：Google Routes 公交详情                        */
/* -------------------------------------------------------------------------- */

async function googleTransitRoute(
  from: LatLng,
  to: LatLng,
): Promise<DirectionOption | null> {
  if (!googleMapsEnabled()) return null;
  const route = await googleRoute({ from, to, mode: "TRANSIT" }).catch(
    () => null,
  );
  if (!route) return null;
  const transitOnly = route.steps.filter(
    (step) => step.travelMode === "TRANSIT",
  );
  if (transitOnly.length === 0) return null;

  const steps: DirectionStep[] = [];
  const segments: DirectionSegment[] = [];
  let walkingMeters = 0;

  for (let index = 0; index < route.steps.length; index += 1) {
    const step = route.steps[index];
    if (step.coordinates.length > 1) {
      segments.push({
        mode: step.travelMode === "TRANSIT" ? "TRANSIT" : "WALK",
        coordinates: step.coordinates,
      });
    }

    if (step.travelMode === "TRANSIT") {
      const vehicle = step.vehicle ?? "BUS";
      steps.push({
        mode: vehicle,
        instruction: step.instruction,
        durationMin: step.durationMin,
        distanceMeters: step.distanceMeters,
        lineName: `${vehicle === "SUBWAY" ? "地铁" : "公交"} ${
          step.lineName ?? ""
        }`.trim(),
        lineShortName: step.lineName ?? undefined,
        headsign: step.headsign ?? undefined,
        boardStop: step.boardStop ?? undefined,
        alightStop: step.alightStop ?? undefined,
        stopCount: step.stopCount ?? undefined,
        stops: [],
        stopsNote: "Google 未返回完整途经站列表，请以车内报站为准",
      });
      continue;
    }

    if (step.distanceMeters < 5) continue;
    walkingMeters += step.distanceMeters;
    const nextTransit = route.steps
      .slice(index + 1)
      .find((candidate) => candidate.travelMode === "TRANSIT");
    const arrivingAt = nextTransit?.boardStop ?? null;
    steps.push({
      mode: "WALK",
      instruction: arrivingAt
        ? `步行 ${formatKm(step.distanceMeters)}（约 ${step.durationMin} 分钟）前往「${arrivingAt}」`
        : `步行 ${formatKm(step.distanceMeters)}（约 ${step.durationMin} 分钟）抵达目的地`,
      durationMin: step.durationMin,
      distanceMeters: step.distanceMeters,
      subSteps: step.instruction
        ? [{ instruction: step.instruction, distanceMeters: step.distanceMeters }]
        : [],
      ...(arrivingAt ? { alightStop: arrivingAt } : {}),
    });
  }

  const firstTransit = transitOnly[0];
  const lineLabel = `${
    firstTransit.vehicle === "SUBWAY" ? "地铁" : "公交"
  } ${firstTransit.lineName ?? ""}`.trim();

  return {
    mode: "TRANSIT",
    durationMin: route.durationMin,
    distanceMeters: route.distanceMeters,
    walkingMeters,
    geometry: { type: "LineString", coordinates: route.coordinates },
    summary: `${lineLabel}${
      firstTransit.headsign ? ` · 往 ${firstTransit.headsign}` : ""
    } · 约 ${route.durationMin} 分钟（${transitOnly.length} 段乘车 · ${formatKm(
      route.distanceMeters,
    )}）`,
    steps,
    ...(segments.length > 0 ? { segments } : {}),
    source: "google",
  };
}

/**
 * 公共交通方案（海外城市稳定可用）：
 * 「起点步行 → 最近地铁站 → 地铁线路段 → 地铁站步行 → 终点」混合拼接；
 * 无地铁拓扑时退化为「起终点步行 + 公交路网折线」，绝不返回直线。
 */
async function buildTransit(
  from: LatLng,
  to: LatLng,
  straight: number,
  destination: string | undefined,
  driving: DirectionOption,
): Promise<DirectionOption> {
  // 通道 A：配置了 Google Directions Key 时优先使用官方公交分段数据（中国大陆走 Amap）
  if (!isMainlandChina(from.lat, from.lng) || !isMainlandChina(to.lat, to.lng)) {
    const googleOption = await googleTransitRoute(from, to);
    if (googleOption) return googleOption;
  }

  // 短距离不必检索地铁站，直接用真实路网折线承载公交走线
  if (straight < 900) return transitRoadFallback(from, to, straight, driving);

  const [stationsFrom, stationsTo] = await Promise.all([
    findNearbyStations(from, destination),
    findNearbyStations(to, destination),
  ]);
  const startStation = nearestStation(stationsFrom, from);
  const endStation = nearestStation(stationsTo, to);
  const railUseful =
    startStation !== null &&
    endStation !== null &&
    startStation.name !== endStation.name &&
    straight > 900 &&
    haversineMeters(startStation, endStation) > 400;

  if (startStation && endStation && railUseful) {
    const [walk1Route, walk2Route] = await Promise.all([
      mapboxRoute(from, startStation, "walking"),
      mapboxRoute(endStation, to, "walking"),
    ]);
    const walk1Distance =
      walk1Route?.distanceMeters ??
      walkEstimate(haversineMeters(from, startStation)).distanceMeters;
    const walk1Duration =
      walk1Route?.durationMin ??
      walkEstimate(haversineMeters(from, startStation)).durationMin;
    const walk2Distance =
      walk2Route?.distanceMeters ??
      walkEstimate(haversineMeters(endStation, to)).distanceMeters;
    const walk2Duration =
      walk2Route?.durationMin ??
      walkEstimate(haversineMeters(endStation, to)).durationMin;

    const railDistance = haversineMeters(startStation, endStation) * 1.1;
    const railMinutes = Math.max(
      4,
      Math.ceil((railDistance / 1000 / 32) * 60) + 3,
    );
    const walkingMeters = walk1Distance + walk2Distance;
    const durationMin = walk1Duration + railMinutes + walk2Duration;
    const distanceMeters = walkingMeters + Math.round(railDistance);

    return {
      mode: "TRANSIT",
      durationMin,
      distanceMeters,
      walkingMeters,
      geometry: {
        type: "LineString",
        coordinates: concatCoordinates([
          walk1Route?.coordinates ??
            fallbackGeometry(from, startStation, 0.16),
          fallbackGeometry(startStation, endStation, 0.22),
          walk2Route?.coordinates ?? fallbackGeometry(endStation, to, 0.16),
        ]),
      },
      summary:
        `地铁 · ${startStation.name} → ${endStation.name} · 约 ${durationMin} 分钟` +
        `（含步行 ${walk1Duration + walk2Duration} 分钟 · ${formatKm(distanceMeters)}）`,
      steps: [
        {
          mode: "WALK",
          instruction: `步行 ${formatKm(walk1Distance)}（约 ${walk1Duration} 分钟）前往「${startStation.name}」`,
          durationMin: walk1Duration,
          distanceMeters: walk1Distance,
          subSteps: walk1Route?.maneuvers ?? [],
          alightStop: startStation.name,
        },
        {
          mode: "SUBWAY",
          instruction: `乘地铁「${startStation.name}」→「${endStation.name}」`,
          durationMin: railMinutes,
          distanceMeters: Math.round(railDistance),
          lineName: "地铁",
          headsign: `往 ${endStation.name} 方向`,
          boardStop: startStation.name,
          alightStop: endStation.name,
          stopCount: Math.max(1, Math.round(railDistance / 1200)),
          stops: [],
          stopsNote:
            "海外地图未返回完整途经站，已按两站间距离估算站数，请以车内报站为准",
        },
        {
          mode: "WALK",
          instruction: `从「${endStation.name}」出站，步行 ${formatKm(walk2Distance)}（约 ${walk2Duration} 分钟）抵达目的地`,
          durationMin: walk2Duration,
          distanceMeters: walk2Distance,
          subSteps: walk2Route?.maneuvers ?? [],
          boardStop: endStation.name,
        },
      ],
      segments: [
        {
          mode: "WALK",
          coordinates:
            walk1Route?.coordinates ?? fallbackGeometry(from, startStation, 0.16),
        },
        {
          mode: "TRANSIT",
          coordinates: fallbackGeometry(startStation, endStation, 0.22),
        },
        {
          mode: "WALK",
          coordinates:
            walk2Route?.coordinates ?? fallbackGeometry(endStation, to, 0.16),
        },
      ],
      source: "hybrid",
    };
  }

  // 无可用地铁拓扑：用真实车行路网折线承载公交走线，耗时按公交模型估算
  return transitRoadFallback(from, to, straight, driving);
}

/** 公交路网拼接兜底：复用已获取的驾车真实折线，避免二次请求与直线退化 */
function transitRoadFallback(
  from: LatLng,
  to: LatLng,
  straight: number,
  driving: DirectionOption,
): DirectionOption {
  const estimate = transitEstimate(straight);
  const walkingMeters = Math.round(Math.min(800, estimate.distanceMeters * 0.22));
  const totalDuration = Math.max(
    estimate.durationMin,
    Math.ceil((estimate.distanceMeters - walkingMeters) / 1000 / 24 * 60) +
      Math.ceil((walkingMeters / 1000 / 4.5) * 60) +
      5,
  );
  const roadCoordinates: [number, number][] =
    driving.source === "mapbox"
      ? driving.geometry.coordinates
      : fallbackGeometry(from, to, 0.14);
  return {
    mode: "TRANSIT",
    durationMin: totalDuration,
    distanceMeters: estimate.distanceMeters,
    walkingMeters,
    geometry: {
      type: "LineString",
      coordinates: roadCoordinates,
    },
    segments: [{ mode: "TRANSIT", coordinates: roadCoordinates }],
    summary:
      `公共交通（地铁/公交路网拼接）· 约 ${totalDuration} 分钟` +
      `（含步行约 ${Math.round((walkingMeters / 1000 / 4.5) * 60)} 分钟 · ${formatKm(estimate.distanceMeters)}）`,
    steps: [
      {
        mode: "BUS",
        instruction: "公交/地铁混合方案（基于真实路网拓扑拼接）",
        durationMin: Math.max(1, totalDuration - 5),
        distanceMeters: estimate.distanceMeters - walkingMeters,
      },
      {
        mode: "WALK",
        instruction: "两端步行接驳",
        durationMin: Math.round((walkingMeters / 1000 / 4.5) * 60),
        distanceMeters: walkingMeters,
      },
    ],
    source: driving.source === "mapbox" ? "hybrid" : "estimate",
  };
}

export function recommendMode(
  straightMeters: number,
  preference: TransitPreferenceLike,
): DirectionMode {
  if (straightMeters < 1200) return "WALK";
  if (preference === "WALK") {
    return straightMeters <= 2500 ? "WALK" : "TRANSIT";
  }
  if (preference === "TAXI") return "DRIVING";
  return "TRANSIT";
}

/* -------------------------------------------------------------------------- */
/*                          外部导航 App / 网页深链                            */
/* -------------------------------------------------------------------------- */

/** 兼容旧命名：导航链接统一由客户端/服务端共用的生成器产出 */
export type NavigationLink = ExternalNavLink;

/**
 * 根据当前模式与目的地生成本地化外部导航跳转链接：
 * Google Maps / Apple Maps 通用，韩国追加 Naver Map + KakaoMap，
 * 中国大陆追加高德地图 + 百度地图。
 */
export function buildNavigationLinks(input: {
  from: LatLng;
  to: LatLng;
  fromName?: string;
  toName?: string;
  destination?: string;
  mode: DirectionMode;
}): NavigationLink[] {
  return buildExternalNavLinks(input);
}

export function buildNavigationLinksByMode(input: {
  from: LatLng;
  to: LatLng;
  fromName?: string;
  toName?: string;
  destination?: string;
}): Record<DirectionMode, NavigationLink[]> {
  return {
    WALK: buildNavigationLinks({ ...input, mode: "WALK" }),
    TRANSIT: buildNavigationLinks({ ...input, mode: "TRANSIT" }),
    DRIVING: buildNavigationLinks({ ...input, mode: "DRIVING" }),
  };
}

/* -------------------------------------------------------------------------- */
/*                                 对外 API                                    */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/*                    高德地图（中国大陆：POI 与路径规划）                       */
/* -------------------------------------------------------------------------- */

const AMAP_BASE = "https://restapi.amap.com/v3";

interface AmapStep {
  instruction?: string;
  road?: string;
  distance?: string;
  duration?: string;
  polyline?: string;
}

interface AmapPath {
  distance?: string;
  duration?: string;
  steps?: AmapStep[];
}

interface AmapBusline {
  name?: string;
  type?: string;
  distance?: string;
  duration?: string;
  departure_stop?: { name?: string };
  arrival_stop?: { name?: string };
  via_num?: string;
  direction?: string;
  via_stops?: { name?: string }[];
  polyline?: string;
}

interface AmapSegment {
  walking?: { distance?: string; duration?: string; steps?: AmapStep[] };
  bus?: { buslines?: AmapBusline[] };
}

interface AmapTransit {
  duration?: string;
  distance?: string;
  segments?: AmapSegment[];
}

function amapPolylineToWgs(polyline?: string): [number, number][] {
  if (!polyline) return [];
  const coordinates: [number, number][] = [];
  for (const pair of polyline.split(";")) {
    const [lng, lat] = pair.split(",").map(Number);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const [wgsLng, wgsLat] = gcj02ToWgs84(lng, lat);
    coordinates.push([wgsLng, wgsLat]);
  }
  return coordinates;
}

function concatAmapSteps(steps?: AmapStep[]): [number, number][] {
  const coordinates: [number, number][] = [];
  for (const step of steps ?? []) {
    coordinates.push(...amapPolylineToWgs(step.polyline));
  }
  return coordinates;
}

async function amapCity(lng: number, lat: number): Promise<string | null> {
  const url =
    `${AMAP_BASE}/geocode/regeo?location=${lng},${lat}` +
    `&key=${encodeURIComponent(AMAP_KEY)}`;
  const json = (await fetchJson(url, 4000)) as {
    regeocode?: {
      addressComponent?: {
        city?: string | string[];
        province?: string | string[];
      };
    };
  } | null;
  const pick = (value?: string | string[]) =>
    Array.isArray(value) ? value[0] : value;
  const city = pick(json?.regeocode?.addressComponent?.city);
  if (city && city.length > 0) return city;
  const province = pick(json?.regeocode?.addressComponent?.province);
  return province && province.length > 0 ? province : null;
}

/** 高德路径规划：自动完成 WGS-84 → GCJ-02 请求与 GCJ-02 → WGS-84 响应还原 */
export async function amapDirections(
  from: LatLng,
  to: LatLng,
  mode: DirectionMode,
): Promise<DirectionOption | null> {
  if (!AMAP_KEY) return null;
  const [fromLng, fromLat] = wgs84ToGcj02(from.lng, from.lat);
  const [toLng, toLat] = wgs84ToGcj02(to.lng, to.lat);
  const origin = `${fromLng},${fromLat}`;
  const destination = `${toLng},${toLat}`;
  const keyParam = `key=${encodeURIComponent(AMAP_KEY)}`;

  if (mode === "WALK" || mode === "DRIVING") {
    const path = mode === "WALK" ? "walking" : "driving";
    const strategy = mode === "DRIVING" ? "strategy=0&" : "";
    const url =
      `${AMAP_BASE}/direction/${path}?origin=${origin}&destination=${destination}` +
      `&extensions=all&${strategy}${keyParam}`;
    const json = (await fetchJson(url, 6000)) as {
      status?: string;
      route?: { paths?: AmapPath[] };
    } | null;
    const pathData = json?.route?.paths?.[0];
    if (json?.status !== "1" || !pathData) return null;

    const distanceMeters = Number(pathData.distance ?? 0);
    const durationMin = Math.max(1, Math.round(Number(pathData.duration ?? 0) / 60));
    const steps: DirectionStep[] = (pathData.steps ?? []).map((step) => ({
      mode: mode === "WALK" ? ("WALK" as const) : ("DRIVE" as const),
      instruction: `${step.instruction ?? "继续前行"}${step.road ? `（${step.road}）` : ""}`,
      distanceMeters: Math.round(Number(step.distance ?? 0)),
      durationMin: Math.max(
        1,
        Math.round(Number(step.duration ?? 0) / 60),
      ),
    }));
    const coordinates = concatAmapSteps(pathData.steps);
    return {
      mode,
      durationMin,
      distanceMeters,
      walkingMeters: mode === "WALK" ? distanceMeters : 0,
      geometry: {
        type: "LineString",
        coordinates:
          coordinates.length > 1 ? coordinates : fallbackGeometry(from, to, 0.2),
      },
      summary:
        `${mode === "WALK" ? "步行" : "驾车/打车"} · 约 ${durationMin} 分钟 · ${formatKm(distanceMeters)}`,
      steps:
        steps.length > 0
          ? steps
          : [
              {
                mode: mode === "WALK" ? "WALK" : "DRIVE",
                instruction: "沿高德推荐路线行驶",
                durationMin,
                distanceMeters,
              },
            ],
      source: "amap",
    };
  }

  const city = await amapCity(fromLng, fromLat);
  if (!city) return null;
  const url =
    `${AMAP_BASE}/direction/transit/integrated?origin=${origin}` +
    `&destination=${destination}&city=${encodeURIComponent(city)}` +
    `&strategy=0&${keyParam}`;
  const json = (await fetchJson(url, 7000)) as {
    status?: string;
    route?: { transits?: AmapTransit[] };
  } | null;
  const transit = json?.route?.transits?.[0];
  if (json?.status !== "1" || !transit) return null;

  const steps: DirectionStep[] = [];
  const coordinates: [number, number][] = [];
  const segments: DirectionSegment[] = [];
  for (const segment of transit.segments ?? []) {
    if (segment.walking?.steps?.length) {
      const walkCoords = concatAmapSteps(segment.walking.steps);
      coordinates.push(...walkCoords);
      if (walkCoords.length > 1) {
        segments.push({ mode: "WALK", coordinates: walkCoords });
      }
      const walkDistance = Number(segment.walking.distance ?? 0);
      if (walkDistance > 0) {
        steps.push({
          mode: "WALK",
          instruction: `步行 ${formatKm(walkDistance)}`,
          durationMin: Math.max(
            1,
            Math.round(Number(segment.walking.duration ?? 0) / 60),
          ),
          distanceMeters: Math.round(walkDistance),
          subSteps: (segment.walking.steps ?? [])
            .filter((step) => Boolean(step.instruction))
            .map((step) => ({
              instruction: String(step.instruction),
              distanceMeters: Math.round(Number(step.distance ?? 0)),
            })),
        });
      }
    }
    const busline = segment.bus?.buslines?.[0];
    if (busline) {
      const busCoords = amapPolylineToWgs(busline.polyline);
      coordinates.push(...busCoords);
      if (busCoords.length > 1) {
        segments.push({ mode: "TRANSIT", coordinates: busCoords });
      }
      const isSubway = /地铁|轨道/.test(
        `${busline.name ?? ""}${busline.type ?? ""}`,
      );
      const stops = (busline.via_stops ?? [])
        .map((stop) => stop.name)
        .filter((name): name is string => Boolean(name));
      steps.push({
        mode: isSubway ? "SUBWAY" : "BUS",
        instruction:
          `${busline.name ?? "公共交通"}${busline.direction ? ` · 往 ${busline.direction} 方向` : ""}`,
        durationMin: Math.max(
          1,
          Math.round(Number(busline.duration ?? 0) / 60),
        ),
        distanceMeters: Math.round(Number(busline.distance ?? 0)),
        lineName: busline.name,
        headsign: busline.direction,
        boardStop: busline.departure_stop?.name,
        alightStop: busline.arrival_stop?.name,
        stopCount:
          busline.via_num !== undefined
            ? Number(busline.via_num) + 1
            : stops.length > 0
              ? stops.length + 1
              : undefined,
        stops,
        ...(stops.length === 0
          ? { stopsNote: "高德未返回途经站列表，请以车内报站为准" }
          : {}),
      });
    }
  }

  const firstTransit = steps.find(
    (step) => step.mode === "SUBWAY" || step.mode === "BUS",
  );
  const durationMin = Math.max(1, Math.round(Number(transit.duration ?? 0) / 60));
  const distanceMeters = Math.round(Number(transit.distance ?? 0));
  return {
    mode: "TRANSIT",
    durationMin,
    distanceMeters,
    walkingMeters: steps
      .filter((step) => step.mode === "WALK")
      .reduce((sum, step) => sum + step.distanceMeters, 0),
    geometry: {
      type: "LineString",
      coordinates:
        coordinates.length > 1 ? coordinates : fallbackGeometry(from, to, 0.2),
    },
    summary: `${firstTransit?.lineName ?? "公共交通"} · 约 ${durationMin} 分钟 · ${formatKm(distanceMeters)}`,
    steps,
    ...(segments.length > 0 ? { segments } : {}),
    source: "amap",
  };
}

export async function getDirections(
  from: LatLng,
  to: LatLng,
  preference: TransitPreferenceLike = "TRANSIT",
  destination?: string,
): Promise<DirectionsResult> {
  const key = `${roundKey(from)}|${roundKey(to)}|${preference}|${destination ?? ""}`;
  const cached = getCached(directionsCache, key);
  if (cached) return cached;
  const pending = pendingDirections.get(key);
  if (pending) return pending;

  // 中国大陆优先高德；海外优先 Google（若配置）；都不可用时回退 Mapbox
  const useAmap =
    Boolean(AMAP_KEY) &&
    isMainlandChina(from.lat, from.lng) &&
    isMainlandChina(to.lat, to.lng);
  const useGoogle = !useAmap && googleMapsEnabled();
  const providerTag = useAmap
    ? "amap"
    : useGoogle
      ? "google+mapbox"
      : "mapbox";

  const modeCacheKey = (mode: DirectionMode) =>
    `directions:v3:${providerTag}:${mode}:` +
    `${from.lat.toFixed(4)},${from.lng.toFixed(4)}:` +
    `${to.lat.toFixed(4)},${to.lng.toFixed(4)}`;

  const loadOption = async (
    mode: DirectionMode,
    compute: () => Promise<DirectionOption>,
  ): Promise<DirectionOption> => {
    const stored = await readApiCache<DirectionOption>(modeCacheKey(mode));
    if (stored) return stored;
    const value = await compute();
    // 估算结果多为网络抖动导致，不写入 3 天持久缓存，便于自动重试
    if (value.source !== "estimate") {
      await writeApiCache(modeCacheKey(mode), value, DIRECTIONS_CACHE_TTL_MS);
    }
    return value;
  };

  const task = (async (): Promise<DirectionsResult> => {
    const straight = haversineMeters(from, to);
    if (straight < 40) {
      const geometry: RouteGeometry = {
        type: "LineString",
        coordinates: [
          [from.lng, from.lat],
          [to.lng, to.lat],
        ],
      };
      const zero = (mode: DirectionMode, label: string): DirectionOption => ({
        mode,
        durationMin: 0,
        distanceMeters: Math.round(straight),
        walkingMeters: 0,
        geometry,
        summary: `${label} · 已在同一位置`,
        steps: [],
        source: "estimate",
      });
      const value: DirectionsResult = {
        from,
        to,
        recommendedMode: "WALK",
        modes: {
          WALK: zero("WALK", "步行"),
          TRANSIT: zero("TRANSIT", "公共交通"),
          DRIVING: zero("DRIVING", "驾车"),
        },
      };
      setCached(directionsCache, key, value);
      return value;
    }

    const [walk, driving] = await Promise.all([
      loadOption("WALK", async () => {
        if (useAmap) {
          const amap = await amapDirections(from, to, "WALK").catch(
            () => null,
          );
          if (amap) return amap;
        }
        return buildWalk(from, to, straight);
      }),
      loadOption("DRIVING", async () => {
        if (useAmap) {
          const amap = await amapDirections(from, to, "DRIVING").catch(
            () => null,
          );
          if (amap) return amap;
        }
        return buildDriving(from, to, straight);
      }),
    ]);
    const transit = await loadOption("TRANSIT", async () => {
      if (useAmap) {
        const amap = await amapDirections(from, to, "TRANSIT").catch(
          () => null,
        );
        if (amap) return amap;
      }
      return buildTransit(from, to, straight, destination, driving);
    });

    const value: DirectionsResult = {
      from,
      to,
      recommendedMode: recommendMode(straight, preference),
      modes: { WALK: walk, TRANSIT: transit, DRIVING: driving },
    };
    // 仅在真实路网命中时缓存内存结果，网络抖动导致的估算结果不缓存，便于自动重试
    if (walk.source !== "estimate" && driving.source !== "estimate") {
      setCached(directionsCache, key, value);
    }
    return value;
  })();

  pendingDirections.set(key, task);
  try {
    return await task;
  } finally {
    pendingDirections.delete(key);
  }
}

/** 把内部历史值 TAXI / DRIVING 统一成导航模式 */
export function toDirectionMode(value: string): DirectionMode {
  if (value === "WALK") return "WALK";
  if (value === "TRANSIT") return "TRANSIT";
  return "DRIVING";
}

/** 把导航模式映射回数据库 transitMode（驾车沿用历史值 TAXI） */
export function toStoredMode(value: string): "WALK" | "TRANSIT" | "TAXI" | null {
  if (value === "WALK") return "WALK";
  if (value === "TRANSIT") return "TRANSIT";
  if (value === "TAXI" || value === "DRIVING") return "TAXI";
  return null;
}
