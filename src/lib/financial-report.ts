import type { Transaction } from "@/types";
import { getCategory, normalizeCategoryPair } from "./categories";
import { cents, localDate, shiftMonth } from "./dates";
import { ledgerTotals } from "./ledger-view";

export type ReportMode = "month" | "year" | "custom";
export type ReportSelection = { mode: ReportMode; start: string; end: string };
export type ReportPeriod = {
  start: string;
  end: string;
  label: string;
  days: number;
  partial: boolean;
  previousStart: string;
  previousEnd: string;
  comparisonLabel: string;
};

const dayMilliseconds = 86_400_000;

function dayNumber(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  return Date.UTC(year, month - 1, day) / dayMilliseconds;
}

function dateFromDay(day: number) {
  return new Date(day * dayMilliseconds).toISOString().slice(0, 10);
}

function validDate(date: string) {
  return (
    /^[1-9]\d{3}-(0[1-9]|1[0-2])-\d{2}$/.test(date) &&
    dateFromDay(dayNumber(date)) === date
  );
}

function lastDay(month: string) {
  const [year, value] = month.split("-").map(Number);
  return new Date(Date.UTC(year, value, 0)).toISOString().slice(0, 10);
}

function matchingDay(date: string, month: string) {
  const candidate = `${month}-${date.slice(8)}`;
  return candidate > lastDay(month) ? lastDay(month) : candidate;
}

export function reportPeriod(
  selection: ReportSelection,
  month: string,
  today = localDate(),
): ReportPeriod {
  if (!validDate(today) || !validDate(`${month}-01`))
    throw new Error("请选择有效的报表日期");
  let start: string;
  let end: string;
  let previousStart: string;
  let previousEnd: string;
  let label: string;
  let comparisonLabel: string;
  let partial = false;

  if (selection.mode === "custom") {
    start = selection.start;
    end = selection.end;
    if (!validDate(start) || !validDate(end))
      throw new Error("请填写完整、有效的起止日期");
    if (start > end) throw new Error("开始日期不能晚于结束日期");
    if (end > today) throw new Error("结束日期请选择今天或更早的日期");
    const days = dayNumber(end) - dayNumber(start) + 1;
    if (days > 3660)
      throw new Error("一次最多查看 10 年的记录，请缩小日期范围");
    previousEnd = dateFromDay(dayNumber(start) - 1);
    previousStart = dateFromDay(dayNumber(start) - days);
    label = `${start} 至 ${end}`;
    comparisonLabel = "上一等长时段";
  } else if (selection.mode === "year") {
    const year = month.slice(0, 4);
    start = `${year}-01-01`;
    if (start > today) throw new Error("请选择今年或更早的年份");
    end = `${year}-12-31`;
    partial = end > today;
    if (partial) end = today;
    const previousYear = String(Number(year) - 1);
    previousStart = `${previousYear}-01-01`;
    previousEnd = partial
      ? matchingDay(end, `${previousYear}-${end.slice(5, 7)}`)
      : `${previousYear}-12-31`;
    label = `${Number(year)} 年${partial ? " · 截至今天" : "全年"}`;
    comparisonLabel = partial ? "上年同期" : "上年全年";
  } else {
    start = `${month}-01`;
    if (start > today) throw new Error("请选择本月或更早的月份");
    end = lastDay(month);
    partial = end > today;
    if (partial) end = today;
    const previousMonth = shiftMonth(month, -1);
    previousStart = `${previousMonth}-01`;
    previousEnd = partial
      ? matchingDay(end, previousMonth)
      : lastDay(previousMonth);
    label = `${Number(month.slice(0, 4))} 年 ${Number(month.slice(5))} 月${partial ? " · 截至今天" : ""}`;
    comparisonLabel = partial ? "上月同期" : "上月整月";
  }

  if (!validDate(previousStart) || !validDate(previousEnd))
    throw new Error("所选日期过早，请选择 1001 年或更晚的时段");

  return {
    start,
    end,
    label,
    partial,
    days: dayNumber(end) - dayNumber(start) + 1,
    previousStart,
    previousEnd,
    comparisonLabel,
  };
}

