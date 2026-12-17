import type { CategoryRule, Transaction } from "@/types";

const CACHE_PREFIX = "youjile:ledger:v1:";
const CACHE_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const CACHE_MAX_LENGTH = 4_000_000;
const MEMORY_MAX_AGE = 5 * 60 * 1000;

const memorySnapshots = new Map<string, LedgerCacheSnapshot>();

export type LedgerCacheSnapshot = {
  userId: string;
  transactions: Transaction[];
  rules: CategoryRule[];
  savedAt: number;
};

function validSnapshot(
  value: unknown,
  userId: string,
  now: number,
  maxAge: number,
): value is LedgerCacheSnapshot {
  if (!isRecord(value) || value.userId !== userId ||
    !Number.isFinite(value.savedAt) ||
    now - Number(value.savedAt) > maxAge ||
    Number(value.savedAt) > now + 60_000 ||
    !Array.isArray(value.transactions) || !Array.isArray(value.rules) ||
    !value.transactions.every((row) => validTransaction(row, userId)) ||
    !value.rules.every(validRule)) return false;
  return true;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem"> &
  Partial<Pick<Storage, "length" | "key">>;

function browserStorage(storage?: StorageLike) {
  if (storage) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function validTransaction(value: unknown, userId: string): value is Transaction {
  if (!isRecord(value)) return false;
  return value.userId === userId &&
    typeof value.id === "string" && value.id.length > 0 &&
    (value.type === "expense" || value.type === "income") &&
    typeof value.amount === "string" && /^\d+(\.\d{1,2})?$/.test(value.amount) &&
    typeof value.category === "string" &&
    typeof value.subcategory === "string" &&
    typeof value.emoji === "string" &&
    typeof value.title === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(String(value.date)) &&
    typeof value.source === "string" &&
    typeof value.account === "string" &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string";
}

function validRule(value: unknown): value is CategoryRule {
  if (!isRecord(value)) return false;
  return typeof value.id === "string" &&
    typeof value.keyword === "string" &&
    typeof value.normalizedKeyword === "string" &&
    typeof value.category === "string" &&
    typeof value.subcategory === "string";
}

function cacheKey(userId: string) {
  return `${CACHE_PREFIX}${encodeURIComponent(userId)}`;
}

export function readLedgerCache(
  userId: string,
  storage?: StorageLike,
  now = Date.now(),
): LedgerCacheSnapshot | null {
  const target = browserStorage(storage);
  if (!target || !userId) return null;

  const key = cacheKey(userId);
  try {
    const raw = target.getItem(key);
    if (!raw || raw.length > CACHE_MAX_LENGTH) return null;
    const value: unknown = JSON.parse(raw);
    if (!validSnapshot(value, userId, now, CACHE_MAX_AGE)) return null;

    const snapshot = {
      userId,
      transactions: value.transactions,
      rules: value.rules,
      savedAt: Number(value.savedAt),
    };
    memorySnapshots.set(userId, snapshot);
    return snapshot;
  } catch {
    return null;
  }
}

/**
 * Returns a short-lived in-memory snapshot for route changes in the same tab.
 * It is intentionally separate from localStorage reads so callers can choose
 * the account-verified point at which a snapshot becomes visible.
 */
export function readLedgerMemoryCache(userId: string, now = Date.now()): LedgerCacheSnapshot | null {
  if (!userId) return null;
  const snapshot = memorySnapshots.get(userId);
  if (!snapshot || !validSnapshot(snapshot, userId, now, MEMORY_MAX_AGE)) {
    if (snapshot) memorySnapshots.delete(userId);
    return null;
  }
  return snapshot;
}

export function writeLedgerCache(
  userId: string,
  transactions: Transaction[],
  rules: CategoryRule[],
  storage?: StorageLike,
  now = Date.now(),
) {
  if (!userId || !transactions.every((row) => validTransaction(row, userId)) ||
    !rules.every(validRule)) return false;

  const value: LedgerCacheSnapshot = { userId, transactions, rules, savedAt: now };
  let raw: string;
  try {
    raw = JSON.stringify(value);
  } catch {
    return false;
  }
  if (raw.length > CACHE_MAX_LENGTH) return false;

  memorySnapshots.set(userId, value);
  const target = browserStorage(storage);
  if (!target) return false;

  try {
    target.setItem(cacheKey(userId), raw);
    return true;
  } catch {
    return false;
  }
}

export function removeLedgerCache(userId: string, storage?: StorageLike) {
  memorySnapshots.delete(userId);
  const target = browserStorage(storage);
  if (!target || !userId) return;
  try {
    target.removeItem(cacheKey(userId));
  } catch {
    // Local caching is optional and must not block ledger operations.
  }
}

export function clearLedgerCaches(storage?: StorageLike) {
  memorySnapshots.clear();
  const target = browserStorage(storage);
  if (!target || !target.key || target.length === undefined) return;

  const keys: string[] = [];
  try {
    for (let index = 0; index < target.length; index++) {
      const key = target.key(index);
      if (key?.startsWith(CACHE_PREFIX)) keys.push(key);
    }
  } catch {
    return;
  }
  for (const key of keys) {
    try {
      target.removeItem(key);
    } catch {
      // Cache cleanup is best effort and must not block authentication changes.
    }
  }
}
