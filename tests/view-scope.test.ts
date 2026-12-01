import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMockedModule } from "./helpers/module-harness";
import * as categories from "../src/lib/categories";
import * as dates from "../src/lib/dates";
import * as stats from "../src/lib/stats";
import * as views from "../src/lib/ledger-view";
import * as operations from "../src/lib/ledger-operation";
import * as financialReports from "../src/lib/financial-report";
import type { Transaction } from "../src/types";

type ElementNode = { type: unknown; props: Record<string, unknown>; key?: unknown };
type Dependencies = readonly unknown[];
type Cleanup = () => void;
type ViewName = "home" | "bills" | "insights";

function text(node: unknown): string {
  if (Array.isArray(node)) return node.map(text).join("");
  if (node && typeof node === "object" && "props" in node)
    return text((node as ElementNode).props.children);
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

function nodes(node: unknown, predicate: (element: ElementNode) => boolean): ElementNode[] {
  if (Array.isArray(node)) return node.flatMap((child) => nodes(child, predicate));
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as ElementNode;
  return [...(predicate(element) ? [element] : []), ...nodes(element.props.children, predicate)];
}

function invoke(node: ElementNode, callback: string, ...args: unknown[]) {
  assert.equal(typeof node.props[callback], "function", callback);
  return (node.props[callback] as (...values: unknown[]) => unknown)(...args);
}

function createHarness(view: ViewName, path = view === "insights" ? "/insights" : `/${view === "home" ? "" : view}`) {
  let cursor = 0;
  let owner: string | null = "A";
  let epoch = 1;
  let verified = true;
  let loading = false;
  let ledgerError = "";
  const state = new Map<number, unknown>();
  const refs = new Map<number, { current: unknown }>();
  const effects = new Map<number, { dependencies?: Dependencies; cleanup?: Cleanup }>();
  const pendingEffects: Cleanup[] = [];
  const timers = new Map<number, Cleanup>();
  const listeners = new Map<string, Set<Cleanup>>();
  const history = [new URL(path, "https://synthetic.invalid")];
  let historyIndex = 0;
  let nextTimer = 0;
  const notices: string[] = [];
  const downloads: Array<{ rows: Transaction[]; filename: string }> = [];
  const same = (a?: Dependencies, b?: Dependencies) => a !== undefined && b !== undefined &&
    a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    useState<T>(initial: T | (() => T)) {
      const index = cursor++;
      if (!state.has(index)) state.set(index, typeof initial === "function" ? (initial as () => T)() : initial);
      return [state.get(index), (next: T | ((current: T) => T)) => {
        state.set(index, typeof next === "function" ? (next as (current: T) => T)(state.get(index) as T) : next);
      }];
    },
    useRef<T>(initial: T) {
      const index = cursor++;
      if (!refs.has(index)) refs.set(index, { current: initial });
      return refs.get(index);
    },
    useEffect(setup: () => void | Cleanup, dependencies?: Dependencies) {
      const index = cursor++;
      const previous = effects.get(index);
      if (same(previous?.dependencies, dependencies)) return;
      const effect = { dependencies, cleanup: undefined as Cleanup | undefined };
      effects.set(index, effect);
      pendingEffects.push(() => { previous?.cleanup?.(); effect.cleanup = setup() || undefined; });
    },
  };
  const row = (userId = owner ?? "A"): Transaction => ({
    id: `${userId}-synthetic-bill`, userId, type: "expense", amount: "18.50",
    title: `${userId} 的合成账单`, category: "餐饮", subcategory: "饮料", emoji: "🥤",
    date: dates.localDate(), source: "manual", account: "微信",
    createdAt: "2026-12-01T08:00:00.000Z", updatedAt: "2026-12-01T08:00:00.000Z",
  });
  const ledger = () => {
    const renderedOwner = owner;
    const renderedEpoch = epoch;
    return {
      user: owner ? { id: owner, email: `${owner}@example.invalid`, isDemo: false } : null,
      rows: owner ? [row()] : [], rules: [], loading, error: ledgerError, busy: false,
      sessionEpoch: epoch, lastDeleted: null, toast: "",
      createOperationScope() {
        if (!verified || !owner) throw new Error("请先确认登录状态");
        if (owner !== renderedOwner || epoch !== renderedEpoch) throw new Error("登录状态已变化");
        return { userId: owner, isCurrent: () => verified && owner === renderedOwner && epoch === renderedEpoch };
      },
      setToast: (message: string) => notices.push(message),
      refresh: async () => {}, refreshUser: async () => {}, save: async () => ({ ok: true }),
      saveMany: async () => ({ ok: true }), remove: async () => {}, undo: async () => {}, logout: async () => {},
    };
  };
  const jsx = (type: unknown, props: Record<string, unknown>, key?: unknown): ElementNode => ({ type, props, key });
  const window = {
    get location() { return history[historyIndex]; },
    history: {
      pushState(_state: unknown, _unused: string, target: string) {
        history.splice(historyIndex + 1);
        history.push(new URL(target, history[historyIndex]));
        historyIndex += 1;
      },
      replaceState(_state: unknown, _unused: string, target: string) {
        history[historyIndex] = new URL(target, history[historyIndex]);
      },
    },
    setTimeout(callback: Cleanup) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout(id: number) { timers.delete(id); },
    addEventListener(name: string, callback: Cleanup) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(callback);
    },
    removeEventListener(name: string, callback: Cleanup) { listeners.get(name)?.delete(callback); },
    scrollTo() {},
  };
  const imports = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: Symbol("fragment") },
    "next/link": { __esModule: true, default: "mock-link" },
    "lucide-react": {},
    "./EntryModal": { EntryModal: "EntryModal" },
    "./BackfillMode": { BackfillMode: "BackfillMode" },
    "./ImportReview": { ImportReview: "ImportReview" },
    "./InstallPrompt": { InstallPrompt: "InstallPrompt", usePWA: () => ({ offline: false }) },
    "./Profile": { Profile: "Profile" },
    "./WalletPersonality": { WalletPersonality: "WalletPersonality" },
    "./MemoryMuseum": { MemoryMuseum: "MemoryMuseum" },
    "./insights/FinancialReportTab": { FinancialReportTab: "FinancialReportTab" },
    "./insights/PurchaseCross": { PurchaseCross: "PurchaseCross" },
    "./insights/CategoryDrilldown": { CategoryDrilldown: "CategoryDrilldown" },
    "./insights/InsightTabs": { HabitsTab: "HabitsTab", InsightsTabs: "InsightsTabs", OverviewTab: "OverviewTab", TrendsTab: "TrendsTab" },
    "@/hooks/use-ledger": { useLedger: ledger },
    "@/lib/parser": { parseEntry: () => { throw new Error("Unused synthetic parser"); } },
    "@/lib/dates": dates,
    "@/lib/categories": categories,
    "@/lib/stats": stats,
    "@/lib/ledger-view": views,
    "@/lib/financial-report": financialReports,
    "@/lib/ledger-operation": operations,
    "@/lib/ledger-export": { downloadTransactionCSV: (rows: Transaction[], filename: string) => downloads.push({ rows, filename }) },
  };
  const viewModule = loadMockedModule<Record<string, (props?: Record<string, unknown>) => ElementNode>>(
    view === "insights" ? "src/components/InsightsApp.tsx" : "src/components/LedgerApp.tsx",
    imports,
    { window, URL, URLSearchParams },
  );
  const render = () => {
    cursor = 0;
    const result = view === "insights" ? viewModule.InsightsApp() : viewModule.LedgerApp({ view });
    while (pendingEffects.length) pendingEffects.shift()!();
    return result;
  };
  const flushTimers = () => {
    const callbacks = [...timers.values()];
    timers.clear();
    callbacks.forEach((callback) => callback());
  };
  const one = (type: string) => {
    const result = nodes(render(), (node) => node.type === type)[0];
    assert.ok(result, type);
    return result;
  };
  const click = (label: string) => {
    const result = nodes(render(), (node) => node.type === "button" && text(node).trim().startsWith(label))[0];
    assert.ok(result, label);
    return invoke(result, "onClick");
  };
  const pop = (direction: number) => {
    historyIndex += direction;
    assert.ok(history[historyIndex]);
    for (const listener of listeners.get("popstate") ?? []) listener();
  };
  render(); flushTimers(); render();
  return {
    render, one, click, row, flushTimers, notices, downloads,
    get url() { return history[historyIndex].pathname + history[historyIndex].search; },
    get historyLength() { return history.length; },
    switchOwner(next: string | null) { owner = next; epoch += 1; verified = !!next; },
    invalidateScope() { verified = false; },
    setLoading(value: boolean) { loading = value; },
    setError(value: string) { ledgerError = value; },
    back: () => pop(-1), forward: () => pop(1),
  };
}

