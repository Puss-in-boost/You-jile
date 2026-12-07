import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryMuseum } from "../src/components/MemoryMuseum";
import { localDate, shiftDate } from "../src/lib/dates";
import { memoryMilestones, monthlyStory } from "../src/lib/memory";
import { jileIndex, spendingArchaeology, walletWeather } from "../src/lib/personality";
import type { Transaction } from "../src/types";

const today = "2026-05-18";

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "synthetic-expense",
    userId: "synthetic-user",
    type: "expense",
    amount: "20.00",
    category: "餐饮",
    subcategory: "饮料",
    emoji: "🥤",
    title: "合成咖啡",
    date: today,
    source: "manual",
    account: "微信",
    createdAt: "2026-05-18T08:00:00.000Z",
    updatedAt: "2026-05-18T08:00:00.000Z",
    ...overrides,
  };
}

function establishedHistory() {
  return Array.from({ length: 10 }, (_, index) => transaction({
    id: `synthetic-history-${index}`,
    date: `2026-05-${String(index + 8).padStart(2, "0")}`,
    amount: "10.00",
  }));
}

test("an unrecorded day has neither a zero-spend weather reward nor a zero index", () => {
  const rows = establishedHistory();
  const weather = walletWeather(rows, today);
  const index = jileIndex(rows, today);
  assert.equal(weather.label, "今日待记录");
  assert.equal(weather.ready, false);
  assert.equal(weather.ratio, null);
  assert.equal(weather.baselineDaily, 1000);
  assert.equal(index.score, null);
  assert.equal(index.ready, false);
  assert.equal(index.label, "今日待记录");
  assert.doesNotMatch(JSON.stringify({ weather, index }), /零支出天气|钱包晴空|没发生支出|没出门/);
});

test("income-only days get an accurate receipt message and no spending score", () => {
  const rows = [
    ...establishedHistory(),
    transaction({ id: "income-a", type: "income", category: "收入", amount: "1000.00" }),
    transaction({ id: "income-b", type: "income", category: "收入", amount: "0.10" }),
  ];
  const weather = walletWeather(rows, today);
  assert.equal(weather.label, "收入已记录");
  assert.match(weather.headline, /2 笔收入/);
  assert.match(weather.detail, /1,000\.10/);
  assert.match(weather.detail, /暂未记录支出/);
  assert.equal(weather.todayTotal, 0);
  assert.equal(weather.ratio, null);
  const index = jileIndex(rows, today);
  assert.equal(index.score, null);
  assert.equal(index.label, "收入已记录");
  assert.equal(index.ready, false);
});

test("recorded expenses with sufficient history keep the established weather and index algorithm", () => {
  const rows = [...establishedHistory(), transaction()];
  const weather = walletWeather(rows, today);
  assert.equal(weather.ready, true);
  assert.equal(weather.todayTotal, 2000);
  assert.equal(weather.baselineDaily, 1000);
  assert.equal(weather.ratio, 2);
  assert.equal(weather.label, "大雨");
  const index = jileIndex(rows, today);
  assert.equal(index.ready, true);
  assert.equal(index.score, 59);
  assert.equal(index.label, "有点又寄");
});

test("wallet weather groups historical categories under the current names", () => {
  const rows = [
    ...establishedHistory(),
    transaction({ id: "old-service", category: "生活缴费", subcategory: "保险保障", amount: "10.00" }),
    transaction({ id: "current-service", category: "生活服务", subcategory: "政务服务", amount: "15.00" }),
    transaction({ id: "housing", category: "居住", subcategory: "水电燃气", amount: "20.00" }),
  ];
  const weather = walletWeather(rows, today);
  assert.match(weather.detail, /今天主要是「生活服务」/);
});

test("a recorded expense without comparison history still waits for a baseline", () => {
  const weather = walletWeather([transaction()], today);
  const index = jileIndex([transaction()], today);
  assert.equal(weather.label, "气象站建设中");
  assert.equal(weather.ready, false);
  assert.equal(index.score, null);
  assert.equal(index.label, "指数观察中");
});

test("future bills cannot turn an unrecorded day into an observed one", () => {
  const rows = [transaction({ date: "2026-05-19" })];
  assert.equal(walletWeather(rows, today).label, "今日待记录");
  assert.equal(jileIndex(rows, today).score, null);
  assert.equal(jileIndex(rows, today).label, "今日待记录");
});

