import type { Transaction } from "@/types";
import { transactionCSV } from "./ledger-csv";

export function downloadTransactionCSV(rows: Transaction[], filename: string) {
  const url = URL.createObjectURL(
    new Blob([transactionCSV(rows)], { type: "text/csv;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(url);
  }
}
