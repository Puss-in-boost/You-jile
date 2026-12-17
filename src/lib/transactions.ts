import { friendlySupabaseError, getSupabase, hasSupabase } from "./supabase";
import {
  getDisplayEmoji,
  normalize,
  normalizeCategoryPair,
} from "./categories";
import { readAllPages } from "./pagination";
import { draftSchema } from "./validation";
import { matchesTransactionDraft } from "./transaction-idempotency";
import { assertLedgerOperation, type LedgerOperationScope } from "./ledger-operation";
import {
  categoryUpdate,
  classifyWithCurrentRules,
  dependsOnRule,
  needsReclassification,
} from "./rule-reclassification";
import type { Draft, Transaction, CategoryRule, User } from "@/types";

function requireSupabase() {
  const client = getSupabase();
  if (!client) throw new Error("Supabase 尚未配置");
  return client;
}

async function currentSupabaseUser(scope?: LedgerOperationScope) {
  assertLedgerOperation(scope);
  const client = requireSupabase();
  const { data, error } = await client.auth.getUser();
  assertLedgerOperation(scope);
  if (error) throw new Error(friendlySupabaseError(error, "登录状态读取失败"));
  if (!data.user) throw new Error("登录已过期，请重新登录");
  assertLedgerOperation(scope, data.user.id);
  return data.user;
}

function mapTransaction(row: Record<string, unknown>): Transaction {
  const pair = normalizeCategoryPair(
    String(row.category),
    String(row.subcategory ?? ""),
  );
  return {
    id: String(row.id),
    userId: String(row.user_id),
    type: row.type as Transaction["type"],
    amount: String(row.amount),
    category: pair.category,
    subcategory: pair.subcategory,
    emoji: getDisplayEmoji(pair.category, pair.subcategory),
    merchant: String(row.merchant ?? ""),
    detail: String(row.detail ?? ""),
    title: String(row.title),
    date: String(row.transaction_date),
    source: row.source as Transaction["source"],
    account: String(row.account ?? "未指定"),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at ?? row.created_at),
  };
}

function mapRule(row: Record<string, unknown>): CategoryRule {
  const pair = normalizeCategoryPair(
    String(row.category),
    String(row.subcategory ?? ""),
  );
  return {
    id: String(row.id),
    keyword: String(row.keyword),
    normalizedKeyword: String(row.normalized_keyword),
    category: pair.category,
    subcategory: pair.subcategory,
  };
}

function editableDraft(draft: Draft): Draft {
  // Only validate fields that are actually editable. Transaction objects also
  // carry id / userId / createdAt / updatedAt metadata; feeding those runtime
  // fields back into the draft validator made edits depend on timestamp format.
  return {
    ...(draft.id ? { id: draft.id } : {}),
    ...(draft.createdAt ? { createdAt: draft.createdAt } : {}),
    ...(draft.updatedAt ? { updatedAt: draft.updatedAt } : {}),
    type: draft.type,
    amount: draft.amount,
    category: draft.category,
    subcategory: draft.subcategory,
    emoji: draft.emoji,
    merchant: draft.merchant ?? "",
    detail: draft.detail ?? "",
    title: draft.title,
    date: draft.date,
    source: draft.source,
    account: draft.account,
  };
}

function draftValidationMessage(error: { issues?: Array<{ path?: PropertyKey[]; message?: string }> }) {
  const issue = error.issues?.[0];
  const field = issue?.path?.[0];
  const labels: Record<string, string> = {
    amount: "金额",
    category: "一级分类",
    subcategory: "细分类",
    title: "标题",
    date: "日期",
    source: "来源",
    account: "支付账户",
  };
  return field ? `${labels[String(field)] ?? String(field)}无效，请检查后重试` : "账单内容无效，请检查后重试";
}

function throwSupabase(error: { message?: string; code?: string } | null, fallback: string): never {
  throw new Error(friendlySupabaseError(error, fallback));
}

