import test from "node:test";
import assert from "node:assert/strict";
import { classifyImportedKind } from "../src/lib/bill-import";
import { extractPhotoTransaction, normalizePhotoOcrText } from "../src/lib/photo-ocr";

const spacedPayment = `微 信 支 付
合 成 测 试 账 单 . 无 真 实 交 易
支 付 成 功
¥18.50
支 付 金 额 #18.50
收 款 方 瑞 幸 咖 啡
商 品 说 明 拿 铁 咖 啊
交 易 时 间 2026-11-18 12:34:56
支 付 方 式 微 信 零 钱
当 前 状 态 支 付 成 功
仅 用 于 本 地 OCR 开 发 与 验 证`;

test("real OCR spacing preserves payment fields and the actual recognized title", () => {
  const normalized = normalizePhotoOcrText(spacedPayment);
  const { draft, warnings } = extractPhotoTransaction(spacedPayment);
  assert.equal(draft.amount, "18.50");
  assert.equal(draft.date, "2026-11-18");
  assert.equal(draft.type, "expense");
  assert.equal(draft.account, "微信");
  assert.equal(draft.merchant, "瑞幸咖啡");
  assert.equal(draft.title, "拿铁咖啊");
  assert.equal(draft.category, "餐饮");
  assert.deepEqual(warnings, []);
  assert.equal(classifyImportedKind(normalized), "normal");
  assert.ok(normalized.includes("当前状态支付成功"));
});

test("normalization preserves line breaks, English word spaces and numeric boundaries", () => {
  const raw = "Local OCR 18.50\n交\t易 时 间 2026-11-18 12:34:56\n微\n信\n订单 123 456";
  assert.equal(normalizePhotoOcrText(raw), "Local OCR 18.50\n交易时间 2026-11-18 12:34:56\n微\n信\n订单 123 456");
});

test("a merchant not in the dictionary is extracted after Chinese spacing removes the field separator", () => {
  const { draft } = extractPhotoTransaction("微 信 支 付\n支 付 成 功\n支 付 金 额 ¥12.00\n收 款 方 晴 天 鲜 花 铺\n交 易 时 间 2026-11-18");
  assert.equal(draft.merchant, "晴天鲜花铺");
  assert.equal(draft.title, "晴天鲜花铺");
});

test("merchant order metadata and debug headings cannot become the merchant", () => {
  for (const metadata of ["商 家 订 单 号 SYNTHETIC-001", "商 家 单 号 SYNTHETIC-001", "商 家 编 号 SYNTHETIC-001", "商 家 区 域 识 别1:"]) {
    const { draft } = extractPhotoTransaction(`微 信 支 付\n支 付 成 功\n支 付 金 额 ¥12.00\n${metadata}\n商 品 说 明 生 活 用 品\n交 易 时 间 2026-11-18`);
    assert.equal(draft.merchant, "", metadata);
    assert.equal(draft.title, "生活用品", metadata);
  }
});

test("ordinary labels retain merchant English spaces and also support a colon", () => {
  const { draft } = extractPhotoTransaction("微信支付\n支付成功\n支付金额 ¥20.00\n商户名称：Manner Coffee\n交易时间 2026-11-18");
  assert.equal(draft.merchant, "Manner Coffee");
  assert.equal(draft.amount, "20.00");
});

test("spaced refund text remains a refund income for the default exclusion policy", () => {
  const raw = "支 付 宝\n退 款 成 功\n退 款 金 额 ¥19.80\n商 户 名 称 晴 天 店\n退 款 时 间 2026-11-18";
  const { draft } = extractPhotoTransaction(raw);
  assert.equal(classifyImportedKind(normalizePhotoOcrText(raw)), "refund");
  assert.equal(draft.type, "income");
  assert.equal(draft.subcategory, "报销退款");
  assert.equal(draft.account, "支付宝");
  assert.equal(draft.amount, "19.80");
});

test("spaced transfers and internal movements remain excluded kinds", () => {
  const incoming = "微 信 支 付\n收 到 转 账\n收 款 成 功\n收 款 金 额 ¥10.00\n付 款 方 合 成 用 户\n交 易 时 间 2026-11-18";
  const outgoing = "微 信 支 付\n转 账 成 功\n支 付 金 额 ¥10.00\n收 款 方 合 成 用 户\n交 易 时 间 2026-11-18";
  const internal = "微 信 支 付\n零 钱 通\n转 入 成 功\n交 易 金 额 ¥100.00\n交 易 时 间 2026-11-18";
  assert.equal(classifyImportedKind(normalizePhotoOcrText(incoming)), "transfer");
  assert.equal(extractPhotoTransaction(incoming).draft.type, "income");
  assert.equal(classifyImportedKind(normalizePhotoOcrText(outgoing)), "transfer");
  assert.equal(extractPhotoTransaction(outgoing).draft.type, "expense");
  assert.equal(classifyImportedKind(normalizePhotoOcrText(internal)), "internal");
});

for (const state of ["交 易 失 败", "支 付 失 败", "订 单 已 取 消", "退 款 处 理 中"]) {
  test(`spaced ${state} cannot pass screenshot extraction even beside a success label`, () => {
    assert.throws(() => extractPhotoTransaction(`微 信 支 付\n支 付 成 功\n${state}\n支 付 金 额 ¥18.50\n交 易 时 间 2026-11-18`), /失败、取消或处理中的交易/);
  });
}

test("normalization keeps conflicting payment amounts ambiguous", () => {
  const { draft, warnings } = extractPhotoTransaction("微 信 支 付\n支 付 成 功\n支 付 金 额 ¥20.00\n实 付 金 额 ¥19.00\n交 易 时 间 2026-11-18");
  assert.equal(draft.amount, "");
  assert.ok(warnings.some((warning) => warning.includes("多个金额")));
});

for (const state of ["Payment failed", "Transaction failed", "Cancelled", "Refund pending", "Payment status: Failed", "Status: transaction failed", "Order state: cancelled", "Refund status: processing"]) {
  test(`explicit English transaction status ${state} cannot be manually confirmed as success`, () => {
    assert.throws(() => extractPhotoTransaction(`支付宝\n支付成功\n${state}\n支付金额 ¥18.50\n交易时间 2026-11-18`), /失败、取消或处理中的交易/);
  });
}

test("English failure words in a product description do not become transaction status", () => {
  const { draft } = extractPhotoTransaction("支付宝\n支付成功\n支付金额 ¥18.50\n商品说明 Failed experiment notebook\n交易时间 2026-11-18");
  assert.equal(draft.title, "Failed experiment notebook");
  assert.equal(draft.amount, "18.50");
});

test("payment method fields never become an incoming or outgoing merchant", () => {
  const incoming = extractPhotoTransaction("支付宝\n收款成功\n收款金额 ¥10.00\n付 款 方 式 微 信 零 钱\n交易时间 2026-11-18");
  const outgoing = extractPhotoTransaction("微信支付\n支付成功\n支付金额 ¥10.00\n收 款 方 式 微 信 零 钱\n交易时间 2026-11-18");
  assert.equal(incoming.draft.type, "income");
  assert.equal(incoming.draft.merchant, "");
  assert.equal(outgoing.draft.merchant, "");
});
