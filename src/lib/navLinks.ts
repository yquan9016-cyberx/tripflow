import {
  isJapan,
  isKorea,
  isMainlandChina,
} from "@/src/services/geoRegion";

export type NavTravelMode = "walking" | "transit" | "driving";
export type NavRegion = "KR" | "CN" | "JP" | "GLOBAL";

export interface ExternalNavLink {
  id: string;
  label: string;
  emoji: string;
  url: string;
}

/** 按坐标优先、目的地文案兜底判断当地导航 App 生态 */
export function navRegion(
  destination?: string,
  lat?: number,
  lng?: number,
): NavRegion {
  if (typeof lat === "number" && typeof lng === "number") {
    if (isMainlandChina(lat, lng)) return "CN";
    if (isKorea(lat, lng)) return "KR";
    if (isJapan(lat, lng)) return "JP";
  }
  const value = (destination ?? "").toLowerCase();
  if (/首尔|서울|seoul|韩国|korea|부산|busan|인천|incheon|제주|jeju/.test(value)) {
    return "KR";
  }
  if (
    /北京|上海|广州|深圳|成都|杭州|西安|重庆|南京|武汉|中国|china|天津|苏州|青岛/.test(
      value,
    )
  ) {
    return "CN";
  }
  if (
    /东京|東京|tokyo|日本|japan|大阪|osaka|京都|kyoto|札幌|fukushima|福冈|fukuoka/.test(
      value,
    )
  ) {
    return "JP";
  }
  return "GLOBAL";
}

function encodeName(value: string | undefined, fallback: string): string {
  return encodeURIComponent(value?.trim() || fallback);
}

/**
 * 生成外部导航跳转链接（客户端/服务端共用）：
 * Google Maps 为全球默认，韩国追加 Naver Map，中国大陆追加高德地图，
 * Apple Maps 作为苹果生态通用补充。
 */
export function buildExternalNavLinks(input: {
  from: { lat: number; lng: number };
  to: { lat: number; lng: number };
  fromName?: string;
  toName?: string;
  destination?: string;
  mode: "WALK" | "TRANSIT" | "DRIVING";
}): ExternalNavLink[] {
  const { from, to, mode } = input;
  const fromName = input.fromName?.trim() || "起点";
  const toName = input.toName?.trim() || "终点";
  const region = navRegion(
    input.destination,
    (from.lat + to.lat) / 2,
    (from.lng + to.lng) / 2,
  );
  const travelMode: NavTravelMode =
    mode === "WALK" ? "walking" : mode === "TRANSIT" ? "transit" : "driving";

  const links: ExternalNavLink[] = [
    {
      id: "google",
      label: "Google Maps",
      emoji: "🗺️",
      url:
        `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}` +
        `&destination=${to.lat},${to.lng}&travelmode=${travelMode}&dir_action=navigate`,
    },
  ];

  if (region === "KR") {
    const naverMode =
      mode === "WALK" ? "walk" : mode === "TRANSIT" ? "transit" : "car";
    links.push({
      id: "naver",
      label: "Naver Map",
      emoji: "🟢",
      url:
        `https://map.naver.com/p/directions/${from.lng},${from.lat},${encodeName(fromName, "출발지")}` +
        `/${to.lng},${to.lat},${encodeName(toName, "도착지")}/-/${naverMode}`,
    });
  }

  if (region === "CN") {
    const amapMode =
      mode === "WALK" ? "walk" : mode === "TRANSIT" ? "bus" : "car";
    links.push({
      id: "amap",
      label: "高德地图",
      emoji: "🔵",
      url:
        `https://uri.amap.com/navigation?from=${from.lng},${from.lat},${encodeName(fromName, "起点")}` +
        `&to=${to.lng},${to.lat},${encodeName(toName, "终点")}` +
        `&mode=${amapMode}&policy=1&src=tripflow&coordinate=gaode&callnative=0`,
    });
  }

  links.push({
    id: "apple",
    label: "Apple Maps",
    emoji: "🍎",
    url:
      `https://maps.apple.com/?saddr=${from.lat},${from.lng}` +
      `&daddr=${to.lat},${to.lng}&dirflg=${
        mode === "WALK" ? "w" : mode === "TRANSIT" ? "r" : "d"
      }`,
  });

  return links;
}
