"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  Home,
  Plus,
  ReceiptText,
} from "lucide-react";
import { FinancialReportTab } from "./insights/FinancialReportTab";
import { financialReport, reportPeriod, type ReportSelection } from "@/lib/financial-report";
import { downloadTransactionCSV } from "@/lib/ledger-export";
import { assertLedgerOperation } from "@/lib/ledger-operation";
import { PurchaseCross } from "./insights/PurchaseCross";
import { EntryModal } from "./EntryModal";
import { usePWA } from "./InstallPrompt";
import { useLedger } from "@/hooks/use-ledger";
import {
  categoryChanges,
  compareToPreviousMonth,
  merchantStats,
  monthlyReport,
  monthlyTrend,
  recurringExpenses,
  spendingAnomalies,
  spendingCalendar,
  summarize,
} from "@/lib/stats";
import { localDate, shiftMonth } from "@/lib/dates";
import type { Transaction } from "@/types";
import {
  CategoryDrilldown,
  type InsightDrill,
} from "./insights/CategoryDrilldown";
import {
  HabitsTab,
  InsightsTabs,
  OverviewTab,
  TrendsTab,
  type InsightsTab,
} from "./insights/InsightTabs";

type ScopedEditor = {
  userId: string;
  sessionEpoch: number;
  isCurrent: () => boolean;
  editing?: Transaction;
  date?: string;
};

const validTabs = new Set<InsightsTab>(["overview", "trends", "habits", "reports"]);

function tabDescription(tab: InsightsTab) {
  if (tab === "reports") return "从月报到年报，每个数字都能找到对应的账单。";
  if (tab === "trends") return "看变化，不只看结果。钱往哪走，谁在推它，都放在这里。";
  if (tab === "habits") return "看看什么时候花、常去哪花，以及哪些支出已经变成老熟人。";
  return "先看这个月发生了什么，再决定要不要往下挖。";
}

