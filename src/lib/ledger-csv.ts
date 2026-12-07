import type { Transaction } from "@/types";
import { normalizeCategoryPair } from "./categories";

function csvCell(value: string) {
  const needsPrefix = /^[\s\uFEFF]*[=+\-@]/u.test(value) || /^[\t\r\n]/.test(value);
  const protectedValue = (needsPrefix ? "'" : "") + value;
  return `"${protectedValue.replace(/"/g, '""')}"`;
}

export function transactionCSV(rows: Transaction[]): string {
  const values = [
    ["日期", "类型", "金额", "一级分类", "细分类", "商品细分", "商家", "标题", "账户"],
    ...rows.map((row) => {
      const pair = normalizeCategoryPair(row.category, row.subcategory);
      return [
        row.date,
        row.type === "expense" ? "支出" : "收入",
        row.amount,
        pair.category,
        pair.subcategory,
        row.detail || "",
        row.merchant || "",
        row.title,
        row.account || "",
      ];
    }),
  ];
  return "\uFEFF" + values.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
