/**
 * 旅程封面构图焦点（Focal Point）。
 * 存储为 CSS `object-position` 值：预设 top / center / bottom，
 * 或 "50% 20%" 这类百分比，避免裁掉建筑穹顶、塔尖等主体细节。
 */

export type CoverFocusPreset = "top" | "center" | "bottom";

export const DEFAULT_COVER_FOCUS = "center";

/** 预设 → 实际 object-position（偏上保穹顶 / 偏下保街道） */
export const COVER_FOCUS_POSITION: Record<CoverFocusPreset, string> = {
  top: "50% 18%",
  center: "50% 50%",
  bottom: "50% 82%",
};

export const COVER_FOCUS_PRESETS: {
  key: CoverFocusPreset;
  label: string;
  hint: string;
}[] = [
  { key: "top", label: "偏上", hint: "保穹顶 / 天空" },
  { key: "center", label: "居中", hint: "默认构图" },
  { key: "bottom", label: "偏下", hint: "保街道 / 地面" },
];

const PERCENT_FOCUS = /^(\d{1,3})%\s+(\d{1,3})%$/;

function isPreset(value: string): value is CoverFocusPreset {
  return value === "top" || value === "center" || value === "bottom";
}

/** 校验并归一化焦点值：非法 / 缺失 / 旧数据一律回退 center */
export function normalizeCoverFocus(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_COVER_FOCUS;
  const text = value.trim();
  if (!text) return DEFAULT_COVER_FOCUS;
  if (isPreset(text)) return text;
  const percent = text.match(PERCENT_FOCUS);
  if (percent) {
    const x = Number(percent[1]);
    const y = Number(percent[2]);
    if (x <= 100 && y <= 100) return `${x}% ${y}%`;
  }
  return DEFAULT_COVER_FOCUS;
}

/** 焦点值 → CSS object-position（渲染用，容错旧数据） */
export function coverObjectPosition(value: unknown): string {
  const focus = normalizeCoverFocus(value);
  return isPreset(focus) ? COVER_FOCUS_POSITION[focus] : focus;
}

/** 3×3 焦点网格的可选位置 */
export const COVER_FOCUS_GRID: { x: number; y: number; label: string }[] = [
  { x: 0, y: 0, label: "左上" },
  { x: 50, y: 0, label: "上中" },
  { x: 100, y: 0, label: "右上" },
  { x: 0, y: 50, label: "左中" },
  { x: 50, y: 50, label: "正中" },
  { x: 100, y: 50, label: "右中" },
  { x: 0, y: 100, label: "左下" },
  { x: 50, y: 100, label: "下中" },
  { x: 100, y: 100, label: "右下" },
];

/** 预设按钮的选中判定：预设值或与之等价的百分比 */
export function isFocusPresetActive(
  value: unknown,
  preset: CoverFocusPreset,
): boolean {
  return coverObjectPosition(value) === COVER_FOCUS_POSITION[preset];
}