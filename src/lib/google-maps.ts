/**
 * Google Maps Platform 统一封装（服务端专用）。
 *
 * 覆盖三类能力：
 * 1. 地点解析 / 搜索：Places API (New) Text Search + Geocoding API；
 * 2. 附近搜索：Places API (New) Nearby Search（按 6 类节点标签映射 includedTypes）；
 * 3. 路线规划：Directions API（步行 / 驾车 / 公共交通）。
 *
 * 设计约定：
 * - Key 统一从这里读取，兼容 GOOGLE_MAPS_API_KEY / GOOGLE_MAPS_SERVER_KEY /
 *   NEXT_PUBLIC_GOOGLE_MAPS_API_KEY / VITE_GOOGLE_MAPS_API_KEY 四种常见命名；
 * - 未配置 Key、Key 无效（REQUEST_DENIED / 403）或网络失败时，所有方法都返回
 *   null / 空数组，由调用方回退到 Mapbox / OpenStreetMap / 内置城市表；
 * - 失败会被记录到 googleMapsStatus()，供接口返回 `provider` 与降级提示。
 */

const PLACES_TEXT_SEARCH_URL =
  "https://places.googleapis.com/v1/places:searchText";
const PLACES_NEARBY_URL =
  "https://places.googleapis.com/v1/places:searchNearby";
const GEOCODE_URL = "https://maps.googleapis.com/maps/api/geocode/json";

const PLACE_FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.primaryType",
  "places.types",
  "places.rating",
  "places.userRatingCount",
  "places.businessStatus",
  "places.currentOpeningHours.openNow",
].join(",");

const DEFAULT_TIMEOUT_MS = 6000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

/** 环境变量优先级：服务端专用变量优先于暴露到前端的变量 */
const KEY_ENV_ORDER = [
  "GOOGLE_MAPS_API_KEY",
  "GOOGLE_MAPS_SERVER_KEY",
  "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY",
  "VITE_GOOGLE_MAPS_API_KEY",
] as const;

export type GoogleMapsKeySource = (typeof KEY_ENV_ORDER)[number];

export interface GoogleMapsStatus {
  /** 是否读取到非空的 Key */
  configured: boolean;
  /** Key 来自哪个环境变量（未配置时为 null） */
  keySource: GoogleMapsKeySource | null;
  /** 最近一次失败的接口名，如 places:searchText */
  lastFailedEndpoint: string | null;
  /** 最近一次失败的可读原因（不含 Key 明文） */
  lastError: string | null;
  lastFailureAt: number | null;
}

let failureState: Omit<GoogleMapsStatus, "configured" | "keySource"> = {
  lastFailedEndpoint: null,
  lastError: null,
  lastFailureAt: null,
};

function cleanEnvValue(value: string | undefined): string {
  return (value ?? "").trim().replace(/^["']|["']$/g, "");
}

export function googleMapsKeySource(): GoogleMapsKeySource | null {
  for (const name of KEY_ENV_ORDER) {
    if (cleanEnvValue(process.env[name])) return name;
  }
  return null;
}

export function googleMapsKey(): string {
  for (const name of KEY_ENV_ORDER) {
    const value = cleanEnvValue(process.env[name]);
    if (value) return value;
  }
  return "";
}

export function googleMapsEnabled(): boolean {
  return googleMapsKey().length > 0;
}

/** Key 状态 + 最近失败信息（供接口返回降级提示，不含 Key 内容） */
export function googleMapsStatus(): GoogleMapsStatus {
  return {
    configured: googleMapsEnabled(),
    keySource: googleMapsKeySource(),
    ...failureState,
  };
}

function noteFailure(endpoint: string, error: string) {
  failureState = {
    lastFailedEndpoint: endpoint,
    lastError: error,
    lastFailureAt: Date.now(),
  };
  console.warn(`[google-maps] ${endpoint} 调用失败：${error}（已回退到兜底数据源）`);
}

function noteSuccess() {
  if (failureState.lastError) {
    failureState = {
      lastFailedEndpoint: null,
      lastError: null,
      lastFailureAt: null,
    };
  }
}

/* ------------------------------- 通用请求 -------------------------------- */

const memoryCache = new Map<string, { at: number; value: unknown }>();

function readCache<T>(key: string): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value as T;
}

function writeCache(key: string, value: unknown) {
  if (memoryCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest !== undefined) memoryCache.delete(oldest);
  }
  memoryCache.set(key, { at: Date.now(), value });
}

