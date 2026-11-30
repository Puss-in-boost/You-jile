import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HabitsTab } from "../src/components/insights/InsightTabs";
import { EntryModal } from "../src/components/EntryModal";
import { dailyLedger, spendingCalendar } from "../src/lib/stats";
import type { Transaction } from "../src/types";

function transaction(overrides: Partial<Transaction>): Transaction {
  return {
    id: "expense-1",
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

function renderHabits(rows: Transaction[]) {
  return renderToStaticMarkup(createElement(HabitsTab, {
    month: "2026-05",
    calendar: spendingCalendar(rows, "2026-05"),
    recurring: [],
    recurringTotal: 0,
    merchants: [],
    anomalies: [],
    rows,
    onEdit: () => {},
    onAdd: () => {},
  }));
}

test("daily ledger lists only the selected date and separates income from expense in cents", () => {
  const rows = [
    transaction({ id: "coffee", amount: "18.5" }),
    transaction({ id: "salary", type: "income", category: "收入", amount: "8500.00", createdAt: "2026-05-18T09:00:00.000Z" }),
    transaction({ id: "small", amount: "0.10" }),
    transaction({ id: "other-day", date: "2026-05-19", amount: "999.99" }),
    transaction({ id: "other-month", date: "2026-04-18", amount: "999.99" }),
  ];
  const before = structuredClone(rows);
  const day = dailyLedger(rows, "2026-05-18");
  assert.deepEqual(day.rows.map((row) => row.id), ["salary", "coffee", "small"]);
  assert.equal(day.expense, 1860);
  assert.equal(day.income, 850000);
  assert.equal(day.expenseCount, 2);
  assert.equal(day.incomeCount, 1);
  assert.deepEqual(rows, before);
});

test("empty date has no stale rows or totals", () => {
  assert.deepEqual(dailyLedger([transaction({})], "2026-05-19"), {
    rows: [], expense: 0, income: 0, expenseCount: 0, incomeCount: 0,
  });
});

test("day details follow edited amounts, moved dates and deletion without changing original rows", () => {
  const original = transaction({});
  const edited = { ...original, amount: "28.60", type: "income" as const };
  assert.equal(dailyLedger([edited], original.date).expense, 0);
  assert.equal(dailyLedger([edited], original.date).income, 2860);
  assert.equal(dailyLedger([{ ...edited, date: "2026-05-19" }], original.date).rows.length, 0);
  assert.equal(dailyLedger([], original.date).rows.length, 0);
  assert.equal(original.amount, "18.50");
  assert.equal(original.type, "expense");
});

test("calendar marks income while keeping heat and expense statistics independent", () => {
  const calendar = spendingCalendar([
    transaction({}),
    transaction({ id: "salary", date: "2026-05-25", type: "income", amount: "8500.00" }),
    transaction({ id: "refund", type: "income", amount: "18.50", title: "合成退款" }),
  ], "2026-05");
  assert.equal(calendar.days[17].total, 1850);
  assert.equal(calendar.days[17].count, 1);
  assert.equal(calendar.days[17].income, 1850);
  assert.equal(calendar.days[24].total, 0);
  assert.equal(calendar.days[24].count, 0);
  assert.equal(calendar.days[24].income, 850000);
  assert.equal(calendar.days[24].incomeCount, 1);
  assert.equal(calendar.highest?.day, 18);
  assert.equal(calendar.max, 1850);
  assert.equal(calendar.zeroSpendDays, 30);
});

test("habits renders all bill details and distinct amounts for a mixed day", () => {
  const html = renderHabits([
    transaction({}),
    transaction({ id: "income", title: "合成工资", type: "income", category: "收入", amount: "8500.00" }),
    transaction({ id: "old", date: "2026-04-18", title: "上月账单不得混入" }),
  ]);
  assert.match(html, /编辑合成咖啡，支出 18.50 元/);
  assert.match(html, /编辑合成工资，收入 8,500.00 元/);
  assert.doesNotMatch(html, /上月账单不得混入/);
  assert.match(html, /aria-controls="calendar-day-ledger"/);
  assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
});

test("income-only day selects its bills and shows income feedback", () => {
  const html = renderHabits([transaction({ id: "refund", date: "2026-05-25", title: "合成退款", type: "income", category: "收入" })]);
  assert.match(html, /5月25日的账单/);
  assert.match(html, /编辑合成退款，收入 18.50 元/);
  assert.match(html, /钱包收到了补给/);
  assert.match(html, /yj-calendar-income-dot/);
  assert.doesNotMatch(html, /这天还没有账单/);
});

test("empty month retains a selectable date and offers dated entry without zero-spend claims", () => {
  const html = renderHabits([]);
  assert.match(html, /5月1日的账单/);
  assert.match(html, /这天还没有账单/);
  assert.match(html, /记这天一笔/);
  assert.doesNotMatch(html, /零支出/);
});

test("entry defaults to selected calendar date while existing transactions retain their date", () => {
  const props = {
    busy: false,
    defaultDate: "2026-05-01",
    onClose: () => {},
    onSave: async () => ({ ok: true }),
    onDelete: async () => {},
  };
  const fresh = renderToStaticMarkup(createElement(EntryModal, props));
  assert.match(fresh, /type="date"[^>]*value="2026-05-01"/);
  const editing = renderToStaticMarkup(createElement(EntryModal, { ...props, initial: transaction({}) }));
  assert.match(editing, /type="date"[^>]*value="2026-05-18"/);
});
