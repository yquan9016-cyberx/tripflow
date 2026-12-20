/**
 * 城市 → 代表性地标（真实建筑 / 风景），用于旅程封面取图。
 * 只存名称，取图时通过维基百科条目主图或维基共享资源检索真实摄影作品，
 * 避免出现「城市名 + 街道」这类跑偏配图，也绝不使用 AI 生成图。
 */

interface LandmarkEntry {
  city: string;
  aliases: string[];
  /** 中文维基百科条目名（优先） */
  zh: string;
  /** 英文维基百科条目名（备用） */
  en: string;
}

const LANDMARKS: LandmarkEntry[] = [
  { city: "首尔", aliases: ["seoul", "서울"], zh: "景福宫", en: "Gyeongbokgung" },
  { city: "釜山", aliases: ["busan", "부산"], zh: "广安大桥", en: "Gwangandaegyo" },
  { city: "济州", aliases: ["jeju", "제주"], zh: "城山日出峰", en: "Seongsan Ilchulbong" },
  { city: "东京", aliases: ["tokyo", "東京"], zh: "东京塔", en: "Tokyo Tower" },
  { city: "大阪", aliases: ["osaka", "大阪"], zh: "大阪城", en: "Osaka Castle" },
  { city: "京都", aliases: ["kyoto", "京都"], zh: "清水寺", en: "Kiyomizu-dera" },
  { city: "札幌", aliases: ["sapporo", "札幌"], zh: "札幌电视塔", en: "Sapporo TV Tower" },
  { city: "北京", aliases: ["beijing", "北京"], zh: "故宫", en: "Forbidden City" },
  { city: "上海", aliases: ["shanghai", "上海"], zh: "东方明珠广播电视塔", en: "Oriental Pearl Tower" },
  { city: "成都", aliases: ["chengdu", "成都"], zh: "宽窄巷子", en: "Kuanzhai Alley" },
  { city: "杭州", aliases: ["hangzhou", "杭州"], zh: "雷峰塔", en: "Leifeng Pagoda" },
  { city: "西安", aliases: ["xi'an", "xian", "西安"], zh: "大雁塔", en: "Giant Wild Goose Pagoda" },
  { city: "重庆", aliases: ["chongqing", "重庆"], zh: "洪崖洞", en: "Hongyadong" },
  { city: "广州", aliases: ["guangzhou", "广州"], zh: "广州塔", en: "Canton Tower" },
  { city: "香港", aliases: ["hong kong", "香港"], zh: "维多利亚港", en: "Victoria Harbour" },
  { city: "台北", aliases: ["taipei", "台北", "臺北"], zh: "台北101", en: "Taipei 101" },
  { city: "新加坡", aliases: ["singapore"], zh: "滨海湾金沙", en: "Marina Bay Sands" },
  { city: "曼谷", aliases: ["bangkok", "กรุงเทพ"], zh: "大皇宫", en: "Grand Palace" },
  { city: "吉隆坡", aliases: ["kuala lumpur"], zh: "双峰塔", en: "Petronas Towers" },
  { city: "巴黎", aliases: ["paris"], zh: "埃菲尔铁塔", en: "Eiffel Tower" },
  { city: "伦敦", aliases: ["london"], zh: "大本钟", en: "Big Ben" },
  { city: "罗马", aliases: ["rome", "roma"], zh: "罗马斗兽场", en: "Colosseum" },
  { city: "米兰", aliases: ["milan", "milano"], zh: "米兰大教堂", en: "Milan Cathedral" },
  { city: "威尼斯", aliases: ["venice", "venezia"], zh: "圣马可广场", en: "St Mark's Square" },
  { city: "巴塞罗那", aliases: ["barcelona"], zh: "圣家堂", en: "Sagrada Família" },
  { city: "马德里", aliases: ["madrid"], zh: "马德里王宫", en: "Royal Palace of Madrid" },
  { city: "柏林", aliases: ["berlin"], zh: "勃兰登堡门", en: "Brandenburg Gate" },
  { city: "阿姆斯特丹", aliases: ["amsterdam"], zh: "阿姆斯特丹王宫", en: "Royal Palace of Amsterdam" },
  { city: "维也纳", aliases: ["vienna", "wien"], zh: "美泉宫", en: "Schönbrunn Palace" },
  { city: "布拉格", aliases: ["prague", "praha"], zh: "布拉格城堡", en: "Prague Castle" },
  { city: "里斯本", aliases: ["lisbon", "lisboa"], zh: "贝伦塔", en: "Belém Tower" },
  { city: "波尔图", aliases: ["porto", "oporto"], zh: "路易一世大桥", en: "Luís I Bridge" },
  { city: "雷克雅未克", aliases: ["reykjavik", "reykjavík"], zh: "哈尔格林姆教堂", en: "Hallgrímskirkja" },
  { city: "纽约", aliases: ["new york"], zh: "自由女神像", en: "Statue of Liberty" },
  { city: "洛杉矶", aliases: ["los angeles"], zh: "好莱坞标志", en: "Hollywood Sign" },
  { city: "旧金山", aliases: ["san francisco"], zh: "金门大桥", en: "Golden Gate Bridge" },
  { city: "西雅图", aliases: ["seattle"], zh: "太空针塔", en: "Space Needle" },
  { city: "多伦多", aliases: ["toronto"], zh: "加拿大国家电视塔", en: "CN Tower" },
  { city: "悉尼", aliases: ["sydney"], zh: "悉尼歌剧院", en: "Sydney Opera House" },
  { city: "墨尔本", aliases: ["melbourne"], zh: "弗林德斯街车站", en: "Flinders Street railway station" },
  { city: "奥克兰", aliases: ["auckland"], zh: "天空塔", en: "Sky Tower" },
  { city: "迪拜", aliases: ["dubai", "دبي"], zh: "哈利法塔", en: "Burj Khalifa" },
  { city: "伊斯坦布尔", aliases: ["istanbul", "istanbul"], zh: "圣索菲亚大教堂", en: "Hagia Sophia" },
  { city: "开罗", aliases: ["cairo"], zh: "吉萨金字塔", en: "Great Pyramid of Giza" },
  { city: "开普敦", aliases: ["cape town"], zh: "桌山", en: "Table Mountain" },
];

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function resolveCityLandmark(
  city: string,
): { zh: string; en: string } | null {
  const key = normalize(city);
  if (!key) return null;
  const hit = LANDMARKS.find((entry) => {
    if (normalize(entry.city) === key) return true;
    return entry.aliases.some((alias) => normalize(alias) === key);
  });
  return hit ? { zh: hit.zh, en: hit.en } : null;
}

