import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDayCityHints,
  dayCityNote,
  majorityCity,
} from "../src/lib/city-transition";
import {
  detectTextType,
  parseTripTextByRules,
} from "../src/services/textParser";

/* ===================== 纯函数：城市归属与提示文案 ===================== */

test("城市：majorityCity 取出现最多的城市，平票取先出现的", () => {
  assert.equal(majorityCity(["罗马", null, "米兰"]), "罗马");
  assert.equal(majorityCity(["罗马", "米兰", "米兰"]), "米兰");
  assert.equal(majorityCity([null, undefined]), null);
  assert.equal(majorityCity([]), null);
});

test("城市：单城市行程不产出提示胶囊", () => {
  assert.equal(
    dayCityNote({
      city: "东京",
      prevCity: "东京",
      intraDaySwitch: null,
      multiCity: false,
    }),
    null,
  );
});

test("城市：换城显示「城市切换」，同城显示「当日驻留」", () => {
  assert.equal(
    dayCityNote({
      city: "米兰",
      prevCity: "罗马",
      intraDaySwitch: null,
      multiCity: true,
    }),
    "城市切换：罗马 → 米兰",
  );
  assert.equal(
    dayCityNote({
      city: "米兰",
      prevCity: "米兰",
      intraDaySwitch: "城市切换：罗马 → 米兰",
      multiCity: true,
    }),
    "城市切换：罗马 → 米兰",
    "当天内部换城时优先展示节点级切换文案",
  );
  assert.equal(
    dayCityNote({
      city: "米兰",
      prevCity: "米兰",
      intraDaySwitch: null,
      multiCity: true,
    }),
    "当日驻留：米兰",
  );
});

test("城市：buildDayCityHints 按天继承城市并给出切换提示", () => {
  const hints = buildDayCityHints(
    [
      ["罗马", "罗马"],
      ["米兰"],
      [null],
    ],
    "罗马",
  );
  assert.deepEqual(hints, [
    { city: "罗马", transitionNote: "当日驻留：罗马" },
    { city: "米兰", transitionNote: "城市切换：罗马 → 米兰" },
    { city: "米兰", transitionNote: "当日驻留：米兰" },
  ]);
  // 单城市：不提示
  assert.deepEqual(buildDayCityHints([["东京"], [null]], "东京"), [
    { city: "东京", transitionNote: null },
    { city: "东京", transitionNote: null },
  ]);
});

/* ===================== 解析器：多城市 / 跨城分段 ===================== */

const TWO_CITY_GUIDE = `罗马米兰 5 日游

Day 1 2027-07-09
09:30 罗马斗兽场（90分钟）
13:00 特雷维喷泉 午餐
17:00 高铁 罗马 → 米兰（120分钟）

Day 2 2027-07-10
09:00 米兰大教堂（90分钟）
13:00 埃马努埃莱二世长廊 购物（120分钟）`;

test("多城市：跨城交通节点写 city 与城市切换提示", () => {
  assert.equal(detectTextType(TWO_CITY_GUIDE), "ITINERARY_GUIDE");
  const parsed = parseTripTextByRules(TWO_CITY_GUIDE);
  const train = parsed.days
    .flatMap((day) => day.nodes)
    .find((node) => node.category === "TRANSPORT");

  assert.ok(train, "「高铁 罗马 → 米兰」应识别为交通节点");
  assert.equal(train.city, "罗马", "地面交通节点归属出发城市（当天从这里乘车）");
  assert.equal(train.transitionNote, "城市切换：罗马 → 米兰");
});

test("多城市：每日城市归属 + 胶囊文案（换城日与驻留日）", () => {
  const parsed = parseTripTextByRules(TWO_CITY_GUIDE);
  const [day1, day2] = parsed.days;

  assert.equal(day1.city, "罗马", "Day1 主体仍在罗马");
  assert.equal(
    day1.transitionNote,
    "城市切换：罗马 → 米兰",
    "当天乘高铁换城时，Day 标题栏也应提示",
  );
  assert.equal(day2.city, "米兰");
  assert.equal(day2.transitionNote, "城市切换：罗马 → 米兰");

  // 没写城市的节点继承当天城市，保证地理编码有城市上下文
  const fountain = day1.nodes.find((node) => node.name.includes("特雷维喷泉"));
  assert.ok(fountain);
  assert.equal(fountain.city, "罗马");
  assert.deepEqual(parsed.cities, ["罗马", "米兰"]);
  assert.ok(
    parsed.notes.some((note) => note.includes("多城市行程")),
    "应在 notes 里说明识别到多城市行程",
  );
});

test("多城市：单城市行程不产生每日城市与切换胶囊", () => {
  const text = `东京 2 日游

Day 1
09:00 浅草寺
13:00 一兰拉面 涩谷店

Day 2
09:00 明治神宫`;
  const parsed = parseTripTextByRules(text);
  parsed.days.forEach((day) => {
    assert.ok(!day.transitionNote, "单城市行程不应显示城市切换胶囊");
    assert.ok(!day.city, "单城市行程不标注每日城市");
  });
});