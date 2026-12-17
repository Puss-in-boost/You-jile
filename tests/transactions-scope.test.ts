import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMockedModule } from "./helpers/module-harness";
import * as categories from "../src/lib/categories";
import * as pagination from "../src/lib/pagination";
import * as validation from "../src/lib/validation";
import * as idempotency from "../src/lib/transaction-idempotency";
import * as operations from "../src/lib/ledger-operation";
import * as classification from "../src/lib/rule-reclassification";
import type { Draft, Transaction } from "../src/types";
import type { LedgerOperationScope } from "../src/lib/ledger-operation";

type Api = typeof import("../src/lib/transactions");
const owner = "92ff3609-3cee-48e5-a8ae-1a6ac63f7a8c";
const other = "cf202fb0-4eaf-4aad-937b-f049f64b59ed";
const draft: Draft = {
  id: "46b74b68-0f99-424e-bdbb-a74dbe7dce7a",
  type: "expense", amount: "18.50", category: "餐饮", subcategory: "饮料",
  emoji: "🥤", title: "合成咖啡", date: "2026-11-18", source: "manual", account: "微信",
};

function loadApi(
  client: unknown,
  globals: Record<string, unknown> = {},
  cloud = true,
  dependencyOverrides: Record<string, unknown> = {},
): Api {
  return loadMockedModule<Api>("src/lib/transactions.ts", {
    "./supabase": {
      hasSupabase: cloud,
      getSupabase: () => client,
      friendlySupabaseError: (error: { message?: string } | null, fallback: string) => error?.message || fallback,
    },
    "./categories": categories,
    "./pagination": pagination,
    "./validation": validation,
    "./transaction-idempotency": idempotency,
    "./ledger-operation": operations,
    "./rule-reclassification": classification,
    ...dependencyOverrides,
  }, { Headers, ...globals });
}

test("transaction and backup preference writes reject a different verified account before querying", async () => {
  let queries = 0;
  const api = loadApi({
    auth: { getUser: async () => ({ data: { user: { id: other } }, error: null }) },
    from: () => { queries += 1; throw new Error("unexpected write"); },
  });
  const scope = { userId: owner, isCurrent: () => true };
  await assert.rejects(api.createTransaction(draft, scope), /登录状态已变化/);
  await assert.rejects(api.upsertUserCategoryRule("合成商家", "餐饮", "饮料", scope), /登录状态已变化/);
  await assert.rejects(api.updateUserProfile({ displayName: "合成资料", defaultAccount: "微信" }, scope), /登录状态已变化/);
  assert.equal(queries, 0);
});

test("account epoch is checked again after asynchronous identity verification", async () => {
  let current = true;
  let queries = 0;
  const api = loadApi({
    auth: { getUser: async () => {
      current = false;
      return { data: { user: { id: owner } }, error: null };
    } },
    from: () => { queries += 1; throw new Error("unexpected write"); },
  });
  await assert.rejects(api.createTransaction(draft, { userId: owner, isCurrent: () => current }), /登录状态已变化/);
  assert.equal(queries, 0);
});

test("an edit cannot write after its original-record read becomes stale", async () => {
  let current = true;
  let updates = 0;
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => {
      current = false;
      return { data: { id: draft.id, category: "餐饮", subcategory: "饮料" }, error: null };
    },
    update: () => { updates += 1; return query; },
  };
  const api = loadApi({
    auth: { getUser: async () => ({ data: { user: { id: owner } }, error: null }) },
    from: () => query,
  });
  await assert.rejects(api.updateTransaction(draft.id!, draft, { userId: owner, isCurrent: () => current }), /登录状态已变化/);
  assert.equal(updates, 0);
});

test("expired account scope stops later pagination requests", async () => {
  let current = true;
  let pages = 0;
  const query = {
    select: () => query, eq: () => query, order: () => query,
    range: async () => {
      pages += 1;
      current = false;
      return { data: [{ id: "synthetic-row" }], error: null };
    },
  };
  const api = loadApi({
    auth: { getUser: async () => ({ data: { user: { id: owner } }, error: null }) },
    from: () => query,
  });
  await assert.rejects(api.getTransactions({ userId: owner, isCurrent: () => current }), /登录状态已变化/);
  // The two initial table reads may already be in flight, but neither paginates again.
  assert.ok(pages <= 2);
});