function countModal(harness: ReturnType<typeof createHarness>, name = "EntryModal") {
  return nodes(harness.render(), (node) => node.type === name).length;
}

function clickEvent(patch: Record<string, unknown> = {}) {
  let prevented = false;
  return {
    event: { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
      preventDefault() { prevented = true; }, ...patch },
    get prevented() { return prevented; },
  };
}

test("ledger editing unmounts as soon as its captured account changes", () => {
  const harness = createHarness("home");
  invoke(harness.one("MemoryMuseum"), "onOpenTransaction", harness.row());
  assert.equal((harness.one("EntryModal").props.initial as Transaction).userId, "A");
  harness.switchOwner("B");
  assert.equal(countModal(harness), 0);
  harness.flushTimers();
  harness.click("手动记账");
  assert.equal(harness.one("EntryModal").props.initial, undefined);
});

test("ledger import and backfill lifetimes cannot survive an A-B-A session cycle", () => {
  for (const [label, type] of [["截图 / CSV 导入", "ImportReview"], ["补旧账", "BackfillMode"]]) {
    const harness = createHarness(type === "ImportReview" ? "home" : "bills");
    harness.click(label);
    assert.equal(countModal(harness, type), 1);
    harness.switchOwner("B");
    harness.switchOwner("A");
    assert.equal(countModal(harness, type), 0);
    harness.flushTimers();
    harness.click(label);
    assert.equal(countModal(harness, type), 1);
  }
});