export async function request<T>(
  url: string,
  options: RequestInit = {},
  scope?: LedgerOperationScope,
): Promise<T> {
  assertLedgerOperation(scope);
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json");
  if (scope) headers.set("X-Ledger-User", scope.userId);
  const client = getSupabase();
  if (client) {
    const { data } = await client.auth.getSession();
    assertLedgerOperation(scope, data.session?.user.id ?? "");
    if (data.session)
      headers.set("Authorization", `Bearer ${data.session.access_token}`);
  }
  assertLedgerOperation(scope);
  const response = await fetch(url, { ...options, headers, cache: "no-store" });
  assertLedgerOperation(scope);
  const raw = await response.text();
  assertLedgerOperation(scope);
  let data: unknown = null;
  if (raw.trim()) {
    try {
      data = JSON.parse(raw);
    } catch {
      if (!response.ok) {
        throw new Error(`服务器返回了无法解析的响应（HTTP ${response.status}）`);
      }
      throw new Error("服务器返回了无法解析的数据，请检查本地数据库/API 配置");
    }
  }
  if (!response.ok) {
    if (response.status === 401 && !url.includes("/auth"))
      window.location.assign("/login");
    const message =
      data && typeof data === "object" && "error" in data
        ? String((data as { error?: unknown }).error || "")
        : "";
    throw new Error(
      message ||
        (response.status >= 500
          ? "服务端暂时不可用，请稍后重试"
          : `操作失败（HTTP ${response.status}）`),
    );
  }
  if (!raw.trim()) return undefined as T;
  return data as T;
}

async function readUserRows(table: "transactions" | "user_category_rules", userId: string, scope?: LedgerOperationScope) {
  assertLedgerOperation(scope, userId);
  const client = requireSupabase();
  const data = await readAllPages(async (from, to) => {
    assertLedgerOperation(scope, userId);
    const result = await client.from(table).select("*").eq("user_id", userId)
      .order("id", { ascending: true }).range(from, to);
    assertLedgerOperation(scope, userId);
    if (result.error) throwSupabase(result.error, "读取历史账单或分类规则失败");
    return result.data ?? [];
  });
  assertLedgerOperation(scope, userId);
  return { data, error: null };
}

export async function getTransactions(
  scope?: LedgerOperationScope,
  verifiedUserId?: string,
): Promise<{
  transactions: Transaction[];
  rules: CategoryRule[];
  userId: string;
}> {
  assertLedgerOperation(scope);
  if (!hasSupabase) {
    const result = await request<{ transactions: Transaction[]; rules: CategoryRule[]; userId: string }>(
      "/api/transactions", {}, scope,
    );
    assertLedgerOperation(scope, result.userId);
    return result;
  }

  // The app-level ledger provider supplies this only after getUser has verified
  // the same scope. RLS still enforces row ownership on both table reads.
  if (verifiedUserId && (!scope || scope.userId !== verifiedUserId))
    throw new Error("请先确认当前账本身份");
  const user = verifiedUserId
    ? { id: verifiedUserId }
    : await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);
  const [transactionsResult, rulesResult] = await Promise.all([
    readUserRows("transactions", user.id, scope),
    readUserRows("user_category_rules", user.id, scope),
  ]);
  assertLedgerOperation(scope, user.id);

  if (transactionsResult.error)
    throwSupabase(transactionsResult.error, "读取账单失败");
  if (rulesResult.error) throwSupabase(rulesResult.error, "读取分类规则失败");

  return {
    userId: user.id,
    transactions: (transactionsResult.data ?? []).map((row) =>
      mapTransaction(row as Record<string, unknown>),
    ).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)),
    rules: (rulesResult.data ?? []).map((row) =>
      mapRule(row as Record<string, unknown>),
    ),
  };
}

