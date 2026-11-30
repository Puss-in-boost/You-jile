import { accounts, getDisplayEmoji, normalizeCategoryPair } from "./categories";
import { classifyTitle } from "./parser";
import { cents } from "./dates";
import { deterministicUuid } from "./transaction-idempotency";
import type { CategoryRule, Draft, Transaction } from "@/types";

export type BillPlatform = "wechat" | "alipay";
export type ImportState = "success" | "failed" | "processing" | "unknown";
export type ImportKind = "normal" | "refund" | "transfer" | "internal" | "unknown";

export interface ImportedBill {
  id: string;
  platform: BillPlatform;
  externalId: string;
  identityKey?: string;
  alreadyImported?: boolean;
  state: ImportState;
  kind: ImportKind;
  warning: string;
  directionKnown: boolean;
  stateConfirmed: boolean;
  selected: boolean;
  suspectedDuplicate: boolean;
  duplicateInFile: boolean;
  confirmedDuplicate: boolean;
  saved: boolean;
  draft: Draft;
}

export interface BillImportResult {
  platform: BillPlatform;
  rows: ImportedBill[];
  errors: string[];
}

type ColumnMap = Record<string, string>;

function normalizeHeader(value: string) {
  return value.replace(/^\uFEFF/, "").trim().replace(/[\s\u3000]/g, "").replace(/[（）]/g, (char) => char === "（" ? "(" : ")");
}

function parseCsvRows(input: string, delimiter: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) quoted = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell);
      if (row.some((part) => part.trim())) rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  row.push(cell);
  if (row.some((part) => part.trim())) rows.push(row);
  return rows;
}

function identifyHeader(rows: string[][]) {
  for (const [index, row] of rows.slice(0, 40).entries()) {
    const headers = row.map(normalizeHeader);
    const hasDate = headers.some((header) => ["交易时间", "交易创建时间", "付款时间"].includes(header));
    const hasAmount = headers.some((header) => header.startsWith("金额"));
    const isWechat = hasDate && hasAmount && headers.includes("当前状态") &&
      (headers.includes("交易单号") || headers.includes("商品"));
    const isAlipay = hasDate && hasAmount &&
      (headers.includes("交易号") || headers.includes("交易订单号") || headers.includes("商家订单号")) &&
      (headers.includes("交易状态") || headers.includes("收/支"));
    const platform: BillPlatform | null = isWechat ? "wechat" : isAlipay ? "alipay" : null;
    if (platform) {
      const columns: ColumnMap = {};
      headers.forEach((header, column) => {
        if (header) columns[header] = String(column);
      });
      return { platform, index, columns, headers };
    }
  }
  throw new Error("无法识别文件格式。请选择微信支付或支付宝导出的原始 CSV 账单");
}

export async function readStatementFile(file: File) {
  if (file.size > 20 * 1024 * 1024) throw new Error("账单文件不能超过 20MB");
  const buffer = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buffer);
    } catch {
      throw new Error("无法解码文件，请从微信或支付宝重新导出 UTF-8 或 GB18030 编码的 CSV");
    }
  }
}

function detectDelimiter(input: string) {
  let commas = 0;
  let tabs = 0;
  let quoted = false;
  for (const char of input) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === "\n") break;
    else if (!quoted && char === ",") commas += 1;
    else if (!quoted && char === "\t") tabs += 1;
  }
  return tabs > commas ? "\t" : ",";
}

function value(row: string[], columns: ColumnMap, ...names: string[]) {
  for (const name of names) {
    const index = columns[normalizeHeader(name)];
    if (index !== undefined && row[Number(index)] !== undefined) return row[Number(index)].trim();
  }
  return "";
}

function parseDate(raw: string) {
  const value = raw.trim().replace(/[年月]/g, "-").replace(/日/g, "").replace(/\//g, "-");
  const match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?)?/);
  if (!match) return null;
  const [, year, month, day] = match;
  const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const check = new Date(`${date}T12:00:00`);
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== date) return null;
  return date;
}

function parseAmount(raw: string) {
  const normalized = raw.replace(/[￥¥,\s]/g, "").replace(/^(收入|支出)/, "").trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Math.abs(Number(normalized));
  return amount > 0 && amount <= 9999999999.99 ? amount.toFixed(2) : null;
}

function classifyState(raw: string): ImportState {
  const status = raw.trim().toLowerCase();
  if (!status || /未知/.test(status)) return "unknown";
  if (/失败|已关闭|已取消|交易关闭|支付失败|closed|cancelled|canceled|failed/.test(status)) return "failed";
  if (/处理中|等待|进行中|待付款|退款中|pending|processing/.test(status)) return "processing";
  if (/成功|完成|已支付|已收款|已退款|success|completed|paid/.test(status)) return "success";
  return "unknown";
}

export function classifyImportedKind(text: string): ImportKind {
  if (/退款|退回|退还/.test(text)) return "refund";
  if (/零钱通|余额宝|银行卡转入|银行卡转出/.test(text)) return "internal";
  if (/转账|转入|转出/.test(text)) return "transfer";
  if (/充值|提现/.test(text)) return "internal";
  return "normal";
}

function classifyDirection(raw: string, kind: ImportKind, title: string) {
  if (kind === "refund") return "income" as const;
  if (/收入|收$|^收|income|credit/i.test(raw)) return "income" as const;
  if (/支出|付$|^支|expense|debit/i.test(raw)) return "expense" as const;
  if (/退款|退回|转入|收到转账/.test(title)) return "income" as const;
  return null;
}