/** 已收录地标封面的城市名（文本解析时用于识别目的地） */
export const LANDMARK_CITIES: string[] = LANDMARKS.map((entry) => entry.city);

/**
 * 反向推断：文本里没写城市名、但出现了该城市的代表性地标时，反推出城市。
 * 例：「景福宫 / 北村韩屋村」→ 首尔；「清水寺 / 伏见稻荷」→ 京都。
 * 仅在明确的城市名缺失时使用，命中越长（越具体）的地标名优先级越高。
 */
/** 按出现顺序找出文本中提到的所有已知城市（去重，保留首次出现位置） */
export function findCityMentions(
  text: string,
): { city: string; index: number }[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const hits: { city: string; index: number }[] = [];
  for (const entry of LANDMARKS) {
    const names = [entry.city, ...entry.aliases].filter(
      (name) => name.trim().length >= 2,
    );
    let first = -1;
    for (const name of names) {
      const index = lower.indexOf(name.trim().toLowerCase());
      if (index >= 0 && (first < 0 || index < first)) first = index;
    }
    if (first >= 0) hits.push({ city: entry.city, index: first });
  }
  return hits.sort((a, b) => a.index - b.index);
}

/** 文本中首个提到的已知城市（多城市行程的默认上下文） */
export function firstCityMention(text: string): string | null {
  return findCityMentions(text)[0]?.city ?? null;
}

export function inferCityFromLandmarks(text: string): string | null {
  let best: { city: string; length: number; index: number } | null = null;
  for (const entry of LANDMARKS) {
    const candidates = [entry.zh, ...entry.aliases].filter(
      (name) => name.length >= 2,
    );
    for (const name of candidates) {
      const index = text.toLowerCase().indexOf(name.toLowerCase());
      if (index < 0) continue;
      if (
        !best ||
        name.length > best.length ||
        (name.length === best.length && index < best.index)
      ) {
        best = { city: entry.city, length: name.length, index };
      }
    }
  }
  return best?.city ?? null;
}
