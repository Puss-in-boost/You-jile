import test from "node:test";
import assert from "node:assert/strict";
import { loadMockedModule } from "./helpers/module-harness";
import * as categories from "../src/lib/categories";
import * as backups from "../src/lib/ledger-backup";
import * as restores from "../src/lib/ledger-restore";
import * as operations from "../src/lib/ledger-operation";
import * as csv from "../src/lib/ledger-csv";
import type { User } from "../src/types";

type ElementNode = { type: unknown; props: Record<string, unknown>; key?: unknown };
type SessionResult = { data: { session: { user: { id: string } } | null }; error: { message: string } | null };
type UpdateResult = { error: { message: string } | null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

async function flush() {
  for (let index = 0; index < 24; index++) await Promise.resolve();
}

function text(node: unknown): string {
  if (Array.isArray(node)) return node.map(text).join("");
  if (node && typeof node === "object" && "props" in node) return text((node as ElementNode).props.children);
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

function findNodes(node: unknown, predicate: (element: ElementNode) => boolean): ElementNode[] {
  if (Array.isArray(node)) return node.flatMap((child) => findNodes(child, predicate));
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as ElementNode;
  return [...(predicate(element) ? [element] : []), ...findNodes(element.props.children, predicate)];
}

function createHarness(cloud = true) {
  let cursor = 0;
  let epoch = 1;
  let mutations = 0;
  const state = new Map<number, unknown>();
  const refs = new Map<number, { current: unknown }>();
  const effects = new Map<number, (() => void) | undefined>();
  const pendingEffects: Array<() => void> = [];
  const notices: string[] = [];
  const calls = { getSession: 0, updatePassword: 0, saveProfile: 0, saveRule: 0 };
  const user: User = { id: "synthetic-owner", email: "synthetic@example.invalid", isDemo: false, displayName: "合成用户", defaultAccount: "微信", currency: "CNY" };
  const api = {
    getSession: async (): Promise<SessionResult> => ({ data: { session: { user: { id: user.id } } }, error: null }),
    updateUser: async (): Promise<UpdateResult> => ({ error: null }),
  };
  const jsx = (type: unknown, props: Record<string, unknown>, key?: unknown): ElementNode => ({ type, props, key });
  const react = {
    useState<T>(initial: T | (() => T)) {
      const index = cursor++;
      if (!state.has(index)) state.set(index, typeof initial === "function" ? (initial as () => T)() : initial);
      return [state.get(index), (next: T | ((old: T) => T)) => {
        mutations += 1;
        state.set(index, typeof next === "function" ? (next as (old: T) => T)(state.get(index) as T) : next);
      }];
    },
    useRef<T>(initial: T) {
      const index = cursor++;
      if (!refs.has(index)) refs.set(index, { current: initial });
      return refs.get(index);
    },
    useEffect(setup: () => void | (() => void)) {
      const index = cursor++;
      if (!effects.has(index)) {
        effects.set(index, undefined);
        pendingEffects.push(() => effects.set(index, setup() || undefined));
      }
    },
  };
  const client = {
    auth: {
      getSession: () => { calls.getSession += 1; return api.getSession(); },
      updateUser: (input: { password: string }) => {
        assert.equal(input.password, "synthetic-password-01");
        calls.updatePassword += 1;
        return api.updateUser();
      },
    },
  };
  const { Profile } = loadMockedModule<{ Profile: (props: Record<string, unknown>) => ElementNode }>("src/components/Profile.tsx", {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: Symbol("fragment") },
    "lucide-react": {},
    "next/link": { __esModule: true, default: "mock-link" },
    "@/lib/categories": categories,
    "@/lib/ledger-backup": backups,
    "@/lib/ledger-restore": restores,
    "@/lib/ledger-operation": operations,
    "@/lib/ledger-csv": csv,
    "@/lib/supabase": {
      hasSupabase: cloud,
      getSupabase: () => cloud ? client : null,
      friendlySupabaseError: (error: { message?: string } | null, fallback: string) => error?.message || fallback,
    },
    "@/lib/transactions": {
      updateUserProfile: async () => { calls.saveProfile += 1; },
      upsertUserCategoryRule: async () => { calls.saveRule += 1; },
      deleteUserCategoryRule: async () => ({ reclassified: 0 }),
      reclassifyTransactionsToCurrentRules: async () => ({ reclassified: 0 }),
      uploadUserAvatar: async () => {},
      removeUserAvatar: async () => {},
    },
  });
  const props = {
    user, rules: [], rows: [], dataReady: true,
    createOperationScope: () => {
      const captured = epoch;
      return { userId: user.id, isCurrent: () => captured === epoch };
    },
    onSaveMany: async (rows: unknown[]) => ({ ok: true, saved: rows.length }),
    refresh: async () => {},
    refreshUser: async () => user,
    notify: (message: string) => notices.push(message),
    onInstall: () => {},
    onLogout: () => {},
  };
  const render = () => {
    cursor = 0;
    const tree = Profile(props);
    while (pendingEffects.length) pendingEffects.shift()!();
    return tree;
  };
  const click = (label: string) => {
    const node = findNodes(render(), (element) => element.type === "button" && text(element).startsWith(label))[0];
    assert.ok(node, label);
    return (node.props.onClick as () => unknown)();
  };
  const openPassword = () => {
    click("修改密码");
    for (const input of findNodes(render(), (element) => element.type === "input" && element.props.type === "password")) {
      (input.props.onChange as (event: unknown) => void)({ target: { value: "synthetic-password-01" } });
    }
  };
  const submitPassword = () => {
    const form = findNodes(render(), (element) => element.type === "form" && element.props.className === "password-change-form")[0];
    assert.ok(form);
    return (form.props.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({ preventDefault() {} });
  };
  return {
    api, calls, user, notices, render, click, openPassword, submitPassword,
    invalidatesSession() { epoch += 1; },
    mutationCount: () => mutations,
    unmount() { for (const cleanup of effects.values()) cleanup?.(); },
  };
}

test("password update validates the session owner before calling auth update", async () => {
  const harness = createHarness();
  harness.openPassword();
  harness.api.getSession = async () => ({ data: { session: { user: { id: "another-synthetic-owner" } } }, error: null });
  await harness.submitPassword();
  assert.equal(harness.calls.updatePassword, 0);
  assert.equal(harness.notices.length, 0);
  assert.match(text(harness.render()), /登录状态已变化/);
});

test("password update stops after a session read outlives its captured epoch", async () => {
  const harness = createHarness();
  harness.openPassword();
  const waiting = deferred<SessionResult>();
  harness.api.getSession = () => waiting.promise;
  const pending = harness.submitPassword();
  harness.invalidatesSession();
  const before = harness.mutationCount();
  waiting.resolve({ data: { session: { user: { id: harness.user.id } } }, error: null });
  await pending;
  assert.equal(harness.calls.updatePassword, 0);
  assert.equal(harness.mutationCount(), before);
  assert.equal(harness.notices.length, 0);
});

test("late password update completion cannot change old UI state or publish a notification", async () => {
  const harness = createHarness();
  harness.openPassword();
  const waiting = deferred<UpdateResult>();
  harness.api.updateUser = () => waiting.promise;
  const pending = harness.submitPassword();
  await flush();
  assert.equal(harness.calls.updatePassword, 1);
  harness.invalidatesSession();
  const before = harness.mutationCount();
  waiting.resolve({ error: null });
  await pending;
  assert.equal(harness.mutationCount(), before);
  assert.equal(harness.notices.length, 0);
});

test("unmounted password form suppresses a rejected session read", async () => {
  const harness = createHarness();
  harness.openPassword();
  const waiting = deferred<SessionResult>();
  harness.api.getSession = () => waiting.promise;
  const pending = harness.submitPassword();
  harness.unmount();
  const before = harness.mutationCount();
  waiting.reject(new Error("合成异步读取错误"));
  await pending;
  assert.equal(harness.calls.updatePassword, 0);
  assert.equal(harness.mutationCount(), before);
  assert.equal(harness.notices.length, 0);
});

test("current-session password success clears the form and releases busy state", async () => {
  const harness = createHarness();
  harness.openPassword();
  await harness.submitPassword();
  assert.equal(harness.calls.getSession, 1);
  assert.equal(harness.calls.updatePassword, 1);
  assert.equal(harness.notices.length, 1);
  assert.equal(findNodes(harness.render(), (element) => element.type === "form" && element.props.className === "password-change-form").length, 0);
  harness.openPassword();
  const inputs = findNodes(harness.render(), (element) => element.type === "input" && element.props.type === "password");
  assert.equal(inputs.every((input) => input.props.disabled === false), true);
});

test("local registered account completes restore without unsupported cloud profile writes", async () => {
  const harness = createHarness(false);
  const content = backups.exportLedgerBackup(harness.user, [], [{ id: "synthetic-rule", keyword: "合成咖啡", normalizedKeyword: "合成咖啡", category: "餐饮", subcategory: "饮料" }]);
  const file = { size: new TextEncoder().encode(content).length, text: async () => content };
  const input = findNodes(harness.render(), (element) => element.type === "input" && element.props.accept === ".json,application/json")[0];
  assert.ok(input);
  (input.props.onChange as (event: unknown) => void)({ target: { files: [file] }, currentTarget: { value: "synthetic.json" } });
  await flush();
  harness.click("恢复账本");
  await flush();
  assert.equal(harness.calls.saveRule, 1);
  assert.equal(harness.calls.saveProfile, 0);
  assert.match(text(harness.render()), /恢复完成/);
  assert.match(text(harness.render()), /本部署仅恢复账单与分类规则/);
});
