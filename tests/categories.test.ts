import { test } from "node:test";
import assert from "node:assert/strict";
import { isSupportedCategoryPair, normalizeCategoryPair } from "../src/lib/categories";
import { draftSchema } from "../src/lib/validation";

test("legacy food and online-shopping groups map to the current hierarchy", () => {
  const pairs: Array<[string, string, string, string]> = [
    ["餐饮", "饮料", "餐饮", "零食饮料"],
    ["餐饮", "酒水", "餐饮", "零食饮料"],
    ["餐饮", "零食甜品", "餐饮", "零食饮料"],
    ["餐饮", "生鲜买菜", "餐饮", "食材生鲜"],
    ["购物", "其他购物", "购物", "网购平台"],
  ];
  for (const [category, subcategory, expectedCategory, expectedSubcategory] of pairs) {
    assert.deepEqual(normalizeCategoryPair(category, subcategory), {
      category: expectedCategory,
      subcategory: expectedSubcategory,
    });
    assert.equal(isSupportedCategoryPair(category, subcategory), true);
  }
});

test("moved insurance and government subcategories resolve under life services", () => {
  assert.deepEqual(normalizeCategoryPair("居住", "保险保障"), {
    category: "生活服务",
    subcategory: "保险保障",
  });
  assert.deepEqual(normalizeCategoryPair("生活缴费", "政务服务"), {
    category: "生活服务",
    subcategory: "政务服务",
  });
  assert.equal(isSupportedCategoryPair("居住", "保险保障"), true);
  assert.equal(isSupportedCategoryPair("生活缴费", "政务服务"), true);
});

test("unknown category pairs stay invalid for backup validation", () => {
  assert.equal(isSupportedCategoryPair("餐饮", "不存在的细类"), false);
  assert.equal(isSupportedCategoryPair("不存在的大类", ""), false);
});

test("legacy drafts remain valid for older saved records and API retries", () => {
  const legacyDraft = {
    type: "expense",
    amount: "18.50",
    category: "餐饮",
    subcategory: "饮料",
    title: "合成咖啡",
    date: "2026-12-01",
    source: "manual",
    account: "微信",
  };
  assert.equal(draftSchema.safeParse(legacyDraft).success, true);
  assert.equal(draftSchema.safeParse({ ...legacyDraft, subcategory: "不存在的细类" }).success, false);
});
