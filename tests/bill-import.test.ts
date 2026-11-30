import test from "node:test";
import assert from "node:assert/strict";
import { findExistingImport, parseBillCsv, prepareBillImport } from "../src/lib/bill-import";
import { categoryUpdate } from "../src/lib/rule-reclassification";
import type { Transaction } from "../src/types";

const wechat = [
  "微信支付账单明细",
  "交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号",
  '2026-10-02 09:32:01,商户消费,盒马,"早餐,水果",支出,35.60,微信支付,支付成功,wx-001',
  "2026-10-03 12:00:00,退款,盒马,退款到账,收入,12.00,微信零钱,退款成功,wx-002",
  "2026-10-04 13:00:00,转账,李四,转账,支出,50.00,微信支付,支付成功,wx-003",
  "2026-10-05 14:00:00,商户消费,餐馆,午饭,支出,22.00,微信支付,支付失败,wx-004",
  "2026-10-06 15:00:00,商户消费,商店,未知状态,支出,10.00,微信支付,待确认,wx-005",
  "2026-13-06 15:00:00,商户消费,商店,日期错误,支出,10.00,微信支付,支付成功,wx-006",
].join("\r\n");

test("WeChat CSV recognizes preamble, quoted fields, refunds, transfers and order states", () => {
  const parsed = parseBillCsv(wechat);
  assert.equal(parsed.platform, "wechat");
  assert.equal(parsed.rows.length, 5);
  assert.deepEqual(parsed.errors, ["第 8 行 日期无效"]);

  const [normal, refund, transfer, failed, processing] = parsed.rows;
  assert.equal(normal.draft.title, "早餐,水果");
  assert.equal(normal.draft.amount, "35.60");
  assert.equal(normal.selected, true);
  assert.equal(refund.kind, "refund");
  assert.equal(refund.draft.type, "income");
  assert.equal(refund.selected, false);
  assert.equal(transfer.kind, "transfer");
  assert.equal(transfer.selected, false);
  assert.equal(failed.state, "failed");
  assert.equal(failed.selected, false);
  assert.equal(processing.state, "unknown");
  assert.equal(processing.selected, false);
});

test("Alipay CSV accepts its transaction-created date and does not guess a blank direction", () => {
  const parsed = parseBillCsv([
    "支付宝交易记录明细",
    "交易号,商家订单号,交易创建时间,商品名称,交易对方,金额（元）,收/支,交易状态,付款方式",
    "ali-001,order-001,2026/10/07 11:20:00,午餐,餐厅,18.00,支出,交易成功,支付宝余额",
    "ali-002,order-002,2026/10/07 12:20:00,未知方向,商户,6.00,,交易成功,支付宝余额",
  ].join("\n"));
  assert.equal(parsed.platform, "alipay");
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].draft.date, "2026-10-07");
  assert.equal(parsed.rows[0].draft.account, "支付宝");
  assert.equal(parsed.rows[0].selected, true);
  assert.equal(parsed.rows[1].directionKnown, false);
  assert.equal(parsed.rows[1].selected, false);
});

test("duplicate trade numbers and matching ledger rows are flagged for review", () => {
  const duplicateCsv = [
    "交易时间,交易类型,交易对方,商品,收/支,金额(元),当前状态,交易单号",
    "2026-10-02 09:32:01,商户消费,盒马,水果,支出,35.60,支付成功,dup-01",
    "2026-10-02 09:32:01,商户消费,盒马,水果,支出,35.60,支付成功,dup-01",
  ].join("\n");
  const parsed = parseBillCsv(duplicateCsv);
  assert.equal(parsed.rows[0].selected, true);
  assert.equal(parsed.rows[1].suspectedDuplicate, true);
  assert.equal(parsed.rows[1].selected, false);

  const existing: Transaction = {
    id: "stored",
    userId: "user",
    type: "expense",
    amount: "35.60",
    category: "餐饮",
    subcategory: "正餐",
    emoji: "🍜",
    title: "水果",
    date: "2026-10-02",
    source: "manual",
    account: "微信",
    merchant: "盒马",
    detail: "",
    createdAt: "2026-10-02T10:00:00.000Z",
    updatedAt: "2026-10-02T10:00:00.000Z",
  };
  assert.equal(findExistingImport(parsed.rows[0], [existing]), true);
});

test("category-only updates cannot change amount or direction", () => {
  const patch = categoryUpdate({
    id: "transaction",
    type: "income",
    category: "收入",
    subcategory: "报销退款",
    emoji: "↩️",
  });
  assert.deepEqual(patch, { category: "收入", subcategory: "报销退款", emoji: "↩️" });
  assert.equal("type" in patch, false);
  assert.equal("amount" in patch, false);
});


