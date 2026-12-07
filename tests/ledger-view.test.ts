import { test } from "node:test";
import assert from "node:assert/strict";
import { ledgerHref, ledgerTotals, parseLedgerFilters, selectLedgerRows } from "../src/lib/ledger-view";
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

function filters(query = "") {
  return parseLedgerFilters(new URLSearchParams(query), "2026-12-01");
}

test("ledger filters default to the supplied current month and omit inactive constraints", () => {
  assert.deepEqual(filters(), {
    scope: "month", month: "2026-12", start: "", end: "", type: "all",
    category: "all", account: "all", search: "",
  });
});

test("invalid URL values fall back safely and search and account inputs are bounded", () => {
  const result = filters(`month=2026-13&type=refund&category=unknown&account=${"x".repeat(101)}&q=%20coffee%20`);
  assert.equal(result.month, "2026-12");
  assert.equal(result.type, "all");
  assert.equal(result.category, "all");
  assert.equal(result.account, "all");
  assert.equal(result.search, "coffee");
  assert.equal(filters("category=__proto__&account=%00").category, "all");
  assert.equal(filters("account=%00").account, "all");
  assert.equal(filters(`q=${"q".repeat(151)}`).search.length, 150);
});

test("custom ranges validate calendar dates and include both endpoints", () => {
  const range = filters("start=2024-02-29&end=2024-03-01");
  assert.equal(range.scope, "range");
  assert.deepEqual(selectLedgerRows([
    transaction({ id: "before", date: "2024-02-28" }),
    transaction({ id: "start", date: "2024-02-29" }),
    transaction({ id: "end", date: "2024-03-01" }),
    transaction({ id: "after", date: "2024-03-02" }),
  ], range).map((row) => row.id), ["end", "start"]);
  for (const query of [
    "scope=range&start=2026-02-29&end=2026-03-01",
    "start=2026-04-31&end=2026-05-01",
    "start=2026-12-02&end=2026-12-01",
    "scope=range&start=2026-12-01",
    "start=0000-01-01&end=2026-12-01",
  ]) {
    assert.equal(filters(query).scope, "month", query);
    assert.equal(filters(query).start, "", query);
    assert.equal(filters(query).end, "", query);
  }
});

test("all-history scope takes precedence over incidental range parameters", () => {
  const all = filters("scope=all&start=2026-12-01&end=2026-12-01");
  assert.equal(all.scope, "all");
  assert.equal(all.start, "");
  assert.equal(selectLedgerRows([transaction({ date: "2025-01-01" })], all).length, 1);
});

test("historical categories normalize for filtering while preserving original fields", () => {
  const rows = [
    transaction({ id: "old", category: "生活缴费", subcategory: "宽带网络", amount: "59.90" }),
    transaction({ id: "new", category: "居住", subcategory: "通信网络", amount: "39.90" }),
    transaction({ id: "other" }),
  ];
  const before = structuredClone(rows);
  assert.equal(filters("category=生活缴费").category, "居住");
  const selected = selectLedgerRows(rows, filters("category=居住"));
  assert.deepEqual(selected.map((row) => row.id), ["old", "new"]);
  assert.equal(ledgerTotals(selected).expense, 9980);
  assert.deepEqual(rows, before);
  assert.equal(selected[0], rows[0]);
});

test("new category filters include moved historical insurance and government bills", () => {
  const rows = [
    transaction({ id: "old-insurance", category: "居住", subcategory: "保险保障", amount: "80.00" }),
    transaction({ id: "old-government", category: "生活缴费", subcategory: "政务服务", amount: "20.00" }),
    transaction({ id: "home", category: "居住", subcategory: "水电燃气", amount: "30.00" }),
  ];
  const before = structuredClone(rows);
  const selected = selectLedgerRows(rows, filters("category=生活服务"));
  assert.deepEqual(selected.map((row) => row.id), ["old-insurance", "old-government"]);
  assert.equal(ledgerTotals(selected).expense, 10000);
  assert.deepEqual(rows, before);
});

