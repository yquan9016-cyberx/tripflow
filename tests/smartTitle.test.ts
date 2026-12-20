import assert from "node:assert/strict";
import test from "node:test";

import {
  generateSmartTitle,
  isGenericTitle,
  polishTitle,
  resolveTripTitle,
} from "../src/lib/smart-title";

test("智能标题：按地标特征生成，避免「XX N 日行程」", () => {
  const title = generateSmartTitle({
    destination: "西雅图, 美国",
    days: 3,
    nodeNames: ["太空针塔", "派克市场", "Kerry Park"],
  });
  assert.equal(title, "西雅图 3 日 · 太空针塔与派克市场");
});

test("智能标题：仅识别到一个地标时用城市氛围补足", () => {
  const title = generateSmartTitle({
    destination: "东京, 日本",
    days: 4,
    nodeNames: ["浅草寺", "某不知名咖啡店"],
  });
  assert.equal(title, "东京 4 日 · 浅草与城市巡礼");
});

test("智能标题：无地标时退回城市氛围", () => {
  const title = generateSmartTitle({
    destination: "苏州, 中国",
    days: 2,
    nodeNames: ["某民宿"],
  });
  assert.equal(title, "苏州 2 日漫游");
});

test("原文标题有辨识度：保留并去掉「攻略」尾巴", () => {
  const title = resolveTripTitle({
    destination: "马德里, 西班牙",
    days: 3,
    nodeNames: ["马德里王宫"],
    rawTitle: "马德里 3 日悠闲漫步攻略",
  });
  assert.equal(title, "马德里 3 日悠闲漫步");
});

test("泛化标题会被改写为特征标题", () => {
  const title = resolveTripTitle({
    destination: "首尔, 韩国",
    days: 4,
    nodeNames: ["景福宫", "北村韩屋村", "盘浦汉江公园"],
    rawTitle: "首尔 4 日行程",
  });
  assert.ok(title.startsWith("首尔 4 日 · "), `应改写为特征标题: ${title}`);
});

test("泛化标题识别", () => {
  assert.equal(isGenericTitle("", "首尔"), true);
  assert.equal(isGenericTitle("首尔 4 日行程", "首尔, 韩国"), true);
  assert.equal(isGenericTitle("东京 3 日漫步", "东京"), true);
  assert.equal(isGenericTitle("首尔 4 日 · 宫阙与汉江", "首尔"), false);
});

test("标题润色只剥尾巴，不改主体", () => {
  assert.equal(polishTitle("波尔图 3 日自由行"), "波尔图 3 日");
  assert.equal(polishTitle("巴黎 3 日 · 左岸咖啡"), "巴黎 3 日 · 左岸咖啡");
});