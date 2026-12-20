import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { normalizeCoverFocus } from "@/src/lib/cover-focus";
import { resolveAutoCover } from "@/src/services/cover";
import {
  countTripDays,
  splitDestination,
  toDashboardTrip,
  tripTimeZone,
} from "@/src/lib/trips";

type Body = Record<string, unknown>;

/** 读取单个旅程概览 */
export async function GET(
  request: Request,
  { params }: { params: { id: string } },
) {
  const includeDays =
    new URL(request.url).searchParams.get("include") === "days";
  const trip = await prisma.trip.findUnique({
    where: { id: params.id },
    include: {
      nodes: { select: { status: true, lat: true, lng: true } },
      dailyOrigins: true,
      ...(includeDays
        ? {
            itineraryItems: {
              include: { node: true },
              orderBy: [{ dayIndex: "asc" as const }, { sequenceOrder: "asc" as const }],
            },
          }
        : {}),
    },
  });
  if (!trip) {
    return NextResponse.json({ error: "旅行不存在" }, { status: 404 });
  }

  if (!includeDays) {
    return NextResponse.json({ trip: toDashboardTrip(trip) });
  }

  // ?include=days：按天返回完整条目，便于调试与第三方集成（前端仍走各自 mutation 的返回值）
  const totalDays = countTripDays(
    trip.startDate,
    trip.endDate,
    tripTimeZone(trip),
  );
  const items = "itineraryItems" in trip ? trip.itineraryItems : [];
  const days = Array.from({ length: Math.max(totalDays, 1) }, (_, index) => ({
    dayIndex: index + 1,
    items: [] as typeof items,
  }));
  for (const item of items) {
    days[item.dayIndex - 1]?.items.push(item);
  }

  return NextResponse.json({
    trip: toDashboardTrip(trip),
    days,
    dailyOrigins: trip.dailyOrigins,
  });
}

/** 旅程基础信息更新：标题原地编辑、封面自定义 */
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
) {
  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body) {
    return NextResponse.json(
      { error: "请求体必须是合法的 JSON" },
      { status: 400 },
    );
  }

  const data: {
    title?: string;
    titleLocked?: boolean;
    coverImage?: string | null;
    coverSource?: string | null;
    coverFocus?: string;
    autoCoverImage?: string | null;
    autoCoverFocus?: string;
  } = {};

  // 一键恢复系统自动匹配封面：优先用已保留的基准图，缺失时按目的地与地标重新匹配
  if (body.restoreAutoCover === true) {
    const trip = await prisma.trip.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        destination: true,
        autoCoverImage: true,
        autoCoverFocus: true,
        nodes: {
          where: { category: "ATTRACTION" },
          select: { name: true },
          orderBy: { createdAt: "asc" },
          take: 4,
        },
      },
    });
    if (!trip) {
      return NextResponse.json({ error: "旅行不存在" }, { status: 404 });
    }
    const landmarks = trip.nodes.map((node) => node.name);
    const autoCoverImage =
      trip.autoCoverImage ??
      (await resolveAutoCover(
        new URL(request.url).origin,
        splitDestination(trip.destination).city,
        landmarks,
      ));
    data.coverImage = autoCoverImage;
    data.coverSource = "AUTO";
    data.coverFocus = normalizeCoverFocus(trip.autoCoverFocus);
    data.autoCoverImage = autoCoverImage;
    data.autoCoverFocus = data.coverFocus;
  } else {
    // 焦点微调可单独提交（不换图也能调整构图）
    if (body.coverFocus !== undefined) {
      data.coverFocus = normalizeCoverFocus(body.coverFocus);
    }
    if (body.autoCoverImage !== undefined) {
      if (body.autoCoverImage === null || body.autoCoverImage === "") {
        data.autoCoverImage = null;
      } else if (typeof body.autoCoverImage === "string") {
        data.autoCoverImage = body.autoCoverImage.trim();
      }
    }
    if (body.autoCoverFocus !== undefined) {
      data.autoCoverFocus = normalizeCoverFocus(body.autoCoverFocus);
    }
  }

  if (body.title !== undefined) {
    if (typeof body.title !== "string") {
      return NextResponse.json({ error: "title 必须是字符串" }, { status: 400 });
    }
    const title = body.title.trim();
    if (!title) {
      return NextResponse.json({ error: "title 不能为空" }, { status: 400 });
    }
    if (title.length > 80) {
      return NextResponse.json(
        { error: "title 不能超过 80 个字符" },
        { status: 400 },
      );
    }
    data.title = title;
    // 用户手动改过标题即视为锁定，后续解析导入不再自动改写
    data.titleLocked = true;
  }

  if (body.titleLocked !== undefined) {
    if (typeof body.titleLocked !== "boolean") {
      return NextResponse.json(
        { error: "titleLocked 必须是布尔值" },
        { status: 400 },
      );
    }
    data.titleLocked = body.titleLocked;
  }

  if (body.coverImage !== undefined) {
    if (body.coverImage === null || body.coverImage === "") {
      data.coverImage = null;
      data.coverSource = null;
    } else if (typeof body.coverImage === "string") {
      const coverImage = body.coverImage.trim();
      const allowed =
        /^https?:\/\//i.test(coverImage) ||
        /^data:image\/(jpeg|png|webp|gif);base64,/i.test(coverImage) ||
        coverImage.startsWith("/");
      if (!allowed) {
        return NextResponse.json(
          { error: "封面必须是 http(s) 链接、本站图片或 base64 图片" },
          { status: 400 },
        );
      }
      // DataURL 允许上传后压缩的图片，上限约 3MB
      if (coverImage.length > 3_200_000) {
        return NextResponse.json(
          { error: "封面图片过大，请压缩后重试" },
          { status: 413 },
        );
      }
      data.coverImage = coverImage;
      const source = typeof body.coverSource === "string" ? body.coverSource : "";
      data.coverSource = ["AUTO", "LANDMARK", "UPLOAD", "URL"].includes(source)
        ? source
        : "URL";
    } else {
      return NextResponse.json(
        { error: "coverImage 必须是字符串或 null" },
        { status: 400 },
      );
    }
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "没有可更新的字段" }, { status: 400 });
  }

  const trip = await prisma.trip.findUnique({
    where: { id: params.id },
    select: { id: true },
  });
  if (!trip) {
    return NextResponse.json({ error: "旅行不存在" }, { status: 404 });
  }

  const updated = await prisma.trip.update({
    where: { id: params.id },
    data,
    select: {
      id: true,
      title: true,
      titleLocked: true,
      coverImage: true,
      coverSource: true,
      coverFocus: true,
      autoCoverImage: true,
      autoCoverFocus: true,
    },
  });

  return NextResponse.json(updated);
}

