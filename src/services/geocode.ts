/**
 * 全球目的地地理编码。
 * - 优先 Google Geocoding / Places（配置 GOOGLE_MAPS_API_KEY 时，带城市上下文最准）；
 * - 其次 Mapbox Geocoding v6（支持中文 / 英文 / 当地语言）；
 * - 无 Key 或请求失败时回退 Nominatim（OSM 免费接口）；
 * - 全部外部服务不可用时，用内置热门城市表兜底，保证「零付费 Key 也能用」。
 *
 * 返回统一结构，供「新建全球旅程」弹窗与后端创建接口共用。
 */

import {
  googleGeocode,
  googleMapsStatus,
  googleTextSearch,
  type GoogleMapsStatus,
} from "@/src/lib/google-maps";

const MAPBOX_GEOCODE_URL = "https://api.mapbox.com/search/geocode/v6/forward";
const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const USER_AGENT =
  "TripFlow/0.1 (travel itinerary demo; contact: dev@tripflow.local)";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface GeoPlace {
  id: string;
  /** 展示用城市 / 国家名（中文优先） */
  name: string;
  /** 当地语言名称，如 東京 / 서울 / Paris */
  localName: string | null;
  country: string;
  region: string | null;
  address: string;
  lat: number;
  lng: number;
  /** country | region | place | locality | district | poi | address */
  kind: string;
  /** Google Place ID（仅 source = google 时有值，可直接拼导航深链） */
  placeId?: string | null;
  source: "google" | "mapbox" | "nominatim" | "preset";
}

interface PresetCity {
  zh: string;
  local: string;
  en: string;
  country: string;
  lat: number;
  lng: number;
  kind?: "city" | "country";
}

