import type { Prisma } from "@prisma/client";
import { notFound } from "next/navigation";

import { TripWorkspace } from "@/components/trip/trip-workspace";
import type { UiDay, UiItem, UiNode, UiOrigin } from "@/components/trip/types";
import { prisma } from "@/lib/prisma";
import { normalizeCoverFocus } from "@/src/lib/cover-focus";
import { addZonedDays, startOfZonedDay } from "@/src/lib/timezone";
import { countTripDays, splitDestination, tripTimeZone } from "@/src/lib/trips";
import { resolveDailyOrigins } from "@/src/services/dailyOrigin";

export const dynamic = "force-dynamic";

function parseOpeningHours(
  value: Prisma.JsonValue | null,
): Record<string, string[]> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result: Record<string, string[]> = {};
  for (const [key, ranges] of Object.entries(value)) {
    if (
      Array.isArray(ranges) &&
      ranges.every((range) => typeof range === "string")
    ) {
      result[key] = ranges as string[];
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

export default async function TripWorkspacePage({
  params,
}: {
  params: { id: string };
}) {
  const trip = await prisma.trip.findUnique({
    where: { id: params.id },
    include: {
      nodes: true,
      dailyOrigins: true,
      itineraryItems: {
        include: { node: true },
        orderBy: [{ dayIndex: "asc" }, { sequenceOrder: "asc" }],
      },
    },
  });

  if (!trip) notFound();

  const timeZone = tripTimeZone(trip);
  const totalDays = countTripDays(trip.startDate, trip.endDate, timeZone);
  const base = startOfZonedDay(trip.startDate, timeZone);
  const days: UiDay[] = Array.from({ length: totalDays }, (_, index) => ({
    dayIndex: index + 1,
    date: addZonedDays(base, index, timeZone).toISOString(),
    items: [],
  }));

  for (const item of trip.itineraryItems) {
    const day = days[item.dayIndex - 1];
    if (!day) continue;
    const node: UiNode = {
      id: item.node.id,
      name: item.node.name,
      category: item.node.category,
      nodeType: item.node.nodeType,
      address: item.node.address,
      imageUrl: item.node.imageUrl,
      lat: item.node.lat,
      lng: item.node.lng,
      placeId: item.node.placeId,
      estimatedDurationMin: item.node.estimatedDurationMin,
      openingHours: parseOpeningHours(item.node.openingHours),
      bufferMin: item.node.bufferMin,
      status: item.node.status,
      city: item.node.city,
      transitionNote: item.node.transitionNote,
      role: item.node.role,
    };
    const uiItem: UiItem = {
      id: item.id,
      nodeId: item.nodeId,
      node,
      dayIndex: item.dayIndex,
      sequenceOrder: item.sequenceOrder,
      arrivalTime: item.arrivalTime.toISOString(),
      departureTime: item.departureTime.toISOString(),
      transitMode: item.transitMode,
      transitDurationMin: item.transitDurationMin,
      transitDistanceMeters: item.transitDistanceMeters,
      riskWarning: item.riskWarning,
      aiExplanation: item.aiExplanation,
    };
    day.items.push(uiItem);
  }

  const origins = resolveDailyOrigins({
    nodes: trip.nodes.map((node) => ({
      name: node.name,
      category: node.category,
      lat: node.lat,
      lng: node.lng,
      fixedStartTime: node.fixedStartTime,
    })),
    totalDays,
    startDate: trip.startDate,
    timeZone,
    stored: trip.dailyOrigins.map((origin) => ({
      dayIndex: origin.dayIndex,
      originName: origin.originName,
      originType: origin.originType,
      lat: origin.lat,
      lng: origin.lng,
      startTime: origin.startTime,
    })),
  });
  const initialOrigins: UiOrigin[] = Array.from(origins.values())
    .sort((a, b) => a.dayIndex - b.dayIndex)
    .map((origin) => ({
      dayIndex: origin.dayIndex,
      name: origin.originName,
      type: origin.originType,
      lat: origin.lat,
      lng: origin.lng,
      startTime: origin.startTime,
    }));

  return (
    <TripWorkspace
      trip={{
        id: trip.id,
        title: trip.title,
        destination: trip.destination,
        centerLat: trip.centerLat,
        centerLng: trip.centerLng,
        startDate: trip.startDate.toISOString(),
        endDate: trip.endDate.toISOString(),
        pacePreference: trip.pacePreference,
        transitPreference: trip.transitPreference,
        coverImage: trip.coverImage,
        coverFocus: normalizeCoverFocus(trip.coverFocus),
        autoCoverImage: trip.autoCoverImage,
        autoCoverFocus: normalizeCoverFocus(trip.autoCoverFocus),
        country: splitDestination(trip.destination).country,
        city: splitDestination(trip.destination).city,
        timeZone,
      }}
      initialDays={days}
      initialOrigins={initialOrigins}
    />
  );
}
