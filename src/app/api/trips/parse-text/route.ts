import { NextResponse } from "next/server";

import {
  parseTripText,
  TEXT_TYPE_LABEL,
  type ParsedTextType,
} from "@/src/services/textParser";

export const dynamic = "force-dynamic";

const MAX_LENGTH = 20_000;
const TEXT_TYPES: ParsedTextType[] = [
  "BOOKING_CONFIRMATION",
  "ITINERARY_GUIDE",
  "FRAGMENT_WISHLIST",
];

/** 文本 → 结构化行程预览（先分类，再按类型解析；LLM 失败自动降级规则） */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) {
    return NextResponse.json({ error: "请求体必须是合法的 JSON" }, { status: 400 });
  }

  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) {
    return NextResponse.json({ error: "请先粘贴行程文本" }, { status: 400 });
  }
  if (text.length > MAX_LENGTH) {
    return NextResponse.json(
      { error: `文本过长，请控制在 ${MAX_LENGTH} 字以内` },
      { status: 400 },
    );
  }

  const forced =
    typeof body.textType === "string" &&
    TEXT_TYPES.includes(body.textType as ParsedTextType)
      ? (body.textType as ParsedTextType)
      : undefined;

  const parsed = await parseTripText(text, forced);
  const meta = {
    engine: parsed.engine,
    textType: parsed.textType,
    textTypeLabel: TEXT_TYPE_LABEL[parsed.textType],
    notes: parsed.notes,
  };

  if (parsed.days.length === 0) {
    return NextResponse.json(
      {
        parsed,
        ...meta,
        warning: "未能识别出可用节点，可切换文本类型或补充日期/时间后重试",
      },
      { status: 200 },
    );
  }

  return NextResponse.json({ parsed, ...meta });
}