/** 离线兜底：高频全球目的地（真实中心坐标） */
const PRESET_CITIES: PresetCity[] = [
  { zh: "东京", local: "東京", en: "Tokyo", country: "日本", lat: 35.6812, lng: 139.7671 },
  { zh: "大阪", local: "大阪", en: "Osaka", country: "日本", lat: 34.6937, lng: 135.5023 },
  { zh: "京都", local: "京都", en: "Kyoto", country: "日本", lat: 35.0116, lng: 135.7681 },
  { zh: "札幌", local: "札幌", en: "Sapporo", country: "日本", lat: 43.0618, lng: 141.3545 },
  { zh: "首尔", local: "서울", en: "Seoul", country: "韩国", lat: 37.5665, lng: 126.978 },
  { zh: "釜山", local: "부산", en: "Busan", country: "韩国", lat: 35.1796, lng: 129.0756 },
  { zh: "济州", local: "제주", en: "Jeju", country: "韩国", lat: 33.4996, lng: 126.5312 },
  { zh: "北京", local: "北京", en: "Beijing", country: "中国", lat: 39.9042, lng: 116.4074 },
  { zh: "上海", local: "上海", en: "Shanghai", country: "中国", lat: 31.2304, lng: 121.4737 },
  { zh: "成都", local: "成都", en: "Chengdu", country: "中国", lat: 30.5728, lng: 104.0668 },
  { zh: "杭州", local: "杭州", en: "Hangzhou", country: "中国", lat: 30.2741, lng: 120.1551 },
  { zh: "西安", local: "西安", en: "Xi'an", country: "中国", lat: 34.3416, lng: 108.9398 },
  { zh: "重庆", local: "重庆", en: "Chongqing", country: "中国", lat: 29.563, lng: 106.5516 },
  { zh: "广州", local: "广州", en: "Guangzhou", country: "中国", lat: 23.1291, lng: 113.2644 },
  { zh: "深圳", local: "深圳", en: "Shenzhen", country: "中国", lat: 22.5431, lng: 114.0579 },
  { zh: "香港", local: "香港", en: "Hong Kong", country: "中国", lat: 22.3193, lng: 114.1694 },
  { zh: "台北", local: "臺北", en: "Taipei", country: "中国台湾", lat: 25.033, lng: 121.5654 },
  { zh: "新加坡", local: "Singapore", en: "Singapore", country: "新加坡", lat: 1.3521, lng: 103.8198 },
  { zh: "曼谷", local: "กรุงเทพ", en: "Bangkok", country: "泰国", lat: 13.7563, lng: 100.5018 },
  { zh: "清迈", local: "เชียงใหม่", en: "Chiang Mai", country: "泰国", lat: 18.7883, lng: 98.9853 },
  { zh: "巴厘岛", local: "Bali", en: "Bali", country: "印度尼西亚", lat: -8.4095, lng: 115.1889 },
  { zh: "吉隆坡", local: "Kuala Lumpur", en: "Kuala Lumpur", country: "马来西亚", lat: 3.139, lng: 101.6869 },
  { zh: "河内", local: "Hà Nội", en: "Hanoi", country: "越南", lat: 21.0278, lng: 105.8342 },
  { zh: "胡志明市", local: "Hồ Chí Minh", en: "Ho Chi Minh City", country: "越南", lat: 10.8231, lng: 106.6297 },
  { zh: "巴黎", local: "Paris", en: "Paris", country: "法国", lat: 48.8566, lng: 2.3522 },
  { zh: "伦敦", local: "London", en: "London", country: "英国", lat: 51.5072, lng: -0.1276 },
  { zh: "罗马", local: "Roma", en: "Rome", country: "意大利", lat: 41.9028, lng: 12.4964 },
  { zh: "米兰", local: "Milano", en: "Milan", country: "意大利", lat: 45.4642, lng: 9.19 },
  { zh: "威尼斯", local: "Venezia", en: "Venice", country: "意大利", lat: 45.4408, lng: 12.3155 },
  { zh: "巴塞罗那", local: "Barcelona", en: "Barcelona", country: "西班牙", lat: 41.3874, lng: 2.1686 },
  { zh: "马德里", local: "Madrid", en: "Madrid", country: "西班牙", lat: 40.4168, lng: -3.7038 },
  { zh: "柏林", local: "Berlin", en: "Berlin", country: "德国", lat: 52.52, lng: 13.405 },
  { zh: "慕尼黑", local: "München", en: "Munich", country: "德国", lat: 48.1351, lng: 11.582 },
  { zh: "阿姆斯特丹", local: "Amsterdam", en: "Amsterdam", country: "荷兰", lat: 52.3676, lng: 4.9041 },
  { zh: "苏黎世", local: "Zürich", en: "Zurich", country: "瑞士", lat: 47.3769, lng: 8.5417 },
  { zh: "维也纳", local: "Wien", en: "Vienna", country: "奥地利", lat: 48.2082, lng: 16.3738 },
  { zh: "布拉格", local: "Praha", en: "Prague", country: "捷克", lat: 50.0755, lng: 14.4378 },
  { zh: "里斯本", local: "Lisboa", en: "Lisbon", country: "葡萄牙", lat: 38.7223, lng: -9.1393 },
  { zh: "雷克雅未克", local: "Reykjavík", en: "Reykjavik", country: "冰岛", lat: 64.1466, lng: -21.9426 },
  { zh: "纽约", local: "New York", en: "New York", country: "美国", lat: 40.7128, lng: -74.006 },
  { zh: "洛杉矶", local: "Los Angeles", en: "Los Angeles", country: "美国", lat: 34.0522, lng: -118.2437 },
  { zh: "旧金山", local: "San Francisco", en: "San Francisco", country: "美国", lat: 37.7749, lng: -122.4194 },
  { zh: "西雅图", local: "Seattle", en: "Seattle", country: "美国", lat: 47.6062, lng: -122.3321 },
  { zh: "温哥华", local: "Vancouver", en: "Vancouver", country: "加拿大", lat: 49.2827, lng: -123.1207 },
  { zh: "多伦多", local: "Toronto", en: "Toronto", country: "加拿大", lat: 43.6532, lng: -79.3832 },
  { zh: "悉尼", local: "Sydney", en: "Sydney", country: "澳大利亚", lat: -33.8688, lng: 151.2093 },
  { zh: "墨尔本", local: "Melbourne", en: "Melbourne", country: "澳大利亚", lat: -37.8136, lng: 144.9631 },
  { zh: "奥克兰", local: "Auckland", en: "Auckland", country: "新西兰", lat: -36.8509, lng: 174.7645 },
  { zh: "迪拜", local: "دبي", en: "Dubai", country: "阿联酋", lat: 25.2048, lng: 55.2708 },
  { zh: "伊斯坦布尔", local: "İstanbul", en: "Istanbul", country: "土耳其", lat: 41.0082, lng: 28.9784 },
  { zh: "开罗", local: "القاهرة", en: "Cairo", country: "埃及", lat: 30.0444, lng: 31.2357 },
  { zh: "开普敦", local: "Cape Town", en: "Cape Town", country: "南非", lat: -33.9249, lng: 18.4241 },
  { zh: "冰岛", local: "Ísland", en: "Iceland", country: "冰岛", lat: 64.9631, lng: -19.0208, kind: "country" },
  { zh: "日本", local: "日本", en: "Japan", country: "日本", lat: 36.2048, lng: 138.2529, kind: "country" },
  { zh: "韩国", local: "대한민국", en: "South Korea", country: "韩国", lat: 36.5, lng: 127.9667, kind: "country" },
  { zh: "法国", local: "France", en: "France", country: "法国", lat: 46.2276, lng: 2.2137, kind: "country" },
];

