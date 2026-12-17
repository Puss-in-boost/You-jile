import test from "node:test";
import assert from "node:assert/strict";
import type { CategoryRule, Draft, Transaction, User } from "../src/types";
import type { LedgerOperationScope } from "../src/lib/ledger-operation";
import { createIdempotentBatch } from "../src/lib/idempotent-batch";
import { loadMockedModule } from "./helpers/module-harness";

type Ledger = ReturnType<typeof import("../src/hooks/use-ledger").useLedgerState>;
type Cleanup = () => void;
type Dependencies = readonly unknown[];
type LedgerResponse = { userId: string; transactions: Transaction[]; rules: CategoryRule[] };
type UserResponse = { user: User | null; supabase: boolean };
type AuthListener = (event: string, session: { user: { id: string } } | null) => void;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

function user(id: string): User {
  return { id, email: `${id}@example.com`, isDemo: false };
}

function transaction(owner: string, id = `${owner}-bill`): Transaction {
  return {
    id, userId: owner, type: "expense", amount: "18.50", category: "餐饮",
    subcategory: "饮料", emoji: "☕", title: `${owner} 的合成账单`, date: "2026-11-18",
    source: "manual", account: "微信", createdAt: "2026-11-18T08:00:00.000Z",
    updatedAt: "2026-11-18T08:00:00.000Z",
  };
}

async function flush() {
  for (let index = 0; index < 24; index++) await Promise.resolve();
}