async function requestJson<T>(
  endpoint: string,
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T | null> {
  if (!googleMapsEnabled()) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) {
      // 尽量读出 Google 的错误说明，便于判断是 Key 无效、API 未启用还是配额问题
      let detail = `HTTP ${response.status}`;
      try {
        const text = await response.text();
        const parsed = JSON.parse(text) as {
          error?: { message?: string; status?: string };
        };
        const message = parsed.error?.message ?? parsed.error?.status;
        if (message) detail = message.slice(0, 160);
      } catch {
        // 非 JSON 响应时保留状态码
      }
      noteFailure(endpoint, detail);
      return null;
    }
    const json = (await response.json()) as T;
    noteSuccess();
    return json;
  } catch (error) {
    noteFailure(
      endpoint,
      error instanceof Error
        ? error.name === "AbortError"
          ? "请求超时"
          : error.message
        : "网络错误",
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------- 地点结构 -------------------------------- */

export interface GooglePlace {
  /** Google Place ID（可直接拼导航深链） */
  placeId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  types: string[];
  primaryType: string | null;
  rating: number | null;
  ratingCount: number | null;
  openNow: boolean | null;
}

interface RawGooglePlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  primaryType?: string;
  types?: string[];
  rating?: number;
  userRatingCount?: number;
  businessStatus?: string;
  currentOpeningHours?: { openNow?: boolean };
}

function toPlace(raw: RawGooglePlace): GooglePlace | null {
  const lat = raw.location?.latitude;
  const lng = raw.location?.longitude;
  const name = raw.displayName?.text?.trim();
  if (
    !raw.id ||
    !name ||
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    return null;
  }
  return {
    placeId: raw.id,
    name,
    address: raw.formattedAddress?.trim() || name,
    lat,
    lng,
    types: raw.types ?? [],
    primaryType: raw.primaryType ?? null,
    rating: typeof raw.rating === "number" ? raw.rating : null,
    ratingCount:
      typeof raw.userRatingCount === "number" ? raw.userRatingCount : null,
    openNow:
      typeof raw.currentOpeningHours?.openNow === "boolean"
        ? raw.currentOpeningHours.openNow
        : null,
  };
}

/* ---------------------------- 1. 地点文本搜索 ---------------------------- */

/**
 * Places API (New) Text Search：带城市 / 坐标上下文的地点解析。
 * 传 center 时用 locationBias 圆形范围提升同名地点命中率。
 */
export async function googleTextSearch(options: {
  query: string;
  center?: { lat: number; lng: number } | null;
  radius?: number;
  languageCode?: string;
  regionCode?: string;
  maxResults?: number;
  /** 限定类型，如 "restaurant" / "tourist_attraction" */
  includedType?: string;
}): Promise<GooglePlace[]> {
  const query = options.query.trim();
  if (!query) return [];

  const cacheKey = `text:${query}|${options.center?.lat.toFixed(3) ?? ""},${options.center?.lng.toFixed(3) ?? ""}|${options.languageCode ?? ""}|${options.includedType ?? ""}|${options.maxResults ?? 8}`;
  const cached = readCache<GooglePlace[]>(cacheKey);
  if (cached) return cached;

  const body: Record<string, unknown> = {
    textQuery: query,
    languageCode: options.languageCode ?? "zh-CN",
    maxResultCount: Math.min(Math.max(options.maxResults ?? 8, 1), 20),
  };
  if (options.regionCode) body.regionCode = options.regionCode;
  if (options.includedType) body.includedType = options.includedType;
  if (options.center) {
    body.locationBias = {
      circle: {
        center: {
          latitude: options.center.lat,
          longitude: options.center.lng,
        },
        radius: Math.min(Math.max(options.radius ?? 8000, 500), 50000),
      },
    };
  }

  const json = await requestJson<{ places?: RawGooglePlace[] }>(
    "places:searchText",
    PLACES_TEXT_SEARCH_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": googleMapsKey(),
        "X-Goog-FieldMask": PLACE_FIELD_MASK,
      },
      body: JSON.stringify(body),
    },
  );
  const places = (json?.places ?? [])
    .map(toPlace)
    .filter((place): place is GooglePlace => place !== null);
  if (places.length > 0) writeCache(cacheKey, places);
  return places;
}

/* ------------------------- 2. 附近搜索 Nearby Search ---------------------- */

