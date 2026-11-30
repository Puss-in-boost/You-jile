import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Profile } from "../src/components/Profile";
import { exportLedgerBackup } from "../src/lib/ledger-backup";
import { prepareLedgerRestore, restoreLedgerBackup, type LedgerRestorePlan, type LedgerRestoreProgress } from "../src/lib/ledger-restore";
import type { LedgerOperationScope } from "../src/lib/ledger-operation";
import type { Draft, User } from "../src/types";

const user: User = { id: "synthetic-owner", email: "synthetic@example.invalid", isDemo: false, displayName: "合成账号", defaultAccount: "微信", currency: "CNY" };
const scope: LedgerOperationScope = { userId: user.id, isCurrent: () => true };
const empty: LedgerRestoreProgress = { transactions: 0, rules: 0, profile: false };
const draft: Draft = { id: "59c8ebfc-1462-47c3-8a17-bff76fe4bc27", type: "expense", amount: "18.50", category: "餐饮", subcategory: "饮料", emoji: "🥤", title: "合成咖啡", date: "2026-11-30", source: "manual", account: "微信" };
const plan: LedgerRestorePlan = {
  transactions: [draft],
  rules: [{ keyword: "咖啡", category: "餐饮", subcategory: "饮料" }, { keyword: "牛奶", category: "餐饮", subcategory: "生鲜买菜" }],
  profile: { displayName: "恢复后的合成昵称", defaultAccount: "支付宝", currency: "CNY" },
};

function operations() {
  return {
    saveMany: async (drafts: Draft[]) => ({ ok: true, saved: drafts.length }),
    saveRule: async () => {},
    saveProfile: async () => {},
    refresh: async () => {},
    refreshUser: async () => {},
  };
}

test("restore supports zero transactions with rules and profile", async () => {
  const calls: string[] = [];
  const result = await restoreLedgerBackup({ ...plan, transactions: [] }, empty, {
    ...operations(),
    saveMany: async () => { throw new Error("no transaction write expected"); },
    saveRule: async (rule, operation) => { assert.equal(operation, scope); calls.push(rule.keyword); },
    saveProfile: async (profile) => { calls.push(profile.defaultAccount); },
    refresh: async () => { calls.push("refresh"); },
    refreshUser: async () => { calls.push("profile-refresh"); },
  }, scope, () => {});
  assert.equal(result.ok, true);
  assert.deepEqual(result.progress, { transactions: 0, rules: 2, profile: true });
  assert.deepEqual(calls, ["咖啡", "牛奶", "支付宝", "refresh", "profile-refresh"]);
});

test("partially saved transaction batch resumes at the first unconfirmed row", async () => {
  const transactions = Array.from({ length: 51 }, (_, index) => ({ ...draft, id: `synthetic-${index}` }));
  const saved = new Set<string>();
  let attempts = 0;
  const sizes: number[] = [];
  const ops = {
    ...operations(),
    saveMany: async (drafts: Draft[]) => {
      attempts += 1;
      sizes.push(drafts.length);
      const count = attempts === 1 ? 23 : drafts.length;
      drafts.slice(0, count).forEach((row) => saved.add(row.id!));
      return { ok: attempts !== 1, saved: count, error: attempts === 1 ? "合成网络中断" : undefined };
    },
  };
  const first = await restoreLedgerBackup({ ...plan, transactions }, empty, ops, scope, () => {});
  assert.equal(first.ok, false);
  assert.equal(first.progress.transactions, 23);
  const retry = await restoreLedgerBackup({ ...plan, transactions }, first.progress, ops, scope, () => {});
  assert.equal(retry.ok, true);
  assert.equal(saved.size, 51);
  assert.deepEqual(sizes, [50, 28]);
});

test("rule failure preserves rule cursor and retry skips completed transaction and rule stages", async () => {
  const savedRules = new Map<string, string>();
  let transactionCalls = 0;
  let fail = true;
  const ops = {
    ...operations(),
    saveMany: async (drafts: Draft[]) => { transactionCalls += 1; return { ok: true, saved: drafts.length }; },
    saveRule: async (rule: LedgerRestorePlan["rules"][number]) => {
      if (rule.keyword === "牛奶" && fail) throw new Error("合成规则中断");
      savedRules.set(rule.keyword, rule.category);
    },
  };
  const first = await restoreLedgerBackup(plan, empty, ops, scope, () => {});
  assert.equal(first.ok, false);
  assert.deepEqual(first.progress, { transactions: 1, rules: 1, profile: false });
  fail = false;
  const retry = await restoreLedgerBackup(plan, first.progress, ops, scope, () => {});
  assert.equal(retry.ok, true);
  assert.equal(transactionCalls, 1);
  assert.equal(savedRules.size, 2);
});

test("lost profile response retries the same profile without rewriting completed rows or rules", async () => {
  let calls = 0;
  const profileStore = new Map<string, LedgerRestorePlan["profile"]>();
  const firstOps = {
    ...operations(),
    saveProfile: async (profile: LedgerRestorePlan["profile"]) => {
      profileStore.set(scope.userId, profile);
      calls += 1;
      if (calls === 1) throw new Error("合成响应丢失");
    },
  };
  const first = await restoreLedgerBackup(plan, empty, firstOps, scope, () => {});
  assert.equal(first.ok, false);
  const retry = await restoreLedgerBackup(plan, first.progress, {
    ...firstOps,
    saveMany: async () => { throw new Error("completed transactions must be skipped"); },
    saveRule: async () => { throw new Error("completed rules must be skipped"); },
  }, scope, () => {});
  assert.equal(retry.ok, true);
  assert.equal(profileStore.size, 1);
  assert.equal(calls, 2);
});