function createHarness() {
  let cursor = 0;
  let currentUserId = "A";
  let authListener: AuthListener | undefined;
  const cacheSnapshots = new Map<string, LedgerResponse>();
  const cacheStats = { memoryReads: 0, durableReads: 0, writes: 0, removals: 0 };
  let nextTimer = 1;
  const state = new Map<number, unknown>();
  const refs = new Map<number, { current: unknown }>();
  const callbacks = new Map<number, { dependencies: Dependencies; callback: unknown }>();
  const effects = new Map<number, { dependencies?: Dependencies; cleanup?: Cleanup }>();
  const pendingEffects: Cleanup[] = [];
  const listeners = new Map<string, Set<Cleanup>>();
  const timers = new Map<number, { callback: Cleanup; delay: number }>();
  const redirects: string[] = [];
  const calls = {
    reads: 0,
    verifiedReads: [] as string[],
    creates: [] as LedgerOperationScope[],
    restores: [] as string[],
    deletes: [] as string[],
  };
  let clearCacheCalls = 0;
  const sameDependencies = (left?: Dependencies, right?: Dependencies) =>
    left !== undefined && right !== undefined && left.length === right.length &&
    left.every((value, index) => Object.is(value, right[index]));

  // This dispatcher runs the actual hook and commits effect lifecycles without a DOM or network.
  const react = {
    createContext<T>(defaultValue: T) {
      return { Provider: function Provider() {}, defaultValue };
    },
    createElement() { return null; },
    useContext<T>(context: { defaultValue: T }) { return context.defaultValue; },
    useState<T>(initial: T | (() => T)) {
      const index = cursor++;
      if (!state.has(index)) state.set(index, typeof initial === "function" ? (initial as () => T)() : initial);
      const setValue = (next: T | ((previous: T) => T)) => {
        state.set(index, typeof next === "function" ? (next as (previous: T) => T)(state.get(index) as T) : next);
      };
      return [state.get(index) as T, setValue];
    },
    useRef<T>(initial: T) {
      const index = cursor++;
      if (!refs.has(index)) refs.set(index, { current: initial });
      return refs.get(index) as { current: T };
    },
    useCallback<T>(callback: T, dependencies: Dependencies) {
      const index = cursor++;
      if (!sameDependencies(callbacks.get(index)?.dependencies, dependencies))
        callbacks.set(index, { callback, dependencies });
      return callbacks.get(index)!.callback as T;
    },
    useEffect(setup: () => Cleanup | void, dependencies?: Dependencies) {
      const index = cursor++;
      const previous = effects.get(index);
      if (sameDependencies(previous?.dependencies, dependencies)) return;
      const effect = { dependencies, cleanup: undefined as Cleanup | undefined };
      effects.set(index, effect);
      pendingEffects.push(() => {
        previous?.cleanup?.();
        effect.cleanup = setup() || undefined;
      });
    },
  };

  const api: {
    getUser: (
      scope?: LedgerOperationScope,
      onIdentityVerified?: (identity: { id: string; email?: string }) => LedgerOperationScope | void,
    ) => Promise<UserResponse>;
    getTransactions: (scope?: LedgerOperationScope) => Promise<LedgerResponse>;
    createTransaction: (draft: Draft, scope?: LedgerOperationScope) => Promise<Transaction>;
    updateTransaction: (id: string, draft: Draft, scope?: LedgerOperationScope) => Promise<Transaction>;
    deleteTransaction: (id: string, scope?: LedgerOperationScope) => Promise<Transaction>;
    restoreTransaction: (row: Transaction, scope?: LedgerOperationScope) => Promise<Transaction>;
    request: () => Promise<unknown>;
    signOut: () => Promise<{ error?: Error }>;
  } = {
    getUser: async (_scope, onIdentityVerified) => {
      const current = user(currentUserId);
      onIdentityVerified?.({ id: current.id, email: current.email });
      return { user: current, supabase: true };
    },
    getTransactions: async (_scope, verifiedUserId) => {
      calls.reads++;
      if (verifiedUserId) calls.verifiedReads.push(verifiedUserId);
      return { userId: currentUserId, transactions: [transaction(currentUserId)], rules: [] };
    },
    createTransaction: async (draft, scope) => {
      if (scope) calls.creates.push(scope);
      return { ...transaction(currentUserId, draft.id), ...draft, userId: currentUserId };
    },
    updateTransaction: async (id) => transaction(currentUserId, id),
    deleteTransaction: async (id) => {
      calls.deletes.push(id);
      return transaction(currentUserId, id);
    },
    restoreTransaction: async (row) => {
      calls.restores.push(row.userId);
      return row;
    },
    request: async () => ({}),
    signOut: async () => ({}),
  };
  const channel = {
    on() { return channel; },
    subscribe() { return channel; },
  };
  const client = {
    auth: {
      onAuthStateChange(callback: AuthListener) {
        authListener = callback;
        return { data: { subscription: { unsubscribe() { authListener = undefined; } } } };
      },
      signOut: () => api.signOut(),
    },
    channel: () => channel,
    removeChannel: async () => {},
  };
  const setTimer = (callback: Cleanup, delay: number) => {
    const id = nextTimer++;
    timers.set(id, { callback, delay });
    return id;
  };
  const window = {
    location: {
      replace: (url: string) => redirects.push(url),
      assign: (url: string) => redirects.push(url),
    },
    localStorage: { getItem() { return null; } },
    setTimeout(callback: Cleanup) { queueMicrotask(callback); return nextTimer++; },
    addEventListener(event: string, callback: Cleanup) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(callback);
    },
    removeEventListener(event: string, callback: Cleanup) { listeners.get(event)?.delete(callback); },
  };
  const { useLedgerState: runLedgerHook } = loadMockedModule<{ useLedgerState: () => Ledger }>("src/hooks/use-ledger.ts", {
    react,
    "@/lib/transactions": api,
    "@/lib/supabase": { hasSupabase: true, getSupabase: () => client },
    "@/lib/idempotent-batch": { createIdempotentBatch },
    "@/lib/ledger-cache": {
      readLedgerCache: (owner: string) => {
        cacheStats.durableReads++;
        return cacheSnapshots.get(owner) ?? null;
      },
      readLedgerMemoryCache: (owner: string) => {
        cacheStats.memoryReads++;
        return cacheSnapshots.get(owner) ?? null;
      },
      writeLedgerCache: (owner: string, transactions: Transaction[], rules: CategoryRule[]) => {
        cacheStats.writes++;
        cacheSnapshots.set(owner, { userId: owner, transactions, rules });
        return true;
      },
      removeLedgerCache: (owner: string) => {
        cacheStats.removals++;
        cacheSnapshots.delete(owner);
      },
      clearLedgerCaches: () => {
        clearCacheCalls++;
        cacheSnapshots.clear();
      },
    },
  }, {
    window,
    document: { visibilityState: "visible" },
    setTimeout: setTimer,
    clearTimeout: (id: number) => timers.delete(id),
    setInterval: () => nextTimer++,
    clearInterval: () => {},
  });
  const render = () => {
    cursor = 0;
    const ledger = runLedgerHook();
    while (pendingEffects.length) pendingEffects.shift()!();
    return ledger;
  };
  const settle = async () => { await flush(); return render(); };
  const emitAuth = (event: string, id: string | null) => {
    if (id) currentUserId = id;
    authListener?.(event, id ? { user: { id } } : null);
  };
  return {
    api, calls, render, settle, redirects,
    cachedReads: () => cacheStats.memoryReads + cacheStats.durableReads,
    cacheStats,
    clearCacheCalls: () => clearCacheCalls,
    seedCache: (owner: string, data: LedgerResponse) => cacheSnapshots.set(owner, data),
    cachedSnapshot: (owner: string) => cacheSnapshots.get(owner),
    switchUser: (id: string) => emitAuth("SIGNED_IN", id),
    emitAuth,
    focus() { for (const listener of listeners.get("focus") ?? []) listener(); },
    timerFor(delay: number) { return [...timers.values()].find((timer) => timer.delay === delay)?.callback; },
    unmount() { for (const effect of effects.values()) effect.cleanup?.(); },
  };
}

