import type { Draft, Transaction } from "@/types";

export interface IdempotentBatchResult {
  rows: Transaction[];
  saved: number;
  error?: string;
}

function prepareIdempotentBatch(drafts: Draft[], pendingIds: Map<string, string>) {
  const occurrences = new Map<string, number>();
  return drafts.map((draft) => {
    if (draft.id) return { draft, pendingKey: null };
    const fingerprint = JSON.stringify(draft);
    const occurrence = occurrences.get(fingerprint) ?? 0;
    occurrences.set(fingerprint, occurrence + 1);
    const key = `${fingerprint}:${occurrence}`;
    let id = pendingIds.get(key);
    if (!id) {
      id = crypto.randomUUID();
      pendingIds.set(key, id);
    }
    return { draft: { ...draft, id }, pendingKey: key };
  });
}

export async function createIdempotentBatch(
  drafts: Draft[],
  create: (draft: Draft) => Promise<Transaction>,
  pendingIds: Map<string, string>,
): Promise<IdempotentBatchResult> {
  const savedRows: Transaction[] = [];
  const prepared = prepareIdempotentBatch(drafts, pendingIds);

  try {
    for (const item of prepared) {
      savedRows.push(await create(item.draft));
      if (item.pendingKey) pendingIds.delete(item.pendingKey);
    }
    return { rows: savedRows, saved: savedRows.length };
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : "批量保存失败";
    return { rows: savedRows, saved: savedRows.length, error };
  }
}