test("the monthly story includes income-only months and ignores scheduled expenses", () => {
  const rows = [
    transaction({ id: "income-a", type: "income", category: "收入", amount: "1000.00" }),
    transaction({ id: "income-b", type: "income", category: "收入", amount: "0.10" }),
    transaction({ id: "future", date: "2026-05-19", title: "未来大额支出", amount: "9999.99" }),
  ];
  const before = structuredClone(rows);
  const story = monthlyStory(rows, "2026-05", today);
  assert.equal(story.ready, true);
  assert.equal(story.title, "5 月的收入篇");
  assert.match(story.lines.join(""), /2 笔收入/);
  assert.match(story.lines.join(""), /1,000\.10/);
  assert.match(story.lines.join(""), /暂未记录本月支出/);
  assert.doesNotMatch(story.lines.join(""), /9,999|未来大额支出/);
  assert.deepEqual(rows, before);
});

test("a month containing only future bills has no recorded story yet", () => {
  const story = monthlyStory([
    transaction({ date: "2026-05-19", title: "未来账单" }),
  ], "2026-05", today);
  assert.equal(story.ready, false);
  assert.match(story.lines[0], /暂时没有账单记录/);
  assert.doesNotMatch(story.lines.join(""), /未来账单/);
});

test("monthly expense stories exclude future amounts from category totals", () => {
  const story = monthlyStory([
    transaction({ amount: "18.50" }),
    transaction({ id: "future", date: "2026-05-19", amount: "9999.99", category: "购物" }),
  ], "2026-05", today);
  assert.equal(story.ready, true);
  assert.match(story.lines.join(""), /18\.50/);
  assert.doesNotMatch(story.lines.join(""), /9,999|购物/);
});

test("current-month stories compare recorded spending through today with the previous-month counterpart", () => {
  const rows = [
    transaction({ id: "current", date: "2026-12-01", amount: "24.60" }),
    transaction({ id: "previous-counterpart", date: "2026-11-01", amount: "28.50" }),
    transaction({ id: "previous-later", date: "2026-11-30", amount: "2000.00" }),
    transaction({ id: "future", date: "2026-12-02", amount: "9999.99" }),
    transaction({ id: "refund", date: "2026-12-01", type: "income", category: "收入", amount: "5.00" }),
  ];
  const before = structuredClone(rows);
  const story = monthlyStory(rows, "2026-12", "2026-12-01");
  assert.match(story.lines.join(""), /截至 12 月 1 日，已记录支出比上月同期少 14%/);
  assert.doesNotMatch(story.lines.join(""), /99%|9,999|2,000/);
  assert.deepEqual(rows, before);
});

test("current-month stories clamp the previous cutoff to the shorter month's final day", () => {
  const story = monthlyStory([
    transaction({ id: "current", date: "2024-03-30", amount: "30.00" }),
    transaction({ id: "leap-day", date: "2024-02-29", amount: "20.00" }),
    transaction({ id: "future", date: "2024-03-31", amount: "50.00" }),
  ], "2024-03", "2024-03-30");
  assert.match(story.lines.join(""), /截至 3 月 30 日，已记录支出比上月同期多 50%/);
});

test("historical stories compare full months and count all recorded days in each", () => {
  const story = monthlyStory([
    transaction({ id: "current-start", date: "2026-05-01", amount: "10.00" }),
    transaction({ id: "current-end", date: "2026-05-31", amount: "20.00" }),
    transaction({ id: "previous-start", date: "2026-04-01", amount: "20.00" }),
    transaction({ id: "previous-end", date: "2026-04-30", amount: "40.00" }),
  ], "2026-05", "2026-06-01");
  assert.match(story.lines.join(""), /本月已记录支出比上月整月少 50%/);
  assert.doesNotMatch(story.lines.join(""), /截至|同期/);
});

test("a completed current month uses full-month comparison", () => {
  const story = monthlyStory([
    transaction({ id: "current", date: "2026-05-31", amount: "30.00" }),
    transaction({ id: "previous", date: "2026-04-30", amount: "30.00" }),
  ], "2026-05", "2026-05-31");
  assert.match(story.lines.join(""), /本月已记录支出与上月整月持平/);
});