async function initializedHarness() {
  const harness = createHarness();
  harness.render();
  await harness.settle();
  return harness;
}

test("identity verification keeps cached data hidden and never starts a ledger read first", async () => {
  const harness = createHarness();
  const pendingUser = deferred<UserResponse>();
  harness.api.getUser = () => pendingUser.promise;
  const before = harness.render();
  assert.equal(before.user, null);
  assert.equal(before.rows.length, 0);
  assert.equal(before.loading, true);
  assert.equal(harness.calls.reads, 0);
  assert.equal(harness.cachedReads(), 0);
  assert.throws(() => before.createOperationScope(), /请先确认登录状态/);
  pendingUser.resolve({ user: user("A"), supabase: true });
  const after = await harness.settle();
  assert.equal(after.user?.id, "A");
  assert.equal(after.rows[0].userId, "A");
  assert.deepEqual(harness.calls.verifiedReads, ["A"]);
});

test("a verified account can show its cached ledger while cloud reconciliation continues", async () => {
  const harness = createHarness();
  harness.seedCache("A", {
    userId: "A",
    transactions: [transaction("A", "cached-A")],
    rules: [],
  });
  const profile = deferred<UserResponse>();
  const cloud = deferred<LedgerResponse>();
  harness.api.getUser = async (_scope, onIdentityVerified) => {
    onIdentityVerified?.({ id: "A", email: "A@example.com" });
    return profile.promise;
  };
  harness.api.getTransactions = () => cloud.promise;

  harness.render();
  await flush();
  let current = harness.render();
  assert.equal(current.user?.id, "A");
  assert.equal(current.loading, false);
  assert.equal(current.syncing, true);
  assert.equal(current.rows[0].id, "cached-A");
  assert.equal(harness.cacheStats.memoryReads, 1);
  assert.equal(harness.cacheStats.durableReads, 0);

  profile.resolve({ user: user("A"), supabase: true });
  await flush();
  cloud.resolve({ userId: "A", transactions: [transaction("A", "cloud-A")], rules: [] });
  current = await harness.settle();
  assert.equal(current.syncing, false);
  assert.equal(current.rows[0].id, "cloud-A");
  assert.equal(harness.cachedSnapshot("A")?.transactions[0].id, "cloud-A");
});

test("initial cloud rows become visible without waiting for profile enrichment", async () => {
  const harness = createHarness();
  const profile = deferred<UserResponse>();
  harness.api.getUser = async (_scope, onIdentityVerified) => {
    onIdentityVerified?.({ id: "A", email: "A@example.com" });
    return profile.promise;
  };
  harness.api.getTransactions = async () => ({
    userId: "A",
    transactions: [transaction("A", "first-cloud-A")],
    rules: [],
  });

  harness.render();
  let current = await harness.settle();
  assert.equal(current.loading, false);
  assert.equal(current.syncing, false);
  assert.equal(current.rows[0].id, "first-cloud-A");
  assert.equal(current.user?.id, "A");

  profile.resolve({ user: { ...user("A"), displayName: "合成资料" }, supabase: true });
  current = await harness.settle();
  assert.equal(current.user?.displayName, "合成资料");
});

