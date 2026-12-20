"use client";

import { createContext, useContext, type ReactNode } from "react";

import { DEFAULT_TIMEZONE } from "@/src/lib/timezone";

/**
 * 旅程时区上下文：工作台内所有时间展示 / 输入都按目的地时区解释，
 * 避免把「几点」硬编码成首尔时间。
 */
const TripTimeZoneContext = createContext<string>(DEFAULT_TIMEZONE);

export function TripTimeZoneProvider({
  timeZone,
  children,
}: {
  timeZone: string;
  children: ReactNode;
}) {
  return (
    <TripTimeZoneContext.Provider value={timeZone}>
      {children}
    </TripTimeZoneContext.Provider>
  );
}

export function useTripTimeZone(): string {
  return useContext(TripTimeZoneContext);
}