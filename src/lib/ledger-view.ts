import type { Transaction, TransactionType } from "@/types";
import { categories, LEGACY_CATEGORY_MAP, normalizeCategoryPair } from "./categories";
import { cents, localDate } from "./dates";

export type LedgerFilters = {
  scope: "month" | "all" | "range";
  month: string;
  start: string;
  end: string;
  type: "all" | TransactionType;
  category: string;
  account: string;
  search: string;
};

function isMonth(value: string) {
  return /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value);
}

function isDate(value: string) {
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  return day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function categoryFilter(value: string) {
  const name = value.trim();
  const known = categories.some((item) => item.name === name) ||
    Object.hasOwn(LEGACY_CATEGORY_MAP, name);
  return known ? normalizeCategoryPair(name).category : "all";
}

export function parseLedgerFilters(
  params: URLSearchParams,
  today = localDate(),
): LedgerFilters {
  const reference = isDate(today) ? today : localDate();
  const requestedMonth = params.get("month") ?? "";
  const month = isMonth(requestedMonth) ? requestedMonth : reference.slice(0, 7);
  const start = params.get("start") ?? "";
  const end = params.get("end") ?? "";
  const validRange = isDate(start) && isDate(end) && start <= end;
  const scope = params.get("scope") === "all" ? "all" : validRange ? "range" : "month";
  const requestedType = params.get("type");
  const account = (params.get("account") ?? "").trim();

  return {
    scope,
    month,
    start: scope === "range" ? start : "",
    end: scope === "range" ? end : "",
    type: requestedType === "expense" || requestedType === "income" ? requestedType : "all",
    category: categoryFilter(params.get("category") ?? ""),
    account: account && account.length <= 100 && !/[\u0000-\u001f]/.test(account) ? account : "all",
    search: (params.get("q") ?? "").trim().slice(0, 150),
  };
}

function searchable(value: string) {
  return value.normalize("NFKC").trim().toLowerCase();
}

export function selectLedgerRows(rows: Transaction[], filters: LedgerFilters): Transaction[] {
  const query = searchable(filters.search);
  return rows.filter((row) => {
    if (filters.scope === "month" && !row.date.startsWith(`${filters.month}-`)) return false;
    if (filters.scope === "range" && (row.date < filters.start || row.date > filters.end)) return false;
    if (filters.type !== "all" && row.type !== filters.type) return false;
    const pair = normalizeCategoryPair(row.category, row.subcategory);
    if (filters.category !== "all" && pair.category !== categoryFilter(filters.category)) return false;
    if (filters.account !== "all" && (row.account?.trim() || "未指定") !== filters.account) return false;
    return !query || searchable([
      row.title, row.category, row.subcategory, pair.category, pair.subcategory,
      row.detail ?? "", row.merchant ?? "", row.account || "未指定", row.amount,
      (cents(row.amount) / 100).toFixed(2), row.date,
    ].join(" ")).includes(query);
  }).sort((a, b) => {
    const byDate = b.date.localeCompare(a.date);
    const byCreated = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    return byDate || (Number.isFinite(byCreated) ? byCreated : b.createdAt.localeCompare(a.createdAt));
  });
}

export function ledgerTotals(rows: Transaction[]) {
  let expense = 0;
  let income = 0;
  let expenseCount = 0;
  let incomeCount = 0;
  const recordedDates = new Set<string>();
  for (const row of rows) {
    recordedDates.add(row.date);
    if (row.type === "expense") {
      expense += cents(row.amount);
      expenseCount += 1;
    } else {
      income += cents(row.amount);
      incomeCount += 1;
    }
  }
  return { expense, income, balance: income - expense, expenseCount, incomeCount, recordedDays: recordedDates.size };
}

export function ledgerHref(filters: Partial<LedgerFilters>): string {
  const params = new URLSearchParams();
  if (filters.scope === "all") params.set("scope", "all");
  else if (filters.scope !== "month" && filters.start && filters.end) {
    params.set("start", filters.start);
    params.set("end", filters.end);
  } else if (filters.month) params.set("month", filters.month);
  if (filters.type && filters.type !== "all") params.set("type", filters.type);
  if (filters.category && filters.category !== "all") params.set("category", filters.category);
  if (filters.account && filters.account !== "all") params.set("account", filters.account);
  if (filters.search?.trim()) params.set("q", filters.search.trim());
  const query = params.toString();
  return query ? `/bills?${query}` : "/bills";
}