export async function createTransaction(draft: Draft, scope?: LedgerOperationScope): Promise<Transaction> {
  assertLedgerOperation(scope);
  if (!hasSupabase) {
    return request<Transaction>("/api/transactions", {
      method: "POST",
      body: JSON.stringify({ ...draft, id: draft.id ?? crypto.randomUUID() }),
    }, scope);
  }

  const parsed = draftSchema.safeParse(editableDraft(draft));
  if (!parsed.success) throw new Error(draftValidationMessage(parsed.error));
  const client = requireSupabase();
  const user = await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);
  const payload = parsed.data;
  const id = payload.id ?? crypto.randomUUID();
  const pair = normalizeCategoryPair(payload.category, payload.subcategory);
  const { data, error } = await client
    .from("transactions")
    .upsert({
      id,
      user_id: user.id,
      type: payload.type,
      amount: payload.amount,
      category: pair.category,
      subcategory: pair.subcategory,
      emoji: getDisplayEmoji(pair.category, pair.subcategory),
      merchant: payload.merchant,
      detail: payload.detail,
      title: payload.title,
      transaction_date: payload.date,
      source: payload.source,
      account: payload.account,
      ...(payload.createdAt ? { created_at: payload.createdAt } : {}),
      ...(payload.updatedAt ? { updated_at: payload.updatedAt } : {}),
    }, { onConflict: "id", ignoreDuplicates: true })
    .select("*")
    .maybeSingle();

  assertLedgerOperation(scope, user.id);
  if (data) return mapTransaction(data as Record<string, unknown>);
  if (error) throwSupabase(error, "保存账单失败");

  // A retry after a lost response may hit an already committed row. Treat an
  // identical row as success, while never overwriting a different transaction.
  const { data: existing, error: lookupError } = await client
    .from("transactions")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  assertLedgerOperation(scope, user.id);
  if (lookupError) throwSupabase(lookupError, "确认账单保存状态失败");
  if (existing && matchesTransactionDraft(existing as Record<string, unknown>, payload, user.id))
    return mapTransaction(existing as Record<string, unknown>);
  throw new Error("账单 ID 已被其他内容占用，请重新整理后再试");
}

export async function updateTransaction(
  id: string,
  draft: Draft,
  scope?: LedgerOperationScope,
): Promise<Transaction> {
  assertLedgerOperation(scope);
  if (!hasSupabase) {
    return request<Transaction>("/api/transactions", {
      method: "PUT",
      body: JSON.stringify({ ...draft, id }),
    }, scope);
  }

  const parsed = draftSchema.safeParse(editableDraft(draft));
  if (!parsed.success) throw new Error(draftValidationMessage(parsed.error));
  const client = requireSupabase();
  const user = await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);

  const { data: old, error: oldError } = await client
    .from("transactions")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  assertLedgerOperation(scope, user.id);
  if (oldError) throwSupabase(oldError, "读取原账单失败");
  if (!old) throw new Error("账单不存在或已被删除");

  const payload = parsed.data;
  const pair = normalizeCategoryPair(payload.category, payload.subcategory);
  const oldPair = normalizeCategoryPair(
    String(old.category),
    String(old.subcategory ?? ""),
  );
  const { data, error } = await client
    .from("transactions")
    .update({
      type: payload.type,
      amount: payload.amount,
      category: pair.category,
      subcategory: pair.subcategory,
      emoji: getDisplayEmoji(pair.category, pair.subcategory),
      merchant: payload.merchant,
      detail: payload.detail,
      title: payload.title,
      transaction_date: payload.date,
      source: payload.source,
      account: payload.account,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("user_id", user.id)
    .select("*")
    .single();
  assertLedgerOperation(scope, user.id);
  if (error || !data) throwSupabase(error, "更新账单失败");

  if (
    oldPair.category !== pair.category ||
    oldPair.subcategory !== pair.subcategory
  ) {
    const keyword = String(old.title);
    const { error: ruleError } = await client.from("user_category_rules").upsert(
      {
        user_id: user.id,
        keyword,
        normalized_keyword: normalize(keyword),
        category: pair.category,
        subcategory: pair.subcategory,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,normalized_keyword" },
    );
    assertLedgerOperation(scope, user.id);
    if (ruleError) console.warn("分类偏好保存失败", friendlySupabaseError(ruleError));
  }

  return mapTransaction(data as Record<string, unknown>);
}

export async function deleteTransaction(id: string, scope?: LedgerOperationScope): Promise<Transaction> {
  assertLedgerOperation(scope);
  if (!hasSupabase) {
    return request<Transaction>(`/api/transactions?id=${id}`, {
      method: "DELETE",
    }, scope);
  }

  const client = requireSupabase();
  const user = await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);
  const { data, error } = await client
    .from("transactions")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id)
    .select("*")
    .single();
  assertLedgerOperation(scope, user.id);
  if (error || !data) throwSupabase(error, "删除账单失败");
  return mapTransaction(data as Record<string, unknown>);
}

