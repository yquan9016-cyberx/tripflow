import assert from "node:assert/strict";
import test from "node:test";

import {
  detectTextType,
  parseTripTextByRules,
  type ParsedDay,
  type ParsedNode,
} from "../src/services/textParser";

/** 按日期取某一天（预订确认单里没有节点的日期不会出现在 days 中） */
function dayOf(parsed: ReturnType<typeof parseTripTextByRules>, date: string) {
  const day = parsed.days.find((entry) => entry.date === date);
  assert.ok(day, `应存在 ${date} 这一天`);
  return day as ParsedDay;
}

function nodesOf(day: ParsedDay): ParsedNode[] {
  return day.nodes;
}

const CROSS_NIGHT_STAY = `酒店确认
酒店名称：罗马中心酒店
入住日期：2027-07-09 15:00 入住
退房日期：2027-07-11 11:00 退房
地址：Via del Corso 1, 罗马

餐厅确认
餐厅名称：Trattoria Romana
日期：2027-07-09 19:30
地址：罗马

景点确认
名称：米兰大教堂
日期：2027-07-11 10:00
地址：米兰`;

test("住宿：入住日生成锁定 HOTEL 节点，说明写明退房日与退房时间", () => {
  assert.equal(detectTextType(CROSS_NIGHT_STAY), "BOOKING_CONFIRMATION");
  const parsed = parseTripTextByRules(CROSS_NIGHT_STAY);
  const checkInDay = dayOf(parsed, "2027-07-09");
  const hotel = nodesOf(checkInDay).find(
    (node) => node.role === "HOTEL_CHECKIN",
  );

  assert.ok(hotel, "入住日应生成 role=HOTEL_CHECKIN 的酒店节点");
  assert.equal(hotel.category, "HOTEL");
  assert.equal(hotel.startTime, "15:00", "保留原文入住时间");
  assert.equal(hotel.isLocked, true, "入住节点应为锚点");
  assert.match(
    hotel.reason,
    /办理入住 · 退房日为 2027-07-11（11:00）/,
    "说明里应写明退房日与退房时间",
  );
});

test("住宿：退房日生成离店 / 寄存行李衔接，不重复造入住节点", () => {
  const parsed = parseTripTextByRules(CROSS_NIGHT_STAY);
  const checkOutDay = dayOf(parsed, "2027-07-11");
  const checkout = nodesOf(checkOutDay).find(
    (node) => node.role === "HOTEL_CHECKOUT",
  );

  assert.ok(checkout, "退房日（当天有行程）应补一条退房衔接节点");
  assert.equal(checkout.category, "HOTEL");
  assert.equal(checkout.startTime, "11:00", "衔接节点保留退房时间");
  assert.match(checkout.name, /退房寄存/);
  assert.match(
    checkout.reason,
    /退房日 11:00 办理退房 \/ 寄存行李后出发/,
    "衔接文案应明确退房与寄存行李",
  );
  // 坐标沿用酒店：地址里带酒店名，导入时地理编码会落到同一位置
  assert.match(checkout.address, /罗马中心酒店/);

  const allNodes = parsed.days.flatMap((day) => day.nodes);
  assert.equal(
    allNodes.filter((node) => node.role === "HOTEL_CHECKIN").length,
    1,
    "整个行程只应有一个入住节点",
  );
  assert.equal(
    allNodes.filter((node) => node.role === "HOTEL_CHECKOUT").length,
    1,
  );
  // 衔接节点按时间插入：退房 11:00 排在 10:00 的景点之后
  const cathedral = checkOutDay.nodes.find((node) =>
    node.name.includes("米兰大教堂"),
  );
  assert.ok(cathedral);
  assert.ok(
    checkOutDay.nodes.indexOf(checkout) > checkOutDay.nodes.indexOf(cathedral),
    "退房衔接应按时间插到更早的景点之后",
  );
});

test("住宿：退房时间早于当天首站时，衔接节点排在最顶部", () => {
  const text = `酒店确认
酒店名称：罗马中心酒店
入住日期：2027-07-09 15:00 入住
退房日期：2027-07-11 09:00 退房
地址：Via del Corso 1, 罗马

景点确认
名称：米兰大教堂
日期：2027-07-11 10:00
地址：米兰`;
  const parsed = parseTripTextByRules(text);
  const checkOutDay = dayOf(parsed, "2027-07-11");
  assert.equal(
    checkOutDay.nodes[0].role,
    "HOTEL_CHECKOUT",
    "退房时间早于首个景点时应置顶",
  );
});

test("住宿：中途每天与退房日都写入酒店作为默认出发点", () => {
  const parsed = parseTripTextByRules(CROSS_NIGHT_STAY);
  const stays = parsed.dailyOrigins.filter(
    (origin) => origin.name === "罗马中心酒店",
  );
  assert.deepEqual(
    stays.map((origin) => origin.dayIndex).sort((a, b) => a - b),
    [2, 3],
    "中途日与退房日（原始 dayIndex 2、3）都应有酒店出发点",
  );
  stays.forEach((origin) => {
    assert.equal(origin.type, "HOTEL");
  });
});

test("住宿：退房日没有行程节点时不额外生成衔接节点", () => {
  const text = `酒店确认
酒店名称：首尔站酒店
入住日期：2027-07-09 15:00 入住
退房日期：2027-07-11 11:00 退房

餐厅确认
餐厅名称：广藏市场
日期：2027-07-09 19:30`;
  const parsed = parseTripTextByRules(text);
  const allNodes = parsed.days.flatMap((day) => day.nodes);
  assert.equal(
    allNodes.filter((node) => node.role === "HOTEL_CHECKOUT").length,
    0,
    "退房日没有行程时不应凭空造出衔接节点",
  );
});

test("住宿：跨城航班节点带「出发 → 到达」城市切换提示", () => {
  const text = `航班确认
航班号：AZ123
出发：上海 PVG
到达：罗马 FCO
日期：2027-07-09`;
  const parsed = parseTripTextByRules(text);
  const flight = parsed.days
    .flatMap((day) => day.nodes)
    .find((node) => node.category === "TRANSPORT");
  assert.ok(flight, "航班应解析为交通节点");
  assert.equal(flight.city, "罗马", "交通节点归属到达城市");
  assert.equal(flight.transitionNote, "城市切换：上海 → 罗马");
});