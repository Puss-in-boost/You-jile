import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FinancialReportTab } from "../src/components/insights/FinancialReportTab";
import { OverviewTab } from "../src/components/insights/InsightTabs";
import { financialReport, reportPeriod, type ReportSelection } from "../src/lib/financial-report";
import { monthlyReport } from "../src/lib/stats";
import { ledgerHref, ledgerTotals, parseLedgerFilters, selectLedgerRows } from "../src/lib/ledger-view";
import type { Transaction } from "../src/types";

const today = "2026-12-15";
const monthly: ReportSelection = { mode: "month", start: "", end: "" };
const yearly: ReportSelection = { mode: "year", start: "", end: "" };

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "synthetic-expense", userId: "synthetic-user", type: "expense", amount: "18.50",
    category: "餐饮", subcategory: "饮料", emoji: "🥤", title: "合成咖啡", date: "2026-12-01",
    source: "manual", account: "微信", createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:00:00.000Z", ...overrides,
  };
}

function custom(start: string, end: string): ReportSelection {
  return { mode: "custom", start, end };
}

function linkedRows(rows: Transaction[], href: string) {
  const params = new URL(href.replace(/&amp;/g, "&"), "https://synthetic.invalid").searchParams;
  return selectLedgerRows(rows, parseLedgerFilters(params, today));
}

function syntheticRows() {
  return [
    transaction({ id: "legacy-coffee", category: "咖啡饮品", subcategory: "", amount: "0.10", account: " 微信 " }),
    transaction({ id: "meal", subcategory: "正餐", amount: "0.20", account: "支付宝", date: "2026-12-02" }),
    transaction({ id: "legacy-internet", category: "生活缴费", subcategory: "宽带网络", amount: "59.90", account: "", date: "2026-12-02" }),
    transaction({ id: "refund", type: "income", category: "收入", subcategory: "报销退款", amount: "18.50", date: "2026-12-02" }),
    transaction({ id: "salary", type: "income", category: "收入", subcategory: "工资薪酬", amount: "8500.00", account: "银行卡", date: "2026-12-03" }),
    transaction({ id: "last-day", category: "交通", subcategory: "打车", amount: "10.00", account: "支付宝", date: today }),
    transaction({ id: "previous", amount: "100.00", date: "2026-11-15" }),
    transaction({ id: "previous-after-cutoff", amount: "9999.99", date: "2026-11-16" }),
    transaction({ id: "future", amount: "9999.99", date: "2026-12-16" }),
    transaction({ id: "another-month", amount: "9999.99", date: "2027-01-01" }),
  ];
}

test("current monthly report ends today and compares to the matching elapsed dates", () => {
  const period = reportPeriod(monthly, "2026-12", today);
  assert.deepEqual({
    start: period.start, end: period.end, days: period.days, partial: period.partial,
    previousStart: period.previousStart, previousEnd: period.previousEnd, comparisonLabel: period.comparisonLabel,
  }, {
    start: "2026-12-01", end: today, days: 15, partial: true,
    previousStart: "2026-11-01", previousEnd: "2026-11-15", comparisonLabel: "上月同期",
  });
  assert.match(period.label, /截至今天/);
  const report = financialReport(syntheticRows(), period);
  assert.equal(report.previous.expense, 10000);
  assert.equal(report.expenseChange, 7020 - 10000);
  assert.equal(report.expensePercent, -30);
});

test("monthly comparisons clamp the prior month to leap and non-leap February", () => {
  for (const [reference, expectedEnd, expectedDays] of [
    ["2024-03-30", "2024-02-29", 30],
    ["2025-03-30", "2025-02-28", 30],
    ["2024-02-15", "2024-01-15", 15],
    ["2026-01-01", "2025-12-01", 1],
  ] as const) {
    const period = reportPeriod(monthly, reference.slice(0, 7), reference);
    assert.equal(period.end, reference);
    assert.equal(period.previousEnd, expectedEnd);
    assert.equal(period.days, expectedDays);
    assert.equal(period.partial, true);
  }
});

