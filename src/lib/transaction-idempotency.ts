import type { Draft } from "@/types";
import { normalizeCategoryPair } from "./categories";

type TransactionFields = Pick<
  Draft,
  "type" | "amount" | "category" | "subcategory" | "title" | "date" | "source" | "account" | "merchant" | "detail"
>;

function field(row: Record<string, unknown>, camel: string, snake: string) {
  return row[snake] ?? row[camel];
}

export function matchesTransactionDraft(
  row: Record<string, unknown>,
  draft: TransactionFields,
  userId: string,
) {
  const transactionDate = field(row, "date", "transaction_date");
  const draftCategory = normalizeCategoryPair(draft.category, draft.subcategory);
  const rowCategory = normalizeCategoryPair(
    String(field(row, "category", "category")),
    String(field(row, "subcategory", "subcategory") ?? ""),
  );
  const date = transactionDate instanceof Date
    ? transactionDate.toISOString().slice(0, 10)
    : String(transactionDate ?? "").slice(0, 10);
  return (
    String(field(row, "userId", "user_id")) === userId &&
    field(row, "type", "type") === draft.type &&
    Number(field(row, "amount", "amount")).toFixed(2) === Number(draft.amount).toFixed(2) &&
    rowCategory.category === draftCategory.category &&
    rowCategory.subcategory === draftCategory.subcategory &&
    String(field(row, "title", "title")) === draft.title &&
    date === draft.date &&
    field(row, "source", "source") === draft.source &&
    String(field(row, "account", "account")) === draft.account &&
    String(field(row, "merchant", "merchant") ?? "") === String(draft.merchant ?? "") &&
    String(field(row, "detail", "detail") ?? "") === String(draft.detail ?? "")
  );
}

export async function deterministicUuid(seed: string) {
  if (!globalThis.crypto?.subtle) throw new Error("当前浏览器无法安全地生成账单标识，请更新到较新的浏览器");
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed)));
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
