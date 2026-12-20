import assert from "node:assert/strict";
import test from "node:test";

import {
  detectTextType,
  parseTripTextByRules,
  type ParsedNode,
} from "../src/services/textParser";

/** 覆盖问题 1~4 的波尔图碎片备忘样例 */
const PORTO = `波尔图 随手记 大概想玩3天（住 Ribeira 河边或 Bolhão 附近）：
- 莱罗书店打卡
- 牧师塔登高望远
- 波尔图大教堂周边小巷随便逛
- 加亚新城酒窖看日落
- 圣本托火车站看青花瓷壁画
- 路易一世大桥上层看杜罗河与老城
- Ribeira 河岸散步吃葡式蛋挞和湿烤牛肉包 Francesinha`;

/** 解析并按天展开节点，便于断言 dayIndex */
function allNodes(text: string): (ParsedNode & { dayIndex: number })[] {
  const parsed = parseTripTextByRules(text);
  return parsed.days.flatMap((day) =>
    day.nodes.map((node) => ({ ...node, dayIndex: day.dayIndex })),
  );
}

test("碎片：自动识别为 FRAGMENT_WISHLIST，头部总括句不被拆成节点", () => {
  assert.equal(detectTextType(PORTO), "FRAGMENT_WISHLIST");
  const parsed = parseTripTextByRules(PORTO);

  assert.equal(parsed.destination, "波尔图");
  assert.equal(parsed.days.length, 3, "应按「想玩 3 天」分为 3 天");

  const nodes = allNodes(PORTO);
  for (const node of nodes) {
    assert.ok(
      !node.name.includes("住 "),
      `住宿偏好不应拆成节点: ${node.name}`,
    );
    assert.ok(!/^[-*•]/.test(node.name), `应剔除行首列表符号: ${node.name}`);
    const open = (node.name.match(/[（(]/g) || []).length;
    const close = (node.name.match(/[）)]/g) || []).length;
    assert.equal(
      open,
      close,
      `括号应成对，不应残留半边括号: ${node.name}`,
    );
  }
  assert.ok(
    parsed.notes.some((n) => n.includes("Ribeira") || n.includes("Bolhão")),
    "住宿偏好应写入旅程备注",
  );
});

test("碎片：地点名提纯，动作写入 reason（问题 2）", () => {
  const nodes = allNodes(PORTO);
  const cases: [string, string][] = [
    ["莱罗书店", "打卡"],
    ["牧师塔", "登高望远"],
    ["波尔图大教堂", "周边小巷随便逛"],
    ["加亚新城酒窖", "看日落"],
  ];
  for (const [name, reason] of cases) {
    const node = nodes.find((n) => n.name === name);
    assert.ok(node, `应存在提纯后的节点: ${name}`);
    assert.equal(node.reason, reason, `${name} 的 reason 应为「${reason}」`);
  }
});

test("碎片：交通地标 + 观光动作 → 景点（问题 3）", () => {
  const nodes = allNodes(PORTO);
  const station = nodes.find((n) => n.name === "圣本托火车站");
  assert.ok(station);
  assert.equal(station.category, "ATTRACTION");
  assert.equal(station.reason, "看青花瓷壁画");

  const bridge = nodes.find((n) => n.name === "路易一世大桥上层");
  assert.ok(bridge);
  assert.equal(bridge.category, "ATTRACTION");
  assert.equal(bridge.reason, "看杜罗河与老城");
});

test("碎片：交通地标含位移信息时仍判交通（问题 3 位移门控）", () => {
  const nodes = allNodes(`波尔图 随手记 想玩2天：
- 圣本托火车站乘车看青花瓷壁画`);
  assert.equal(nodes[0]?.category, "TRANSPORT");
});

