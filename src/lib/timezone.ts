/**
 * 目的地时区解析 + 「当地墙面时钟 ↔ UTC 瞬时」换算。
 *
 * 约定：数据库里的 DateTime 一律存真实 UTC 瞬时；
 * 行程的「第几天 / 几点」全部按 **目的地时区** 解释与展示。
 * 零外部依赖，仅使用 Intl.DateTimeFormat 的 IANA 时区能力（Node 与浏览器一致）。
 */

/** 无法识别目的地时沿用的默认时区（兼容历史首尔数据） */
export const DEFAULT_TIMEZONE = "Asia/Seoul";

const DAY_MS = 24 * 60 * 60 * 1000;

const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

/** 城市 → IANA 时区（键统一小写；中英文都收） */
const CITY_TZ: Record<string, string> = {
  // 东亚
  首尔: "Asia/Seoul",
  서울: "Asia/Seoul",
  seoul: "Asia/Seoul",
  釜山: "Asia/Seoul",
  busan: "Asia/Seoul",
  济州: "Asia/Seoul",
  济州岛: "Asia/Seoul",
  jeju: "Asia/Seoul",
  东京: "Asia/Tokyo",
  東京: "Asia/Tokyo",
  tokyo: "Asia/Tokyo",
  大阪: "Asia/Tokyo",
  osaka: "Asia/Tokyo",
  京都: "Asia/Tokyo",
  kyoto: "Asia/Tokyo",
  札幌: "Asia/Tokyo",
  sapporo: "Asia/Tokyo",
  冲绳: "Asia/Tokyo",
  那霸: "Asia/Tokyo",
  okinawa: "Asia/Tokyo",
  福冈: "Asia/Tokyo",
  fukuoka: "Asia/Tokyo",
  名古屋: "Asia/Tokyo",
  nagoya: "Asia/Tokyo",
  北京: "Asia/Shanghai",
  beijing: "Asia/Shanghai",
  上海: "Asia/Shanghai",
  shanghai: "Asia/Shanghai",
  成都: "Asia/Shanghai",
  chengdu: "Asia/Shanghai",
  杭州: "Asia/Shanghai",
  hangzhou: "Asia/Shanghai",
  西安: "Asia/Shanghai",
  "xi'an": "Asia/Shanghai",
  xian: "Asia/Shanghai",
  重庆: "Asia/Shanghai",
  chongqing: "Asia/Shanghai",
  广州: "Asia/Shanghai",
  guangzhou: "Asia/Shanghai",
  深圳: "Asia/Shanghai",
  shenzhen: "Asia/Shanghai",
  香港: "Asia/Hong_Kong",
  "hong kong": "Asia/Hong_Kong",
  澳门: "Asia/Macau",
  macau: "Asia/Macau",
  macao: "Asia/Macau",
  台北: "Asia/Taipei",
  臺北: "Asia/Taipei",
  taipei: "Asia/Taipei",
  高雄: "Asia/Taipei",
  kaohsiung: "Asia/Taipei",
  新加坡: "Asia/Singapore",
  singapore: "Asia/Singapore",
  曼谷: "Asia/Bangkok",
  bangkok: "Asia/Bangkok",
  清迈: "Asia/Bangkok",
  "chiang mai": "Asia/Bangkok",
  普吉: "Asia/Bangkok",
  phuket: "Asia/Bangkok",
  吉隆坡: "Asia/Kuala_Lumpur",
  "kuala lumpur": "Asia/Kuala_Lumpur",
  雅加达: "Asia/Jakarta",
  jakarta: "Asia/Jakarta",
  巴厘岛: "Asia/Makassar",
  登巴萨: "Asia/Makassar",
  bali: "Asia/Makassar",
  denpasar: "Asia/Makassar",
  马尼拉: "Asia/Manila",
  manila: "Asia/Manila",
  河内: "Asia/Ho_Chi_Minh",
  hanoi: "Asia/Ho_Chi_Minh",
  胡志明市: "Asia/Ho_Chi_Minh",
  西贡: "Asia/Ho_Chi_Minh",
  "ho chi minh": "Asia/Ho_Chi_Minh",
  金边: "Asia/Phnom_Penh",
  "phnom penh": "Asia/Phnom_Penh",
  仰光: "Asia/Yangon",
  yangon: "Asia/Yangon",
  加德满都: "Asia/Kathmandu",
  kathmandu: "Asia/Kathmandu",
  新德里: "Asia/Kolkata",
  德里: "Asia/Kolkata",
  delhi: "Asia/Kolkata",
  孟买: "Asia/Kolkata",
  mumbai: "Asia/Kolkata",
  科伦坡: "Asia/Colombo",
  colombo: "Asia/Colombo",
  马累: "Indian/Maldives",
  male: "Indian/Maldives",
  乌兰巴托: "Asia/Ulaanbaatar",
  "ulaanbaatar": "Asia/Ulaanbaatar",
  // 中东 / 非洲
  迪拜: "Asia/Dubai",
  dubai: "Asia/Dubai",
  阿布扎比: "Asia/Dubai",
  "abu dhabi": "Asia/Dubai",
  多哈: "Asia/Qatar",
  doha: "Asia/Qatar",
  利雅得: "Asia/Riyadh",
  riyadh: "Asia/Riyadh",
  特拉维夫: "Asia/Jerusalem",
  "tel aviv": "Asia/Jerusalem",
  耶路撒冷: "Asia/Jerusalem",
  jerusalem: "Asia/Jerusalem",
  安曼: "Asia/Amman",
  amman: "Asia/Amman",
  贝鲁特: "Asia/Beirut",
  beirut: "Asia/Beirut",
  伊斯坦布尔: "Europe/Istanbul",
  istanbul: "Europe/Istanbul",
  "İstanbul": "Europe/Istanbul",
  卡帕多奇亚: "Europe/Istanbul",
  cappadocia: "Europe/Istanbul",
  开罗: "Africa/Cairo",
  cairo: "Africa/Cairo",
  卢克索: "Africa/Cairo",
  luxor: "Africa/Cairo",
  卡萨布兰卡: "Africa/Casablanca",
  casablanca: "Africa/Casablanca",
  马拉喀什: "Africa/Casablanca",
  marrakech: "Africa/Casablanca",
  突尼斯: "Africa/Tunis",
  tunis: "Africa/Tunis",
  内罗毕: "Africa/Nairobi",
  nairobi: "Africa/Nairobi",
  开普敦: "Africa/Johannesburg",
  "cape town": "Africa/Johannesburg",
  约翰内斯堡: "Africa/Johannesburg",
  johannesburg: "Africa/Johannesburg",
  // 欧洲
  巴黎: "Europe/Paris",
  paris: "Europe/Paris",
  尼斯: "Europe/Paris",
  nice: "Europe/Paris",
  马赛: "Europe/Paris",
  marseille: "Europe/Paris",
  伦敦: "Europe/London",
  london: "Europe/London",
  爱丁堡: "Europe/London",
  edinburgh: "Europe/London",
  曼彻斯特: "Europe/London",
  manchester: "Europe/London",
  都柏林: "Europe/Dublin",
  dublin: "Europe/Dublin",
  马德里: "Europe/Madrid",
  madrid: "Europe/Madrid",
  巴塞罗那: "Europe/Madrid",
  barcelona: "Europe/Madrid",
  塞维利亚: "Europe/Madrid",
  seville: "Europe/Madrid",
  格拉纳达: "Europe/Madrid",
  granada: "Europe/Madrid",
  瓦伦西亚: "Europe/Madrid",
  valencia: "Europe/Madrid",
  里斯本: "Europe/Lisbon",
  lisbon: "Europe/Lisbon",
  波尔图: "Europe/Lisbon",
  porto: "Europe/Lisbon",
  罗马: "Europe/Rome",
  rome: "Europe/Rome",
  roma: "Europe/Rome",
  米兰: "Europe/Rome",
  milan: "Europe/Rome",
  milano: "Europe/Rome",
  威尼斯: "Europe/Rome",
  venice: "Europe/Rome",
  venezia: "Europe/Rome",
  佛罗伦萨: "Europe/Rome",
  florence: "Europe/Rome",
  那不勒斯: "Europe/Rome",
  naples: "Europe/Rome",
  柏林: "Europe/Berlin",
  berlin: "Europe/Berlin",
  慕尼黑: "Europe/Berlin",
  munich: "Europe/Berlin",
  法兰克福: "Europe/Berlin",
  frankfurt: "Europe/Berlin",
  汉堡: "Europe/Berlin",
  hamburg: "Europe/Berlin",
  阿姆斯特丹: "Europe/Amsterdam",
  amsterdam: "Europe/Amsterdam",
  鹿特丹: "Europe/Amsterdam",
  rotterdam: "Europe/Amsterdam",
  布鲁塞尔: "Europe/Brussels",
  brussels: "Europe/Brussels",
  苏黎世: "Europe/Zurich",
  zurich: "Europe/Zurich",
  日内瓦: "Europe/Zurich",
  geneva: "Europe/Zurich",
  维也纳: "Europe/Vienna",
  vienna: "Europe/Vienna",
  萨尔茨堡: "Europe/Vienna",
  salzburg: "Europe/Vienna",
  布拉格: "Europe/Prague",
  prague: "Europe/Prague",
  praha: "Europe/Prague",
  布达佩斯: "Europe/Budapest",
  budapest: "Europe/Budapest",
  华沙: "Europe/Warsaw",
  warsaw: "Europe/Warsaw",
  克拉科夫: "Europe/Warsaw",
  krakow: "Europe/Warsaw",
  雅典: "Europe/Athens",
  athens: "Europe/Athens",
  圣托里尼: "Europe/Athens",
  santorini: "Europe/Athens",
  萨格勒布: "Europe/Zagreb",
  zagreb: "Europe/Zagreb",
  杜布罗夫尼克: "Europe/Zagreb",
  dubrovnik: "Europe/Zagreb",
  卢布尔雅那: "Europe/Ljubljana",
  ljubljana: "Europe/Ljubljana",
  布拉迪斯拉发: "Europe/Bratislava",
  bratislava: "Europe/Bratislava",
  布加勒斯特: "Europe/Bucharest",
  bucharest: "Europe/Bucharest",
  索菲亚: "Europe/Sofia",
  sofia: "Europe/Sofia",
  贝尔格莱德: "Europe/Belgrade",
  belgrade: "Europe/Belgrade",
  基辅: "Europe/Kyiv",
  kyiv: "Europe/Kyiv",
  kiev: "Europe/Kyiv",
  莫斯科: "Europe/Moscow",
  moscow: "Europe/Moscow",
  圣彼得堡: "Europe/Moscow",
  "saint petersburg": "Europe/Moscow",
  "st petersburg": "Europe/Moscow",
  哥本哈根: "Europe/Copenhagen",
  copenhagen: "Europe/Copenhagen",
  斯德哥尔摩: "Europe/Stockholm",
  stockholm: "Europe/Stockholm",
  奥斯陆: "Europe/Oslo",
  oslo: "Europe/Oslo",
  卑尔根: "Europe/Oslo",
  bergen: "Europe/Oslo",
  赫尔辛基: "Europe/Helsinki",
  helsinki: "Europe/Helsinki",
  雷克雅未克: "Atlantic/Reykjavik",
  reykjavik: "Atlantic/Reykjavik",
  "reykjavík": "Atlantic/Reykjavik",
  塔林: "Europe/Tallinn",
  tallinn: "Europe/Tallinn",
  里加: "Europe/Riga",
  riga: "Europe/Riga",
  维尔纽斯: "Europe/Vilnius",
  vilnius: "Europe/Vilnius",
  马耳他: "Europe/Malta",
  malta: "Europe/Malta",
  瓦莱塔: "Europe/Malta",
  valletta: "Europe/Malta",
  // 美洲
  纽约: "America/New_York",
  "new york": "America/New_York",
  波士顿: "America/New_York",
  boston: "America/New_York",
  华盛顿: "America/New_York",
  washington: "America/New_York",
  费城: "America/New_York",
  philadelphia: "America/New_York",
  迈阿密: "America/New_York",
  miami: "America/New_York",
  芝加哥: "America/Chicago",
  chicago: "America/Chicago",
  休斯顿: "America/Chicago",
  houston: "America/Chicago",
  达拉斯: "America/Chicago",
  dallas: "America/Chicago",
  新奥尔良: "America/Chicago",
  "new orleans": "America/Chicago",
  丹佛: "America/Denver",
  denver: "America/Denver",
  拉斯维加斯: "America/Los_Angeles",
  "las vegas": "America/Los_Angeles",
  洛杉矶: "America/Los_Angeles",
  "los angeles": "America/Los_Angeles",
  旧金山: "America/Los_Angeles",
  "san francisco": "America/Los_Angeles",
  西雅图: "America/Los_Angeles",
  seattle: "America/Los_Angeles",
  圣地亚哥: "America/Los_Angeles",
  "san diego": "America/Los_Angeles",
  檀香山: "Pacific/Honolulu",
  honolulu: "Pacific/Honolulu",
  多伦多: "America/Toronto",
  toronto: "America/Toronto",
  蒙特利尔: "America/Toronto",
  montreal: "America/Toronto",
  温哥华: "America/Vancouver",
  vancouver: "America/Vancouver",
  墨西哥城: "America/Mexico_City",
  "mexico city": "America/Mexico_City",
  坎昆: "America/Cancun",
  cancun: "America/Cancun",
  哈瓦那: "America/Havana",
  havana: "America/Havana",
  波哥大: "America/Bogota",
  bogota: "America/Bogota",
  利马: "America/Lima",
  lima: "America/Lima",
  圣保罗: "America/Sao_Paulo",
  "sao paulo": "America/Sao_Paulo",
  "são paulo": "America/Sao_Paulo",
  里约热内卢: "America/Sao_Paulo",
  "rio de janeiro": "America/Sao_Paulo",
  布宜诺斯艾利斯: "America/Argentina/Buenos_Aires",
  "buenos aires": "America/Argentina/Buenos_Aires",
  圣地亚哥德智利: "America/Santiago",
  "santiago de chile": "America/Santiago",
  // 大洋洲
  悉尼: "Australia/Sydney",
  sydney: "Australia/Sydney",
  墨尔本: "Australia/Melbourne",
  melbourne: "Australia/Melbourne",
  布里斯班: "Australia/Brisbane",
  brisbane: "Australia/Brisbane",
  黄金海岸: "Australia/Brisbane",
  "gold coast": "Australia/Brisbane",
  凯恩斯: "Australia/Brisbane",
  cairns: "Australia/Brisbane",
  珀斯: "Australia/Perth",
  perth: "Australia/Perth",
  阿德莱德: "Australia/Adelaide",
  adelaide: "Australia/Adelaide",
  奥克兰: "Pacific/Auckland",
  auckland: "Pacific/Auckland",
  皇后镇: "Pacific/Auckland",
  "queenstown": "Pacific/Auckland",
  惠灵顿: "Pacific/Auckland",
  wellington: "Pacific/Auckland",
  斐济: "Pacific/Fiji",
  苏瓦: "Pacific/Fiji",
  suva: "Pacific/Fiji",
};

