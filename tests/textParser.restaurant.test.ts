import assert from "node:assert/strict";
import test from "node:test";

import { parseTripTextByRules, type ParsedNode } from "../src/services/textParser";

/** 解析文本并按天展开节点，便于断言 dayIndex */
function parseNodes(text: string): (ParsedNode & { dayIndex: number })[] {
  const parsed = parseTripTextByRules(text);
  return parsed.days.flatMap((day) =>
    day.nodes.map((node) => ({ ...node, dayIndex: day.dayIndex })),
  );
}

test("餐厅：前缀 → RESTAURANT + 名称 + 地址 + 90 分钟补全", () => {
  const nodes = parseNodes(`【预订确认单】
2. 餐厅预约确认
餐厅：The Pink Door
地址：1919 Post Alley, Seattle, WA 98101, USA
时间：2027-07-09 19:00`);

  const restaurant = nodes.find((node) => node.category === "RESTAURANT");
  assert.ok(restaurant, "应识别出餐厅节点");
  assert.equal(restaurant.name, "The Pink Door");
  assert.equal(restaurant.address, "1919 Post Alley, Seattle, WA 98101, USA");
  assert.equal(restaurant.startTime, "19:00");
  assert.equal(restaurant.endTime, "20:30");
  assert.equal(restaurant.durationMinutes, 90);
  assert.equal(restaurant.isLocked, true);
});

test("餐厅：无前缀裸地点行也能取到名称", () => {
  const nodes = parseNodes(`【预订确认单】
3. 晚餐预约
The Pink Door
地址：1919 Post Alley, Seattle, WA 98101, USA
日期：2027-07-10
时间：19:00`);

  const restaurant = nodes.find((node) => node.category === "RESTAURANT");
  assert.ok(restaurant);
  assert.equal(restaurant.name, "The Pink Door");
  assert.equal(restaurant.startTime, "19:00");
  assert.equal(restaurant.endTime, "20:30");
});

test("餐厅：时间段原样保留，不被平移", () => {
  const nodes = parseNodes(`【预订确认单】
餐厅预约确认
项目：The Pink Door
时间：19:30 - 21:00`);

  const restaurant = nodes.find((node) => node.category === "RESTAURANT");
  assert.ok(restaurant);
  assert.equal(restaurant.startTime, "19:30");
  assert.equal(restaurant.endTime, "21:00");
  assert.equal(restaurant.durationMinutes, 90);
});

test("餐厅：按块内日期归入对应 Day", () => {
  const nodes = parseNodes(`【预订确认单】
1. 航班确认
到达：旧金山国际机场 SFO -> 西雅图-塔科马国际机场 SEA
日期：2027-07-09 09:15 - 12:30

2. 餐厅预约确认
餐厅：The Pink Door
日期：2027-07-10
时间：19:00`);

  const restaurant = nodes.find((node) => node.category === "RESTAURANT");
  assert.ok(restaurant);
  assert.equal(restaurant.dayIndex, 2, "07-10 应落在 Day 2");
});

test("餐厅：门票预约确认不会被误判", () => {
  const nodes = parseNodes(`【预订确认单】
4. 门票预约确认
项目：太空针塔 Space Needle 门票
地址：400 Broad St, Seattle, WA 98109, USA
时间：2027-07-10 16:00`);

  const ticket = nodes[0];
  assert.equal(ticket.category, "ATTRACTION");
  assert.equal(ticket.name, "太空针塔 Space Needle");
  assert.equal(ticket.startTime, "16:00");
  assert.equal(ticket.endTime, "17:30");
});

test("餐厅：英文标题与英文键名同样生效", () => {
  const nodes = parseNodes(`【预订确认单】
Dining Reservation
Restaurant: The Pink Door
Address: 1919 Post Alley, Seattle, WA 98101
Time: 18:30`);

  const restaurant = nodes.find((node) => node.category === "RESTAURANT");
  assert.ok(restaurant);
  assert.equal(restaurant.name, "The Pink Door");
  assert.equal(restaurant.address, "1919 Post Alley, Seattle, WA 98101");
  assert.equal(restaurant.startTime, "18:30");
  assert.equal(restaurant.endTime, "20:00");
});

test("餐厅：只有分类标题时不生成孤立节点", () => {
  const nodes = parseNodes(`【预订确认单】
2. 餐厅预约确认
地址：1919 Post Alley, Seattle, WA 98101, USA`);
  assert.equal(nodes.length, 0);
});
