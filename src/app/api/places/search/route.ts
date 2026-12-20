import { NextResponse } from "next/server";

import {
  SEARCH_CACHE_TTL_MS,
  gridKey,
  readApiCache,
  writeApiCache,
} from "@/src/services/apiCache";
import {
  gcj02ToWgs84,
  googleRegionCode,
  languageForRegion,
  regionForPoint,
  wgs84ToGcj02,
} from "@/src/services/geoRegion";
import {
  googleMapsFallbackNotice,
  googleMapsStatus,
  googleTextSearch,
} from "@/src/lib/google-maps";

export const dynamic = "force-dynamic";

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const USER_AGENT =
  "TripFlow/0.1 (travel itinerary demo; contact: dev@tripflow.local)";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const LLM_API_KEY =
  process.env.LLM_API_KEY ??
  process.env.DEEPSEEK_API_KEY ??
  process.env.OPENAI_API_KEY ??
  "";
const LLM_BASE_URL = (
  process.env.LLM_BASE_URL ??
  (process.env.DEEPSEEK_API_KEY
    ? "https://api.deepseek.com/v1"
    : "https://api.openai.com/v1")
).replace(/\/$/, "");
const LLM_MODEL =
  process.env.LLM_MODEL ??
  (process.env.DEEPSEEK_API_KEY ? "deepseek-chat" : "gpt-4o-mini");

type Category =
  | "SUBWAY"
  | "BUS"
  | "AIRPORT"
  | "FOOD"
  | "SHOPPING"
  | "ATTRACTION"
  | "EVENT"
  | "DISTRICT"
  | "ADDRESS";

const CATEGORY_META: Record<
  Category,
  { label: string; emoji: string; group: string }
> = {
  SUBWAY: { label: "地铁站", emoji: "🚇", group: "交通" },
  BUS: { label: "公交站", emoji: "🚌", group: "交通" },
  AIRPORT: { label: "机场/枢纽", emoji: "🛫", group: "交通" },
  FOOD: { label: "餐厅/咖啡", emoji: "☕", group: "餐饮" },
  SHOPPING: { label: "购物", emoji: "🛍️", group: "购物" },
  ATTRACTION: { label: "景点", emoji: "🏛️", group: "景点" },
  EVENT: { label: "演出/场馆", emoji: "🎤", group: "景点" },
  DISTRICT: { label: "商圈/区域", emoji: "📍", group: "区域" },
  ADDRESS: { label: "地址/地点", emoji: "📌", group: "地址" },
};

interface PlaceResult {
  id: string;
  name: string;
  localName: string | null;
  address: string;
  lat: number;
  lng: number;
  category: Category;
  categoryLabel: string;
  emoji: string;
  group: string;
  source: "google" | "mapbox" | "dictionary" | "osm" | "amap";
  distanceMeters: number;
  /** Google Place ID（source = google 时可用，便于后续导航 / 详情） */
  placeId?: string | null;
  /** 字典命中精度：0 完全匹配 / 1 名称包含 / 2 仅关键词命中（仅内部排序用） */
  matchScore?: number;
}

interface AliasEntry {
  zh: string;
  ko: string;
  en: string;
  lat: number;
  lng: number;
  category: Category;
  address?: string;
  /** 品牌别名（仅在用户输入包含该关键词时命中） */
  keywords?: string[];
  /** 道路名/门牌别名（用于中文或韩文详细地址命中） */
  addressKeys?: string[];
}

