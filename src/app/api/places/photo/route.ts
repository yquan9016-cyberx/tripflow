import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { readApiCache, writeApiCache } from "@/src/services/apiCache";
import { googleMapsEnabled, googleMapsKey } from "@/src/lib/google-maps";
import {
  languageForRegion,
  regionForPoint,
  wgs84ToGcj02,
  type RegionCode,
} from "@/src/services/geoRegion";

export const dynamic = "force-dynamic";

/** 实景图持久缓存：7 天 */
const PHOTO_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 兜底图只短期缓存，等真实图源恢复后能自动升级为实拍图 */
const FALLBACK_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

/** 单个图源的等待上限：维基域名在部分网络下不可达，必须快速失败 */
const PROVIDER_TIMEOUT_MS = 4000;

/** 进程内缓存：地点坐标/名称 -> 配图，TTL 7 天 */
const memoryCache = new Map<
  string,
  { imageUrl: string; source: string; expiresAt: number }
>();

/**
 * 精选免版权旅行氛围图（Unsplash 固定图 ID，均已校验可用）。
 * 每个类别多张，按节点名哈希轮换，只在所有网络图源都失败时使用。
 */
const CATEGORY_IMAGES: Record<string, string[]> = {
  attraction: [
    "photo-1500530855697-b586d89ba3ee",
    "photo-1499856871958-5b9627545d1a",
    "photo-1502602898657-3e91760cbb34",
    "photo-1523906834658-6e24ef2386f9",
    "photo-1513635269975-59663e0ac1ad",
    "photo-1540959733332-eab4deabeeaf",
  ],
  restaurant: [
    "photo-1517248135467-4c7edcad34c4",
    "photo-1414235077428-338989a2e8c0",
    "photo-1552566626-52f8b828add9",
    "photo-1555396273-367ea4eb4db5",
    "photo-1592861956120-e524fc739696",
  ],
  cafe: [
    "photo-1501339847302-ac426a4a7cbb",
    "photo-1509042239860-f550ce710b93",
    "photo-1445116572660-236099ec97a0",
    "photo-1554118811-1e0d58224f24",
    "photo-1521017432531-fbd92d768814",
  ],
  shopping: [
    "photo-1441986300917-64674bd600d8",
    "photo-1483985988355-763728e1935b",
    "photo-1445205170230-053b83016050",
    "photo-1472851294608-062f824d29cc",
  ],
  hotel: [
    "photo-1566073771259-6a8506099945",
    "photo-1564501049412-61c2a3083791",
    "photo-1571896349842-33c89424de2d",
    "photo-1582719508461-905c673771fd",
  ],
  transport: [
    "photo-1544620347-c4fd4a3d5957",
    "photo-1502920917128-1aa500764cbd",
    "photo-1436491865332-7a61a109cc05",
    "photo-1556388158-158ea5ccacbd",
  ],
  concert: [
    "photo-1501281668745-f7f57925c3b4",
    "photo-1470229722913-7c0e2dbbafd3",
    "photo-1493225457124-a3eb161ffa5f",
    "photo-1459749411175-04bf5292ceea",
  ],
  default: [
    "photo-1507525428034-b723cf961d3e",
    "photo-1488646953014-85cb44e25828",
    "photo-1469854523086-cc02fe5d8800",
    "photo-1501785888041-af3ef285b470",
    "photo-1476514525535-07fb3b4ae5f1",
  ],
};

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function categoryKey(category: string | null): string {
  switch ((category ?? "").toUpperCase()) {
    case "RESTAURANT":
      return "restaurant";
    case "CAFE":
    case "COFFEE":
      return "cafe";
    case "SHOPPING":
      return "shopping";
    case "HOTEL":
      return "hotel";
    case "FLIGHT":
    case "TRANSPORT":
    case "SUBWAY":
    case "BUS":
    case "AIRPORT":
      return "transport";
    case "EVENT":
    case "CONCERT":
      return "concert";
    case "ATTRACTION":
      return "attraction";
    default:
      return "default";
  }
}