export function InsightsApp() {
  const ledger = useLedger();
  const pwa = usePWA();
  const currentMonth = localDate().slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const [tab, setTab] = useState<InsightsTab>("overview");
  const [reportSelection, setReportSelection] = useState<ReportSelection>({ mode: "month", start: `${currentMonth}-01`, end: localDate() });
  const [drill, setDrill] = useState<InsightDrill | null>(null);
  const [editor, setEditor] = useState<ScopedEditor | null>(null);
  const activeEditor = editor && editor.userId === ledger.user?.id &&
    editor.sessionEpoch === ledger.sessionEpoch && editor.isCurrent() ? editor : null;
  useEffect(() => {
    if (!editor || activeEditor) return;
    const timer = window.setTimeout(() => setEditor((current) => current === editor ? null : current), 0);
    return () => window.clearTimeout(timer);
  }, [editor, activeEditor]);

  useEffect(() => {
    const readLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const queryTab = params.get("tab") as InsightsTab | null;
      const queryMonth = params.get("month");
      setTab(queryTab && validTabs.has(queryTab) ? queryTab : "overview");
      setMonth(queryMonth && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(queryMonth)
        ? (queryMonth > currentMonth ? currentMonth : queryMonth)
        : currentMonth);
      const mode = params.get("report");
      setReportSelection({ mode: mode === "year" || mode === "custom" ? mode : "month", start: params.get("from") || `${queryMonth && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(queryMonth) && queryMonth <= currentMonth ? queryMonth : currentMonth}-01`, end: params.get("to") || localDate() });
      setDrill(null);
    };
    const timer = window.setTimeout(readLocation, 0);
    window.addEventListener("popstate", readLocation);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("popstate", readLocation);
    };
  }, [currentMonth]);

  const updateLocation = (nextTab: InsightsTab, nextMonth: string, selection = reportSelection) => {
    const url = new URL(window.location.href);
    if (nextTab === "overview") url.searchParams.delete("tab");
    else url.searchParams.set("tab", nextTab);
    if (nextMonth === currentMonth) url.searchParams.delete("month");
    else url.searchParams.set("month", nextMonth);
    if (selection.mode === "month") url.searchParams.delete("report");
    else url.searchParams.set("report", selection.mode);
    if (selection.mode === "custom") {
      url.searchParams.set("from", selection.start);
      url.searchParams.set("to", selection.end);
    } else {
      url.searchParams.delete("from");
      url.searchParams.delete("to");
    }
    if (url.href !== window.location.href)
      window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
  };

  const stats = summarize(ledger.rows, month);
  const comparison = compareToPreviousMonth(ledger.rows, month);
  const trend = monthlyTrend(ledger.rows, month, 6);
  const changes = categoryChanges(ledger.rows, month);
  const calendar = spendingCalendar(ledger.rows, month);
  const report = monthlyReport(ledger.rows, month);
  const comparisonPeriod = reportPeriod({ mode: "month", start: "", end: "" }, month, localDate());
  const elapsedReport = financialReport(ledger.rows, comparisonPeriod);
  const overviewReport = {
    ...report,
    expenseChange: elapsedReport.totals.expense - elapsedReport.previous.expense,
    expensePercent: elapsedReport.expensePercent,
  };
  const recurring = recurringExpenses(ledger.rows, month, 6);
  const merchants = merchantStats(ledger.rows, month, 6);
  const anomalies = spendingAnomalies(ledger.rows, month, 6);
  const recurringTotal = recurring.reduce(
    (sum, item) => sum + item.averageMonthly,
    0,
  );

  const openEditor = (row?: Transaction, date?: string) => {
    try {
      const scope = ledger.createOperationScope();
      assertLedgerOperation(scope, row?.userId);
      setEditor({ ...scope, editing: row, date, sessionEpoch: ledger.sessionEpoch });
    } catch (cause) {
      ledger.setToast(cause instanceof Error ? cause.message : "请先确认当前登录状态");
    }
  };
  const openEdit = (row: Transaction) => openEditor(row);

  const changeTab = (next: InsightsTab) => {
    setTab(next);
    setDrill(null);
    updateLocation(next, month);
    window.scrollTo({ top: 0, behavior: "auto" });
  };

  const changeMonth = (next: string) => {
    const nextMonth = next > currentMonth ? currentMonth : next;
    setMonth(nextMonth);
    setDrill(null);
    updateLocation(tab, nextMonth);
  };

  return (
    <main className="yj-app">
      <div className="yj-shell">
        {ledger.error && (
          <div className="yj-banner yj-banner-error">
            <span>{ledger.error}</span>
            <button onClick={() => ledger.refresh().catch(() => {})}>
              重试
            </button>
          </div>
        )}
        {ledger.syncing && ledger.rows.length > 0 && (
          <div className="yj-banner yj-banner-sync" role="status">
            正在与云端核对账单，现有记录仍可查看。
          </div>
        )}

        <header className="yj-page-header yj-page-header-stack yj-insights-header">
          <div>
            <span>洞察</span>
            <h1>钱都去哪了</h1>
            <p>{tabDescription(tab)}</p>
          </div>
          {tab !== "reports" && <div className="yj-insights-monthbar" aria-label="选择分析月份">
            <button
              type="button"
              className="yj-month-step"
              onClick={() => changeMonth(shiftMonth(month, -1))}
              aria-label="上一个月"
            >
              <ChevronLeft size={16} />
            </button>
            <input
              className="yj-month-input"
              type="month"
              value={month}
              max={currentMonth}
              onChange={(event) => {
                if (!event.target.value) return;
                changeMonth(event.target.value);
              }}
            />
            <button
              type="button"
              className="yj-month-step"
              disabled={month >= currentMonth}
              onClick={() => changeMonth(shiftMonth(month, 1))}
              aria-label="下一个月"
            >
              <ChevronRight size={16} />
            </button>
            {month !== currentMonth && (
              <button
                type="button"
                className="yj-month-current"
                onClick={() => changeMonth(currentMonth)}
              >
                本月
              </button>
            )}
          </div>}
        </header>

        <InsightsTabs active={tab} onChange={changeTab} />

        {tab === "overview" && (
          <OverviewTab
            key={`overview-${month}`}
            stats={stats}
            month={month}
            report={overviewReport}
            monthPercent={elapsedReport.expensePercent}
            comparisonLabel={comparisonPeriod.comparisonLabel}
            recurring={recurring}
            merchants={merchants}
            anomalies={anomalies}
            onOpenCategory={(category) => setDrill({ category })}
            onChangeTab={changeTab}
          />
        )}

        {tab === "trends" && (
          <TrendsTab
            key={`trends-${month}`}
            rows={ledger.rows}
            month={month}
            trend={trend}
            changes={changes}
            current={comparison.current}
            previous={comparison.previous}
            percent={comparison.percent}
          />
        )}

        {tab === "habits" && (
          <HabitsTab
            key={`habits-${month}`}
            month={month}
            calendar={calendar}
            recurring={recurring}
            recurringTotal={recurringTotal}
            merchants={merchants}
            anomalies={anomalies}
            rows={ledger.rows}
            onEdit={openEdit}
            onAdd={(date) => openEditor(undefined, date)}
          />
        )}

        {tab === "reports" && <FinancialReportTab
          key={`reports-${ledger.user?.id}-${ledger.sessionEpoch}-${month}`}
          rows={ledger.rows}
          month={month}
          selection={reportSelection}
          onChangeMonth={changeMonth}
          onChangeSelection={(selection) => { setReportSelection(selection); updateLocation("reports", month, selection); }}
          onEdit={openEdit}
          dataReady={!!ledger.user && !ledger.loading && !ledger.syncing && !ledger.error}
          onExport={(rows, filename) => {
            try {
              if (ledger.loading || ledger.syncing || ledger.error) throw new Error("请等账本同步完成后再导出");
              assertLedgerOperation(ledger.createOperationScope());
              downloadTransactionCSV(rows, filename);
              ledger.setToast(`已导出 ${rows.length} 笔报表明细`);
            } catch (cause) { ledger.setToast(cause instanceof Error ? cause.message : "导出失败"); }
          }}
        />}

        {tab === "habits" && <PurchaseCross key={`purchases-${month}`} rows={ledger.rows} month={month} onEdit={openEdit} />}

        {ledger.toast && <div className="yj-toast">{ledger.toast}</div>}
      </div>

      <nav className="yj-bottom-nav">
        <Link href="/">
          <Home size={19} />
          <span>首页</span>
        </Link>
        <Link href="/bills">
          <ReceiptText size={19} />
          <span>账单</span>
        </Link>
        <button
          className="yj-bottom-add"
          onClick={() => openEditor()}
          aria-label="快速记账"
        >
          <Plus size={24} />
        </button>
        <Link href="/insights" className="active" onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          changeTab("overview");
        }}>
          <BarChart3 size={19} />
          <span>洞察</span>
        </Link>
        <Link href="/me">
          <CircleUserRound size={19} />
          <span>我的</span>
        </Link>
      </nav>

      {drill && !activeEditor && (
        <CategoryDrilldown
          rows={ledger.rows}
          month={month}
          drill={drill}
          onBack={() => setDrill({ category: drill.category })}
          onClose={() => setDrill(null)}
          onOpenSubcategory={(subcategory) =>
            setDrill({ category: drill.category, subcategory })
          }
          onEdit={openEdit}
        />
      )}

      {activeEditor && (
        <EntryModal
          key={`${activeEditor.userId}:${activeEditor.sessionEpoch}`}
          initial={activeEditor.editing}
          busy={ledger.busy || pwa.offline}
          defaultAccount={ledger.user?.defaultAccount ?? "未指定"}
          defaultDate={activeEditor.date}
          onClose={() => setEditor((current) => current === activeEditor ? null : current)}
          onSave={ledger.save}
          onDelete={ledger.remove}
        />
      )}
    </main>
  );
}
