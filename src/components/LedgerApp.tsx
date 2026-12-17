"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Camera,
  Check,
  FileUp,
  Download,
  ChevronRight,
  History,
  CircleUserRound,
  Home,
  Mic,
  Plus,
  ReceiptText,
  RotateCcw,
  Search,
  Sparkles,
  WalletCards,
  WifiOff,
} from "lucide-react";
import { EntryModal } from "./EntryModal";
import { BackfillMode } from "./BackfillMode";
import { ImportReview } from "./ImportReview";
import { InstallPrompt, usePWA } from "./InstallPrompt";
import { Profile } from "./Profile";
import { WalletPersonality } from "./WalletPersonality";
import { MemoryMuseum } from "./MemoryMuseum";
import { useLedger } from "@/hooks/use-ledger";
import { parseEntry } from "@/lib/parser";
import { cents, dateLabel, localDate, money } from "@/lib/dates";
import { accounts, categories } from "@/lib/categories";
import { compareToPreviousMonth, dailyExpenseSeries, discover, summarize } from "@/lib/stats";
import type { ParsedDraft, Transaction } from "@/types";
import { dailyLedger } from "@/lib/stats";
import { ledgerHref, ledgerTotals, parseLedgerFilters, selectLedgerRows, type LedgerFilters } from "@/lib/ledger-view";
import { downloadTransactionCSV } from "@/lib/ledger-export";
import { assertLedgerOperation } from "@/lib/ledger-operation";

export type View = "home" | "bills" | "insights" | "me";

type ScopedModal = {
  kind: "entry" | "backfill" | "import";
  userId: string;
  sessionEpoch: number;
  isCurrent: () => boolean;
  editing?: Transaction;
};

const nav = [
  { view: "home" as const, href: "/", label: "首页", Icon: Home },
  { view: "bills" as const, href: "/bills", label: "账单", Icon: ReceiptText },
  { view: "quick" as const, href: "/", label: "记账", Icon: Plus },
  { view: "insights" as const, href: "/insights", label: "洞察", Icon: BarChart3 },
  { view: "me" as const, href: "/me", label: "我的", Icon: CircleUserRound },
];

function monthLabel(month: string) {
  return `${Number(month.slice(5))}月`;
}

