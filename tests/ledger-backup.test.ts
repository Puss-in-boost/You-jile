import test from "node:test";
import assert from "node:assert/strict";
import { exportLedgerBackup, parseLedgerBackup, rebindBackupTransactions } from "../src/lib/ledger-backup";
import { draftSchema } from "../src/lib/validation";
import type { Transaction, User } from "../src/types";

const user: User = {
  id: "user-a",
  email: "jile@example.com",
  isDemo: false,
  displayName: "小寄",
  defaultAccount: "微信",
  currency: "CNY",
};

const row: Transaction = {
  id: "59c8ebfc-1462-47c3-8a17-bff76fe4bc27",
  userId: user.id,
  type: "income",
  amount: "120.00",
  category: "收入",
  subcategory: "报销退款",
  emoji: "↩️",
  title: "订单退款",
  date: "2026-10-01",
  source: "manual",
  account: "支付宝",
  merchant: "商店",
  detail: "书籍",
  createdAt: "2026-10-01T10:00:00.000Z",
  updatedAt: "2026-10-01T10:00:00.000Z",
};

test("JSON backup preserves ledger fields and category rules", async () => {
  const text = exportLedgerBackup(user, [row], [{ id: "rule-1", keyword: "商店", normalizedKeyword: "商店", category: "学习", subcategory: "图书文具" }]);
  const backup = parseLedgerBackup(text);
  assert.equal(backup.transactions.length, 1);
  assert.equal(backup.transactions[0].id, row.id);
  assert.equal(backup.transactions[0].amount, row.amount);
  assert.equal(backup.transactions[0].type, row.type);
  assert.equal(backup.transactions[0].source, row.source);
  assert.equal(backup.transactions[0].updatedAt, row.updatedAt);
  assert.equal(backup.rules[0].keyword, "商店");
  assert.equal(backup.profile.defaultAccount, "微信");

  const sameOwner = await rebindBackupTransactions(backup, user.id);
  const otherOwner = await rebindBackupTransactions(backup, "user-b");
  const retryOtherOwner = await rebindBackupTransactions(backup, "user-b");
  assert.equal(sameOwner[0].id, row.id);
  assert.notEqual(otherOwner[0].id, row.id);
  assert.equal(otherOwner[0].id, retryOtherOwner[0].id);
  assert.equal(otherOwner[0].type, row.type);
  assert.equal(otherOwner[0].amount, row.amount);
});

test("JSON backup rejects unrelated formats and invalid transaction values", () => {
  assert.throws(() => parseLedgerBackup("{}"), /备份版本或账本字段无效/);
  const text = exportLedgerBackup(user, [row], []);
  const invalid = JSON.parse(text) as { transactions: Array<Record<string, unknown>> };
  invalid.transactions[0].amount = "-120.00";
  assert.throws(() => parseLedgerBackup(JSON.stringify(invalid)), /备份版本或账本字段无效/);
});


test("JSON backup and draft validation accept database timestamp offsets without changing the instant", () => {
  const offsetRow = { ...row, createdAt: "2026-10-01T18:00:00.123456+08:00", updatedAt: "2026-10-01T10:00:01+00:00" };
  const backup = parseLedgerBackup(exportLedgerBackup(user, [offsetRow], []));
  assert.equal(backup.transactions[0].createdAt, offsetRow.createdAt);
  assert.equal(backup.transactions[0].updatedAt, offsetRow.updatedAt);
  assert.equal(draftSchema.safeParse(backup.transactions[0]).success, true);
});

test("JSON backup rejects duplicate transaction UUIDs regardless of letter case", () => {
  for (const amount of [row.amount, "999.00"]) {
    const value = JSON.parse(exportLedgerBackup(user, [row], []));
    value.transactions.push({ ...value.transactions[0], id: row.id.toUpperCase(), amount });
    assert.throws(() => parseLedgerBackup(JSON.stringify(value)), /重复账单 ID/);
  }
});

test("JSON backup rejects normalized rule collisions before any restore starts", () => {
  const value = JSON.parse(exportLedgerBackup(user, [row], []));
  value.rules = [
    { keyword: "Coffee", category: "餐饮", subcategory: "饮料" },
    { keyword: "ＣＯＦＦＥＥ", category: "购物", subcategory: "日用家居" },
  ];
  assert.throws(() => parseLedgerBackup(JSON.stringify(value)), /重复或无效的分类关键词/);
});