/** 高频商圈 / 交通枢纽的中文-韩文-英文纠偏字典 */
const DESTINATION_ALIASES: AliasEntry[] = [
  // —— 高频场馆 / 地标（优先于下面的泛区域条目命中）——
  {
    zh: "奥林匹克体操竞技场",
    ko: "올림픽체조경기장",
    en: "KSPO DOME",
    lat: 37.51922,
    lng: 127.1274,
    category: "EVENT",
    address: "서울 송파구 올림픽로 424",
    keywords: ["kspo dome", "kspo", "체조경기장", "奥林匹克体操馆"],
  },
  {
    zh: "高尺天空巨蛋",
    ko: "고척스카이돔",
    en: "Gocheok Sky Dome",
    lat: 37.49833,
    lng: 126.86667,
    category: "EVENT",
    address: "서울 구로구 경인로 430",
    keywords: ["高尺巨蛋", "高尺sky巨蛋", "고척스카이돔", "고척 돔", "gocheok sky dome"],
  },
  {
    zh: "蚕室综合运动场",
    ko: "잠실종합운동장",
    en: "Jamsil Sports Complex",
    lat: 37.51589,
    lng: 127.07275,
    category: "EVENT",
    address: "서울 송파구 올림픽로 25",
    keywords: ["蚕室体育场", "蚕室运动场", "잠실종합운동장", "잠실 운동장"],
  },
  {
    zh: "蚕室室内体育馆",
    ko: "잠실실내체육관",
    en: "Jamsil Indoor Stadium",
    lat: 37.51636,
    lng: 127.07596,
    category: "EVENT",
    address: "서울 송파구 올림픽로 25",
    keywords: ["잠실실내체육관", "잠실 실내체육관"],
  },
  {
    zh: "奖忠体育馆",
    ko: "장충체육관",
    en: "Jangchung Arena",
    lat: 37.55806,
    lng: 127.00667,
    category: "EVENT",
    address: "서울 중구 동호로 241",
    keywords: ["장충체육관", "장충 아레나", "jangchung arena"],
  },
  {
    zh: "高阳体育馆",
    ko: "고양체육관",
    en: "Goyang Gymnasium",
    lat: 37.67455,
    lng: 126.74196,
    category: "EVENT",
    address: "경기도 고양시 일산서구 중앙로 1601",
    keywords: ["고양체육관", "goyang gymnasium"],
  },
  {
    zh: "韩国国际会展中心",
    ko: "킨텍스",
    en: "KINTEX",
    lat: 37.66889,
    lng: 126.74556,
    category: "EVENT",
    address: "경기도 고양시 일산서구 킨텍스로 217-60",
    keywords: ["kintex", "킨텍스", "国际会展中心"],
  },
  {
    zh: "奥林匹克公园",
    ko: "올림픽공원",
    en: "Olympic Park",
    lat: 37.52068,
    lng: 127.1215,
    category: "ATTRACTION",
    address: "서울 송파구 올림픽로 424",
    keywords: ["올림픽공원", "olympic park"],
  },
  {
    zh: "南山公园",
    ko: "남산공원",
    en: "Namsan Park",
    lat: 37.55486,
    lng: 126.97924,
    category: "ATTRACTION",
    address: "서울 중구 삼일대로 231",
    keywords: ["남산공원", "namsan park"],
  },
  {
    zh: "乐天世界塔",
    ko: "롯데월드타워",
    en: "Lotte World Tower",
    lat: 37.51252,
    lng: 127.10255,
    category: "ATTRACTION",
    address: "서울 송파구 올림픽로 300",
    keywords: ["롯데월드타워", "lotte world tower", "乐天塔"],
  },
  {
    zh: "首尔大学",
    ko: "서울대학교",
    en: "Seoul National University",
    lat: 37.46,
    lng: 126.9525,
    category: "ATTRACTION",
    address: "서울 관악구 관악로 1",
    keywords: ["서울대학교", "서울대", "snu"],
  },
  {
    zh: "仁寺洞",
    ko: "인사동",
    en: "Insadong",
    lat: 37.573,
    lng: 126.986,
    category: "DISTRICT",
    address: "서울 종로구 인사동",
    keywords: ["인사동", "insadong"],
  },
  {
    zh: "大学路",
    ko: "대학로",
    en: "Daehak-ro",
    lat: 37.58251,
    lng: 127.00308,
    category: "DISTRICT",
    address: "서울 종로구 대학로",
    keywords: ["대학로", "daehakro", "daehak-ro"],
  },
  {
    zh: "汉江公园",
    ko: "한강공원",
    en: "Han River Park",
    lat: 37.51758,
    lng: 127.08672,
    category: "ATTRACTION",
    address: "서울 한강공원",
    keywords: ["한강공원", "han river park", "汉江市民公园"],
  },
  {
    zh: "南大门市场",
    ko: "남대문시장",
    en: "Namdaemun Market",
    lat: 37.55944,
    lng: 126.97742,
    category: "SHOPPING",
    address: "서울 중구 남대문시장4길 21",
    keywords: ["남대문시장", "namdaemun market"],
  },
  {
    zh: "通仁市场",
    ko: "통인시장",
    en: "Tongin Market",
    lat: 37.58075,
    lng: 126.97047,
    category: "SHOPPING",
    address: "서울 종로구 자하문로15길 18",
    keywords: ["통인시장", "tongin market"],
  },
  {
    zh: "清溪川",
    ko: "청계천",
    en: "Cheonggyecheon",
    lat: 37.56902,
    lng: 126.97771,
    category: "ATTRACTION",
    address: "서울 종로구 청계천로",
    keywords: ["청계천", "cheonggyecheon"],
  },
  {
    zh: "光化门",
    ko: "광화문",
    en: "Gwanghwamun",
    lat: 37.57596,
    lng: 126.97685,
    category: "ATTRACTION",
    address: "서울 종로구 사직로 161",
    keywords: ["광화문", "gwanghwamun"],
  },
  {
    zh: "29CM HOME 圣水2号店",
    ko: "이구홈 성수2",
    en: "29CM HOME Seongsu 2",
    lat: 37.54257,
    lng: 127.05576,
    category: "SHOPPING",
    address: "서울 성동구 연무장길 110 2~3층",
    keywords: ["29cm home", "29cm圣水", "圣水家居", "이구홈"],
    addressKeys: [
      "演武场路110",
      "演武场路 110",
      "연무장길 110",
      "연무장길110",
      "성수동2가 315-10",
      "성수동2가315-10",
    ],
  },
  { zh: "圣水洞", ko: "성수동", en: "Seongsu-dong", lat: 37.5446, lng: 127.0559, category: "DISTRICT", address: "서울 성동구 성수동" },
  { zh: "圣水站", ko: "성수역", en: "Seongsu Station", lat: 37.5446, lng: 127.0559, category: "SUBWAY", address: "서울 성동구 아차산로 100" },
  { zh: "圣水联邦", ko: "성수연방", en: "Seongsu Yeonbang", lat: 37.5436, lng: 127.056, category: "FOOD", address: "서울 성동구 성수이로14길 14" },
  { zh: "圣水洞咖啡街", ko: "성수동카페거리", en: "Seongsu Cafe Street", lat: 37.5446, lng: 127.0559, category: "FOOD", address: "서울 성동구 성수동2가" },
  { zh: "首尔林", ko: "서울숲", en: "Seoul Forest", lat: 37.5444, lng: 127.0374, category: "ATTRACTION", address: "서울 성동구 뚝섬로 273" },
  { zh: "弘大", ko: "홍대입구", en: "Hongdae", lat: 37.5572, lng: 126.9245, category: "DISTRICT", address: "서울 마포구 홍익로" },
  { zh: "弘大入口站", ko: "홍대입구역", en: "Hongik University Station", lat: 37.5572, lng: 126.9245, category: "SUBWAY", address: "서울 마포구 양화로 188" },
  { zh: "明洞", ko: "명동", en: "Myeongdong", lat: 37.5636, lng: 126.9834, category: "DISTRICT", address: "서울 중구 명동" },
  { zh: "明洞站", ko: "명동역", en: "Myeongdong Station", lat: 37.5609, lng: 126.9862, category: "SUBWAY", address: "서울 중구 퇴계로 지하 126" },
  { zh: "江南", ko: "강남", en: "Gangnam", lat: 37.4979, lng: 127.0276, category: "DISTRICT", address: "서울 강남구 강남대로" },
  { zh: "江南站", ko: "강남역", en: "Gangnam Station", lat: 37.4979, lng: 127.0276, category: "SUBWAY", address: "서울 강남구 강남대로 지하 396" },
  { zh: "梨泰院", ko: "이태원", en: "Itaewon", lat: 37.5345, lng: 126.9946, category: "DISTRICT", address: "서울 용산구 이태원로" },
  { zh: "景福宫", ko: "경복궁", en: "Gyeongbokgung Palace", lat: 37.5796, lng: 126.977, category: "ATTRACTION", address: "서울 종로구 사직로 161" },
  { zh: "北村韩屋村", ko: "북촌한옥마을", en: "Bukchon Hanok Village", lat: 37.5826, lng: 126.983, category: "ATTRACTION", address: "서울 종로구 계동길 37" },
  { zh: "三清洞", ko: "삼청동", en: "Samcheong-dong", lat: 37.584, lng: 126.982, category: "DISTRICT", address: "서울 종로구 삼청동" },
  { zh: "益善洞", ko: "익선동", en: "Ikseon-dong", lat: 37.5744, lng: 126.9896, category: "DISTRICT", address: "서울 종로구 익선동" },
  { zh: "广藏市场", ko: "광장시장", en: "Gwangjang Market", lat: 37.57, lng: 126.9996, category: "SHOPPING", address: "서울 종로구 창경궁로 88" },
  { zh: "东大门", ko: "동대문", en: "Dongdaemun", lat: 37.5665, lng: 127.0092, category: "DISTRICT", address: "서울 중구 을지로" },
  { zh: "东大门设计广场", ko: "동대문디자인플라자", en: "Dongdaemun Design Plaza", lat: 37.5665, lng: 127.0092, category: "ATTRACTION", address: "서울 중구 을지로 281" },
  { zh: "南山塔", ko: "N서울타워", en: "N Seoul Tower", lat: 37.5512, lng: 126.9882, category: "ATTRACTION", address: "서울 용산구 남산공원길 105" },
  { zh: "首尔塔", ko: "N서울타워", en: "N Seoul Tower", lat: 37.5512, lng: 126.9882, category: "ATTRACTION", address: "서울 용산구 남산공원길 105" },
  { zh: "蚕室", ko: "잠실", en: "Jamsil", lat: 37.5133, lng: 127.1, category: "DISTRICT", address: "서울 송파구 잠실동" },
  { zh: "乐天世界", ko: "롯데월드", en: "Lotte World", lat: 37.5111, lng: 127.098, category: "ATTRACTION", address: "서울 송파구 올림픽로 240" },
  { zh: "汝矣岛", ko: "여의도", en: "Yeouido", lat: 37.5219, lng: 126.9245, category: "DISTRICT", address: "서울 영등포구 여의도동" },
  { zh: "汉江", ko: "한강", en: "Han River", lat: 37.5285, lng: 126.933, category: "ATTRACTION", address: "서울 한강공원" },
  { zh: "新沙洞", ko: "신사동", en: "Sinsa-dong", lat: 37.517, lng: 127.0203, category: "DISTRICT", address: "서울 강남구 신사동" },
  { zh: "狎鸥亭", ko: "압구정", en: "Apgujeong", lat: 37.527, lng: 127.039, category: "DISTRICT", address: "서울 강남구 압구정동" },
  { zh: "清潭洞", ko: "청담동", en: "Cheongdam-dong", lat: 37.523, lng: 127.053, category: "DISTRICT", address: "서울 강남구 청담동" },
  { zh: "梨大", ko: "이대", en: "Ewha Womans University", lat: 37.5564, lng: 126.946, category: "DISTRICT", address: "서울 서대문구 이화여대길 52" },
  { zh: "建大", ko: "건대입구", en: "Konkuk University", lat: 37.5404, lng: 127.0695, category: "DISTRICT", address: "서울 광진구 아차산로" },
  { zh: "COEX", ko: "코엑스", en: "COEX Mall", lat: 37.5115, lng: 127.0595, category: "SHOPPING", address: "서울 강남구 영동대로 513" },
  { zh: "仁川机场", ko: "인천공항", en: "Incheon Airport", lat: 37.4602, lng: 126.4407, category: "AIRPORT", address: "인천 중구 공항로 272" },
  {
    zh: "高阳体育场",
    ko: "고양종합운동장",
    en: "Goyang Stadium",
    lat: 37.67634,
    lng: 126.74319,
    category: "EVENT",
    address: "경기도 고양시 일산서구 중앙로 1601",
    keywords: [
      "高阳综合运动场",
      "高阳综合体育场",
      "高阳运动场",
      "高阳体育场",
      "goyang stadium",
      "고양종합운동장",
      "고양 종합 운동장",
    ],
    addressKeys: ["중앙로 1601", "중앙로1601", "중앙로1601번길"],
  },
];

