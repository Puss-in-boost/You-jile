import type { Transaction } from "@/types";
import { cents, localDate, money } from "./dates";
import { reportPeriod } from "./financial-report";
import { ledgerTotals } from "./ledger-view";
import { monthlyReport, merchantStats, summarize } from "./stats";

function titleKey(title: string) {
  return title.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
}

export type MonthlyStory = {
  ready: boolean;
  title: string;
  lines: string[];
};

export function monthlyStory(
  rows: Transaction[],
  month = localDate().slice(0, 7),
  date = localDate(),
): MonthlyStory {
  const recordedRows = rows.filter((row) => row.date <= date);
  const summary = summarize(recordedRows, month);
  const expenses = summary.selected.filter((row) => row.type === "expense");
  if (!summary.selected.length) {
    return {
      ready: false,
      title: "这个月的剧情还没开场",
      lines: ["本月暂时没有账单记录，记忆馆在等第一段生活。"],
    };
  }

  if (!expenses.length) {
    return {
      ready: true,
      title: `${Number(month.slice(5))} 月的收入篇`,
      lines: [
        `💰 这个月记录了 ${summary.selected.length} 笔收入，合计 ¥${money(summary.income)}。`,
        "📒 账本暂未记录本月支出，后续收支会继续写进这页。",
      ],
    };
  }

  const report = monthlyReport(recordedRows, month);
  const merchants = merchantStats(recordedRows, month, 3);
  const period = reportPeriod({ mode: "month", start: "", end: "" }, month, date);
  const previous = ledgerTotals(recordedRows.filter(
    (row) => row.date >= period.previousStart && row.date <= period.previousEnd,
  ));
  const expensePercent = previous.expense > 0
    ? Math.round(((summary.expense - previous.expense) / previous.expense) * 100)
    : null;
  const comparisonPrefix = period.partial
    ? `截至 ${Number(period.end.slice(5, 7))} 月 ${Number(period.end.slice(8))} 日，已记录支出`
    : "本月已记录支出";
  const lines: string[] = [];

  if (report.topCategory) {
    lines.push(
      `${report.topCategory.emoji} 「${report.topCategory.name}」是这个月的主角，占支出的 ${report.topCategory.share}%，一共 ¥${money(report.topCategory.total)}。`,
    );
  }

  const frequent = merchants.find((item) => item.count >= 2);
  if (frequent) {
    lines.push(
      `${frequent.emoji} ${frequent.title} 出现了 ${frequent.count} 次，累计 ¥${money(frequent.total)}。`,
    );
  } else if (report.highestDay) {
    lines.push(
      `📌 ${month.slice(5)} 月 ${report.highestDay.day} 日是本月最热闹的一天，支出 ¥${money(report.highestDay.total)}。`,
    );
  }

  if (expensePercent != null) {
    if (expensePercent === 0) {
      lines.push(`🪙 ${comparisonPrefix}与${period.comparisonLabel}持平。`);
    } else {
      lines.push(
        `🪙 ${comparisonPrefix}比${period.comparisonLabel}${expensePercent > 0 ? "多" : "少"} ${Math.abs(expensePercent)}%。`,
      );
    }
  } else if (summary.selected.length >= 3) {
    lines.push(`📚 这个月已经留下 ${summary.selected.length} 笔生活记录。`);
  }

  return {
    ready: true,
    title: `${Number(month.slice(5))} 月剧情`,
    lines: lines.slice(0, 3),
  };
}

export type MemoryMilestone = {
  emoji: string;
  label: string;
  title: string;
  detail: string;
  transactionId?: string;
};

export function memoryMilestones(
  rows: Transaction[],
  date = localDate(),
): MemoryMilestone[] {
  const recordedRows = rows.filter((row) => row.date <= date);
  if (!recordedRows.length) {
    return [
      {
        emoji: "🌱",
        label: "第一章",
        title: "记忆馆等待第一笔",
        detail: "截至今天的收支记录会保存在这里。",
      },
    ];
  }

  const sorted = [...recordedRows].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.createdAt.localeCompare(b.createdAt),
  );
  const first = sorted[0];
  const milestones: MemoryMilestone[] = [];

  milestones.push({
    emoji: "📚",
    label: "账本厚度",
    title: `已经留下 ${recordedRows.length} 笔记录`,
    detail: `在 ${new Set(recordedRows.map((row) => row.date)).size} 个日期留下记录，第一笔是 ${first.date}。`,
  });

  milestones.push({
    emoji: "🕰️",
    label: "第一笔",
    title: first.title,
    detail: `${first.date} · ${first.category}${first.subcategory ? ` / ${first.subcategory}` : ""} · ¥${Number(first.amount).toFixed(2)}`,
    transactionId: first.id,
  });

  const counts = new Map<
    string,
    { title: string; count: number; total: number; emoji: string }
  >();
  recordedRows
    .filter((row) => row.type === "expense")
    .forEach((row) => {
      const key = titleKey(row.title);
      if (!key) return;
      const current = counts.get(key);
      if (current) {
        current.count += 1;
        current.total += cents(row.amount);
      } else {
        counts.set(key, {
          title: row.title.trim() || "未命名",
          count: 1,
          total: cents(row.amount),
          emoji: row.emoji,
        });
      }
    });

  const familiar = [...counts.values()]
    .filter((item) => item.count >= 3)
    .sort((a, b) => b.count - a.count || b.total - a.total)[0];

  if (familiar) {
    milestones.push({
      emoji: familiar.emoji || "🔁",
      label: "熟面孔",
      title: `${familiar.title} 已出现 ${familiar.count} 次`,
      detail: `累计 ¥${money(familiar.total)}，它已经是这本账里的常驻角色。`,
    });
  }

  return milestones.slice(0, 3);
}