function fallbackImage(category: string, seed: number): string {
  const list = CATEGORY_IMAGES[category] ?? CATEGORY_IMAGES.default;
  const id = list[seed % list.length];
  return (
    `https://images.unsplash.com/${id}` +
    `?auto=format&fit=crop&w=1400&h=900&q=72&crop=entropy`
  );
}

/** Bing 图片搜索的市场代码 */
function bingMarket(region: RegionCode): string {
  switch (region) {
    case "KR":
      return "ko-KR";
    case "CN":
      return "zh-CN";
    case "HK":
      return "zh-HK";
    case "TW":
      return "zh-TW";
    case "JP":
      return "ja-JP";
    default:
      return "en-US";
  }
}

/* ------------------------- 区域化商业图源 ------------------------- */

/** 🇰🇷 Naver 图片搜索：韩国本地店铺实拍覆盖最全 */
async function naverPhoto(query: string, seed: number): Promise<string | null> {
  const clientId = process.env.NAVER_CLIENT_ID;
  const clientSecret = process.env.NAVER_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  const response = await fetch(
    "https://openapi.naver.com/v1/search/image" +
      `?query=${encodeURIComponent(query)}&display=12&start=1&sort=sim&filter=large`,
    {
      headers: {
        "X-Naver-Client-Id": clientId,
        "X-Naver-Client-Secret": clientSecret,
      },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    },
  );
  if (!response.ok) return null;
  const json = (await response.json()) as {
    items?: { link?: string }[];
  };
  const links = (json.items ?? [])
    .map((item) => item.link)
    .filter((link): link is string => Boolean(link && /^https?:\/\//i.test(link)));
  if (links.length === 0) return null;
  return links[seed % links.length] ?? null;
}

/** 🌏 Bing 图片搜索：全球通用，对所有区域都有不错覆盖 */
async function bingPhoto(
  query: string,
  market: string,
  seed: number,
): Promise<string | null> {
  const key = process.env.BING_SEARCH_API_KEY;
  if (!key) return null;
  const response = await fetch(
    "https://api.bing.microsoft.com/v7.0/images/search" +
      `?q=${encodeURIComponent(query)}&count=12&imageType=Photo` +
      `&aspect=Wide&safeSearch=Moderate&mkt=${encodeURIComponent(market)}`,
    {
      headers: { "Ocp-Apim-Subscription-Key": key },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    },
  );
  if (!response.ok) return null;
  const json = (await response.json()) as {
    value?: { contentUrl?: string }[];
  };
  const urls = (json.value ?? [])
    .map((item) => item.contentUrl)
    .filter((url): url is string => Boolean(url && /^https?:\/\//i.test(url)));
  if (urls.length === 0) return null;
  return urls[seed % urls.length] ?? null;
}

/** 🇨🇳 高德 POI 实拍图（place/text → place/detail 的 photos 字段） */
async function amapPhoto(
  name: string,
  destination: string,
  lat: number | null,
  lng: number | null,
): Promise<string | null> {
  const key = process.env.AMAP_WEB_KEY;
  if (!key) return null;

  const searchParams = new URLSearchParams({
    key,
    keywords: name,
    offset: "1",
    page: "1",
    extensions: "all",
  });
  if (destination) searchParams.set("city", destination);
  if (lat !== null && lng !== null) {
    const [gcjLng, gcjLat] = wgs84ToGcj02(lng, lat);
    searchParams.set("location", `${gcjLng.toFixed(6)},${gcjLat.toFixed(6)}`);
    searchParams.set("radius", "3000");
  }

  const search = await fetch(
    `https://restapi.amap.com/v3/place/text?${searchParams.toString()}`,
    { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) },
  );
  if (!search.ok) return null;
  const searchJson = (await search.json()) as {
    status?: string;
    pois?: { id?: string; photos?: { url?: string }[] }[];
  };
  if (searchJson.status !== "1") return null;
  const poi = searchJson.pois?.[0];
  const inlinePhoto = poi?.photos?.find((photo) => photo.url)?.url;
  if (inlinePhoto) return inlinePhoto.replace(/^http:\/\//i, "https://");
  if (!poi?.id) return null;

  const detail = await fetch(
    "https://restapi.amap.com/v3/place/detail?" +
      new URLSearchParams({ key, id: poi.id, extensions: "all" }).toString(),
    { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) },
  );
  if (!detail.ok) return null;
  const detailJson = (await detail.json()) as {
    status?: string;
    pois?: { photos?: { url?: string }[] }[];
  };
  if (detailJson.status !== "1") return null;
  const detailPhoto = detailJson.pois?.[0]?.photos?.find((photo) => photo.url)
    ?.url;
  return detailPhoto ? detailPhoto.replace(/^http:\/\//i, "https://") : null;
}

/** 🌐 Google Places Photo：按名称 + 经纬度就近检索官方实拍图 */
async function googlePhoto(
  name: string,
  destination: string,
  language: string,
  lat: number | null,
  lng: number | null,
): Promise<string | null> {
  if (!googleMapsEnabled()) return null;
  const key = googleMapsKey();

  const body: Record<string, unknown> = {
    textQuery: `${name} ${destination}`.trim(),
    languageCode: language,
    maxResultCount: 1,
  };
  if (lat !== null && lng !== null) {
    body.locationBias = {
      circle: {
        center: { latitude: lat, longitude: lng },
        radius: 500,
      },
    };
  }

  const response = await fetch(
    "https://places.googleapis.com/v1/places:searchText",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "places.photos",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    },
  );
  if (!response.ok) return null;
  const json = (await response.json()) as {
    places?: { photos?: { name?: string }[] }[];
  };
  const photoName = json.places?.[0]?.photos?.[0]?.name;
  if (!photoName) return null;
  return (
    `https://places.googleapis.com/v1/${photoName}/media` +
    `?maxWidthPx=1400&key=${encodeURIComponent(key)}`
  );
}

/* ------------------------- 零配置免费图源 ------------------------- */

/** 维基图库检索时过滤地图、logo、卫星云图等非实景文件 */
const NON_PHOTO_FILE =
  /(map\b|logo|flag|diagram|chart|icon|seal|coat[_ ]of[_ ]arms|plan\b|\biss\d|view of earth|satellite|landsat|sentinel|space station|earth from)/i;

type CommonsPage = {
  title?: string;
  imageinfo?: {
    thumburl?: string;
    url?: string;
    width?: number;
    height?: number;
  }[];
};

function pickCommonsFile(pages: CommonsPage[], seed: number): string | null {
  const photos = pages.filter((page) => {
    if (!page.title || NON_PHOTO_FILE.test(page.title)) return false;
    const info = page.imageinfo?.[0];
    if (!info) return false;
    const url = info.thumburl ?? info.url;
    if (!url) return false;
    // 只要横向实景图，避免竖拍特写或超小图
    if (info.width && info.height) {
      if (info.width < 800) return false;
      if (info.width < info.height) return false;
    }
    return true;
  });
  if (photos.length === 0) return null;
  const page = photos[seed % photos.length];
  return page?.imageinfo?.[0]?.thumburl ?? page?.imageinfo?.[0]?.url ?? null;
}

/** 全局并发闸门：整页卡片同时取图时，避免把维基接口打到 429 */
const WIKI_CONCURRENCY = 2;
let wikiActive = 0;
const wikiQueue: (() => void)[] = [];

async function acquireWikiSlot(): Promise<void> {
  if (wikiActive < WIKI_CONCURRENCY) {
    wikiActive += 1;
    return;
  }
  await new Promise<void>((resolve) => wikiQueue.push(resolve));
  wikiActive += 1;
}

function releaseWikiSlot(): void {
  wikiActive -= 1;
  wikiQueue.shift()?.();
}

/**
 * 维基接口对突发请求会返回 429，退避 1.2s 后重试一次；
 * 统一附带可识别的 User-Agent，避免被当作爬虫限流。
 */
async function fetchWikimedia(url: string): Promise<Response | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await acquireWikiSlot();
    let status = 0;
    try {
      const response = await fetch(url, {
        headers: {
          "User-Agent":
            "TripFlowPhoto/1.0 (travel planner; +https://tripflow.app)",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      if (response.ok) return response;
      status = response.status;
    } catch {
      return null;
    } finally {
      releaseWikiSlot();
    }
    if ((status === 429 || status === 503) && attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      continue;
    }
    return null;
  }
  return null;
}

/** 兜底 A：Wikimedia Commons 经纬度 800m 内真实建筑/街景摄影 */
async function commonsGeosearchPhoto(
  lat: number,
  lng: number,
  seed: number,
): Promise<string | null> {
  const url =
    "https://commons.wikimedia.org/w/api.php?action=query&generator=geosearch" +
    `&ggscoord=${lat}|${lng}&ggsradius=800&ggsnamespace=6&ggslimit=12` +
    "&ggsprimary=all&prop=imageinfo&iiprop=url%7Csize&iiurlwidth=1400" +
    "&format=json&origin=*";
  const response = await fetchWikimedia(url);
  if (!response) return null;
  const json = (await response.json()) as {
    query?: { pages?: Record<string, CommonsPage> };
  };
  return pickCommonsFile(Object.values(json.query?.pages ?? {}), seed);
}

/** 维基图库按名称检索实拍图 */
async function commonsPhoto(
  query: string,
  seed: number,
): Promise<string | null> {
  const url =
    "https://commons.wikimedia.org/w/api.php?action=query&generator=search" +
    `&gsrsearch=${encodeURIComponent(`${query} filetype:bitmap`)}` +
    "&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url%7Csize" +
    "&iiurlwidth=1400&format=json&origin=*";
  const response = await fetchWikimedia(url);
  if (!response) return null;
  const json = (await response.json()) as {
    query?: { pages?: Record<string, CommonsPage> };
  };
  return pickCommonsFile(Object.values(json.query?.pages ?? {}), seed);
}

/** 维基百科条目主图 */
async function wikipediaPhoto(
  query: string,
  lang: string,
): Promise<string | null> {
  const url =
    `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search` +
    `&gsrsearch=${encodeURIComponent(query)}&gsrlimit=1&prop=pageimages` +
    "&piprop=thumbnail&pithumbsize=1400&format=json&origin=*";
  const response = await fetchWikimedia(url);
  if (!response) return null;
  const json = (await response.json()) as {
    query?: {
      pages?: Record<string, { thumbnail?: { source?: string } }>;
    };
  };
  const pages = Object.values(json.query?.pages ?? {});
  return pages[0]?.thumbnail?.source ?? null;
}

/** 类别关键词：用于「城市 + 类别」的实景图库检索 */
const CATEGORY_KEYWORD: Record<string, string> = {
  attraction: "landmark architecture",
  restaurant: "restaurant interior",
  cafe: "cafe interior",
  shopping: "shopping street",
  hotel: "hotel lobby",
  transport: "train station",
  concert: "concert stage",
  default: "city street",
};

/**
 * 免费实景图库检索：用「目的地城市 + 类别关键词」找真实城市风光/探店摄影图。
 * 配置 UNSPLASH_ACCESS_KEY 或 PEXELS_API_KEY 时生效；均未配置则交给精选实景图兜底。
 */
async function stockPhoto(
  destination: string,
  category: string,
  seed: number,
): Promise<string | null> {
  const keyword = CATEGORY_KEYWORD[category] ?? CATEGORY_KEYWORD.default;
  const query = `${destination || "travel"} ${keyword}`.trim();

  const unsplashKey = process.env.UNSPLASH_ACCESS_KEY;
  if (unsplashKey) {
    const response = await fetch(
      `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}` +
        "&per_page=6&orientation=landscape&content_filter=high",
      {
        headers: { Authorization: `Client-ID ${unsplashKey}` },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      },
    );
    if (response.ok) {
      const json = (await response.json()) as {
        results?: { urls?: { regular?: string } }[];
      };
      const urls = (json.results ?? [])
        .map((item) => item.urls?.regular)
        .filter((url): url is string => Boolean(url));
      if (urls.length > 0) return urls[seed % urls.length] ?? null;
    }
  }

  const pexelsKey = process.env.PEXELS_API_KEY;
  if (pexelsKey) {
    const response = await fetch(
      `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}` +
        "&per_page=6&orientation=landscape",
      {
        headers: { Authorization: pexelsKey },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      },
    );
    if (response.ok) {
      const json = (await response.json()) as {
        photos?: { src?: { large2x?: string; large?: string } }[];
      };
      const photos = json.photos ?? [];
      if (photos.length > 0) {
        const photo = photos[seed % photos.length];
        return photo?.src?.large2x ?? photo?.src?.large ?? null;
      }
    }
  }

  return null;
}

/** 回写节点封面图（仅在节点尚无图时写入，避免覆盖用户手动指定的图片） */
async function persistNodeImage(
  nodeId: string | null,
  imageUrl: string | null,
): Promise<void> {
  if (!nodeId || !imageUrl) return;
  await prisma.tripNode
    .updateMany({
      where: { id: nodeId, imageUrl: null },
      data: { imageUrl },
    })
    .catch(() => undefined);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const name = (searchParams.get("name") ?? "").trim();
  const category = searchParams.get("category");
  const destination = (searchParams.get("destination") ?? "").trim();
  const nodeId = (searchParams.get("nodeId") ?? "").trim() || null;
  const refresh = searchParams.get("refresh") === "1";

  const rawLat = Number(searchParams.get("lat"));
  const rawLng = Number(searchParams.get("lng"));
  const hasCoords =
    Number.isFinite(rawLat) &&
    Number.isFinite(rawLng) &&
    Math.abs(rawLat) <= 90 &&
    Math.abs(rawLng) <= 180 &&
    !(rawLat === 0 && rawLng === 0);
  const lat = hasCoords ? rawLat : null;
  const lng = hasCoords ? rawLng : null;

  if (!name) {
    return NextResponse.json({ error: "name 不能为空" }, { status: 400 });
  }

  const region = hasCoords
    ? regionForPoint(rawLat, rawLng, destination)
    : regionForPoint(0, 0, destination || "首尔");
  const language = languageForRegion(region);
  const seedValue = `${name}|${category ?? ""}|${destination}`;
  const seed = refresh ? Date.now() : hashString(seedValue);
  const query = [name, destination].filter(Boolean).join(" ");
  // 去掉「· 预约午餐」这类备注后再检索，命中率更高
  const searchName = name.split("·")[0].trim() || name;
  const hasCjk = /[\u3400-\u9fff]/.test(name);
  const wikiLang = hasCjk ? "zh" : "en";
  const coordKey = lat !== null && lng !== null
    ? `${lat.toFixed(4)},${lng.toFixed(4)}`
    : "na";
  const cacheKey = `photo:v5:${normalize(seedValue)}|${coordKey}|${region}`;

  if (!refresh) {
    const memory = memoryCache.get(cacheKey);
    if (memory && memory.expiresAt > Date.now()) {
      return NextResponse.json({
        imageUrl: memory.imageUrl,
        source: memory.source,
        cached: true,
      });
    }
    const cached = await readApiCache<{ imageUrl: string; source: string }>(
      cacheKey,
    );
    if (cached?.imageUrl) {
      if (cached.source !== "fallback") {
        await persistNodeImage(nodeId, cached.imageUrl);
      }
      memoryCache.set(cacheKey, {
        imageUrl: cached.imageUrl,
        source: cached.source,
        expiresAt: Date.now() + PHOTO_CACHE_TTL_MS,
      });
      return NextResponse.json({ ...cached, cached: true });
    }
  }

  let imageUrl: string | null = null;
  let source = "fallback";

  /** 依次尝试，任一命中即返回 */
  const tryProviders = async (
    providers: { id: string; run: () => Promise<string | null> }[],
  ): Promise<void> => {
    for (const provider of providers) {
      if (imageUrl) return;
      try {
        const url = await provider.run();
        if (url) {
          imageUrl = url;
          source = provider.id;
        }
      } catch {
        // 单个图源异常不影响后续降级
      }
    }
  };

  // 1) 区域化商业图源：当地覆盖率最高的搜索引擎优先
  if (region === "KR") {
    await tryProviders([
      { id: "naver", run: () => naverPhoto(`${name} ${destination}`.trim(), seed) },
      {
        id: "google",
        run: () => googlePhoto(name, destination, language, lat, lng),
      },
      {
        id: "bing",
        run: () => bingPhoto(query, bingMarket(region), seed),
      },
    ]);
  } else if (region === "CN") {
    await tryProviders([
      { id: "amap", run: () => amapPhoto(name, destination, lat, lng) },
      {
        id: "bing",
        run: () => bingPhoto(query, bingMarket(region), seed),
      },
    ]);
  } else {
    await tryProviders([
      {
        id: "google",
        run: () => googlePhoto(name, destination, language, lat, lng),
      },
      {
        id: "bing",
        run: () => bingPhoto(query, bingMarket(region), seed),
      },
    ]);
  }

  // 2) 免费无 Key 实景检索：Commons 名称检索 > Commons 800m 地理检索 > 维基百科主图
  if (!imageUrl) {
    const candidates: {
      priority: number;
      task: Promise<{ imageUrl: string; source: string } | null>;
    }[] = [];

    candidates.push({
      priority: 0,
      task: commonsPhoto(query, seed).then((url) =>
        url ? { imageUrl: url, source: "wikimedia" } : null,
      ),
    });
    if (lat !== null && lng !== null) {
      candidates.push({
        priority: 1,
        task: commonsGeosearchPhoto(lat, lng, seed).then((url) =>
          url ? { imageUrl: url, source: "wikimedia-geosearch" } : null,
        ),
      });
    }
    candidates.push({
      priority: 2,
      task: wikipediaPhoto(hasCjk ? searchName : query, wikiLang).then((url) =>
        url
          ? {
              imageUrl: url,
              source: wikiLang === "zh" ? "wikipedia-zh" : "wikipedia",
            }
          : null,
      ),
    });

    const results = await Promise.all(
      candidates.map(async (entry) => ({
        priority: entry.priority,
        hit: await entry.task.catch(() => null),
      })),
    );
    const hit = results
      .sort((a, b) => a.priority - b.priority)
      .find((entry) => entry.hit)?.hit;
    if (hit) {
      imageUrl = hit.imageUrl;
      source = hit.source;
    }
  }

  // 3) 城市 + 类别关键词的实景图库检索（需 Unsplash / Pexels Key）
  if (!imageUrl) {
    try {
      const stock = await stockPhoto(
        destination,
        categoryKey(category),
        seed,
      );
      if (stock) {
        imageUrl = stock;
        source = "stock";
      }
    } catch {
      imageUrl = null;
    }
  }

  // 4) 所有网络图源都失败：类别精选实景照片，绝不返回地图图
  if (!imageUrl) {
    imageUrl = fallbackImage(categoryKey(category), seed);
    source = "fallback";
  }

  const payload = { imageUrl, source };
  await writeApiCache(
    cacheKey,
    payload,
    source === "fallback" ? FALLBACK_CACHE_TTL_MS : PHOTO_CACHE_TTL_MS,
  );
  memoryCache.set(cacheKey, {
    imageUrl,
    source,
    expiresAt:
      Date.now() +
      (source === "fallback" ? FALLBACK_CACHE_TTL_MS : PHOTO_CACHE_TTL_MS),
  });

  // 真实实景图才回写数据库；兜底图不落库，便于网络恢复后自动升级
  if (source !== "fallback") {
    await persistNodeImage(nodeId, imageUrl);
  }

  return NextResponse.json({ ...payload, cached: false });
}