function accountFrom(raw: string, platform: BillPlatform): string {
  const match = accounts.find((account) => account !== "未指定" && raw.includes(account));
  return match ?? (/微信|零钱/.test(raw) ? "微信" : /支付宝|余额宝/.test(raw) ? "支付宝" : platform === "wechat" ? "微信" : "支付宝");
}

export function parseBillCsv(input: string, rules: CategoryRule[] = []): BillImportResult {
  const content = input.replace(/^\uFEFF/, "");
  const rows = parseCsvRows(content, detectDelimiter(content));
  if (rows.length > 20001) throw new Error("单个账单最多导入 20,000 行，请拆分文件后再导入");
  const { platform, index, columns } = identifyHeader(rows);
  const imported: ImportedBill[] = [];
  const errors: string[] = [];
  const seenExternal = new Set<string>();
  const seenFingerprints = new Set<string>();
  const identityOccurrences = new Map<string, number>();

  rows.slice(index + 1).forEach((row, offset) => {
    const line = index + offset + 2;
    const dateRaw = value(row, columns, "交易时间", "交易创建时间", "付款时间");
    const amountRaw = value(row, columns, "金额", "金额(元)");
    const statusRaw = value(row, columns, "当前状态", "交易状态", "状态");
    const title = value(row, columns, "商品", "商品名称", "商品说明", "交易对方", "交易类型", "备注").trim();
    const otherParty = value(row, columns, "交易对方", "商家名称", "商户", "商品名称");
    const kind = classifyImportedKind(`${title} ${otherParty} ${value(row, columns, "交易类型", "交易分类")}`);
    const state = classifyState(statusRaw);
    const date = parseDate(dateRaw);
    const amount = parseAmount(amountRaw);
    if (!date || !amount || !title) {
      errors.push(`第 ${line} 行 ${!date ? "日期无效" : !amount ? "金额无效" : "缺少交易说明"}`);
      return;
    }

    const direction = classifyDirection(value(row, columns, "收/支", "收支", "收入/支出"), kind, `${title} ${otherParty}`);
    const classified = classifyTitle(title, rules);
    const pair = kind === "refund"
      ? normalizeCategoryPair("收入", "报销退款")
      : direction === "income"
        ? normalizeCategoryPair("收入", "")
        : normalizeCategoryPair(classified.category, classified.subcategory);
    const externalId = value(row, columns, "交易单号", "交易号", "交易订单号", "商家订单号");
    const account = accountFrom(value(row, columns, "支付方式", "收/付款方式", "付款方式", "支付账户"), platform);
    const fingerprint = [date, amount, direction ?? "unknown", title, otherParty].join("|").toLocaleLowerCase();
    const externalKey = JSON.stringify([platform, externalId, kind]);
    const rawIdentity = JSON.stringify([platform, dateRaw.replace(/\//g, "-").replace(/[T\s]+/g, " ").trim(), amount, direction, title, otherParty, kind, account]);
    const occurrence = identityOccurrences.get(rawIdentity) ?? 0;
    identityOccurrences.set(rawIdentity, occurrence + 1);
    const identityKey = externalId ? externalKey : JSON.stringify([rawIdentity, occurrence]);
    const exactDuplicate = externalId ? seenExternal.has(externalKey) : false;
    const suspectedDuplicate = exactDuplicate || seenFingerprints.has(fingerprint);
    if (externalId) seenExternal.add(externalKey);
    seenFingerprints.add(fingerprint);

    const unsafeKind = kind !== "normal";
    const draft: Draft = {
      id: globalThis.crypto.randomUUID(),
      type: direction ?? "expense",
      amount,
      category: pair.category,
      subcategory: pair.subcategory,
      emoji: getDisplayEmoji(pair.category, pair.subcategory),
      merchant: otherParty,
      detail: "",
      title,
      date,
      source: "manual",
      account,
    };
    imported.push({
      id: draft.id!,
      platform,
      externalId,
      identityKey,
      state,
      kind,
      warning: exactDuplicate ? "交易单号在文件中重复，只保留首次记录" : !direction ? "收支方向不明确，请手动选择" : state !== "success" ? "订单未明确成功，默认排除" : unsafeKind ? "退款或资金转移默认排除" : "",
      directionKnown: Boolean(direction),
      stateConfirmed: false,
      selected: state === "success" && !unsafeKind && Boolean(direction) && !exactDuplicate,
      suspectedDuplicate,
      duplicateInFile: exactDuplicate,
      confirmedDuplicate: false,
      saved: false,
      draft,
    });
  });

  return { platform, rows: imported, errors };
}

export function importCandidateFingerprint(candidate: ImportedBill) {
  return candidate.identityKey ?? JSON.stringify([
    candidate.platform, candidate.externalId, candidate.kind,
    candidate.draft.date, candidate.draft.amount, candidate.draft.type,
    candidate.draft.title, candidate.draft.merchant ?? "",
  ]);
}

export async function prepareBillImport(result: BillImportResult, userId: string): Promise<BillImportResult> {
  if (!userId) throw new Error("请先确认登录状态，再导入账单");
  return {
    ...result,
    rows: await Promise.all(result.rows.map(async (item) => ({
      ...item,
      draft: {
        ...item.draft,
        id: await deterministicUuid(JSON.stringify(["youjile:csv:v1", userId, importCandidateFingerprint(item)])),
      },
    }))),
  };
}

export function findExistingImport(candidate: ImportedBill, rows: Transaction[]) {
  return rows.some((row) => {
    return row.id === candidate.draft.id || (
      row.date === candidate.draft.date &&
      cents(row.amount) === cents(candidate.draft.amount) &&
      row.type === candidate.draft.type
    );
  });
}