test("search normalizes full width, surrounding whitespace and case and includes canonical labels", () => {
  const rows = [transaction({ title: "ＣＯＦＦＥＥ Beans", merchant: "Synthetic Cafe", detail: "拿铁" })];
  assert.equal(selectLedgerRows(rows, filters("q=%20coffee%20%20")).length, 1);
  assert.equal(selectLedgerRows(rows, filters("q=synthetic%20cafe")).length, 1);
  assert.equal(selectLedgerRows(rows, filters("q=18.50")).length, 1);
  assert.equal(selectLedgerRows(rows, filters("q=拿铁")).length, 1);
  assert.equal(selectLedgerRows([transaction({ category: "生活缴费" })], filters("q=居住")).length, 1);
});

test("type, month and unspecified account filters compose", () => {
  const rows = [
    transaction({ id: "match", type: "income", account: "", category: "收入", amount: "20.00" }),
    transaction({ id: "expense", account: "" }),
    transaction({ id: "account", type: "income", account: "微信" }),
    transaction({ id: "month", type: "income", account: "", date: "2026-11-30" }),
  ];
  assert.deepEqual(selectLedgerRows(rows, filters("type=income&account=未指定")).map((row) => row.id), ["match"]);
});

test("selection sorts by date then actual creation time without changing source order", () => {
  const rows = [
    transaction({ id: "offset", createdAt: "2026-12-01T09:00:00+08:00" }),
    transaction({ id: "later", createdAt: "2026-12-01T02:00:00Z" }),
    transaction({ id: "new-day", date: "2026-12-02", createdAt: "2026-11-30T00:00:00Z" }),
    transaction({ id: "same-time", createdAt: "2026-12-01T02:00:00Z" }),
  ];
  const before = structuredClone(rows);
  assert.deepEqual(selectLedgerRows(rows, filters()).map((row) => row.id), ["new-day", "later", "same-time", "offset"]);
  assert.deepEqual(rows, before);
});

test("totals use integer cents, separate recorded refunds as income and count distinct dates", () => {
  const rows = [
    transaction({ amount: "0.10" }),
    transaction({ id: "small", amount: "0.20" }),
    transaction({ id: "refund", type: "income", amount: "18.50", category: "收入", subcategory: "报销退款", date: "2026-12-02" }),
  ];
  assert.deepEqual(ledgerTotals(rows), {
    expense: 30, income: 1850, balance: 1820, expenseCount: 2, incomeCount: 1, recordedDays: 2,
  });
  assert.deepEqual(ledgerTotals([]), {
    expense: 0, income: 0, balance: 0, expenseCount: 0, incomeCount: 0, recordedDays: 0,
  });
});

test("ledger links round-trip active filters and preserve a month override over stale ranges", () => {
  const original = filters("start=2026-11-01&end=2026-12-01&type=income&category=收入&account=支付宝&q=%20refund%20");
  assert.deepEqual(filters(ledgerHref(original).split("?")[1]), original);
  assert.equal(ledgerHref({}), "/bills");
  assert.equal(ledgerHref({ scope: "all", type: "all", category: "all", account: "all", search: " " }), "/bills?scope=all");
  const month = filters(ledgerHref({ ...original, scope: "month", month: "2026-10" }).split("?")[1]);
  assert.equal(month.scope, "month");
  assert.equal(month.month, "2026-10");
  assert.equal(month.start, "");
});

test("filtered totals and exported rows refer to the same ledger selection", () => {
  const selected = selectLedgerRows([
    transaction({ id: "expense", title: "include-expense", amount: "0.10" }),
    transaction({ id: "income", type: "income", title: "exclude-income", amount: "500.00" }),
    transaction({ id: "old", title: "exclude-old", date: "2026-11-30" }),
  ], filters("type=expense"));
  const csv = transactionCSV(selected);
  assert.equal(ledgerTotals(selected).expense, 10);
  assert.match(csv, /include-expense/);
  assert.doesNotMatch(csv, /exclude-income|exclude-old/);
  assert.equal(csv.split("\r\n").length, 2);
});
