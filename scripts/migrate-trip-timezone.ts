/**
 * 一次性迁移：把「按首尔时间(+9)编码」的历史数据重新编码为「目的地当地时区」的真实瞬时。
 *
 * 迁移前后用户看到的钟点完全不变，只是底层从「首尔坐标系」换成「目的地坐标系」，
 * 这样 Date.now() 比较、营业时间判断、跨时区导出才正确。
 *
 * 幂等：每个行程迁移完成后在 ApiCache 写一条标记，重复执行会直接跳过。
 * 用法：npx tsx scripts/migrate-trip-timezone.ts
 */
import { PrismaClient } from "@prisma/client";

import { splitDestination } from "../src/lib/trips";
import {
  resolveTripTimezone,
  wallToUtc,
  zonedParts,
} from "../src/lib/timezone";

const LEGACY_ZONE = "Asia/Seoul";
const prisma = new PrismaClient();

/** 把「首尔墙面钟点」重新解释成目的地时区的同名钟点 */
function rebase(value: Date | null, timeZone: string): Date | null {
  if (!value) return null;
  const wall = zonedParts(value, LEGACY_ZONE);
  return wallToUtc(
    wall.year,
    wall.month,
    wall.day,
    wall.hour,
    wall.minute,
    timeZone,
    wall.second,
  );
}

async function markMigrated(key: string) {
  const expiresAt = new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000);
  await prisma.apiCache.upsert({
    where: { key },
    create: { key, value: new Date().toISOString(), expiresAt },
    update: { value: new Date().toISOString(), expiresAt },
  });
}

async function main() {
  const trips = await prisma.trip.findMany({
    include: { nodes: true, itineraryItems: true },
  });

  let migrated = 0;
  for (const trip of trips) {
    const marker = `tz-migration:v1:${trip.id}`;
    const done = await prisma.apiCache.findUnique({ where: { key: marker } });
    if (done) {
      console.log(`↩︎  已迁移，跳过：${trip.title}`);
      continue;
    }

    const { city, country } = splitDestination(trip.destination);
    const timeZone = resolveTripTimezone(
      city,
      country,
      trip.centerLat !== null && trip.centerLng !== null
        ? { lat: trip.centerLat, lng: trip.centerLng }
        : null,
    );

    if (timeZone === LEGACY_ZONE) {
      console.log(`⏭  首尔时区，数据本就正确：${trip.title}`);
      await markMigrated(marker);
      continue;
    }

    await prisma.$transaction(async (tx) => {
      await tx.trip.update({
        where: { id: trip.id },
        data: {
          startDate: rebase(trip.startDate, timeZone)!,
          endDate: rebase(trip.endDate, timeZone)!,
        },
      });

      for (const node of trip.nodes) {
        if (!node.fixedStartTime && !node.fixedEndTime) continue;
        await tx.tripNode.update({
          where: { id: node.id },
          data: {
            fixedStartTime: rebase(node.fixedStartTime, timeZone),
            fixedEndTime: rebase(node.fixedEndTime, timeZone),
          },
        });
      }

      for (const item of trip.itineraryItems) {
        await tx.itineraryItem.update({
          where: { id: item.id },
          data: {
            arrivalTime: rebase(item.arrivalTime, timeZone)!,
            departureTime: rebase(item.departureTime, timeZone)!,
          },
        });
      }
    });

    await markMigrated(marker);
    migrated += 1;
    console.log(
      `✅ ${trip.title} → ${timeZone}（节点 ${trip.nodes.length} / 条目 ${trip.itineraryItems.length}）`,
    );
  }

  console.log(`\n完成：本次迁移 ${migrated} 个行程，共检查 ${trips.length} 个。`);
}

main()
  .catch((error) => {
    console.error("❌ 迁移失败:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });