/**
 * 多城市 / 跨城行程：按天聚合节点城市，生成「城市切换 / 当日驻留」提示。
 * 解析器、预览弹窗与行程工作台共用同一套判定，保证三处文案一致。
 */

export const CITY_SWITCH_PREFIX = "城市切换：";
export const CITY_STAY_PREFIX = "当日驻留：";

export interface DayCityHint {
  /** 当天归属城市（节点城市缺失时继承上一天） */
  city: string | null;
  /** 城市切换提示胶囊文案；单城市行程为 null */
  transitionNote: string | null;
}

/**
 * 取一组节点城市里出现次数最多的那个；
 * 次数相同时取先出现的（当天通常从归属城市开始活动，晚间才换城）。
 */
export function majorityCity(
  cities: (string | null | undefined)[],
): string | null {
  const counts = new Map<string, { count: number; first: number }>();
  cities.forEach((city, index) => {
    const key = city?.trim();
    if (!key) return;
    const entry = counts.get(key);
    if (entry) {
      entry.count += 1;
    } else {
      counts.set(key, { count: 1, first: index });
    }
  });
  let bestCity: string | null = null;
  let bestCount = 0;
  let bestFirst = Number.POSITIVE_INFINITY;
  counts.forEach((value, city) => {
    if (
      value.count > bestCount ||
      (value.count === bestCount && value.first < bestFirst)
    ) {
      bestCity = city;
      bestCount = value.count;
      bestFirst = value.first;
    }
  });
  return bestCity;
}

/** 单日城市提示：与前一天不同 → 城市切换；当天内部换城 → 沿用节点提示；否则当日驻留 */
export function dayCityNote(input: {
  city: string | null;
  prevCity: string | null;
  /** 当天内部发生的跨城移动提示，如「城市切换：罗马 → 米兰」 */
  intraDaySwitch?: string | null;
  multiCity: boolean;
}): string | null {
  const { city, prevCity, intraDaySwitch, multiCity } = input;
  if (!multiCity) return null;
  if (city && prevCity && city !== prevCity) {
    return `${CITY_SWITCH_PREFIX}${prevCity} → ${city}`;
  }
  if (intraDaySwitch) return intraDaySwitch;
  if (city) return `${CITY_STAY_PREFIX}${city}`;
  return null;
}

/**
 * 把「每天各节点的城市」聚合成每日城市归属与切换提示。
 * @param dayNodeCities 按天排列的节点城市（缺失用 null）
 * @param destinationCity 旅程主城市，作为第一天的对比基准
 */
export function buildDayCityHints(
  dayNodeCities: (string | null | undefined)[][],
  destinationCity: string | null,
): DayCityHint[] {
  const known = new Set<string>();
  for (const cities of dayNodeCities) {
    for (const city of cities) {
      const key = city?.trim();
      if (key) known.add(key);
    }
  }
  const base = destinationCity?.trim() || null;
  if (base) known.add(base);
  const multiCity = known.size > 1;

  let prevCity = base;
  return dayNodeCities.map((cities) => {
    const city = majorityCity(cities) ?? prevCity;
    const hint: DayCityHint = {
      city,
      transitionNote: dayCityNote({
        city,
        prevCity,
        // 当天节点上已有的「城市切换」提示优先展示（如当天乘高铁换城）
        intraDaySwitch: null,
        multiCity,
      }),
    };
    if (city) prevCity = city;
    return hint;
  });
}