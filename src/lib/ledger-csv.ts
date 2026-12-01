import type { Transaction } from "@/types";

function csvCell(value: string) {
  const needsPrefix = /^[\s\uFEFF]*[=+\-@]/u.test(value) || /^[\t\r\n]/.test(value);
  const protectedValue = (needsPrefix ? "'" : "") + value;
  return `"${protectedValue.replace(/"/g, '""')}"`;
}

export function transactionCSV(rows: Transaction[]): string {
  const values = [
    ["日期", "类型", "金额", "一级分类", "细分类", "商品细分", "商家", "标题", "账户"],
    ...rows.map((row) => [
      row.date,
      row.type === "expense" ? "支出" : "收入",
      row.amount,
      row.category,
      row.subcategory || "",
      row.detail || "",
      row.merchant || "",
      row.title,
      row.account || "",
    ]),
  ];
  return "\uFEFF" + values.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