test("an invalidated scope removes a ledger editor even before visible owner changes", () => {
  const harness = createHarness("home");
  harness.click("手动记账");
  harness.invalidateScope();
  assert.equal(countModal(harness), 0);
});

test("ledger edit rejects a transaction from another owner and stale close cannot close a new modal", () => {
  const harness = createHarness("home");
  invoke(harness.one("MemoryMuseum"), "onOpenTransaction", harness.row("B"));
  assert.equal(countModal(harness), 0);
  assert.match(harness.notices.at(-1)!, /登录状态已变化/);
  harness.click("手动记账");
  const oldEditor = harness.one("EntryModal");
  harness.switchOwner("B");
  harness.render();
  harness.click("手动记账");
  invoke(oldEditor, "onClose");
  assert.equal(countModal(harness), 1);
});

test("insights report editing is scoped and an A-B-A cycle cannot revive its bill", () => {
  const harness = createHarness("insights");
  invoke(harness.one("InsightsTabs"), "onChange", "reports");
  invoke(harness.one("FinancialReportTab"), "onEdit", harness.row());
  assert.equal((harness.one("EntryModal").props.initial as Transaction).userId, "A");
  harness.switchOwner("B");
  harness.switchOwner("A");
  assert.equal(countModal(harness), 0);
});