test("碎片：复合动作拆解为两个连续节点（问题 2）", () => {
  const nodes = allNodes(PORTO);
  const sight = nodes.find((n) => n.name === "Ribeira 河岸");
  assert.ok(sight, "应生成地点节点 Ribeira 河岸");
  assert.equal(sight.category, "ATTRACTION");
  assert.ok(sight.reason.includes("河岸散步"));

  const dining = nodes.find((n) =>
    n.name.startsWith("葡式蛋挞 & 湿烤牛肉包 Francesinha"),
  );
  assert.ok(dining, "应生成餐饮节点");
  assert.equal(dining.category, "RESTAURANT");
  assert.ok(dining.name.includes("Ribeira 附近"));

  // 两个节点同天且相邻
  assert.equal(sight.dayIndex, dining.dayIndex);
  const dayNodes = nodes.filter((n) => n.dayIndex === sight.dayIndex);
  assert.equal(
    Math.abs(dayNodes.indexOf(sight) - dayNodes.indexOf(dining)),
    1,
    "复合拆分的两个节点应连续",
  );
});

test("碎片：均匀顺次分天、不丢弃清单项、全部 isLocked:false（问题 4）", () => {
  const parsed = parseTripTextByRules(PORTO);
  const nodes = allNodes(PORTO);

  assert.equal(nodes.length, 8, "7 条清单项应产出 8 个节点（含一次复合拆分），不丢弃");
  assert.equal(parsed.days.length, 3);

  for (const node of nodes) {
    assert.equal(node.isLocked, false, `${node.name} 应可自由调整`);
  }
  const counts = parsed.days.map((d) => d.nodes.length);
  assert.ok(
    counts.every((c) => c >= 2),
    `每天都应有内容且分布均匀: ${counts.join(",")}`,
  );
});

test("碎片：全天时段自然排布，不挤在上午（问题 4）", () => {
  const parsed = parseTripTextByRules(PORTO);
  const day1 = parsed.days[0].nodes;
  assert.deepEqual(
    day1.map((n) => n.startTime),
    ["10:00", "12:00", "14:30"],
    "应按 10:00 / 12:00 / 14:30 自然顺延",
  );
  assert.ok(
    parsed.days.some((d) =>
      d.nodes.some((n) => n.startTime && n.startTime >= "14:00"),
    ),
    "应存在下午/晚间时段",
  );
});

test("碎片：无天数提示时落入单天且不报错", () => {
  const parsed = parseTripTextByRules(`- 莱罗书店打卡
- 牧师塔登高望远`);
  assert.equal(parsed.days.length, 1);
  assert.equal(parsed.days[0].nodes.length, 2);
  assert.equal(parsed.days[0].nodes[0].name, "莱罗书店");
});

test("碎片：餐饮词扩充——紫菜包饭/辣椒螃蟹/蛤蜊浓汤触发复合拆分", () => {
  const nodes = allNodes(`首尔 随手记 想玩3天：
- 广藏市场吃紫菜包饭和麻药紫菜包饭
- 克拉码头吃辣椒螃蟹
- 渔人码头吃蛤蜊浓汤`);

  const market = nodes.find((n) => n.name === "广藏市场");
  const kimbab = nodes.find((n) => n.name.includes("紫菜包饭"));
  assert.ok(market && kimbab, "广藏市场+紫菜包饭应拆为两个节点");
  assert.equal(market.category, "SHOPPING");
  assert.equal(kimbab.category, "RESTAURANT");
  assert.equal(market.dayIndex, kimbab.dayIndex, "复合对应同天");

  const clarke = nodes.find((n) => n.name === "克拉码头");
  assert.ok(clarke);
  assert.notEqual(clarke.category, "TRANSPORT", "克拉码头+吃辣椒螃蟹不应判交通");
  const crab = nodes.find((n) => n.name.includes("辣椒螃蟹"));
  assert.ok(crab);
  assert.equal(crab.category, "RESTAURANT");

  const clam = nodes.find((n) => n.name.includes("蛤蜊浓汤"));
  assert.ok(clam);
  assert.equal(clam.category, "RESTAURANT");
});

test("碎片：复合拆分优先在「吃」处断，餐饮名干净且景点不被「喝咖啡」污染", () => {
  const nodes = allNodes(`清迈 随手记 想玩2天：
- 宁曼路 喝咖啡吃芒果糯米饭`);
  const sight = nodes.find((n) => n.name === "宁曼路");
  const dining = nodes.find((n) => n.name.includes("芒果糯米饭"));
  assert.ok(sight && dining);
  assert.equal(
    sight.category,
    "ATTRACTION",
    "宁曼路提纯后应为景点，不被 before 里的「喝咖啡」污染成餐厅",
  );
  assert.ok(!dining.name.includes("咖啡"), "餐饮名不应残留「咖啡吃」");
  assert.equal(sight.dayIndex, dining.dayIndex, "复合对应同天");
});

