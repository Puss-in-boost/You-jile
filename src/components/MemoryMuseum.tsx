"use client";

import { ChevronRight } from "lucide-react";
import { localDate } from "@/lib/dates";
import { monthlyStory, memoryMilestones } from "@/lib/memory";
import { spendingArchaeology } from "@/lib/personality";
import type { Transaction } from "@/types";

export function MemoryMuseum({
  rows,
  onOpenTransaction,
}: {
  rows: Transaction[];
  onOpenTransaction: (row: Transaction) => void;
}) {
  const today = localDate();
  const month = today.slice(0, 7);
  const story = monthlyStory(rows, month, today);
  const milestones = memoryMilestones(rows, today);
  const archaeology = spendingArchaeology(rows, today);
  const archaeologyRow = archaeology.transactionId
    ? rows.find((row) => row.id === archaeology.transactionId) ?? null
    : null;

  return (
    <section className="yj-memory">
      <div className="yj-memory-head">
        <div>
          <span>🏛️ 账本记忆馆</span>
          <strong>收支有记录，生活有故事。</strong>
        </div>
      </div>

      <article className="yj-memory-story">
        <div className="yj-memory-story-title">
          <span>📖</span>
          <div>
            <small>本月剧情</small>
            <strong>{story.title}</strong>
          </div>
        </div>
        <div className="yj-memory-story-lines">
          {story.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      </article>

      <details className="yj-memory-details">
        <summary className="yj-memory-details-summary">
          <span>翻开账本记忆</span>
          <small>里程碑与旧账</small>
          <ChevronRight size={16} aria-hidden="true" />
        </summary>
        <div className="yj-memory-milestones">
          {milestones.map((item) => {
            const row = item.transactionId
              ? rows.find((candidate) => candidate.id === item.transactionId)
              : undefined;
            return (
              <article key={`${item.label}-${item.title}`}>
                <span>{item.emoji}</span>
                <div>
                  <small>{item.label}</small>
                  {row ? (
                    <button
                      type="button"
                      className="yj-memory-milestone-action"
                      onClick={() => onOpenTransaction(row)}
                      aria-label={`查看${item.label}账单，${item.title}`}
                    >
                      <strong>{item.title}</strong>
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                  ) : <strong>{item.title}</strong>}
                  <p>{item.detail}</p>
                </div>
              </article>
            );
          })}
        </div>

        <article className="yj-archaeology-card yj-memory-archaeology">
          <div className="yj-archaeology-icon">{archaeology.emoji}</div>
          <div className="yj-archaeology-copy">
            <span>{archaeology.label}</span>
            <strong>{archaeology.title}</strong>
            <p>{archaeology.detail}</p>
          </div>
          {archaeologyRow && (
            <button
              type="button"
              onClick={() => onOpenTransaction(archaeologyRow)}
              aria-label="打开这笔旧账"
            >
              看旧账 <ChevronRight size={14} />
            </button>
          )}
        </article>
      </details>
    </section>
  );
}
