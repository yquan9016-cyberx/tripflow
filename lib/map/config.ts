export type MapProvider = "mock" | "mapbox" | "google" | "amap";

export const MAP_PROVIDER_OPTIONS: {
  value: MapProvider;
  label: string;
  envKey: string;
}[] = [
  { value: "mock", label: "Mock", envKey: "" },
  { value: "mapbox", label: "Mapbox", envKey: "NEXT_PUBLIC_MAPBOX_TOKEN" },
  {
    value: "google",
    label: "Google Maps",
    envKey: "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY",
  },
  { value: "amap", label: "高德", envKey: "NEXT_PUBLIC_AMAP_KEY" },
];

function readKey(provider: MapProvider): string | undefined {
  switch (provider) {
    case "mapbox":
      return process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
    case "google":
      return process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    case "amap":
      return process.env.NEXT_PUBLIC_AMAP_KEY;
    default:
      return undefined;
  }
}

export const DEFAULT_MAP_PROVIDER: MapProvider =
  (process.env.NEXT_PUBLIC_MAP_PROVIDER as MapProvider) || "mock";

/** 真实地图 SDK 的接入位：填写 .env 中对应 Key 后即可替换 Mock 渲染 */
export function isMapProviderConfigured(provider: MapProvider): boolean {
  if (provider === "mock") return true;
  return Boolean(readKey(provider));
}
