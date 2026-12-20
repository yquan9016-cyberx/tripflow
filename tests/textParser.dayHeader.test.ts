import assert from "node:assert/strict";
import test from "node:test";

import { parseTripTextByRules } from "../src/services/textParser";

const SAMPLE = `首尔 4 天
Day1 10:00 仁川机场 (37.4602,126.4407) 抵达
Day1 14:00 圣水洞咖啡街 喝咖啡 90分钟
Day1 19:00 盘浦汉江公园 看日落
Day2 09:30 景福宫 穿韩服 120分钟
Day2 13:00 北村韩屋村 漫步
Day2 18:00 广藏市场 吃紫菜包饭`;

const parsed = parseTripTextByRules(SAMPLE, "ITINERARY_GUIDE");

test("同一天的重复 DayN 前缀合并为一天，而不是一天一节点", () => {
  assert.equal(parsed.days.length, 2);
  assert.deepEqual(
    parsed.days.map((day) => day.nodes.length),
    [3, 3],
  );
});

test("目的地不会被「抵达」后的换行污染成整行文本", () => {
  assert.equal(parsed.destination, "首尔");
});

test("节点名剥离行尾时长、空坐标括号与动作短语", () => {
  const names = parsed.days.flatMap((day) => day.nodes.map((node) => node.name));
  assert.deepEqual(names, [
    "仁川机场",
    "圣水洞咖啡街",
    "盘浦汉江公园",
    "景福宫",
    "北村韩屋村",
    "广藏市场",
  ]);
});

test("时间仍按行内时刻保留", () => {
  assert.equal(parsed.days[0].nodes[0].startTime, "10:00");
  assert.equal(parsed.days[1].nodes[0].startTime, "09:30");
});

test("未写城市名时可由代表性地标反推城市", () => {
  const inferred = parseTripTextByRules(
    `Day1 10:00 景福宫
Day1 14:00 北村韩屋村`,
    "ITINERARY_GUIDE",
  );
  assert.equal(inferred.destination, "首尔");
});