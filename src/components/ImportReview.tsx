"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileUp, RefreshCw, X } from "lucide-react";
import { accounts, categories, getDisplayEmoji, getSubcategories, normalizeCategoryPair } from "@/lib/categories";
import { classifyImportedKind, findExistingImport, parseBillCsv, prepareBillImport, readStatementFile, type BillImportResult, type ImportedBill } from "@/lib/bill-import";
import { extractPhotoTransaction, normalizePhotoOcrText } from "@/lib/photo-ocr";
import type { CategoryRule, Draft, Transaction } from "@/types";

interface ImportReviewProps {
  userId: string;
  rows: Transaction[];
  rules: CategoryRule[];
  busy: boolean;
  offline: boolean;
  onSaveMany: (drafts: Draft[]) => Promise<{ ok: boolean; saved: number; error?: string }>;
  onClose: () => void;
}

function isValidDraft(item: ImportedBill) {
  return (
    /^\d{1,10}(?:\.\d{1,2})?$/.test(item.draft.amount) &&
    Number(item.draft.amount) > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(item.draft.date) &&
    Boolean(item.draft.title.trim())
  );
}

function canInclude(item: ImportedBill, excludeRefund: boolean, excludeTransfer: boolean) {
  if ((item.state !== "success" && !(item.state === "unknown" && item.stateConfirmed)) || item.saved || item.alreadyImported || item.duplicateInFile || !item.directionKnown || !isValidDraft(item)) return false;
  if (item.suspectedDuplicate && !item.confirmedDuplicate) return false;
  if (item.kind === "refund") return !excludeRefund;
  if (item.kind === "transfer" || item.kind === "internal") return !excludeTransfer;
  return item.kind === "normal";
}

function setDirection(item: ImportedBill, type: Draft["type"]): ImportedBill {
  const pair = type === "income"
    ? normalizeCategoryPair("收入", item.kind === "refund" ? "报销退款" : "")
    : normalizeCategoryPair("餐饮", "正餐");
  return {
    ...item,
    directionKnown: true,
    warning: item.kind === "normal" ? "" : item.warning,
    draft: { ...item.draft, type, category: pair.category, subcategory: pair.subcategory, emoji: getDisplayEmoji(pair.category, pair.subcategory) },
  };
}