test("JSON backup requires transaction owner metadata to match the source owner", () => {
  const value = JSON.parse(exportLedgerBackup(user, [row], []));
  value.transactions[0].userId = "another-user";
  assert.throws(() => parseLedgerBackup(JSON.stringify(value)), /账单归属与备份账号不一致/);
  value.transactions[0].userId = user.id.toUpperCase();
  assert.throws(() => parseLedgerBackup(JSON.stringify(value)), /账单归属与备份账号不一致/);
  delete value.transactions[0].userId;
  assert.equal(parseLedgerBackup(JSON.stringify(value)).transactions.length, 1);
});

test("UUID case variations share the same restored identity for same and different owners", async () => {
  const owner = "d69b3897-9371-4b06-9d86-dbf25729fa1b";
  const backup = parseLedgerBackup(exportLedgerBackup({ ...user, id: owner.toUpperCase() }, [{ ...row, id: row.id.toUpperCase(), userId: owner }], []));
  assert.equal(backup.ownerId, owner);
  const same = await rebindBackupTransactions(backup, owner);
  assert.equal(same[0].id, row.id);
  const otherLower = await rebindBackupTransactions(backup, "another-target");
  const canonical = parseLedgerBackup(exportLedgerBackup({ ...user, id: owner }, [{ ...row, userId: owner }], []));
  const otherCanonical = await rebindBackupTransactions(canonical, "another-target");
  assert.equal(otherLower[0].id, otherCanonical[0].id);
  assert.equal("userId" in otherLower[0], false);
});

test("empty ledger backup retains rules and personal preferences", () => {
  const backup = parseLedgerBackup(exportLedgerBackup(user, [], [{ id: "rule-a", keyword: "咖啡", normalizedKeyword: "咖啡", category: "餐饮", subcategory: "饮料" }]));
  assert.equal(backup.transactions.length, 0);
  assert.equal(backup.rules.length, 1);
  assert.equal(backup.profile.displayName, user.displayName);
  assert.equal(backup.profile.defaultAccount, user.defaultAccount);
});

test("old backup categories normalize on restore without changing money or dates", () => {
  const value = JSON.parse(exportLedgerBackup(user, [
    { ...row, type: "expense", amount: "12.34", category: "餐饮", subcategory: "酒水", date: "2021-01-02" },
    { ...row, id: "733b12fe-d10a-4e1a-a71f-9a0d113f8894", type: "expense", amount: "56.78", category: "居住", subcategory: "保险保障" },
    { ...row, id: "a253eff1-57e9-4e56-ad66-693c723a1a1c", type: "expense", amount: "6.00", category: "咖啡饮品", subcategory: "咖啡饮品" },
  ], []));
  value.rules = [
    { keyword: "葡萄酒", category: "餐饮", subcategory: "酒水" },
    { keyword: "保险", category: "居住", subcategory: "保险保障" },
  ];

  const backup = parseLedgerBackup(JSON.stringify(value));
  assert.deepEqual(backup.transactions.map(({ category, subcategory, amount, date, type }) => ({
    category, subcategory, amount, date, type,
  })), [
    { category: "餐饮", subcategory: "零食饮料", amount: "12.34", date: "2021-01-02", type: "expense" },
    { category: "生活服务", subcategory: "保险保障", amount: "56.78", date: row.date, type: "expense" },
    { category: "餐饮", subcategory: "零食饮料", amount: "6.00", date: row.date, type: "expense" },
  ]);
  assert.deepEqual(backup.rules.map(({ category, subcategory }) => ({ category, subcategory })), [
    { category: "餐饮", subcategory: "零食饮料" },
    { category: "生活服务", subcategory: "保险保障" },
  ]);
});

test("old category names with an unknown subcategory remain invalid in backups", () => {
  const value = JSON.parse(exportLedgerBackup(user, [row], []));
  value.transactions[0].category = "餐饮";
  value.transactions[0].subcategory = "未知旧细类";
  assert.throws(() => parseLedgerBackup(JSON.stringify(value)), /subcategory/);
});


test("JSON backup rejects oversized owner metadata before generating rebound identifiers", () => {
  const value = JSON.parse(exportLedgerBackup(user, [], []));
  value.ownerId = "x".repeat(129);
  assert.throws(() => parseLedgerBackup(JSON.stringify(value)), /ownerId/);
});
