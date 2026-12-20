/**
 * TripFlow 统一节点分类（6 类）
 * 前端展示、文本解析、手动添加共用；数据库沿用历史值（FLIGHT / EVENT）由 toDbCategory 映射。
 */

export type NodeCategory =
  | "ATTRACTION"
  | "RESTAURANT"
  | "SHOPPING"
  | "SHOW"
  | "HOTEL"
  | "TRANSPORT";

/** 数据库/历史数据里正在使用的分类值 */
export type DbNodeCategory =
  | "ATTRACTION"
  | "RESTAURANT"
  | "SHOPPING"
  | "EVENT"
  | "HOTEL"
  | "FLIGHT";

export const NODE_CATEGORIES: NodeCategory[] = [
  "ATTRACTION",
  "RESTAURANT",
  "SHOPPING",
  "SHOW",
  "HOTEL",
  "TRANSPORT",
];

export const CATEGORY_META: Record<
  NodeCategory,
  { label: string; emoji: string; duration: number; db: DbNodeCategory }
> = {
  ATTRACTION: { label: "景点", emoji: "📍", duration: 90, db: "ATTRACTION" },
  RESTAURANT: { label: "餐厅", emoji: "🍽️", duration: 90, db: "RESTAURANT" },
  SHOPPING: { label: "购物", emoji: "🛍️", duration: 90, db: "SHOPPING" },
  SHOW: { label: "演出", emoji: "🎭", duration: 150, db: "EVENT" },
  HOTEL: { label: "酒店", emoji: "🏨", duration: 60, db: "HOTEL" },
  TRANSPORT: { label: "交通", emoji: "🚄", duration: 90, db: "FLIGHT" },
};

const LEGACY_CATEGORY: Record<string, NodeCategory> = {
  ATTRACTION: "ATTRACTION",
  SIGHTSEEING: "ATTRACTION",
  LANDMARK: "ATTRACTION",
  RESTAURANT: "RESTAURANT",
  CAFE: "RESTAURANT",
  COFFEE: "RESTAURANT",
  DINING: "RESTAURANT",
  FOOD: "RESTAURANT",
  BAR: "RESTAURANT",
  SHOPPING: "SHOPPING",
  SHOP: "SHOPPING",
  SHOW: "SHOW",
  EVENT: "SHOW",
  PERFORMANCE: "SHOW",
  ENTERTAINMENT: "SHOW",
  THEATER: "SHOW",
  THEATRE: "SHOW",
  HOTEL: "HOTEL",
  LODGING: "HOTEL",
  TRANSPORT: "TRANSPORT",
  FLIGHT: "TRANSPORT",
  TRANSIT: "TRANSPORT",
  TRAIN: "TRANSPORT",
  BUS: "TRANSPORT",
};

/** 任意历史值 → 6 类标准值；无法识别返回 null */
export function normalizeCategory(value: unknown): NodeCategory | null {
  if (typeof value !== "string") return null;
  return LEGACY_CATEGORY[value.trim().toUpperCase()] ?? null;
}

/** 6 类标准值 → 数据库存储值 */
export function toDbCategory(category: NodeCategory): DbNodeCategory {
  return CATEGORY_META[category].db;
}

/** 数据库值 → 6 类标准值（用于界面展示） */
export function fromDbCategory(value: string): NodeCategory {
  return normalizeCategory(value) ?? "ATTRACTION";
}

const SHOW_KEYWORDS =
  /音乐剧|话剧|歌剧|舞台剧|演唱会|live\s*house|脱口秀|杂技|马戏|球赛|赛事|演出|剧院|剧场|影城|场次|musical|theatre|theater|concert|show\s*ticket/i;
const HOTEL_KEYWORDS =
  /酒店|民宿|旅馆|客栈|青旅|度假村|入住|退房|check\s*-?\s*in|check\s*-?\s*out|hotel|inn\b|resort|hostel/i;
const TRANSPORT_KEYWORDS =
  /航班|机票|登机|高铁|动车|火车|新干线|地铁|大巴|巴士|轮渡|摆渡|游船码头|打车|租车|还车|接送|机场|车站|码头|航站楼|flight|airport|station|ferry/i;