test("a signed-out identity event removes that account's local cache", async () => {
  const harness = await initializedHarness();
  harness.emitAuth("SIGNED_OUT", null);
  await harness.settle();
  assert.equal(harness.cacheStats.removals, 1);
});

test("switching accounts removes the previous account's local cache", async () => {
  const harness = await initializedHarness();
  harness.switchUser("B");
  await harness.settle();
  assert.equal(harness.cacheStats.removals, 1);
  assert.equal(harness.cachedSnapshot("A"), undefined);
});

test("an initial signed-out session clears persisted ledger caches", async () => {
  const harness = createHarness();
  harness.seedCache("A", { userId: "A", transactions: [transaction("A")], rules: [] });
  harness.render();
  harness.emitAuth("INITIAL_SESSION", null);
  await harness.settle();
  assert.equal(harness.clearCacheCalls(), 1);
  assert.equal(harness.cachedSnapshot("A"), undefined);
});

test("explicit logout removes the verified account's cache", async () => {
  const harness = await initializedHarness();
  await harness.render().logout();
  assert.equal(harness.cacheStats.removals, 1);
});

test("confirmed single-save and delete mutations update the local ledger snapshot", async () => {
  const harness = await initializedHarness();
  const reconciliation = deferred<LedgerResponse>();
  harness.api.getTransactions = () => reconciliation.promise;
  const state = harness.render();
  const added = transaction("A", "added-A");

  assert.equal((await state.save(added)).ok, true);
  assert.equal(harness.cachedSnapshot("A")?.transactions.some((row) => row.id === "added-A"), true);

  await harness.render().remove(added);
  assert.equal(harness.cachedSnapshot("A")?.transactions.some((row) => row.id === "added-A"), false);
  reconciliation.resolve({ userId: "A", transactions: [transaction("A")], rules: [] });
  await flush();
});

test("A-B-A rejects a prior A read and invalidates prior A operation scopes", async () => {
  const harness = await initializedHarness();
  const firstA = harness.render();
  const oldScope = firstA.createOperationScope();
  const oldRead = deferred<LedgerResponse>();
  harness.api.getTransactions = () => oldRead.promise;
  const reading = firstA.refresh();
  harness.switchUser("B");
  harness.api.getTransactions = async () => ({ userId: "B", transactions: [transaction("B")], rules: [] });
  assert.equal(harness.render().rows.length, 0);
  await harness.settle();
  harness.switchUser("A");
  harness.api.getTransactions = async () => ({ userId: "A", transactions: [transaction("A", "new-A")], rules: [] });
  await harness.settle();
  oldRead.resolve({ userId: "A", transactions: [transaction("A", "old-A")], rules: [] });
  await reading;
  const current = await harness.settle();
  assert.equal(current.rows[0].id, "new-A");
  assert.equal(oldScope.isCurrent?.(), false);
  assert.throws(() => firstA.createOperationScope(), /登录状态已变化/);
});

for (const operation of ["save", "saveMany", "remove", "undo"] as const) {
  test(`a stale ${operation} finally cannot unlock B's newer save`, async () => {
    const harness = await initializedHarness();
    let state = harness.render();
    if (operation === "undo") { await state.remove(transaction("A")); state = harness.render(); }
    const oldRequest = deferred<Transaction>();
    harness.api.createTransaction = () => oldRequest.promise;
    harness.api.deleteTransaction = () => oldRequest.promise;
    harness.api.restoreTransaction = () => oldRequest.promise;
    const oldOperation = operation === "save" ? state.save(transaction("A"))
      : operation === "saveMany" ? state.saveMany([transaction("A")])
      : operation === "remove" ? state.remove(transaction("A"))
      : state.undo();
    harness.switchUser("B");
    state = await harness.settle();
    const newRequest = deferred<Transaction>();
    let newWrites = 0;
    harness.api.createTransaction = () => { newWrites++; return newRequest.promise; };
    const newOperation = state.save(transaction("B", "new-B"));
    oldRequest.resolve(transaction("A"));
    await oldOperation;
    state = harness.render();
    assert.equal(state.busy, true);
    const duplicate = await state.save(transaction("B", "another-B"));
    assert.equal(duplicate.ok, false);
    assert.match(duplicate.error ?? "", /正在保存上一笔/);
    assert.equal(newWrites, 1);
    newRequest.resolve(transaction("B", "new-B"));
    await newOperation;
    assert.equal(harness.render().busy, false);
  });
}