/** 国家/地区 → IANA 时区（多时区国家只放代表城市，城市命中优先） */
const COUNTRY_TZ: Record<string, string> = {
  中国: "Asia/Shanghai",
  china: "Asia/Shanghai",
  中国大陆: "Asia/Shanghai",
  日本: "Asia/Tokyo",
  japan: "Asia/Tokyo",
  韩国: "Asia/Seoul",
  大韩民国: "Asia/Seoul",
  korea: "Asia/Seoul",
  "south korea": "Asia/Seoul",
  朝鲜: "Asia/Pyongyang",
  "north korea": "Asia/Pyongyang",
  蒙古: "Asia/Ulaanbaatar",
  mongolia: "Asia/Ulaanbaatar",
  香港: "Asia/Hong_Kong",
  "hong kong": "Asia/Hong_Kong",
  澳门: "Asia/Macau",
  macau: "Asia/Macau",
  台湾: "Asia/Taipei",
  taiwan: "Asia/Taipei",
  新加坡: "Asia/Singapore",
  singapore: "Asia/Singapore",
  马来西亚: "Asia/Kuala_Lumpur",
  malaysia: "Asia/Kuala_Lumpur",
  泰国: "Asia/Bangkok",
  thailand: "Asia/Bangkok",
  越南: "Asia/Ho_Chi_Minh",
  vietnam: "Asia/Ho_Chi_Minh",
  柬埔寨: "Asia/Phnom_Penh",
  cambodia: "Asia/Phnom_Penh",
  老挝: "Asia/Vientiane",
  laos: "Asia/Vientiane",
  缅甸: "Asia/Yangon",
  myanmar: "Asia/Yangon",
  菲律宾: "Asia/Manila",
  philippines: "Asia/Manila",
  印度尼西亚: "Asia/Jakarta",
  indonesia: "Asia/Jakarta",
  印尼: "Asia/Jakarta",
  印度: "Asia/Kolkata",
  india: "Asia/Kolkata",
  尼泊尔: "Asia/Kathmandu",
  nepal: "Asia/Kathmandu",
  斯里兰卡: "Asia/Colombo",
  "sri lanka": "Asia/Colombo",
  马尔代夫: "Indian/Maldives",
  maldives: "Indian/Maldives",
  阿联酋: "Asia/Dubai",
  阿拉伯联合酋长国: "Asia/Dubai",
  uae: "Asia/Dubai",
  "united arab emirates": "Asia/Dubai",
  卡塔尔: "Asia/Qatar",
  qatar: "Asia/Qatar",
  沙特阿拉伯: "Asia/Riyadh",
  "saudi arabia": "Asia/Riyadh",
  以色列: "Asia/Jerusalem",
  israel: "Asia/Jerusalem",
  约旦: "Asia/Amman",
  jordan: "Asia/Amman",
  黎巴嫩: "Asia/Beirut",
  lebanon: "Asia/Beirut",
  土耳其: "Europe/Istanbul",
  turkey: "Europe/Istanbul",
  türkiye: "Europe/Istanbul",
  埃及: "Africa/Cairo",
  egypt: "Africa/Cairo",
  摩洛哥: "Africa/Casablanca",
  morocco: "Africa/Casablanca",
  突尼斯: "Africa/Tunis",
  tunisia: "Africa/Tunis",
  肯尼亚: "Africa/Nairobi",
  kenya: "Africa/Nairobi",
  南非: "Africa/Johannesburg",
  "south africa": "Africa/Johannesburg",
  埃塞俄比亚: "Africa/Addis_Ababa",
  ethiopia: "Africa/Addis_Ababa",
  英国: "Europe/London",
  "united kingdom": "Europe/London",
  uk: "Europe/London",
  england: "Europe/London",
  scotland: "Europe/London",
  英格兰: "Europe/London",
  苏格兰: "Europe/London",
  爱尔兰: "Europe/Dublin",
  ireland: "Europe/Dublin",
  法国: "Europe/Paris",
  france: "Europe/Paris",
  西班牙: "Europe/Madrid",
  spain: "Europe/Madrid",
  葡萄牙: "Europe/Lisbon",
  portugal: "Europe/Lisbon",
  italy: "Europe/Rome",
  意大利: "Europe/Rome",
  德国: "Europe/Berlin",
  germany: "Europe/Berlin",
  荷兰: "Europe/Amsterdam",
  netherlands: "Europe/Amsterdam",
  holland: "Europe/Amsterdam",
  比利时: "Europe/Brussels",
  belgium: "Europe/Brussels",
  瑞士: "Europe/Zurich",
  switzerland: "Europe/Zurich",
  奥地利: "Europe/Vienna",
  austria: "Europe/Vienna",
  捷克: "Europe/Prague",
  "czech republic": "Europe/Prague",
  czechia: "Europe/Prague",
  匈牙利: "Europe/Budapest",
  hungary: "Europe/Budapest",
  波兰: "Europe/Warsaw",
  poland: "Europe/Warsaw",
  希腊: "Europe/Athens",
  greece: "Europe/Athens",
  克罗地亚: "Europe/Zagreb",
  croatia: "Europe/Zagreb",
  斯洛文尼亚: "Europe/Ljubljana",
  slovenia: "Europe/Ljubljana",
  斯洛伐克: "Europe/Bratislava",
  slovakia: "Europe/Bratislava",
  罗马尼亚: "Europe/Bucharest",
  romania: "Europe/Bucharest",
  保加利亚: "Europe/Sofia",
  bulgaria: "Europe/Sofia",
  塞尔维亚: "Europe/Belgrade",
  serbia: "Europe/Belgrade",
  乌克兰: "Europe/Kyiv",
  ukraine: "Europe/Kyiv",
  俄罗斯: "Europe/Moscow",
  russia: "Europe/Moscow",
  丹麦: "Europe/Copenhagen",
  denmark: "Europe/Copenhagen",
  瑞典: "Europe/Stockholm",
  sweden: "Europe/Stockholm",
  挪威: "Europe/Oslo",
  norway: "Europe/Oslo",
  芬兰: "Europe/Helsinki",
  finland: "Europe/Helsinki",
  冰岛: "Atlantic/Reykjavik",
  iceland: "Atlantic/Reykjavik",
  爱沙尼亚: "Europe/Tallinn",
  estonia: "Europe/Tallinn",
  拉脱维亚: "Europe/Riga",
  latvia: "Europe/Riga",
  立陶宛: "Europe/Vilnius",
  lithuania: "Europe/Vilnius",
  马耳他: "Europe/Malta",
  malta: "Europe/Malta",
  塞浦路斯: "Asia/Nicosia",
  cyprus: "Asia/Nicosia",
  美国: "America/New_York",
  "united states": "America/New_York",
  usa: "America/New_York",
  "u.s.": "America/New_York",
  "united states of america": "America/New_York",
  加拿大: "America/Toronto",
  canada: "America/Toronto",
  墨西哥: "America/Mexico_City",
  mexico: "America/Mexico_City",
  古巴: "America/Havana",
  cuba: "America/Havana",
  哥伦比亚: "America/Bogota",
  colombia: "America/Bogota",
  秘鲁: "America/Lima",
  peru: "America/Lima",
  巴西: "America/Sao_Paulo",
  brazil: "America/Sao_Paulo",
  阿根廷: "America/Argentina/Buenos_Aires",
  argentina: "America/Argentina/Buenos_Aires",
  智利: "America/Santiago",
  chile: "America/Santiago",
  澳大利亚: "Australia/Sydney",
  australia: "Australia/Sydney",
  新西兰: "Pacific/Auckland",
  "new zealand": "Pacific/Auckland",
  斐济: "Pacific/Fiji",
  fiji: "Pacific/Fiji",
};

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

