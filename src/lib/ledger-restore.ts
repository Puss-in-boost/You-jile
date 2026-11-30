import { parseLedgerBackup, rebindBackupTransactions } from "./ledger-backup";
import { assertLedgerOperation, type LedgerOperationScope } from "./ledger-operation";
import type { Draft } from "@/types";

type LedgerBackup = ReturnType<typeof parseLedgerBackup>;

export interface LedgerRestorePlan {
  transactions: Draft[];
  rules: LedgerBackup["rules"];
  profile: LedgerBackup["profile"];
}

export interface LedgerRestoreProgress {
  transactions: number;
  rules: number;
  profile: boolean;
}

interface RestoreOperations {
  saveMany: (drafts: Draft[]) => Promise<{ ok: boolean; saved: number; error?: string }>;
  saveRule: (rule: LedgerBackup["rules"][number], scope: LedgerOperationScope) => Promise<unknown>;
  saveProfile?: (profile: LedgerBackup["profile"], scope: LedgerOperationScope) => Promise<unknown>;
  refresh: () => Promise<unknown>;
  refreshUser: () => Promise<unknown>;
}

export async function prepareLedgerRestore(
  file: Pick<File, "size" | "text">,
  scope: LedgerOperationScope,
): Promise<LedgerRestorePlan> {
  assertLedgerOperation(scope);
  if (file.size > 25 * 1024 * 1024) throw new Error("备份文件不能超过 25MB");
  const text = await file.text();
  assertLedgerOperation(scope);
  const backup = parseLedgerBackup(text);
  const transactions = await rebindBackupTransactions(backup, scope.userId);
  assertLedgerOperation(scope);
  return { transactions, rules: backup.rules, profile: backup.profile };
}

export async function restoreLedgerBackup(
  plan: LedgerRestorePlan,
  initialProgress: LedgerRestoreProgress,
  operations: RestoreOperations,
  scope: LedgerOperationScope,
  onProgress: (progress: LedgerRestoreProgress) => void,
): Promise<{ ok: boolean; progress: LedgerRestoreProgress; error?: string }> {
  const progress = { ...initialProgress };
  const publish = () => {
    assertLedgerOperation(scope);
    onProgress({ ...progress });
  };
  try {
    assertLedgerOperation(scope);
    if (!Number.isInteger(progress.transactions) || progress.transactions < 0 || progress.transactions > plan.transactions.length ||
        !Number.isInteger(progress.rules) || progress.rules < 0 || progress.rules > plan.rules.length) {
      throw new Error("恢复进度无效，请重新选择备份文件");
    }
    while (progress.transactions < plan.transactions.length) {
      assertLedgerOperation(scope);
      const batch = plan.transactions.slice(progress.transactions, progress.transactions + 50);
      const outcome = await operations.saveMany(batch);
      assertLedgerOperation(scope);
      if (!Number.isInteger(outcome.saved) || outcome.saved < 0 || outcome.saved > batch.length) {
        throw new Error("保存结果无效，请重试确认账单状态");
      }
      progress.transactions += outcome.saved;
      publish();
      if (!outcome.ok || outcome.saved !== batch.length) {
        throw new Error(outcome.error || "账单保存中断，请重试确认剩余记录");
      }
    }
    while (progress.rules < plan.rules.length) {
      assertLedgerOperation(scope);
      await operations.saveRule(plan.rules[progress.rules], scope);
      assertLedgerOperation(scope);
      progress.rules += 1;
      publish();
    }
    if (!progress.profile && operations.saveProfile) {
      assertLedgerOperation(scope);
      await operations.saveProfile(plan.profile, scope);
      assertLedgerOperation(scope);
      progress.profile = true;
      publish();
    }
    assertLedgerOperation(scope);
    await operations.refresh();
    assertLedgerOperation(scope);
    await operations.refreshUser();
    assertLedgerOperation(scope);
    return { ok: true, progress };
  } catch (cause) {
    return { ok: false, progress, error: cause instanceof Error ? cause.message : "备份恢复中断，请重试" };
  }
}