test("a batch checks its captured scope before every next write", async () => {
  const harness = await initializedHarness();
  const state = harness.render();
  const writes: string[] = [];
  harness.api.createTransaction = async (draft, scope) => {
    writes.push(scope!.userId);
    if (writes.length === 1) {
      // Switch after the first response check but before the batch resumes its loop.
      queueMicrotask(() => queueMicrotask(() => harness.switchUser("B")));
    }
    return { ...transaction("A", draft.id), ...draft, userId: "A" };
  };
  const result = await state.saveMany([transaction("A", "first"), transaction("A", "second")]);
  await harness.settle();
  assert.equal(writes.join(","), "A");
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /登录状态已变化/);
  assert.equal(harness.render().user?.id, "B");
});

test("switching identity clears delete undo state and private notifications", async () => {
  const harness = await initializedHarness();
  const state = harness.render();
  await state.remove(transaction("A"));
  state.setToast("A 的合成私有通知");
  const priorA = harness.render();
  assert.equal(priorA.lastDeleted?.userId, "A");
  harness.switchUser("B");
  let current = harness.render();
  assert.equal(current.lastDeleted, null);
  assert.equal(current.toast, "");
  await harness.settle();
  await priorA.undo();
  await priorA.remove(transaction("A"));
  await priorA.save(transaction("A"));
  assert.equal(harness.calls.restores.length, 0);
  assert.equal(harness.calls.creates.length, 0);
  assert.equal(harness.calls.deletes.length, 1);
  harness.switchUser("A");
  current = await harness.settle();
  priorA.setToast("迟到的 A 通知");
  await priorA.undo();
  assert.equal(harness.render().toast, "");
  assert.equal(current.lastDeleted, null);
  assert.equal(harness.calls.restores.length, 0);
});

test("an expired deletion timer cannot clear the current account's undo", async () => {
  const harness = await initializedHarness();
  await harness.render().remove(transaction("A"));
  const oldTimer = harness.timerFor(10000)!;
  harness.switchUser("B");
  const state = await harness.settle();
  await state.remove(transaction("B"));
  oldTimer();
  assert.equal(harness.render().lastDeleted?.userId, "B");
});

test("A-B-A cannot accept a delete response from A's previous session", async () => {
  const harness = await initializedHarness();
  const wait = deferred<Transaction>();
  harness.api.deleteTransaction = () => wait.promise;
  const removing = harness.render().remove(transaction("A"));
  harness.switchUser("B");
  await harness.settle();
  harness.switchUser("A");
  await harness.settle();
  wait.resolve(transaction("A"));
  await removing;
  const current = harness.render();
  assert.equal(current.lastDeleted, null);
  assert.equal(current.rows[0].id, "A-bill");
});

for (const operation of ["save", "remove", "undo"] as const) {
  test(`an old ${operation} failure cannot reveal A's error in B`, async () => {
    const harness = await initializedHarness();
    let state = harness.render();
    if (operation === "undo") { await state.remove(transaction("A")); state = harness.render(); }
    const wait = deferred<Transaction>();
    harness.api.createTransaction = () => wait.promise;
    harness.api.deleteTransaction = () => wait.promise;
    harness.api.restoreTransaction = () => wait.promise;
    const pending = operation === "save" ? state.save(transaction("A"))
      : operation === "remove" ? state.remove(transaction("A")) : state.undo();
    harness.switchUser("B");
    await harness.settle();
    wait.reject(new Error("A 的合成私有错误"));
    await pending;
    assert.equal(harness.render().toast, "");
    assert.equal(harness.render().error, "");
  });
}

test("a rejected focus refresh cannot write a stale error across identities", async () => {
  const harness = await initializedHarness();
  const wait = deferred<LedgerResponse>();
  harness.api.getTransactions = () => wait.promise;
  harness.focus();
  harness.switchUser("B");
  harness.api.getTransactions = async () => ({ userId: "B", transactions: [transaction("B")], rules: [] });
  await harness.settle();
  wait.reject(new Error("A 的合成读取错误"));
  await flush();
  assert.equal(harness.render().error, "");
});

