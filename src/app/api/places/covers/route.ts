import { NextResponse } from "next/server";

import { resolveCityLandmark } from "@/src/lib/city-landmarks";
import {
  GENERIC_FALLBACK_COVER,
  fallbackCoverFor,
  libraryCovers,
  type CoverOption,
} from "@/src/lib/landmark-covers";
import { readApiCache, writeApiCache } from "@/src/services/apiCache";
import { commonsPhotos } from "@/src/services/landmarkPhotos";

export const dynamic = "force-dynamic";

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_OPTIONS = 6;

interface Payload {
  options: CoverOption[];
  fallback: string;
  city: string;
}

/** 封面候选：内置图库 + 维基共享资源实景检索，最多 6 张 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const destination = (searchParams.get("destination") ?? "").trim();
  const city =
    (searchParams.get("city") ?? "").trim() ||
    destination.split(/[,，]/)[0]?.trim() ||
    "";
  const refresh = searchParams.get("refresh") === "1";
  const landmarks = (searchParams.get("landmarks") ?? "")
    .split(/[,，|]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 4);

  if (!city) {
    return NextResponse.json({ error: "city 不能为空" }, { status: 400 });
  }

  const cacheKey = `covers:v1:${city.toLowerCase()}:${landmarks.join("|").toLowerCase()}`;
  if (!refresh) {
    const cached = await readApiCache<Payload>(cacheKey);
    if (cached && cached.options?.length > 0) {
      return NextResponse.json({ ...cached, cached: true });
    }
  }

  const options: CoverOption[] = [...libraryCovers(city, landmarks)];
  const seen = new Set(options.map((option) => option.url));

  const addLive = (photos: { url: string; label: string }[], label: string) => {
    for (const photo of photos) {
      if (options.length >= MAX_OPTIONS) return;
      if (seen.has(photo.url)) continue;
      seen.add(photo.url);
      options.push({ url: photo.url, label: `${label} · ${photo.label}`, origin: "LIVE" });
    }
  };

  // 依次检索行程内的地标，再补目的地城市风光
  // 中文城市名在共享资源命中率较低，因此额外用「城市代表性地标」的英文名检索
  const cityLandmark = resolveCityLandmark(city);
  const queries: { query: string; label: string }[] = [];
  for (const landmark of landmarks) {
    queries.push({ query: landmark, label: landmark });
  }
  if (cityLandmark) {
    queries.push({ query: cityLandmark.en, label: cityLandmark.zh });
    queries.push({ query: `${cityLandmark.en} cityscape`, label: `${city} · 城市风光` });
  }
  queries.push({ query: `${city} skyline`, label: `${city} · 城市风光` });

  for (const item of queries) {
    if (options.length >= MAX_OPTIONS) break;
    const photos = await commonsPhotos(item.query, 2).catch(() => []);
    addLive(photos, item.label);
  }

  const fallback = fallbackCoverFor(city) || GENERIC_FALLBACK_COVER;
  const payload: Payload = { options: options.slice(0, MAX_OPTIONS), fallback, city };

  if (payload.options.length > 0) {
    await writeApiCache(cacheKey, payload, CACHE_TTL_MS).catch(() => undefined);
  }

  return NextResponse.json({ ...payload, cached: false });
}