const CITY_KEYS = Object.keys(CITY_TZ).sort((a, b) => b.length - a.length);
const COUNTRY_KEYS = Object.keys(COUNTRY_TZ).sort((a, b) => b.length - a.length);

/**
 * 按「城市 + 国家」解析目的地时区。
 * 顺序：精确城市 → 精确国家 → 子串兜底 → 经度兜底 → 默认首尔。
 */
export function resolveTripTimezone(
  city?: string | null,
  country?: string | null,
  center?: { lat: number; lng: number } | null,
): string {
  const cityKey = normalize(city ?? "");
  const countryKey = normalize(country ?? "");

  if (cityKey && CITY_TZ[cityKey]) return CITY_TZ[cityKey];
  if (countryKey && CITY_TZ[countryKey]) return CITY_TZ[countryKey];
  if (countryKey && COUNTRY_TZ[countryKey]) return COUNTRY_TZ[countryKey];
  if (cityKey && COUNTRY_TZ[cityKey]) return COUNTRY_TZ[cityKey];

  for (const key of CITY_KEYS) {
    if (cityKey.includes(key)) return CITY_TZ[key];
  }
  for (const key of COUNTRY_KEYS) {
    if (countryKey.includes(key) || cityKey.includes(key)) {
      return COUNTRY_TZ[key];
    }
  }

  // 经度兜底：按每 15° 一个时区取固定偏移（Etc/GMT 的符号与直觉相反）
  if (center && Number.isFinite(center.lng)) {
    const offset = Math.max(-12, Math.min(14, Math.round(center.lng / 15)));
    return offset === 0 ? "Etc/UTC" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
  }
  return DEFAULT_TIMEZONE;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;
  const safeZone = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: safeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  });
  formatterCache.set(timeZone, formatter);
  return formatter;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0=周日 … 6=周六 */
  weekday: number;
}