test("a saved bill's background refresh cannot publish errors after a switch", async () => {
  const harness = await initializedHarness();
  const wait = deferred<LedgerResponse>();
  harness.api.getTransactions = () => wait.promise;
  assert.equal((await harness.render().save(transaction("A", "new-A"))).ok, true);
  harness.switchUser("B");
  harness.api.getTransactions = async () => ({ userId: "B", transactions: [transaction("B")], rules: [] });
  await harness.settle();
  wait.reject(new Error("A 的后台同步错误"));
  await flush();
  assert.equal(harness.render().error, "");
});

test("profile refresh drops stale user objects and failures", async () => {
  const harness = await initializedHarness();
  const wait = deferred<UserResponse>();
  harness.api.getUser = () => wait.promise;
  const reading = harness.render().refreshUser();
  harness.switchUser("B");
  harness.api.getUser = async () => ({ user: user("B"), supabase: true });
  await harness.settle();
  wait.resolve({ user: user("A"), supabase: true });
  assert.equal(await reading, null);
  assert.equal(harness.render().user?.id, "B");
});

test("identity loading rejects a verified user different from its auth event", async () => {
  const harness = await initializedHarness();
  harness.api.getUser = async () => ({ user: user("A"), supabase: true });
  harness.switchUser("B");
  const current = await harness.settle();
  assert.equal(current.user, null);
  assert.equal(current.rows.length, 0);
  assert.match(current.error, /登录状态已变化/);
});

test("an initial signed-out event invalidates an in-flight identity verification", async () => {
  const harness = createHarness();
  const wait = deferred<UserResponse>();
  harness.api.getUser = () => wait.promise;
  harness.render();
  harness.emitAuth("INITIAL_SESSION", null);
  wait.resolve({ user: user("A"), supabase: true });
  const current = await harness.settle();
  assert.equal(current.user, null);
  assert.equal(current.rows.length, 0);
  assert.equal(harness.calls.reads, 0);
  assert.equal(harness.redirects.join(","), "/login");
});

test("a late logout response cannot clear a newly verified account", async () => {
  const harness = await initializedHarness();
  const wait = deferred<{ error?: Error }>();
  harness.api.signOut = () => wait.promise;
  const signingOut = harness.render().logout();
  harness.switchUser("B");
  await harness.settle();
  wait.resolve({});
  await signingOut;
  assert.equal(harness.render().user?.id, "B");
  assert.equal(harness.redirects.length, 0);
});

test("unmount invalidates pending mutation scopes and suppresses late notices", async () => {
  const harness = await initializedHarness();
  const state = harness.render();
  const scope = state.createOperationScope();
  const wait = deferred<Transaction>();
  harness.api.createTransaction = () => wait.promise;
  const saving = state.save(transaction("A"));
  harness.unmount();
  wait.reject(new Error("组件卸载后的合成错误"));
  const result = await saving;
  assert.equal(scope.isCurrent(), false);
  assert.equal(result.ok, false);
});


test("batched A-B-A events install a fresh sync listener for the new epoch", async () => {
  const harness = await initializedHarness();
  harness.switchUser("B");
  harness.switchUser("A");
  await harness.settle();
  const before = harness.calls.reads;
  harness.focus();
  await harness.settle();
  assert.equal(harness.calls.reads, before + 1);
});

test("an expired toast timer cannot dismiss the new account's notification", async () => {
  const harness = await initializedHarness();
  harness.render().setToast("合成提示");
  harness.render();
  const oldTimer = harness.timerFor(4200)!;
  harness.switchUser("B");
  const current = await harness.settle();
  current.setToast("B 的合成提示");
  harness.render();
  oldTimer();
  assert.equal(harness.render().toast, "B 的合成提示");
});

test("a superseded same-account refresh failure cannot replace a successful refresh", async () => {
  const harness = await initializedHarness();
  const wait = deferred<LedgerResponse>();
  harness.api.getTransactions = () => wait.promise;
  const oldRead = harness.render().refresh();
  harness.api.getTransactions = async () => ({ userId: "A", transactions: [transaction("A", "newest-A")], rules: [] });
  await harness.render().refresh();
  wait.reject(new Error("已过时的合成读取错误"));
  await oldRead;
  const current = harness.render();
  assert.equal(current.rows[0].id, "newest-A");
  assert.equal(current.error, "");
});


