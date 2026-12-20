export interface UiNode {
  id: string;
  name: string;
  category: string;
  nodeType: string;
  address: string | null;
  imageUrl: string | null;
  lat: number;
  lng: number;
  /** Google Place ID：来自真实地点搜索的结果才有值（用于坐标来源标识与导航） */
  placeId: string | null;
  estimatedDurationMin: number;
  openingHours: Record<string, string[]> | null;
  bufferMin: number;
  status: string;
  /** 节点所属城市（多城市行程用于城市归属胶囊） */
  city: string | null;
  /** 跨城交通节点的城市切换提示，如「城市切换：罗马 → 米兰」 */
  transitionNote: string | null;
  /** 节点角色：HOTEL_CHECKIN（入住）/ HOTEL_CHECKOUT（退房寄存衔接） */
  role: string | null;
}

export interface UiItem {
  id: string;
  nodeId: string;
  node: UiNode;
  dayIndex: number;
  sequenceOrder: number;
  arrivalTime: string;
  departureTime: string;
  transitMode: string;
  transitDurationMin: number;
  transitDistanceMeters: number;
  riskWarning: string | null;
  aiExplanation: string | null;
}

export interface UiDay {
  dayIndex: number;
  date: string;
  items: UiItem[];
}

/** 每日专属出发点（路线序列的 Sequence 0） */
export interface UiOrigin {
  dayIndex: number;
  name: string;
  type: string;
  lat: number;
  lng: number;
  startTime: string;
}

export type UiDirectionMode = "WALK" | "TRANSIT" | "DRIVING";

export interface UiDirectionStep {
  mode: "WALK" | "SUBWAY" | "BUS" | "DRIVE";
  instruction: string;
  durationMin: number;
  distanceMeters: number;
  subSteps?: { instruction: string; distanceMeters: number }[];
  lineName?: string;
  lineShortName?: string;
  headsign?: string;
  boardStop?: string;
  alightStop?: string;
  boardExit?: string;
  alightExit?: string;
  stopCount?: number;
  stops?: string[];
  stopsNote?: string;
}

export interface UiNavigationLink {
  id: string;
  label: string;
  emoji: string;
  url: string;
}

export interface UiDirectionSegment {
  mode: "WALK" | "TRANSIT";
  coordinates: [number, number][];
}

export interface UiDirectionOption {
  mode: UiDirectionMode;
  durationMin: number;
  distanceMeters: number;
  walkingMeters: number;
  geometry: { type: "LineString"; coordinates: [number, number][] };
  summary: string;
  steps: UiDirectionStep[];
  segments?: UiDirectionSegment[];
  source: string;
}

export interface UiDirections {
  recommendedMode: UiDirectionMode;
  modes: Record<UiDirectionMode, UiDirectionOption>;
  navigationLinks?: Record<UiDirectionMode, UiNavigationLink[]>;
}

export interface UiTrip {
  id: string;
  title: string;
  destination: string;
  centerLat: number | null;
  centerLng: number | null;
  startDate: string;
  endDate: string;
  pacePreference: string;
  transitPreference: string;
  /** 旅程封面（自定义或自动匹配） */
  coverImage: string | null;
  /** 封面构图焦点（CSS object-position），旧数据回退 center */
  coverFocus: string;
  /** 系统自动匹配的基准封面，用于一键恢复 */
  autoCoverImage: string | null;
  autoCoverFocus: string;
  country: string | null;
  city: string;
  /** 目的地时区（IANA），行程时间均按当地时间展示与输入 */
  timeZone: string;
}

export interface ReplanResponse {
  tripId: string;
  dayIndex: number;
  day: UiDay;
  lockedCount: number;
  removedNodes: { id: string; name: string }[];
  addedNode: { id: string; name: string } | null;
  warnings: string[];
  message: string;
}