const RESTAURANT_KEYWORDS =
  /餐厅|饭店|酒馆|小馆|餐吧|食堂|早午餐|早餐|午餐|晚餐|夜宵|订座|聚餐|美食|探店|咖啡|甜品|下午茶|面包|居酒屋|拉面|烧肉|烤肉|火锅|小吃|寿司|刺身|海鲜饭|寿喜烧|怀石|部队锅|紫菜包饭|包饭|芒果糯米饭|糯米饭|热狗|汉堡|披萨|牛排|炸鸡|咖喱|乌冬|荞麦|天妇罗|鳗鱼饭|章鱼烧|可丽饼|冰淇淋|布丁|蛋糕|奶茶|果汁|啤酒|红酒|清酒|抹茶|刨冰|冰沙|restaurant|cafe|coffee|dining|bistro|brunch|lunch|dinner|tapas|paella|sushi|pasta|pizza|burger|steak|noodle/i;
const SHOPPING_KEYWORDS =
  /商场|百货|免税|奥莱|购物|逛街|扫货|买手店|伴手礼|手信|药妆|化妆品|护肤品|面膜|书店|花店|市集|市场|超市|outlet|shopping|mall|market/i;

/**
 * 「交通地标 + 观光动作」语义优先：
 * 出现 火车站 / 车站 / 大桥 / 码头 等交通地标，同时搭配 看壁画 / 参观 / 拍照 / 打卡 / 俯瞰 / 看日落 等观光词，
 * 且没有 出发 / 到达 / 乘车 / 航班 / 车次 / -> 等位移信息时，应判定为景点观光（ATTRACTION）而非交通（TRANSPORT）。
 * 例：圣本托火车站看青花瓷壁画、路易一世大桥上层看杜罗河与老城 → 景点。
 */
const SIGHTSEEING_LANDMARK =
  /火车站|车站|大桥|桥梁|码头|地铁站|轻轨站|电车站|缆车站/i;
const SIGHTSEEING_ACTION =
  /看壁画|看青花瓷|参观|拍照|打卡|俯瞰|眺望|看日落|看日出|看夜景|看海景|看河景|看城景|看风景|观光|游览|登高望远|拍|登|望/i;
const DISPLACEMENT_SIGNAL =
  /出发|到达|抵达|乘车|航班|车次|起飞|降落|登机|换乘|接送|->|→|=>|至|到/i;

/** 名称/地址/描述 → 6 类推断（文本解析与手动添加共用） */
export function inferCategory(text: string): NodeCategory {
  const value = text.trim();
  if (!value) return "ATTRACTION";
  if (SHOW_KEYWORDS.test(value)) return "SHOW";
  if (HOTEL_KEYWORDS.test(value)) return "HOTEL";
  if (
    SIGHTSEEING_LANDMARK.test(value) &&
    SIGHTSEEING_ACTION.test(value) &&
    !DISPLACEMENT_SIGNAL.test(value)
  ) {
    return "ATTRACTION";
  }
  if (TRANSPORT_KEYWORDS.test(value)) return "TRANSPORT";
  if (RESTAURANT_KEYWORDS.test(value)) return "RESTAURANT";
  if (SHOPPING_KEYWORDS.test(value)) return "SHOPPING";
  return "ATTRACTION";
}

/** 分类默认建议时长（分钟） */
export function defaultDurationFor(
  category: NodeCategory,
  text = "",
): number {
  if (category === "SHOW") return 150;
  if (category === "HOTEL") return 60;
  if (category === "SHOPPING") return 90;
  if (category === "RESTAURANT") return 90;
  if (category === "TRANSPORT") return 90;
  return /温泉|泳池|国家公园|主题公园|峡谷|冰川|徒步|滑雪/.test(text) ? 150 : 90;
}

/** 展示用中文标签（兼容数据库历史值） */
export function categoryLabel(value: string): string {
  const category = normalizeCategory(value);
  return category ? CATEGORY_META[category].label : "景点";
}
