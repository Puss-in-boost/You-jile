"use client";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { User, Transaction, CategoryRule, Draft } from "@/types";
import type { LedgerOperationScope } from "@/lib/ledger-operation";
import {
  getUser,
  getTransactions,
  request,
  createTransaction,
  updateTransaction,
  deleteTransaction,
  restoreTransaction,
} from "@/lib/transactions";
import { getSupabase, hasSupabase } from "@/lib/supabase";
import { createIdempotentBatch } from "@/lib/idempotent-batch";
import {
  clearLedgerCaches,
  readLedgerCache,
  readLedgerMemoryCache,
  removeLedgerCache,
  writeLedgerCache,
} from "@/lib/ledger-cache";

type CurrentLedgerScope = LedgerOperationScope & { isCurrent: () => boolean };
const sessionChanged = "登录状态已变化，请确认当前账本后再操作";

export function useLedgerState() {
  const [user, setUser] = useState<User | null>(null);
  const [rows, setRows] = useState<Transaction[]>([]);
  const [rules, setRules] = useState<CategoryRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [lastDeleted, setLastDeleted] = useState<Transaction | null>(null);
  const [busy, setBusy] = useState(false);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const activeUserId = user?.id;
  const lock = useRef<object | null>(null);
  const version = useRef(0);
  const identityVersion = useRef(0);
  const verifiedUserId = useRef<string | null>(null);
  const authUserId = useRef<string | null | undefined>(undefined);
  const mounted = useRef(false);
  const pendingCreate = useRef<{ fingerprint: string; id: string } | null>(null);
  const pendingBatch = useRef(new Map<string, string>());
  const deletionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deletedTransaction = useRef<Transaction | null>(null);

  const clearDeleted = useCallback(() => {
    if (deletionTimer.current) clearTimeout(deletionTimer.current);
    deletionTimer.current = null;
    deletedTransaction.current = null;
    setLastDeleted(null);
  }, []);

  const startIdentity = useCallback(() => {
    const identity = ++identityVersion.current;
    ++version.current;
    verifiedUserId.current = null;
    lock.current = null;
    pendingCreate.current = null;
    // In-flight batches retain their old map and cannot edit the new session's IDs.
    pendingBatch.current = new Map();
    clearDeleted();
    setSessionEpoch(identity);
    setUser(null);
    setRows([]);
    setRules([]);
    setError("");
    setToast("");
    setLoading(true);
    setSyncing(false);
    setBusy(false);
    return identity;
  }, [clearDeleted]);

  const captureScope = useCallback((): CurrentLedgerScope | null => {
    const owner = verifiedUserId.current;
    const identity = identityVersion.current;
    if (!mounted.current || !owner) return null;
    return {
      userId: owner,
      isCurrent: () => mounted.current &&
        identity === identityVersion.current &&
        owner === verifiedUserId.current,
    };
  }, []);

  const createOperationScope = useCallback((): CurrentLedgerScope => {
    const scope = captureScope();
    if (!scope) throw new Error("请先确认登录状态");
    if (sessionEpoch !== identityVersion.current || activeUserId !== scope.userId)
      throw new Error(sessionChanged);
    return scope;
  }, [activeUserId, captureScope, sessionEpoch]);

  const refresh = useCallback(async (expectedScope?: CurrentLedgerScope) => {
    const scope = expectedScope ?? captureScope();
    if (!scope) throw new Error("请先确认登录状态");
    if (!scope.isCurrent()) return;
    const v = ++version.current;
    setSyncing(true);
    try {
      const data = await getTransactions(scope, scope.userId);
      if (!scope.isCurrent() || v !== version.current) return;
      if (data.userId !== scope.userId || data.transactions.some((row) => row.userId !== scope.userId))
        throw new Error(sessionChanged);
      setRows(data.transactions);
      setRules(data.rules);
      writeLedgerCache(scope.userId, data.transactions, data.rules);
      setError("");
    } catch (cause) {
      if (scope.isCurrent() && v === version.current) throw cause;
    } finally {
      if (scope.isCurrent() && v === version.current) setSyncing(false);
    }
  }, [captureScope]);

  const refreshUser = useCallback(async () => {
    const scope = captureScope();
    if (!scope) return null;
    try {
      const result = await getUser(scope);
      if (!scope.isCurrent()) return null;
      if (result.user?.id !== scope.userId) throw new Error(sessionChanged);
      setUser(result.user);
      return result.user;
    } catch (cause) {
      if (scope.isCurrent()) throw cause;
      return null;
    }
  }, [captureScope]);

  useEffect(() => {
    let active = true;
    const identityRef = identityVersion;
    const dataVersionRef = version;
    mounted.current = true;

    const loadIdentity = async (identity: number, expectedUserId?: string) => {
      const isCurrent = () => active && identity === identityVersion.current;
      if (!isCurrent()) return;
      const verificationScope = expectedUserId
        ? { userId: expectedUserId, isCurrent }
        : undefined;
      let ledgerRead: Promise<void> | null = null;
      const acceptVerifiedIdentity = (verified: { id: string; email?: string }) => {
        if (!isCurrent()) return;
        const expected = expectedUserId ?? authUserId.current;
        if (expected !== undefined && verified.id !== expected)
          throw new Error(sessionChanged);

        verifiedUserId.current = verified.id;
        authUserId.current = verified.id;
        setUser({
          id: verified.id,
          email: verified.email || "",
          isDemo: false,
        });
        const scope = captureScope();
        if (!scope) return;
        const cached = readLedgerMemoryCache(scope.userId) ?? readLedgerCache(scope.userId);
        if (cached && isCurrent() && scope.isCurrent()) {
          setRows(cached.transactions);
          setRules(cached.rules);
          // Identity is now verified. Keep the local ledger visible while the
          // full cloud snapshot is being reconciled in the background.
          setLoading(false);
        }
        ledgerRead = refresh(scope)
          .catch((cause) => {
            if (scope.isCurrent())
              setError(cause instanceof Error ? cause.message : "账本读取失败");
          })
          .finally(() => {
            if (scope.isCurrent()) setLoading(false);
          });
        return scope;
      };
      try {
        let result = await getUser(
          verificationScope,
          hasSupabase ? acceptVerifiedIdentity : undefined,
        );
        if (!isCurrent()) return;
        if (!result.user && !result.supabase) {
          await request("/api/auth", {
            method: "POST",
            body: JSON.stringify({ action: "demo" }),
          });
          if (!isCurrent()) return;
          result = await getUser(verificationScope);
        }
        if (!isCurrent()) return;
        if (!result.user) {
          setLoading(false);
          window.location.replace("/login");
          return;
        }
        const expected = expectedUserId ?? authUserId.current;
        if (expected !== undefined && result.user.id !== expected)
          throw new Error(sessionChanged);

        verifiedUserId.current = result.user.id;
        authUserId.current = result.user.id;
        setUser(result.user);
        const scope = captureScope()!;
        if (!ledgerRead) await refresh(scope);
        else await ledgerRead;
        if (!isCurrent() || !scope.isCurrent()) return;
      } catch (cause) {
        if (isCurrent()) setError(cause instanceof Error ? cause.message : "账本读取失败");
      } finally {
        if (isCurrent()) setLoading(false);
      }
    };

    const initialIdentity = identityVersion.current;
    const auth = hasSupabase
      ? getSupabase()?.auth.onAuthStateChange((_event, session) => {
          const nextUserId = session?.user?.id ?? null;
          if (nextUserId === authUserId.current) return;
          const previousUserId = authUserId.current;
          authUserId.current = nextUserId;
          const identity = startIdentity();
          if (previousUserId && previousUserId !== nextUserId)
            removeLedgerCache(previousUserId);
          if (!nextUserId) {
            if (!previousUserId) clearLedgerCaches();
            setLoading(false);
            window.location.replace("/login");
            return;
          }
          window.setTimeout(() => {
            if (active && identity === identityVersion.current)
              void loadIdentity(identity, nextUserId);
          }, 0);
        })
      : null;
    void Promise.resolve().then(() => {
      if (active && initialIdentity === identityVersion.current) {
        const identity = startIdentity();
        void loadIdentity(identity);
      }
    });

    return () => {
      active = false;
      mounted.current = false;
      verifiedUserId.current = null;
      identityRef.current += 1;
      dataVersionRef.current += 1;
      authUserId.current = undefined;
      lock.current = null;
      auth?.data.subscription.unsubscribe();
      if (deletionTimer.current) clearTimeout(deletionTimer.current);
    };
  }, [captureScope, refresh, startIdentity]);

  useEffect(() => {
    if (!activeUserId) return;
    const scope = captureScope();
    if (!scope || scope.userId !== activeUserId || sessionEpoch !== identityVersion.current) return;
    const sync = () => {
      if (document.visibilityState === "visible" && scope.isCurrent()) {
        void refresh(scope).catch((cause) => {
          if (scope.isCurrent()) setError(cause instanceof Error ? cause.message : "账本读取失败");
        });
      }
    };
    const interval = setInterval(sync, 60000);
    window.addEventListener("focus", sync);
    window.addEventListener("online", sync);
    const client = getSupabase();
    const channel = client
      ?.channel(`ledger-${activeUserId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "transactions",
          filter: `user_id=eq.${activeUserId}`,
        },
        sync,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "user_category_rules",
          filter: `user_id=eq.${activeUserId}`,
        },
        sync,
      )
      .subscribe();
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", sync);
      window.removeEventListener("online", sync);
      if (channel) void client?.removeChannel(channel);
    };
  }, [activeUserId, captureScope, refresh, sessionEpoch]);

  useEffect(() => {
    if (!toast) return;
    const scope = captureScope();
    const timer = setTimeout(() => {
      if (scope?.isCurrent()) setToast("");
    }, 4200);
    return () => clearTimeout(timer);
  }, [captureScope, sessionEpoch, toast]);

  const finishOperation = (operation: object, scope: CurrentLedgerScope) => {
    if (lock.current !== operation) return;
    lock.current = null;
    if (scope.isCurrent()) setBusy(false);
  };

  const save = async (draft: Draft, id?: string): Promise<{ ok: boolean; error?: string }> => {
    let scope: CurrentLedgerScope;
    try {
      scope = createOperationScope();
    } catch (cause) {
      return { ok: false, error: cause instanceof Error ? cause.message : sessionChanged };
    }
    if (lock.current) return { ok: false, error: "正在保存上一笔账，请稍候" };
    const operation = {};
    lock.current = operation;
    setBusy(true);
    try {
      const fingerprint = JSON.stringify({
        type: draft.type,
        amount: draft.amount,
        category: draft.category,
        subcategory: draft.subcategory,
        title: draft.title,
        date: draft.date,
        source: draft.source,
        account: draft.account,
        merchant: draft.merchant ?? "",
        detail: draft.detail ?? "",
      });
      let createId = draft.id;
      if (!id && !createId) {
        if (pendingCreate.current?.fingerprint !== fingerprint)
          pendingCreate.current = { fingerprint, id: crypto.randomUUID() };
        createId = pendingCreate.current.id;
      }
      const row = id
        ? await updateTransaction(id, draft, scope)
        : await createTransaction({ ...draft, id: createId }, scope);
      if (!scope.isCurrent()) return { ok: false, error: sessionChanged };
      if (row.userId !== scope.userId) throw new Error(sessionChanged);
      if (pendingCreate.current?.fingerprint === fingerprint) pendingCreate.current = null;
      ++version.current;
      setRows((prev) =>
        [row, ...prev.filter((t) => t.id !== row.id)].sort(
          (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
        ),
      );
      writeLedgerCache(scope.userId, [row, ...rows.filter((item) => item.id !== row.id)].sort(
        (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
      ), rules);
      setToast(
        id
          ? "账单已更新，分类偏好会在下次记账时生效"
          : `${draft.type === "expense" ? "又寄了" : "到账了"} ¥${draft.amount} ${draft.emoji}`,
      );
      void refresh(scope).catch(() => {
        if (scope.isCurrent()) setError("账单已保存，后台同步暂时失败，可稍后重试");
      });
      return { ok: true };
    } catch (cause) {
      if (!scope.isCurrent()) return { ok: false, error: sessionChanged };
      const message = cause instanceof Error ? cause.message : "保存失败";
      setToast(message);
      return { ok: false, error: message };
    } finally {
      finishOperation(operation, scope);
    }
  };

  const saveMany = async (drafts: Draft[]): Promise<{ ok: boolean; saved: number; error?: string }> => {
    if (!drafts.length) return { ok: true, saved: 0 };
    let scope: CurrentLedgerScope;
    try {
      scope = createOperationScope();
    } catch (cause) {
      return { ok: false, saved: 0, error: cause instanceof Error ? cause.message : sessionChanged };
    }
    if (lock.current) return { ok: false, saved: 0, error: "正在保存上一笔账，请稍候" };
    const operation = {};
    lock.current = operation;
    setBusy(true);
    const savedRows: Transaction[] = [];
    const mergeSavedRows = () => {
      if (!scope.isCurrent() || !savedRows.length) return;
      ++version.current;
      const savedIds = new Set(savedRows.map((row) => row.id));
      setRows((prev) =>
        [...savedRows, ...prev.filter((row) => !savedIds.has(row.id))].sort(
          (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
        ),
      );
    };
    try {
      const batchResult = await createIdempotentBatch(drafts, async (draft) => {
        if (!scope.isCurrent()) throw new Error(sessionChanged);
        const row = await createTransaction(draft, scope);
        if (!scope.isCurrent() || row.userId !== scope.userId) throw new Error(sessionChanged);
        return row;
      }, pendingBatch.current);
      savedRows.push(...batchResult.rows);
      if (!scope.isCurrent()) return { ok: false, saved: savedRows.length, error: sessionChanged };
      if (batchResult.error) throw new Error(batchResult.error);
      mergeSavedRows();
      writeLedgerCache(scope.userId, [...savedRows, ...rows.filter((row) => !savedRows.some((saved) => saved.id === row.id))].sort(
        (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
      ), rules);
      setToast(`已补记 ${savedRows.length} 笔账`);
      void refresh(scope).catch(() => {
        if (scope.isCurrent()) setError("账单已保存，后台同步暂时失败，可稍后重试");
      });
      return { ok: true, saved: savedRows.length };
    } catch (cause) {
      if (!scope.isCurrent()) return { ok: false, saved: savedRows.length, error: sessionChanged };
      mergeSavedRows();
      writeLedgerCache(scope.userId, [...savedRows, ...rows.filter((row) => !savedRows.some((saved) => saved.id === row.id))].sort(
        (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
      ), rules);
      const message = cause instanceof Error ? cause.message : "批量保存失败";
      if (savedRows.length) {
        setToast(`已保存 ${savedRows.length} 笔，后续保存中断`);
        void refresh(scope).catch(() => {});
      } else {
        setToast(message);
      }
      return { ok: false, saved: savedRows.length, error: message };
    } finally {
      finishOperation(operation, scope);
    }
  };

  const remove = async (row: Transaction) => {
    let scope: CurrentLedgerScope;
    try {
      scope = createOperationScope();
    } catch {
      return;
    }
    if (lock.current || row.userId !== scope.userId) return;
    const operation = {};
    lock.current = operation;
    setBusy(true);
    try {
      const deleted = await deleteTransaction(row.id, scope);
      if (!scope.isCurrent()) return;
      if (deleted.userId !== scope.userId) throw new Error(sessionChanged);
      ++version.current;
      setRows((prev) => prev.filter((t) => t.id !== row.id));
      writeLedgerCache(scope.userId, rows.filter((item) => item.id !== row.id), rules);
      clearDeleted();
      deletedTransaction.current = deleted;
      setLastDeleted(deleted);
      const timer = setTimeout(() => {
        if (scope.isCurrent() && deletionTimer.current === timer) clearDeleted();
      }, 10000);
      deletionTimer.current = timer;
    } catch (cause) {
      if (scope.isCurrent()) setToast(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      finishOperation(operation, scope);
    }
  };

  const undo = async () => {
    let scope: CurrentLedgerScope;
    try {
      scope = createOperationScope();
    } catch {
      return;
    }
    const deleted = deletedTransaction.current;
    if (!deleted || lock.current || deleted.userId !== scope.userId) return;
    const operation = {};
    lock.current = operation;
    setBusy(true);
    try {
      await restoreTransaction(deleted, scope);
      if (!scope.isCurrent()) return;
      clearDeleted();
      await refresh(scope);
      if (scope.isCurrent()) setToast("账单已恢复");
    } catch (cause) {
      if (scope.isCurrent()) setToast(cause instanceof Error ? cause.message : "恢复失败");
    } finally {
      finishOperation(operation, scope);
    }
  };

  const logout = async () => {
    let scope: CurrentLedgerScope;
    try {
      scope = createOperationScope();
    } catch {
      return;
    }
    try {
      if (hasSupabase) {
        const result = await getSupabase()!.auth.signOut();
        if (result.error) throw result.error;
      } else {
        await request("/api/auth", {
          method: "POST",
          body: JSON.stringify({ action: "logout" }),
        }, scope);
      }
      if (!scope.isCurrent()) return;
      removeLedgerCache(scope.userId);
      authUserId.current = null;
      startIdentity();
      setLoading(false);
      window.location.assign("/login");
    } catch {
      if (scope.isCurrent()) setToast("退出失败，请重试");
    }
  };

  const notify = (message: string) => {
    try {
      createOperationScope();
      setToast(message);
    } catch { /* A notification from an expired view belongs to its old session. */ }
  };

  return {
    user,
    rows,
    rules,
    loading,
    error,
    toast,
    setToast: notify,
    lastDeleted,
    busy,
    syncing,
    sessionEpoch,
    createOperationScope,
    refresh,
    refreshUser,
    save,
    saveMany,
    remove,
    undo,
    logout,
  };
}

type LedgerState = ReturnType<typeof useLedgerState>;

export const LedgerContext = createContext<LedgerState | null>(null);

export function useLedger() {
  const ledger = useContext(LedgerContext);
  if (!ledger) throw new Error("useLedger 必须在 LedgerProvider 中使用");
  return ledger;
}

export function LedgerProvider({ children }: { children: ReactNode }) {
  const ledger = useLedgerState();
  return createElement(LedgerContext.Provider, { value: ledger }, children);
}