test("insights per-day add captures its date and loses the old date on a new account", () => {
  const harness = createHarness("insights");
  invoke(harness.one("InsightsTabs"), "onChange", "habits");
  invoke(harness.one("HabitsTab"), "onAdd", "2026-05-18");
  assert.equal(harness.one("EntryModal").props.defaultDate, "2026-05-18");
  const oldEditor = harness.one("EntryModal");
  harness.switchOwner("B");
  assert.equal(countModal(harness), 0);
  const quick = nodes(harness.render(), (node) => node.type === "button" && node.props["aria-label"] === "快速记账")[0];
  invoke(quick, "onClick");
  assert.equal(harness.one("EntryModal").props.defaultDate, undefined);
  invoke(oldEditor, "onClose");
  assert.equal(countModal(harness), 1);
});

test("same-route bills navigation resets state and history restores the prior filters", () => {
  const harness = createHarness("bills", "/bills?month=2026-11&type=income&account=微信&q=咖啡");
  const nav = nodes(harness.render(), (node) => node.type === "mock-link" && text(node) === "账单")[0];
  const click = clickEvent();
  invoke(nav, "onClick", click.event);
  assert.equal(click.prevented, true);
  assert.equal(harness.url, "/bills");
  assert.equal(nodes(harness.render(), (node) => node.type === "select" && node.props["aria-label"] === "账单类型")[0].props.value, "all");
  assert.equal(nodes(harness.render(), (node) => node.type === "input" && node.props["aria-label"] === "账单月份")[0].props.value, dates.localDate().slice(0, 7));
  harness.back();
  assert.equal(nodes(harness.render(), (node) => node.type === "select" && node.props["aria-label"] === "账单类型")[0].props.value, "income");
  harness.forward();
  assert.equal(nodes(harness.render(), (node) => node.type === "select" && node.props["aria-label"] === "账单类型")[0].props.value, "all");
});

test("bills navigation preserves modifier and middle-click behavior", () => {
  for (const patch of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    const harness = createHarness("bills", "/bills?type=income");
    const nav = nodes(harness.render(), (node) => node.type === "mock-link" && text(node) === "账单")[0];
    const click = clickEvent(patch);
    invoke(nav, "onClick", click.event);
    assert.equal(click.prevented, false);
    assert.equal(harness.url, "/bills?type=income");
    assert.equal(harness.historyLength, 1);
  }
});

test("reselecting the default bills page does not add duplicate history entries", () => {
  const harness = createHarness("bills");
  const nav = nodes(harness.render(), (node) => node.type === "mock-link" && text(node) === "账单")[0];
  invoke(nav, "onClick", clickEvent().event);
  assert.equal(harness.historyLength, 1);
});

test("stale ledger export handlers cannot download the previous account's rows", () => {
  const harness = createHarness("bills");
  const oldExport = nodes(harness.render(), (node) => node.type === "button" && text(node).trim() === "导出筛选")[0];
  harness.switchOwner("B");
  invoke(oldExport, "onClick");
  assert.equal(harness.downloads.length, 0);
  assert.match(harness.notices.at(-1)!, /登录状态已变化/);
});

test("report export checks loading, read errors and the captured session at invocation", () => {
  const harness = createHarness("insights");
  invoke(harness.one("InsightsTabs"), "onChange", "reports");
  harness.setLoading(true);
  const loadingReport = harness.one("FinancialReportTab");
  assert.equal(loadingReport.props.dataReady, false);
  invoke(loadingReport, "onExport", [harness.row()], "synthetic.csv");
  assert.equal(harness.downloads.length, 0);
  harness.setLoading(false);
  harness.setError("合成读取错误");
  const erroredReport = harness.one("FinancialReportTab");
  assert.equal(erroredReport.props.dataReady, false);
  invoke(erroredReport, "onExport", [harness.row()], "synthetic.csv");
  assert.equal(harness.downloads.length, 0);
  harness.setError("");
  const oldReport = harness.one("FinancialReportTab");
  harness.switchOwner("B");
  invoke(oldReport, "onExport", [harness.row("A")], "synthetic.csv");
  assert.equal(harness.downloads.length, 0);
  const freshReport = harness.one("FinancialReportTab");
  invoke(freshReport, "onExport", [harness.row()], "synthetic.csv");
  assert.equal(harness.downloads.length, 1);
  assert.equal(harness.downloads[0].rows[0].userId, "B");
});