export async function restoreTransaction(row: Transaction, scope?: LedgerOperationScope): Promise<Transaction> {
  const ownerScope = scope ?? { userId: row.userId };
  assertLedgerOperation(ownerScope, row.userId);
  // Keep the original ID and timestamps, including offset and sub-millisecond precision.
  return createTransaction(row, ownerScope);
}

function fallbackProfile(email: string) {
  return {
    displayName: email.split("@")[0] || "又寄了用户",
    avatarUrl: "",
    avatarPath: "",
    defaultAccount: "未指定",
    currency: "CNY",
  };
}

async function signedAvatarUrl(path: string, scope?: LedgerOperationScope) {
  assertLedgerOperation(scope);
  if (!path) return "";
  const client = requireSupabase();
  const { data, error } = await client.storage.from("avatars").createSignedUrl(path, 3600);
  assertLedgerOperation(scope);
  if (error) return "";
  return data?.signedUrl ?? "";
}

export async function getUser(
  scope?: LedgerOperationScope,
  onIdentityVerified?: (identity: { id: string; email?: string }) => LedgerOperationScope | void,
): Promise<{ user: User | null; supabase: boolean }> {
  assertLedgerOperation(scope);
  if (!hasSupabase) {
    const result = await request<{ user: User | null; supabase: boolean }>("/api/auth", {}, scope);
    assertLedgerOperation(scope, result.user?.id ?? "");
    return result;
  }

  const client = requireSupabase();
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) {
    assertLedgerOperation(scope, "");
    return { user: null, supabase: true };
  }
  assertLedgerOperation(scope, data.user.id);
  const verifiedScope = onIdentityVerified?.({
    id: data.user.id,
    email: data.user.email,
  }) ?? scope;
  assertLedgerOperation(verifiedScope, data.user.id);

  const email = data.user.email || "";
  const fallback = fallbackProfile(email);
  const { data: profile, error: profileError } = await client
    .from("profiles")
    .select("display_name,avatar_path,default_account,currency")
    .eq("user_id", data.user.id)
    .maybeSingle();

  assertLedgerOperation(verifiedScope, data.user.id);
  let resolved = profile as Record<string, unknown> | null;
  if (profileError) {
    const message = profileError.message.toLowerCase();
    if (!message.includes("profiles") && !message.includes("does not exist")) {
      console.warn("个人资料读取失败", friendlySupabaseError(profileError));
    }
  } else if (!profile) {
    const { data: inserted, error: insertError } = await client
      .from("profiles")
      .upsert({
        user_id: data.user.id,
        display_name: fallback.displayName,
        default_account: fallback.defaultAccount,
        currency: fallback.currency,
      }, { onConflict: "user_id", ignoreDuplicates: true })
      .select("display_name,avatar_path,default_account,currency")
      .maybeSingle();
    assertLedgerOperation(verifiedScope, data.user.id);
    if (!insertError) {
      resolved = inserted as Record<string, unknown> | null;
      if (!inserted) {
        const { data: concurrentProfile, error: reloadError } = await client
          .from("profiles")
          .select("display_name,avatar_path,default_account,currency")
          .eq("user_id", data.user.id)
          .maybeSingle();
        assertLedgerOperation(verifiedScope, data.user.id);
        if (!reloadError) resolved = concurrentProfile as Record<string, unknown> | null;
      }
    }
  }

  const avatarPath = String(resolved?.avatar_path ?? "");
  const avatarUrl = await signedAvatarUrl(avatarPath, verifiedScope);
  assertLedgerOperation(verifiedScope, data.user.id);
  return {
    user: {
      id: data.user.id,
      email,
      isDemo: false,
      displayName: String(resolved?.display_name ?? fallback.displayName),
      avatarUrl,
      avatarPath,
      defaultAccount: String(resolved?.default_account ?? fallback.defaultAccount),
      currency: String(resolved?.currency ?? fallback.currency),
    },
    supabase: true,
  };
}