/** UTC 瞬时 → 指定时区的墙面时钟 */
export function zonedParts(
  value: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): ZonedParts {
  const parts = getFormatter(timeZone).formatToParts(value);
  const map: Record<string, string> = {};
  for (const part of parts) map[part.type] = part.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second ?? 0),
    weekday: WEEKDAY_INDEX[(map.weekday ?? "").toLowerCase()] ?? 0,
  };
}

function wallClockMs(parts: Omit<ZonedParts, "weekday">): number {
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
}

/** 某瞬时在目标时区的偏移量（毫秒，东区为正） */
export function zoneOffsetMs(
  value: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): number {
  const parts = zonedParts(value, timeZone);
  return wallClockMs(parts) - value.getTime();
}

/** 墙面时钟 → UTC 瞬时（自动处理夏令时切换） */
export function wallToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  timeZone: string = DEFAULT_TIMEZONE,
  second = 0,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const firstOffset = zoneOffsetMs(new Date(guess), timeZone);
  let utc = guess - firstOffset;
  const secondOffset = zoneOffsetMs(new Date(utc), timeZone);
  if (secondOffset !== firstOffset) utc = guess - secondOffset;
  return new Date(utc);
}

/** 该瞬时所在「当地日」的零点 */
export function startOfZonedDay(
  value: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): Date {
  const parts = zonedParts(value, timeZone);
  return wallToUtc(parts.year, parts.month, parts.day, 0, 0, timeZone);
}

