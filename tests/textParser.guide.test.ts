import assert from "node:assert/strict";
import test from "node:test";

import {
  detectTextType,
  parseTripTextByRules,
  type ParsedNode,
} from "../src/services/textParser";

function allNodes(text: string): (ParsedNode & { dayIndex: number })[] {
  const parsed = parseTripTextByRules(text);
  return parsed.days.flatMap((day) =>
    day.nodes.map((node) => ({ ...node, dayIndex: day.dayIndex })),
  );
}

const TOKYO = `东京 4 日游
Day 1
上午 浅草寺 雷门拍照
中午 浅草 今半 寿喜烧
下午 上野公园 散步
晚上 阿美横町 逛吃
Day 2
09:00 明治神宫
11:00 表参道 逛街
13:00 一兰拉面 新宿店
15:00 新宿御苑 看红叶
19:00 歌舞伎町 夜景
Day 3
迪士尼乐园 一整天
Day 4
台场 高达 拍照 → 筑地市场 吃寿司`;

test("攻略：箭头连接的两个地点都应生成节点（不丢后半段）", () => {
  assert.equal(detectTextType(TOKYO), "ITINERARY_GUIDE");
  const nodes = allNodes(TOKYO);
  const day4 = nodes.filter((n) => n.dayIndex === 4);

  const gundam = day4.find((n) => n.name.includes("台场"));
  const tsukiji = day4.find((n) => n.name.includes("筑地市场"));
  assert.ok(gundam, "Day4 应保留「台场 高达」");
  assert.ok(tsukiji, "Day4 不应丢失箭头后的「筑地市场」");
  assert.equal(tsukiji.category, "RESTAURANT", "筑地市场 吃寿司 应判餐厅");
  // 整句含「吃」但「台场 高达」段不含餐饮，不应被污染成餐厅
  assert.notEqual(
    gundam.category,
    "RESTAURANT",
    "「台场 高达」不应因同句别处的「吃寿司」被判餐厅",
  );

  // 带时刻的行也应提纯：尾部动作剥离到 reason，名称干净利于地理编码
  const omotesando = nodes.find((n) => n.name === "表参道");
  assert.ok(omotesando, "「11:00 表参道 逛街」应提纯为「表参道」");
  assert.equal(omotesando.category, "SHOPPING", "保留「逛街」的购物意图");
  assert.equal(omotesando.reason, "逛街");
  const gyoen = nodes.find((n) => n.name === "新宿御苑");
  assert.ok(gyoen, "「15:00 新宿御苑 看红叶」应提纯为「新宿御苑」");
  assert.equal(gyoen.reason, "看红叶");
});

const BARCELONA = `巴塞罗那 3 日游
第一天 上午去圣家堂参观，中午吃海鲜饭，下午巴特罗之家和米拉之家，晚上兰布拉大道散步。
第二天 古埃尔公园看日落，然后波盖利亚市场吃 tapas，夜里看弗拉门戈演出。
第三天 蒙锥克山登高望远，海边随便走走。`;

test("攻略：散文名称提纯——尾部动作剥离、中文数字分天不泄漏进名称", () => {
  assert.equal(detectTextType(BARCELONA), "ITINERARY_GUIDE");
  const parsed = parseTripTextByRules(BARCELONA);
  assert.equal(parsed.days.length, 3, "中文数字「第一天/二/三天」应分成 3 天");
  const nodes = allNodes(BARCELONA);

  const sagrada = nodes.find((n) => n.name.includes("圣家堂"));
  assert.ok(sagrada);
  assert.ok(
    !sagrada.name.includes("第一天"),
    `「第一天」不应泄漏进节点名: ${sagrada.name}`,
  );

  const rambla = nodes.find((n) => n.name.includes("兰布拉"));
  assert.ok(rambla);
  assert.equal(
    rambla.name,
    "兰布拉大道",
    "尾部「散步」应剥离，不应残留进名称",
  );

  const montjuic = nodes.find((n) => n.name.includes("蒙锥克山"));
  assert.ok(montjuic);
  assert.equal(
    montjuic.name,
    "蒙锥克山",
    "尾部「登高望远」应剥离",
  );

  // 同句多地点应拆开
  assert.ok(nodes.some((n) => n.name === "巴特罗之家"), "应拆出巴特罗之家");
  assert.ok(nodes.some((n) => n.name === "米拉之家"), "应拆出米拉之家");
});