test("historical months and the completed leap month compare entire calendar months", () => {
  const november = reportPeriod(monthly, "2026-11", today);
  assert.equal(november.start, "2026-11-01");
  assert.equal(november.end, "2026-11-30");
  assert.equal(november.days, 30);
  assert.equal(november.previousEnd, "2026-10-31");
  assert.equal(november.partial, false);
  assert.equal(november.comparisonLabel, "上月整月");
  const february = reportPeriod(monthly, "2024-02", "2024-02-29");
  assert.equal(february.end, "2024-02-29");
  assert.equal(february.days, 29);
  assert.equal(february.previousEnd, "2024-01-31");
  assert.equal(february.partial, false);
});

test("current annual report uses prior-year matching dates including leap-day clamping", () => {
  const annual = reportPeriod(yearly, "2026-12", today);
  assert.equal(annual.start, "2026-01-01");
  assert.equal(annual.end, today);
  assert.equal(annual.previousStart, "2025-01-01");
  assert.equal(annual.previousEnd, "2025-12-15");
  assert.equal(annual.comparisonLabel, "上年同期");
  assert.equal(annual.partial, true);
  const leap = reportPeriod(yearly, "2024-02", "2024-02-29");
  assert.equal(leap.days, 60);
  assert.equal(leap.previousEnd, "2023-02-28");
  const firstDay = reportPeriod(yearly, "2026-01", "2026-01-01");
  assert.equal(firstDay.days, 1);
  assert.equal(firstDay.previousStart, "2025-01-01");
  assert.equal(firstDay.previousEnd, "2025-01-01");
});

test("historical annual reports include all leap-year days and prior-year endpoints", () => {
  const annual = reportPeriod(yearly, "2024-05", today);
  assert.equal(annual.start, "2024-01-01");
  assert.equal(annual.end, "2024-12-31");
  assert.equal(annual.days, 366);
  assert.equal(annual.previousStart, "2023-01-01");
  assert.equal(annual.previousEnd, "2023-12-31");
  assert.equal(annual.partial, false);
  assert.equal(annual.comparisonLabel, "上年全年");
});

test("custom comparisons cover the immediately preceding equal-length period across leap days and years", () => {
  const leap = reportPeriod(custom("2024-02-27", "2024-03-01"), "2024-03", today);
  assert.equal(leap.days, 4);
  assert.equal(leap.previousStart, "2024-02-23");
  assert.equal(leap.previousEnd, "2024-02-26");
  assert.equal(leap.comparisonLabel, "上一等长时段");
  const newYear = reportPeriod(custom("2026-01-01", "2026-01-03"), "2026-01", today);
  assert.equal(newYear.days, 3);
  assert.equal(newYear.previousStart, "2025-12-29");
  assert.equal(newYear.previousEnd, "2025-12-31");
  const oneDay = reportPeriod(custom(today, today), "2026-12", today);
  assert.equal(oneDay.days, 1);
  assert.equal(oneDay.previousStart, "2026-12-14");
  assert.equal(oneDay.previousEnd, "2026-12-14");
});

test("invalid custom dates, reversed and future ranges and oversized requests are rejected", () => {
  for (const [start, end] of [
    ["", "2026-12-01"], ["2026-12-01", ""],
    ["2026-02-29", "2026-03-01"], ["2026-04-31", "2026-05-01"],
    ["2026-12-02", "2026-12-01"], ["2026-12-01", "2026-12-16"],
    ["2026-1-01", "2026-12-01"], ["0000-01-01", "2026-12-01"],
    ["2010-01-01", "2026-12-01"],
  ]) {
    assert.throws(() => reportPeriod(custom(start, end), "2026-12", today), Error, `${start} - ${end}`);
  }
  assert.throws(() => reportPeriod(monthly, "2026-13", today), /有效/);
  assert.throws(() => reportPeriod(monthly, "2027-01", today), /本月/);
  assert.throws(() => reportPeriod(yearly, "2027-01", today), /今年/);
  assert.throws(() => reportPeriod(monthly, "2026-12", "2026-02-29"), /有效/);
});