export async function updateUserProfile(input: {
  displayName: string;
  defaultAccount: string;
  currency?: string;
}, scope?: LedgerOperationScope) {
  assertLedgerOperation(scope);
  if (!hasSupabase) throw new Error("云端账号未启用，无法编辑个人资料");
  const displayName = input.displayName.trim();
  if (!displayName) throw new Error("昵称不能为空");
  if (displayName.length > 40) throw new Error("昵称最多 40 个字符");
  const client = requireSupabase();
  const user = await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);
  const { error } = await client.from("profiles").upsert({
    user_id: user.id,
    display_name: displayName,
    default_account: input.defaultAccount,
    currency: input.currency || "CNY",
    updated_at: new Date().toISOString(),
  });
  assertLedgerOperation(scope, user.id);
  if (error) throwSupabase(error, "个人资料保存失败");
}

export async function uploadUserAvatar(file: File, scope?: LedgerOperationScope) {
  assertLedgerOperation(scope);
  if (!hasSupabase) throw new Error("云端账号未启用，无法上传头像");
  if (!file.type.match(/^image\/(jpeg|png|webp)$/)) {
    throw new Error("头像只支持 JPG、PNG 或 WebP");
  }
  if (file.size > 3 * 1024 * 1024) throw new Error("头像大小不能超过 3MB");
  const client = requireSupabase();
  const user = await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);
  const { data: existingProfile } = await client
    .from("profiles")
    .select("avatar_path")
    .eq("user_id", user.id)
    .maybeSingle();
  assertLedgerOperation(scope, user.id);
  const previousPath = String(existingProfile?.avatar_path ?? "");
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const path = `${user.id}/avatar.${ext}`;
  const { error: uploadError } = await client.storage
    .from("avatars")
    .upload(path, file, { upsert: true, contentType: file.type, cacheControl: "3600" });
  assertLedgerOperation(scope, user.id);
  if (uploadError) throwSupabase(uploadError, "头像上传失败");
  const { error: profileError } = await client.from("profiles").upsert({
    user_id: user.id,
    avatar_path: path,
    updated_at: new Date().toISOString(),
  });
  assertLedgerOperation(scope, user.id);
  if (profileError) throwSupabase(profileError, "头像保存失败");
  if (previousPath && previousPath !== path) {
    await client.storage.from("avatars").remove([previousPath]);
  }
  assertLedgerOperation(scope, user.id);
  return path;
}

export async function removeUserAvatar(scope?: LedgerOperationScope) {
  assertLedgerOperation(scope);
  if (!hasSupabase) return;
  const client = requireSupabase();
  const user = await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);
  const { data: profile } = await client
    .from("profiles")
    .select("avatar_path")
    .eq("user_id", user.id)
    .maybeSingle();
  assertLedgerOperation(scope, user.id);
  const avatarPath = String(profile?.avatar_path ?? "");
  if (avatarPath) await client.storage.from("avatars").remove([avatarPath]);
  assertLedgerOperation(scope, user.id);
  const { error } = await client
    .from("profiles")
    .upsert({ user_id: user.id, avatar_path: "", updated_at: new Date().toISOString() });
  assertLedgerOperation(scope, user.id);
  if (error) throwSupabase(error, "头像移除失败");
}

export async function upsertUserCategoryRule(
  keyword: string,
  category: string,
  subcategory = "",
  scope?: LedgerOperationScope,
) {
  assertLedgerOperation(scope);
  if (!hasSupabase) {
    return request("/api/rules", {
      method: "POST",
      body: JSON.stringify({ keyword, category, subcategory }),
    }, scope);
  }

  const trimmed = keyword.trim();
  if (!trimmed) throw new Error("请输入关键词");
  const pair = normalizeCategoryPair(category, subcategory);
  const client = requireSupabase();
  const user = await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);
  const { data, error } = await client
    .from("user_category_rules")
    .upsert(
      {
        user_id: user.id,
        keyword: trimmed,
        normalized_keyword: normalize(trimmed),
        category: pair.category,
        subcategory: pair.subcategory,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,normalized_keyword" },
    )
    .select("*")
    .single();
  assertLedgerOperation(scope, user.id);
  if (error) throwSupabase(error, "分类偏好保存失败");
  return data;
}

