import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CategoryDrilldown } from "../src/components/insights/CategoryDrilldown";
import { buildCategoryDrilldown } from "../src/lib/category-drilldown";
import { summarize } from "../src/lib/stats";
import type { Transaction } from "../src/types";

function transaction(overrides: Partial<Transaction>): Transaction {
  return {
    id: "synthetic-expense",
    userId: "synthetic-user",
    type: "expense",
    amount: "18.50",
    category: "餐饮",
    subcategory: "饮料",
    emoji: "🥤",
    title: "合成咖啡",
    date: "2026-05-18",
    source: "manual",
    account: "微信",
    createdAt: "2026-05-18T08:00:00.000Z",
    updatedAt: "2026-05-18T08:00:00.000Z",
    ...overrides,
  };
}

test("category details include legacy top-level aliases and match summary totals", () => {
  const rows = [
    transaction({ id: "legacy", category: "生活缴费", subcategory: "话费流量", amount: "20.10" }),
    transaction({ id: "current", category: "居住", subcategory: "通信网络", amount: "30.20" }),
    transaction({ id: "utility", category: "居住", subcategory: "水电燃气", amount: "50.00" }),
    transaction({ id: "income", category: "居住", type: "income", amount: "999.00" }),
    transaction({ id: "other-month", category: "生活缴费", date: "2026-04-18", amount: "999.00" }),
    transaction({ id: "food" }),
  ];
  const detail = buildCategoryDrilldown(rows, "2026-05", { category: "居住" });
  const group = summarize(rows, "2026-05").groups.find((item) => item.name === "居住");
  assert.equal(detail.categoryTotal, 10030);
  assert.equal(detail.selectedTotal, group?.total);
  assert.deepEqual(detail.selectedRows.map((row) => row.id), ["legacy", "current", "utility"]);
  assert.deepEqual(detail.subcategories.map(({ name, total, count }) => ({ name, total, count })), [
    { name: "通信网络", total: 5030, count: 2 },
    { name: "水电燃气", total: 5000, count: 1 },
  ]);
});

test("legacy category and subcategory aliases share the same canonical detail", () => {
  const rows = [
    transaction({ id: "legacy-category", category: "咖啡饮品", subcategory: "", amount: "18.50" }),
    transaction({ id: "legacy-subcategory", subcategory: "咖啡饮品", amount: "22.00" }),
    transaction({ id: "legacy-tea", subcategory: "奶茶茶饮", amount: "0.10" }),
    transaction({ id: "current", amount: "0.20" }),
    transaction({ id: "meal", subcategory: "正餐", amount: "50.00" }),
  ];
  const detail = buildCategoryDrilldown(rows, "2026-05", { category: "餐饮", subcategory: "零食饮料" });
  assert.equal(detail.categoryTotal, 9080);
  assert.equal(detail.selectedTotal, 4080);
  assert.equal(detail.selectedRows.length, 4);
  assert.equal(detail.subcategories.filter((item) => item.name === "零食饮料").length, 1);
  assert.equal(detail.subcategories.find((item) => item.name === "零食饮料")?.count, 4);
  const legacySelection = buildCategoryDrilldown(rows, "2026-05", {
    category: "咖啡饮品", subcategory: "咖啡饮品",
  });
  assert.deepEqual(legacySelection.drill, { category: "餐饮", subcategory: "零食饮料" });
  assert.deepEqual(legacySelection.selectedRows, detail.selectedRows);
});

test("unclassified detail uses the same normalized subcategory as its grouping", () => {
  const rows = [
    transaction({ id: "empty", subcategory: "", amount: "0.10" }),
    transaction({ id: "unknown", subcategory: "旧版不存在的细类", amount: "0.20" }),
    transaction({ id: "current", amount: "12.30" }),
  ];
  const detail = buildCategoryDrilldown(rows, "2026-05", { category: "餐饮", subcategory: "未细分" });
  assert.equal(detail.selectedTotal, 30);
  assert.deepEqual(detail.selectedRows.map((row) => row.id), ["empty", "unknown"]);
  assert.equal(detail.subcategories.find((item) => item.name === "未细分")?.total, 30);
  const invalidSelection = buildCategoryDrilldown(rows, "2026-05", {
    category: "餐饮", subcategory: "其他不存在的细类",
  });
  assert.equal(invalidSelection.selectedRows.length, 0);
});

test("merchant grouping uses the complete normalized subcategory selection", () => {
  const rows = [
    transaction({ id: "legacy", category: "生活缴费", subcategory: "话费流量", amount: "20.10", merchant: " 合成运营商 " }),
    transaction({ id: "current", category: "居住", subcategory: "通信网络", amount: "30.20", merchant: "合成运营商" }),
    transaction({ id: "fallback", category: "居住", subcategory: "宽带网络", amount: "10.30", merchant: "", title: "合成宽带" }),
    transaction({ id: "other-subcategory", category: "居住", subcategory: "水电燃气", amount: "999.00", merchant: "合成运营商" }),
  ];
  const detail = buildCategoryDrilldown(rows, "2026-05", { category: "居住", subcategory: "通信网络" });
  assert.equal(detail.selectedTotal, 6060);
  assert.deepEqual(detail.merchants.map(({ name, total, count }) => ({ name, total, count })), [
    { name: "合成运营商", total: 5030, count: 2 },
    { name: "合成宽带", total: 1030, count: 1 },
  ]);
  assert.equal(detail.merchants.reduce((sum, item) => sum + item.total, 0), detail.selectedTotal);
});