test("dates that would put the comparison outside supported years fail clearly", () => {
  assert.throws(() => reportPeriod(yearly, "1000-05", today), /日期过早/);
  assert.throws(() => reportPeriod(monthly, "1000-01", today), /日期过早/);
  assert.throws(() => reportPeriod(custom("1000-01-01", "1000-01-01"), "1000-01", today), /日期过早/);
  const supported = reportPeriod(yearly, "1001-05", today);
  assert.equal(supported.previousStart, "1000-01-01");
  assert.equal(supported.previousEnd, "1000-12-31");
});

test("summary totals, normalized categories and accounts agree with linked transaction selections", () => {
  const rows = syntheticRows();
  const period = reportPeriod(monthly, "2026-12", today);
  const report = financialReport(rows, period);
  assert.deepEqual(report.totals, {
    expense: 7020, income: 851850, balance: 844830,
    expenseCount: 4, incomeCount: 2, recordedDays: 4,
  });
  const allHref = ledgerHref({ start: period.start, end: period.end });
  assert.deepEqual(ledgerTotals(linkedRows(rows, allHref)), report.totals);
  for (const [type, groups] of [["expense", report.expenses], ["income", report.incomes]] as const) {
    const totals = ledgerTotals(linkedRows(rows, ledgerHref({ start: period.start, end: period.end, type })));
    assert.equal(totals[type], report.totals[type]);
    for (const group of groups) {
      const selected = linkedRows(rows, ledgerHref({ start: period.start, end: period.end, type, category: group.name }));
      assert.equal(ledgerTotals(selected)[type], group.total, group.name);
      assert.equal(selected.length, group.count, group.name);
      assert.ok(selected.every((row) => row.type === type));
    }
  }
  assert.equal(report.expenses.find((group) => group.name === "居住")?.total, 5990);
  assert.equal(report.expenses.find((group) => group.name === "餐饮")?.total, 30);
  for (const account of report.accounts) {
    const selected = linkedRows(rows, ledgerHref({ start: period.start, end: period.end, account: account.name }));
    const totals = ledgerTotals(selected);
    assert.equal(selected.length, account.count);
    assert.equal(totals.expense, account.expense);
    assert.equal(totals.income, account.income);
    assert.equal(totals.balance, account.balance);
  }
});

test("daily chart buckets include endpoints and every drill-down reconciles with its bars", () => {
  const rows = syntheticRows();
  const report = financialReport(rows, reportPeriod(monthly, "2026-12", today));
  assert.equal(report.monthly, false);
  assert.equal(report.buckets.length, 15);
  assert.equal(report.buckets[0].start, "2026-12-01");
  assert.equal(report.buckets.at(-1)?.end, today);
  for (const bucket of report.buckets) {
    const selected = linkedRows(rows, ledgerHref({ start: bucket.start, end: bucket.end }));
    const totals = ledgerTotals(selected);
    assert.equal(totals.expense, bucket.expense, bucket.start);
    assert.equal(totals.income, bucket.income, bucket.start);
    assert.equal(selected.length, bucket.count, bucket.start);
  }
  assert.equal(report.buckets.reduce((sum, bucket) => sum + bucket.expense, 0), report.totals.expense);
  assert.equal(report.buckets.reduce((sum, bucket) => sum + bucket.income, 0), report.totals.income);
  assert.equal(report.buckets.reduce((sum, bucket) => sum + bucket.count, 0), report.selected.length);
  assert.equal(report.averageDailyExpense, 468);
});