export function ImportReview({ userId, rows, rules, busy, offline, onSaveMany, onClose }: ImportReviewProps) {
  const input = useRef<HTMLInputElement>(null);
  const previewUrl = useRef("");
  const [screenshotUrl, setScreenshotUrl] = useState("");
  const [result, setResult] = useState<BillImportResult | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [excludeRefund, setExcludeRefund] = useState(true);
  const [excludeTransfer, setExcludeTransfer] = useState(true);
  const [saving, setSaving] = useState(false);
  const [report, setReport] = useState("");
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrProgress, setOcrProgress] = useState("");
  const [ocrText, setOcrText] = useState("");

  useEffect(() => () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
  }, []);

  async function chooseFile(file?: File) {
    if (saving || busy || ocrBusy || !file) return;
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = "";
    setScreenshotUrl("");
    setOcrText("");
    setFileName("");
    setError("");
    setReport("");
    setResult(null);
    if (/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      if (file.size > 10 * 1024 * 1024) {
        setError("截图不能超过 10MB");
        return;
      }
      previewUrl.current = URL.createObjectURL(file);
      setScreenshotUrl(previewUrl.current);
      setOcrText("");
      setOcrBusy(true);
      setOcrProgress("正在准备本地识别…");
      try {
        const { recognizePaymentScreenshot } = await import("@/lib/browser-photo-ocr");
        const text = await recognizePaymentScreenshot(file, setOcrProgress);
        setOcrText(text);
        const normalizedText = normalizePhotoOcrText(text);
        const extracted = extractPhotoTransaction(normalizedText, rules);
        const kind = classifyImportedKind(`${normalizedText} ${extracted.draft.title} ${extracted.draft.merchant ?? ""}`);
        const recognizedSuccess = /支付成功|付款成功|交易成功|收款成功|退款成功|payment successful|successfully paid/i.test(normalizedText);
        const directionKnown = !extracted.warnings.some((warning) => warning.includes("收支方向无法明确判断"));
        const draft = { ...extracted.draft, id: crypto.randomUUID(), source: "photo" as const };
        const candidate: ImportedBill = {
          id: draft.id!,
          platform: draft.account === "支付宝" ? "alipay" : "wechat",
          externalId: "",
          state: recognizedSuccess ? "success" : "unknown",
          kind,
          warning: extracted.warnings.join(" · ") || (recognizedSuccess ? "请核对截图中的交易内容" : "未识别明确成功状态，需要手动确认"),
          selected: false,
          directionKnown,
          stateConfirmed: false,
          suspectedDuplicate: false,
          duplicateInFile: false,
          confirmedDuplicate: false,
          saved: false,
          draft,
        };
        const duplicate = findExistingImport(candidate, rows);
        setFileName(file.name);
        setResult({ platform: candidate.platform, rows: [{ ...candidate, suspectedDuplicate: duplicate, warning: duplicate ? "与账本中已有交易相似，请核对后再导入" : candidate.warning }], errors: [] });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "截图识别失败");
      } finally {
        setOcrBusy(false);
        setOcrProgress("");
      }
      return;
    }
    if (!/\.csv$/i.test(file.name)) {
      setError("请选择微信或支付宝导出的 CSV 文件");
      return;
    }
    try {
      const content = await readStatementFile(file);
      const parsed = await prepareBillImport(parseBillCsv(content, rules), userId);
      const candidates = parsed.rows.map((item) => {
        const alreadyImported = rows.some((row) => row.id === item.draft.id);
        const duplicate = item.suspectedDuplicate || findExistingImport(item, rows);
        return {
          ...item,
          alreadyImported,
          suspectedDuplicate: duplicate,
          selected: item.selected && !duplicate,
          warning: alreadyImported ? "该平台交易已导入，保留账本中的编辑结果" : duplicate ? "与账本中已有交易相似，请核对后再导入" : item.warning,
        };
      });
      setFileName(file.name);
      setResult({ ...parsed, rows: candidates });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "账单解析失败");
    }
  }

  function updateRow(id: string, update: (item: ImportedBill) => ImportedBill) {
    setResult((current) => current ? {
      ...current,
      rows: current.rows.map((item) => item.id === id ? update(item) : item),
    } : current);
  }

  async function saveSelected() {
    if (!result || saving || busy || offline) return;
    const selected = result.rows.filter((item) => item.selected && canInclude(item, excludeRefund, excludeTransfer));
    if (!selected.length) return;
    setSaving(true);
    setReport("");
    const savedIds = new Set<string>();
    try {
      const outcome = await onSaveMany(selected.map((item) => item.draft));
      selected.slice(0, outcome.saved).forEach((item) => savedIds.add(item.id));
      setResult((current) => current ? {
        ...current,
        rows: current.rows.map((item) => savedIds.has(item.id) ? { ...item, saved: true, selected: false } : item),
      } : current);
      setReport(outcome.ok
        ? `已保存 ${outcome.saved} 笔。未选中、疑似重复或订单状态不明确的交易仍保留在预览中。`
        : `已确认保存 ${outcome.saved} 笔，其他交易仍待重试。${outcome.error ? ` ${outcome.error}` : ""}`);
    } catch (cause) {
      setReport(cause instanceof Error ? cause.message : "批量保存中断，保留预览后可重试");
    } finally {
      setSaving(false);
    }
  }

  const eligibleRows = result?.rows.filter((item) => canInclude(item, excludeRefund, excludeTransfer)) ?? [];
  const selectedRows = eligibleRows.filter((item) => item.selected);
  const savedCount = result?.rows.filter((item) => item.saved).length ?? 0;
  const invalidCount = result?.rows.filter((item) => !item.saved && !isValidDraft(item)).length ?? 0;

  return (
    <div className="yj-import-backdrop" role="dialog" aria-modal="true" aria-labelledby="yj-import-title">
      <section className="yj-import-panel">
        <header className="yj-import-header">
          <div>
            <span>微信支付 · 支付宝</span>
            <h2 id="yj-import-title">导入账单</h2>
            <p>文件只在此页面本地解析，确认前不会写入账本。</p>
          </div>
          <button onClick={onClose} aria-label="关闭导入" disabled={saving || ocrBusy}><X size={20} /></button>
        </header>

        {!result && (
          <>
            <button className="yj-import-dropzone" onClick={() => input.current?.click()} disabled={ocrBusy || busy}>
              <FileUp size={23} />
              <strong>选择账单 CSV</strong>
              <span>支持微信、支付宝 CSV 或单笔交易详情截图</span>
            </button>
            <button className="yj-import-screenshot-button" onClick={() => input.current?.click()} disabled={ocrBusy || busy}>
              <span>📷</span><strong>识别一张交易截图</strong><small>浏览器本地 OCR，需联网加载模型</small>
            </button>
          </>
        )}
        <input
          ref={input}
          className="yj-import-file-input"
          type="file"
          accept=".csv,text/csv,image/png,image/jpeg,image/webp"
          onChange={(event) => {
            void chooseFile(event.target.files?.[0]);
            event.currentTarget.value = "";
          }}
        />
        {error && <p className="yj-import-error" role="alert">{error}</p>}
        {ocrBusy && <p className="yj-import-ocr-progress" role="status">{ocrProgress || "正在识别…"}</p>}
        {ocrText && <details className="yj-import-ocr-raw"><summary>查看识别出的文字</summary><pre>{ocrText}</pre></details>}
        {screenshotUrl && result?.rows.some((item) => item.draft.source === "photo") && <img className="yj-import-screenshot-preview" src={screenshotUrl} alt="仅本地预览的交易截图" />}

        {result && (
          <>
            <div className="yj-import-filebar">
              <div><strong>{fileName}</strong><span>{result.platform === "wechat" ? "微信支付" : "支付宝"} · {result.rows.length} 笔可识别记录</span></div>
              <button className="yj-secondary-action" onClick={() => input.current?.click()} disabled={ocrBusy || saving || busy}><FileUp size={15} />换文件</button>
            </div>
            <div className="yj-import-policy">
              <span>自动选择成功的普通收支。未识别方向与状态、失败订单默认不保存。</span>
              <label><input type="checkbox" checked={excludeRefund} onChange={(event) => setExcludeRefund(event.target.checked)} /> 排除退款</label>
              <label><input type="checkbox" checked={excludeTransfer} onChange={(event) => setExcludeTransfer(event.target.checked)} /> 排除转账 / 内部转移</label>
            </div>
            {result.rows.some((item) => item.draft.source === "photo") && <div className="yj-import-ocr-warning">截图与 OCR 文字仅保留在当前页面。OCR 不具备完整截图准确率保证，保存前请对照原图核实交易金额、日期、方向和状态。</div>}
            {result.errors.length > 0 && (
              <div className="yj-import-error-list"><AlertTriangle size={15} /><span>{result.errors.length} 行无法解析，将跳过。{result.errors.slice(0, 3).join("；")}</span></div>
            )}
            <div className="yj-import-summary">
              <span>可确认 {selectedRows.length} 笔</span>
              <span>已保存 {savedCount} 笔</span>
              <span>疑似重复 {result.rows.filter((item) => item.suspectedDuplicate).length} 笔</span>
              {invalidCount > 0 && <span>{invalidCount} 笔字段待修正</span>}
            </div>
            <div className="yj-import-list">
              {result.rows.map((item) => {
                const selectable = canInclude(item, excludeRefund, excludeTransfer);
                const categoryOptions = categories.filter((category) => item.draft.type === "income" ? category.name === "收入" || category.name === "其他" : category.name !== "收入");
                return (
                  <article className={`yj-import-row${item.saved ? " saved" : ""}`} key={item.id}>
                    <label className="yj-import-select">
                      <input type="checkbox" checked={item.selected && selectable} disabled={!selectable || saving || busy || offline} onChange={(event) => updateRow(item.id, (current) => ({ ...current, selected: event.target.checked }))} />
                    </label>
                    <div className="yj-import-row-body">
                      <div className="yj-import-row-top">
                        <input aria-label="交易标题" value={item.draft.title} disabled={item.saved || saving} onChange={(event) => updateRow(item.id, (current) => ({ ...current, draft: { ...current.draft, title: event.target.value } }))} />
                        <strong>{item.draft.type === "expense" ? "−" : "+"}¥{Number(item.draft.amount).toFixed(2)}</strong>
                      </div>
                      <div className="yj-import-edit-grid">
                        <input aria-label="交易日期" type="date" value={item.draft.date} disabled={item.saved || saving} onChange={(event) => updateRow(item.id, (current) => ({ ...current, draft: { ...current.draft, date: event.target.value } }))} />
                        <input aria-label="交易金额" inputMode="decimal" value={item.draft.amount} disabled={item.saved || saving} onChange={(event) => updateRow(item.id, (current) => ({ ...current, draft: { ...current.draft, amount: event.target.value.replace(/[^0-9.]/g, "") } }))} />
                        <select aria-label="收支方向" value={item.draft.type} disabled={item.saved || saving || item.kind === "refund"} onChange={(event) => updateRow(item.id, (current) => setDirection(current, event.target.value as Draft["type"]))}>
                          <option value="expense">支出</option><option value="income">收入</option>
                        </select>
                        <select aria-label="交易分类" value={item.draft.category} disabled={item.saved || saving} onChange={(event) => updateRow(item.id, (current) => {
                          const subcategory = getSubcategories(event.target.value)[0]?.name ?? "";
                          const pair = normalizeCategoryPair(event.target.value, subcategory);
                          return { ...current, draft: { ...current.draft, ...pair, emoji: getDisplayEmoji(pair.category, pair.subcategory) } };
                        })}>
                          {categoryOptions.map((category) => <option key={category.name} value={category.name}>{category.emoji} {category.name}</option>)}
                        </select>
                        {getSubcategories(item.draft.category).length > 0 && <select aria-label="细分类" value={item.draft.subcategory} disabled={item.saved || saving} onChange={(event) => updateRow(item.id, (current) => ({ ...current, draft: { ...current.draft, subcategory: event.target.value, emoji: getDisplayEmoji(current.draft.category, event.target.value) } }))}>{getSubcategories(item.draft.category).map((sub) => <option key={sub.name} value={sub.name}>{sub.name}</option>)}</select>}
                        <input aria-label="商家" value={item.draft.merchant ?? ""} placeholder="商家" disabled={item.saved || saving} onChange={(event) => updateRow(item.id, (current) => ({ ...current, draft: { ...current.draft, merchant: event.target.value } }))} />
                        <select aria-label="支付账户" value={item.draft.account} disabled={item.saved || saving} onChange={(event) => updateRow(item.id, (current) => ({ ...current, draft: { ...current.draft, account: event.target.value } }))}>{accounts.map((account) => <option key={account} value={account}>{account}</option>)}</select>
                      </div>
                      <div className="yj-import-row-meta">
                        <span>{item.kind === "refund" ? "退款" : item.kind === "internal" ? "账户内部流动" : item.kind === "transfer" ? "转账" : item.kind === "unknown" ? "类型待确认" : "普通交易"}</span>
                        <span>{item.state === "success" ? "已成功" : item.state === "failed" ? "失败" : item.state === "processing" ? "处理中" : item.stateConfirmed ? "人工确认已完成" : "状态未知"}</span>
                        {item.externalId && <span>单号 {item.externalId}</span>}
                        {item.suspectedDuplicate && <em>{item.duplicateInFile ? "文件内重复" : item.alreadyImported ? "已导入账本" : "疑似重复"}</em>}
                        {item.saved && <em className="saved-label"><CheckCircle2 size={13} />已保存</em>}
                        {!item.saved && !isValidDraft(item) && <small>金额、日期或标题需要修正</small>}
                        {!item.saved && isValidDraft(item) && item.warning && <small>{item.warning}</small>}
                        {item.suspectedDuplicate && !item.alreadyImported && !item.duplicateInFile && !item.saved && (
                          <button type="button" className="yj-import-duplicate-confirm" disabled={saving || busy || offline} onClick={() => updateRow(item.id, (current) => ({ ...current, confirmedDuplicate: !current.confirmedDuplicate, selected: !current.confirmedDuplicate }))}>
                            {item.confirmedDuplicate ? "已确认这是另一笔交易" : "核对后仍导入这笔"}
                          </button>
                        )}
                        {item.state === "unknown" && !item.saved && (
                          <button type="button" className="yj-import-duplicate-confirm" disabled={saving || busy || offline} onClick={() => updateRow(item.id, (current) => ({ ...current, stateConfirmed: !current.stateConfirmed, selected: !current.stateConfirmed && current.directionKnown && !current.suspectedDuplicate }))}>
                            {item.stateConfirmed ? "撤销成功状态确认" : "已核对平台记录，确认交易成功"}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
            {report && <p className="yj-import-report" role="status">{report}</p>}
            <footer className="yj-import-footer">
              <button className="yj-secondary-action" onClick={onClose} disabled={saving}>暂不导入</button>
              <button className="yj-primary" onClick={() => void saveSelected()} disabled={!selectedRows.length || saving || busy || offline}>
                {saving ? <><RefreshCw size={15} className="yj-spin" /> 正在保存</> : `确认保存 ${selectedRows.length} 笔`}
              </button>
            </footer>
          </>
        )}
      </section>
    </div>
  );
}