test("碎片：行首时刻 + 坐标不污染名称，坐标落到 lat/lng", () => {
  const nodes = allNodes(`新加坡 随手记 想玩1天：
- 10:00 滨海湾花园 (1.2814, 103.8638) 打卡
- 14:00 克拉码头 吃辣椒螃蟹
- 晚上 滨海湾金沙 看灯光秀`);
  const garden = nodes.find((n) => n.name.includes("滨海湾花园"));
  assert.ok(garden);
  assert.equal(garden.name, "滨海湾花园", "名称不应残留「10:」或空括号");
  assert.equal(garden.lat, 1.2814);
  assert.equal(garden.lng, 103.8638);

  const sands = nodes.find((n) => n.name.includes("滨海湾金沙"));
  assert.ok(sands);
  assert.ok(!sands.name.startsWith("晚上"), "行首「晚上」不应残留进名称");
});

test("碎片：显式时长「3 小时」换算为 180 分钟且不残留进名称", () => {
  const nodes = allNodes(`冰岛 随手记 想玩1天：
- 冰川徒步 3 小时`);
  const hiking = nodes.find((n) => n.name.includes("冰川徒步"));
  assert.ok(hiking);
  assert.equal(hiking.durationMinutes, 180, "3 小时应换算为 180 分钟");
  assert.equal(hiking.name, "冰川徒步", "名称不应残留「3 小时」");
});

test("碎片：温泉不被裸「汤」误判为餐厅（防扩充回归）", () => {
  const nodes = allNodes(`冰岛 随手记 想玩1天：
- 蓝湖温泉 泡汤`);
  const onsen = nodes.find((n) => n.name === "蓝湖温泉");
  assert.ok(onsen);
  assert.equal(
    onsen.category,
    "ATTRACTION",
    "温泉应判景点，不应因「泡汤」中的「汤」误判餐厅",
  );
});

test("碎片：「X 日游」整体归入 reason，名称不含「一日」", () => {
  const nodes = allNodes(`冰岛 随手记 想玩1天：
- 黄金圈 一日游
- 大象自然公园 半日游`);
  const g = nodes.find((n) => n.name === "黄金圈");
  assert.ok(g);
  assert.ok(g.reason.includes("一日游"), "「一日游」应整体保留在 reason");
  const e = nodes.find((n) => n.name === "大象自然公园");
  assert.ok(e);
  assert.ok(e.reason.includes("半日游"));
});

test("碎片：复合拆分的节点对不会被分天切块从中间切开", () => {
  const nodes = allNodes(`首尔 随手记 想玩4天（住明洞附近）：
- 景福宫穿韩服拍照
- 北村韩屋村登高望远看全景
- 广藏市场吃紫菜包饭和麻药紫菜包饭
- 明洞逛街买面膜和化妆品
- 南山首尔塔看日落
- 弘大附近随便逛吃部队锅
- COEX 星空图书馆打卡`);
  const pairs: [string, string][] = [
    ["广藏市场", "紫菜包饭"],
    ["弘大附近", "部队锅"],
  ];
  for (const [sightName, diningHint] of pairs) {
    const sight = nodes.find((n) => n.name === sightName);
    const dining = nodes.find((n) => n.name.includes(diningHint));
    assert.ok(sight && dining, `${sightName}/${diningHint} 应都存在`);
    assert.equal(
      sight.dayIndex,
      dining.dayIndex,
      `${sightName} 与 ${diningHint} 必须落在同一天`,
    );
    const dayNodes = nodes.filter((n) => n.dayIndex === sight.dayIndex);
    assert.equal(
      Math.abs(dayNodes.indexOf(sight) - dayNodes.indexOf(dining)),
      1,
      `${sightName} 与 ${diningHint} 应相邻`,
    );
  }
});
