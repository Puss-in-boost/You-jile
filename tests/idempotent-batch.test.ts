import test from "node:test";
import assert from "node:assert/strict";
import { createIdempotentBatch } from "../src/lib/idempotent-batch";
import type { Draft, Transaction } from "../src/types";

const drafts: Draft[] = [
  { type: "expense", amount: "30.00", category: "餐饮", subcategory: "正餐", emoji: "🍜", title: "午饭", date: "2026-10-02", source: "manual", account: "微信" },
  { type: "expense", amount: "12.00", category: "交通", subcategory: "", emoji: "🚇", title: "地铁", date: "2026-10-02", source: "manual", account: "支付宝" },
];

function transaction(draft: Draft): Transaction {
  return {
    ...draft,
    id: draft.id!,
    userId: "user-a",
    createdAt: "2026-10-02T12:00:00.000Z",
    updatedAt: "2026-10-02T12:00:00.000Z",
  };
}

test("batch retry after a response is lost reuses IDs and does not insert a second copy", async () => {
  const persisted = new Map<string, Transaction>();
  const pendingIds = new Map<string, string>();
  let loseFirstResponse = true;
  const create = async (draft: Draft) => {
    const row = transaction(draft);
    persisted.set(row.id, row);
    if (loseFirstResponse) {
      loseFirstResponse = false;
      throw new Error("network response lost after commit");
    }
    return persisted.get(row.id)!;
  };

  const firstAttempt = await createIdempotentBatch(drafts, create, pendingIds);
  assert.equal(firstAttempt.saved, 0);
  assert.match(firstAttempt.error ?? "", /response lost/);
  assert.equal(persisted.size, 1);

  const retry = await createIdempotentBatch(drafts, create, pendingIds);
  assert.equal(retry.saved, 2);
  assert.equal(persisted.size, 2);
  assert.equal(pendingIds.size, 0);
  assert.equal(retry.rows[0].id, [...persisted.keys()][0]);
});

test("a partial batch retry retains only unconfirmed IDs", async () => {
  const persisted = new Map<string, Transaction>();
  const pendingIds = new Map<string, string>();
  let failSecond = true;
  const create = async (draft: Draft) => {
    if (draft.title === "地铁" && failSecond) {
      failSecond = false;
      throw new Error("temporary failure");
    }
    const row = transaction(draft);
    persisted.set(row.id, row);
    return row;
  };

  const firstAttempt = await createIdempotentBatch(drafts, create, pendingIds);
  assert.equal(firstAttempt.saved, 1);
  assert.equal(persisted.size, 1);
  assert.equal(pendingIds.size, 1);

  const retry = await createIdempotentBatch([drafts[1]], create, pendingIds);
  assert.equal(retry.saved, 1);
  assert.equal(persisted.size, 2);
  assert.equal(pendingIds.size, 0);
});