interface CacheEntry {
  at: number;
  items: PlaceResult[];
  floorNote: string | null;
}

const cache = new Map<string, CacheEntry>();
let lastNominatimAt = 0;

interface LlmExpansion {
  officialKoNames: string[];
  streetAddressKo: string | null;
  floorNote: string | null;
  category: string | null;
}

const llmCache = new Map<string, { at: number; value: LlmExpansion }>();

/** 剥离楼层/房间号，返回可检索主地址与楼层备注 */
function preprocessQuery(raw: string): {
  cleaned: string;
  floorNote: string | null;
} {
  const patterns: RegExp[] = [
    /\d+\s*[~\-–]\s*\d+\s*(?:층|层)/g,
    /(?:지하\s*)?\d+\s*(?:층|层)/g,
    /\bB\s*\d+\s*(?:층|层|F)?/gi,
    /\d{3,4}\s*(?:호|室|号)/g,
    /\b\d+\s*F\b/gi,
  ];
  let cleaned = raw;
  const notes: string[] = [];
  for (const pattern of patterns) {
    cleaned = cleaned.replace(pattern, (match) => {
      notes.push(match.trim());
      return " ";
    });
  }
  cleaned = cleaned
    .replace(/\s+/g, " ")
    .replace(/[,，、]+$/g, "")
    .trim();
  if (!cleaned) cleaned = raw.trim();
  return {
    cleaned,
    floorNote:
      notes.length > 0 ? Array.from(new Set(notes)).join(" ") : null,
  };
}

