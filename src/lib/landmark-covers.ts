/**
 * 内置地标实景图库（Local Landmark Cover Library）
 * - 已收录城市使用本地高清实景摄影（构建期随仓库分发，离线也可用）；
 * - 未收录城市由 /api/places/covers 在线检索维基共享资源补齐 4–6 张备选。
 * 严禁使用地图截图或纯色色块，因此最后兜底也是一张真实风光摄影。
 */

export type CoverSource = "AUTO" | "LANDMARK" | "UPLOAD" | "URL";

export interface CoverOption {
  url: string;
  /** 展示名：地标名或「城市 · 风光」 */
  label: string;
  /** LIBRARY = 内置图库，LIVE = 在线检索 */
  origin: "LIBRARY" | "LIVE";
}

/** 未知目的地兜底：一张真实的山湖风光摄影（非纯色块） */
export const GENERIC_FALLBACK_COVER = "/templates/fallback-journey.jpg";

interface LibraryEntry {
  /** 匹配城市或地标的关键词 */
  match: RegExp;
  label: string;
  urls: string[];
}

const LIBRARY: LibraryEntry[] = [
  {
    match: /首尔|서울|Seoul|汉江|景福宫|北村|南山/i,
    label: "首尔 · 汉江与城市天际线",
    urls: ["/templates/seoul-skyline-sunset.jpg"],
  },
  {
    match: /东京|東京|Tokyo|晴空塔|浅草|涩谷/i,
    label: "东京 · 晴空塔与城市天际线",
    urls: ["/templates/tokyo-tower-skyline.jpg"],
  },
  {
    match: /巴黎|Paris|塞纳河|埃菲尔|Seine/i,
    label: "巴黎 · 塞纳河与铁塔黄昏",
    urls: ["/templates/paris-seine-eiffel.jpg"],
  },
  {
    match: /雷克雅未克|Reykjav|冰岛|Iceland|冰川|极光|冰河湖/i,
    label: "冰岛 · 杰古沙龙冰河湖",
    urls: ["/templates/iceland-jokulsarlon-blue-ice.jpg"],
  },
  {
    match: /布达佩斯|Budapest|多瑙河|国会大厦|渔人堡/i,
    label: "布达佩斯 · 多瑙河与国会大厦",
    urls: ["/templates/budapest-parliament-danube.jpg"],
  },
  {
    match: /爱丁堡|Edinburgh|卡尔顿山|苏格兰|Scotland/i,
    label: "爱丁堡 · 卡尔顿山与老城",
    urls: ["/templates/edinburgh-calton-hill.jpg"],
  },
];

/** 内置图库按「地标 → 城市」优先级返回候选 */
export function libraryCovers(
  city: string,
  landmarks: string[] = [],
): CoverOption[] {
  const options: CoverOption[] = [];
  const seen = new Set<string>();

  const push = (entry: LibraryEntry) => {
    for (const url of entry.urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      options.push({ url, label: entry.label, origin: "LIBRARY" });
    }
  };

  // 先匹配行程内的地标（更精准），再匹配城市
  for (const landmark of landmarks) {
    for (const entry of LIBRARY) {
      if (entry.match.test(landmark)) push(entry);
    }
  }
  for (const entry of LIBRARY) {
    if (entry.match.test(city)) push(entry);
  }
  return options;
}

/** 目的地默认封面（服务端用于新建旅程时写入 coverImage） */
export function defaultCoverFor(
  city: string,
  landmarks: string[] = [],
): CoverOption | null {
  return libraryCovers(city, landmarks)[0] ?? null;
}

/**
 * 装载失败时的兜底地址：
 * 内置图库命中就回退到本地实景图，否则回退到通用风光图。
 */
export function fallbackCoverFor(city: string): string {
  return libraryCovers(city)[0]?.url ?? GENERIC_FALLBACK_COVER;
}