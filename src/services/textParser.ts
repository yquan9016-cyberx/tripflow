import {
  LANDMARK_CITIES,
  findCityMentions,
  inferCityFromLandmarks,
} from "@/src/lib/city-landmarks";
import {
  CITY_SWITCH_PREFIX,
  dayCityNote,
  majorityCity,
} from "@/src/lib/city-transition";
import {
  defaultDurationFor,
  inferCategory,
  normalizeCategory,
  type NodeCategory,
} from "@/src/lib/categories";

/**
 * 文本 → 结构化行程。
 * 优先调用 LLM（OpenAI 兼容接口，兼容 DeepSeek / 通义 / 自建网关），
 * 未配置 Key 或调用失败时自动降级为本地规则解析，保证零 Key 也能用。
 */

/** 6 类标准分类（详见 src/lib/categories.ts） */
export type ParsedCategory = NodeCategory;

/** 节点角色：酒店入住 / 退房日寄存衔接（轻量提示节点） */
export type ParsedNodeRole = "HOTEL_CHECKIN" | "HOTEL_CHECKOUT";

export interface ParsedNode {
  name: string;
  address: string;
  category: ParsedCategory;
  /** 当地时钟 HH:mm，未识别时为 null */
  startTime: string | null;
  endTime: string | null;
  durationMinutes: number;
  isLocked: boolean;
  reason: string;
  lat: number | null;
  lng: number | null;
  /** 节点所属城市：多城市行程用于地理编码上下文与城市归属 */
  city?: string | null;
  /** 跨城交通节点的城市切换提示，如「城市切换：罗马 → 米兰」 */
  transitionNote?: string | null;
  /** 入住 / 退房寄存衔接等特殊角色 */
  role?: ParsedNodeRole | null;
}

export interface ParsedDay {
  dayIndex: number;
  /** YYYY-MM-DD，未识别时为 null */
  date: string | null;
  nodes: ParsedNode[];
  /** 当天归属城市（仅多城市行程填写） */
  city?: string | null;
  /** 城市切换 / 当日驻留提示，如「城市切换：罗马 → 米兰」 */
  transitionNote?: string | null;
}

/** 文本类型：决定走哪一套解析规则 */
export type ParsedTextType =
  | "BOOKING_CONFIRMATION"
  | "ITINERARY_GUIDE"
  | "FRAGMENT_WISHLIST";

export const TEXT_TYPE_LABEL: Record<ParsedTextType, string> = {
  BOOKING_CONFIRMATION: "预订确认单",
  ITINERARY_GUIDE: "攻略 / 游记",
  FRAGMENT_WISHLIST: "碎片备忘",
};

/** 跨天住宿等自动推导出的每日出发点提示（导入时落库为 DailyOrigin） */
export interface ParsedOrigin {
  dayIndex: number;
  name: string;
  type: "HOTEL" | "AIRPORT" | "CUSTOM";
  startTime: string;
}

export interface ParsedTrip {
  title: string;
  destination: string;
  startDate: string | null;
  endDate: string | null;
  transportPreference: "TRANSIT" | "WALK" | "TAXI";
  days: ParsedDay[];
  engine: "llm" | "rules";
  textType: ParsedTextType;
  dailyOrigins: ParsedOrigin[];
  notes: string[];
  /** 全旅程涉及的城市（多城市行程按出现顺序） */
  cities: string[];
}

const DAY_HEADER_EN = /^(?:day|d)\s*0?([0-9]{1,2})\b/i;
// 支持阿拉伯数字与中文数字：第1天 / 第一天 / 第二十三天
const DAY_HEADER_CN = /^第\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*[天日]/;
const DATE_HEADER = /^([0-9]{1,2})\s*[/月]\s*([0-9]{1,2})\s*日?/;
const TIME_RANGE =
  /([0-9]{1,2})[:：]([0-9]{2})\s*(?:-|–|—|~|～|至|到)\s*([0-9]{1,2})[:：]([0-9]{2})/;
const TIME_SINGLE = /([0-9]{1,2})[:：]([0-9]{2})/;
// 时长支持分钟 / 小时（小时需换算为分钟）。尾部用 (?![A-Za-z]) 而非 \b，
// 因为中文「小时」后 \b 不成立（汉字非 \w），会导致「3 小时」匹配失败。
const DURATION =
  /([0-9]{1,3})\s*(分钟|min|mins|minutes|小时|hour|hours|h)(?![A-Za-z])/i;
const COORD = /(-?[0-9]{1,3}\.[0-9]{3,})\s*[,，]\s*(-?[0-9]{1,3}\.[0-9]{3,})/;
const FULL_DATE =
  /([0-9]{4})\s*[年./-]\s*([0-9]{1,2})\s*[月./-]\s*([0-9]{1,2})\s*日?/g;
const SHORT_DATE = /([0-9]{1,2})\s*月\s*([0-9]{1,2})\s*日/g;
const REASON = /(?:理由|说明|推荐|备注|Tips?)\s*[:：]\s*(.+)$/i;

const LOCKED_KEYWORDS =
  /航班|机票|登机|机场|车站|入住|退房|check\s*in|预约|预订|门票|演出|剧场|球赛|比赛|极光团|追极光|冰洞|跳伞|直升机|游船|一日游|包车/i;

/** 攻略型：只有明确「已预约 / 必须卡点」才视为锚点 */
const GUIDE_LOCK_KEYWORDS =
  /已预约|已预订|预定了|已订|必须|务必|卡点|不得迟到|门票已|已确认|check\s*in/i;

const BOOKING_SIGNALS =
  /预订确认|订单确认|确认单|确认号|订单号|航班|登机|出发|到达|抵达|入住|退房|退房日期|check\s*-?\s*in|check\s*-?\s*out|预约|订座|门票|入住日期|房型|航站楼/i;

const GUIDE_DAY_SIGNALS =
  /^(?:day|d)\s*0?[0-9]{1,2}\b|^第\s*[0-9一二三四五六七八九十]{1,3}\s*[天日]/i;
const GUIDE_PERIOD_SIGNALS = /清晨|早上|早晨|上午|中午|午餐|午后|下午|傍晚|黄昏|晚上|夜晚|夜里|晚餐/;

/** 第一步：文本类型自动识别（Classification Gate） */
export function detectTextType(
  text: string,
  lines: string[] = text.split("\n").map((line) => line.trim()).filter(Boolean),
): ParsedTextType {
  const keyValueLines = lines.filter((line) =>
    /^[^：:\n]{1,14}[：:]\s*\S/.test(line),
  ).length;
  const dayHeaders = lines.filter((line) =>
    GUIDE_DAY_SIGNALS.test(line.trim()),
  ).length;
  const periodHits = lines.filter((line) =>
    GUIDE_PERIOD_SIGNALS.test(line),
  ).length;

  let bookingScore = 0;
  if (/预订确认|订单确认|确认单|确认号|订单号/i.test(text)) bookingScore += 3;
  if (/入住日期|退房日期|check\s*-?\s*in|check\s*-?\s*out/i.test(text))
    bookingScore += 2;
  if (/航班|登机|航站楼|出发|到达|抵达|机场/i.test(text)) bookingScore += 2;
  if (/酒店名称|房型|订单|订座|预约/i.test(text)) bookingScore += 2;
  if (keyValueLines >= 3) bookingScore += 2;

  let guideScore = 0;
  if (dayHeaders >= 2) guideScore += 3;
  else if (dayHeaders === 1) guideScore += 1;
  if (periodHits >= 2) guideScore += 2;
  if (/\d{1,2}[:：]\d{2}\s*(?:-|–|—|~|～|至|到)\s*\d{1,2}[:：]\d{2}/.test(text))
    guideScore += 2;
  if (/(?:理由|推荐)[:：]/.test(text)) guideScore += 1;

  // 有两个以上 Day/第X天 标题时，结构信号最强，直接按攻略解析
  if (dayHeaders >= 2) return "ITINERARY_GUIDE";
  // 带编号的「航班确认 / 餐厅预约确认」等分组标题 + 键值行 = 预订确认单
  const sectionHeaders = lines.filter((line) =>
    /^(航班|机票|飞行|接送|租车|酒店|住宿|民宿|餐厅|餐|门票|景点|活动|演出|预约|订单).{0,8}确认$/.test(
      stripListPrefix(line.trim()),
    ),
  ).length;
  if (sectionHeaders >= 1 && keyValueLines >= 1) {
    return "BOOKING_CONFIRMATION";
  }
  // 普通确认单同样需要键值行，避免攻略里出现「航班/预约」被误判
  if (bookingScore >= 4 && keyValueLines >= 2) {
    return "BOOKING_CONFIRMATION";
  }
  if (guideScore >= 2) return "ITINERARY_GUIDE";
  if (BOOKING_SIGNALS.test(text) && keyValueLines >= 2) {
    return "BOOKING_CONFIRMATION";
  }
  return "FRAGMENT_WISHLIST";
}


function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function toISODate(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

function minutesOf(hhmm: string): number {
  const [hour, minute] = hhmm.split(":").map(Number);
  return hour * 60 + minute;
}

function hhmmOf(minutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, minutes));
  return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
}

function classify(text: string): ParsedCategory {
  // 统一走 6 类推断：演出 > 酒店 > 交通 > 餐厅 > 购物 > 景点
  return inferCategory(text);
}

function cleanName(raw: string): string {
  return raw
    .replace(TIME_RANGE, " ")
    .replace(TIME_SINGLE, " ")
    .replace(COORD, " ")
    .replace(/^[\s•·*\-–—+>、)）\]]+/, "")
    .replace(/^[0-9]{1,2}[.、)）]\s*/, "")
    .replace(/[（(][^（()）]*分钟[）)]/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/[|｜]+$/, "")
    .trim();
}