export async function deleteUserCategoryRule(id: string, scope?: LedgerOperationScope) {
  assertLedgerOperation(scope);
  if (!hasSupabase) {
    return request<{ ok: boolean; reclassified: number }>(
      `/api/rules?id=${id}`,
      { method: "DELETE" }, scope,
    );
  }

  const client = requireSupabase();
  const user = await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);

  const [ruleResult, rulesResult, transactionsResult] = await Promise.all([
    client
      .from("user_category_rules")
      .select("*")
      .eq("id", id)
      .eq("user_id", user.id)
      .maybeSingle(),
    readUserRows("user_category_rules", user.id, scope),
    readUserRows("transactions", user.id, scope),
  ]);

  assertLedgerOperation(scope, user.id);
  if (ruleResult.error)
    throwSupabase(ruleResult.error, "读取待删除分类偏好失败");
  if (rulesResult.error)
    throwSupabase(rulesResult.error, "读取分类偏好失败");
  if (transactionsResult.error)
    throwSupabase(transactionsResult.error, "读取账单失败");

  if (!ruleResult.data) return { ok: true, reclassified: 0 };

  const removedRule = mapRule(ruleResult.data as Record<string, unknown>);
  const remainingRules = (rulesResult.data ?? [])
    .filter((row) => String(row.id) !== id)
    .map((row) => mapRule(row as Record<string, unknown>));
  const affected = (transactionsResult.data ?? [])
    .map((row) => mapTransaction(row as Record<string, unknown>))
    .filter((row) => dependsOnRule(row, removedRule))
    .map((row) => classifyWithCurrentRules(row, remainingRules));

  const { error: deleteError } = await client
    .from("user_category_rules")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id);
  assertLedgerOperation(scope, user.id);
  if (deleteError) throwSupabase(deleteError, "删除分类偏好失败");

  for (const next of affected) {
    assertLedgerOperation(scope, user.id);
    const { error: updateError } = await client
      .from("transactions")
      .update({
        ...categoryUpdate(next),
        updated_at: new Date().toISOString(),
      })
      .eq("id", next.id)
      .eq("user_id", user.id);
    assertLedgerOperation(scope, user.id);
    if (updateError)
      throwSupabase(updateError, "分类偏好已删除，但历史账单回滚失败");
  }

  return { ok: true, reclassified: affected.length };
}

export async function reclassifyTransactionsToCurrentRules(scope?: LedgerOperationScope) {
  assertLedgerOperation(scope);
  if (!hasSupabase) {
    return request<{ ok: boolean; reclassified: number }>("/api/rules", {
      method: "PATCH",
    }, scope);
  }

  const client = requireSupabase();
  const user = await currentSupabaseUser(scope);
  assertLedgerOperation(scope, user.id);
  const [rulesResult, transactionsResult] = await Promise.all([
    readUserRows("user_category_rules", user.id, scope),
    readUserRows("transactions", user.id, scope),
  ]);

  assertLedgerOperation(scope, user.id);
  if (rulesResult.error)
    throwSupabase(rulesResult.error, "读取分类偏好失败");
  if (transactionsResult.error)
    throwSupabase(transactionsResult.error, "读取账单失败");

  const currentRules = (rulesResult.data ?? []).map((row) =>
    mapRule(row as Record<string, unknown>),
  );
  const affected = (transactionsResult.data ?? [])
    .map((row) => mapTransaction(row as Record<string, unknown>))
    .filter((row) => needsReclassification(row, currentRules))
    .map((row) => classifyWithCurrentRules(row, currentRules));

  for (const next of affected) {
    assertLedgerOperation(scope, user.id);
    const { error } = await client
      .from("transactions")
      .update({
        ...categoryUpdate(next),
        updated_at: new Date().toISOString(),
      })
      .eq("id", next.id)
      .eq("user_id", user.id);
    assertLedgerOperation(scope, user.id);
    if (error) throwSupabase(error, "重新整理历史分类失败");
  }

  return { ok: true, reclassified: affected.length };
}