/** 6 类节点标签 → Google Places 类型映射 */
export const GOOGLE_NEARBY_CATEGORIES = {
  ATTRACTION: {
    label: "景点",
    includedTypes: ["tourist_attraction", "museum", "park", "art_gallery"],
  },
  RESTAURANT: {
    label: "餐厅",
    includedTypes: ["restaurant", "cafe", "bakery"],
  },
  SHOPPING: {
    label: "购物",
    includedTypes: ["shopping_mall", "store", "supermarket"],
  },
  SHOW: {
    label: "演出",
    includedTypes: ["performing_arts_theater", "movie_theater"],
  },
  HOTEL: {
    label: "酒店",
    includedTypes: ["hotel", "lodging"],
  },
  TRANSPORT: {
    label: "交通",
    includedTypes: [
      "subway_station",
      "bus_station",
      "train_station",
      "light_rail_station",
    ],
  },
} as const;

export type GoogleNearbyCategory = keyof typeof GOOGLE_NEARBY_CATEGORIES;

export function isGoogleNearbyCategory(
  value: string,
): value is GoogleNearbyCategory {
  return Object.prototype.hasOwnProperty.call(
    GOOGLE_NEARBY_CATEGORIES,
    value,
  );
}

/**
 * Places API (New) Nearby Search：以坐标为中心按半径 + 标签检索真实地点。
 * 未传 category 时按「景点 + 餐厅 + 购物」混合检索。
 */
export async function googleNearbySearch(options: {
  lat: number;
  lng: number;
  radius?: number;
  category?: GoogleNearbyCategory | null;
  languageCode?: string;
  maxResults?: number;
}): Promise<GooglePlace[]> {
  if (!googleMapsEnabled()) return [];

  const radius = Math.min(Math.max(options.radius ?? 800, 50), 50000);
  const category = options.category ?? null;
  const includedTypes = category
    ? [...GOOGLE_NEARBY_CATEGORIES[category].includedTypes]
    : ["tourist_attraction", "restaurant", "shopping_mall", "cafe"];

  const cacheKey = `nearby:${options.lat.toFixed(4)},${options.lng.toFixed(4)}|${radius}|${category ?? "mixed"}|${options.languageCode ?? ""}`;
  const cached = readCache<GooglePlace[]>(cacheKey);
  if (cached) return cached;

  const json = await requestJson<{ places?: RawGooglePlace[] }>(
    "places:searchNearby",
    PLACES_NEARBY_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": googleMapsKey(),
        "X-Goog-FieldMask": PLACE_FIELD_MASK,
      },
      body: JSON.stringify({
        includedTypes,
        maxResultCount: Math.min(Math.max(options.maxResults ?? 12, 1), 20),
        rankPreference: "DISTANCE",
        languageCode: options.languageCode ?? "zh-CN",
        locationRestriction: {
          circle: {
            center: { latitude: options.lat, longitude: options.lng },
            radius,
          },
        },
      }),
    },
  );
  const places = (json?.places ?? [])
    .map(toPlace)
    .filter((place): place is GooglePlace => place !== null);
  if (places.length > 0) writeCache(cacheKey, places);
  return places;
}

/* --------------------------- 3. 地理编码 Geocoding ------------------------ */

export interface GoogleGeocodeResult {
  placeId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  types: string[];
  country: string;
  region: string | null;
  locality: string | null;
}

interface RawGeocodeResult {
  place_id?: string;
  formatted_address?: string;
  types?: string[];
  geometry?: { location?: { lat?: number; lng?: number } };
  address_components?: {
    long_name?: string;
    short_name?: string;
    types?: string[];
  }[];
}

function pickComponent(
  components: RawGeocodeResult["address_components"],
  type: string,
): string | null {
  const found = (components ?? []).find((item) =>
    (item.types ?? []).includes(type),
  );
  return found?.long_name ?? null;
}

