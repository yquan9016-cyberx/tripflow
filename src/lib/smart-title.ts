/**
 * 旅程智能标题（Smart Title）
 * - 原文自带高辨识度标题时优先保留并轻度润色；
 * - 无标题（预订确认单 / 碎片清单 / 手动创建）时，用「城市 + 天数 + 地标特征」提炼旅行氛围标题。
 * 纯函数实现，服务端与客户端均可调用。
 */

/** 地标 → 标题特征词。按优先级从高到低匹配，命中最靠前的两个 */
const LANDMARK_THEMES: { match: RegExp; theme: string }[] = [
  // 日本
  { match: /晴空塔|天空树|Skytree/i, theme: "晴空塔" },
  { match: /浅草(寺)?|雷门|Senso/i, theme: "浅草" },
  { match: /涩谷|Shibuya/i, theme: "涩谷" },
  { match: /代官山|中目黑|目黑川|Daikanyama/i, theme: "代官山" },
  { match: /明治神宫|表参道|原宿/i, theme: "原宿" },
  { match: /筑地|Tsukiji/i, theme: "筑地" },
  { match: /京都|清水寺|伏见稻荷|祇园|金阁寺/i, theme: "古都" },
  { match: /奈良|东大寺|春日大社/i, theme: "奈良" },
  // 韩国
  { match: /景福宫|北村|昌德宫/i, theme: "宫阙" },
  { match: /汉江|盘浦|汝矣岛/i, theme: "汉江" },
  { match: /圣水洞|圣水/i, theme: "圣水洞" },
  { match: /明洞|弘大|东大门/i, theme: "明洞" },
  { match: /南山|N\s*首尔塔|首尔塔/i, theme: "南山" },
  // 东南亚
  { match: /大皇宫|卧佛寺|郑王庙/i, theme: "湄南河" },
  { match: /滨海湾|金沙|Gardens by the Bay/i, theme: "滨海湾" },
  { match: /圣淘沙|Sentosa/i, theme: "圣淘沙" },
  { match: /双峰塔|双子塔|Petronas/i, theme: "双子塔" },
  { match: /吴哥|暹粒|Angkor/i, theme: "吴哥" },
  // 欧洲 · 西班牙 / 葡萄牙
  { match: /马德里王宫|皇宫|Palacio Real|王宫/i, theme: "王宫" },
  { match: /普拉多|Prado|索菲亚|提森/i, theme: "艺术三角" },
  { match: /丽池|雷蒂罗|Retiro/i, theme: "丽池" },
  { match: /太阳门|马约尔广场|主广场|Plaza Mayor/i, theme: "老城广场" },
  { match: /圣家堂|巴特罗|米拉之家|高迪/i, theme: "高迪" },
  { match: /巴塞罗那|Barcelona/i, theme: "巴塞罗那" },
  { match: /杜罗河|Douro|路易一世大桥|里贝拉/i, theme: "杜罗河畔" },
  { match: /莱罗书店|Livraria Lello|波尔图|Porto/i, theme: "老城寻味" },
  { match: /里斯本|Lisbon|贝伦塔|阿尔法玛/i, theme: "里斯本" },
  // 欧洲 · 法国 / 意大利 / 中欧
  { match: /埃菲尔|铁塔|Eiffel/i, theme: "铁塔" },
  { match: /卢浮宫|奥赛|塞纳河|Louvre/i, theme: "塞纳河" },
  { match: /蒙马特|圣心堂|Montmartre/i, theme: "蒙马特" },
  { match: /罗马|斗兽场|许愿池|梵蒂冈/i, theme: "罗马" },
  { match: /佛罗伦萨|圣母百花|乌菲兹/i, theme: "文艺复兴" },
  { match: /威尼斯|圣马可|Venezia/i, theme: "水城" },
  { match: /国会大厦|Hungarian Parliament/i, theme: "多瑙河畔" },
  { match: /渔人堡|Halászbástya|城堡山|布达城堡/i, theme: "双城" },
  { match: /塞切尼|温泉|Széchenyi/i, theme: "温泉" },
  { match: /布拉格|查理大桥|老城广场/i, theme: "布拉格" },
  // 英国 / 冰岛 / 北欧
  { match: /爱丁堡城堡|皇家一英里|皇家哩|Royal Mile/i, theme: "皇家一英里" },
  { match: /卡尔顿山|Calton Hill/i, theme: "卡尔顿山" },
  { match: /亚瑟王座|Arthur/i, theme: "高地" },
  { match: /极光|Aurora|北光/i, theme: "极光" },
  { match: /冰河湖|杰古沙龙|Jökulsárlón|冰川/i, theme: "冰川" },
  { match: /蓝湖|Blue Lagoon|温泉/i, theme: "蓝湖" },
  { match: /黑沙滩|Reynisfjara/i, theme: "黑沙滩" },
  { match: /罗弗敦|Lofoten|峡湾|fjord/i, theme: "峡湾" },
  // 北美
  { match: /太空针|Space Needle/i, theme: "太空针塔" },
  { match: /派克市场|Pike Place/i, theme: "派克市场" },
  { match: /海港|码头|滨海|港口|harbor|waterfront/i, theme: "海港" },
  { match: /自由女神|时代广场|中央公园|曼哈顿/i, theme: "曼哈顿" },
  { match: /金门大桥|渔人码头|九曲花街/i, theme: "海湾" },
  { match: /好莱坞|日落大道|圣莫尼卡/i, theme: "洛城" },
  // 中东 / 非洲 / 其他
  { match: /哈利法塔|迪拜|Dubai/i, theme: "迪拜" },
  { match: /金字塔|狮身人面|吉萨/i, theme: "金字塔" },
  { match: /蓝色清真寺|圣索菲亚|伊斯坦布尔/i, theme: "博斯普鲁斯" },
];

