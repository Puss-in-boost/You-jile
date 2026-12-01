import type { Transaction } from "@/types";
import { normalizeCategoryPair } from "./categories";
import { cents } from "./dates";

export type InsightDrill = {
  category: string;
  subcategory?: string;
};

type BreakdownItem = {
  name: string;
  total: number;
  count: number;
  emoji: string;
};

function total(rows: Transaction[]) {
  return rows.reduce((sum, row) => sum + cents(row.amount), 0);
}

function groupRows(
  rows: Transaction[],
  nameFor: (row: Transaction) => string,
): BreakdownItem[] {
  const map = new Map<string, BreakdownItem>();
  for (const row of rows) {
    const name = nameFor(row).trim() || "未命名";
    const current = map.get(name);
    if (current) {
      current.total += cents(row.amount);
      current.count += 1;
    } else {
      map.set(name, {
        name,
        total: cents(row.amount),
        count: 1,
        emoji: row.emoji,
      });
    }
  }
  return [...map.values()].sort((a, b) => b.total - a.total);
}

export function buildCategoryDrilldown(
  rows: Transaction[],
  month: string,
  requestedDrill: InsightDrill,
) {
  const pair = normalizeCategoryPair(requestedDrill.category, requestedDrill.subcategory);
  const drill: InsightDrill = {
    category: pair.category,
    subcategory: requestedDrill.subcategory
      ? pair.subcategory || requestedDrill.subcategory
      : undefined,
  };
  const categoryRows = rows.filter(
    (row) =>
      row.type === "expense" &&
      row.date.startsWith(month) &&
      normalizeCategoryPair(row.category, row.subcategory).category === drill.category,
  );
  const subcategoryFor = (row: Transaction) =>
    normalizeCategoryPair(row.category, row.subcategory).subcategory || "未细分";
  const categoryTotal = total(categoryRows);
  const subcategories = groupRows(categoryRows, subcategoryFor);
  const selectedRows = drill.subcategory
    ? categoryRows.filter((row) => subcategoryFor(row) === drill.subcategory)
    : categoryRows;
  const selectedTotal = total(selectedRows);
  const merchants = drill.subcategory
    ? groupRows(
        selectedRows,
        (row) => row.merchant?.trim() || row.title || drill.subcategory || drill.category,
      )
    : [];
  const sortedRows = [...selectedRows].sort(
    (a, b) =>
      b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
  );

  return {
    drill,
    categoryTotal,
    subcategories,
    selectedRows,
    selectedTotal,
    merchants,
    sortedRows,
  };
}