test("stories with no expense in the previous counterpart do not use later spending as a baseline", () => {
  const story = monthlyStory([
    transaction({ id: "current-a", date: "2026-12-01", amount: "10.00" }),
    transaction({ id: "current-b", date: "2026-12-01", amount: "20.00" }),
    transaction({ id: "current-c", date: "2026-12-01", amount: "30.00" }),
    transaction({ id: "previous-later", date: "2026-11-02", amount: "2000.00" }),
    transaction({ id: "previous-income", date: "2026-11-01", type: "income", category: "收入", amount: "9000.00" }),
  ], "2026-12", "2026-12-01");
  assert.doesNotMatch(story.lines.join(""), /比上月|同期|Infinity|NaN/);
  assert.match(story.lines.join(""), /3 笔生活记录/);
});

test("milestones count recorded dates, preserve the original rows and link the first bill", () => {
  const rows = [
    transaction({ id: "future", date: "2026-05-19", title: "未来起点" }),
    transaction({ id: "later", date: "2026-05-18" }),
    transaction({ id: "first", date: "2026-05-10", title: "第一杯合成咖啡" }),
  ];
  const before = structuredClone(rows);
  const milestones = memoryMilestones(rows, today);
  assert.match(milestones[0].title, /2 笔记录/);
  assert.match(milestones[0].detail, /2 个日期/);
  assert.doesNotMatch(milestones[0].detail, /一百|还差|100/);
  assert.equal(milestones[1].title, "第一杯合成咖啡");
  assert.equal(milestones[1].transactionId, "first");
  assert.doesNotMatch(JSON.stringify(milestones), /未来起点/);
  assert.deepEqual(rows, before);
});

test("future-only bills do not unlock recorded milestones", () => {
  const milestones = memoryMilestones([
    transaction({ date: "2026-05-19", title: "未来账单" }),
  ], today);
  assert.equal(milestones.length, 1);
  assert.equal(milestones[0].label, "第一章");
  assert.equal(milestones[0].transactionId, undefined);
  assert.doesNotMatch(JSON.stringify(milestones), /未来账单|已经留下/);
});

test("future copies cannot create a familiar-face milestone", () => {
  const rows = [
    transaction({ id: "a", date: "2026-05-10" }),
    transaction({ id: "b", date: "2026-05-11" }),
    transaction({ id: "future", date: "2026-05-19" }),
  ];
  assert.equal(memoryMilestones(rows, today).some((item) => item.label === "熟面孔"), false);
  const milestones = memoryMilestones([...rows, transaction({ id: "c", date: "2026-05-12" })], today);
  assert.match(milestones.find((item) => item.label === "熟面孔")!.title, /3 次/);
});

test("archaeology keeps future matches out of the remembered occurrence count", () => {
  const archaeology = spendingArchaeology([
    transaction({ id: "old", date: "2026-04-18" }),
    transaction({ id: "recent", date: "2026-05-01" }),
    transaction({ id: "future", date: "2026-05-19" }),
  ], today);
  assert.equal(archaeology.transactionId, "old");
  assert.match(archaeology.detail, /出现过 2 次/);
  assert.doesNotMatch(archaeology.detail, /3 次/);
});

test("memory museum starts compact with a native disclosure and an accessible first-bill action", () => {
  const actualDate = localDate();
  const futureDate = shiftDate(1, new Date(`${actualDate}T12:00:00`));
  const html = renderToStaticMarkup(createElement(MemoryMuseum, {
    rows: [
      transaction({ id: "first", date: actualDate, title: "合成起点" }),
      transaction({ id: "future", date: futureDate, title: "合成未来账单" }),
    ],
    onOpenTransaction: () => {},
  }));
  assert.match(html, /<details class="yj-memory-details">/);
  assert.match(html, /<summary class="yj-memory-details-summary">/);
  assert.doesNotMatch(html, /<details[^>]*\sopen(?:=|>)/);
  assert.match(html, /aria-label="查看第一笔账单，合成起点"/);
  assert.match(html, /已经留下 1 笔记录/);
  assert.doesNotMatch(html, /合成未来账单/);
});