export type ReportCategory = {
  name: string;
  emoji: string;
  total: number;
  count: number;
};

function categoryGroups(
  rows: Transaction[],
  type: Transaction["type"],
): ReportCategory[] {
  const groups = new Map<string, ReportCategory>();
  for (const row of rows) {
    if (row.type !== type) continue;
    const pair = normalizeCategoryPair(row.category, row.subcategory);
    const name = pair.category;
    const item = groups.get(name) ?? {
      name,
      emoji: getCategory(name).emoji,
      total: 0,
      count: 0,
    };
    item.total += cents(row.amount);
    item.count += 1;
    groups.set(name, item);
  }
  return [...groups.values()].sort(
    (a, b) => b.total - a.total || a.name.localeCompare(b.name),
  );
}

export function financialReport(rows: Transaction[], period: ReportPeriod) {
  const selected = rows.filter(
    (row) => row.date >= period.start && row.date <= period.end,
  );
  const previousRows = rows.filter(
    (row) => row.date >= period.previousStart && row.date <= period.previousEnd,
  );
  const totals = ledgerTotals(selected);
  const previous = ledgerTotals(previousRows);
  const accountMap = new Map<string, Transaction[]>();
  for (const row of selected) {
    const name = row.account?.trim() || "未指定";
    const accountRows = accountMap.get(name) ?? [];
    accountRows.push(row);
    accountMap.set(name, accountRows);
  }
  const accounts = [...accountMap]
    .map(([name, accountRows]) => ({
      name,
      ...ledgerTotals(accountRows),
      count: accountRows.length,
    }))
    .sort(
      (a, b) =>
        b.expense - a.expense ||
        b.income - a.income ||
        a.name.localeCompare(b.name),
    );
  const monthly = period.days > 62;
  const buckets: Array<{
    start: string;
    end: string;
    label: string;
    expense: number;
    income: number;
    count: number;
  }> = [];
  let cursor = period.start;
  while (cursor <= period.end) {
    const end = monthly
      ? [lastDay(cursor.slice(0, 7)), period.end].sort()[0]
      : cursor;
    const bucketRows = selected.filter(
      (row) => row.date >= cursor && row.date <= end,
    );
    const bucketTotals = ledgerTotals(bucketRows);
    buckets.push({
      start: cursor,
      end,
      label: monthly ? cursor.slice(0, 7) : cursor.slice(5),
      expense: bucketTotals.expense,
      income: bucketTotals.income,
      count: bucketRows.length,
    });
    cursor = monthly
      ? `${shiftMonth(cursor.slice(0, 7), 1)}-01`
      : dateFromDay(dayNumber(cursor) + 1);
  }
  const largest = selected
    .filter((row) => row.type === "expense")
    .sort(
      (a, b) =>
        cents(b.amount) - cents(a.amount) ||
        b.date.localeCompare(a.date) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 5);
  const dayCounts = new Map<string, number>();
  for (const row of selected)
    dayCounts.set(row.date, (dayCounts.get(row.date) ?? 0) + 1);
  const busiestDay = [...dayCounts].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )[0];
  return {
    selected,
    totals,
    previous,
    accounts,
    buckets,
    monthly,
    largest,
    expenses: categoryGroups(selected, "expense"),
    incomes: categoryGroups(selected, "income"),
    averageDailyExpense: Math.round(totals.expense / period.days),
    expenseChange: totals.expense - previous.expense,
    expensePercent:
      previous.expense > 0
        ? Math.round(
            ((totals.expense - previous.expense) / previous.expense) * 100,
          )
        : null,
    busiestDay: busiestDay
      ? { date: busiestDay[0], count: busiestDay[1] }
      : null,
  };
}
