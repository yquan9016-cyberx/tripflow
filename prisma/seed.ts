import { PrismaClient, Prisma } from "@prisma/client";

const prisma = new PrismaClient();

/** 构造首尔本地时间（UTC+9）对应的 Date 对象 */
function kst(year: number, month: number, day: number, hour = 0, minute = 0) {
  return new Date(Date.UTC(year, month - 1, day, hour - 9, minute));
}

type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
const ALL_DAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** 生成 openingHours JSON：closedDays 中的星期为闭馆日 */
function openingHours(
  open: string,
  close: string,
  closedDays: Weekday[] = [],
): Record<Weekday, string[]> {
  return ALL_DAYS.reduce(
    (acc, day) => {
      acc[day] = closedDays.includes(day) ? [] : [`${open}-${close}`];
      return acc;
    },
    {} as Record<Weekday, string[]>,
  );
}

const SEOUL_24H = openingHours("00:00", "24:00");

type NodeSeed = Prisma.TripNodeUncheckedCreateInput & { key: string; prevKey?: string };

async function main() {
  console.log("🌱 开始写入「首尔 4 日游」种子数据...");

  // 幂等：重复执行 seed 会清空并重建示例行程
  await prisma.itineraryItem.deleteMany();
  await prisma.tripNode.deleteMany();
  await prisma.trip.deleteMany();

  const trip = await prisma.trip.create({
    data: {
      title: "首尔 4 日 · 圣诞前夜漫步",
      destination: "首尔",
      startDate: kst(2026, 12, 19),
      endDate: kst(2026, 12, 22, 23, 59),
      pacePreference: "BALANCED",
      transitPreference: "TRANSIT",
    },
  });

  const nodes: NodeSeed[] = [
    // ── 固定锚点 FIXED_ANCHOR ──────────────────────────────────────────────
    {
      key: "arrival",
      tripId: trip.id,
      name: "仁川国际机场 T1 · 抵达入境",
      category: "FLIGHT",
      nodeType: "FIXED_ANCHOR",
      address: "인천광역시 중구 공항로 272 (운서동)",
      lat: 37.4602,
      lng: 126.4407,
      fixedStartTime: kst(2026, 12, 19, 9, 40),
      fixedEndTime: kst(2026, 12, 19, 10, 40),
      estimatedDurationMin: 60,
      bufferMin: 30,
    },
    {
      key: "hotelCheckin",
      tripId: trip.id,
      name: "明洞九树精品酒店 · Check-in",
      category: "HOTEL",
      nodeType: "FIXED_ANCHOR",
      address: "서울특별시 중구 명동길 28",
      lat: 37.5636,
      lng: 126.9852,
      fixedStartTime: kst(2026, 12, 19, 15, 0),
      fixedEndTime: kst(2026, 12, 19, 15, 30),
      estimatedDurationMin: 30,
      bufferMin: 15,
    },
    {
      key: "concert",
      tripId: trip.id,
      name: "KSPO DOME · 演唱会入场",
      category: "EVENT",
      nodeType: "FIXED_ANCHOR",
      address: "서울특별시 송파구 올림픽로 424",
      lat: 37.5209,
      lng: 127.1217,
      fixedStartTime: kst(2026, 12, 19, 18, 30),
      fixedEndTime: kst(2026, 12, 19, 22, 0),
      estimatedDurationMin: 210,
      bufferMin: 30,
    },
    {
      key: "tosokchon",
      tripId: trip.id,
      name: "土俗村参鸡汤 · 预约午餐",
      category: "RESTAURANT",
      nodeType: "FIXED_ANCHOR",
      address: "서울특별시 종로구 자하문로5길 5",
      lat: 37.5765,
      lng: 126.9698,
      fixedStartTime: kst(2026, 12, 21, 12, 0),
      fixedEndTime: kst(2026, 12, 21, 13, 0),
      estimatedDurationMin: 60,
      bufferMin: 15,
    },
    {
      key: "hotelCheckout",
      tripId: trip.id,
      name: "明洞九树精品酒店 · Check-out",
      category: "HOTEL",
      nodeType: "FIXED_ANCHOR",
      address: "서울특별시 중구 명동길 28",
      lat: 37.5636,
      lng: 126.9852,
      fixedStartTime: kst(2026, 12, 22, 11, 0),
      fixedEndTime: kst(2026, 12, 22, 11, 30),
      estimatedDurationMin: 30,
      bufferMin: 15,
    },
    {
      key: "departure",
      tripId: trip.id,
      name: "仁川国际机场 T1 · 返程值机",
      category: "FLIGHT",
      nodeType: "FIXED_ANCHOR",
      address: "인천광역시 중구 공항로 272 (운서동)",
      lat: 37.4602,
      lng: 126.4407,
      fixedStartTime: kst(2026, 12, 22, 18, 30),
      fixedEndTime: kst(2026, 12, 22, 20, 10),
      estimatedDurationMin: 100,
      bufferMin: 30,
    },

    // ── 可调整节点 ADJUSTABLE（10 个） ─────────────────────────────────────
    {
      key: "gyeongbokgung",
      tripId: trip.id,
      name: "景福宫",
      category: "ATTRACTION",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 종로구 사직로 161",
      lat: 37.5796,
      lng: 126.977,
      estimatedDurationMin: 120,
      bufferMin: 15,
      openingHours: openingHours("09:00", "17:00", ["tue"]),
    },
    {
      key: "bukchon",
      tripId: trip.id,
      name: "北村韩屋村",
      category: "ATTRACTION",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 종로구 계동길 37",
      lat: 37.5826,
      lng: 126.9831,
      estimatedDurationMin: 75,
      bufferMin: 10,
      openingHours: openingHours("09:00", "18:00"),
      prevKey: "gyeongbokgung",
    },
    {
      key: "ikseondong",
      tripId: trip.id,
      name: "益善洞韩屋咖啡街",
      category: "RESTAURANT",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 종로구 수표로28길 21",
      lat: 37.5714,
      lng: 126.9925,
      estimatedDurationMin: 60,
      bufferMin: 10,
      openingHours: openingHours("10:00", "22:00"),
    },
    {
      key: "gwangjang",
      tripId: trip.id,
      name: "广藏市场",
      category: "RESTAURANT",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 종로구 창경궁로 88",
      lat: 37.5704,
      lng: 126.9997,
      estimatedDurationMin: 75,
      bufferMin: 10,
      openingHours: openingHours("09:00", "23:00"),
    },
    {
      key: "seongsu",
      tripId: trip.id,
      name: "圣水洞咖啡街",
      category: "ATTRACTION",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 성동구 성수이로 78",
      lat: 37.5446,
      lng: 127.0557,
      estimatedDurationMin: 90,
      bufferMin: 10,
      openingHours: openingHours("10:00", "22:00"),
    },
    {
      key: "seoulforest",
      tripId: trip.id,
      name: "首尔林",
      category: "ATTRACTION",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 성동구 뚝섬로 273",
      lat: 37.5443,
      lng: 127.0374,
      estimatedDurationMin: 90,
      bufferMin: 10,
      openingHours: SEOUL_24H,
      prevKey: "seongsu",
    },
    {
      key: "yeonnam",
      tripId: trip.id,
      name: "延南洞",
      category: "ATTRACTION",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 마포구 연남동 567-30",
      lat: 37.5632,
      lng: 126.9256,
      estimatedDurationMin: 90,
      bufferMin: 10,
      openingHours: openingHours("11:00", "22:00"),
    },
    {
      key: "hongdae",
      tripId: trip.id,
      name: "弘大商圈",
      category: "SHOPPING",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 마포구 양화로 160",
      lat: 37.5563,
      lng: 126.9236,
      estimatedDurationMin: 120,
      bufferMin: 10,
      openingHours: openingHours("11:00", "23:00"),
    },
    {
      key: "nseoultower",
      tripId: trip.id,
      name: "N首尔塔",
      category: "ATTRACTION",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 용산구 남산공원길 105",
      lat: 37.5512,
      lng: 126.9882,
      estimatedDurationMin: 90,
      bufferMin: 15,
      openingHours: openingHours("10:30", "22:30"),
    },
    {
      key: "banpo",
      tripId: trip.id,
      name: "盘浦汉江公园",
      category: "ATTRACTION",
      nodeType: "ADJUSTABLE",
      address: "서울특별시 서초구 신반포로11길 40",
      lat: 37.5115,
      lng: 126.9956,
      estimatedDurationMin: 75,
      bufferMin: 10,
      openingHours: SEOUL_24H,
    },
  ];

  const idByKey = new Map<string, string>();
  const created: { key: string; name: string; nodeType: string }[] = [];

  for (const { key, prevKey, ...data } of nodes) {
    const node = await prisma.tripNode.create({ data });
    idByKey.set(key, node.id);
    created.push({ key, name: node.name, nodeType: node.nodeType });
  }

  // 建立偏序硬约束（必须先去 A 再去 B）
  for (const { key, prevKey } of nodes) {
    if (!prevKey) continue;
    await prisma.tripNode.update({
      where: { id: idByKey.get(key)! },
      data: { prevNodeConstraintId: idByKey.get(prevKey)! },
    });
  }

  const fixedCount = created.filter((n) => n.nodeType === "FIXED_ANCHOR").length;
  console.log(`✅ Trip: ${trip.title} (${trip.id})`);
  console.log(`✅ 固定锚点 ${fixedCount} 个 / 可调整节点 ${created.length - fixedCount} 个`);
  for (const n of created) {
    console.log(`   · [${n.nodeType === "FIXED_ANCHOR" ? "ANCHOR" : "ADJUST"}] ${n.name}`);
  }
}

main()
  .catch((error) => {
    console.error("❌ Seed 失败:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
