import test from "node:test";
import assert from "node:assert/strict";
import { matchesTransactionDraft } from "../src/lib/transaction-idempotency";
import type { Draft } from "../src/types";

const draft: Draft = {
  id: "ac26743b-78b8-4817-9ca3-7046f9d8caae",
  type: "expense",
  amount: "35.60",
  category: "餐饮",
  subcategory: "正餐",
  emoji: "🍜",
  title: "早餐",
  date: "2026-10-02",
  source: "manual",
  account: "微信",
  merchant: "盒马",
  detail: "",
};

const stored = {
  id: draft.id,
  user_id: "user-a",
  type: draft.type,
  amount: "35.60",
  category: draft.category,
  subcategory: draft.subcategory,
  title: draft.title,
  transaction_date: draft.date,
  source: draft.source,
  account: draft.account,
  merchant: draft.merchant,
  detail: draft.detail,
};

test("a retry with the same stable ID confirms the committed row without changing it", () => {
  assert.equal(matchesTransactionDraft(stored, draft, "user-a"), true);
  assert.equal(matchesTransactionDraft({ ...stored, amount: "35.61" }, draft, "user-a"), false);
  assert.equal(matchesTransactionDraft(stored, draft, "user-b"), false);
});

test("a retry treats legacy and current labels as the same transaction classification", () => {
  const oldStored = {
    ...stored,
    category: "餐饮",
    subcategory: "饮料",
  };
  assert.equal(matchesTransactionDraft(oldStored, {
    ...draft,
    subcategory: "零食饮料",
  }, "user-a"), true);
  assert.equal(matchesTransactionDraft({ ...oldStored, amount: "35.61" }, draft, "user-a"), false);
});