const cache = new Map<string, { at: number; places: GeoPlace[] }>();
let lastNominatimAt = 0;

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.sqrt(h)));
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

function mapboxToken(): string {
  return (process.env.NEXT_PUBLIC_MAPBOX_TOKEN ?? "").trim();
}

/* ------------------------------ Google 优先 ------------------------------ */

function googleKindFromTypes(types: string[], fallback: string): string {
  if (types.includes("country")) return "country";
  if (types.includes("administrative_area_level_1")) return "region";
  if (types.includes("locality")) return "locality";
  if (types.includes("sublocality") || types.includes("neighborhood")) {
    return "district";
  }
  if (
    types.includes("point_of_interest") ||
    types.includes("establishment") ||
    types.includes("tourist_attraction")
  ) {
    return "poi";
  }
  if (types.some((type) => type.startsWith("street") || type === "premise")) {
    return "address";
  }
  return fallback;
}

/** Google Geocoding 结果 → 统一 GeoPlace（城市级联想） */
async function googleDestinationPlaces(query: string): Promise<GeoPlace[]> {
  if (!googleMapsStatus().configured) return [];
  const results = await googleGeocode({
    query,
    language: "zh-CN",
    limit: 6,
  }).catch(() => []);
  return results.map((item) => ({
    id: `gg-${item.placeId}`,
    name: item.name,
    localName: null,
    country: item.country,
    region: item.region && item.region !== item.name ? item.region : null,
    address: item.address,
    lat: item.lat,
    lng: item.lng,
    kind: googleKindFromTypes(item.types, "place"),
    placeId: item.placeId,
    source: "google" as const,
  }));
}

/** Google Places 文本搜索 → 统一 GeoPlace（具体 POI / 地址解析） */
async function googlePlaceCandidates(
  query: string,
  center?: { lat: number; lng: number } | null,
): Promise<GeoPlace[]> {
  if (!googleMapsStatus().configured) return [];
  const places = await googleTextSearch({
    query,
    center,
    radius: center ? 30000 : undefined,
    languageCode: "zh-CN",
    maxResults: 6,
  }).catch(() => []);
  return places.map((place) => ({
    id: `gg-${place.placeId}`,
    name: place.name,
    localName: null,
    country: "",
    region: null,
    address: place.address,
    lat: place.lat,
    lng: place.lng,
    kind: googleKindFromTypes(place.types, "poi"),
    placeId: place.placeId,
    source: "google" as const,
  }));
}

/** 当前地理编码数据源状态（供接口返回降级提示） */
export function geocodeProviderStatus(): {
  google: GoogleMapsStatus;
  mapbox: boolean;
} {
  return {
    google: googleMapsStatus(),
    mapbox: mapboxToken().length > 0,
  };
}

interface MapboxFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    mapbox_id?: string;
    feature_type?: string;
    name?: string;
    name_preferred?: string;
    place_formatted?: string;
    full_address?: string;
    coordinates?: { longitude?: number; latitude?: number };
    context?: {
      country?: { name?: string; country_code?: string };
      region?: { name?: string };
      place?: { name?: string };
      locality?: { name?: string };
    };
  };
}

async function mapboxForward(
  query: string,
  options: {
    types?: string;
    proximity?: { lat: number; lng: number };
    limit?: number;
  } = {},
): Promise<GeoPlace[]> {
  const token = mapboxToken();
  if (!token) return [];

  const params = new URLSearchParams({
    q: query,
    access_token: token,
    language: "zh-Hans",
    limit: String(options.limit ?? 8),
    autocomplete: "true",
  });
  if (options.types) params.set("types", options.types);
  if (options.proximity) {
    params.set(
      "proximity",
      `${options.proximity.lng},${options.proximity.lat}`,
    );
  }

  try {
    const response = await fetchWithTimeout(
      `${MAPBOX_GEOCODE_URL}?${params.toString()}`,
      {},
      4500,
    );
    if (!response.ok) return [];
    const json = (await response.json()) as { features?: MapboxFeature[] };
    return (json.features ?? [])
      .map((feature) => {
        const props = feature.properties ?? {};
        const lng =
          feature.geometry?.coordinates?.[0] ?? props.coordinates?.longitude;
        const lat =
          feature.geometry?.coordinates?.[1] ?? props.coordinates?.latitude;
        if (typeof lat !== "number" || typeof lng !== "number") return null;
        const name = props.name_preferred ?? props.name;
        if (!name) return null;
        const country = props.context?.country?.name ?? "";
        const region =
          props.context?.region?.name ??
          props.context?.place?.name ??
          props.context?.locality?.name ??
          null;
        const place: GeoPlace = {
          id: `mb-${props.mapbox_id ?? `${lat}-${lng}`}`,
          name,
          localName:
            props.name && props.name !== name ? props.name : null,
          country,
          region: region && region !== name ? region : null,
          address:
            props.full_address ??
            props.place_formatted ??
            [name, region, country].filter(Boolean).join(", "),
          lat,
          lng,
          kind: props.feature_type ?? "place",
          source: "mapbox",
        };
        return place;
      })
      .filter((place): place is GeoPlace => place !== null);
  } catch {
    return [];
  }
}

