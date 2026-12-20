import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { prisma } from "@/lib/prisma";
import { toDashboardTrip } from "@/src/lib/trips";
import { TRIP_TEMPLATE_SUMMARIES } from "@/src/lib/trip-templates";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const trips = await prisma.trip.findMany({
    orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
    include: { nodes: { select: { status: true, lat: true, lng: true } } },
  });

  return (
    <DashboardShell
      initialTrips={trips.map(toDashboardTrip)}
      templates={TRIP_TEMPLATE_SUMMARIES}
    />
  );
}
