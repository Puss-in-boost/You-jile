import { test } from "node:test";
import assert from "node:assert/strict";
import { transactionCSV } from "../src/lib/ledger-csv";
import type { Transaction } from "../src/types";

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "synthetic-1", userId: "synthetic-user", type: "expense", amount: "18.50",
    category: "餐饮", subcategory: "饮料", emoji: "🥤", title: "合成咖啡", date: "2026-12-01",
    source: "manual", account: "微信", createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:00:00.000Z", ...overrides,
  };
}

test("CSV preserves the existing nine-column profile export with BOM and CRLF", () => {
  const rows = [transaction({ detail: "拿铁", merchant: "合成商家" })];
  assert.equal(transactionCSV(rows), '\uFEFF"日期","类型","金额","一级分类","细分类","商品细分","商家","标题","账户"\r\n"2026-12-01","支出","18.50","餐饮","零食饮料","拿铁","合成商家","合成咖啡","微信"');
});

test("CSV exports legacy classifications under their current group and preserves source rows", () => {
  const rows = [
    transaction({ category: "居住", subcategory: "保险保障", amount: "80.25" }),
    transaction({ id: "legacy-alcohol", subcategory: "酒水", title: "合成威士忌" }),
  ];
  const before = structuredClone(rows);
  const csv = transactionCSV(rows);
  assert.match(csv, /"生活服务","保险保障","","","合成咖啡"/);
  assert.match(csv, /"餐饮","酒水","","","合成威士忌"/);
  assert.deepEqual(rows, before);
});

test("empty export contains its header and income preserves its type and original amount", () => {
  assert.equal(transactionCSV([]).split("\r\n").length, 1);
  const csv = transactionCSV([transaction({ type: "income", amount: "0.1", subcategory: "", account: "" })]);
  assert.match(csv, /"2026-12-01","收入","0.1"/);
});

test("CSV quotes commas, double quotes and multiline text without changing the transaction", () => {
  const rows = [transaction({ title: '咖啡,"燕麦"\n第二行', merchant: "合成,商家", detail: "手冲\r\n冷饮" })];
  const before = structuredClone(rows);
  const csv = transactionCSV(rows);
  assert.ok(csv.includes('"咖啡,""燕麦""\n第二行"'));
  assert.ok(csv.includes('"合成,商家"'));
  assert.ok(csv.includes('"手冲\r\n冷饮"'));
  assert.deepEqual(rows, before);
});

test("CSV protects formula prefixes including leading whitespace and control characters", () => {
  for (const dangerous of ["=SUM(1,2)", "+1+1", "-1+1", "@SUM(A1)", "  =1+1", "\t=1+1", "\rtext", "\ntext", "\uFEFF=1+1"]) {
    const csv = transactionCSV([transaction({ title: dangerous, merchant: dangerous })]);
    const protectedText = `"'${dangerous.replace(/"/g, '""')}"`;
    assert.ok(csv.includes(protectedText), JSON.stringify(dangerous));
  }
});