/** 从整段文本推断目的地：显式字段 → 到达城市 → 城市词表 → 标题关键片段 */
function guessDestination(text: string, lines: string[]): string {
  const explicit = text.match(
    /(?:目的地|城市|地点|destination|Destination)\s*[:：]\s*([^\n，,；;]{1,20})/,
  );
  if (explicit?.[1]) return explicit[1].trim();

  // 「到达：旧金山 SFO -> 西雅图 SEA」这类中转/航段：目的地取箭头右侧
  // 注意：这里只能用 [ \t] 而不能用 \s，否则「……抵达」行尾的 \s 会吃掉换行，
  // 把下一行整行误当成目的地。
  const arrival = text.match(
    /(?:到达|抵达|飞往|前往|降落|返回)[ \t]*[:：]?[ \t]*([^\n；;]{1,60})/,
  );
  if (arrival?.[1]) {
    const segments = arrival[1].split(/->|→|=>|—|至|到/);
    const target = segments[segments.length - 1].trim();
    const known = LANDMARK_CITIES.find((entry) => target.includes(entry));
    if (known) return known;
    const cleaned = target
      .replace(/国际机场|国际航站楼|机场|航站楼|Airport|International|Terminal/gi, " ")
      .replace(/[（(][^）)]*[）)]/g, " ")
      .replace(/\b[A-Z]{3}\b/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
    if (cleaned.length >= 2) return cleaned;
  }

  let best: { city: string; index: number } | null = null;
  for (const city of LANDMARK_CITIES) {
    const index = text.indexOf(city);
    if (index >= 0 && (!best || index < best.index)) best = { city, index };
  }
  if (best) return best.city;

  // 没写城市名但出现了代表性景点时反推城市（「景福宫 + 北村」→ 首尔）
  const inferred = inferCityFromLandmarks(text);
  if (inferred) return inferred;

  const heading = lines.find((line) => /行程|攻略|之旅|旅行/.test(line));
  if (heading) {
    const tokens = heading.split(/[·|｜,，、\s]+/).filter(Boolean);
    const candidate = tokens.find(
      (token) => token.length >= 2 && token.length <= 8 && !/行程|攻略|之旅|旅行|天|日/.test(token),
    );
    if (candidate) return candidate;
  }
  return "";
}

const PERIOD_TIMES: { pattern: RegExp; minutes: number }[] = [
  { pattern: /清晨|早起/, minutes: 7 * 60 },
  { pattern: /早上|早晨/, minutes: 8 * 60 },
  { pattern: /上午/, minutes: 9 * 60 + 30 },
  { pattern: /中午|午餐|午饭/, minutes: 12 * 60 + 30 },
  { pattern: /午后/, minutes: 14 * 60 },
  { pattern: /下午/, minutes: 14 * 60 + 30 },
  { pattern: /傍晚|黄昏/, minutes: 17 * 60 + 30 },
  { pattern: /晚上|夜晚|夜里|晚餐|晚饭/, minutes: 19 * 60 + 30 },
];

const LEADING_NOISE =
  /^(?:先|再|然后|接着|随后|顺路|之后|并|也|准备|直接|可以|建议|最后|一早|大概|大约|顺便|稍作休息|休息一下)+/;
const LEADING_PLACE_VERB =
  /^(?:去|前往|漫步|参观|游览|打卡|体验|出发|抵达|逛|到|在)+/;
const LEADING_ACTION = /^(?:吃|喝|看|买|回|拿|品尝|欣赏|拍照)+/;
const LOCAL_FILLER = /^(?:附近|周边|当地|这里|那里|城区|市区)+/;
const PURPOSE_CUT = /(看|欣赏|参观|拍照|品尝|感受|体验|买|喝|吃|拿)/;
const SPLIT_MULTI = /(?:以及|和|与|及|、|或|\/)/;
const GENERIC_NOUN =
  /^(?:建筑|风景|景色|夜景|日落|日出|海景|街景|美食|小吃|购物|逛街|行李|早咖|早餐|午饭|晚饭|午餐|晚餐|休息|自由活动|闲逛|散步|买买买|早咖啡)$/;

function cleanProseClause(raw: string): string {
  let text = raw.trim();
  for (let round = 0; round < 4; round += 1) {
    const before = text;
    text = text
      .replace(LEADING_NOISE, "")
      .replace(LEADING_PLACE_VERB, "")
      .replace(LOCAL_FILLER, "")
      .replace(LEADING_ACTION, "")
      .trim();
    if (text === before) break;
  }

  // 砍掉「地点 + 动作 + 内容」里的动作部分：普拉多博物馆看经典油画 → 普拉多博物馆
  const cut = PURPOSE_CUT.exec(text);
  if (cut && cut.index >= 2) text = text.slice(0, cut.index);

  return text
    .replace(/^[，,、。；;：:\s]+/, "")
    .replace(/[，,。；;：:\s]+$/, "")
    .trim();
}

/** 散文式段落：按「时段 + 标点」切句，一句话里的多个地点再拆开 */
function parseProseNodes(
  line: string,
  periodCursor: Map<number, number>,
  dayState: { cursor: number },
): ParsedNode[] {
  const clauses = line.split(/[。；;，,]/).map((part) => part.trim()).filter(Boolean);
  const nodes: ParsedNode[] = [];
  let currentPeriod = 9 * 60 + 30;

  for (const clause of clauses) {
    // 先按箭头类连接词切段：「A 拍照 → B 吃寿司」→ A、B 各自成节点。
    // 否则后半段会被 cleanProseClause 的 PURPOSE_CUT 当作动作尾巴丢弃，造成丢节点。
    const segments = clause
      .split(/(?:→|->|=>|—)/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const segment of segments) {
      let body = segment;
      for (const period of PERIOD_TIMES) {
        const match = body.match(period.pattern);
        if (match) {
          currentPeriod = period.minutes;
          body = body.replace(match[0], "");
          break;
        }
      }

      // 餐饮判定按「段」而非整句：避免「A 拍照 → B 吃寿司」把 A 也标成餐厅
      const isFood =
        /吃|喝|品尝|早餐|午餐|晚餐|早咖|咖啡|Tapas|海鲜饭/i.test(segment);
      let cleaned = cleanProseClause(body);
      // 尾部动作提纯（与碎片路径同一套规则）：「兰布拉大道散步」→「兰布拉大道」
      let reason = "";
      const trailing = cleaned.match(TRAILING_ACTION_PHRASE);
      if (trailing) {
        reason = trailing[0];
        cleaned = cleaned
          .slice(0, cleaned.length - trailing[0].length)
          .replace(/[\s，,。；;：:]+$/, "")
          .trim();
      }
      if (!cleaned || cleaned.length < 2 || GENERIC_NOUN.test(cleaned)) continue;

      const parts = cleaned
        .split(SPLIT_MULTI)
        .map((part) => part.trim())
        .filter((part) => part.length >= 2 && !GENERIC_NOUN.test(part));
      const names = parts.length > 0 ? parts : [cleaned];

      for (const name of names) {
        const category: ParsedCategory = isFood
          ? "RESTAURANT"
          : classify(name);
        const duration = defaultDurationFor(category, name);
        const start = Math.max(
          periodCursor.get(currentPeriod) ?? currentPeriod,
          dayState.cursor,
        );
        periodCursor.set(currentPeriod, start + duration + 10);
        dayState.cursor = start + duration + 10;

        nodes.push({
          name,
          address: "",
          category,
          startTime: hhmmOf(start),
          endTime: hhmmOf(start + duration),
          durationMinutes: duration,
          isLocked: LOCKED_KEYWORDS.test(name),
          reason,
          lat: null,
          lng: null,
        });
      }
    }
  }

  return nodes;
}

function parseNodesFromLines(
  lines: string[],
  fallbackStartMinutes: number,
): ParsedNode[] {
  const nodes: ParsedNode[] = [];
  let cursor = fallbackStartMinutes;
  const periodCursor = new Map<number, number>();
  const dayState = { cursor: 0 };
  const seen = new Set<string>();

  const push = (node: ParsedNode) => {
    if (seen.has(node.name)) return;
    seen.add(node.name);
    nodes.push(node);
  };

  for (const line of lines) {
    const range = line.match(TIME_RANGE);
    const single = range ? null : line.match(TIME_SINGLE);
    const coord = line.match(COORD);

    // 散文式长句（无明确时刻、含时段词或多地点）：走散文解析。
    // 含句读标点（，。；;）的行几乎必然是多子句散文，即便不足 18 字也应走散文切分，
    // 否则「蒙锥克山登高望远，海边随便走走。」会被当作单个地点名。
    const hasPeriodWord = PERIOD_TIMES.some((period) =>
      period.pattern.test(line),
    );
    const hasClausePunct = /[,，。；;]/.test(line);
    if (!range && !single && (line.length > 18 || hasPeriodWord || hasClausePunct)) {
      for (const node of parseProseNodes(line, periodCursor, dayState)) push(node);
      const last = nodes[nodes.length - 1];
      if (last?.endTime) cursor = minutesOf(last.endTime) + 15;
      continue;
    }

    // 先剥掉行尾的时长与空坐标括号，再做尾部动作提纯：
    // 「圣水洞咖啡街 喝咖啡 90分钟」→「圣水洞咖啡街」，「仁川机场 ( ) 抵达」→「仁川机场」
    const rawName = cleanName(line)
      .replace(/[（(]\s*[）)]/g, " ")
      .replace(
        /\s*[[(]?\s*[0-9]{1,3}\s*(?:分钟|mins?|minutes|小时|hours?|h)\s*[)\]]?\s*$/i,
        " ",
      )
      .replace(/\s{2,}/g, " ")
      .trim();
    // 尾部动作提纯：「表参道 逛街」→ 名「表参道」+ reason「逛街」，提升地理编码命中率。
    // 仅清洗名称，分类仍按原行判定（保留「逛街→购物」这类意图）。
    let name = rawName;
    let actionReason = "";
    const trailing = rawName.match(TRAILING_ACTION_PHRASE);
    if (trailing) {
      actionReason = trailing[0];
      const stripped = rawName
        .slice(0, rawName.length - trailing[0].length)
        .replace(/[\s，,。；;：:]+$/, "")
        .trim();
      if (stripped.length >= 2) name = stripped;
    }
    const hasTime = Boolean(range ?? single);

    // 没有时间且是长句：当作上一条节点的补充说明
    if (!hasTime && name.length > 12 && nodes.length > 0) {
      const previous = nodes[nodes.length - 1];
      previous.reason = previous.reason
        ? `${previous.reason} ${name}`
        : name;
      continue;
    }
    if (!name || name.length < 2) continue;
    if (/^(交通|住宿|tips?|提示|备注|小贴士)\s*[:：]?$/i.test(name)) continue;

    let startTime: string | null = null;
    let endTime: string | null = null;
    if (range) {
      startTime = `${pad(Number(range[1]))}:${range[2]}`;
      endTime = `${pad(Number(range[3]))}:${range[4]}`;
    } else if (single) {
      startTime = `${pad(Number(single[1]))}:${single[2]}`;
    }

    let duration = parseDurationMinutes(line);
    if (!duration && startTime && endTime) {
      duration = Math.max(
        15,
        minutesOf(endTime) - minutesOf(startTime),
      );
    }
    if (!duration) duration = defaultDurationFor(classify(name), name);

    if (!startTime) {
      startTime = hhmmOf(cursor);
      cursor += duration + 20;
    } else {
      cursor = minutesOf(startTime) + duration + 20;
    }
    if (!endTime) {
      endTime = hhmmOf(minutesOf(startTime) + duration);
    }

    const reasonMatch = line.match(REASON);
    const reason = [actionReason, reasonMatch?.[1]?.trim()]
      .filter(Boolean)
      .join(" ");

    push({
      name,
      address: "",
      category: classify(line),
      startTime,
      endTime,
      durationMinutes: duration,
      isLocked: LOCKED_KEYWORDS.test(line),
      reason,
      lat: coord ? Number(coord[1]) : null,
      lng: coord ? Number(coord[2]) : null,
    });
  }

  return nodes;
}