interface NominatimItem {
  place_id: number;
  lat: string;
  lon: string;
  name?: string;
  display_name: string;
  class?: string;
  type?: string;
  addresstype?: string;
  namedetails?: Record<string, string>;
  address?: Record<string, string>;
}

const NOMINATIM_SKIP_TYPES = new Set([
  "house",
  "road",
  "street",
  "path",
  "footway",
  "building",
  "postcode",
  "bus_stop",
  "restaurant",
  "cafe",
]);

async function nominatimSearch(
  query: string,
  options: {
    viewbox?: { minLat: number; maxLat: number; minLng: number; maxLng: number };
    bounded?: boolean;
    limit?: number;
  } = {},
): Promise<GeoPlace[]> {
  const wait = Math.max(0, 1000 - (Date.now() - lastNominatimAt));
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastNominatimAt = Date.now();

  const params = new URLSearchParams({
    format: "jsonv2",
    q: query,
    "accept-language": "zh-CN,zh,en",
    addressdetails: "1",
    namedetails: "1",
    limit: String(options.limit ?? 8),
  });
  if (options.viewbox) {
    const { minLat, maxLat, minLng, maxLng } = options.viewbox;
    params.set("viewbox", `${minLng},${maxLat},${maxLng},${minLat}`);
    params.set("bounded", options.bounded ? "1" : "0");
  }

  try {
    const response = await fetchWithTimeout(
      `${NOMINATIM_URL}?${params.toString()}`,
      {
        headers: {
          "User-Agent": USER_AGENT,
          "Accept-Language": "zh-CN,zh,en",
        },
      },
      6000,
    );
    if (!response.ok) return [];
    const items = (await response.json()) as NominatimItem[];
    return items
      .filter((item) => {
        const type = item.addresstype ?? item.type ?? "";
        return !NOMINATIM_SKIP_TYPES.has(type);
      })
      .map((item) => {
        const details = item.namedetails ?? {};
        const address = item.address ?? {};
        const name =
          details["name:zh"] ??
          details["name:zh-Hans"] ??
          item.name ??
          item.display_name.split(",")[0];
        const localName =
          details["name"] ??
          details["name:ja"] ??
          details["name:ko"] ??
          details["name:fr"] ??
          details["name:en"] ??
          null;
        const country = address.country ?? "";
        const region =
          address.state ?? address.province ?? address.region ?? null;
        const place: GeoPlace = {
          id: `osm-${item.place_id}`,
          name,
          localName: localName && localName !== name ? localName : null,
          country,
          region: region && region !== name ? region : null,
          address: item.display_name,
          lat: Number(item.lat),
          lng: Number(item.lon),
          kind: item.addresstype ?? item.type ?? "place",
          source: "nominatim",
        };
        return place;
      })
      .filter(
        (place) =>
          Number.isFinite(place.lat) &&
          Number.isFinite(place.lng) &&
          place.name.length > 0,
      );
  } catch {
    return [];
  }
}