/** 城市 → 恒定氛围后缀，用于只识别到 1 个地标时的补足 */
const CITY_MOODS: { match: RegExp; mood: string }[] = [
  { match: /东京|Tokyo/i, mood: "城市巡礼" },
  { match: /大阪/i, mood: "市井漫游" },
  { match: /京都/i, mood: "古都漫步" },
  { match: /首尔|Seoul/i, mood: "城市漫游" },
  { match: /釜山/i, mood: "海港慢行" },
  { match: /马德里|Madrid/i, mood: "悠然漫步" },
  { match: /巴塞罗那|Barcelona/i, mood: "艺术漫游" },
  { match: /波尔图|Porto/i, mood: "河畔寻味" },
  { match: /里斯本|Lisbon/i, mood: "山城漫游" },
  { match: /巴黎|Paris/i, mood: "文艺漫步" },
  { match: /罗马|Rome/i, mood: "古典巡礼" },
  { match: /佛罗伦萨|Florence/i, mood: "艺术漫步" },
  { match: /威尼斯|Venice/i, mood: "水巷漫游" },
  { match: /布达佩斯|Budapest/i, mood: "双城慢行" },
  { match: /布拉格|Prague/i, mood: "老城漫步" },
  { match: /爱丁堡|Edinburgh/i, mood: "苏格兰风情" },
  { match: /雷克雅未克|Reykjav/i, mood: "自然奇观" },
  { match: /西雅图|Seattle/i, mood: "海港漫游" },
  { match: /旧金山|San Francisco/i, mood: "海湾漫游" },
  { match: /纽约|New York/i, mood: "城市脉搏" },
  { match: /曼谷|Bangkok/i, mood: "湄南河漫游" },
  { match: /新加坡|Singapore/i, mood: "城市花园" },
  { match: /清迈|Chiang Mai/i, mood: "古城慢活" },
  { match: /悉尼|Sydney/i, mood: "海港巡礼" },
  { match: /伊斯坦布尔|Istanbul/i, mood: "海峡漫游" },
  { match: /迪拜|Dubai/i, mood: "沙漠与海" },
];

