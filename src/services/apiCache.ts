import { prisma } from "@/lib/prisma";

/**
 * 外部地图 API 结果的持久化缓存（SQLite ApiCache 表）。
 * - 地点搜索：7 天
 * - 路线导航：3 天
 * 缓存读写失败不应影响主流程，统一降级为「未命中」。
 */

export const SEARCH_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DIRECTIONS_CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export async function readApiCache<T>(key: string): Promise<T | null> {
  try {
    const row = await prisma.apiCache.findUnique({ where: { key } });
    if (!row) return null;
    if (row.expiresAt.getTime() <= Date.now()) {
      await prisma.apiCache.delete({ where: { key } }).catch(() => undefined);
      return null;
    }
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

export async function writeApiCache(
  key: string,
  value: unknown,
  ttlMs: number,
): Promise<void> {
  try {
    const expiresAt = new Date(Date.now() + ttlMs);
    await prisma.apiCache.upsert({
      where: { key },
      create: { key, value: JSON.stringify(value), expiresAt },
      update: { value: JSON.stringify(value), expiresAt },
    });
    // 低概率清理过期条目，避免表无限增长
    if (Math.random() < 0.05) {
      await prisma.apiCache
        .deleteMany({ where: { expiresAt: { lt: new Date() } } })
        .catch(() => undefined);
    }
  } catch {
    // 缓存写失败不影响请求
  }
}

/** 坐标网格键：保留 2 位小数（约 1.1km），用于搜索结果的区域聚合 */
export function gridKey(lat: number, lng: number): string {
  return `${lat.toFixed(2)},${lng.toFixed(2)}`;
}
