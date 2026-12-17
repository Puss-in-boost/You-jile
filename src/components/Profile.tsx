"use client";
import { useEffect, useRef, useState } from "react";
import {
  Tags,
  Plus,
  Trash2,
  Download,
  FileUp,
  ShieldCheck,
  LogOut,
  Smartphone,
  ChevronRight,
  Sparkles,
  CloudCheck,
  LockKeyhole,
  Pencil,
  ImagePlus,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import { accounts, categories, getDisplayEmoji, getSubcategories } from "@/lib/categories";
import {
  upsertUserCategoryRule,
  deleteUserCategoryRule,
  reclassifyTransactionsToCurrentRules,
  updateUserProfile,
  uploadUserAvatar,
  removeUserAvatar,
} from "@/lib/transactions";
import { friendlySupabaseError, getSupabase, hasSupabase } from "@/lib/supabase";
import { exportLedgerBackup, parseLedgerBackup } from "@/lib/ledger-backup";
import { transactionCSV } from "@/lib/ledger-csv";
import { assertLedgerOperation, type LedgerOperationScope } from "@/lib/ledger-operation";
import {
  prepareLedgerRestore,
  restoreLedgerBackup,
  type LedgerRestorePlan,
  type LedgerRestoreProgress,
} from "@/lib/ledger-restore";
import type { Draft, User, CategoryRule, Transaction } from "@/types";
export function Profile({
  user,
  rules,
  rows,
  onSaveMany,
  createOperationScope,
  dataReady,
  refresh,
  refreshUser,
  notify,
  onInstall,
  onLogout,
}: {
  user: User;
  rules: CategoryRule[];
  rows: Transaction[];
  onSaveMany: (drafts: Draft[]) => Promise<{ ok: boolean; saved: number; error?: string }>;
  createOperationScope: () => LedgerOperationScope;
  dataReady: boolean;
  refresh: () => Promise<void>;
  refreshUser: () => Promise<User | null>;
  notify: (s: string) => void;
  onInstall: () => void;
  onLogout: () => void;
}) {
  const backupInput = useRef<HTMLInputElement>(null);
  const [keyword, setKeyword] = useState("");
  const [rulesOpen, setRulesOpen] = useState(false);
  const [category, setCategory] = useState("餐饮");
  const [subcategory, setSubcategory] = useState("正餐");
  const [busy, setBusy] = useState(false);
  const [repairBusy, setRepairBusy] = useState(false);
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [profileOpen, setProfileOpen] = useState(false);
  const [displayName, setDisplayName] = useState(user.displayName || user.email.split("@")[0]);
  const [defaultAccount, setDefaultAccount] = useState(user.defaultAccount || "未指定");
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [restorePlan, setRestorePlan] = useState<LedgerRestorePlan | null>(null);
  const [restoreProgress, setRestoreProgress] = useState<LedgerRestoreProgress>({ transactions: 0, rules: 0, profile: false });
  const mounted = useRef(false);
  const backupReadVersion = useRef(0);
  const restoreLock = useRef(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState("");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      backupReadVersion.current += 1;
    };
  }, []);

  function captureScope(): LedgerOperationScope {
    const operation = createOperationScope();
    assertLedgerOperation(operation, user.id);
    return {
      userId: operation.userId,
      isCurrent: () => mounted.current && operation.isCurrent?.() !== false,
    };
  }

  function isCurrent(scope?: LedgerOperationScope) {
    return Boolean(scope && mounted.current && scope.isCurrent?.() !== false);
  }

  async function addRule(e: React.FormEvent) {
    e.preventDefault();
    if (busy || restoreLock.current) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      setBusy(true);
      await upsertUserCategoryRule(keyword, category, subcategory, scope);
      assertLedgerOperation(scope);
      await refresh();
      assertLedgerOperation(scope);
      setKeyword("");
      setRulesOpen(true);
      notify("分类偏好已保存，下次记账会优先使用");
    } catch (e) {
      if (isCurrent(scope)) notify(e instanceof Error ? e.message : "保存失败");
    } finally {
      if (isCurrent(scope)) setBusy(false);
    }
  }

  async function repairHistoricalCategories() {
    if (repairBusy || busy || restoreLock.current) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      setRepairBusy(true);
      const result = await reclassifyTransactionsToCurrentRules(scope);
      assertLedgerOperation(scope);
      await refresh();
      assertLedgerOperation(scope);
      notify(result.reclassified
        ? `已按当前规则重新整理 ${result.reclassified} 笔历史账单`
        : "历史文本账单已经符合当前规则");
    } catch (e) {
      if (isCurrent(scope)) notify(e instanceof Error ? e.message : "历史分类整理失败");
    } finally {
      if (isCurrent(scope)) setRepairBusy(false);
    }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (profileBusy || restoreLock.current) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      setProfileError("");
      setProfileBusy(true);
      await updateUserProfile({ displayName, defaultAccount, currency: "CNY" }, scope);
      assertLedgerOperation(scope);
      await refreshUser();
      assertLedgerOperation(scope);
      setProfileOpen(false);
      notify("个人资料已更新");
    } catch (e) {
      if (isCurrent(scope)) setProfileError(e instanceof Error ? e.message : "个人资料保存失败");
    } finally {
      if (isCurrent(scope)) setProfileBusy(false);
    }
  }

  async function changeAvatar(file?: File) {
    if (!file || profileBusy || restoreLock.current) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      setProfileError("");
      setProfileBusy(true);
      await uploadUserAvatar(file, scope);
      assertLedgerOperation(scope);
      await refreshUser();
      assertLedgerOperation(scope);
      notify("头像已更新");
    } catch (e) {
      if (isCurrent(scope)) setProfileError(e instanceof Error ? e.message : "头像上传失败");
    } finally {
      if (isCurrent(scope)) setProfileBusy(false);
    }
  }

  async function clearAvatar() {
    if (profileBusy || restoreLock.current) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      setProfileError("");
      setProfileBusy(true);
      await removeUserAvatar(scope);
      assertLedgerOperation(scope);
      await refreshUser();
      assertLedgerOperation(scope);
      notify("头像已移除");
    } catch (e) {
      if (isCurrent(scope)) setProfileError(e instanceof Error ? e.message : "头像移除失败");
    } finally {
      if (isCurrent(scope)) setProfileBusy(false);
    }
  }

  async function deleteRule(id: string) {
    if (busy || restoreLock.current) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      setBusy(true);
      const result = await deleteUserCategoryRule(id, scope);
      assertLedgerOperation(scope);
      await refresh();
      assertLedgerOperation(scope);
      notify(result.reclassified
        ? `分类偏好已移除，${result.reclassified} 笔历史账单已恢复当前规则`
        : "分类偏好已移除");
    } catch (e) {
      if (isCurrent(scope)) notify(e instanceof Error ? e.message : "删除失败");
    } finally {
      if (isCurrent(scope)) setBusy(false);
    }
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    if (passwordBusy) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      setPasswordError("");
      if (newPassword.length < 8) throw new Error("新密码至少需要 8 位字符");
      if (newPassword !== confirmPassword) throw new Error("两次输入的密码不一致");
      const client = getSupabase();
      if (!client) throw new Error("当前未启用 Supabase，无法修改密码");
      setPasswordBusy(true);
      assertLedgerOperation(scope);
      const { data: sessionData, error: sessionError } = await client.auth.getSession();
      assertLedgerOperation(scope);
      if (sessionError) throw new Error(friendlySupabaseError(sessionError, "登录状态读取失败"));
      if (!sessionData.session) throw new Error("当前登录状态已失效，请重新登录后再修改密码");
      assertLedgerOperation(scope, sessionData.session.user.id);
      const { error } = await client.auth.updateUser({ password: newPassword });
      assertLedgerOperation(scope);
      if (error) throw new Error(friendlySupabaseError(error, "密码修改失败"));
      setNewPassword("");
      setConfirmPassword("");
      setPasswordOpen(false);
      notify("密码已更新。下次登录请使用新密码");
    } catch (e) {
      if (isCurrent(scope)) {
        const raw = e instanceof Error ? e.message : "密码修改失败";
        setPasswordError(raw.toLowerCase().includes("same password") ? "新密码不能与当前密码相同" : raw);
      }
    } finally {
      if (isCurrent(scope)) setPasswordBusy(false);
    }
  }

  function exportCSV() {
    if (!dataReady || restoreLock.current) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      const csv = transactionCSV(rows);
      const url = URL.createObjectURL(
        new Blob([csv], { type: "text/csv;charset=utf-8;" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "又寄了-账单备份.csv";
      a.click();
      URL.revokeObjectURL(url);
      assertLedgerOperation(scope);
      notify(`已导出 ${rows.length} 笔账单`);
    } catch (cause) {
      if (isCurrent(scope)) notify(cause instanceof Error ? cause.message : "账单导出失败");
    }
  }

  function exportJSON() {
    if (!dataReady || restoreLock.current) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      const backup = exportLedgerBackup(user, rows, rules);
      parseLedgerBackup(backup);
      assertLedgerOperation(scope);
      const url = URL.createObjectURL(new Blob([backup], { type: "application/json;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `又寄了-完整账本备份-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify(`已导出 ${rows.length} 笔账单和 ${rules.length} 条分类规则`);
    } catch (cause) {
      if (isCurrent(scope)) notify(cause instanceof Error ? cause.message : "完整账本导出失败");
    }
  }

  async function selectBackup(file?: File) {
    if (!dataReady || restoreLock.current) return;
    let scope: LedgerOperationScope | undefined;
    try {
      const operation = captureScope();
      const sequence = ++backupReadVersion.current;
      scope = {
        userId: operation.userId,
        isCurrent: () => operation.isCurrent?.() !== false && sequence === backupReadVersion.current,
      };
      setRestorePlan(null);
      setRestoreProgress({ transactions: 0, rules: 0, profile: false });
      setRestoreMessage("");
      if (!file) return;
      setRestoreMessage("正在读取备份文件…");
      const plan = await prepareLedgerRestore(file, scope);
      assertLedgerOperation(scope);
      setRestorePlan(plan);
      setRestoreMessage(`已读取 ${plan.transactions.length} 笔账单和 ${plan.rules.length} 条分类规则，恢复时会跳过已完整存在的记录。`);
    } catch (cause) {
      if (isCurrent(scope)) setRestoreMessage(cause instanceof Error ? cause.message : "备份文件读取失败");
    }
  }

  async function restoreBackup() {
    if (!dataReady || restoreLock.current || !restorePlan || busy || repairBusy || profileBusy) return;
    let scope: LedgerOperationScope | undefined;
    try {
      scope = captureScope();
      restoreLock.current = true;
      setRestoreBusy(true);
      setRestoreMessage("");
      const canRestoreProfile = hasSupabase && !user.isDemo;
      const outcome = await restoreLedgerBackup(restorePlan, restoreProgress, {
        saveMany: onSaveMany,
        saveRule: (rule, operation) => upsertUserCategoryRule(rule.keyword, rule.category, rule.subcategory, operation),
        saveProfile: canRestoreProfile ? (profile, operation) => updateUserProfile(profile, operation) : undefined,
        refresh,
        refreshUser,
      }, scope, setRestoreProgress);
      assertLedgerOperation(scope);
      if (!outcome.ok) {
        setRestoreMessage(`已处理 ${outcome.progress.transactions}/${restorePlan.transactions.length} 笔账单、${outcome.progress.rules}/${restorePlan.rules.length} 条分类规则。${outcome.error || "恢复中断"}，可继续重试。`);
        return;
      }
      setRestoreMessage(`恢复完成，${restorePlan.transactions.length} 笔账单、${restorePlan.rules.length} 条分类规则。${canRestoreProfile ? "个人偏好已恢复。" : hasSupabase ? "体验账号仅恢复账单与分类规则。" : "本部署仅恢复账单与分类规则。"}`);
      setRestorePlan(null);
      setRestoreProgress({ transactions: 0, rules: 0, profile: false });
    } catch (cause) {
      if (isCurrent(scope)) setRestoreMessage(cause instanceof Error ? cause.message : "备份恢复中断，已完成的记录可安全重试");
    } finally {
      restoreLock.current = false;
      if (isCurrent(scope)) setRestoreBusy(false);
    }
  }
  return (
    <div className="profile-grid">
      <div>
        <section className="card account-card account-card-profile">
          <div className="profile-avatar">
            {user.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={user.avatarUrl} alt="个人头像" />
            ) : (
              user.isDemo ? "小" : (user.displayName || user.email)[0]?.toUpperCase()
            )}
          </div>
          <div className="account-card-copy">
            <h2>{user.isDemo ? "小寄同学" : user.displayName || user.email.split("@")[0]}</h2>
            <p className="muted">
              {user.isDemo ? "这是你的独立体验账本，包含可编辑的示例数据。" : user.email}
            </p>
            <span className="account-badge">
              <CloudCheck size={13} />
              {user.isDemo ? "体验数据独立保存" : "个人云端账本"}
            </span>
          </div>
          {user.isDemo ? (
            <Link href="/login" className="primary">
              创建我的账号 <ChevronRight size={16} />
            </Link>
          ) : (
            <button
              type="button"
              className="secondary profile-edit-button"
              onClick={() => {
                setDisplayName(user.displayName || user.email.split("@")[0]);
                setDefaultAccount(user.defaultAccount || "未指定");
                setProfileError("");
                setProfileOpen((open) => !open);
              }}
            >
              <Pencil size={15} /> 编辑资料
            </button>
          )}
          {!user.isDemo && profileOpen && (
            <form className="profile-edit-form" onSubmit={saveProfile}>
              <div className="profile-edit-avatar-row">
                <div>
                  <strong>头像</strong>
                  <span>JPG / PNG / WebP，最大 3MB</span>
                </div>
                <div className="profile-avatar-actions">
                  <label className="secondary profile-upload-button">
                    <ImagePlus size={15} /> {user.avatarUrl ? "更换" : "上传"}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => {
                        void changeAvatar(e.target.files?.[0]);
                        e.currentTarget.value = "";
                      }}
                      disabled={profileBusy || restoreBusy}
                    />
                  </label>
                  {user.avatarUrl && (
                    <button type="button" className="secondary" onClick={() => void clearAvatar()} disabled={profileBusy || restoreBusy}>
                      移除
                    </button>
                  )}
                </div>
              </div>
              <label>
                昵称
                <div className="profile-input-with-icon">
                  <UserRound size={16} />
                  <input
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    maxLength={40}
                    placeholder="怎么称呼你？"
                    disabled={profileBusy || restoreBusy}
                    required
                  />
                </div>
              </label>
              <label>
                默认支付方式
                <select value={defaultAccount} onChange={(e) => setDefaultAccount(e.target.value)} disabled={profileBusy || restoreBusy}>
                  {accounts.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
                <small>快速记账没写支付方式时使用。选「未指定」则不会自动猜。</small>
              </label>
              <label>
                默认货币
                <input value="人民币 CNY" disabled />
              </label>
              {profileError && <p className="profile-edit-error" role="alert">{profileError}</p>}
              <div className="profile-edit-actions">
                <button type="button" className="secondary" onClick={() => setProfileOpen(false)} disabled={profileBusy || restoreBusy}>取消</button>
                <button type="submit" className="primary" disabled={profileBusy || restoreBusy}>
                  {profileBusy ? "保存中…" : "保存资料"}
                </button>
              </div>
            </form>
          )}
        </section>
        <section className="card rules-card">
          <div className="section-heading">
            <h2>
              <Tags size={18} /> 分类与个人偏好
            </h2>
            <span className="small-badge">{rules.length} 条已学习</span>
          </div>
          <p className="muted">
            你说了算。修改账单分类时，我们会记住你的习惯。
          </p>
          <div className="all-categories">
            {categories.map((c) => (
              <span key={c.name}>
                {c.emoji} {c.name}
              </span>
            ))}
          </div>
          <form className="rule-form" onSubmit={addRule}>
            <input
              aria-label="分类关键词"
              placeholder="关键词，例如：瑞幸"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              required
              maxLength={120}
            />
            <select
              aria-label="规则一级分类"
              value={category}
              onChange={(e) => {
                const next = e.target.value;
                setCategory(next);
                setSubcategory(getSubcategories(next)[0]?.name ?? "");
              }}
            >
              {categories.map((c) => (
                <option key={c.name}>{c.name}</option>
              ))}
            </select>
            {getSubcategories(category).length > 0 && (
              <select
                aria-label="规则细分类"
                value={subcategory}
                onChange={(e) => setSubcategory(e.target.value)}
              >
                {getSubcategories(category).map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.emoji} {s.name}
                  </option>
                ))}
              </select>
            )}
            <button className="primary" disabled={busy || restoreBusy}>
              <Plus size={16} /> 添加
            </button>
          </form>
          {rules.length ? (
            <details
              className="rules-disclosure"
              open={rulesOpen}
              onToggle={(event) => setRulesOpen(event.currentTarget.open)}
            >
              <summary>
                <span>{rulesOpen ? "收起已学习规则" : "查看已学习规则"}</span>
                <span className="rules-disclosure-count">{rules.length} 条</span>
                <ChevronRight size={15} aria-hidden="true" />
              </summary>
              <div className="rules-list">
                {rules.map((r) => (
                  <div key={r.id}>
                    <span>{r.keyword}</span>
                    <span className="muted">→</span>
                    <span>
                      {getDisplayEmoji(r.category, r.subcategory)} {r.category}
                      {r.subcategory ? ` / ${r.subcategory}` : ""}
                    </span>
                    <button
                      className="icon-button"
                      aria-label={`删除 ${r.keyword} 分类规则`}
                      disabled={busy || restoreBusy}
                      onClick={() => void deleteRule(r.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            </details>
          ) : (
            <div className="rules-list">
              <div className="rules-empty">
                <Sparkles size={20} />
                <p>还没有个人规则。试试把一笔账单改成你习惯的分类。</p>
              </div>
            </div>
          )}
          <div className="rule-repair">
            <div>
              <strong>旧分类没有跟着规则恢复？</strong>
              <p className="muted">
                仅整理文本账单的消费分类，保留已记录的收入/支出类型、金额和日期。手工新增的账单不会被批量改动。
              </p>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={busy || repairBusy || restoreBusy}
              onClick={() => void repairHistoricalCategories()}
            >
              {repairBusy ? "整理中…" : "按当前规则重新整理"}
            </button>
          </div>
        </section>
      </div>
      <div>
        <section className="card settings-card">
          <h2>账本与应用</h2>
          <button onClick={exportCSV} disabled={!dataReady || restoreBusy}>
            <Download size={19} />
            <span>
              导出全部账单<small>CSV 格式，随时备份</small>
            </span>
            <ChevronRight size={16} />
          </button>
          <button onClick={exportJSON} disabled={!dataReady || restoreBusy}>
            <ShieldCheck size={19} />
            <span>
              导出完整账本<small>JSON 包含账单、分类规则和个人偏好</small>
            </span>
            <ChevronRight size={16} />
          </button>
          <button onClick={() => backupInput.current?.click()} disabled={!dataReady || restoreBusy}>
            <FileUp size={19} />
            <span>
              从备份恢复<small>合并账单与分类规则，可重复安全重试</small>
            </span>
            <ChevronRight size={16} />
          </button>
          <input
            ref={backupInput}
            className="yj-import-file-input"
            type="file"
            disabled={!dataReady || restoreBusy}
            accept=".json,application/json"
            onChange={(event) => {
              void selectBackup(event.target.files?.[0]);
              event.currentTarget.value = "";
            }}
          />
          {!dataReady && <p className="yj-backup-status" role="status">账本读取完成后可备份/恢复</p>}
          {restoreMessage && <p className="yj-backup-status" role="status">{restoreMessage}</p>}
          {restorePlan && (
            <button className="yj-backup-restore-action" onClick={() => void restoreBackup()} disabled={!dataReady || restoreBusy || busy || repairBusy || profileBusy}>
              <FileUp size={16} />
              <span>{restoreBusy ? "恢复中…" : `恢复账本（${restoreProgress.transactions}/${restorePlan.transactions.length} 笔）`}<small>分类规则 {restoreProgress.rules}/{restorePlan.rules.length} 条，失败后可继续重试</small></span>
            </button>
          )}
          <button onClick={onInstall}>
            <Smartphone size={19} />
            <span>
              安装又寄了<small>添加到主屏幕，随手记一笔</small>
            </span>
            <ChevronRight size={16} />
          </button>
          {!user.isDemo && (
            <>
              <button
                onClick={() => {
                  setPasswordOpen((open) => !open);
                  setPasswordError("");
                }}
              >
                <LockKeyhole size={19} />
                <span>
                  修改密码<small>已登录状态下可直接设置一个新密码</small>
                </span>
                <ChevronRight
                  size={16}
                  className={passwordOpen ? "settings-chevron-open" : ""}
                />
              </button>
              {passwordOpen && (
                <form className="password-change-form" onSubmit={changePassword}>
                  <div className="password-change-heading">
                    <strong>设置新密码</strong>
                    <span>不需要填写旧密码；保存后下次登录使用新密码。</span>
                  </div>
                  <label>
                    新密码
                    <input
                      type="password"
                      minLength={8}
                      maxLength={128}
                      autoComplete="new-password"
                      placeholder="至少 8 位字符"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      disabled={passwordBusy}
                      required
                    />
                  </label>
                  <label>
                    确认新密码
                    <input
                      type="password"
                      minLength={8}
                      maxLength={128}
                      autoComplete="new-password"
                      placeholder="再次输入新密码"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      disabled={passwordBusy}
                      required
                    />
                  </label>
                  {passwordError && (
                    <p className="password-change-error" role="alert">
                      {passwordError}
                    </p>
                  )}
                  <div className="password-change-actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setPasswordOpen(false);
                        setNewPassword("");
                        setConfirmPassword("");
                        setPasswordError("");
                      }}
                      disabled={passwordBusy}
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="primary"
                      disabled={passwordBusy}
                    >
                      {passwordBusy ? "保存中…" : "保存新密码"}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
          <button onClick={() => setLogoutConfirm(true)}>
            <LogOut size={19} />
            <span>
              退出登录<small>账单仍安全保存在云端</small>
            </span>
            <ChevronRight size={16} />
          </button>
          {logoutConfirm && (
            <div className="logout-confirm">
              <p>确定退出当前账号？</p>
              <button
                className="secondary"
                onClick={() => setLogoutConfirm(false)}
              >
                取消
              </button>
              <button className="danger-button" onClick={onLogout}>
                确认退出
              </button>
            </div>
          )}
        </section>
        <section className="privacy-note">
          <ShieldCheck size={27} />
          <h3>你的账本，只属于你</h3>
          <p>
            账单按账号隔离保存。已登录时会在此设备缓存账单以加快页面打开，退出登录后会清除该账号缓存。数据库凭据不会发送到浏览器。
          </p>
        </section>
        <p className="profile-version">又寄了 2.0 · 认真记账，轻松生活</p>
      </div>
    </div>
  );
}