test("unknown historical categories use the same other-category fallback as summaries", () => {
  const rows = [
    transaction({ id: "unknown", category: "未收录的历史分类", subcategory: "", amount: "1.10" }),
    transaction({ id: "other", category: "其他", subcategory: "其他支出", amount: "2.20" }),
  ];
  const detail = buildCategoryDrilldown(rows, "2026-05", { category: "其他" });
  assert.equal(detail.selectedTotal, 330);
  assert.equal(detail.selectedTotal, summarize(rows, "2026-05").groups[0].total);
  assert.equal(detail.selectedRows.length, 2);
});

test("normalized details retain original row references, amounts, direction and order", () => {
  const rows = [
    transaction({ id: "earlier", category: "咖啡饮品", subcategory: "咖啡饮品", amount: "0.10", date: "2026-05-17" }),
    transaction({ id: "morning", amount: "0.20" }),
    transaction({ id: "evening", amount: "0.30", createdAt: "2026-05-18T18:00:00.000Z" }),
  ];
  const before = structuredClone(rows);
  rows.forEach((row) => Object.freeze(row));
  Object.freeze(rows);
  const detail = buildCategoryDrilldown(rows, "2026-05", { category: "餐饮", subcategory: "零食饮料" });
  assert.deepEqual(detail.sortedRows.map((row) => row.id), ["evening", "morning", "earlier"]);
  assert.equal(detail.selectedTotal, 60);
  assert.strictEqual(detail.sortedRows[0], rows[2]);
  assert.strictEqual(detail.selectedRows[0], rows[0]);
  assert.deepEqual(rows, before);
});

test("empty detail has zero totals and no stale grouping or transactions", () => {
  const detail = buildCategoryDrilldown([transaction({})], "2026-04", { category: "餐饮", subcategory: "零食饮料" });
  assert.equal(detail.categoryTotal, 0);
  assert.equal(detail.selectedTotal, 0);
  assert.deepEqual(detail.subcategories, []);
  assert.deepEqual(detail.merchants, []);
  assert.deepEqual(detail.sortedRows, []);
});

test("the rendered detail shows canonical labels and includes original historical bills", () => {
  const markup = renderToStaticMarkup(createElement(CategoryDrilldown, {
    rows: [transaction({ title: "历史合成咖啡", category: "咖啡饮品", subcategory: "咖啡饮品" })],
    month: "2026-05",
    drill: { category: "咖啡饮品", subcategory: "咖啡饮品" },
    onBack: () => {},
    onClose: () => {},
    onOpenSubcategory: () => {},
    onEdit: () => {},
  }));
  assert.match(markup, /零食饮料 花在了哪里/);
  assert.match(markup, /返回餐饮细分/);
  assert.match(markup, /历史合成咖啡/);
  assert.match(markup, /18\.50/);
});

test("renamed food groups and alcohol include legacy bills without changing stored values", () => {
  const rows = [
    transaction({ id: "legacy-drink", subcategory: "饮料", amount: "10.00" }),
    transaction({ id: "legacy-alcohol", subcategory: "酒水", amount: "20.00" }),
    transaction({ id: "legacy-dessert", subcategory: "零食甜品", amount: "30.00" }),
    transaction({ id: "legacy-fresh", subcategory: "生鲜买菜", amount: "40.00" }),
    transaction({ id: "current-drink", subcategory: "零食饮料", amount: "5.00" }),
  ];
  const before = structuredClone(rows);
  const detail = buildCategoryDrilldown(rows, "2026-05", {
    category: "餐饮",
    subcategory: "零食饮料",
  });
  assert.equal(detail.selectedTotal, 4500);
  assert.deepEqual(detail.selectedRows.map((row) => row.id), [
    "legacy-drink", "legacy-dessert", "current-drink",
  ]);
  const alcohol = buildCategoryDrilldown(rows, "2026-05", {
    category: "餐饮",
    subcategory: "酒水",
  });
  assert.equal(alcohol.selectedTotal, 2000);
  assert.deepEqual(alcohol.selectedRows.map((row) => row.id), ["legacy-alcohol"]);
  assert.equal(detail.subcategories.find((item) => item.name === "食材生鲜")?.total, 4000);
  assert.deepEqual(rows, before);
});

test("insurance and government bills move into the shared life-services group", () => {
  const rows = [
    transaction({ id: "old-insurance", category: "居住", subcategory: "保险保障", amount: "50.00" }),
    transaction({ id: "old-government", category: "生活缴费", subcategory: "政务服务", amount: "60.00" }),
    transaction({ id: "current-service", category: "生活服务", subcategory: "保险保障", amount: "10.00" }),
    transaction({ id: "home-utility", category: "居住", subcategory: "水电燃气", amount: "20.00" }),
  ];
  const before = structuredClone(rows);
  const insurance = buildCategoryDrilldown(rows, "2026-05", {
    category: "生活服务",
    subcategory: "保险保障",
  });
  const government = buildCategoryDrilldown(rows, "2026-05", {
    category: "生活服务",
    subcategory: "政务服务",
  });
  assert.equal(insurance.selectedTotal, 6000);
  assert.deepEqual(insurance.selectedRows.map((row) => row.id), ["old-insurance", "current-service"]);
  assert.equal(government.selectedTotal, 6000);
  assert.equal(summarize(rows, "2026-05").groups.find((item) => item.name === "生活服务")?.total, 12000);
  assert.equal(summarize(rows, "2026-05").groups.find((item) => item.name === "居住")?.total, 2000);
  assert.deepEqual(rows, before);
});
