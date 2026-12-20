/**
 * 地标实景图检索（维基共享资源 / 维基百科）
 * 只接受横向、足够大的位图照片，过滤地图、徽标、图表等非实景内容。
 */

const USER_AGENT =
  "TripFlowCover/1.0 (travel planner; +https://tripflow.app)";

/** 文件名里出现这些词说明不是实景照片 */
const NON_PHOTO_FILE =
  /(map\b|logo|flag|diagram|chart|icon|seal|coat[_ ]of[_ ]arms|plan\b|\biss\d|view of earth|satellite|landsat|sentinel|space station|earth from|blazon|banner\b)/i;

export interface LandmarkPhoto {
  url: string;
  label: string;
  width?: number;
  height?: number;
}

function isRealPhotoUrl(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  return !/(\.svg(\?|$)|logo|flag|coat[_-]of[_-]arms|seal|diagram|icon|map[_-]of|_map\.|chart)/i.test(
    url,
  );
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

/** 去掉 CDN 上的追踪参数，保证 URL 稳定可缓存 */
function cleanThumb(url: string): string {
  return url.split("?")[0] ?? url;
}

type CommonsResponse = {
  query?: {
    pages?: Record<
      string,
      {
        title?: string;
        index?: number;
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

/**
 * 共享资源多图检索：返回最多 limit 张横向高清实景照。
 * query 可以是城市名、地标名或「城市 skyline」这类风光关键词。
 */
export async function commonsPhotos(
  query: string,
  limit = 4,
): Promise<LandmarkPhoto[]> {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    generator: "search",
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: "6",
    gsrlimit: String(Math.max(limit * 3, 8)),
    prop: "imageinfo",
    iiprop: "url|size",
    iiurlwidth: "1600",
  });
  const json = await fetchJson<CommonsResponse>(
    `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
  );
  const pages = Object.values(json?.query?.pages ?? {});
  pages.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  const results: LandmarkPhoto[] = [];
  for (const page of pages) {
    if (results.length >= limit) break;
    if (!page.title || NON_PHOTO_FILE.test(page.title)) continue;
    const info = page.imageinfo?.[0];
    const candidate = info?.thumburl ?? info?.url;
    if (!candidate || !isRealPhotoUrl(candidate)) continue;
    // 只接受横向照片：竖构图不适合做封面横幅
    if (info?.width && info?.height) {
      if (info.width < 900) continue;
      if (info.width < info.height * 1.2) continue;
    }
    results.push({
      url: cleanThumb(candidate),
      label: page.title.replace(/^File:/, "").replace(/\.(jpe?g|png|webp)$/i, ""),
      width: info?.width,
      height: info?.height,
    });
  }
  return results;
}

/** 维基百科条目主图（通常是该地标最具代表性的一张实景照） */
export async function wikipediaPhoto(
  lang: "zh" | "en",
  title: string,
): Promise<LandmarkPhoto | null> {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    redirects: "1",
    prop: "pageimages",
    piprop: "thumbnail",
    pithumbsize: "1600",
    titles: title,
  });
  const json = await fetchJson<{
    query?: { pages?: Record<string, { thumbnail?: { source?: string } }> };
  }>(`https://${lang}.wikipedia.org/w/api.php?${params.toString()}`);
  const pages = Object.values(json?.query?.pages ?? {});
  const source = pages[0]?.thumbnail?.source;
  if (typeof source !== "string" || !isRealPhotoUrl(source)) return null;
  return { url: cleanThumb(source), label: title };
}