test("a failed single save retries its original ID in the same verified session", async () => {
  const harness = await initializedHarness();
  const ids: string[] = [];
  const persisted = new Map<string, Transaction>();
  harness.api.createTransaction = async (draft, scope) => {
    assert.equal(scope?.userId, "A");
    assert.equal(scope?.isCurrent?.(), true);
    ids.push(draft.id!);
    const row = { ...transaction("A", draft.id), ...draft, userId: "A" };
    persisted.set(row.id, row);
    if (ids.length === 1) throw new Error("合成已提交响应丢失");
    return row;
  };
  const draft = { ...transaction("A"), id: undefined };
  assert.equal((await harness.render().save(draft)).ok, false);
  assert.equal(harness.render().busy, false);
  assert.equal((await harness.render().save(draft)).ok, true);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  assert.equal(persisted.size, 1);
});

test("a partial batch keeps confirmed rows and retries the unconfirmed ID", async () => {
  const harness = await initializedHarness();
  const persisted = new Map<string, Transaction>();
  const calls: string[] = [];
  const drafts = [
    { ...transaction("A"), id: undefined, title: "合成第一笔" },
    { ...transaction("A"), id: undefined, title: "合成第二笔" },
  ];
  harness.api.createTransaction = async (draft) => {
    calls.push(draft.id!);
    const row = { ...transaction("A", draft.id), ...draft, userId: "A" };
    persisted.set(row.id, row);
    if (calls.length === 2) throw new Error("合成第二笔响应丢失");
    return row;
  };
  harness.api.getTransactions = async () => ({ userId: "A", transactions: [...persisted.values()], rules: [] });
  const partial = await harness.render().saveMany(drafts);
  assert.equal(partial.ok, false);
  assert.equal(partial.saved, 1);
  assert.equal(harness.render().busy, false);
  const retry = await harness.render().saveMany([drafts[1]]);
  assert.equal(retry.ok, true);
  assert.equal(retry.saved, 1);
  assert.equal(calls[1], calls[2]);
  assert.equal(persisted.size, 2);
});

test("a mutation response for a different owner never enters the verified ledger", async () => {
  const harness = await initializedHarness();
  harness.api.createTransaction = async () => transaction("B");
  const result = await harness.render().save(transaction("A"));
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /登录状态已变化/);
  assert.equal(harness.render().rows.some((row) => row.userId !== "A"), false);
});


test("an auth event pins profile verification to its expected owner before ledger access", async () => {
  const harness = await initializedHarness();
  let verificationScope: LedgerOperationScope | undefined;
  const wait = deferred<UserResponse>();
  harness.api.getUser = (scope) => {
    verificationScope = scope;
    return wait.promise;
  };
  harness.switchUser("B");
  await flush();
  assert.equal(verificationScope?.userId, "B");
  assert.equal(verificationScope?.isCurrent?.(), true);
  harness.switchUser("C");
  assert.equal(verificationScope?.isCurrent?.(), false);
  harness.api.getUser = async () => ({ user: user("C"), supabase: true });
  wait.resolve({ user: user("B"), supabase: true });
  const current = await harness.settle();
  assert.equal(current.user?.id, "C");
});


test("batched A-B-A exposes a new session epoch for account-scoped component keys", async () => {
  const harness = await initializedHarness();
  const before = harness.render();
  const previousEpoch = before.sessionEpoch;
  const previousKey = `${before.user!.id}:${previousEpoch}`;
  const previousScope = before.createOperationScope();
  harness.switchUser("B");
  harness.switchUser("A");
  const reset = harness.render();
  assert.ok(reset.sessionEpoch >= previousEpoch + 2);
  assert.equal(reset.user, null);
  const current = await harness.settle();
  assert.equal(current.user?.id, "A");
  assert.equal(current.sessionEpoch, reset.sessionEpoch);
  assert.notEqual(`${current.user!.id}:${current.sessionEpoch}`, previousKey);
  assert.equal(previousScope.isCurrent?.(), false);
  assert.equal(current.createOperationScope().isCurrent?.(), true);
});
