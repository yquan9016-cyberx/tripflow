import { NextResponse } from "next/server";

import { resolveCityLandmark } from "@/src/lib/city-landmarks";
import { readApiCache, writeApiCache } from "@/src/services/apiCache";

export const dynamic = "force-dynamic";

/** 封面图 7 天缓存；取不到时短缓存，等网络恢复自动重试 */
const PHOTO_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const EMPTY_TTL_MS = 6 * 60 * 60 * 1000;

const USER_AGENT =
  "TripFlowCover/1.0 (travel planner; +https://tripflow.app)";

const memoryCache = new Map<
  string,
  { imageUrl: string | null; source: string; expiresAt: number }
>();

const NON_PHOTO_FILE =
  /(map\b|logo|flag|diagram|chart|icon|seal|coat[_ ]of[_ ]arms|plan\b|\biss\d|view of earth|satellite|landsat|sentinel|space station|earth from)/i;

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** 过滤 logo / 地图 / 图标等非实景文件（维基条目主图有时是徽标） */
function isRealPhoto(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  return !/(\.svg(\?|$)|logo|flag|coat[_-]of[_-]arms|seal|diagram|icon|map[_-]of|_map\.|chart)/i.test(
    url,
  );
}

async function fetchWikimedia(url: string): Promise<Response | null> {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    return response.ok ? response : null;
  } catch {
    return null;
  }
}

/** 维基百科条目主图：真实摄影作品，不是 AI 生成图 */
async function wikipediaThumb(
  lang: "zh" | "en",
  title: string,
): Promise<string | null> {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    redirects: "1",
    prop: "pageimages",
    piprop: "thumbnail",
    pithumbsize: "1600",
    titles: title,
  });
  const response = await fetchWikimedia(
    `https://${lang}.wikipedia.org/w/api.php?${params.toString()}`,
  );
  if (!response) return null;
  const json = (await response.json()) as {
    query?: {
      pages?: Record<string, { thumbnail?: { source?: string } }>;
    };
  };
  const pages = Object.values(json.query?.pages ?? {});
  const source = pages[0]?.thumbnail?.source;
  if (typeof source !== "string" || !isRealPhoto(source)) return null;
  return source;
}

/** 维基共享资源检索：只接受横向高清实景照片 */
async function commonsThumb(query: string): Promise<string | null> {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    generator: "search",
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: "6",
    gsrlimit: "10",
    prop: "imageinfo",
    iiprop: "url|size",
    iiurlwidth: "1600",
  });
  const response = await fetchWikimedia(
    `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
  );
  if (!response) return null;
  const json = (await response.json()) as {
    query?: {
      pages?: Record<
        string,
        {
          title?: string;
          imageinfo?: {
            thumburl?: string;
            url?: string;
            width?: number;
            height?: number;
          }[];
        }
      >;
    };
  };
  const pages = Object.values(json.query?.pages ?? {});
  const photos = pages.filter((page) => {
    if (!page.title || NON_PHOTO_FILE.test(page.title)) return false;
    const info = page.imageinfo?.[0];
    if (!info) return false;
    if (!info.thumburl && !info.url) return false;
    if (info.width && info.height) {
      if (info.width < 900) return false;
      if (info.width < info.height) return false;
    }
    return true;
  });
  const info = photos[0]?.imageinfo?.[0];
  const candidate = info?.thumburl ?? info?.url ?? null;
  return candidate && isRealPhoto(candidate) ? candidate : null;
}

/**
 * 旅程封面：优先返回目的地代表性地标的维基百科主图，
 * 保证是真实摄影作品（如首尔 · 景福宫）。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const rawCity = (searchParams.get("city") ?? "").trim();
  const destination = (searchParams.get("destination") ?? "").trim();
  const refresh = searchParams.get("refresh") === "1";
  const city = rawCity || destination.split(/[,，]/)[0]?.trim() || "";

  if (!city) {
    return NextResponse.json({ error: "city 不能为空" }, { status: 400 });
  }

  const cacheKey = `cover:v3:${normalize(city)}`;
  if (!refresh) {
    const memory = memoryCache.get(cacheKey);
    if (memory && memory.expiresAt > Date.now()) {
      return NextResponse.json({ ...memory, cached: true });
    }
    const cached = await readApiCache<{ imageUrl: string | null; source: string }>(
      cacheKey,
    );
    if (cached) {
      memoryCache.set(cacheKey, {
        ...cached,
        expiresAt: Date.now() + PHOTO_TTL_MS,
      });
      return NextResponse.json({ ...cached, cached: true });
    }
  }

  const landmark = resolveCityLandmark(city);
  let imageUrl: string | null = null;
  let source = "none";

  const attempts: { source: string; run: () => Promise<string | null> }[] = [];

  if (landmark) {
    attempts.push(
      {
        source: "wikipedia-zh-landmark",
        run: () => wikipediaThumb("zh", landmark.zh),
      },
      {
        source: "wikipedia-en-landmark",
        run: () => wikipediaThumb("en", landmark.en),
      },
      {
        source: "commons-landmark",
        run: () => commonsThumb(landmark.zh),
      },
    );
  }

  attempts.push(
    {
      source: "wikipedia-zh-city",
      run: () => wikipediaThumb("zh", city),
    },
    {
      source: "wikipedia-en-city",
      run: () => wikipediaThumb("en", city),
    },
    {
      source: "commons-city",
      run: () => commonsThumb(`${city} skyline`),
    },
  );

  for (const attempt of attempts) {
    const url = await attempt.run().catch(() => null);
    if (url) {
      imageUrl = url;
      source = attempt.source;
      break;
    }
  }

  const payload = { imageUrl, source, landmark: landmark?.zh ?? null };
  await writeApiCache(
    cacheKey,
    { imageUrl, source },
    imageUrl ? PHOTO_TTL_MS : EMPTY_TTL_MS,
  );
  memoryCache.set(cacheKey, {
    imageUrl,
    source,
    expiresAt: Date.now() + (imageUrl ? PHOTO_TTL_MS : EMPTY_TTL_MS),
  });

  return NextResponse.json({ ...payload, cached: false });
}