test("long custom periods use monthly buckets clipped to the selected endpoints", () => {
  const period = reportPeriod(custom("2024-01-15", "2024-03-17"), "2024-03", today);
  const rows = [
    transaction({ id: "excluded-before", date: "2024-01-14", amount: "999.00" }),
    transaction({ id: "first", date: "2024-01-15", amount: "0.10" }),
    transaction({ id: "leap", date: "2024-02-29", amount: "0.20" }),
    transaction({ id: "last", date: "2024-03-17", amount: "0.30" }),
    transaction({ id: "excluded-after", date: "2024-03-18", amount: "999.00" }),
  ];
  const report = financialReport(rows, period);
  assert.equal(period.days, 63);
  assert.equal(report.monthly, true);
  assert.deepEqual(report.buckets.map(({ start, end }) => ({ start, end })), [
    { start: "2024-01-15", end: "2024-01-31" },
    { start: "2024-02-01", end: "2024-02-29" },
    { start: "2024-03-01", end: "2024-03-17" },
  ]);
  for (const bucket of report.buckets) {
    assert.equal(ledgerTotals(linkedRows(rows, ledgerHref({ start: bucket.start, end: bucket.end }))).expense, bucket.expense);
  }
  assert.equal(report.totals.expense, 60);
  assert.equal(report.buckets.reduce((sum, bucket) => sum + bucket.expense, 0), 60);
});

test("recorded refunds remain income while the original expense keeps its full amount", () => {
  const rows = [
    transaction({ id: "expense", amount: "18.50" }),
    transaction({ id: "refund", amount: "18.50", type: "income", category: "收入", subcategory: "报销退款" }),
    transaction({ id: "income-same-category", amount: "1.00", type: "income", category: "餐饮" }),
  ];
  const report = financialReport(rows, reportPeriod(monthly, "2026-12", today));
  assert.equal(report.totals.expense, 1850);
  assert.equal(report.totals.income, 1950);
  assert.equal(report.totals.balance, 100);
  assert.equal(report.expenses.find((group) => group.name === "餐饮")?.total, 1850);
  assert.equal(report.incomes.find((group) => group.name === "收入")?.total, 1850);
  assert.deepEqual(report.largest.map((row) => row.id), ["expense"]);
  const income = linkedRows(rows, ledgerHref({ start: "2026-12-01", end: today, type: "income" }));
  assert.deepEqual(new Set(income.map((row) => row.id)), new Set(["refund", "income-same-category"]));
});

test("current monthly and annual selections exclude dates after the explicit reference day", () => {
  const rows = [
    transaction({ id: "today", date: today, amount: "0.10" }),
    transaction({ id: "tomorrow", date: "2026-12-16", amount: "999.00" }),
    transaction({ id: "future-income", date: "2026-12-31", type: "income", amount: "999.00" }),
    transaction({ id: "next-year", date: "2027-01-01", amount: "999.00" }),
  ];
  for (const selection of [monthly, yearly]) {
    const report = financialReport(rows, reportPeriod(selection, "2026-12", today));
    assert.deepEqual(report.selected.map((row) => row.id), ["today"]);
    assert.equal(report.totals.expense, 10);
    assert.equal(report.totals.income, 0);
    assert.equal(report.buckets.at(-1)?.end, today);
  }
});

test("empty and income-only reports have finite totals and no invented spending conclusions", () => {
  const period = reportPeriod(monthly, "2026-12", today);
  const empty = financialReport([], period);
  assert.deepEqual(empty.totals, { expense: 0, income: 0, balance: 0, expenseCount: 0, incomeCount: 0, recordedDays: 0 });
  assert.equal(empty.averageDailyExpense, 0);
  assert.equal(empty.expensePercent, null);
  assert.equal(empty.busiestDay, null);
  assert.deepEqual(empty.expenses, []);
  assert.deepEqual(empty.largest, []);
  const incomeOnly = financialReport([
    transaction({ id: "income", type: "income", category: "收入", amount: "100.00", date: "2026-12-02" }),
    transaction({ id: "zero-baseline", amount: "0.00", date: "2026-11-02" }),
  ], period);
  assert.equal(incomeOnly.totals.income, 10000);
  assert.equal(incomeOnly.totals.expense, 0);
  assert.equal(incomeOnly.expensePercent, null);
  assert.equal(incomeOnly.averageDailyExpense, 0);
  assert.deepEqual(incomeOnly.expenses, []);
  assert.deepEqual(incomeOnly.largest, []);
  assert.deepEqual(incomeOnly.busiestDay, { date: "2026-12-02", count: 1 });
});