/** 轻量 LLM 跨语言查询扩展（1.5s 超时，未配置 Key 时直接返回 null） */
async function expandQueryWithLlm(
  rawQuery: string,
  cleaned: string,
  floorNote: string | null,
  destination: string,
): Promise<LlmExpansion | null> {
  if (!LLM_API_KEY) return null;
  const cacheKey = `${normalize(destination)}|${normalize(rawQuery)}`;
  const cached = llmCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  const system = `你是旅行地点检索助手。当前目的地：${destination || "首尔"}。把用户的口语、中文译名或中文地址，标准化为当地官方语言（韩语等）的地图检索词。只返回 JSON 对象，字段如下：
{"official_ko_names":["2-3个最可能被地图命中的当地语言店名或场所名"],"street_address_ko":"标准当地语言道路名+门牌号（没有则 null）","floor_note":"楼层/房间信息（没有则 null）","category":"ATTRACTION|RESTAURANT|SHOPPING|EVENT|HOTEL|FLIGHT 之一或 null"}
不要编造门牌号；不确定的字段返回 null 或空数组。`;
  const user = `原始输入：${rawQuery}\n清洗后地址：${cleaned}\n已识别楼层：${floorNote ?? "无"}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        temperature: 0.2,
        max_tokens: 300,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = json.choices?.[0]?.message?.content ?? "";
    const jsonText = content
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/```\s*$/i, "")
      .trim();
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    const names = Array.isArray(parsed.official_ko_names)
      ? parsed.official_ko_names
          .filter(
            (name): name is string =>
              typeof name === "string" && name.trim().length > 0,
          )
          .slice(0, 3)
      : [];
    const value: LlmExpansion = {
      officialKoNames: names,
      streetAddressKo:
        typeof parsed.street_address_ko === "string"
          ? parsed.street_address_ko.trim()
          : null,
      floorNote:
        typeof parsed.floor_note === "string"
          ? parsed.floor_note.trim()
          : null,
      category:
        typeof parsed.category === "string" ? parsed.category : null,
    };
    llmCache.set(cacheKey, { at: Date.now(), value });
    return value;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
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

