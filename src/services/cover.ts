import { defaultCoverFor } from "@/src/lib/landmark-covers";

/**
 * 系统自动匹配封面：内置图库优先命中本地实景图；
 * 未收录的城市回落到在线地标检索（失败也不阻断创建 / 恢复，前端会再按需加载）。
 * 导入、手动新建与「恢复自动匹配封面」共用同一套逻辑，保证基准图一致。
 */
export async function resolveAutoCover(
  origin: string,
  city: string,
  landmarks: string[] = [],
): Promise<string | null> {
  const local = defaultCoverFor(city, landmarks);
  if (local) return local.url;
  try {
    const params = new URLSearchParams({
      city,
      landmarks: landmarks.slice(0, 3).join(","),
    });
    const response = await fetch(`${origin}/api/places/covers?${params.toString()}`, {
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as { options?: { url: string }[] };
    return json.options?.[0]?.url ?? null;
  } catch {
    return null;
  }
}