function currentDateLabel() {
  return new Date().toLocaleDateString("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  });
}

function classificationReason(draft: ParsedDraft) {
  if (draft.type === "income" && draft.matchSource === "fallback")
    return "识别到收入语义";
  const keyword = draft.matchedKeyword ? `「${draft.matchedKeyword}」` : "";
  switch (draft.matchSource) {
    case "user_rule":
      return `个人规则 ${keyword} 命中`;
    case "exact":
      return `默认关键词 ${keyword} 命中`;
    case "alias":
      return `默认别名 ${keyword} 命中`;
    case "fuzzy":
      return `模糊匹配到 ${keyword}`;
    default:
      return "没有命中现有规则，暂按默认兜底分类";
  }
}

function LedgerRow({
  row,
  onEdit,
  onDelete,
}: {
  row: Transaction;
  onEdit: (row: Transaction) => void;
  onDelete: (row: Transaction) => void;
}) {
  return (
    <div className="yj-row">
      <button className="yj-row-main" onClick={() => onEdit(row)}>
        <span className="yj-row-emoji">{row.emoji}</span>
        <span className="yj-row-copy">
          <strong>{row.title}</strong>
          <small>
            {[row.category, row.subcategory, row.detail, row.merchant].filter(Boolean).join(" / ")} · {dateLabel(row.date)}
            {row.account && !["未指定", "其他"].includes(row.account) ? ` · ${row.account}` : ""}
          </small>
        </span>
      </button>
      <div className="yj-row-tail">
        <strong className={row.type === "income" ? "yj-income" : ""}>
          {row.type === "expense" ? "−" : "+"}¥{Number(row.amount).toFixed(2)}
        </strong>
        <button
          aria-label={`删除${row.title}`}
          className="yj-delete"
          onClick={() => onDelete(row)}
        >
          ×
        </button>
      </div>
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="yj-empty">
      <span>🌱</span>
      <p>{text}</p>
    </div>
  );
}

export function LedgerApp({ view = "home" }: { view?: View }) {
  const ledger = useLedger();
  const pwa = usePWA();
  const [filters, setFilters] = useState(() => parseLedgerFilters(new URLSearchParams()));
  const { month, search, type, category: categoryFilter, account: accountFilter } = filters;
  const allMonths = filters.scope === "all";

  useEffect(() => {
    if (view !== "bills") return;
    const readLocation = () => setFilters(parseLedgerFilters(new URLSearchParams(window.location.search)));
    const timer = window.setTimeout(readLocation, 0);
    window.addEventListener("popstate", readLocation);
    return () => { window.clearTimeout(timer); window.removeEventListener("popstate", readLocation); };
  }, [view]);

  const changeFilters = (patch: Partial<LedgerFilters>, replace = false) => {
    const next = { ...filters, ...patch };
    setFilters(next);
    if (view === "bills") window.history[replace ? "replaceState" : "pushState"](null, "", ledgerHref(next));
  };
  const setMonth = (next: string) => changeFilters({ scope: "month", month: next, start: "", end: "" });
  const [modal, setModal] = useState<ScopedModal | null>(null);
  const activeModal = modal && modal.userId === ledger.user?.id &&
    modal.sessionEpoch === ledger.sessionEpoch && modal.isCurrent() ? modal : null;
  useEffect(() => {
    if (!modal || activeModal) return;
    const timer = window.setTimeout(() => setModal((current) => current === modal ? null : current), 0);
    return () => window.clearTimeout(timer);
  }, [modal, activeModal]);
  const [installOpen, setInstallOpen] = useState(false);
  const [quickText, setQuickText] = useState("");
  const [quickError, setQuickError] = useState("");
  const quickRef = useRef<HTMLInputElement>(null);

  const stats = summarize(ledger.rows, month);
  const discoveries = discover(ledger.rows, month);
  const recent = selectLedgerRows(ledger.rows, { ...filters, scope: "all", type: "all", category: "all", account: "all", search: "" }).slice(0, 5);
  const top = stats.groups[0];
  const topSubgroups = top ? stats.subgroups.filter((group) => group.category === top.name) : [];
  const monthCompare = compareToPreviousMonth(ledger.rows, month);
  const dailySeries = dailyExpenseSeries(ledger.rows, month);
  const dailyMax = Math.max(1, ...dailySeries.map((item) => item.value));

  let quickDraft: ParsedDraft | null = null;
  if (quickText.trim()) {
    try {
      const parsed = parseEntry(quickText, ledger.rules);
      quickDraft =
        parsed.account === "未指定" &&
        ledger.user?.defaultAccount &&
        ledger.user.defaultAccount !== "未指定"
          ? { ...parsed, account: ledger.user.defaultAccount }
          : parsed;
    } catch {
      quickDraft = null;
    }
  }

  const visibleBillRows = selectLedgerRows(ledger.rows, { ...filters, type: "all", category: "all", account: "all", search: "" });
  const filteredRows = selectLedgerRows(ledger.rows, filters);
  const filteredTotals = ledgerTotals(filteredRows);
  const periodLabel = allMonths ? "全部历史" : filters.scope === "range" ? `${filters.start} 至 ${filters.end}` : `${Number(month.slice(0, 4))} 年 ${monthLabel(month)}`;
  const today = localDate();
  const todayLedger = dailyLedger(ledger.rows, today);
  const billDays = new Map<string, Transaction[]>();
  for (const row of filteredRows) {
    const dayRows = billDays.get(row.date) ?? [];
    dayRows.push(row);
    billDays.set(row.date, dayRows);
  }
  const availableAccounts = [...new Set([...accounts, ...ledger.rows.map((row) => row.account?.trim() || "未指定")])];
  const exportRows = () => {
    try {
      if (ledger.loading || ledger.syncing || ledger.error) throw new Error("请等账本同步完成后再导出");
      assertLedgerOperation(ledger.createOperationScope());
      downloadTransactionCSV(filteredRows, `又寄了-筛选账单-${filters.scope === "range" ? `${filters.start}-${filters.end}` : allMonths ? "全部历史" : month}.csv`);
      ledger.setToast(`已导出当前筛选的 ${filteredRows.length} 笔账单`);
    } catch (cause) { ledger.setToast(cause instanceof Error ? cause.message : "导出失败"); }
  };

  const openModal = (kind: ScopedModal["kind"], row?: Transaction) => {
    try {
      const scope = ledger.createOperationScope();
      assertLedgerOperation(scope, row?.userId);
      setModal({ ...scope, kind, editing: row, sessionEpoch: ledger.sessionEpoch });
    } catch (cause) {
      ledger.setToast(cause instanceof Error ? cause.message : "请先确认当前登录状态");
    }
  };
  const openAdd = () => openModal("entry");
  const openEdit = (row: Transaction) => openModal("entry", row);
  const closeModal = () => setModal((current) => current === activeModal ? null : current);
  const focusQuick = () => {
    if (view === "home") {
      quickRef.current?.focus();
      quickRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  async function saveQuick(e: React.FormEvent) {
    e.preventDefault();
    setQuickError("");
    try {
      if (pwa.offline) throw new Error("当前离线，联网后再保存这笔账");
      const parsed = parseEntry(quickText, ledger.rules);
      const draft = parsed.account === "未指定" && ledger.user?.defaultAccount && ledger.user.defaultAccount !== "未指定"
        ? { ...parsed, account: ledger.user.defaultAccount }
        : parsed;
      const result = await ledger.save(draft);
      if (result.ok) setQuickText("");
      else setQuickError(result.error || "保存失败，请稍后重试");
    } catch (error) {
      setQuickError(error instanceof Error ? error.message : "无法识别这句话");
    }
  }

  return (
    <main className="yj-app">
      <div className="yj-shell">
        {pwa.offline && (
          <div className="yj-banner yj-banner-warn">
            <WifiOff size={15} /> 当前离线，暂时不能保存新账单。
          </div>
        )}
        {ledger.error && (
          <div className="yj-banner yj-banner-error">
            <span>{ledger.error}</span>
            <button onClick={() => ledger.refresh().catch(() => {})}>重试</button>
          </div>
        )}
        {ledger.syncing && ledger.rows.length > 0 && (
          <div className="yj-banner yj-banner-sync" role="status">
            正在与云端核对账单，现有记录仍可查看。
          </div>
        )}

        {view === "home" && (
          <>
            <header className="yj-topbar">
              <div>
                <h1>又寄了</h1>
                <p>{currentDateLabel()}</p>
              </div>
              <Link href="/me" className="yj-pill-button">
                设置
              </Link>
            </header>

            <section className="yj-month-total">
              <div className="yj-home-summary-heading"><div className="yj-section-label">{monthLabel(month)}已记录支出</div><Link href={`/insights?tab=reports&month=${month}`}>收支报表 <ChevronRight size={14} /></Link></div>
              <Link href={ledgerHref({ month, type: "expense" })} className="yj-total-line" aria-label="查看本月支出账单">
                <strong>¥ {money(stats.expense)}</strong>
                <span>查看明细</span>
              </Link>
              <div className="yj-month-inline">
                <Link href={ledgerHref({ month, type: "income" })}>本月收入 ¥{money(stats.income)}</Link>
                <Link href={ledgerHref({ month })}>本月结余 ¥{money(stats.balance)}</Link>
              </div>
            </section>

            <Link className="yj-today-ledger" href={ledgerHref({ start: today, end: today })}>
              <span className="yj-today-ledger-icon">📒</span><div><strong>{ledger.loading ? "正在读取今天的记录…" : ledger.syncing ? "正在与云端核对…" : todayLedger.rows.length ? `今天已记录 ${todayLedger.rows.length} 笔` : "今天还没有记录"}</strong><small>{todayLedger.rows.length ? `支出 ¥${money(todayLedger.expense)} · 收入 ¥${money(todayLedger.income)}` : "随手记一笔，或补上想起来的账"}</small></div><ChevronRight size={17} />
            </Link>

            <section className="yj-card yj-quick-card">
              <div className="yj-card-title">
                <div>
                  <strong>今天又寄了多少？</strong>
                  <small>像聊天一样，记下一笔生活。</small>
                </div>
                <Sparkles size={18} />
              </div>
              <form onSubmit={saveQuick}>
                <div className="yj-quick-line">
                  <input
                    ref={quickRef}
                    value={quickText}
                    maxLength={150}
                    onChange={(e) => {
                      setQuickText(e.target.value);
                      setQuickError("");
                    }}
                    placeholder="例如：35 午饭 / 昨天打车26 / 工资8500"
                  />
                  <button className="yj-primary" disabled={!quickDraft || ledger.busy || pwa.offline}>
                    记下
                  </button>
                </div>
                {quickDraft && (
                  <div className="yj-preview-wrap">
                    <div className="yj-preview">
                      <Check size={13} />
                      <span>
                        {quickDraft.emoji} {quickDraft.type === "expense" ? "−" : "+"}¥
                        {quickDraft.amount} · {[quickDraft.category, quickDraft.subcategory, quickDraft.detail, quickDraft.merchant].filter(Boolean).join(" / ")} · {dateLabel(quickDraft.date)}
                        {quickDraft.account !== "未指定" ? ` · ${quickDraft.account}` : ""}
                      </span>
                      <em>{quickDraft.matchSource === "user_rule" ? "按你的习惯" : "预览"}</em>
                    </div>
                    <small className="yj-classification-reason">
                      {classificationReason(quickDraft)}
                    </small>
                  </div>
                )}
                {quickError && <p className="yj-form-error">{quickError}</p>}
                <div className="yj-quick-tools">
                  <button type="button" disabled title="语音记账尚未上线">
                    <Mic size={15} /> 说一笔 <em>即将上线</em>
                  </button>
                  <button type="button" onClick={() => openModal("import")}>
                    <Camera size={15} /> 截图 / CSV 导入
                  </button>
                  <button type="button" onClick={openAdd}>
                    <WalletCards size={15} /> 手动记账
                  </button>
                </div>
              </form>
            </section>

            <section className="yj-section">
              <div className="yj-section-head">
                <h2>最近账单</h2>
                <Link href="/bills">全部账单</Link>
              </div>
              <div className="yj-list">
                {ledger.loading && !ledger.rows.length ? (
                  <div className="yj-loading">正在打开你的小账本…</div>
                ) : recent.length ? (
                  recent.map((row) => (
                    <LedgerRow
                      key={row.id}
                      row={row}
                      onEdit={openEdit}
                      onDelete={(item) => void ledger.remove(item)}
                    />
                  ))
                ) : (
                  <EmptyState text="还没有账单，先记下一笔吧。" />
                )}
              </div>
            </section>

            <WalletPersonality rows={ledger.rows} />

            <MemoryMuseum
              rows={ledger.rows}
              onOpenTransaction={openEdit}
            />
          </>
        )}

        {view === "bills" && (
          <>
            <header className="yj-page-header yj-bill-header">
              <div>
                <span>账单</span>
                <h1>全部记录</h1>
                <p>{periodLabel} · 共 {visibleBillRows.length} 笔账单</p>
              </div>
              <div className="yj-page-actions">
                <button type="button" className="yj-secondary-action" onClick={exportRows} disabled={ledger.loading || ledger.syncing || !!ledger.error || !filteredRows.length}>
                  <Download size={16} /> 导出筛选
                </button>
                <button className="yj-secondary-action" onClick={() => openModal("import")}>
                  <FileUp size={16} /> 导入账单
                </button>
                <button className="yj-secondary-action" onClick={() => openModal("backfill")}>
                  <History size={16} /> 补旧账
                </button>
                <button className="yj-primary" onClick={openAdd}>
                  <Plus size={16} /> 记一笔
                </button>
              </div>
            </header>
            <div className="yj-filterbar">
              <div className="yj-month-filter">
                <button className={filters.scope === "month" ? "selected" : ""} onClick={() => changeFilters({ scope: "month", start: "", end: "" })}>按月份</button>
                <button className={allMonths ? "selected" : ""} onClick={() => changeFilters({ scope: "all", start: "", end: "" })}>全部月份</button>
                {filters.scope === "range" && <span className="yj-range-chip">日期范围</span>}
              </div>
              {filters.scope === "month" && <input type="month" aria-label="账单月份" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}
              {filters.scope === "range" && <span className="yj-bill-date-range">{filters.start} — {filters.end}</span>}
              <label className="yj-search">
                <Search size={15} />
                <input value={search} onChange={(e) => changeFilters({ search: e.target.value }, true)} placeholder="搜索标题、分类、账户" />
              </label>
              <select aria-label="账单类型" value={type} onChange={(e) => changeFilters({ type: e.target.value as LedgerFilters["type"] })}>
                <option value="all">全部类型</option>
                <option value="expense">支出</option>
                <option value="income">收入</option>
              </select>
              <select aria-label="账单分类" value={categoryFilter} onChange={(e) => changeFilters({ category: e.target.value })}>
                <option value="all">全部分类</option>
                {categories.map((item) => <option key={item.name} value={item.name}>{item.emoji} {item.name}</option>)}
              </select>
              <select aria-label="支付账户" value={accountFilter} onChange={(e) => changeFilters({ account: e.target.value })}>
                <option value="all">全部账户</option>
                {availableAccounts.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </div>
            <div className="yj-filter-result">
              <span>{ledger.loading ? "正在读取账本…" : ledger.syncing ? "正在与云端核对…" : `筛选出 ${filteredRows.length} 笔 · ${filteredTotals.recordedDays} 天记录`}</span>
              {(search || type !== "all" || categoryFilter !== "all" || accountFilter !== "all") && (
                <button onClick={() => changeFilters({ search: "", type: "all", category: "all", account: "all" })}>清除条件</button>
              )}
            </div>
            <div className="yj-filter-totals" aria-label="当前筛选结果金额" aria-live="polite">
              <div><span>筛选支出</span><strong>¥{money(filteredTotals.expense)}</strong></div>
              <div><span>筛选收入</span><strong className="yj-income">¥{money(filteredTotals.income)}</strong></div>
              <div><span>收支差额</span><strong>{filteredTotals.balance < 0 ? '−' : ''}¥{money(Math.abs(filteredTotals.balance))}</strong></div>
            </div>
            <div className="yj-list-page">
              {filteredRows.length ? [...billDays].map(([date, dayRows]) => {
                const totals = ledgerTotals(dayRows);
                return <section className="yj-bill-day" key={date} aria-label={`${date}账单`}><header><div><strong>{dateLabel(date)}</strong><time dateTime={date}>{date}</time></div><span>支 ¥{money(totals.expense)} · 收 ¥{money(totals.income)}</span></header><div className="yj-list">{dayRows.map((row) => <LedgerRow key={row.id} row={row} onEdit={openEdit} onDelete={(item) => void ledger.remove(item)} />)}</div></section>;
              }) : <EmptyState text={ledger.loading ? "正在打开你的小账本…" : ledger.syncing ? "正在与云端核对…" : "没有找到符合条件的账单。"} />}
            </div>
          </>
        )}

        {view === "insights" && (
          <>
            <header className="yj-page-header yj-page-header-stack">
              <div>
                <span>洞察</span>
                <h1>钱都去哪了</h1>
                <p>不是企业报表，只是更清楚地看看自己的生活。</p>
              </div>
              <input className="yj-month-input" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
            </header>
            <div className="yj-stat-grid">
              <div className="yj-card yj-stat"><span>支出</span><strong>¥{money(stats.expense)}</strong></div>
              <div className="yj-card yj-stat"><span>收入</span><strong>¥{money(stats.income)}</strong></div>
              <div className="yj-card yj-stat yj-stat-wide"><span>结余</span><strong>¥{money(stats.balance)}</strong></div>
            </div>
            <section className="yj-card yj-insight-card">
              <div className="yj-card-title"><div><strong>分类占比</strong><small>{top ? `${top.name} 是本月最大支出项` : "有账单后这里会自动生成"}</small></div></div>
              <div className="yj-category-bars">
                {stats.groups.length ? stats.groups.map((group) => {
                  const pct = stats.expense ? Math.round((group.total / stats.expense) * 100) : 0;
                  return (
                    <div className="yj-bar-row" key={group.name}>
                      <div><span>{group.emoji} {group.name}</span><span>¥{money(group.total)} · {pct}%</span></div>
                      <div className="yj-bar-track"><span style={{ width: `${Math.max(4, pct)}%` }} /></div>
                    </div>
                  );
                }) : <EmptyState text="先记几笔，分类趋势就会出现在这里。" />}
              </div>
            </section>
            {topSubgroups.length > 0 && (
              <section className="yj-card yj-insight-card">
                <div className="yj-card-title">
                  <div>
                    <strong>{top?.name}细分</strong>
                    <small>一级分类看大方向，细分类看具体花在了哪里</small>
                  </div>
                </div>
                <div className="yj-category-bars">
                  {topSubgroups.map((group) => {
                    const parentTotal = top?.total ?? 0;
                    const pct = parentTotal ? Math.round((group.total / parentTotal) * 100) : 0;
                    return (
                      <div className="yj-bar-row" key={`${group.category}-${group.subcategory}`}>
                        <div>
                          <span>{group.emoji} {group.subcategory}</span>
                          <span>¥{money(group.total)} · {pct}%</span>
                        </div>
                        <div className="yj-bar-track"><span style={{ width: `${Math.max(4, pct)}%` }} /></div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
            <section className="yj-card yj-insight-card">
              <div className="yj-card-title">
                <div>
                  <strong>月度变化</strong>
                  <small>和上个月比一比，只看支出</small>
                </div>
              </div>
              <div className="yj-compare-grid">
                <div><span>本月</span><strong>¥{money(monthCompare.current)}</strong></div>
                <div><span>上月</span><strong>¥{money(monthCompare.previous)}</strong></div>
                <div className={monthCompare.change > 0 ? "yj-compare-up" : "yj-compare-down"}>
                  <span>变化</span>
                  <strong>
                    {monthCompare.previous === 0
                      ? (monthCompare.current === 0 ? "—" : "新增支出")
                      : `${monthCompare.percent! > 0 ? "+" : ""}${monthCompare.percent}%`}
                  </strong>
                </div>
              </div>
            </section>
            <section className="yj-card yj-insight-card">
              <div className="yj-card-title">
                <div>
                  <strong>每日支出</strong>
                  <small>看看这个月的钱集中花在哪几天</small>
                </div>
              </div>
              <div className="yj-daily-chart" aria-label="每日支出趋势">
                {dailySeries.map((item) => (
                  <div className="yj-daily-column" key={item.date} title={`${item.date} · ¥${money(item.value)}`}>
                    <span style={{ height: `${item.value ? Math.max(8, Math.round((item.value / dailyMax) * 100)) : 2}%` }} />
                    {(item.day === 1 || item.day % 5 === 0 || item.day === dailySeries.length) && <small>{item.day}</small>}
                  </div>
                ))}
              </div>
            </section>
            <section className="yj-discovery yj-discovery-light">
              <span>✨ 这个月</span>
              <strong>{discoveries[0]?.title ?? "还没有足够的数据"}</strong>
              <p>{discoveries[0]?.text ?? "保持记录，洞察会越来越像你。"}</p>
            </section>
          </>
        )}

        {view === "me" && (
          <>
            <header className="yj-page-header yj-page-header-stack">
              <div>
                <span>我的</span>
                <h1>设置与数据</h1>
                <p>账号、分类偏好、备份和安装都放在这里。</p>
              </div>
            </header>
            {ledger.user ? (
              <div className="yj-profile-wrap">
                <Profile
                  key={`${ledger.user.id}:${ledger.sessionEpoch}`}
                  user={ledger.user}
                  createOperationScope={ledger.createOperationScope}
                  dataReady={!ledger.loading && !ledger.syncing && !ledger.error}
                  rules={ledger.rules}
                  rows={ledger.rows}
                  onSaveMany={ledger.saveMany}
                  refresh={ledger.refresh}
                  refreshUser={ledger.refreshUser}
                  notify={ledger.setToast}
                  onInstall={() => setInstallOpen(true)}
                  onLogout={() => void ledger.logout()}
                />
              </div>
            ) : (
              <EmptyState text="正在读取账户信息…" />
            )}
          </>
        )}

        {ledger.lastDeleted && (
          <div className="yj-undo">
            <span>已删除「{ledger.lastDeleted.title}」</span>
            <button onClick={() => void ledger.undo()}><RotateCcw size={14} /> 撤销</button>
          </div>
        )}
        {ledger.toast && <div className="yj-toast">{ledger.toast}</div>}
      </div>

      <nav className="yj-bottom-nav">
        {nav.map(({ view: itemView, href, label, Icon }) => {
          const isQuick = itemView === "quick";
          const active = itemView === view;
          return isQuick ? (
            <button key={label} className="yj-bottom-add" onClick={view === "home" ? focusQuick : openAdd} aria-label="快速记账">
              <Icon size={24} />
            </button>
          ) : (
            <Link key={label} href={href} className={active ? "active" : ""} onClick={(event) => {
              if (view !== "bills" || itemView !== "bills" || event.button !== 0 ||
                event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              setFilters(parseLedgerFilters(new URLSearchParams()));
              if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== "/bills")
                window.history.pushState(null, "", "/bills");
              window.scrollTo({ top: 0, behavior: "auto" });
            }}>
              <Icon size={19} />
              <span>{label}</span>
            </Link>
          );
        })}
      </nav>

      {activeModal?.kind === "backfill" && (
        <BackfillMode
          key={`${activeModal.userId}:${activeModal.sessionEpoch}`}
          rows={ledger.rows}
          rules={ledger.rules}
          defaultAccount={ledger.user?.defaultAccount ?? "未指定"}
          busy={ledger.busy}
          offline={pwa.offline}
          onSave={ledger.save}
          onSaveMany={ledger.saveMany}
          onEdit={openEdit}
          onDelete={(row) => void ledger.remove(row)}
          onClose={closeModal}
        />
      )}

      {activeModal?.kind === "import" && (
        <ImportReview
          key={`${activeModal.userId}:${activeModal.sessionEpoch}`}
          userId={activeModal.userId}
          rows={ledger.rows}
          rules={ledger.rules}
          busy={ledger.busy}
          offline={pwa.offline}
          onSaveMany={ledger.saveMany}
          onClose={closeModal}
        />
      )}

      {activeModal?.kind === "entry" && (
        <EntryModal
          key={`${activeModal.userId}:${activeModal.sessionEpoch}`}
          initial={activeModal.editing}
          busy={ledger.busy || pwa.offline}
          defaultAccount={ledger.user?.defaultAccount ?? "未指定"}
          onClose={closeModal}
          onSave={ledger.save}
          onDelete={ledger.remove}
        />
      )}
      {installOpen && (
        <InstallPrompt
          onClose={() => setInstallOpen(false)}
          onInstall={pwa.install}
          canInstall={pwa.canInstall}
        />
      )}
    </main>
  );
}
