/**
 * 全球区域识别与坐标系转换。
 * - 中国大陆：73°E~135°E、18°N~53°N，排除港澳台
 * - 海外：韩国 / 日本 / 港澳台 / 其他
 * - WGS-84 ↔ GCJ-02：用于高德 API（高德使用 GCJ-02，TripFlow 统一存储 WGS-84）
 */

export type RegionCode = "CN" | "HK" | "MO" | "TW" | "KR" | "JP" | "GLOBAL";

// 香港：收紧到港岛/九龙/新界南部，避免把深圳（22.54, 114.05）误判为香港
const HK_BBOX = { minLat: 22.15, maxLat: 22.48, minLng: 113.83, maxLng: 114.44 };
const MO_BBOX = { minLat: 22.1, maxLat: 22.22, minLng: 113.52, maxLng: 113.61 };
const TW_BBOX = { minLat: 21.89, maxLat: 25.3, minLng: 119.18, maxLng: 122.01 };
const KR_BBOX = { minLat: 33.0, maxLat: 38.66, minLng: 124.4, maxLng: 132.0 };
const JP_BBOXES = [
  { minLat: 30.9, maxLat: 41.6, minLng: 129.4, maxLng: 142.0 },
  { minLat: 41.3, maxLat: 45.6, minLng: 139.3, maxLng: 145.9 },
  { minLat: 24.0, maxLat: 27.1, minLng: 122.9, maxLng: 131.0 },
];

function inBbox(
  lat: number,
  lng: number,
  bbox: { minLat: number; maxLat: number; minLng: number; maxLng: number },
): boolean {
  return (
    lat >= bbox.minLat &&
    lat <= bbox.maxLat &&
    lng >= bbox.minLng &&
    lng <= bbox.maxLng
  );
}

export function isHongKong(lat: number, lng: number): boolean {
  return inBbox(lat, lng, HK_BBOX);
}

export function isMacau(lat: number, lng: number): boolean {
  return inBbox(lat, lng, MO_BBOX);
}

export function isTaiwan(lat: number, lng: number): boolean {
  return inBbox(lat, lng, TW_BBOX);
}

export function isKorea(lat: number, lng: number): boolean {
  return inBbox(lat, lng, KR_BBOX);
}

export function isJapan(lat: number, lng: number): boolean {
  return JP_BBOXES.some((bbox) => inBbox(lat, lng, bbox));
}

/**
 * 中国大陆（排除港澳台、韩国、日本）。
 * 中国与日韩经纬度区间有重叠，必须显式剔除，避免首尔/东京被误判为中国大陆。
 */
export function isMainlandChina(lat: number, lng: number): boolean {
  if (lat < 18 || lat > 53 || lng < 73 || lng > 135) return false;
  if (isKorea(lat, lng) || isJapan(lat, lng)) return false;
  return !isHongKong(lat, lng) && !isMacau(lat, lng) && !isTaiwan(lat, lng);
}

/** 结合坐标与目的地文案判断区域（用于数据源选择与本地化导航） */
export function regionForPoint(
  lat: number,
  lng: number,
  destination?: string,
): RegionCode {
  if (isMainlandChina(lat, lng)) return "CN";
  if (isHongKong(lat, lng)) return "HK";
  if (isMacau(lat, lng)) return "MO";
  if (isTaiwan(lat, lng)) return "TW";
  if (isKorea(lat, lng)) return "KR";
  if (isJapan(lat, lng)) return "JP";

  const text = (destination ?? "").toLowerCase();
  if (/首尔|서울|seoul|韩国|korea|부산|busan|인천|incheon|제주|jeju/.test(text)) {
    return "KR";
  }
  if (/东京|東京|tokyo|日本|japan|大阪|osaka|京都|kyoto|札幌|福冈|fukuoka/.test(text)) {
    return "JP";
  }
  if (
    /北京|上海|广州|深圳|成都|杭州|西安|重庆|南京|武汉|中国|china|天津|苏州|青岛/.test(
      text,
    )
  ) {
    return "CN";
  }
  if (/香港|hong kong|hk/.test(text)) return "HK";
  if (/澳门|macau|macao/.test(text)) return "MO";
  if (/台湾|台灣|台北|taipei|taiwan/.test(text)) return "TW";
  return "GLOBAL";
}

/** Google Places / Directions 使用的语言代码 */
export function languageForRegion(region: RegionCode): string {
  switch (region) {
    case "CN":
      return "zh-CN";
    case "HK":
      return "zh-HK";
    case "TW":
      return "zh-TW";
    case "KR":
      return "ko";
    case "JP":
      return "ja";
    default:
      return "en";
  }
}

/** Google Places API (New) 的 regionCode（不支持的地区返回 undefined） */
export function googleRegionCode(region: RegionCode): string | undefined {
  if (region === "GLOBAL") return undefined;
  return region;
}

/* ------------------------------ 坐标系转换 ------------------------------ */

const PI = Math.PI;
const AXIS = 6378245.0;
const EE = 0.00669342162296594323;

function outOfChina(lat: number, lng: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x: number, y: number): number {
  let ret =
    -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLng(x: number, y: number): number {
  let ret =
    300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}

/** WGS-84 → GCJ-02（传入 lng/lat，返回 [lng, lat]） */
export function wgs84ToGcj02(lng: number, lat: number): [number, number] {
  if (outOfChina(lat, lng)) return [lng, lat];
  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((AXIS * (1 - EE)) / (magic * sqrtMagic)) * PI);
  dLng = (dLng * 180.0) / ((AXIS / sqrtMagic) * Math.cos(radLat) * PI);
  return [lng + dLng, lat + dLat];
}

/** GCJ-02 → WGS-84（传入 lng/lat，返回 [lng, lat]） */
export function gcj02ToWgs84(lng: number, lat: number): [number, number] {
  if (outOfChina(lat, lng)) return [lng, lat];
  const [gcjLng, gcjLat] = wgs84ToGcj02(lng, lat);
  return [lng * 2 - gcjLng, lat * 2 - gcjLat];
}