test("editing amounts, moving dates, changing direction and deletion recompute all report evidence", () => {
  const period = reportPeriod(monthly, "2026-12", today);
  const original = transaction({ amount: "10.00" });
  const edited = { ...original, amount: "20.20" };
  assert.equal(financialReport([edited], period).totals.expense, 2020);
  const moved = { ...edited, date: "2026-11-15" };
  const movedReport = financialReport([moved], period);
  assert.equal(movedReport.totals.expense, 0);
  assert.equal(movedReport.previous.expense, 2020);
  assert.deepEqual(movedReport.expenses, []);
  assert.deepEqual(movedReport.accounts, []);
  const directionChanged = { ...edited, type: "income" as const };
  const directionReport = financialReport([directionChanged], period);
  assert.equal(directionReport.totals.expense, 0);
  assert.equal(directionReport.totals.income, 2020);
  assert.deepEqual(directionReport.largest, []);
  assert.deepEqual(directionReport.expenses, []);
  assert.equal(directionReport.incomes[0].total, 2020);
  assert.equal(financialReport([], period).selected.length, 0);
  assert.equal(original.amount, "10.00");
  assert.equal(original.type, "expense");
});

test("reporting does not mutate the source array, row fields, or original transaction references", () => {
  const rows = syntheticRows();
  const before = structuredClone(rows);
  rows.forEach((row) => Object.freeze(row));
  Object.freeze(rows);
  const report = financialReport(rows, reportPeriod(monthly, "2026-12", today));
  assert.deepEqual(rows, before);
  assert.strictEqual(report.selected[0], rows[0]);
  assert.ok(report.largest.every((row) => rows.includes(row)));
  assert.equal(rows[0].category, "咖啡饮品");
  assert.equal(rows[0].account, " 微信 ");
});

test("rendered report links reconcile summary, category, account and chart evidence", (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: new Date(`${today}T12:00:00+08:00`).getTime() });
  const rows = syntheticRows();
  const period = reportPeriod(monthly, "2026-12", today);
  const report = financialReport(rows, period);
  const markup = renderToStaticMarkup(createElement(FinancialReportTab, {
    rows, month: "2026-12", selection: monthly, dataReady: true,
    onChangeMonth: () => {}, onChangeSelection: () => {}, onEdit: () => {}, onExport: () => {},
  }));
  const links = [...markup.matchAll(/<a\b([^>]*?)href="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/g)]
    .map((match) => ({ href: match[2].replace(/&amp;/g, "&"), attributes: match[1] + match[3], text: match[4].replace(/<[^>]*>/g, "") }));
  const expense = links.find((link) => link.text.includes("已记录支出"));
  const income = links.find((link) => link.text.includes("已记录收入"));
  const balance = links.find((link) => link.text.includes("期间结余"));
  assert.ok(expense);
  assert.ok(income);
  assert.ok(balance);
  assert.equal(ledgerTotals(linkedRows(rows, expense.href)).expense, report.totals.expense);
  assert.equal(ledgerTotals(linkedRows(rows, income.href)).income, report.totals.income);
  assert.deepEqual(ledgerTotals(linkedRows(rows, balance.href)), report.totals);
  for (const group of report.expenses) {
    const link = links.find((candidate) => {
      const params = new URL(candidate.href, "https://synthetic.invalid").searchParams;
      return params.get("category") === group.name && params.get("type") === "expense";
    });
    assert.ok(link, group.name);
    assert.equal(ledgerTotals(linkedRows(rows, link.href)).expense, group.total);
  }
  for (const account of report.accounts) {
    const link = links.find((candidate) => new URL(candidate.href, "https://synthetic.invalid").searchParams.get("account") === account.name);
    assert.ok(link, account.name);
    const totals = ledgerTotals(linkedRows(rows, link.href));
    assert.equal(totals.expense, account.expense);
    assert.equal(totals.income, account.income);
  }
  const chartLinks = links.filter((link) => /aria-label="[^"]*至[^"]*查看明细/.test(link.attributes));
  assert.equal(chartLinks.length, report.buckets.length);
  for (let index = 0; index < report.buckets.length; index += 1) {
    const bucket = report.buckets[index];
    const totals = ledgerTotals(linkedRows(rows, chartLinks[index].href));
    assert.equal(totals.expense, bucket.expense);
    assert.equal(totals.income, bucket.income);
  }
  assert.match(markup, /退款沿用收入记录口径/);
  assert.match(markup, /按期间 15 个自然日计算/);
  assert.doesNotMatch(markup, /NaN|Infinity/);
});

test("incomplete ledger loading disables export and invalid periods show an error without stale summaries", (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: new Date(`${today}T12:00:00+08:00`).getTime() });
  const props = {
    rows: syntheticRows(), month: "2026-12", selection: monthly, dataReady: false,
    onChangeMonth: () => {}, onChangeSelection: () => {}, onEdit: () => {}, onExport: () => {},
  };
  const loading = renderToStaticMarkup(createElement(FinancialReportTab, props));
  assert.match(loading, /<button[^>]*disabled=""[^>]*>[\s\S]*?导出明细/);
  assert.match(loading, /正在核对账本/);
  const invalid = renderToStaticMarkup(createElement(FinancialReportTab, {
    ...props, dataReady: true, selection: custom("2026-12-16", "2026-12-15"),
  }));
  assert.match(invalid, /role="alert"/);
  assert.match(invalid, /开始日期不能晚于结束日期/);
  assert.doesNotMatch(invalid, /已记录支出|期间结余|收支走向/);
});


