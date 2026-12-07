/** Opt in with an empty temporary database. Run `npx tsx tests/postgres-integration.ts`. */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import * as nodeCrypto from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as nodeUtil from "node:util";
import * as orm from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as zod from "zod";
import * as schema from "../src/db/schema";
import * as categories from "../src/lib/categories";
import * as mapper from "../src/lib/mapper";
import * as idempotency from "../src/lib/transaction-idempotency";
import * as validation from "../src/lib/validation";
import * as reclassification from "../src/lib/rule-reclassification";
import { exportLedgerBackup, parseLedgerBackup, rebindBackupTransactions } from "../src/lib/ledger-backup";
import { createIdempotentBatch } from "../src/lib/idempotent-batch";
import type { Draft, Transaction, User } from "../src/types";
import { loadMockedModule } from "./helpers/module-harness";

function testDatabaseUrl() {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) throw new Error("Set TEST_DATABASE_URL explicitly. DATABASE_URL is never used.");
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== "127.0.0.1" || url.port !== "55439" || !/^\/youjile_test_[a-z0-9_]+$/.test(url.pathname) || url.search || url.hash) {
    throw new Error("Only 127.0.0.1:55439/youjile_test_* without URL parameters is accepted.");
  }
  return value;
}

async function main() {
  const pool = new Pool({ connectionString: testDatabaseUrl(), max: 4, connectionTimeoutMillis: 5000 });
  const db = drizzle(pool);
  const jars = new AsyncLocalStorage<Map<string, string>>();
  const expectedErrors: string[] = [];
  const safeGlobals = {
    Request, Response, URL, Buffer, Date,
    process: { env: { NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "", NODE_ENV: "test" } },
    console: { ...console, error: (...args: unknown[]) => expectedErrors.push(args.map(String).join(" ")) },
  };
  const auth = loadMockedModule<typeof import("../src/lib/auth-server")>("src/lib/auth-server.ts", {
    "node:crypto": nodeCrypto,
    "node:util": nodeUtil,
    "next/headers": { cookies: async () => {
      const jar = jars.getStore();
      if (!jar) throw new Error("A synthetic request cookie context is required");
      return { get: (key: string) => jar.has(key) ? { value: jar.get(key) } : undefined, set: (key: string, value: string) => jar.set(key, value), delete: (key: string) => jar.delete(key) };
    } },
    "drizzle-orm": orm,
    "@supabase/supabase-js": { createClient: () => { throw new Error("Cloud access is forbidden in this integration test"); } },
    "@/db": { db },
    "@/db/schema": schema,
  }, safeGlobals);
  const routes = loadMockedModule<typeof import("../src/app/api/transactions/route")>("src/app/api/transactions/route.ts", {
    "drizzle-orm": orm,
    zod,
    "@/db/schema": schema,
    "@/lib/auth-server": auth,
    "@/lib/validation": validation,
    "@/lib/categories": categories,
    "@/lib/mapper": mapper,
    "@/lib/transaction-idempotency": idempotency,
  }, safeGlobals);
  const ruleRoutes = loadMockedModule<typeof import("../src/app/api/rules/route")>("src/app/api/rules/route.ts", {
    "drizzle-orm": orm,
    zod,
    "@/db/schema": schema,
    "@/lib/auth-server": auth,
    "@/lib/categories": categories,
    "@/lib/mapper": mapper,
    "@/lib/rule-reclassification": reclassification,
  }, safeGlobals);
  const userA = nodeCrypto.randomUUID();
  const userB = nodeCrypto.randomUUID();
  const jarA = new Map<string, string>();
  const jarB = new Map<string, string>();
  let checks = 0;
  const pass = (name: string) => { checks += 1; console.log(`PASS ${name}`); };
  const request = (method: keyof typeof routes, jar: Map<string, string>, body?: unknown, expectedUser?: string) => jars.run(jar, () => {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (expectedUser) headers.set("X-Ledger-User", expectedUser);
    return routes[method](new Request("http://127.0.0.1:3000/api/transactions", { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  });
  const draft = (changes: Partial<Draft> = {}): Draft => ({ id: nodeCrypto.randomUUID(), type: "expense", amount: "18.50", category: "餐饮", subcategory: "饮料", emoji: "☕", title: "合成咖啡", date: "2026-11-18", source: "manual", account: "微信", merchant: "合成商家", detail: "", ...changes });
  const list = async (jar: Map<string, string>) => {
    const response = await request("GET", jar);
    assert.equal(response.status, 200);
    return (await response.json()).transactions as Transaction[];
  };
  const post = async (jar: Map<string, string>, value: Draft) => {
    const response = await request("POST", jar, value);
    assert.equal(response.status, 201, `Create failed with status ${response.status}`);
    return await response.json() as Transaction;
  };

  try {
    await pool.query(readFileSync(resolve("tests/fixtures/local-ledger.sql"), "utf8"));
    await db.insert(schema.users).values([
      { id: userA, email: "a@integration.invalid", passwordHash: "synthetic-test-only" },
      { id: userB, email: "b@integration.invalid", passwordHash: "synthetic-test-only" },
    ]);
    await jars.run(jarA, () => auth.makeSession(userA));
    await jars.run(jarB, () => auth.makeSession(userB));
    assert.equal(auth.supabaseEnabled, false);
    const roles = await pool.query("SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname='ledger_user'");
    assert.equal(roles.rows[0].rolbypassrls, false);
    assert.equal(roles.rows[0].rolsuper, false);
    pass("temporary fixture and real session cookies use a NOBYPASSRLS role");

    assert.equal((await request("GET", new Map())).status, 401);
    assert.equal((await request("POST", new Map(), draft())).status, 401);
    assert.equal((await request("GET", jarA, undefined, userB)).status, 409);
    assert.equal((await request("POST", jarA, draft(), userB)).status, 409);
    assert.equal((await list(jarA)).length, 0);
    assert.equal((await list(jarB)).length, 0);
    pass("anonymous requests and changed ledger identity cannot read or write");

    const stable = draft();
    const retries = await Promise.all(Array.from({ length: 8 }, () => request("POST", jarA, stable, userA)));
    const retryOutcomes = await Promise.all(retries.map(async response => ({ status: response.status, body: await response.clone().json() })));
    assert.ok(retries.every(response => response.status === 201), JSON.stringify({ retryOutcomes, serverErrors: expectedErrors }));
    assert.equal((await list(jarA)).length, 1);
    assert.equal((await list(jarB)).length, 0);
    const conflict = await request("POST", jarA, { ...stable, amount: "19.50" });
    const otherOwner = await request("POST", jarB, stable);
    assert.equal(conflict.status, 409);
    assert.equal(otherOwner.status, 409);
    assert.deepEqual(await conflict.json(), await otherOwner.json());
    assert.equal((await list(jarB)).length, 0);
    pass("concurrent stable-ID retries save once and conflicts reveal no other user's row");

    const visibleToB = await auth.withUser(userB, tx => tx.select().from(schema.transactions));
    assert.equal(visibleToB.length, 0, "RLS must filter without an application user_id predicate");
    await assert.rejects(auth.withUser(userB, tx => tx.insert(schema.transactions).values({ ...stable, id: nodeCrypto.randomUUID(), userId: userA })));
    const changedByB = await auth.withUser(userB, tx => tx.update(schema.transactions).set({ amount: "999.00" }).where(orm.eq(schema.transactions.id, stable.id!)).returning());
    assert.equal(changedByB.length, 0);
    pass("real PostgreSQL policies block foreign reads, inserts and updates");

    const income = await post(jarA, draft({ type: "income", amount: "120.00", category: "收入", subcategory: "报销退款", title: "合成收入" }));
    const beforeCategoryChange = await list(jarA);
    const edited = await request("PUT", jarA, { ...stable, category: "学习", subcategory: "图书文具" });
    assert.equal(edited.status, 200);
    const afterCategoryChange = await list(jarA);
    for (const before of beforeCategoryChange) {
      const after = afterCategoryChange.find(row => row.id === before.id)!;
      assert.equal(after.amount, before.amount);
      assert.equal(after.type, before.type);
    }
    assert.equal(afterCategoryChange.find(row => row.id === income.id)?.type, "income");
    pass("category editing keeps every recorded amount and direction unchanged");

    await post(jarA, draft({ source: "text", category: "购物", subcategory: "其他购物", title: "合成瑞幸咖啡" }));
    const beforeReclassification = await list(jarA);
    const ruleCreated = await jars.run(jarA, () => ruleRoutes.POST(new Request("http://127.0.0.1:3000/api/rules", { method: "POST", headers: { "Content-Type": "application/json", "X-Ledger-User": userA }, body: JSON.stringify({ keyword: "合成瑞幸咖啡", category: "餐饮", subcategory: "饮料" }) })));
    assert.equal(ruleCreated.status, 200);
    const createdRule = (await ruleCreated.json()) as { category: string; subcategory: string };
    assert.equal(createdRule.category, "餐饮");
    assert.equal(createdRule.subcategory, "零食饮料", "legacy category rules must be stored canonically");
    const reclassified = await jars.run(jarA, () => ruleRoutes.PATCH(new Request("http://127.0.0.1:3000/api/rules", { method: "PATCH", headers: { "X-Ledger-User": userA } })));
    assert.equal(reclassified.status, 200);
    assert.ok((await reclassified.json()).reclassified >= 1);
    const afterReclassification = await list(jarA);
    for (const before of beforeReclassification) {
      const after = afterReclassification.find(row => row.id === before.id)!;
      assert.equal(after.amount, before.amount);
      assert.equal(after.type, before.type);
    }
    assert.equal(afterReclassification.find(row => row.title === "合成瑞幸咖啡")?.category, "餐饮");
    assert.equal(afterReclassification.find(row => row.title === "合成瑞幸咖啡")?.subcategory, "零食饮料");
    pass("real rule recalculation changes categories while preserving historical amounts and directions");

    const rollbackId = nodeCrypto.randomUUID();
    await assert.rejects(auth.withUser(userA, async tx => {
      await tx.insert(schema.transactions).values({ ...draft(), id: rollbackId, userId: userA });
      throw new Error("synthetic transaction failure");
    }), /synthetic transaction failure/);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM transactions WHERE id=$1", [rollbackId])).rows[0].count, 0);
    await Promise.all([userA, userB, userA, userB].map(userId => auth.withUser(userId, async tx => {
      const result = await tx.execute(orm.sql`select current_user as role, current_setting('request.jwt.claim.sub', true) as claim`);
      assert.equal(result.rows[0].role, "ledger_user");
      assert.equal(result.rows[0].claim, userId);
    })));
    const clients = await Promise.all(Array.from({ length: 4 }, () => pool.connect()));
    try {
      for (const client of clients) {
        const state = (await client.query("SELECT current_user = session_user AS role_reset, nullif(current_setting('request.jwt.claim.sub', true), '') AS claim")).rows[0];
        assert.equal(state.role_reset, true);
        assert.equal(state.claim, null);
      }
    } finally { clients.forEach(client => client.release()); }
    pass("failed transactions roll back and pooled connections retain no role or user claim");

    const failedEditOriginal = await post(jarA, draft({ title: "合成回滚故障", amount: "41.00" }));
    await pool.query("ALTER TABLE user_category_rules ADD CONSTRAINT fixture_injected_rule_failure CHECK (keyword <> '合成回滚故障')");
    try {
      const failedEdit = await request("PUT", jarA, { ...failedEditOriginal, category: "交通", subcategory: "公共交通" });
      assert.equal(failedEdit.status, 500);
      assert.deepEqual(await failedEdit.json(), { error: "服务暂时不可用，请稍后重试。数据未确认保存。" });
      const afterFailedEdit = (await list(jarA)).find(row => row.id === failedEditOriginal.id)!;
      for (const key of ["amount", "type", "category", "subcategory", "updatedAt"] as const) assert.equal(afterFailedEdit[key], failedEditOriginal[key], key);
    } finally {
      await pool.query("ALTER TABLE user_category_rules DROP CONSTRAINT fixture_injected_rule_failure");
    }
    const beforeBackupA = await list(jarA);
    pass("a real PUT database failure rolls back the earlier ledger update and returns a safe error");

    const originalRows: Transaction[] = Array.from({ length: 51 }, (_, index) => ({ ...draft({ amount: `${index + 1}.25`, type: index % 7 === 0 ? "income" : "expense", category: index % 7 === 0 ? "收入" : "餐饮", subcategory: index % 7 === 0 ? "报销退款" : "正餐", title: `合成备份-${index}`, date: "2026-10-01" }), id: nodeCrypto.randomUUID(), userId: userA, createdAt: "2026-10-01T08:00:00.000Z", updatedAt: "2026-10-02T09:30:00.000Z" }));
    const owner: User = { id: userA, email: "a@integration.invalid", isDemo: false };
    const backup = parseLedgerBackup(exportLedgerBackup(owner, originalRows, []));
    const rebound = await rebindBackupTransactions(backup, userB);
    let attempts = 0;
    const interrupted = await createIdempotentBatch(rebound, async value => {
      const saved = await post(jarB, value);
      attempts += 1;
      if (attempts === 50) throw new Error("synthetic response loss after commit");
      return saved;
    }, new Map());
    assert.equal(interrupted.saved, 49);
    assert.match(interrupted.error ?? "", /response loss/);
    assert.equal((await list(jarB)).length, 50);
    const retry = await createIdempotentBatch(rebound, value => post(jarB, value), new Map());
    assert.equal(retry.error, undefined);
    const restored = await list(jarB);
    assert.equal(restored.length, 51);
    assert.equal(new Set(restored.map(row => row.id)).size, 51);
    for (const expected of rebound) {
      const actual = restored.find(row => row.id === expected.id)!;
      for (const key of ["amount", "type", "title", "date", "source", "account", "merchant", "detail", "createdAt", "updatedAt"] as const) assert.equal(actual[key], expected[key], key);
      assert.equal(actual.userId, userB);
    }
    assert.deepEqual(await list(jarA), beforeBackupA);
    pass("51-row backup response-loss retry is complete, duplicate-free and preserves original timestamps");

    console.log(JSON.stringify({ checks, status: "passed", fixture: "local PostgreSQL with real routes and withUser", cloudAccess: false, expectedServerErrors: expectedErrors.length }));
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "PostgreSQL integration test failed");
  process.exitCode = 1;
});