test("a provider-verified account reuses its identity for scoped ledger reads", async () => {
  let identityChecks = 0;
  let queriedOwners: string[] = [];
  const api = loadApi({
    auth: { getUser: async () => {
      identityChecks++;
      return { data: { user: { id: owner } }, error: null };
    } },
    from: () => {
      const query = {
        select: () => query,
        eq: (field: string, value: string) => {
          if (field === "user_id") queriedOwners.push(value);
          return query;
        },
        order: () => query,
        range: async () => ({ data: [], error: null }),
      };
      return query;
    },
  });
  const scope = { userId: owner, isCurrent: () => true };
  const result = await api.getTransactions(scope, owner);
  assert.equal(result.userId, owner);
  assert.equal(identityChecks, 0);
  assert.deepEqual(queriedOwners, [owner, owner]);

  await assert.rejects(api.getTransactions({ userId: other }, owner), /确认当前账本身份/);
  assert.equal(identityChecks, 0);
  assert.deepEqual(queriedOwners, [owner, owner]);
});

test("profile initialization uses its actual primary key without overwriting a concurrent profile", async () => {
  let inserted = false;
  let options: unknown;
  const query = {
    select: () => query, eq: () => query,
    upsert: (_value: unknown, input: unknown) => { inserted = true; options = input; return query; },
    maybeSingle: async () => ({
      data: inserted ? { display_name: "合成昵称", default_account: "微信", currency: "CNY", avatar_path: "" } : null,
      error: null,
    }),
  };
  const api = loadApi({
    auth: { getUser: async () => ({ data: { user: { id: owner, email: "synthetic@example.com" } }, error: null }) },
    from: (table: string) => { assert.equal(table, "profiles"); return query; },
  });
  const result = await api.getUser({ userId: owner });
  assert.equal((options as { onConflict: string }).onConflict, "user_id");
  assert.equal((options as { ignoreDuplicates: boolean }).ignoreDuplicates, true);
  assert.equal(result.user?.displayName, "合成昵称");
});

test("identity verification callback scopes the following profile read", async () => {
  let identityAccepted = false;
  let profileOwner = "";
  const query = {
    select: () => query,
    eq: (field: string, value: string) => {
      assert.equal(identityAccepted, true);
      assert.equal(field, "user_id");
      profileOwner = value;
      return query;
    },
    maybeSingle: async () => ({
      data: { display_name: "合成资料", default_account: "微信", currency: "CNY", avatar_path: "" },
      error: null,
    }),
  };
  const api = loadApi({
    auth: { getUser: async () => ({ data: { user: { id: owner, email: "synthetic@example.com" } }, error: null }) },
    from: (table: string) => {
      assert.equal(table, "profiles");
      assert.equal(identityAccepted, true);
      return query;
    },
  });
  const result = await api.getUser(undefined, (identity) => {
    assert.equal(identity.id, owner);
    identityAccepted = true;
    return { userId: owner, isCurrent: () => true };
  });
  assert.equal(result.user?.id, owner);
  assert.equal(profileOwner, owner);
});

test("local API writes include expected owner and reject stale responses before returning data", async () => {
  let current = true;
  let fetchCount = 0;
  const api = loadApi(null, {
    fetch: async (_url: string, options: RequestInit) => {
      fetchCount += 1;
      assert.equal(new Headers(options.headers).get("X-Ledger-User"), owner);
      assert.equal(options.cache, "no-store");
      current = false;
      return new Response(JSON.stringify({ ...draft, userId: owner }), { status: 201 });
    },
  }, false);
  await assert.rejects(api.createTransaction(draft, { userId: owner, isCurrent: () => current }), /登录状态已变化/);
  assert.equal(fetchCount, 1);
  await assert.rejects(api.createTransaction(draft, { userId: owner, isCurrent: () => current }), /登录状态已变化/);
  assert.equal(fetchCount, 1);
});

test("undo never sends a deleted row from another account", async () => {
  let fetchCount = 0;
  const api = loadApi(null, { fetch: async () => { fetchCount += 1; throw new Error("unexpected fetch"); } }, false);
  const row = { ...draft, id: draft.id!, userId: other, createdAt: "2026-11-18T00:00:00Z", updatedAt: "2026-11-18T00:00:00Z" } as Transaction;
  await assert.rejects(api.restoreTransaction(row, { userId: owner }), /登录状态已变化/);
  assert.equal(fetchCount, 0);
});