test("cross-year monthly chart labels identify each year without changing bucket links", (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: new Date(`${today}T12:00:00+08:00`).getTime() });
  const selection = custom("2025-12-01", "2026-12-01");
  const markup = renderToStaticMarkup(createElement(FinancialReportTab, {
    rows: [], month: "2026-12", selection, dataReady: true,
    onChangeMonth: () => {}, onChangeSelection: () => {}, onEdit: () => {}, onExport: () => {},
  }));
  assert.match(markup, /class="yj-report-chart-label">2025\/12<\/text>/);
  assert.match(markup, /class="yj-report-chart-label">2026\/1<\/text>/);
  assert.match(markup, /start=2026-01-01&amp;end=2026-01-31/);
});


test("current-month overview labels and amounts use the same elapsed comparison period", (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: new Date(`${today}T12:00:00+08:00`).getTime() });
  const rows = [
    transaction({ id: "current", date: "2026-12-01", amount: "24.60" }),
    transaction({ id: "previous-same-day", date: "2026-11-01", amount: "28.50" }),
    transaction({ id: "previous-later", date: "2026-11-30", amount: "2000.00" }),
  ];
  const report = monthlyReport(rows, "2026-12");
  const elapsed = financialReport(rows, reportPeriod(monthly, "2026-12", today));
  const markup = renderToStaticMarkup(createElement(OverviewTab, {
    stats: { expense: elapsed.totals.expense, income: 0, balance: -elapsed.totals.expense, groups: [] },
    month: "2026-12",
    report: { ...report, expenseChange: elapsed.totals.expense - elapsed.previous.expense, expensePercent: elapsed.expensePercent },
    monthPercent: elapsed.expensePercent,
    comparisonLabel: "上月同期",
    recurring: [], merchants: [], anomalies: [], onOpenCategory: () => {}, onChangeTab: () => {},
  }));
  assert.match(markup, /环比节奏/);
  assert.match(markup, /↓ 14%/);
  assert.match(markup, /截至今天与上月同期的已记录金额比较/);
  assert.match(markup, /比上月同期少 ¥3.90/);
  assert.doesNotMatch(markup, /上月整月|99%|¥1,675.20|比上月少 ¥1,675/);
});