/** 从「温哥华国际机场 YVR」这类机场名里提炼城市 */
function cityFromAirportLabel(value: string): string {
  const target = value.split(/->|→|=>|—|至/).pop()?.trim() ?? value;
  const known = LANDMARK_CITIES.find((city) => target.includes(city));
  if (known) return known;
  return target
    .replace(/国际机场|国际航站楼|机场|航站楼|Airport|International|Terminal/gi, " ")
    .replace(/[（(][^）)]*[）)]/g, " ")
    .replace(/\b[A-Z]{3}\b/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** 从住宿块文本里提取入住 / 退房时钟：「15:00 入住」「退房时间 11:00」两种写法都支持 */
function extractHotelClock(text: string): {
  checkIn: string | null;
  checkOut: string | null;
} {
  const pick = (match: RegExpMatchArray | null): string | null =>
    match ? `${pad(Number(match[1]))}:${match[2]}` : null;
  return {
    checkIn:
      pick(text.match(/([0-9]{1,2})[:：]([0-9]{2})\s*(?:办理)?入住/i)) ??
      pick(
        text.match(
          /(?:办理)?入住(?:时间)?\s*[:：]?\s*([0-9]{1,2})[:：]([0-9]{2})/i,
        ),
      ),
    checkOut:
      pick(text.match(/([0-9]{1,2})[:：]([0-9]{2})\s*(?:办理)?退房/i)) ??
      pick(
        text.match(
          /(?:办理)?退房(?:时间)?\s*[:：]?\s*([0-9]{1,2})[:：]([0-9]{2})/i,
        ),
      ),
  };
}

/**
 * 节点城市与跨城提示：优先看「名称 + 地址」，识别到两个不同城市时按
 * 「出发 → 到达」写入城市切换提示。
 */
function resolveNodeCity(
  primary: string,
  fallback: string,
): { city: string | null; transitionNote: string | null } {
  const mentions = findCityMentions(primary);
  const cities =
    mentions.length > 0 ? mentions.map((entry) => entry.city) : findCityMentions(fallback).map((entry) => entry.city);
  if (cities.length === 0) return { city: null, transitionNote: null };
  const from = cities[0];
  const to = cities[cities.length - 1];
  return {
    city: to,
    transitionNote:
      cities.length > 1 && from !== to
        ? `${CITY_SWITCH_PREFIX}${from} → ${to}`
        : null,
  };
}

/**
 * 规则 A：预订确认单（机票 / 酒店 / 餐厅 / 门票）
 * - 日期决定 dayIndex，跨天住宿自动生成中途每天出发点
 * - 只有单个时间点时按类别补全结束时间
 * - 全部节点默认锚点锁定，reason 写明预订依据
 */
/** 去掉列表编号：「1. 航班确认」/「①酒店」/「- 餐厅」 */
function stripListPrefix(value: string): string {
  return value
    .replace(/^\s*(?:[（(]?\d{1,2}[)）.、．:：]|[①-⑳]|[-–—•·*])\s*/, "")
    .trim();
}

/** 解析显式时长（支持分钟与小时，小时换算为分钟）；如「3 小时」→ 180，「90 分钟」→ 90 */
function parseDurationMinutes(text: string): number {
  const match = text.match(DURATION);
  if (!match) return 0;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  return /小时|hour|^h$/.test(unit) ? value * 60 : value;
}

function parseBookingConfirmation(
  lines: string[],
  baseDate: string | null,
): { days: ParsedDay[]; origins: ParsedOrigin[]; destinationHint: string } {
  // 以「分组标题」切块：同一块下的 日期/时间/地点/地址 合并成一个节点
  const blocks: {
    title: string;
    fields: Map<string, string>;
    dates: string[];
  }[] = [];
  let currentBlock: (typeof blocks)[number] | null = null;
  let lastDate: string | null = baseDate;
  const origins: ParsedOrigin[] = [];
  /** 跨天住宿登记：退房日用于生成「退房 · 寄存行李」衔接节点 */
  const hotelStays: {
    name: string;
    address: string;
    city: string | null;
    checkOut: string;
    checkOutTime: string | null;
    checkOutDayIndex: number;
  }[] = [];
  let destinationHint = "";

  const dayIndexOf = (iso: string | null): number => {
    if (!iso || !baseDate) return 1;
    const diff = Math.round(
      (Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${baseDate}T00:00:00Z`)) /
        86_400_000,
    );
    return diff >= 0 ? diff + 1 : 1;
  };

  const extractDates = (value: string): string[] => {
    const found: string[] = [];
    for (const match of Array.from(value.matchAll(FULL_DATE))) {
      found.push(
        toISODate(Number(match[1]), Number(match[2]), Number(match[3])),
      );
    }
    if (found.length === 0) {
      const year = baseDate
        ? Number(baseDate.slice(0, 4))
        : new Date().getFullYear();
      for (const match of Array.from(value.matchAll(SHORT_DATE))) {
        found.push(toISODate(year, Number(match[1]), Number(match[2])));
      }
    }
    return found;
  };

  const openBlock = (title: string) => {
    currentBlock = { title, fields: new Map(), dates: [] };
    blocks.push(currentBlock);
    return currentBlock;
  };

  const SECTION_WORDS =
    /航班|机票|飞行|接送|租车|酒店|住宿|民宿|餐厅|餐|晚宴|酒吧|门票|景点|活动|演出|预约|订单/;
  const isSectionTitle = (line: string): boolean => {
    const stripped = stripListPrefix(line);
    if (!stripped || stripped.length > 22) return false;
    if (/[：:]/.test(stripped)) return false;
    if (extractDates(stripped).length > 0) return false;
    if (/确认$|预订$|预约$|详情$|信息$/.test(stripped)) {
      return SECTION_WORDS.test(stripped);
    }
    if (
      /restaurant|dining|reservation|dinner|lunch|brunch/i.test(stripped) &&
      !/[。，,]/.test(stripped)
    ) {
      return true;
    }
    return /^(航班|机票|接送|租车|酒店|住宿|民宿|餐厅|门票|景点|活动|演出|交通|订单)$/.test(
      stripped,
    );
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^【.*】$/.test(line)) continue;

    // 「1. 航班确认」这类编号分组标题只开新块，不生成节点
    if (isSectionTitle(line)) {
      openBlock(stripListPrefix(line));
      continue;
    }

    const kv = line.match(/^([^：:]{1,14})[：:]\s*(.+)$/);
    if (kv) {
      const key = kv[1].trim();
      const value = kv[2].trim();
      if (/^(确认号|订单号|电话|人数|备注|航班号|邮编|邮箱|联系人)$/i.test(key)) {
        continue;
      }
      const block = currentBlock ?? openBlock("");
      block.fields.set(key, value);
      const dates = extractDates(value);
      if (dates.length > 0) {
        block.dates.push(...dates);
        lastDate = dates[0];
      }
      continue;
    }

    if (/^[A-Z]{2}\s*[0-9]{5}$/.test(line)) continue;
    if (/^(USA|United States|美国|Washington|WA)$/i.test(line)) continue;

    const lineDates = extractDates(line);
    if (lineDates.length > 0 && line.length <= 24) {
      const block = currentBlock ?? openBlock("");
      block.dates.push(...lineDates);
      lastDate = lineDates[0];
      continue;
    }

    const block = currentBlock ?? openBlock("");
    if (!block.fields.has("名称")) block.fields.set("名称", cleanName(line));
  }

  // 每个块 → 一条完整节点：名称、地址、日期、时间全部合并
  const nodes: { node: ParsedNode; dayIndex: number }[] = [];
  const pick = (block: (typeof blocks)[number], keys: RegExp): string => {
    let found = "";
    block.fields.forEach((value, field) => {
      if (!found && keys.test(field)) found = value;
    });
    return found;
  };

  for (const block of blocks) {
    const arrival = pick(block, /^(到达|抵达|目的地|arrival)$/i);
    const departure = pick(block, /^(出发|起飞|返程|departure)$/i);
    const hotelName = pick(
      block,
      /^(酒店名称|酒店|入住酒店|民宿名称|hotel|hotel name)$/i,
    );
    const program = pick(
      block,
      /^(项目|景点|活动|名称|餐厅|餐厅名称|店名|restaurant|dining|reservation|dinner|lunch|brunch)$/i,
    );
    const address = pick(block, /^(地址|地点|位置|address)$/i);
    const timeText = pick(block, /^(时间|时段|营业时间|time)$/i);
    const stayText = pick(
      block,
      /^(入住日期|退房日期|日期|date)$/i,
    );

    let blockText = block.title;
    block.fields.forEach((value) => {
      blockText += ` ${value}`;
    });

    const isFlight =
      /航班|机票|飞行|接送/.test(block.title) || Boolean(arrival);
    const isHotel =
      /酒店|住宿|入住|民宿/.test(block.title) || Boolean(hotelName);
    // 门票/景点类不参与餐厅判定，避免「门票预约」被当成餐厅
    const ticketSignal = /门票|景点|演出/.test(blockText);
    const isDining =
      !isFlight &&
      !isHotel &&
      !ticketSignal &&
      /餐厅|订座|晚餐|午餐|早午餐|酒吧|预约|restaurant|dining|reservation|dinner|lunch|brunch/i.test(
        blockText,
      );
    const isTicket = !isFlight && !isHotel && !isDining && Boolean(program);

    let name = "";
    let category: ParsedCategory = "ATTRACTION";

    if (isFlight) {
      const target = (arrival.split(/->|→|=>|—|至/).pop() ?? arrival).trim();
      const code = target.match(/\b[A-Z]{3}\b/)?.[0] ?? "";
      const label = target
        .replace(/\b[A-Z]{3}\b/g, "")
        .replace(/\s{2,}/g, " ")
        .trim();
      if (!label) continue;
      name = code ? `抵达${label} (${code})` : `抵达${label}`;
      category = "TRANSPORT";
      const city = cityFromAirportLabel(target);
      if (city) destinationHint = city;
    } else if (isHotel && hotelName) {
      name = hotelName;
      category = "HOTEL";
    } else if (isDining && program) {
      name = program
        .replace(
          /^(?:餐厅|餐厅名称|店名|restaurant|dining|reservation)[：:\s]*/i,
          "",
        )
        .replace(/\s*(门票|预约)$/g, "")
        .trim();
      category = "RESTAURANT";
    } else if (program) {
      name = program.replace(/\s*(门票|预约)$/g, "").trim();
      category = isTicket ? "ATTRACTION" : classify(name);
    } else {
      // 只有分类标题、没有具体名称 → 不生成孤立节点
      continue;
    }
    if (!name || name.length < 2) continue;
    if (nodes.some((entry) => entry.node.name === name)) continue;

    const blockDates =
      block.dates.length > 0 ? block.dates : extractDates(stayText);
    const checkIn = blockDates[0] ?? lastDate ?? baseDate;
    const checkOut =
      isHotel && blockDates.length > 1
        ? blockDates[blockDates.length - 1]
        : null;

    const duration = defaultDurationFor(category, name);
    const range =
      timeText.match(TIME_RANGE) ||
      (isHotel ? null : stayText.match(TIME_RANGE));
    const hotelClock = isHotel
      ? extractHotelClock(`${stayText} ${timeText} ${blockText}`)
      : { checkIn: null, checkOut: null };
    const rangeStart = range ? `${pad(Number(range[1]))}:${range[2]}` : null;
    const rangeEnd = range ? `${pad(Number(range[3]))}:${range[4]}` : null;
    const plainTime = timeText.match(TIME_SINGLE);
    const staySingle = isHotel ? null : stayText.match(TIME_SINGLE);
    const startTime =
      rangeStart ??
      (isHotel ? hotelClock.checkIn : null) ??
      (plainTime ? `${pad(Number(plainTime[1]))}:${plainTime[2]}` : null) ??
      (staySingle ? `${pad(Number(staySingle[1]))}:${staySingle[2]}` : null);
    const endTime =
      rangeEnd ??
      (startTime ? hhmmOf(minutesOf(startTime) + duration) : null);

    const cityHint = resolveNodeCity(
      `${name} ${address}`,
      `${block.title} ${blockText}`,
    );
    if (isFlight) {
      // 航班块的出发 / 到达城市都在块内字段里：显式写「出发 → 到达」换城提示
      const flightTarget = (arrival.split(/->|→|=>|—|至/).pop() ?? arrival).trim();
      const fromCity = findCityMentions(departure)[0]?.city ?? null;
      const toCity =
        findCityMentions(flightTarget)[0]?.city ?? cityHint.city ?? null;
      cityHint.city = toCity ?? cityHint.city;
      cityHint.transitionNote =
        fromCity && toCity && fromCity !== toCity
          ? `${CITY_SWITCH_PREFIX}${fromCity} → ${toCity}`
          : null;
    }

    const reasonParts: string[] = [];
    if (isFlight) {
      const target = (arrival.split(/->|→|=>|—|至/).pop() ?? arrival).trim();
      reasonParts.push(
        `${departure ? `由 ${departure} 出发，` : ""}抵达 ${target}`,
      );
    }
    if (isHotel && checkIn) {
      reasonParts.push(
        checkOut
          ? `办理入住 · 退房日为 ${checkOut}（${hotelClock.checkOut ?? "12:00"}）`
          : `${checkIn} 入住`,
      );
    }
    if (startTime) {
      reasonParts.push(`${startTime}${endTime ? ` - ${endTime}` : ""}`);
    }

    nodes.push({
      node: {
        name,
        address,
        category,
        startTime,
        endTime,
        durationMinutes: duration,
        isLocked: true,
        reason: `已确认预订：${reasonParts.join("；") || block.title}`,
        lat: null,
        lng: null,
        city: cityHint.city,
        transitionNote: cityHint.transitionNote,
        role: isHotel ? "HOTEL_CHECKIN" : null,
      },
      dayIndex: dayIndexOf(checkIn),
    });

    if (isHotel && checkIn && checkOut) {
      const checkOutDayIndex = dayIndexOf(checkOut);
      hotelStays.push({
        name,
        address,
        city: cityHint.city,
        checkOut,
        checkOutTime: hotelClock.checkOut,
        checkOutDayIndex,
      });
      for (
        let day = dayIndexOf(checkIn) + 1;
        day <= checkOutDayIndex;
        day += 1
      ) {
        origins.push({ dayIndex: day, name, type: "HOTEL", startTime: "09:00" });
      }
    }
  }

  const dayMap = new Map<number, ParsedNode[]>();
  for (const entry of nodes) {
    const list = dayMap.get(entry.dayIndex) ?? [];
    list.push(entry.node);
    dayMap.set(entry.dayIndex, list);
  }

  // 跨天住宿双端关联：退房日顶部（或首个更晚节点前）补一条离店 / 寄存行李衔接，
  // 不再重复造「入住」节点；坐标沿用酒店地址，便于把酒店当作当天出发基准算路程。
  for (const stay of hotelStays) {
    const checkoutNodes = dayMap.get(stay.checkOutDayIndex);
    if (!checkoutNodes || checkoutNodes.length === 0) continue;
    if (checkoutNodes.some((node) => node.role === "HOTEL_CHECKOUT")) continue;
    const checkoutClock = stay.checkOutTime ?? "11:00";
    const checkoutNode: ParsedNode = {
      name: `${stay.name} · 退房寄存`,
      address: [stay.name, stay.address].filter(Boolean).join(" "),
      category: "HOTEL",
      startTime: checkoutClock,
      endTime: hhmmOf(minutesOf(checkoutClock) + 30),
      durationMinutes: 30,
      isLocked: true,
      reason: `退房日 ${checkoutClock} 办理退房 / 寄存行李后出发`,
      lat: null,
      lng: null,
      city: stay.city,
      transitionNote: null,
      role: "HOTEL_CHECKOUT",
    };
    const insertAt = checkoutNodes.findIndex(
      (existing) =>
        !existing.startTime ||
        minutesOf(existing.startTime) > minutesOf(checkoutClock),
    );
    if (insertAt < 0) checkoutNodes.push(checkoutNode);
    else checkoutNodes.splice(insertAt, 0, checkoutNode);
  }

  const days: ParsedDay[] = Array.from(dayMap.keys())
    .sort((a, b) => a - b)
    .map((dayIndex) => ({
      dayIndex,
      date: baseDate ? addDaysToISO(baseDate, dayIndex - 1) : null,
      nodes: dayMap.get(dayIndex) ?? [],
    }));

  // 原文给了时间的节点一律保留；只有缺时间的才按顺序补默认时段
  for (const day of days) {
    let cursor = 9 * 60 + 30;
    for (const node of day.nodes) {
      if (node.startTime) {
        const start = minutesOf(node.startTime);
        const end = node.endTime
          ? minutesOf(node.endTime)
          : start + node.durationMinutes;
        node.endTime = hhmmOf(end);
        node.durationMinutes = Math.max(15, end - start);
        cursor = Math.max(cursor, end + 15);
      } else {
        node.startTime = hhmmOf(cursor);
        node.endTime = hhmmOf(cursor + node.durationMinutes);
        cursor += node.durationMinutes + 15;
      }
    }
  }

  return { days, origins, destinationHint };
}

/* ===================== 规则 C：碎片备忘型（FRAGMENT_WISHLIST） ===================== */

/** 头部元数据行信号：清单 / 随手记 / 备忘 / 想玩 N 天 / 住 XX 附近 */
const FRAGMENT_HEADER_SIGNAL =
  /清单|随手记|备忘|备忘录|想玩|打算玩|计划玩|准备玩|住\s*.{0,30}?(?:附近|周边|一带)|玩\s*[0-9一二三四五六七八九十]{1,2}\s*(?:天|日)/;

/** 判断一行是否为碎片备忘的「头部元数据总括句」：只提取目的地/天数/住宿偏好，绝不解析为节点 */
function isFragmentHeaderLine(line: string, index: number): boolean {
  if (!line) return false;
  const endsWithColon = /[：:]\s*$/.test(line);
  const hasSignal = FRAGMENT_HEADER_SIGNAL.test(line);
  const looksLikeKv = /^[^：:\n]{1,14}[：:]/.test(line); // 「字段：值」键值行不是总括句
  if (endsWithColon && hasSignal && !looksLikeKv) return true;
  if (index === 0 && hasSignal) return true;
  return false;
}

const CN_NUM: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

function parseChineseOrArabic(token: string): number | null {
  if (/^[0-9]+$/.test(token)) return Number(token);
  if (token === "十") return 10;
  if (/^十[一二三四五六七八九]$/.test(token)) return 10 + CN_NUM[token[1]];
  if (/^[一二三四五六七八九]十$/.test(token)) return CN_NUM[token[0]] * 10;
  if (/^[一二三四五六七八九]十[一二三四五六七八九]$/.test(token))
    return CN_NUM[token[0]] * 10 + CN_NUM[token[2]];
  if (token.length === 1 && token in CN_NUM) return CN_NUM[token];
  return null;
}

/** 从头部元数据行提取：主目的地城市 / 计划天数 / 住宿区域偏好，并标记需跳过的行 */
function extractFragmentMeta(lines: string[]): {
  destination: string;
  dayCount: number | null;
  lodgingPreference: string;
  headerIndexes: Set<number>;
} {
  const headerIndexes = new Set<number>();
  const headerTexts: string[] = [];
  lines.forEach((line, index) => {
    if (isFragmentHeaderLine(line, index)) {
      headerIndexes.add(index);
      headerTexts.push(line);
    }
  });
  const headerBlob = headerTexts.join(" ");

  // 主目的地城市：已知城市词表优先，否则取头部首个 CJK 地名 token
  let destination = "";
  for (const city of LANDMARK_CITIES) {
    if (headerBlob.includes(city)) {
      destination = city;
      break;
    }
  }
  if (!destination) {
    const tokens = headerBlob
      .split(/[\s,，、·|｜/（()）]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const isNoise = (tok: string) =>
      /^(清单|随手记|备忘|备忘录|大概|大约|想玩|打算|计划|准备|玩|住|附近|周边|一带|天|日|游|行程|day|D)$/i.test(
        tok,
      ) || /^[0-9]+$/.test(tok);
    const cjk = tokens.find(
      (tok) => !isNoise(tok) && /^[\u4e00-\u9fa5]{2,6}$/.test(tok),
    );
    destination = cjk ?? "";
  }

  // 计划天数：「想玩 3 天」「5 日」
  let dayCount: number | null = null;
  const dayMatch = headerBlob.match(
    /([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*(?:天|日)/,
  );
  if (dayMatch) {
    const n = parseChineseOrArabic(dayMatch[1]);
    if (n) dayCount = Math.min(14, Math.max(1, n));
  }

  // 住宿区域偏好：「住 Ribeira 河边或 Bolhão 附近」
  let lodgingPreference = "";
  const lodgeMatch = headerBlob.match(
    /住\s*([^）)；;。\n]{2,30}?)\s*(?:附近|周边|一带)/,
  );
  if (lodgeMatch) lodgingPreference = `住 ${lodgeMatch[1].trim()} 附近`;

  return { destination, dayCount, lodgingPreference, headerIndexes };
}

/** 尾部泛化动作短语：从地点名末尾剥离，动作保留到 reason，提升地理编码命中率 */
const TRAILING_ACTION_PHRASE =
  /(?:(?:一|二|两|三|四|五|六|七|八|九|十|半|[0-9]{1,2})\s*日游|打卡|打卡一下|登高望远|看日落|看日出|看夜景|看海景|看河景|看城景|看风景|拍照|拍拍照|合影|参观|参观一下|俯瞰|眺望|散步|漫步|闲逛|随便逛|周边小巷随便逛|周边逛逛|逛一逛|逛逛|走走|转一转|游览|玩一玩|俯瞰[\u4e00-\u9fa5A-Za-z]{1,10}|眺望[\u4e00-\u9fa5A-Za-z]{1,10}|参观[\u4e00-\u9fa5A-Za-z]{1,8}|拍照[\u4e00-\u9fa5A-Za-z]{0,6}|打卡[\u4e00-\u9fa5A-Za-z]{0,6}|穿[\u4e00-\u9fa5A-Za-z]{1,8}|喂[\u4e00-\u9fa5A-Za-z]{1,8}|看[\u4e00-\u9fa5A-Za-z]{1,8}|拍[\u4e00-\u9fa5A-Za-z]{1,6}|逛[\u4e00-\u9fa5A-Za-z]{1,6}|喝[\u4e00-\u9fa5A-Za-z]{1,8}|吃[\u4e00-\u9fa5A-Za-z]{1,8}|品尝[\u4e00-\u9fa5A-Za-z]{1,8}|抵达|到达)$/;

/** 剥离地点末尾 / 中部的动作描述，返回干净地点名 + 被剥离的动作（写入 reason） */
function purifyPlaceName(raw: string): { name: string; reason: string } {
  let text = stripListPrefix(raw)
    .replace(/^[\s，,、。；;：:]+/, "")
    .replace(
      /^(?:去|前往|逛|参观|打卡|漫步|散步|走|到|在|路过|顺路|吃|喝|品尝|尝)+/,
      "",
    )
    .trim();
  let reason = "";
  // 多轮剥离尾部动作（覆盖「景福宫穿韩服拍照」→ 先剥「拍照」再剥「穿韩服」）
  for (let round = 0; round < 3; round += 1) {
    const match = text.match(TRAILING_ACTION_PHRASE);
    if (!match) break;
    const action = match[0];
    text = text
      .slice(0, text.length - action.length)
      .replace(/[\s，,、。；;：:]+$/, "")
      .trim();
    reason = reason ? `${action} ${reason}` : action;
  }
  // 中置动作裁剪：「明洞逛街买面膜和化妆品」→ 保留「明洞」，动作入 reason。
  // 动词不含「游」（避免切碎「X 日游」），尾部 X日游 已由 TRAILING_ACTION_PHRASE 整体剥离。
  const mid = text.match(
    /^(.{2,}?)(逛|喝|吃|品尝|穿|喂|看|拍|参观|俯瞰|眺望|打卡|拍照|游览|漫步|散步|登|望|泡)([\s\S]*)$/,
  );
  if (mid) {
    const prefix = mid[1].trim();
    const verb = mid[2];
    const post = mid[3];
    // 动词后紧跟店铺类名词（如「买手店」「咖啡馆」）时，视为地点名的一部分，不裁剪
    const tailAction = (verb + post).trim();
    if (
      prefix.length >= 2 &&
      !GENERIC_NOUN.test(prefix) &&
      tailAction &&
      !PLACE_AFTER_VERB.test(post.trim())
    ) {
      text = prefix;
      reason = reason ? `${tailAction} ${reason}` : tailAction;
    }
  }
  return { name: text, reason };
}

/** 餐饮信号词：碎片场景命中即倾向 RESTAURANT（不改动共享 6 类推断，避免影响攻略/预订） */
const FRAGMENT_FOOD_WORDS =
  /蛋挞|牛肉包|francesinha|紫菜包饭|包饭|部队锅|芒果糯米饭|糯米饭|热狗|香肠|鲨鱼肉|蛤蜊浓汤|蛤蜊|螃蟹|辣椒螃蟹|海鲜|海鲜饭|炒饭|拉面|拌面|牛排|汉堡|披萨|炸鸡|咖喱|乌冬|荞麦|寿喜烧|怀石|刺身|寿司|鳗鱼饭|章鱼烧|可丽饼|冰淇淋|刨冰|冰沙|咖啡|甜品|下午茶|早餐|午餐|晚餐|小吃|美食|料理|烧肉|烤肉|火锅|布丁|蛋糕|奶茶|果汁|啤酒|红酒|清酒|抹茶|饭|面|饺|tacos|tapas|paella|sushi|pasta|pizza|burger|steak|noodle/i;

/** 是否像食物：碎片餐饮词命中，或共享分类判为餐厅 */
function looksLikeFood(text: string): boolean {
  return FRAGMENT_FOOD_WORDS.test(text) || classify(text) === "RESTAURANT";
}

/** 动词后若紧跟店铺类名词（买手店/咖啡馆等），不视为动作裁剪，避免破坏地点名 */
const PLACE_AFTER_VERB = /^(手店|店|铺|馆|场|中心|广场)/;

/**
 * 复合动作拆解：单条清单项同时含「游览地点 + 饮食动作」时拆为两个连续节点。
 * 例：Ribeira 河岸散步吃葡式蛋挞和湿烤牛肉包 Francesinha
 *   → 景点「Ribeira 河岸」(reason 河岸散步) + 餐厅「葡式蛋挞 & 湿烤牛肉包 Francesinha（Ribeira 附近）」
 */
function trySplitCompound(rawLine: string): ParsedNode[] | null {
  const line = stripListPrefix(rawLine).trim();

  // 收集所有「吃 / 喝 / 品尝」位置，选择最佳拆点：
  // 优先「吃/品尝」且 after 像食物；其次任意 after 像食物；最后取首个动词。
  // 避免「宁曼路 喝咖啡吃芒果糯米饭」在「喝」处错拆成「咖啡吃芒果糯米饭」。
  const positions: { verb: string; index: number }[] = [];
  for (const verb of ["吃", "品尝", "喝"] as const) {
    let from = 0;
    let idx = line.indexOf(verb, from);
    while (idx !== -1) {
      positions.push({ verb, index: idx });
      from = idx + verb.length;
      idx = line.indexOf(verb, from);
    }
  }
  if (positions.length === 0) return null;
  positions.sort((a, b) => a.index - b.index);
  const afterOf = (p: { verb: string; index: number }) =>
    line.slice(p.index + p.verb.length).trim();
  const hasFoodAfter = (p: { verb: string; index: number }) =>
    afterOf(p).length >= 2 && looksLikeFood(afterOf(p));
  const eatFood = positions
    .filter((p) => p.verb !== "喝")
    .find(hasFoodAfter);
  const chosen = eatFood ?? positions.find(hasFoodAfter) ?? positions[0];
  const before = line.slice(0, chosen.index).trim();
  const after = afterOf(chosen);
  if (before.length < 2 || after.length < 2) return null;

  const sight = purifyPlaceName(before);
  if (!sight.name || sight.name.length < 2 || GENERIC_NOUN.test(sight.name))
    return null;
  if (!looksLikeFood(after)) return null;

  // 用提纯后的地点名分类，避免 before 里残留的「喝咖啡/吃…」把景点误判成餐厅
  const sightCategory = classify(sight.name);
  const sightNode: ParsedNode = {
    name: sight.name,
    address: "",
    category: sightCategory === "TRANSPORT" ? "ATTRACTION" : sightCategory,
    startTime: null,
    endTime: null,
    durationMinutes: defaultDurationFor(sightCategory, sight.name),
    isLocked: false,
    reason: before,
    lat: null,
    lng: null,
  };

  const dishParts = after
    .split(/(?:以及|和|与|及|、|\/)/)
    .map((part) => part.trim())
    .filter(Boolean);
  const dishName = dishParts.length > 1 ? dishParts.join(" & ") : after;
  const area =
    sight.name
      .replace(/(河岸|河边|河畔|附近|周边|一带|上层|顶层)$/, "")
      .trim() || sight.name;
  const diningNode: ParsedNode = {
    name: `${dishName}（${area} 附近）`,
    address: "",
    category: "RESTAURANT",
    startTime: null,
    endTime: null,
    durationMinutes: defaultDurationFor("RESTAURANT", dishName),
    isLocked: false,
    reason: line,
    lat: null,
    lng: null,
  };
  return [sightNode, diningNode];
}

/** 碎片场景单行 → 节点（0 / 1 / 2 个），全部默认 isLocked:false */
function parseFragmentLine(rawLine: string): ParsedNode[] {
  // 先去行首时刻 / 坐标 / 时段词，避免「10:」被 stripListPrefix 当编号吃掉、
  // 「晚上」残留进名称，同时把坐标落到 lat/lng、显式时长（如「3 小时」）识别出来。
  const coordMatch = rawLine.match(COORD);
  const explicitDuration = parseDurationMinutes(rawLine);
  const cleaned = rawLine
    .replace(TIME_RANGE, " ")
    .replace(TIME_SINGLE, " ")
    .replace(COORD, " ")
    .replace(/[（(]\s*[)）]/g, " ") // 坐标被抽走后残留的空括号，如「滨海湾花园 ( )」
    .replace(DURATION, " ") // 显式时长不残留进名称，如「冰川徒步 3 小时」→「冰川徒步」
    // 行首时段词：允许前面带列表符「- / •」，否则会被挡在名称里
    .replace(
      /^\s*[-–—•·*]?\s*(清晨|早上|早晨|上午|中午|午餐|午后|下午|傍晚|黄昏|晚上|夜晚|夜里|晚餐)\s*/,
      "",
    )
    .replace(/\s{2,}/g, " ")
    .trim();
  const line = stripListPrefix(cleaned).trim();
  if (!line || line.length < 2) return [];
  if (
    /^(?:交通|住宿|tips?|提示|备注|小贴士|费用|预算|注意|warning)\s*[:：]?$/i.test(
      line,
    )
  )
    return [];

  const compound = trySplitCompound(line);
  let nodes: ParsedNode[];
  if (compound) {
    nodes = compound;
  } else {
    const purified = purifyPlaceName(line);
    let name = purified.name;
    const reason = purified.reason || line;
    if (!name || name.length < 2 || GENERIC_NOUN.test(name)) name = line;

    const baseCategory = classify(line);
    const category: ParsedCategory =
      baseCategory === "ATTRACTION" && looksLikeFood(line)
        ? "RESTAURANT"
        : baseCategory;

    nodes = [
      {
        name,
        address: "",
        category,
        startTime: null,
        endTime: null,
        durationMinutes: explicitDuration || defaultDurationFor(category, name),
        isLocked: false,
        reason: reason === name ? "" : reason,
        lat: null,
        lng: null,
      },
    ];
  }

  // 坐标应用到该行产出的所有节点（复合拆分的两个节点共享同一坐标）
  if (coordMatch) {
    for (const node of nodes) {
      node.lat = Number(coordMatch[1]);
      node.lng = Number(coordMatch[2]);
    }
  }
  return nodes;
}

/** 碎片节点全天自然时段排布：10:00 / 12:00 / 14:30 / 16:30 / 19:00 …，超出部分顺延 */
const FRAGMENT_DAY_SLOTS = [10 * 60, 12 * 60, 14 * 60 + 30, 16 * 60 + 30, 19 * 60];

function assignFragmentDayTimes(nodes: ParsedNode[]): void {
  let cursor = 10 * 60;
  nodes.forEach((node, index) => {
    const slot = FRAGMENT_DAY_SLOTS[index] ?? cursor;
    const start = Math.max(slot, cursor);
    node.startTime = hhmmOf(start);
    node.endTime = hhmmOf(start + node.durationMinutes);
    cursor = start + node.durationMinutes + 30;
  });
}

/** 规则 C：碎片备忘型 —— 头部元数据只提取不拆节点，清单项提纯后均匀顺次分到各天 */
function parseFragmentWishlist(
  lines: string[],
  startDate: string | null,
  baseDestination: string,
): { days: ParsedDay[]; destination: string; notes: string[] } {
  const meta = extractFragmentMeta(lines);
  const notes: string[] = [];
  const destination = meta.destination || baseDestination;

  // 按行收集节点组：一条清单项可能拆出 1~2 个节点（如「广藏市场吃紫菜包饭」），
  // 这组节点必须落在同一天且相邻，不能被分天切块从中切开。
  const groups: ParsedNode[][] = [];
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    if (meta.headerIndexes.has(index)) return;
    const lineNodes = parseFragmentLine(line).filter((node) => {
      if (seen.has(node.name)) return false;
      seen.add(node.name);
      return true;
    });
    if (lineNodes.length > 0) groups.push(lineNodes);
  });

  const dayCount = meta.dayCount ?? 1;
  // 顺序均衡分配：把 groups 切成 dayCount 个连续块，尽量均衡且不拆组、不留天空天。
  // target = ceil(总节点数 / 天数)；当「当前块 + 下一组」超过 target 且后续还够填满各天，则断行；
  // 当剩余组数恰好等于剩余天数时强制断行，保证每天至少一组。
  const total = groups.reduce((sum, g) => sum + g.length, 0);
  const target = Math.max(1, Math.ceil(total / dayCount));
  const dayChunks: ParsedNode[][] = [];
  let current: ParsedNode[] = [];
  let currentWeight = 0;
  for (let gi = 0; gi < groups.length; gi += 1) {
    const g = groups[gi];
    const remainingGroups = groups.length - gi;
    const remainingDays = dayCount - dayChunks.length;
    const forceBreak = current.length > 0 && remainingGroups === remainingDays;
    const wantBreak =
      current.length > 0 &&
      currentWeight + g.length > target &&
      remainingGroups - 1 >= remainingDays - 1;
    if ((forceBreak || wantBreak) && dayChunks.length < dayCount - 1) {
      dayChunks.push(current);
      current = [];
      currentWeight = 0;
    }
    current.push(...g);
    currentWeight += g.length;
  }
  if (current.length > 0) dayChunks.push(current);
  while (dayChunks.length < dayCount) dayChunks.push([]);

  const days: ParsedDay[] = dayChunks.map((chunk, dayOffset) => {
    assignFragmentDayTimes(chunk);
    return {
      dayIndex: dayOffset + 1,
      date: startDate ? addDaysToISO(startDate, dayOffset) : null,
      nodes: chunk,
    };
  });

  if (days.length === 0) {
    days.push({ dayIndex: 1, date: startDate, nodes: [] });
  }

  if (meta.lodgingPreference) {
    notes.push(`住宿偏好：${meta.lodgingPreference}，可作为每日出发点参考。`);
  }
  notes.push(
    `识别为碎片备忘：未发现明确时间，已按 ${
      meta.dayCount ?? 1
    } 天顺次排布生成草稿，节点可自由拖拽调整。`,
  );
  return { days, destination, notes };
}

/**
 * 多城市 / 跨城分段：扫描各天节点里的城市，为节点与每天打上
 * city / transitionNote，供预览弹窗与工作台展示「城市切换 / 当日驻留」提示。
 * 返回全旅程涉及的城市（按出现顺序）。
 */
function applyCityContext(days: ParsedDay[], destination: string): string[] {
  const destinationCity = findCityMentions(destination)[0]?.city ?? null;

  // 1) 节点级城市：名称 / 地址优先，其次说明；跨城交通节点写切换提示
  for (const day of days) {
    for (const node of day.nodes) {
      const own = findCityMentions(`${node.name} ${node.address}`).map(
        (entry) => entry.city,
      );
      // 说明里的城市只用于补全归属，不据此推断换城方向（说明常含出发地）
      const mentions =
        own.length > 0
          ? own
          : findCityMentions(node.reason).map((entry) => entry.city);
      if (mentions.length === 0) continue;
      const from = mentions[0];
      const to = mentions[mentions.length - 1];
      if (node.category === "TRANSPORT" && from !== to) {
        // 飞机：节点落在到达城市（落地后从机场出发）；
        // 高铁 / 火车 / 巴士等地面交通：节点落在出发城市（当天从这里乘车出发），
        // 否则「罗马 → 米兰」会被放到米兰，导致当天罗马的行程被排到火车之后。
        const isAir = /航班|机票|飞机|登机|机场|flight|air/i.test(node.name);
        node.city = node.city ?? (isAir ? to : from);
        node.transitionNote =
          node.transitionNote ?? `${CITY_SWITCH_PREFIX}${from} → ${to}`;
        continue;
      }
      node.city = node.city ?? to;
    }
  }

  const known = new Set<string>();
  if (destinationCity) known.add(destinationCity);
  for (const day of days) {
    for (const node of day.nodes) {
      if (node.city) known.add(node.city);
    }
  }
  const multiCity = known.size > 1;

  let prevCity = destinationCity;
  for (const day of days) {
    const dayCity =
      majorityCity(day.nodes.map((node) => node.city ?? null)) ?? prevCity;
    if (dayCity) {
      // 没写城市的节点继承当天归属城市，保证地理编码与展示都有上下文
      for (const node of day.nodes) node.city = node.city ?? dayCity;
    }
    const intraDaySwitch =
      [...day.nodes].reverse().find((node) => node.transitionNote)
        ?.transitionNote ?? null;
    if (multiCity) {
      day.city = dayCity;
      day.transitionNote = dayCityNote({
        city: dayCity,
        prevCity,
        intraDaySwitch,
        multiCity,
      });
      // 换城当天没有明确出发城市的交通节点，用前一天城市补全切换提示
      if (prevCity && dayCity && dayCity !== prevCity) {
        for (const node of day.nodes) {
          if (
            !node.transitionNote &&
            node.category === "TRANSPORT" &&
            node.city === dayCity
          ) {
            node.transitionNote = `${CITY_SWITCH_PREFIX}${prevCity} → ${dayCity}`;
          }
        }
      }
    }
    if (dayCity) prevCity = dayCity;
  }
  return Array.from(known);
}

/** 本地规则解析：无 LLM Key 时的兜底路径 */
export function parseTripTextByRules(
  raw: string,
  forcedType?: ParsedTextType,
): ParsedTrip {
  const text = raw.replace(/\r\n?/g, "\n").trim();
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const notes: string[] = [];
  const textType = forcedType ?? detectTextType(text, lines);
  let destination = guessDestination(text, lines);

  // 收集日期（完整日期优先取年份，缺年份的「5月9日」用同一年补全）
  const dates: string[] = [];
  for (const match of Array.from(text.matchAll(FULL_DATE))) {
    dates.push(toISODate(Number(match[1]), Number(match[2]), Number(match[3])));
  }
  const fallbackYear = dates.length
    ? Number(dates[0].slice(0, 4))
    : new Date().getFullYear();
  for (const match of Array.from(text.matchAll(SHORT_DATE))) {
    dates.push(
      toISODate(fallbackYear, Number(match[1]), Number(match[2])),
    );
  }
  const uniqueDates = Array.from(new Set(dates)).sort();
  const startDate = uniqueDates[0] ?? null;
  const endDate =
    uniqueDates.length > 1 ? uniqueDates[uniqueDates.length - 1] : startDate;

  // 按天分组（攻略 / 游记型）
  const hasDayHeaders = lines.some(
    (line) =>
      DAY_HEADER_EN.test(line) ||
      DAY_HEADER_CN.test(line) ||
      (DATE_HEADER.test(line) && line.length <= 24),
  );

  const days: ParsedDay[] = [];
  const dailyOrigins: ParsedOrigin[] = [];

  if (textType === "BOOKING_CONFIRMATION") {
    // 规则 A：预订确认型 —— 按明确日期映射 dayIndex，跨天住宿自动生成出发点
    const booking = parseBookingConfirmation(lines, startDate);
    days.push(...booking.days);
    dailyOrigins.push(...booking.origins);
    if (booking.destinationHint) destination = booking.destinationHint;
    notes.push(
      "识别为预订确认单：按订单日期归入对应天，节点默认锚点锁定。",
    );
  } else if (textType === "FRAGMENT_WISHLIST") {
    // 规则 C：碎片备忘型 —— 头部元数据只提取不拆节点，清单项提纯后均匀顺次分到各天
    const fragment = parseFragmentWishlist(lines, startDate, destination);
    days.push(...fragment.days);
    if (fragment.destination) destination = fragment.destination;
    notes.push(...fragment.notes);
  } else {
    const headerYear = startDate
      ? Number(startDate.slice(0, 4))
      : new Date().getFullYear();
    const groups: { date: string | null; lines: string[] }[] = [];
    // 同一天常被写成多行（Day1 10:00 A / Day1 14:00 B），按天序号合并到同一组
    const groupByDayIndex = new Map<number, number>();
    for (const line of lines) {
      const dayHeader =
        line.match(DAY_HEADER_EN) ?? line.match(DAY_HEADER_CN) ?? null;
      const dateHeader = dayHeader ? null : line.match(DATE_HEADER);
      const inlineDate = line.match(
        /([0-9]{4})[-/.年]([0-9]{1,2})[-/.月]([0-9]{1,2})/,
      );
      const inlineShortDate = line.match(
        /([0-9]{1,2})\s*月\s*([0-9]{1,2})\s*日/,
      );

      if (dayHeader || (dateHeader && line.length <= 24)) {
        const date = inlineDate
          ? toISODate(
              Number(inlineDate[1]),
              Number(inlineDate[2]),
              Number(inlineDate[3]),
            )
          : inlineShortDate
            ? toISODate(
                headerYear,
                Number(inlineShortDate[1]),
                Number(inlineShortDate[2]),
              )
            : dateHeader
              ? toISODate(
                  headerYear,
                  Number(dateHeader[1]),
                  Number(dateHeader[2]),
                )
              : null;
        // 「D1 上午逛丽池公园……」：标题后面的正文属于当天内容，不能整行丢掉
        const consumed = dayHeader?.[0] ?? dateHeader?.[0] ?? "";
        const remainder = line
          .slice(consumed.length)
          .replace(/^[\s：:·|｜\-—、]+/, "")
          .trim();
        // 「Day 1 3月11日」标题后面只剩日期时不算节点
        const dateOnly =
          Boolean(remainder) &&
          /^(?:[0-9]{4}\s*[年./-]\s*)?[0-9]{1,2}\s*[月./-]\s*[0-9]{1,2}\s*日?$/.test(
            remainder,
          );

        const dayIndex = dayHeader
          ? parseChineseOrArabic(dayHeader[1])
          : null;
        const existing =
          dayIndex !== null ? groupByDayIndex.get(dayIndex) : undefined;

        let targetIndex: number;
        if (existing !== undefined) {
          targetIndex = existing;
          if (date && !groups[targetIndex].date) {
            groups[targetIndex].date = date;
          }
        } else {
          groups.push({ date, lines: [] });
          targetIndex = groups.length - 1;
          if (dayIndex !== null) groupByDayIndex.set(dayIndex, targetIndex);
        }

        if (remainder && !dateOnly) {
          groups[targetIndex].lines.push(remainder);
        }
        continue;
      }
      if (groups.length === 0) {
        // 有分天结构时，首个 Day 之前的标题/元信息不当作节点
        if (hasDayHeaders) continue;
        groups.push({ date: startDate, lines: [] });
      }
      groups[groups.length - 1].lines.push(line);
    }

    groups.forEach((group, index) => {
      const nodes = parseNodesFromLines(group.lines, 9 * 60 + 30);
      if (nodes.length === 0) return;
      days.push({
        dayIndex: index + 1,
        date: group.date ?? (startDate ? addDaysToISO(startDate, index) : null),
        nodes,
      });
    });

    // 规则 B：攻略型默认可调整；演出/航班/已预约/门票场次才锁定
    for (const day of days) {
      for (const node of day.nodes) {
        const text = `${node.name}${node.address}${node.reason}`;
        node.isLocked =
          node.category === "SHOW" ||
          GUIDE_LOCK_KEYWORDS.test(text) ||
          (node.category === "TRANSPORT" &&
            /航班|机票|车次|高铁|火车|接送|轮渡/.test(text)) ||
          (node.category === "ATTRACTION" &&
            /门票|场次|演出票|预约/.test(text)) ||
          (node.category === "RESTAURANT" && /订座|已预约|已预订/.test(text)) ||
          (node.category === "HOTEL" && /入住|退房|check/i.test(text));
      }
    }

    // 没识别到任何分天结构：按每 4 个节点切一天
    if (days.length === 0) {
      const nodes = parseNodesFromLines(lines, 9 * 60 + 30);
      for (let index = 0; index < nodes.length; index += 4) {
        const chunk = nodes.slice(index, index + 4);
        if (chunk.length === 0) continue;
        days.push({
          dayIndex: days.length + 1,
          date: startDate ? addDaysToISO(startDate, days.length) : null,
          nodes: chunk,
        });
      }
    }
  }

  days.forEach((day, index) => {
    day.dayIndex = index + 1;
  });

  // 多城市识别：节点 / 每日城市归属 + 城市切换提示
  const cities = applyCityContext(days, destination);
  if (cities.length > 1) {
    notes.push(
      `识别到多城市行程：${cities.join(" → ")}，已按城市标注每日归属与换城衔接。`,
    );
  }

  const totalNodes = days.reduce((sum, day) => sum + day.nodes.length, 0);
  if (totalNodes === 0) notes.push("没有识别到可用节点，请检查文本格式或手动补充。");
  if (!startDate) notes.push("未识别到出行日期，默认从明天开始，可在预览中核对。");

  const firstLine = lines[0] ?? "";
  const firstIsDay =
    DAY_HEADER_EN.test(firstLine) ||
    DAY_HEADER_CN.test(firstLine) ||
    DATE_HEADER.test(firstLine);
  const titleCandidate =
    !firstIsDay &&
    !/^【.*】$/.test(firstLine) &&
    !isFragmentHeaderLine(firstLine, 0) &&
    firstLine.length >= 4 &&
    firstLine.length <= 42 &&
    !TIME_SINGLE.test(firstLine)
      ? firstLine
          .replace(/[（(][^）)]*[）)]/g, " ")
          .replace(/\b20[0-9]{2}\s*[-–—~至到].*$/, "")
          .replace(/\s{2,}/g, " ")
          .trim()
      : "";

  const transportPreference: ParsedTrip["transportPreference"] =
    /自驾|租车|包车|打车/.test(text)
      ? "TAXI"
      : /步行|citywalk|徒步/i.test(text)
        ? "WALK"
        : "TRANSIT";

  const daySpan =
    startDate && endDate
      ? Math.round(
          (Date.parse(`${endDate}T00:00:00Z`) -
            Date.parse(`${startDate}T00:00:00Z`)) /
            86_400_000,
        ) + 1
      : Math.max(days.length, 1);

  return {
    title:
      titleCandidate ||
      `${destination || "我的"} ${Math.max(daySpan, 1)} 日行程`,
    destination,
    startDate,
    endDate,
    transportPreference,
    days,
    engine: "rules",
    textType,
    dailyOrigins,
    notes,
    cities,
  };
}

function addDaysToISO(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function asTime(value: unknown): string | null {
  const text = asString(value);
  const match = text.match(TIME_SINGLE);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

/** 校验并归一化 LLM / 前端回传的结构化结果 */
export function normalizeParsedTrip(raw: unknown): ParsedTrip | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const rawDays = Array.isArray(source.days) ? source.days : [];
  const days: ParsedDay[] = [];

  rawDays.forEach((entry, index) => {
    if (!entry || typeof entry !== "object") return;
    const day = entry as Record<string, unknown>;
    const rawNodes = Array.isArray(day.nodes) ? day.nodes : [];
    const nodes: ParsedNode[] = [];

    rawNodes.forEach((nodeEntry) => {
      if (!nodeEntry || typeof nodeEntry !== "object") return;
      const node = nodeEntry as Record<string, unknown>;
      const name = asString(node.name);
      if (!name) return;
      const category = asString(node.category).toUpperCase();
      const startTime = asTime(node.startTime);
      const endTime = asTime(node.endTime);
      const duration = Number(node.durationMinutes);
      // 注意：Number(null) === 0，必须区分「没给坐标」和「坐标恰好是 0」
      const lat = typeof node.lat === "number" ? node.lat : null;
      const lng = typeof node.lng === "number" ? node.lng : null;
      const role = asString(node.role).toUpperCase();

      nodes.push({
        name,
        address: asString(node.address),
        category:
          normalizeCategory(category) ?? classify(name),
        startTime,
        endTime,
        durationMinutes:
          Number.isFinite(duration) && duration > 0
            ? Math.round(duration)
            : startTime && endTime
              ? Math.max(15, minutesOf(endTime) - minutesOf(startTime))
              : 60,
        isLocked: Boolean(node.isLocked),
        reason: asString(node.reason),
        lat:
          lat !== null && Number.isFinite(lat) && Math.abs(lat) <= 90
            ? lat
            : null,
        lng:
          lng !== null && Number.isFinite(lng) && Math.abs(lng) <= 180
            ? lng
            : null,
        city: asString(node.city) || null,
        transitionNote: asString(node.transitionNote) || null,
        role:
          role === "HOTEL_CHECKIN" || role === "HOTEL_CHECKOUT"
            ? (role as ParsedNodeRole)
            : null,
      });
    });

    if (nodes.length === 0) return;
    days.push({
      dayIndex: index + 1,
      date: /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(asString(day.date))
        ? asString(day.date)
        : null,
      nodes,
      city: asString(day.city) || null,
      transitionNote: asString(day.transitionNote) || null,
    });
  });

  if (days.length === 0) return null;

  // 城市上下文归一化：LLM 未回传城市时同样补出节点 / 每日城市归属与换城提示
  const cities = applyCityContext(days, asString(source.destination));

  const transport = asString(source.transportPreference).toUpperCase();
  const rawType = asString(source.textType).toUpperCase();
  const textType: ParsedTextType = (
    ["BOOKING_CONFIRMATION", "ITINERARY_GUIDE", "FRAGMENT_WISHLIST"] as const
  ).includes(rawType as ParsedTextType)
    ? (rawType as ParsedTextType)
    : "ITINERARY_GUIDE";
  const rawOrigins = Array.isArray(source.dailyOrigins)
    ? source.dailyOrigins
    : [];
  const dailyOrigins: ParsedOrigin[] = [];
  for (const entry of rawOrigins) {
    if (!entry || typeof entry !== "object") continue;
    const origin = entry as Record<string, unknown>;
    const dayIndex = Number(origin.dayIndex);
    const name = asString(origin.name);
    if (!Number.isFinite(dayIndex) || dayIndex < 1 || !name) continue;
    const type = asString(origin.type).toUpperCase();
    dailyOrigins.push({
      dayIndex: Math.round(dayIndex),
      name,
      type: (["HOTEL", "AIRPORT", "CUSTOM"] as const).includes(
        type as ParsedOrigin["type"],
      )
        ? (type as ParsedOrigin["type"])
        : "HOTEL",
      startTime: asTime(origin.startTime) || "09:00",
    });
  }

  return {
    title: asString(source.title),
    destination: asString(source.destination),
    startDate: /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(asString(source.startDate))
      ? asString(source.startDate)
      : null,
    endDate: /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(asString(source.endDate))
      ? asString(source.endDate)
      : null,
    transportPreference: (["TRANSIT", "WALK", "TAXI"] as const).includes(
      transport as "TRANSIT",
    )
      ? (transport as ParsedTrip["transportPreference"])
      : "TRANSIT",
    days,
    engine: source.engine === "llm" ? "llm" : "rules",
    textType,
    dailyOrigins,
    notes: Array.isArray(source.notes)
      ? source.notes.filter((note): note is string => typeof note === "string")
      : [],
    cities,
  };
}

const SYSTEM_PROMPT = `你是旅行行程结构化助手。请把用户粘贴的攻略/行程单解析为严格 JSON，不要输出任何解释文字。
JSON 结构：
{
  "title": "旅程标题，可自动命名",
  "destination": "城市或国家（中文优先）",
  "startDate": "YYYY-MM-DD 或 null",
  "endDate": "YYYY-MM-DD 或 null",
  "transportPreference": "TRANSIT | WALK | TAXI",
  "days": [
    {
      "dayIndex": 1,
      "date": "YYYY-MM-DD 或 null",
      "nodes": [
        {
          "name": "地点名称",
          "address": "地址或空字符串",
          "category": "ATTRACTION | RESTAURANT | SHOPPING | SHOW | HOTEL | TRANSPORT",
          "startTime": "HH:mm 或 null",
          "endTime": "HH:mm 或 null",
          "durationMinutes": 90,
          "isLocked": false,
          "reason": "一句话说明为什么这样安排",
          "city": "该节点所在城市，未知填 null",
          "role": "HOTEL_CHECKIN | HOTEL_CHECKOUT | null"
        }
      ]
    }
  ]
}
规则：
1. 航班、酒店入住/退房、预约餐厅、门票演出等时间强约束项 isLocked=true，其余为 false。
2. 保留原文的当地时间，不要做时区换算；没有具体时间就填 null。
3. 不要编造原文没有的地点；不确定的信息留空。
4. 多城市行程请为每个节点填写 city；跨城交通节点把 city 写为到达城市。
5. 跨天住宿只在入住日生成 HOTEL 节点（role=HOTEL_CHECKIN），退房日如已有行程再补一条 role=HOTEL_CHECKOUT 的退房/寄存行李衔接，不要重复生成入住节点。
6. 只输出 JSON 对象本身。`;

async function parseWithLlm(text: string): Promise<ParsedTrip | null> {
  const apiKey =
    process.env.LLM_API_KEY ??
    process.env.DEEPSEEK_API_KEY ??
    process.env.OPENAI_API_KEY ??
    "";
  if (!apiKey.trim()) return null;

  const baseUrl = (
    process.env.LLM_BASE_URL ??
    (process.env.OPENAI_API_KEY && !process.env.DEEPSEEK_API_KEY
      ? "https://api.openai.com/v1"
      : "https://api.deepseek.com/v1")
  ).replace(/\/$/, "");
  const model = process.env.LLM_MODEL ?? "deepseek-chat";

  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: text.slice(0, 12_000) },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = json.choices?.[0]?.message?.content ?? "";
    const start = content.indexOf("{");
    const end = content.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const parsed = normalizeParsedTrip(JSON.parse(content.slice(start, end + 1)));
    if (!parsed) return null;
    return { ...parsed, engine: "llm" };
  } catch {
    return null;
  }
}

/** 主入口：分类 → 预订确认单走规则、其余优先 LLM，失败自动降级为规则解析 */
export async function parseTripText(
  text: string,
  forcedType?: ParsedTextType,
): Promise<ParsedTrip> {
  const trimmed = text.trim();
  if (!trimmed) {
    return {
      title: "",
      destination: "",
      startDate: null,
      endDate: null,
      transportPreference: "TRANSIT",
      days: [],
      engine: "rules",
      textType: forcedType ?? "ITINERARY_GUIDE",
      dailyOrigins: [],
      notes: ["请先粘贴行程文本"],
      cities: [],
    };
  }

  const lines = trimmed
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const textType = forcedType ?? detectTextType(trimmed, lines);

  // 预订确认单结构性强，规则解析比 LLM 更稳定，直接走规则
  if (textType !== "BOOKING_CONFIRMATION") {
    const llm = await parseWithLlm(trimmed);
    if (llm && llm.days.length > 0) {
      return { ...llm, textType, dailyOrigins: [] };
    }
  }

  const rules = parseTripTextByRules(trimmed, textType);
  const hasKey = Boolean(
    (process.env.LLM_API_KEY ??
      process.env.DEEPSEEK_API_KEY ??
      process.env.OPENAI_API_KEY ??
      "").trim(),
  );
  if (hasKey && rules.days.length > 0 && textType !== "BOOKING_CONFIRMATION") {
    rules.notes = ["LLM 调用失败，已使用本地规则解析，请核对结果。", ...rules.notes];
  } else if (!hasKey) {
    rules.notes = ["未配置 LLM Key，已使用本地规则解析，请核对结果。", ...rules.notes];
  }
  return rules;
}