const guardedOperations: Array<{
  name: string;
  run: (api: Api, scope: LedgerOperationScope) => Promise<unknown>;
}> = [
  { name: "create bill", run: (api, scope) => api.createTransaction(draft, scope) },
  { name: "update bill", run: (api, scope) => api.updateTransaction(draft.id!, draft, scope) },
  { name: "delete bill", run: (api, scope) => api.deleteTransaction(draft.id!, scope) },
  { name: "read ledger", run: (api, scope) => api.getTransactions(scope) },
  { name: "update profile", run: (api, scope) => api.updateUserProfile({ displayName: "合成昵称", defaultAccount: "微信" }, scope) },
  { name: "upload avatar", run: (api, scope) => api.uploadUserAvatar(new File(["synthetic"], "avatar.png", { type: "image/png" }), scope) },
  { name: "remove avatar", run: (api, scope) => api.removeUserAvatar(scope) },
  { name: "upsert preference", run: (api, scope) => api.upsertUserCategoryRule("合成商家", "餐饮", "饮料", scope) },
  { name: "delete preference", run: (api, scope) => api.deleteUserCategoryRule("synthetic-rule", scope) },
  { name: "reclassify ledger", run: (api, scope) => api.reclassifyTransactionsToCurrentRules(scope) },
];

for (const operation of guardedOperations) {
  test(`${operation.name} checks scope after the identity helper returns`, async () => {
    let current = true;
    let armed = false;
    let queries = 0;
    const api = loadApi({
      auth: { getUser: async () => ({ data: { user: { id: owner } }, error: null }) },
      from: () => { queries++; throw new Error("unexpected query after account switch"); },
    }, {}, true, {
      "./ledger-operation": {
        ...operations,
        assertLedgerOperation(scope?: LedgerOperationScope, actualUserId?: string) {
          operations.assertLedgerOperation(scope, actualUserId);
          if (!armed && actualUserId === owner) {
            armed = true;
            // The helper's own final check passed. Invalidate before its caller resumes.
            queueMicrotask(() => { current = false; });
          }
        },
      },
    });
    await assert.rejects(operation.run(api, { userId: owner, isCurrent: () => current }), /登录状态已变化/);
    assert.equal(armed, true);
    assert.equal(queries, 0);
  });
}

test("parallel pagination cannot return data after the two read helpers finish in an old epoch", async () => {
  let current = true;
  let completedPageReads = 0;
  let completedHelperChecks = 0;
  const api = loadApi({
    auth: { getUser: async () => ({ data: { user: { id: owner } }, error: null }) },
    from: () => { throw new Error("pagination dependency should be mocked"); },
  }, {}, true, {
    "./pagination": {
      async readAllPages() {
        completedPageReads++;
        return [];
      },
    },
    "./ledger-operation": {
      ...operations,
      assertLedgerOperation(scope?: LedgerOperationScope, actualUserId?: string) {
        operations.assertLedgerOperation(scope, actualUserId);
        if (completedPageReads === 2 && actualUserId === owner) {
          completedHelperChecks++;
          if (completedHelperChecks === 2) queueMicrotask(() => { current = false; });
        }
      },
    },
  });
  await assert.rejects(api.getTransactions({ userId: owner, isCurrent: () => current }), /登录状态已变化/);
  assert.equal(completedPageReads, 2);
  assert.equal(completedHelperChecks, 2);
});

test("local ledger responses must belong to the captured account", async () => {
  const api = loadApi(null, {
    fetch: async () => new Response(JSON.stringify({ userId: other, transactions: [], rules: [] })),
  }, false);
  await assert.rejects(api.getTransactions({ userId: owner }), /登录状态已变化/);
});

test("concurrent profile initialization rereads the existing profile after an ignored insert", async () => {
  let reads = 0;
  let insertAttempts = 0;
  const existing = { display_name: "并发保存的合成昵称", default_account: "银行卡", currency: "CNY", avatar_path: "" };
  const query = {
    select: () => query,
    eq: () => query,
    upsert: (_payload: unknown, options: { onConflict: string; ignoreDuplicates: boolean }) => {
      insertAttempts++;
      assert.equal(options.onConflict, "user_id");
      assert.equal(options.ignoreDuplicates, true);
      return query;
    },
    maybeSingle: async () => ({ data: ++reads < 3 ? null : existing, error: null }),
  };
  const api = loadApi({
    auth: { getUser: async () => ({ data: { user: { id: owner, email: "synthetic@example.com" } }, error: null }) },
    from: (table: string) => { assert.equal(table, "profiles"); return query; },
  });
  const result = await api.getUser({ userId: owner });
  assert.equal(result.user?.displayName, existing.display_name);
  assert.equal(result.user?.defaultAccount, "银行卡");
  assert.equal(insertAttempts, 1);
  assert.equal(reads, 3);
});

