"use client";

import Link from "next/link";
import { ArrowUpRight, Download, ReceiptText } from "lucide-react";
import type { Transaction } from "@/types";
import { cents, localDate, money } from "@/lib/dates";
import {
  financialReport,
  reportPeriod,
  type ReportSelection,
} from "@/lib/financial-report";
import { ledgerHref } from "@/lib/ledger-view";

function CustomPeriodForm({
  start,
  end,
  today,
  onApply,
}: {
  start: string;
  end: string;
  today: string;
  onApply: (start: string, end: string) => void;
}) {
  return (
    <form
      className="yj-report-date-form"
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        onApply(String(values.get("start") ?? ""), String(values.get("end") ?? ""));
      }}
    >
      <label>
        开始日期
        <input
          type="date"
          aria-label="报表开始日期"
          required
          name="start"
          defaultValue={start}
          max={today}
        />
      </label>
      <label>
        结束日期
        <input
          type="date"
          aria-label="报表结束日期"
          required
          name="end"
          defaultValue={end}
          max={today}
        />
      </label>
      <button type="submit" className="yj-secondary-action">
        查看报表
      </button>
    </form>
  );
}

export function FinancialReportTab({
  rows,
  month,
  selection,
  onChangeMonth,
  onChangeSelection,
  onEdit,
  onExport,
  dataReady,
}: {
  rows: Transaction[];
  month: string;
  selection: ReportSelection;
  onChangeMonth: (month: string) => void;
  onChangeSelection: (selection: ReportSelection) => void;
  onEdit: (row: Transaction) => void;
  onExport: (rows: Transaction[], filename: string) => void;
  dataReady: boolean;
}) {
  const today = localDate();
  let period: ReturnType<typeof reportPeriod> | undefined;
  let error = "";
  try {
    period = reportPeriod(selection, month, today);
  } catch (reason) {
    error = reason instanceof Error ? reason.message : "日期范围有误";
  }
  const report = period ? financialReport(rows, period) : null;
  const years = [
    ...new Set([
      today.slice(0, 4),
      month.slice(0, 4),
      ...rows
        .filter((row) => row.date <= today)
        .map((row) => row.date.slice(0, 4)),
    ]),
  ]
    .sort()
    .reverse();
  const rangeHref = (filters: Parameters<typeof ledgerHref>[0] = {}) =>
    ledgerHref({ start: period?.start, end: period?.end, ...filters });
  const chartWidth = report ? Math.max(520, report.buckets.length * (report.monthly ? 40 : 22)) : 520;
  const chartMax = report
    ? Math.max(
        1,
        ...report.buckets.flatMap((bucket) => [bucket.expense, bucket.income]),
      )
    : 1;
  const plotWidth = chartWidth - 24;
  const step = report ? plotWidth / report.buckets.length : 1;
  const barWidth = Math.max(2, Math.min(12, step / 3));

  return (
    <div
      className="yj-insight-tab-panel yj-financial-report"
      role="tabpanel"
      aria-label="收支报表"
    >
      <section className="yj-card yj-insight-card yj-report-controls">
        <div className="yj-card-title">
          <div>
            <strong>把账本摊开看</strong>
            <small>选一段时间，汇总和每笔明细一起看</small>
          </div>
          <ReceiptText size={19} />
        </div>
        <div className="yj-report-modes" role="group" aria-label="报表时间范围">
          {(
            [
              ["month", "月报"],
              ["year", "年报"],
              ["custom", "自定义"],
            ] as const
          ).map(([mode, label]) => (
            <button
              type="button"
              key={mode}
              aria-pressed={selection.mode === mode}
              className={selection.mode === mode ? "active" : ""}
              onClick={() => onChangeSelection({ ...selection, mode })}
            >
              {label}
            </button>
          ))}
        </div>
        {selection.mode === "month" && (
          <label className="yj-report-period-field">
            选择月份
            <input
              aria-label="报表月份"
              type="month"
              value={month}
              max={today.slice(0, 7)}
              onChange={(event) =>
                event.target.value && onChangeMonth(event.target.value)
              }
            />
          </label>
        )}
        {selection.mode === "year" && (
          <label className="yj-report-period-field">
            选择年份
            <select
              aria-label="报表年份"
              value={month.slice(0, 4)}
              onChange={(event) =>
                onChangeMonth(
                  `${event.target.value}-${event.target.value === today.slice(0, 4) ? today.slice(5, 7) : "12"}`,
                )
              }
            >
              {years.map((year) => (
                <option key={year} value={year}>
                  {year} 年
                </option>
              ))}
            </select>
          </label>
        )}
        {selection.mode === "custom" && (
          <CustomPeriodForm
            key={`${selection.start}-${selection.end}`}
            start={selection.start}
            end={selection.end}
            today={today}
            onApply={(start, end) =>
              onChangeSelection({ mode: "custom", start, end })
            }
          />
        )}
        {error && (
          <p className="yj-form-error" role="alert">
            {error}
          </p>
        )}
      </section>

      {period && report && (
        <>
          <section className="yj-report-heading">
            <div>
              <h2>{period.label}</h2>
              <p>
                {period.start} — {period.end} · 共 {report.selected.length}{" "}
                笔记录
              </p>
            </div>
            <button
              type="button"
              className="yj-secondary-action"
              disabled={!dataReady || !report.selected.length}
              onClick={() =>
                onExport(
                  report.selected,
                  `又寄了-收支明细-${period.start}-${period.end}.csv`,
                )
              }
            >
              <Download size={15} /> 导出明细
            </button>
          </section>
          {!dataReady && (
            <p className="yj-report-scope" role="status">
              正在核对账本，读取完成后可导出当前报表。
            </p>
          )}
          <div className="yj-overview-stat-grid yj-report-stat-grid">
            <Link
              href={rangeHref({ type: "expense" })}
              className="yj-card yj-stat"
            >
              <span>
                已记录支出 <ArrowUpRight size={13} />
              </span>
              <strong>¥{money(report.totals.expense)}</strong>
              <small>{report.totals.expenseCount} 笔 · 查看明细</small>
            </Link>
            <Link
              href={rangeHref({ type: "income" })}
              className="yj-card yj-stat"
            >
              <span>
                已记录收入 <ArrowUpRight size={13} />
              </span>
              <strong>¥{money(report.totals.income)}</strong>
              <small>{report.totals.incomeCount} 笔 · 查看明细</small>
            </Link>
            <Link href={rangeHref()} className="yj-card yj-stat">
              <span>
                期间结余 <ArrowUpRight size={13} />
              </span>
              <strong
                className={report.totals.balance < 0 ? "negative" : "positive"}
              >
                {report.totals.balance < 0 ? "−" : ""}¥
                {money(Math.abs(report.totals.balance))}
              </strong>
              <small>已记录收入减支出</small>
            </Link>
          </div>
          <div className="yj-report-footprint">
            <div>
              <span>📖 账本足迹</span>
              <strong>{report.totals.recordedDays} 天生活切片</strong>
              <p>
                {report.selected.length
                  ? `这段时间留下了 ${report.selected.length} 笔记录，来自 ${report.accounts.length} 个账户。`
                  : "这段时间还没有记录，想起来的账可以随时补上。"}
              </p>
            </div>
            {report.busiestDay && (
              <Link
                href={ledgerHref({
                  start: report.busiestDay.date,
                  end: report.busiestDay.date,
                })}
              >
                {report.busiestDay.date.slice(5).replace("-", "月")}日最热闹 ·{" "}
                {report.busiestDay.count} 笔 <ArrowUpRight size={13} />
              </Link>
            )}
          </div>
          <section className="yj-card yj-insight-card">
            <div className="yj-card-title">
              <div>
                <strong>收支走向</strong>
                <small>点击柱形查看对应时段账单 · 金额单位为元</small>
              </div>
            </div>
            <div className="yj-report-chart-legend">
              <span>
                <i />
                支出
              </span>
              <span>
                <i />
                收入
              </span>
              <small>纵轴从 0 起</small>
            </div>
            <div className="yj-report-chart-scroll">
              <svg
                viewBox={`0 0 ${chartWidth} 180`}
                style={{ minWidth: chartWidth }}
                role="group"
                aria-label={`${period.label}收支柱形图，最高刻度${money(chartMax)}元，点击日期查看账单`}
              >
                <line
                  x1="10"
                  y1="138"
                  x2={chartWidth - 8}
                  y2="138"
                  className="yj-report-chart-axis"
                />
                <line
                  x1="10"
                  y1="24"
                  x2={chartWidth - 8}
                  y2="24"
                  className="yj-report-chart-grid"
                />
                <text x="12" y="16" className="yj-report-chart-label">
                  ¥{money(chartMax)}
                </text>
                {report.buckets.map((bucket, index) => {
                  const x = 12 + step * index + step / 2;
                  const expenseHeight = (bucket.expense / chartMax) * 114;
                  const incomeHeight = (bucket.income / chartMax) * 114;
                  const monthLabel = Number(bucket.start.slice(5, 7));
                  const label = report.monthly
                    ? period.start.slice(0, 4) !== period.end.slice(0, 4) && (index === 0 || monthLabel === 1)
                      ? `${bucket.start.slice(0, 4)}/${monthLabel}`
                      : `${monthLabel}月`
                    : bucket.label.replace("-", "/");
                  const showLabel =
                    report.monthly ||
                    index === 0 ||
                    index === report.buckets.length - 1 ||
                    index % 5 === 0;
                  return (
                    <a
                      key={bucket.start}
                      href={ledgerHref({
                        start: bucket.start,
                        end: bucket.end,
                      })}
                      aria-label={`${bucket.start}至${bucket.end}，已记录支出${money(bucket.expense)}元，收入${money(bucket.income)}元，${bucket.count}笔，查看明细`}
                    >
                      <title>{`${bucket.label} · ${bucket.count ? `支出 ¥${money(bucket.expense)}，收入 ¥${money(bucket.income)}，${bucket.count} 笔` : "暂无记录"}`}</title>
                      <rect
                        x={x - step / 2 + 1}
                        y="24"
                        width={Math.max(1, step - 2)}
                        height="116"
                        fill="transparent"
                      />
                      <rect
                        x={x - barWidth - 1}
                        y={138 - expenseHeight}
                        width={barWidth}
                        height={expenseHeight}
                        rx="2"
                        className="yj-report-chart-expense"
                      />
                      <rect
                        x={x + 1}
                        y={138 - incomeHeight}
                        width={barWidth}
                        height={incomeHeight}
                        rx="2"
                        className="yj-report-chart-income"
                      />
                      {showLabel && (
                        <text
                          x={x}
                          y="159"
                          textAnchor="middle"
                          className="yj-report-chart-label"
                        >
                          {label}
                        </text>
                      )}
                    </a>
                  );
                })}
                <text x="0" y="141" className="yj-report-chart-label">
                  0
                </text>
              </svg>
            </div>
            <div className="yj-report-comparison">
              <div>
                <span>已记录日均支出</span>
                <strong>¥{money(report.averageDailyExpense)}</strong>
                <small>按期间 {period.days} 个自然日计算</small>
              </div>
              <div>
                <span>对比{period.comparisonLabel}</span>
                <strong>
                  {report.expensePercent == null
                    ? "暂无对照"
                    : `${report.expensePercent > 0 ? "+" : ""}${report.expensePercent}%`}
                </strong>
                <small>
                  {period.previousStart} — {period.previousEnd}
                </small>
              </div>
            </div>
          </section>

          <section className="yj-card yj-insight-card">
            <div className="yj-card-title">
              <div>
                <strong>支出分布</strong>
                <small>每个分类都能打开对应明细</small>
              </div>
            </div>
            {report.expenses.length ? (
              <div className="yj-report-breakdown">
                {report.expenses.map((group) => (
                  <Link
                    key={group.name}
                    href={rangeHref({ type: "expense", category: group.name })}
                    className="yj-report-group"
                  >
                    <span className="yj-report-group-icon">{group.emoji}</span>
                    <div>
                      <strong>{group.name}</strong>
                      <small>
                        {group.count} 笔 ·{" "}
                        {Math.round(
                          (group.total / report.totals.expense) * 100,
                        )}
                        %
                      </small>
                      <div className="yj-report-group-track">
                        <i
                          style={{
                            width: `${(group.total / report.totals.expense) * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                    <b>
                      ¥{money(group.total)}
                      <ArrowUpRight size={13} />
                    </b>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="yj-empty">
                <span>🧾</span>
                <p>所选期间暂未记录支出。</p>
              </div>
            )}
          </section>
          <section className="yj-card yj-insight-card">
            <div className="yj-card-title">
              <div>
                <strong>账户收支</strong>
                <small>按账单标注的账户汇总，点击查看流水</small>
              </div>
            </div>
            {report.accounts.length ? (
              <div className="yj-report-accounts">
                {report.accounts.map((account) => (
                  <Link
                    href={rangeHref({ account: account.name })}
                    key={account.name}
                  >
                    <div>
                      <strong>{account.name}</strong>
                      <small>{account.count} 笔</small>
                    </div>
                    <div>
                      <span>支出 ¥{money(account.expense)}</span>
                      <span className="yj-income">
                        收入 ¥{money(account.income)}
                      </span>
                    </div>
                    <ArrowUpRight size={15} />
                  </Link>
                ))}
              </div>
            ) : (
              <div className="yj-empty">
                <span>👛</span>
                <p>记录账户后，这里会显示各账户收支。</p>
              </div>
            )}
          </section>
          {report.largest.length > 0 && (
            <section className="yj-card yj-insight-card">
              <div className="yj-card-title">
                <div>
                  <strong>这几笔值得回看</strong>
                  <small>期间金额最高的 5 笔支出，点击可编辑</small>
                </div>
              </div>
              <div className="yj-list">
                {report.largest.map((row) => (
                  <button
                    type="button"
                    className="yj-row yj-report-transaction"
                    key={row.id}
                    onClick={() => onEdit(row)}
                  >
                    <span className="yj-row-emoji">{row.emoji}</span>
                    <span className="yj-row-copy">
                      <strong>{row.title}</strong>
                      <small>
                        {row.date} · {row.category}
                        {row.merchant ? ` · ${row.merchant}` : ""}
                      </small>
                    </span>
                    <span className="yj-row-tail">
                      <strong>−¥{money(cents(row.amount))}</strong>
                      <ArrowUpRight size={14} />
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
          <p className="yj-report-scope">
            统计基于所选期间已确认的账单。退款沿用收入记录口径，结余为期间收支差额。记录天数表示留有账单的日期，日均按自然日计算，金额完整性取决于记账覆盖情况。
          </p>
        </>
      )}
    </div>
  );
}
