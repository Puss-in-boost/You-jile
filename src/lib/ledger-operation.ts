export interface LedgerOperationScope {
  userId: string;
  isCurrent?: () => boolean;
}

export function assertLedgerOperation(
  scope?: LedgerOperationScope,
  actualUserId?: string,
) {
  if (scope && (
    !scope.userId ||
    scope.isCurrent?.() === false ||
    (actualUserId !== undefined && actualUserId !== scope.userId)
  )) {
    throw new Error("登录状态已变化，请确认当前账本后再操作");
  }
}