function presetMatches(query: string): GeoPlace[] {
  const q = normalize(query);
  if (q.length < 1) return [];
  const scored: { score: number; place: GeoPlace }[] = [];
  for (const city of PRESET_CITIES) {
    const tokens = [city.zh, city.en, city.local].map(normalize);
    let score = -1;
    tokens.forEach((token, index) => {
      if (!token) return;
      if (token === q) score = Math.max(score, index === 0 ? 0 : 1);
      else if (token.startsWith(q) || q.startsWith(token)) {
        score = Math.max(score, 2 + index);
      } else if (token.includes(q) || q.includes(token)) {
        score = Math.max(score, 5 + index);
      }
    });
    if (score < 0) continue;
    scored.push({
      score,
      place: {
        id: `preset-${city.en.toLowerCase().replace(/\s+/g, "-")}`,
        name: city.zh,
        localName: city.local !== city.zh ? city.local : city.en,
        country: city.country,
        region: null,
        address: `${city.zh} · ${city.country}`,
        lat: city.lat,
        lng: city.lng,
        kind: city.kind ?? "city",
        source: "preset",
      },
    });
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .map((entry) => entry.place);
}

function dedupe(places: GeoPlace[]): GeoPlace[] {
  const result: GeoPlace[] = [];
  for (const place of places) {
    const duplicate = result.find((candidate) => {
      const distance = haversineMeters(
        candidate.lat,
        candidate.lng,
        place.lat,
        place.lng,
      );
      return (
        distance < 3000 ||
        normalize(candidate.name) === normalize(place.name)
      );
    });
    if (duplicate) {
      if (!duplicate.localName && place.localName) {
        duplicate.localName = place.localName;
      }
      if (!duplicate.country && place.country) {
        duplicate.country = place.country;
      }
      if (!duplicate.region && place.region) {
        duplicate.region = place.region;
      }
      continue;
    }
    result.push({ ...place });
  }
  return result;
}

/** 全球目的地联想：中英文 / 当地语言均可命中 */
export async function searchDestinations(query: string): Promise<GeoPlace[]> {
  const q = query.trim();
  if (q.length < 1) return [];

  const cacheKey = `dest:${normalize(q)}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.places;

  const [google, mapbox, nominatim] = await Promise.all([
    googleDestinationPlaces(q).catch(() => [] as GeoPlace[]),
    mapboxForward(q, {
      types: "country,region,place,locality,district,neighborhood",
    }).catch(() => []),
    nominatimSearch(q, { limit: 8 }).catch(() => []),
  ]);

  // 中文城市名（如「罗马」）在通用检索里可能先命中同前缀的国家 / 地区，
  // 已收录城市优先用内置坐标准确命中，避免「罗马 → 罗马尼亚」这类跑偏。
  const preset = presetMatches(q);
  const exactPreset = preset.filter(
    (place) =>
      normalize(place.name) === normalize(q) ||
      normalize(place.localName ?? "") === normalize(q),
  );
  const places = dedupe([
    ...exactPreset,
    ...google,
    ...mapbox,
    ...nominatim,
    ...preset,
  ]).slice(0, 10);
  if (places.length > 0) cache.set(cacheKey, { at: Date.now(), places });
  return places;
}

/**
 * 把「机场 / 酒店」这类具体地点解析成坐标：
 * 先按目的地中心附近的 POI 检索，再退回通用目的地检索。
 */
export async function geocodeNearby(
  query: string,
  center?: { lat: number; lng: number } | null,
): Promise<GeoPlace | null> {
  const q = query.trim();
  if (!q) return null;

  if (center) {
    const googleNearby = await googlePlaceCandidates(q, center).catch(
      () => [] as GeoPlace[],
    );
    if (googleNearby.length > 0) {
      return [...googleNearby].sort(
        (a, b) =>
          haversineMeters(center.lat, center.lng, a.lat, a.lng) -
          haversineMeters(center.lat, center.lng, b.lat, b.lng),
      )[0];
    }

    const nearby = await mapboxForward(q, {
      types: "poi,address,place,locality",
      proximity: center,
      limit: 5,
    }).catch(() => [] as GeoPlace[]);
    if (nearby.length > 0) {
      return [...nearby].sort(
        (a, b) =>
          haversineMeters(center.lat, center.lng, a.lat, a.lng) -
          haversineMeters(center.lat, center.lng, b.lat, b.lng),
      )[0];
    }

    const delta = 0.35;
    const osmNearby = await nominatimSearch(q, {
      viewbox: {
        minLat: center.lat - delta,
        maxLat: center.lat + delta,
        minLng: center.lng - delta,
        maxLng: center.lng + delta,
      },
      bounded: true,
      limit: 5,
    }).catch(() => [] as GeoPlace[]);
    if (osmNearby.length > 0) return osmNearby[0];
  }

  const places = await searchDestinations(q);
  if (places.length === 0) return null;
  if (!center) return places[0];
  return [...places].sort(
    (a, b) =>
      haversineMeters(center.lat, center.lng, a.lat, a.lng) -
      haversineMeters(center.lat, center.lng, b.lat, b.lng),
  )[0];
}