test("session invalidation stops the next write and suppresses progress publication", async () => {
  let current = true;
  const operation = { userId: user.id, isCurrent: () => current };
  const calls: string[] = [];
  const progress: LedgerRestoreProgress[] = [];
  const result = await restoreLedgerBackup(plan, empty, {
    ...operations(),
    saveMany: async (drafts) => { current = false; calls.push("transactions"); return { ok: true, saved: drafts.length }; },
    saveRule: async () => { calls.push("rule"); },
    saveProfile: async () => { calls.push("profile"); },
  }, operation, (next) => progress.push(next));
  assert.equal(result.ok, false);
  assert.match(result.error!, /登录状态已变化/);
  assert.deepEqual(calls, ["transactions"]);
  assert.deepEqual(progress, []);
});

test("session change between rule writes prevents profile updates and refresh", async () => {
  let current = true;
  const calls: string[] = [];
  const result = await restoreLedgerBackup({ ...plan, transactions: [] }, empty, {
    ...operations(),
    saveRule: async () => { calls.push("rule"); current = false; },
    saveProfile: async () => { calls.push("profile"); },
    refresh: async () => { calls.push("refresh"); },
  }, { userId: user.id, isCurrent: () => current }, () => {});
  assert.equal(result.ok, false);
  assert.deepEqual(calls, ["rule"]);
});

test("retry after refresh failure reconciles without repeating completed writes", async () => {
  const first = await restoreLedgerBackup(plan, empty, { ...operations(), refresh: async () => { throw new Error("合成刷新失败"); } }, scope, () => {});
  assert.equal(first.ok, false);
  assert.deepEqual(first.progress, { transactions: 1, rules: 2, profile: true });
  const retry = await restoreLedgerBackup(plan, first.progress, {
    ...operations(),
    saveMany: async () => { throw new Error("completed transactions must be skipped"); },
    saveRule: async () => { throw new Error("completed rules must be skipped"); },
    saveProfile: async () => { throw new Error("completed profile must be skipped"); },
  }, scope, () => {});
  assert.equal(retry.ok, true);
});

test("incomplete successful response cannot create an infinite restore loop", async () => {
  let calls = 0;
  const result = await restoreLedgerBackup(plan, empty, {
    ...operations(),
    saveMany: async () => { calls += 1; return { ok: true, saved: 0 }; },
  }, scope, () => {});
  assert.equal(result.ok, false);
  assert.equal(calls, 1);
  assert.match(result.error!, /保存中断/);
});

test("late file read after another selection or session switch cannot produce a restore plan", async () => {
  let latest = true;
  let finishRead: (value: string) => void = () => {};
  const reading = prepareLedgerRestore({ size: 100, text: () => new Promise<string>((resolve) => { finishRead = resolve; }) }, { userId: user.id, isCurrent: () => latest });
  latest = false;
  finishRead(exportLedgerBackup(user, [], []));
  await assert.rejects(reading, /登录状态已变化/);
});

test("oversize and malformed backup files are rejected before restoration", async () => {
  let reads = 0;
  await assert.rejects(prepareLedgerRestore({ size: 26 * 1024 * 1024, text: async () => { reads += 1; return "{}"; } }, scope), /不能超过 25MB/);
  assert.equal(reads, 0);
  await assert.rejects(prepareLedgerRestore({ size: 2, text: async () => "{}" }, scope), /备份版本或账本字段无效/);
});

test("backup entry points remain disabled until the ledger data is ready", () => {
  const html = renderToStaticMarkup(createElement(Profile, {
    user,
    rows: [],
    rules: [],
    dataReady: false,
    createOperationScope: () => scope,
    onSaveMany: async () => ({ ok: true, saved: 0 }),
    refresh: async () => {},
    refreshUser: async () => user,
    notify: () => {},
    onInstall: () => {},
    onLogout: () => {},
  }));
  const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
  for (const label of ["导出全部账单", "导出完整账本", "从备份恢复"]) {
    const button = buttons.find((value) => value.includes(label));
    assert.ok(button, label);
    assert.match(button, /^<button[^>]* disabled=/, label);
  }
  assert.match(html, /账本读取完成后可备份\/恢复/);
});


test("successful restore respects the fifty-row batch boundary", async () => {
  const batches: number[] = [];
  const transactions = Array.from({ length: 51 }, (_, index) => ({ ...draft, id: `batch-${index}` }));
  const result = await restoreLedgerBackup({ ...plan, transactions }, empty, {
    ...operations(),
    saveMany: async (rows) => { batches.push(rows.length); return { ok: true, saved: rows.length }; },
  }, scope, () => {});
  assert.equal(result.ok, true);
  assert.equal(result.progress.transactions, 51);
  assert.deepEqual(batches, [50, 1]);
});