/** Geocoding API：城市 / 国家 / 详细地址解析 */
export async function googleGeocode(options: {
  query: string;
  language?: string;
  region?: string;
  limit?: number;
}): Promise<GoogleGeocodeResult[]> {
  const query = options.query.trim();
  if (!query) return [];

  const cacheKey = `geo:${query}|${options.language ?? ""}|${options.region ?? ""}`;
  const cached = readCache<GoogleGeocodeResult[]>(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({
    address: query,
    language: options.language ?? "zh-CN",
    key: googleMapsKey(),
  });
  if (options.region) params.set("region", options.region);

  const json = await requestJson<{
    status?: string;
    error_message?: string;
    results?: RawGeocodeResult[];
  }>("Geocoding", `${GEOCODE_URL}?${params.toString()}`, { method: "GET" });

  if (json?.status && json.status !== "OK" && json.status !== "ZERO_RESULTS") {
    noteFailure("Geocoding", `${json.status}${json.error_message ? ` · ${json.error_message}` : ""}`);
    return [];
  }

  const results = (json?.results ?? [])
    .map((item) => {
      const lat = item.geometry?.location?.lat;
      const lng = item.geometry?.location?.lng;
      if (
        typeof lat !== "number" ||
        typeof lng !== "number" ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lng)
      ) {
        return null;
      }
      const components = item.address_components;
      const locality =
        pickComponent(components, "locality") ??
        pickComponent(components, "administrative_area_level_2") ??
        pickComponent(components, "sublocality");
      const region =
        pickComponent(components, "administrative_area_level_1");
      const country = pickComponent(components, "country") ?? "";
      const name =
        locality || region || country || item.formatted_address || query;
      return {
        placeId: item.place_id ?? `${lat},${lng}`,
        name,
        address: item.formatted_address ?? name,
        lat,
        lng,
        types: item.types ?? [],
        country,
        region,
        locality,
      } satisfies GoogleGeocodeResult;
    })
    .filter((item): item is GoogleGeocodeResult => item !== null)
    .slice(0, Math.min(Math.max(options.limit ?? 6, 1), 12));

  if (results.length > 0) writeCache(cacheKey, results);
  return results;
}

/* ----------------------------- 4. 路线规划 ------------------------------- */

export type GoogleTravelMode = "WALK" | "DRIVING" | "TRANSIT";

export interface GoogleRouteStep {
  travelMode: "WALK" | "TRANSIT";
  instruction: string;
  distanceMeters: number;
  durationMin: number;
  coordinates: [number, number][];
  /** 乘车段的交通工具（步行段为 null） */
  vehicle: "SUBWAY" | "BUS" | null;
  lineName: string | null;
  headsign: string | null;
  boardStop: string | null;
  alightStop: string | null;
  stopCount: number | null;
}

export interface GoogleRouteLeg {
  distanceMeters: number;
  durationMin: number;
  coordinates: [number, number][];
  steps: GoogleRouteStep[];
  summary: string;
}

function decodePolyline(encoded: string): [number, number][] {
  const coordinates: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    coordinates.push([lng / 1e5, lat / 1e5]);
  }
  return coordinates;
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Routes API 的时长字段形如 "672s" */
function parseSeconds(value: string | undefined): number {
  if (!value) return 0;
  const seconds = Number(value.replace(/s$/, ""));
  return Number.isFinite(seconds) ? Math.round(seconds) : 0;
}

interface RawRouteStep {
  travelMode?: string;
  distanceMeters?: number;
  staticDuration?: string;
  navigationInstruction?: { instructions?: string; maneuver?: string };
  polyline?: { encodedPolyline?: string };
  transitDetails?: {
    stopCount?: number;
    headsign?: string;
    stopDetails?: {
      departureStop?: { name?: string };
      arrivalStop?: { name?: string };
    };
    transitLine?: {
      name?: string;
      nameShort?: string;
      vehicle?: { type?: string };
    };
  };
}

const ROUTES_FIELD_MASK = [
  "routes.duration",
  "routes.distanceMeters",
  "routes.polyline.encodedPolyline",
  "routes.legs.steps.travelMode",
  "routes.legs.steps.navigationInstruction",
  "routes.legs.steps.distanceMeters",
  "routes.legs.steps.staticDuration",
  "routes.legs.steps.polyline.encodedPolyline",
  "routes.legs.steps.transitDetails",
].join(",");

function vehicleMode(type: string | undefined): "SUBWAY" | "BUS" {
  if (!type) return "BUS";
  return /SUBWAY|RAIL|TRAIN|TRAM|LIGHT_RAIL|COMMUTER/i.test(type)
    ? "SUBWAY"
    : "BUS";
}

/**
 * Routes API（computeRoutes）：起终点距离 / 耗时 / 真实折线。
 * - WALK / DRIVING：官方步道与车行道，含逐段导航指令；
 * - TRANSIT：官方公交方案（线路名、上下车站、站数、步行接驳分段）。
 */