/** 复制行程：深拷贝节点、偏序约束、每日出发点与已排期条目 */
export async function POST(
  _request: Request,
  { params }: { params: { id: string } },
) {
  const source = await prisma.trip.findUnique({
    where: { id: params.id },
    include: {
      nodes: true,
      itineraryItems: true,
      dailyOrigins: true,
    },
  });
  if (!source) {
    return NextResponse.json({ error: "旅行不存在" }, { status: 404 });
  }

  const copy = await prisma.trip.create({
    data: {
      title: `${source.title}（副本）`,
      destination: source.destination,
      centerLat: source.centerLat,
      centerLng: source.centerLng,
      startDate: source.startDate,
      endDate: source.endDate,
      pacePreference: source.pacePreference,
      transitPreference: source.transitPreference,
      coverImage: source.coverImage,
      coverSource: source.coverSource,
      coverFocus: source.coverFocus,
      autoCoverImage: source.autoCoverImage,
      autoCoverFocus: source.autoCoverFocus,
      dailyOrigins:
        source.dailyOrigins.length > 0
          ? {
              create: source.dailyOrigins.map((origin) => ({
                dayIndex: origin.dayIndex,
                originName: origin.originName,
                originType: origin.originType,
                lat: origin.lat,
                lng: origin.lng,
                startTime: origin.startTime,
              })),
            }
          : undefined,
    },
  });

  const nodeIdMap = new Map<string, string>();
  for (const node of source.nodes) {
    const created = await prisma.tripNode.create({
      data: {
        tripId: copy.id,
        name: node.name,
        category: node.category,
        nodeType: node.nodeType,
        address: node.address,
        imageUrl: node.imageUrl,
        lat: node.lat,
        lng: node.lng,
        fixedStartTime: node.fixedStartTime,
        fixedEndTime: node.fixedEndTime,
        estimatedDurationMin: node.estimatedDurationMin,
        openingHours: node.openingHours ?? undefined,
        bufferMin: node.bufferMin,
        status: node.status,
      },
    });
    nodeIdMap.set(node.id, created.id);
  }

  // 第二遍补写偏序约束，避免依赖创建顺序
  for (const node of source.nodes) {
    if (!node.prevNodeConstraintId) continue;
    const newId = nodeIdMap.get(node.id);
    const prevId = nodeIdMap.get(node.prevNodeConstraintId);
    if (!newId || !prevId) continue;
    await prisma.tripNode.update({
      where: { id: newId },
      data: { prevNodeConstraintId: prevId },
    });
  }

  if (source.itineraryItems.length > 0) {
    await prisma.itineraryItem.createMany({
      data: source.itineraryItems.map((item) => ({
        tripId: copy.id,
        nodeId: nodeIdMap.get(item.nodeId) ?? item.nodeId,
        dayIndex: item.dayIndex,
        sequenceOrder: item.sequenceOrder,
        arrivalTime: item.arrivalTime,
        departureTime: item.departureTime,
        transitMode: item.transitMode,
        transitDurationMin: item.transitDurationMin,
        transitDistanceMeters: item.transitDistanceMeters,
        riskWarning: item.riskWarning,
        aiExplanation: item.aiExplanation,
      })),
    });
  }

  const created = await prisma.trip.findUnique({
    where: { id: copy.id },
    include: { nodes: { select: { status: true, lat: true, lng: true } } },
  });

  return NextResponse.json(
    { trip: created ? toDashboardTrip(created) : null },
    { status: 201 },
  );
}

/** 删除行程：级联清理节点 / 排期 / 出发点 */
export async function DELETE(
  _request: Request,
  { params }: { params: { id: string } },
) {
  const trip = await prisma.trip.findUnique({
    where: { id: params.id },
    select: { id: true },
  });
  if (!trip) {
    return NextResponse.json({ error: "旅行不存在" }, { status: 404 });
  }

  await prisma.trip.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true, id: params.id });
}
