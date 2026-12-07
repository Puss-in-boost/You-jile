import { z } from "zod";
import {
  accounts,
  categories,
  getSubcategories,
  isSupportedCategoryPair,
  normalize,
  normalizeCategoryPair,
} from "./categories";
import { draftSchema } from "./validation";
import { deterministicUuid } from "./transaction-idempotency";
import type { CategoryRule, Transaction, User } from "@/types";

const ownerIdSchema = z.string().min(1).max(128).transform((value) =>
  z.uuid().safeParse(value).success ? value.toLowerCase() : value,
);

const backupSchema = z.object({
  format: z.literal("youjile-ledger"),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  ownerId: ownerIdSchema,
  profile: z.object({
    displayName: z.string().trim().min(1).max(40),
    defaultAccount: z.string().refine((value) => accounts.includes(value)),
    currency: z.literal("CNY"),
  }),
  transactions: z.array(draftSchema.safeExtend({
    id: z.uuid().transform((value) => value.toLowerCase()),
    emoji: z.string().max(20).default(""),
    userId: ownerIdSchema.optional(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
  })).max(100000),
  rules: z.array(z.object({
    keyword: z.string().trim().min(1).max(120),
    category: z.string().refine((value) => categories.some((item) => item.name === value)),
    subcategory: z.string().max(60),
  }).superRefine((rule, context) => {
    if (rule.subcategory && !getSubcategories(rule.category).some((item) => item.name === rule.subcategory))
      context.addIssue({ code: "custom", path: ["subcategory"], message: "分类细分无效" });
  })).max(10000),
}).superRefine((backup, context) => {
  const ids = new Set<string>();
  backup.transactions.forEach((transaction, index) => {
    const id = transaction.id.toLowerCase();
    if (ids.has(id)) {
      context.addIssue({ code: "custom", path: ["transactions", index, "id"], message: "备份包含重复账单 ID" });
    }
    ids.add(id);
    if (transaction.userId && transaction.userId !== backup.ownerId) {
      context.addIssue({ code: "custom", path: ["transactions", index, "userId"], message: "账单归属与备份账号不一致" });
    }
  });
  const keywords = new Set<string>();
  backup.rules.forEach((rule, index) => {
    const keyword = normalize(rule.keyword);
    if (!keyword || keywords.has(keyword)) {
      context.addIssue({ code: "custom", path: ["rules", index, "keyword"], message: "备份包含重复或无效的分类关键词" });
    }
    keywords.add(keyword);
  });
});

export function exportLedgerBackup(user: User, rows: Transaction[], rules: CategoryRule[]) {
  return JSON.stringify({
    format: "youjile-ledger",
    version: 1,
    exportedAt: new Date().toISOString(),
    ownerId: user.id,
    profile: {
      displayName: user.displayName || user.email.split("@")[0] || "又寄了用户",
      defaultAccount: user.defaultAccount || "未指定",
      currency: user.currency || "CNY",
    },
    transactions: rows,
    rules: rules.map(({ keyword, category, subcategory }) => ({ keyword, category, subcategory })),
  }, null, 2);
}

export function parseLedgerBackup(input: string) {
  if (input.length > 25 * 1024 * 1024) throw new Error("备份文件不能超过 25MB");
  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch {
    throw new Error("备份文件不是有效的 JSON");
  }
  const parsed = backupSchema.safeParse(normalizeBackupCategories(raw));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.length ? `（${issue.path.join(".")}）` : "";
    throw new Error(`备份版本或账本字段无效${field}，${issue?.message || "请使用又寄了导出的 JSON 备份"}`);
  }
  return parsed.data;
}

function normalizeBackupCategories(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const backup = input as Record<string, unknown>;
  return {
    ...backup,
    transactions: Array.isArray(backup.transactions)
      ? backup.transactions.map(normalizeBackupCategoryRecord)
      : backup.transactions,
    rules: Array.isArray(backup.rules)
      ? backup.rules.map(normalizeBackupCategoryRecord)
      : backup.rules,
  };
}

function normalizeBackupCategoryRecord(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  const { category, subcategory = "" } = record;
  if (
    typeof category !== "string" ||
    typeof subcategory !== "string" ||
    !isSupportedCategoryPair(category, subcategory)
  ) return input;

  return { ...record, ...normalizeCategoryPair(category, subcategory) };
}

export async function rebindBackupTransactions(
  backup: ReturnType<typeof parseLedgerBackup>,
  targetUserId: string,
) {
  const targetOwner = ownerIdSchema.parse(targetUserId);
  return Promise.all(backup.transactions.map(async ({ userId: _userId, ...transaction }) => ({
    ...transaction,
    id: backup.ownerId === targetOwner
      ? transaction.id
      : await deterministicUuid(`${targetOwner}:${backup.ownerId}:${transaction.id}`),
  })));
}