export async function googleRoute(options: {
  from: { lat: number; lng: number };
  to: { lat: number; lng: number };
  mode?: GoogleTravelMode;
  language?: string;
  departureTime?: Date;
}): Promise<GoogleRouteLeg | null> {
  if (!googleMapsEnabled()) return null;
  const mode = options.mode ?? "WALK";
  const cacheKey = `route:v2:${mode}:${options.from.lat.toFixed(4)},${options.from.lng.toFixed(4)}:${options.to.lat.toFixed(4)},${options.to.lng.toFixed(4)}`;
  const cached = readCache<GoogleRouteLeg>(cacheKey);
  if (cached) return cached;

  const travelMode =
    mode === "WALK" ? "WALK" : mode === "DRIVING" ? "DRIVE" : "TRANSIT";
  const body: Record<string, unknown> = {
    origin: {
      location: {
        latLng: {
          latitude: options.from.lat,
          longitude: options.from.lng,
        },
      },
    },
    destination: {
      location: {
        latLng: { latitude: options.to.lat, longitude: options.to.lng },
      },
    },
    travelMode,
    computeAlternativeRoutes: false,
    languageCode: options.language ?? "zh-CN",
    units: "METRIC",
  };
  if (mode === "DRIVING") body.routingPreference = "TRAFFIC_AWARE_OPTIMAL";
  if (mode === "TRANSIT") {
    body.departureTime = (
      options.departureTime ?? new Date(Date.now() + 60_000)
    ).toISOString();
  }

  const json = await requestJson<{
    routes?: {
      duration?: string;
      distanceMeters?: number;
      polyline?: { encodedPolyline?: string };
      legs?: { steps?: RawRouteStep[] }[];
    }[];
  }>(
    "Routes",
    "https://routes.googleapis.com/directions/v2:computeRoutes",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": googleMapsKey(),
        "X-Goog-FieldMask": ROUTES_FIELD_MASK,
      },
      body: JSON.stringify(body),
    },
  );

  const route = json?.routes?.[0];
  if (!route) return null;

  const steps: GoogleRouteStep[] = (route.legs?.[0]?.steps ?? []).map(
    (step) => {
      const isTransit = step.travelMode === "TRANSIT";
      const details = step.transitDetails;
      const lineName =
        details?.transitLine?.nameShort ??
        details?.transitLine?.name ??
        (isTransit ? "公共交通" : null);
      const instruction = isTransit
        ? `${lineName ?? "公共交通"}${details?.headsign ? ` · 往 ${details.headsign} 方向` : ""}`
        : stripHtml(
            step.navigationInstruction?.instructions ??
              (mode === "DRIVING" ? "继续行驶" : "继续步行"),
          );
      const points = step.polyline?.encodedPolyline;
      return {
        travelMode: isTransit ? "TRANSIT" : "WALK",
        instruction,
        distanceMeters: Math.round(step.distanceMeters ?? 0),
        durationMin: Math.max(1, Math.round(parseSeconds(step.staticDuration) / 60)),
        coordinates: points ? decodePolyline(points) : [],
        vehicle: isTransit
          ? vehicleMode(details?.transitLine?.vehicle?.type)
          : null,
        lineName: isTransit ? lineName : null,
        headsign: details?.headsign ?? null,
        boardStop: details?.stopDetails?.departureStop?.name ?? null,
        alightStop: details?.stopDetails?.arrivalStop?.name ?? null,
        stopCount:
          typeof details?.stopCount === "number" ? details.stopCount : null,
      } satisfies GoogleRouteStep;
    },
  );

  const encoded = route.polyline?.encodedPolyline;
  const coordinates = encoded ? decodePolyline(encoded) : [];
  const firstTransit = steps.find((step) => step.travelMode === "TRANSIT");
  const value: GoogleRouteLeg = {
    distanceMeters: Math.round(route.distanceMeters ?? 0),
    durationMin: Math.max(1, Math.round(parseSeconds(route.duration) / 60)),
    coordinates:
      coordinates.length > 1
        ? coordinates
        : ([
            [options.from.lng, options.from.lat],
            [options.to.lng, options.to.lat],
          ] as [number, number][]),
    steps,
    summary: firstTransit
      ? `${firstTransit.vehicle === "SUBWAY" ? "地铁" : "公交"} ${firstTransit.lineName ?? ""}`.trim()
      : mode === "DRIVING"
        ? "驾车路线"
        : "步行路线",
  };
  writeCache(cacheKey, value);
  return value;
}

/** 供接口统一返回的降级提示文案（Key 未配置 / 失效时） */
export function googleMapsFallbackNotice(
  status: GoogleMapsStatus = googleMapsStatus(),
): string | null {
  if (!status.configured) {
    return "未配置 Google Maps API Key，已使用开源数据源兜底";
  }
  if (status.lastError) {
    return `Google Maps 暂不可用（${status.lastError}），已自动回退兜底数据源`;
  }
  return null;
}