function restoreRow(): Transaction {
  return {
    ...draft,
    id: draft.id!,
    userId: owner,
    // Keep both timezone offsets and PostgreSQL's sub-millisecond precision.
    createdAt: "2026-11-18T16:00:00.123456+08:00",
    updatedAt: "2026-11-19T08:00:00.654321Z",
  };
}

function restoreStore(loseFirstResponse = false) {
  const rows = new Map<string, Record<string, unknown>>();
  const writes: Record<string, unknown>[] = [];
  let loseResponse = loseFirstResponse;
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: owner } }, error: null }) },
    from(table: string) {
      assert.equal(table, "transactions");
      let payload: Record<string, unknown> | undefined;
      let requestedId: string | undefined;
      let requestedOwner: string | undefined;
      const query = {
        upsert(value: Record<string, unknown>, options: { onConflict: string; ignoreDuplicates: boolean }) {
          assert.equal(options.onConflict, "id");
          assert.equal(options.ignoreDuplicates, true);
          payload = value;
          writes.push(value);
          return query;
        },
        select() { return query; },
        eq(field: string, value: string) {
          if (field === "id") requestedId = value;
          if (field === "user_id") requestedOwner = value;
          return query;
        },
        async maybeSingle() {
          if (payload) {
            const id = String(payload.id);
            if (rows.has(id)) return { data: null, error: null };
            const row = { ...payload };
            rows.set(id, row);
            if (loseResponse) {
              loseResponse = false;
              throw new Error("synthetic response lost after restore commit");
            }
            return { data: row, error: null };
          }
          const existing = rows.get(requestedId ?? "");
          return { data: existing?.user_id === requestedOwner ? existing : null, error: null };
        },
      };
      return query;
    },
  };
  return { api: loadApi(client), rows, writes };
}

test("restore safely retries a committed bill whose first response was lost", async () => {
  const store = restoreStore(true);
  const row = restoreRow();
  const original = structuredClone(row);
  await assert.rejects(store.api.restoreTransaction(row, { userId: owner }), /response lost/);
  assert.equal(store.rows.size, 1);
  const restored = await store.api.restoreTransaction(row, { userId: owner });
  assert.equal(restored.id, row.id);
  assert.equal(restored.userId, owner);
  assert.equal(store.rows.size, 1);
  assert.equal(store.writes[0].created_at, row.createdAt);
  assert.equal(store.writes[0].updated_at, row.updatedAt);
  assert.equal(restored.createdAt, row.createdAt);
  assert.equal(restored.updatedAt, row.updatedAt);
  assert.deepEqual(row, original);
});

test("restore rejects a reused ID with different content without overwriting it", async () => {
  const store = restoreStore();
  const row = restoreRow();
  await store.api.restoreTransaction(row, { userId: owner });
  const existing = store.rows.get(row.id)!;
  existing.title = "已由其他操作修改的合成标题";
  await assert.rejects(store.api.restoreTransaction(row, { userId: owner }), /ID 已被其他内容占用/);
  assert.equal(store.rows.get(row.id)?.title, "已由其他操作修改的合成标题");
  assert.equal(store.rows.size, 1);
});

test("restore without an explicit scope still pins the deleted row's account", async () => {
  let queries = 0;
  const api = loadApi({
    auth: { getUser: async () => ({ data: { user: { id: other } }, error: null }) },
    from: () => { queries++; throw new Error("unexpected write to the new account"); },
  });
  await assert.rejects(api.restoreTransaction(restoreRow()), /登录状态已变化/);
  assert.equal(queries, 0);
});

test("local restore pins its expected owner and retains the original timestamps", async () => {
  const row = restoreRow();
  const api = loadApi(null, {
    fetch: async (_url: string, options: RequestInit) => {
      assert.equal(new Headers(options.headers).get("X-Ledger-User"), owner);
      const body = JSON.parse(String(options.body));
      assert.equal(body.id, row.id);
      assert.equal(body.createdAt, row.createdAt);
      assert.equal(body.updatedAt, row.updatedAt);
      return new Response(JSON.stringify(row), { status: 201 });
    },
  }, false);
  const result = await api.restoreTransaction(row);
  assert.equal(result.id, row.id);
});