test("stable import IDs identify reimports after ledger titles and categories are edited", async () => {
  const first = await prepareBillImport(parseBillCsv(wechat), "user-a");
  const retry = await prepareBillImport(parseBillCsv(wechat), "user-a");
  const otherUser = await prepareBillImport(parseBillCsv(wechat), "user-b");
  assert.deepEqual(first.rows.map((item) => item.draft.id), retry.rows.map((item) => item.draft.id));
  assert.notEqual(first.rows[0].id, retry.rows[0].id);
  assert.notEqual(first.rows[0].draft.id, otherUser.rows[0].draft.id);
  const stored: Transaction = {
    ...first.rows[0].draft,
    id: first.rows[0].draft.id!,
    userId: "user-a",
    title: "人工修改后的标题",
    category: "购物",
    subcategory: "日用家居",
    createdAt: "2026-10-02T10:00:00.000Z",
    updatedAt: "2026-10-03T10:00:00.000Z",
  };
  assert.equal(findExistingImport(retry.rows[0], [stored]), true);
  assert.equal(stored.amount, "35.60");
  assert.equal(stored.type, "expense");
  await assert.rejects(prepareBillImport(parseBillCsv(wechat), ""), /登录状态/);
});

test("payment and refund events with the same trade number keep distinct stable IDs", async () => {
  const csv = [
    "交易时间,交易类型,交易对方,商品,收/支,金额(元),当前状态,交易单号",
    "2026-10-02 09:32:01,商户消费,商户,水果,支出,35.60,支付成功,shared-01",
    "2026-10-03 09:32:01,退款,商户,水果退款,收入,12.00,退款成功,shared-01",
    "2026-10-02 09:32:01,商户消费,商户,水果,支出,35.60,支付成功,shared-01",
  ].join("\n");
  const parsed = await prepareBillImport(parseBillCsv(csv), "user-a");
  const [payment, refund, duplicate] = parsed.rows;
  assert.notEqual(payment.draft.id, refund.draft.id);
  assert.equal(refund.duplicateInFile, false);
  assert.equal(refund.selected, false);
  assert.equal(duplicate.draft.id, payment.draft.id);
  assert.notEqual(duplicate.id, payment.id);
  assert.equal(duplicate.duplicateInFile, true);
  assert.equal(duplicate.selected, false);
});

test("missing trade numbers retain full transaction time and stable occurrence IDs", async () => {
  const csv = [
    "交易时间,交易类型,交易对方,商品,收/支,金额(元),当前状态",
    "2026-10-02 09:32:01,商户消费,商户,水果,支出,35.60,支付成功",
    "2026-10-02 09:32:02,商户消费,商户,水果,支出,35.60,支付成功",
    "2026-10-02 09:32:01,商户消费,商户,水果,支出,35.60,支付成功",
  ].join("\n");
  const first = await prepareBillImport(parseBillCsv(csv), "user-a");
  const retry = await prepareBillImport(parseBillCsv(csv), "user-a");
  assert.equal(new Set(first.rows.map((item) => item.draft.id)).size, 3);
  assert.deepEqual(first.rows.map((item) => item.draft.id), retry.rows.map((item) => item.draft.id));
  assert.equal(first.rows[2].suspectedDuplicate, true);
});

test("platform trade numbers take precedence over merchant order numbers", async () => {
  const parsed = parseBillCsv([
    "支付宝交易记录明细",
    "交易号,商家订单号,交易创建时间,商品名称,交易对方,金额（元）,收/支,交易状态,付款方式",
    "platform-001,merchant-001,2026/10/07 11:20:00,午餐,餐厅,18.00,支出,交易成功,支付宝余额",
  ].join("\n"));
  assert.equal(parsed.rows[0].externalId, "platform-001");
});


test("same-day amount and direction flag edited OCR titles and merchants for review", () => {
  const candidate = parseBillCsv(wechat).rows[0];
  candidate.draft = { ...candidate.draft, amount: "18.5", title: "拿铁咖啊", merchant: "瑞幸咖啡", source: "photo" };
  const stored: Transaction = {
    ...candidate.draft,
    id: "stored-photo",
    userId: "user",
    amount: "18.50",
    title: "拿铁咖啡（已核对）",
    merchant: "人工修改后的商家",
    category: "购物",
    createdAt: "2026-10-02T10:00:00.000Z",
    updatedAt: "2026-10-03T10:00:00.000Z",
  };
  assert.equal(findExistingImport(candidate, [stored]), true);
  assert.equal(stored.title, "拿铁咖啡（已核对）");
  assert.equal(stored.amount, "18.50");
  assert.equal(stored.type, "expense");
});

test("possible import duplicates still require the same date, amount and direction", () => {
  const candidate = parseBillCsv(wechat).rows[0];
  const stored: Transaction = {
    ...candidate.draft,
    id: "different-id",
    userId: "user",
    createdAt: "2026-10-02T10:00:00.000Z",
    updatedAt: "2026-10-03T10:00:00.000Z",
  };
  assert.equal(findExistingImport(candidate, [{ ...stored, date: "2026-10-03" }]), false);
  assert.equal(findExistingImport(candidate, [{ ...stored, amount: "35.61" }]), false);
  assert.equal(findExistingImport(candidate, [{ ...stored, type: "income" }]), false);
});
