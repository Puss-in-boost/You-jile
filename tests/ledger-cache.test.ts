import test from "node:test";
import assert from "node:assert/strict";
import { clearLedgerCaches, readLedgerCache, readLedgerMemoryCache, removeLedgerCache, writeLedgerCache } from "../src/lib/ledger-cache";
import type { CategoryRule, Transaction } from "../src/types";

function transaction(userId: string, id = `${userId}-bill`): Transaction {
  return {
    id,
    userId,
    type: "expense",
    amount: "18.50",
    category: "餐饮",
    subcategory: "正餐",
    emoji: "🍜",
    title: "合成账单",
    date: "2026-12-01",
    source: "manual",
    account: "未指定",
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:00:00.000Z",
  };
}

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key: string) { return values.get(key) ?? null; },
    setItem(key: string, value: string) { values.set(key, value); },
    removeItem(key: string) { values.delete(key); },
    get length() { return values.size; },
    key(index: number) { return [...values.keys()][index] ?? null; },
  };
}

const rules: CategoryRule[] = [{
  id: "rule-1",
  keyword: "合成",
  normalizedKeyword: "合成",
  category: "餐饮",
  subcategory: "正餐",
}];

test("ledger cache is isolated by the verified account and keeps a memory snapshot", () => {
  const local = storage();
  const now = 1_000_000;
  assert.equal(writeLedgerCache("user-A", [transaction("user-A")], rules, local, now), true);
  assert.equal(readLedgerCache("user-A", local, now)?.transactions[0].userId, "user-A");
  assert.equal(readLedgerCache("user-B", local, now), null);
  assert.equal(readLedgerMemoryCache("user-A", now + 1)?.transactions[0].id, "user-A-bill");
  removeLedgerCache("user-A", local);
  assert.equal(readLedgerCache("user-A", local, now + 1), null);
  assert.equal(readLedgerMemoryCache("user-A", now + 1), null);
});

test("expired, future-dated and malformed snapshots are ignored", () => {
  const now = 2_000_000;
  const old = storage();
  assert.equal(writeLedgerCache("old-user", [transaction("old-user")], rules, old, now - 31 * 24 * 60 * 60 * 1000), true);
  assert.equal(readLedgerCache("old-user", old, now), null);

  const future = storage({
    "youjile:ledger:v1:future-user": JSON.stringify({
      userId: "future-user",
      transactions: [transaction("future-user")],
      rules,
      savedAt: now + 120_000,
    }),
  });
  assert.equal(readLedgerCache("future-user", future, now), null);

  const malformed = storage({
    "youjile:ledger:v1:broken": JSON.stringify({
      userId: "broken",
      transactions: [{ ...transaction("other-user") }],
      rules,
      savedAt: now,
    }),
  });
  assert.equal(readLedgerCache("broken", malformed, now), null);
});

test("a cloud refresh replaces a stale local snapshot", () => {
  const local = storage();
  const first = transaction("user-C", "first");
  const second = transaction("user-C", "second");
  assert.equal(writeLedgerCache("user-C", [first], rules, local, 3_000_000), true);
  assert.equal(writeLedgerCache("user-C", [second], rules, local, 3_000_100), true);
  assert.equal(readLedgerCache("user-C", local, 3_000_100)?.transactions[0].id, "second");
});

test("signed-out cleanup removes all ledger snapshots and leaves unrelated storage alone", () => {
  const local = storage();
  writeLedgerCache("user-D", [transaction("user-D")], rules, local, 4_000_000);
  writeLedgerCache("user-E", [transaction("user-E")], rules, local, 4_000_000);
  local.setItem("other:preference", "kept");

  clearLedgerCaches(local);

  assert.equal(readLedgerCache("user-D", local, 4_000_000), null);
  assert.equal(readLedgerCache("user-E", local, 4_000_000), null);
  assert.equal(local.getItem("other:preference"), "kept");
  assert.equal(readLedgerMemoryCache("user-D", 4_000_001), null);
});
