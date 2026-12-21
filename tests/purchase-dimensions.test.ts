import test from "node:test";
import assert from "node:assert/strict";
import { parseEntry } from "../src/lib/parser";
import { purchaseCrossStats } from "../src/lib/purchase-dimensions";
import { draftSchema } from "../src/lib/validation";
import type { Transaction } from "../src/types";

test("merchant does not force groceries over a concrete product", () => {
  const rules = [{id:"rule",keyword:"盒马",normalizedKeyword:"盒马",category:"餐饮",subcategory:"食材生鲜"}];
  for (const [input, subcategory, detail] of [
    ["30 盒马水果", "食材生鲜", "水果"],
    ["20 盒马调味料", "食材生鲜", "调味料"],
    ["40 盒马肉蛋奶", "食材生鲜", "肉蛋奶"],
    ["200 盒马威士忌", "酒水", "威士忌"],
    ["20 华润万家啤酒", "酒水", "啤酒"],
    ["40 小象超市洗衣液", "日用家居", ""],
  ]) {
    const row = parseEntry(input, rules);
    assert.equal(row.subcategory, subcategory, input);
    assert.equal(row.detail, detail, input);
    assert.ok(row.merchant);
    assert.equal(draftSchema.safeParse(row).success, true);
  }
  assert.equal(parseEntry("100 盒马", rules).subcategory, "食材生鲜");
});
test("specific user preference still wins over a product match", () => {
  const row = parseEntry("80 盒马威士忌", [{id:"r",keyword:"盒马威士忌",normalizedKeyword:"盒马威士忌",category:"其他",subcategory:"人情礼金"}]);
  assert.equal(row.subcategory, "人情礼金");
});

test("snacks and non-alcoholic drinks keep useful product details", () => {
  for (const [input, detail] of [
    ["18 星巴克拿铁", "咖啡"],
    ["20 买奶茶", "奶茶"],
    ["12 买饼干", "饼干"],
  ]) {
    const result = parseEntry(input, []);
    assert.equal(result.subcategory, "零食饮料", input);
    assert.equal(result.detail, detail, input);
  }
});
test("alcohol and cocktail mixers classify under alcohol with useful product details", () => {
  for (const [input, detail] of [
    ["200 买威士忌", "威士忌"],
    ["20 买啤酒", "啤酒"],
    ["15 买汤力水", "调酒辅料"],
    ["12 买苏打水", "调酒辅料"],
  ]) {
    const result = parseEntry(input, []);
    assert.equal(result.subcategory, "酒水", input);
    assert.equal(result.detail, detail, input);
  }
});
test("cross totals count each expense once and exclude other months/income", () => {
  const make = (input:string, id:string):Transaction => ({...parseEntry(input, [], new Date(2026,9,7)),id,userId:"u",createdAt:"",updatedAt:""});
  const rows = [make("30 盒马水果","1"),make("200 盒马威士忌","2"),make("20 山姆水果","3")];
  rows.push({...rows[0],id:"4",type:"income"},{...rows[0],id:"5",date:"2026-09-07"});
  const groups = purchaseCrossStats(rows,"2026-10");
  assert.equal(groups.length,3);
  assert.equal(groups.reduce((s,g)=>s+g.total,0),25000);
  assert.equal(groups.filter(g=>g.merchant==="盒马").length,2);
  assert.equal(purchaseCrossStats([{...rows[0],detail:undefined,merchant:undefined}],"2026-10")[0].detail,"未细分");
});

test("cross totals merge legacy categories into their canonical groups", () => {
  const row = (id: string, subcategory: string, amount: string): Transaction => ({
    id,
    userId: "synthetic-user",
    type: "expense",
    amount,
    category: "餐饮",
    subcategory,
    emoji: "🥤",
    title: "合成咖啡",
    date: "2026-10-04",
    source: "manual",
    account: "微信",
    merchant: "合成商家",
    detail: "饮料",
    createdAt: "2026-10-04T08:00:00.000Z",
    updatedAt: "2026-10-04T08:00:00.000Z",
  });
  const rows = [
    row("legacy", "饮料", "10.00"),
    row("current", "零食饮料", "5.00"),
  ];
  const before = structuredClone(rows);
  const groups = purchaseCrossStats(rows, "2026-10");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].category, "餐饮");
  assert.equal(groups[0].subcategory, "零食饮料");
  assert.equal(groups[0].total, 1500);
  assert.equal(groups[0].count, 2);
  assert.deepEqual(rows, before);
});