function normalize(text: string): string {
  return text.trim().toLowerCase();
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchAliases(query: string): AliasEntry[] {
  const q = normalize(query);
  if (q.length < 2) return [];
  return DESTINATION_ALIASES.filter((entry) => {
    const matched = [entry.zh, entry.ko, entry.en].some((token) => {
      const value = normalize(token);
      return value && (value.includes(q) || q.includes(value));
    });
    if (matched) return true;
    return [...(entry.keywords ?? []), ...(entry.addressKeys ?? [])].some(
      (keyword) => q.includes(normalize(keyword)),
    );
  });
}

/**
 * 中文 → 韩文常用地名/场所后缀词表。
 * 用于在没有 LLM Key 时，把「高阳体育场」「汉江公园」这类中文地名
 * 机械翻译成韩文检索词，再交给 Mapbox / OSM 查询。
 */
const ZH_KO_TOKENS: [string, string][] = [
  // 城市 / 区域
  ["首尔", "서울"],
  ["高阳", "고양"],
  ["仁川", "인천"],
  ["釜山", "부산"],
  ["济州", "제주"],
  ["大邱", "대구"],
  ["水原", "수원"],
  ["坡州", "파주"],
  ["龙仁", "용인"],
  ["松岛", "송도"],
  ["月尾岛", "월미도"],
  ["明洞", "명동"],
  ["弘大", "홍대"],
  ["江南", "강남"],
  ["圣水", "성수"],
  ["梨泰院", "이태원"],
  ["汝矣岛", "여의도"],
  ["蚕室", "잠실"],
  ["三清洞", "삼청동"],
  ["北村", "북촌"],
  ["益善洞", "익선동"],
  ["延南洞", "연남동"],
  ["汉南洞", "한남동"],
  ["新沙", "신사"],
  ["狎鸥亭", "압구정"],
  ["清潭", "청담"],
  ["仁寺洞", "인사동"],
  ["大学路", "대학로"],
  ["光化门", "광화문"],
  ["东大门", "동대문"],
  ["南大门", "남대문"],
  ["南山", "남산"],
  ["汉江", "한강"],
  ["清溪川", "청계천"],
  ["奥林匹克", "올림픽"],
  ["高尺", "고척"],
  ["奖忠", "장충"],
  ["庆熙", "경희"],
  ["梨花", "이화"],
  ["弘益", "홍익"],
  ["建国", "건국"],
  ["延世", "연세"],
  ["高丽", "고려"],
  ["成均馆", "성균관"],
  ["首尔大学", "서울대학교"],
  ["乐天", "롯데"],
  ["新世界", "신세계"],
  ["现代", "현대"],
  ["景福宫", "경복궁"],
  ["昌德宫", "창덕궁"],
  ["德寿宫", "덕수궁"],
  ["广藏市场", "광장시장"],
  ["通仁市场", "통인시장"],
  ["南大门市场", "남대문시장"],
  ["东大门设计广场", "동대문디자인플라자"],
  ["世界", "월드"],
  ["天空", "스카이"],
  ["塔", "타워"],
  // 场所类型
  ["综合运动场", "종합운동장"],
  ["体育场", "종합운동장"],
  ["体育馆", "체육관"],
  ["竞技场", "아레나"],
  ["体操竞技场", "체조경기장"],
  ["手球竞技场", "핸드볼경기장"],
  ["巨蛋", "돔"],
  ["公园", "공원"],
  ["大学", "대학교"],
  ["地铁站", "역"],
  ["火车站", "역"],
  ["车站", "역"],
  ["机场", "공항"],
  ["市场", "시장"],
  ["宫殿", "궁"],
  ["宫", "궁"],
  ["美术馆", "미술관"],
  ["博物馆", "박물관"],
  ["百货", "백화점"],
  ["购物中心", "쇼핑몰"],
  ["免税店", "면세점"],
  ["奥特莱斯", "아울렛"],
  ["咖啡厅", "카페"],
  ["咖啡", "카페"],
  ["酒店", "호텔"],
  ["图书馆", "도서관"],
  ["医院", "병원"],
  ["教堂", "성당"],
  ["寺庙", "사찰"],
  ["乐园", "월드"],
  ["游乐园", "놀이공원"],
  ["海滩", "해변"],
  ["大桥", "대교"],
  ["广场", "광장"],
  ["步行街", "거리"],
  ["商圈", "거리"],
  ["展望台", "전망대"],
  ["水族馆", "아쿠아리움"],
  ["动物园", "동물원"],
  ["植物园", "식물원"],
  ["汗蒸房", "찜질방"],
  ["烤肉", "고기"],
  ["炸鸡", "치킨"],
  ["面包店", "빵집"],
  ["便利店", "편의점"],
  ["会展中心", "컨벤션"],
];

const ZH_KO_TOKENS_BY_LENGTH = [...ZH_KO_TOKENS].sort(
  (a, b) => b[0].length - a[0].length,
);

/**
 * 把中文检索词机械翻译为韩文候选词；无法完整翻译（仍有中文残留）时返回空数组。
 * 例如「高阳体育场」→「고양 종합운동장」。
 */
function translateZhToKo(query: string): string[] {
  if (!hasChinese(query)) return [];
  const stripped = query.replace(/[（(][^）)]*[）)]/g, " ").trim();
  let translated = stripped;
  for (const [zh, ko] of ZH_KO_TOKENS_BY_LENGTH) {
    translated = translated.split(zh).join(` ${ko} `);
  }
  const cleaned = translated
    .replace(/[^\uAC00-\uD7A3A-Za-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || !/[\uAC00-\uD7A3]/.test(cleaned)) return [];
  // 若仍有中文残留，说明存在词表未覆盖的专有名词，机械翻译不可靠
  if (/[\u4e00-\u9fa5]/.test(cleaned)) return [];
  return Array.from(new Set([cleaned, cleaned.replace(/\s+/g, "")]));
}

function buildTerms(query: string, aliases: AliasEntry[]): string[] {
  const terms = new Set<string>([query.trim()]);
  for (const alias of aliases) {
    terms.add(alias.ko);
    terms.add(alias.zh);
  }
  // 中文地名机械翻译出的韩文候选词（无 LLM Key 时的主要跨语言兜底）
  for (const term of translateZhToKo(query)) terms.add(term);
  return Array.from(terms).filter((term) => term.length >= 1).slice(0, 4);
}

function categoryFromOsm(
  category: string | undefined,
  type: string | undefined,
): Category {
  const value = `${category ?? ""}/${type ?? ""}`.toLowerCase();
  if (value.includes("subway") || value.includes("railway/station")) return "SUBWAY";
  if (value.includes("bus_stop") || value.includes("bus_station")) return "BUS";
  if (value.includes("airport")) return "AIRPORT";
  if (/(restaurant|cafe|fast_food|bar|bakery|pub)/.test(value)) return "FOOD";
  if (/(shop|mall|marketplace|supermarket|convenience)/.test(value)) return "SHOPPING";
  if (/(attraction|museum|gallery|park|viewpoint|monument|historic)/.test(value)) return "ATTRACTION";
  if (/(suburb|neighbourhood|quarter|district|city_district)/.test(value)) return "DISTRICT";
  return "ADDRESS";
}

function categoryFromTags(tags: Record<string, string>): Category {
  if (tags.railway === "station" || tags.station === "subway" || tags.subway === "yes") {
    return "SUBWAY";
  }
  if (tags.highway === "bus_stop" || tags.amenity === "bus_station") return "BUS";
  if (tags.aeroway === "aerodrome" || tags.amenity === "airport") return "AIRPORT";
  if (["restaurant", "cafe", "fast_food", "bar", "bakery", "pub"].includes(tags.amenity ?? "")) {
    return "FOOD";
  }
  if (tags.shop || tags.amenity === "marketplace" || tags.landuse === "retail") {
    return "SHOPPING";
  }
  if (tags.tourism || tags.leisure === "park" || tags.historic) return "ATTRACTION";
  return "ADDRESS";
}

function categoryFromGoogle(types: string[] = [], primaryType?: string): Category {
  const all = [primaryType ?? "", ...types].join(",");
  if (/(subway_station|train_station)/.test(all)) return "SUBWAY";
  if (/(bus_station|bus_stop|transit_station)/.test(all)) return "BUS";
  if (/airport/.test(all)) return "AIRPORT";
  if (/(restaurant|cafe|bar|bakery|meal_takeaway)/.test(all)) return "FOOD";
  if (/(shopping_mall|department_store|store|supermarket)/.test(all)) return "SHOPPING";
  if (/(tourist_attraction|museum|park|art_gallery)/.test(all)) return "ATTRACTION";
  if (/(neighborhood|sublocality|locality)/.test(all)) return "DISTRICT";
  return "ADDRESS";
}

function finalize(
  result: Omit<PlaceResult, "categoryLabel" | "emoji" | "group" | "distanceMeters">,
  center: { lat: number; lng: number },
): PlaceResult {
  const meta = CATEGORY_META[result.category];
  return {
    ...result,
    categoryLabel: meta.label,
    emoji: meta.emoji,
    group: meta.group,
    distanceMeters: haversineMeters(center.lat, center.lng, result.lat, result.lng),
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

interface NominatimItem {
  place_id: number;
  lat: string;
  lon: string;
  name?: string;
  display_name: string;
  category?: string;
  class?: string;
  type?: string;
  addresstype?: string;
  namedetails?: Record<string, string>;
}

async function searchNominatim(
  term: string,
  center: { lat: number; lng: number },
): Promise<PlaceResult[]> {
  const wait = Math.max(0, 1000 - (Date.now() - lastNominatimAt));
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastNominatimAt = Date.now();

  const delta = 0.18;
  const viewbox = [
    center.lng - delta,
    center.lat + delta,
    center.lng + delta,
    center.lat - delta,
  ].join(",");
  const params = new URLSearchParams({
    format: "jsonv2",
    q: term,
    "accept-language": "zh-CN,ko,en",
    addressdetails: "1",
    namedetails: "1",
    limit: "10",
    viewbox,
    bounded: "0",
  });
  const response = await fetchWithTimeout(
    `${NOMINATIM_URL}?${params.toString()}`,
    { headers: { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,ko,en" } },
    6000,
  );
  if (!response.ok) return [];
  const items = (await response.json()) as NominatimItem[];
  return items.map((item) => {
    const details = item.namedetails ?? {};
    const localName =
      details["name:ko"] ?? details["name"] ?? details["name:en"] ?? null;
    const chineseName =
      details["name:zh"] ?? details["name:zh-Hans"] ?? details["name:zh-CN"];
    const name =
      chineseName ?? details["name:ko"] ?? item.name ?? item.display_name.split(",")[0];
    const category = categoryFromOsm(
      item.category ?? item.class,
      item.addresstype ?? item.type,
    );
    return finalize(
      {
        id: `osm-${item.place_id}`,
        name,
        localName: localName && localName !== name ? localName : null,
        address: item.display_name,
        lat: Number(item.lat),
        lng: Number(item.lon),
        category,
        source: "osm",
      },
      center,
    );
  });
}

interface OverpassElement {
  id: number;
  type: string;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

async function searchOverpass(
  terms: string[],
  center: { lat: number; lng: number },
): Promise<PlaceResult[]> {
  const radius = 6000;
  const pattern = terms.map(escapeRegex).join("|");
  const around = `(around:${radius},${center.lat},${center.lng})`;
  const query = `[out:json][timeout:10];
(
  nwr["name"~"${pattern}",i]${around};
  nwr["name:ko"~"${pattern}",i]${around};
  nwr["name:zh"~"${pattern}",i]${around};
  nwr["name:en"~"${pattern}",i]${around};
);
out center 40;`;

  let elements: OverpassElement[] = [];
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const response = await fetchWithTimeout(
        endpoint,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": USER_AGENT,
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        9000,
      );
      if (!response.ok) continue;
      const json = (await response.json()) as { elements?: OverpassElement[] };
      elements = json.elements ?? [];
      if (elements.length > 0) break;
    } catch {
      // 尝试下一个 Overpass 端点
    }
  }

  return elements
    .map((element) => {
      const tags = element.tags ?? {};
      const lat = element.lat ?? element.center?.lat;
      const lng = element.lon ?? element.center?.lon;
      if (typeof lat !== "number" || typeof lng !== "number") return null;
      const localName = tags["name:ko"] ?? tags.name ?? null;
      const name =
        tags["name:zh"] ?? tags["name:zh-Hans"] ?? localName ?? tags["name:en"];
      if (!name) return null;
      const address =
        tags["addr:full"] ??
        [
          tags["addr:city"],
          tags["addr:district"],
          tags["addr:street"],
          tags["addr:housenumber"],
        ]
          .filter(Boolean)
          .join(" ") ??
        "";
      const category = categoryFromTags(tags);
      return finalize(
        {
          id: `op-${element.type}-${element.id}`,
          name,
          localName:
            localName && localName !== name ? localName : tags["name:en"] ?? null,
          address: address || localName || name,
          lat,
          lng,
          category,
          source: "osm",
        },
        center,
      );
    })
    .filter((item): item is PlaceResult => item !== null);
}

interface MapboxFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    name?: string;
    mapbox_id?: string;
    feature_type?: string;
    poi_category?: string[];
    full_address?: string;
    place_formatted?: string;
    address?: string;
  };
}

function categoryFromMapbox(feature: MapboxFeature): Category {
  const categories = (feature.properties.poi_category ?? []).join(",");
  const featureType = feature.properties.feature_type ?? "";
  if (/公交车站|巴士站|bus/.test(categories)) return "BUS";
  if (/地铁|轻轨|火车站|公共交通站|交通枢纽|subway|railway/.test(categories)) {
    return "SUBWAY";
  }
  if (/机场|airport/.test(categories)) return "AIRPORT";
  if (/咖啡|餐厅|餐饮|食品|酒吧|烘焙|甜品|restaurant|cafe|food/.test(categories)) {
    return "FOOD";
  }
  if (/购物|商场|服饰|商店|市场|shopping|store/.test(categories)) {
    return "SHOPPING";
  }
  if (/景点|公园|娱乐|主题公园|博物馆|attraction|park|museum/.test(categories)) {
    return "ATTRACTION";
  }
  if (featureType === "neighborhood" || featureType === "locality" || featureType === "place") {
    return "DISTRICT";
  }
  return "ADDRESS";
}

async function searchMapbox(
  term: string,
  center: { lat: number; lng: number },
): Promise<PlaceResult[]> {
  const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
  if (!token) return [];

  const buildUrl = (language: string) =>
    `https://api.mapbox.com/search/searchbox/v1/forward?q=${encodeURIComponent(term)}` +
    `&access_token=${token}&language=${language}&limit=10` +
    `&proximity=${center.lng},${center.lat}` +
    `&types=poi,address,street,place,locality,neighborhood`;

  const [zhResponse, koResponse] = await Promise.all([
    fetchWithTimeout(buildUrl("zh-Hans"), {}, 5000).catch(() => null),
    fetchWithTimeout(buildUrl("ko"), {}, 5000).catch(() => null),
  ]);

  const zhFeatures = zhResponse?.ok
    ? ((await zhResponse.json()) as { features?: MapboxFeature[] }).features ?? []
    : [];
  const koFeatures = koResponse?.ok
    ? ((await koResponse.json()) as { features?: MapboxFeature[] }).features ?? []
    : [];
  if (zhFeatures.length === 0 && koFeatures.length === 0) return [];

  const koNameById = new Map<string, string>();
  for (const feature of koFeatures) {
    const id = feature.properties.mapbox_id;
    const name = feature.properties.name;
    if (id && name) koNameById.set(id, name);
  }

  const sourceFeatures = zhFeatures.length > 0 ? zhFeatures : koFeatures;
  return sourceFeatures
    .map((feature) => {
      const [lng, lat] = feature.geometry.coordinates;
      const id = feature.properties.mapbox_id ?? `${lat}-${lng}`;
      const name = feature.properties.name ?? feature.properties.address;
      if (!name) return null;
      const localName = koNameById.get(id) ?? null;
      const address =
        feature.properties.full_address ??
        feature.properties.place_formatted ??
        feature.properties.address ??
        name;
      return finalize(
        {
          id: `mb-${id}`,
          name,
          localName: localName && localName !== name ? localName : null,
          address,
          lat,
          lng,
          category: categoryFromMapbox(feature),
          source: "mapbox",
        },
        center,
      );
    })
    .filter((item): item is PlaceResult => item !== null);
}

async function searchGoogle(
  term: string,
  center: { lat: number; lng: number },
  languageCode: string,
  regionCode?: string,
): Promise<PlaceResult[]> {
  if (!googleMapsStatus().configured) return [];
  const places = await googleTextSearch({
    query: term,
    center,
    radius: 8000,
    languageCode,
    regionCode,
    maxResults: 10,
  });
  return places
    .map((place) =>
      finalize(
        {
          id: `gg-${place.placeId}`,
          name: place.name,
          localName: null,
          address: place.address,
          lat: place.lat,
          lng: place.lng,
          category: categoryFromGoogle(place.types, place.primaryType ?? undefined),
          source: "google",
          placeId: place.placeId,
        },
        center,
      ),
    )
    .filter((item): item is PlaceResult => item !== null);
}

function categoryFromAmapType(type: string | undefined): Category {
  const value = type ?? "";
  if (/地铁/.test(value)) return "SUBWAY";
  if (/公交/.test(value)) return "BUS";
  if (/机场|火车站|港口|交通枢纽|长途汽车站/.test(value)) {
    return "AIRPORT";
  }
  if (/餐饮|咖啡|美食|茶艺|甜品|酒吧/.test(value)) return "FOOD";
  if (/购物|商场|超市|市场|便利店/.test(value)) return "SHOPPING";
  if (/体育|剧场|演出|音乐厅|展览馆/.test(value)) return "EVENT";
  if (/风景|景点|公园|博物馆|寺庙|教堂/.test(value)) return "ATTRACTION";
  if (/商圈|商业街/.test(value)) return "DISTRICT";
  return "ADDRESS";
}

function stripAmapName(value: string | undefined): string {
  return (value ?? "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface AmapPoi {
  id?: string;
  name?: string;
  type?: string;
  address?: string | string[];
  location?: string;
}

/** 高德 POI 搜索（中国大陆）：请求前 WGS-84 → GCJ-02，结果再转回 WGS-84 */
async function searchAmap(
  term: string,
  center: { lat: number; lng: number },
): Promise<PlaceResult[]> {
  const key =
    process.env.AMAP_WEB_KEY ?? process.env.NEXT_PUBLIC_AMAP_KEY ?? "";
  if (!key) return [];
  const [gcjLng, gcjLat] = wgs84ToGcj02(center.lng, center.lat);
  const url =
    `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(key)}` +
    `&keywords=${encodeURIComponent(term)}&location=${gcjLng},${gcjLat}` +
    `&radius=8000&offset=20&page=1&extensions=all&sortrule=distance`;
  const response = await fetchWithTimeout(url, {}, 6000);
  if (!response.ok) return [];
  const json = (await response.json()) as {
    status?: string;
    pois?: AmapPoi[];
  };
  if (json.status !== "1") return [];

  return (json.pois ?? [])
    .map((poi) => {
      const name = stripAmapName(poi.name);
      const [gcjLngValue, gcjLatValue] = (poi.location ?? "")
        .split(",")
        .map(Number);
      if (
        !name ||
        !Number.isFinite(gcjLngValue) ||
        !Number.isFinite(gcjLatValue)
      ) {
        return null;
      }
      const [lng, lat] = gcj02ToWgs84(gcjLngValue, gcjLatValue);
      const address = Array.isArray(poi.address)
        ? poi.address.join(" ")
        : poi.address || name;
      return finalize(
        {
          id: `amap-${poi.id ?? `${lat}-${lng}`}`,
          name,
          localName: null,
          address,
          lat,
          lng,
          category: categoryFromAmapType(poi.type),
          source: "amap",
        },
        center,
      );
    })
    .filter((item): item is PlaceResult => item !== null);
}

function aliasMatchScore(alias: AliasEntry, query: string): number {
  const q = normalize(query);
  const names = [alias.zh, alias.ko, alias.en].map(normalize);
  if (names.some((name) => name && name === q)) return 0;
  if (
    names.some(
      (name) => name && (name.includes(q) || q.includes(name)),
    )
  ) {
    return 1;
  }
  return 2;
}

function dictionaryResults(
  aliases: AliasEntry[],
  center: { lat: number; lng: number },
  query: string,
): PlaceResult[] {
  const seen = new Set<string>();
  const results: PlaceResult[] = [];
  for (const alias of aliases) {
    const key = `${alias.lat.toFixed(5)}|${alias.lng.toFixed(5)}|${alias.category}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(
      finalize(
        {
          id: `dict-${alias.ko}`,
          name: alias.zh,
          localName: alias.ko,
          address: alias.address ?? alias.ko,
          lat: alias.lat,
          lng: alias.lng,
          category: alias.category,
          source: "dictionary",
          matchScore: aliasMatchScore(alias, query),
        },
        center,
      ),
    );
  }
  return results;
}

function hasChinese(text: string): boolean {
  return /[\u4e00-\u9fa5]/.test(text);
}

const CATEGORY_WEIGHT: Record<Category, number> = {
  SUBWAY: 0,
  BUS: 0,
  AIRPORT: 0,
  DISTRICT: 1,
  FOOD: 2,
  SHOPPING: 3,
  ATTRACTION: 4,
  EVENT: 4,
  ADDRESS: 5,
};

function dedupeAndSort(items: PlaceResult[]): PlaceResult[] {
  const sourceRank: Record<PlaceResult["source"], number> = {
    google: 0,
    amap: 0,
    dictionary: 1,
    mapbox: 2,
    osm: 3,
  };
  const merged: PlaceResult[] = [];
  for (const item of items) {
    const existing = merged.find((candidate) => {
      const distance = haversineMeters(
        candidate.lat,
        candidate.lng,
        item.lat,
        item.lng,
      );
      const sameName = normalize(candidate.name) === normalize(item.name);
      const compatible =
        candidate.category === item.category || sameName;
      return compatible && distance <= (sameName ? 500 : 90);
    });
    if (!existing) {
      merged.push({ ...item });
      continue;
    }
    const itemWins = sourceRank[item.source] < sourceRank[existing.source];
    const other = itemWins ? { ...existing } : { ...item };
    if (itemWins) Object.assign(existing, item);
    existing.localName = existing.localName ?? other.localName;
    if (!hasChinese(existing.name) && hasChinese(other.name)) {
      existing.localName = existing.localName ?? existing.name;
      existing.name = other.name;
    }
    if (existing.address.length < other.address.length) {
      existing.address = other.address;
    }
  }
  return merged
    .sort((a, b) => {
      const rank = sourceRank[a.source] - sourceRank[b.source];
      if (rank !== 0) return rank;
      const score = (a.matchScore ?? 1) - (b.matchScore ?? 1);
      if (score !== 0) return score;
      const weight = CATEGORY_WEIGHT[a.category] - CATEGORY_WEIGHT[b.category];
      if (weight !== 0) return weight;
      return a.distanceMeters - b.distanceMeters;
    })
    .slice(0, 10);
}

function withBudget<T>(promise: Promise<T[]>, budgetMs: number): Promise<T[]> {
  return Promise.race([
    promise.catch(() => [] as T[]),
    new Promise<T[]>((resolve) => setTimeout(() => resolve([]), budgetMs)),
  ]);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const rawQuery = (searchParams.get("q") ?? "").trim();
  if (rawQuery.length < 1) {
    return NextResponse.json({ items: [], floorNote: null });
  }
  const lat = Number(searchParams.get("lat") ?? "37.5665");
  const lng = Number(searchParams.get("lng") ?? "126.978");
  const center = {
    lat: Number.isFinite(lat) ? lat : 37.5665,
    lng: Number.isFinite(lng) ? lng : 126.978,
  };
  const destination = (searchParams.get("destination") ?? "").trim() || "首尔";
  const region = regionForPoint(center.lat, center.lng, destination);
  const languageCode = languageForRegion(region);
  // Key 未配置 / 失效时的降级提示（前端以不打扰的方式展示）
  const notice = googleMapsFallbackNotice();
  const amapEnabled = Boolean(
    process.env.AMAP_WEB_KEY ?? process.env.NEXT_PUBLIC_AMAP_KEY,
  );
  const useAmap = region === "CN" && amapEnabled;

  const { cleaned, floorNote: regexFloorNote } = preprocessQuery(rawQuery);

  const cacheKey = `${normalize(rawQuery)}|${center.lat.toFixed(3)}|${center.lng.toFixed(3)}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return NextResponse.json({
      items: cached.items,
      floorNote: cached.floorNote,
      cached: true,
      notice,
    });
  }

  // 持久化缓存：归一化关键词 + 区域网格（2 位小数），7 天有效
  const persistentKey =
    `places:v1:${normalize(rawQuery)}|${gridKey(center.lat, center.lng)}|${region}`;
  const persisted = await readApiCache<{
    items: PlaceResult[];
    floorNote: string | null;
  }>(persistentKey);
  if (persisted) {
    cache.set(cacheKey, {
      at: Date.now(),
      items: persisted.items,
      floorNote: persisted.floorNote,
    });
    return NextResponse.json({
      items: persisted.items,
      floorNote: persisted.floorNote,
      cached: true,
      persistent: true,
      notice,
      meta: { region, sources: { persistent: true } },
    });
  }

  const aliasMap = new Map<string, AliasEntry>();
  for (const alias of [...matchAliases(rawQuery), ...matchAliases(cleaned)]) {
    aliasMap.set(`${alias.ko}|${alias.lat}|${alias.lng}|${alias.category}`, alias);
  }
  const aliases = Array.from(aliasMap.values());
  const dictionary = dictionaryResults(aliases, center, cleaned || rawQuery);

  // 字典已精确命中时直接返回，避免无谓的跨语言外部请求（毫秒级响应）
  if (dictionary.some((item) => item.matchScore === 0)) {
    const items = dedupeAndSort(dictionary);
    cache.set(cacheKey, { at: Date.now(), items, floorNote: regexFloorNote });
    await writeApiCache(
      persistentKey,
      { items, floorNote: regexFloorNote },
      SEARCH_CACHE_TTL_MS,
    );
    return NextResponse.json({
      items,
      floorNote: regexFloorNote,
      cached: false,
      notice,
      meta: { cleaned, dictionary: aliases.length, exact: true, region },
    });
  }

  const primaryTerm = cleaned.length >= 1 ? cleaned : rawQuery;
  const [amapResults, google, initialMapbox] = await Promise.all([
    useAmap
      ? searchAmap(primaryTerm, center).catch(() => [] as PlaceResult[])
      : Promise.resolve([] as PlaceResult[]),
    useAmap
      ? Promise.resolve([] as PlaceResult[])
      : searchGoogle(
          primaryTerm,
          center,
          languageCode,
          googleRegionCode(region),
        ).catch(() => [] as PlaceResult[]),
    searchMapbox(primaryTerm, center).catch(() => [] as PlaceResult[]),
  ]);

  let mapbox = initialMapbox;
  let floorNote = regexFloorNote;
  let expandedTerms: string[] = [];
  if (aliases.length === 0 && initialMapbox.length < 2) {
    const expansion = await expandQueryWithLlm(
      rawQuery,
      cleaned,
      regexFloorNote,
      destination,
    );
    if (expansion) {
      floorNote = floorNote ?? expansion.floorNote;
      expandedTerms = Array.from(
        new Set(
          [...expansion.officialKoNames, expansion.streetAddressKo].filter(
            (term): term is string => Boolean(term && term.trim()),
          ),
        ),
      ).slice(0, 3);
      if (expandedTerms.length > 0) {
        const expandedResults = await Promise.all(
          expandedTerms.map((term) =>
            searchMapbox(term, center).catch(() => [] as PlaceResult[]),
          ),
        );
        mapbox = [...initialMapbox, ...expandedResults.flat()];
      }
    }
  }

  const terms = buildTerms(primaryTerm, aliases);
  let osm: PlaceResult[] = [];
  const amapSufficient = useAmap && amapResults.length >= 4;
  if (
    !amapSufficient &&
    amapResults.length + google.length + mapbox.length + dictionary.length < 6
  ) {
    osm = await withBudget(
      Promise.all([
        searchNominatim(primaryTerm, center).catch(() => [] as PlaceResult[]),
        searchOverpass(
          Array.from(new Set([...terms, ...expandedTerms])).slice(0, 3),
          center,
        ).catch(() => [] as PlaceResult[]),
      ]).then(([nominatim, overpass]) => [...nominatim, ...overpass]),
      2500,
    );
  }

  const loweredTerms = [...terms, ...expandedTerms].map((term) =>
    term.toLowerCase(),
  );
  const relevant = [
    ...dictionary,
    ...amapResults,
    ...google,
    ...mapbox,
    ...osm,
  ].filter((item) => {
    if (item.source !== "mapbox") return true;
    const haystack = `${item.name} ${item.localName ?? ""} ${item.address}`.toLowerCase();
    if (loweredTerms.some((term) => haystack.includes(term))) return true;
    return item.distanceMeters <= 8000;
  });
  const items = dedupeAndSort(relevant);

  cache.set(cacheKey, { at: Date.now(), items, floorNote });
  await writeApiCache(
    persistentKey,
    { items, floorNote },
    SEARCH_CACHE_TTL_MS,
  );
  return NextResponse.json({
    items,
    floorNote,
    notice,
    meta: {
      cleaned,
      terms,
      expandedTerms,
      llm: Boolean(LLM_API_KEY),
      region,
      google: {
        configured: googleMapsStatus().configured,
        keySource: googleMapsStatus().keySource,
      },
      sources: {
        amap: amapResults.length,
        google: google.length,
        mapbox: mapbox.length,
        dictionary: aliases.length,
        osm: osm.length,
      },
    },
  });
}