/** 以当地日为粒度加减天数（跨夏令时也停留在当地零点） */
export function addZonedDays(
  value: Date,
  days: number,
  timeZone: string = DEFAULT_TIMEZONE,
): Date {
  const parts = zonedParts(value, timeZone);
  return wallToUtc(parts.year, parts.month, parts.day + days, 0, 0, timeZone);
}

/** 当地日序号（用于算第几天 / 总天数） */
export function zonedDayNumber(
  value: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): number {
  const parts = zonedParts(value, timeZone);
  return Math.round(Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS);
}

/** 含首尾的天数 */
export function countZonedDays(
  start: Date,
  end: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): number {
  return Math.max(
    1,
    zonedDayNumber(end, timeZone) - zonedDayNumber(start, timeZone) + 1,
  );
}

/** YYYY-MM-DD（按目的地时区） */
export function zonedDateKey(
  value: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const parts = zonedParts(value, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

/** datetime-local 输入框取值：YYYY-MM-DDTHH:mm（按目的地时区） */
export function zonedInputValue(
  value: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const parts = zonedParts(value, timeZone);
  return `${zonedDateKey(value, timeZone)}T${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

/** datetime-local 输入值 → UTC 瞬时 */
export function parseZonedInput(
  value: string,
  timeZone: string = DEFAULT_TIMEZONE,
): Date | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})[T\s](\d{1,2}):(\d{2})/.exec(
    value.trim(),
  );
  if (!match) return null;
  return wallToUtc(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    timeZone,
  );
}

/**
 * 解析「旅行日期」字符串（YYYY-MM-DD 或 ISO）为目的地时区的当天零点。
 * 注意必须按日历日期解析，不能先把 UTC 零点当地日期（否则西半球会错一天）。
 */
export function parseTripCalendarDate(
  value: string,
  timeZone: string = DEFAULT_TIMEZONE,
): Date | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(value.trim());
  if (!match) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime())
      ? null
      : startOfZonedDay(parsed, timeZone);
  }
  return wallToUtc(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    0,
    0,
    timeZone,
  );
}

/** 时区展示文案：Asia/Seoul → 首尔 (UTC+9) */
export function describeTimeZone(
  timeZone: string,
  at: Date = new Date(),
): string {
  const parts = zonedParts(at, timeZone);
  const offsetMinutes = Math.round(
    (wallClockMs(parts) - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000,
  );
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  const offsetLabel = `UTC${sign}${hours}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
  const city = timeZone.split("/").pop()?.replace(/_/g, " ") ?? timeZone;
  return `${city} (${offsetLabel})`;
}