/** 明确的「泛化标题」特征：XX 3 日行程 / XX 3 日漫步 / 自定义行程 */
const GENERIC_TITLE =
  /^(.{0,12}?)\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*[天日]\s*(行程|旅行|计划|漫步|之旅|游)?$/;

/** 标题尾巴的噪声词，保留主体后剥离 */
const TITLE_NOISE = /[\s·]*((旅游|旅行)?攻略|行程计划|自由行|计划书|游记)\s*$/;

export function cityOf(destination: string): string {
  return destination.split(/[,，]/)[0]?.trim() || destination.trim();
}

/** 是否是缺乏特征的泛化标题（需要重新生成） */
export function isGenericTitle(title: string, destination: string): boolean {
  const value = title.trim();
  if (!value) return true;
  if (/^(未命名|自定义行程|我的行程|无标题)/.test(value)) return true;
  const city = cityOf(destination);
  if (GENERIC_TITLE.test(value)) return true;
  // 仅由「城市 + 天数 + 泛词」组成
  const compact = value.replace(/\s+/g, "");
  if (
    city &&
    compact.startsWith(city.replace(/\s+/g, "")) &&
    /^[0-9一二三四五六七八九十]{1,3}[天日](行程|旅行|计划|漫步|之旅|游)?$/.test(
      compact.slice(city.replace(/\s+/g, "").length),
    )
  ) {
    return true;
  }
  return false;
}

/** 润色原文标题：去掉「攻略 / 自由行」这类尾巴，压缩多余空白 */
export function polishTitle(title: string): string {
  const cleaned = title
    .replace(TITLE_NOISE, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || title.trim();
}

/** 从节点名中提取前两个地标特征词 */
export function extractLandmarkThemes(nodeNames: string[]): string[] {
  const found: { theme: string; order: number; priority: number }[] = [];
  const seen = new Set<string>();
  nodeNames.forEach((name, order) => {
    LANDMARK_THEMES.forEach((entry, priority) => {
      if (!entry.match.test(name)) return;
      if (seen.has(entry.theme)) return;
      seen.add(entry.theme);
      found.push({ theme: entry.theme, order, priority });
    });
  });
  // 优先取出现在行程最靠前的节点，同类优先级作为次级排序
  return found
    .sort((a, b) => a.order - b.order || a.priority - b.priority)
    .slice(0, 2)
    .map((item) => item.theme);
}

function cityMood(city: string): string | null {
  return CITY_MOODS.find((entry) => entry.match.test(city))?.mood ?? null;
}

/**
 * 生成特征标题：`西雅图 3 日 · 太空针塔与海港漫游`
 * 无法提取地标时退回城市氛围；仍无则用「城市 N 日漫游」。
 */
export function generateSmartTitle(input: {
  destination: string;
  days: number;
  nodeNames?: string[];
}): string {
  const city = cityOf(input.destination) || "我的旅程";
  const days = Math.max(1, Math.round(input.days));
  const themes = extractLandmarkThemes(input.nodeNames ?? []);
  const mood = cityMood(city);

  let feature: string | null = null;
  if (themes.length >= 2) {
    feature = `${themes[0]}与${themes[1]}`;
  } else if (themes.length === 1) {
    feature = mood ? `${themes[0]}与${mood}` : themes[0];
  } else if (mood) {
    feature = mood;
  }

  return feature ? `${city} ${days} 日 · ${feature}` : `${city} ${days} 日漫游`;
}

/**
 * 决定最终标题：
 * - 原文标题有辨识度 → 润色后保留；
 * - 否则用特征生成。
 */
export function resolveTripTitle(input: {
  destination: string;
  days: number;
  nodeNames?: string[];
  rawTitle?: string | null;
}): string {
  const raw = input.rawTitle?.trim() ?? "";
  if (raw && !isGenericTitle(raw, input.destination)) {
    return polishTitle(raw).slice(0, 80);
  }
  return generateSmartTitle(input).slice(0, 80);
}