# 又寄了 2.0 · 发布候选

钱有去处，生活有数。当前版本以 **Supabase Auth + Supabase PostgreSQL + RLS + Realtime** 作为正式云端数据链路，前端保持旧版「又寄了」的轻量、移动优先界面。

## 已实现功能

- 邮箱注册、登录、会话保持、退出、忘记密码、登录后直接修改密码。
- 一句话记账：金额、今天/昨天/前天/上周/上个月、收入/支出、分类、细分类、支付方式识别。
- 手动新增、编辑、删除、10 秒撤销。
- 支付方式默认 **未指定**；只有明确写了微信/支付宝/现金/银行卡才自动记录。
- 一级分类 + 细分类：例如 `瑞幸 → 餐饮 / 零食饮料`，首页按一级分类统计，洞察页继续拆细分类。
- 个人分类学习规则：你手动改过的商家，下次优先按你的习惯分类。
- 账单月筛选、搜索、收入/支出筛选、分类筛选、支付账户筛选。
- 首页实时支出/收入/结余、最近账单、消费发现。
- 洞察：分类占比、细分类、月度环比、每日支出趋势。
- 微信与支付宝 CSV 批量导入，逐笔审核、分类编辑、状态筛选、疑似重复提醒和失败重试。
- 单张交易截图本地 OCR，与 CSV 共用审核和确认保存流程。首次使用需联网加载识别引擎与模型。
- 消费结构分类下钻、总览/趋势/习惯返回，以及消费日历逐日明细和按日补记。
- CSV 全量导出、带版本的 JSON 账本备份与合并恢复，包含账单、分类规则和个人偏好。
- Supabase RLS 用户隔离、Realtime 同步、多设备同账号同步。
- PWA 安装、离线提示；不会缓存私人账单，也不会在离线时假装保存成功。

## 尚未上线（界面会明确标记，不是假按钮）

- 语音识别记账
- 离线写入队列
- 预算、多币种、共享账本

这些属于后续新增功能，不影响当前版本作为日常个人账本使用。

## 当前分类口径

- 餐饮细分为 `正餐 / 零食饮料 / 食材生鲜`。
- 购物细分包含 `网购平台`，用于区分线上购买渠道与可识别的具体商品类别。
- `保险保障 / 政务服务` 归入一级分类 `生活服务`，住房相关支出留在 `居住`。
- 历史账单、分类规则、统计、明细筛选和导出会在应用读取时映射到当前分类。账单金额、日期、收支方向和数据库记录不变，也不需要执行数据库迁移。

---

## 2.0 导入与恢复口径

普通成功交易在预览中核对金额、日期、方向、商家和分类后保存。退款默认排除，明确纳入时记为收入中的报销退款，原消费保留。转账、充值、提现和账户内部流动默认排除，需人工确认其实际性质。失败、关闭、取消及处理中订单不可保存，未知状态和方向需补充确认。

带平台交易号的 CSV 使用按账号隔离的稳定 ID。重复文件及中断重试会核对已有记录，同 ID 内容冲突会提示。没有平台单号的记录和历史随机 ID 账单仍需人工核对。同日同金额同方向只作为疑似重复提醒。

截图与识别文字在当前页面内存中处理，确认保存前不写入账本。OCR 存在识别误差，保存前需要人工核对。CSV 适合阅读和分析，完整恢复请使用 JSON。JSON 备份不包含头像文件、账号密码和登录凭据。恢复合并到当前账号，跨账号恢复重新绑定记录 ID，失败后可继续重试。

## Supabase 兼容与发布

2.0 复用现有 UUID 主键和 source 枚举，CSV 使用 `manual`，OCR 使用 `photo`，本轮没有数据库结构迁移。已有项目需要先核对 1.9 的 `merchant`、`detail` 字段、profiles 主键、分类规则唯一约束及 RLS 是否已生效。生产实际状态需由项目管理员通过受控管理界面复核。

`supabase/` 下的旧升级脚本属于历史版本，其中含历史分类和规则数据更新。2.0 发布不应自动执行这些脚本。结构缺失时应先审查差异、制定独立迁移及回滚方案，获得确认后再实施。

代码从独立功能分支建立 PR，检查通过后先验收 Vercel 预览，再由维护者合并到生产分支。现有生产基线为 `9968a3af687de74d726bdb257af30d527e97297f`。应用回滚可在 Vercel 回退到发布前的成功部署，保留用户确认保存的账单。详细审查、测试边界与后续事项见 [2.0 审查与实施记录](docs/2.0-audit-and-plan.md)。

---

## 本地运行

需要 Node.js 22 LTS（Node 24 也可运行当前版本）。

1. 解压项目。
2. 在 `package.json` 同级创建 `.env.local`：

```env
NEXT_PUBLIC_SUPABASE_URL=https://你的项目.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=你的完整_publishable_key
DISABLE_DEMO=true
```

云端账本模式 **不需要 `DATABASE_URL`**。

3. 第一次安装：

```powershell
npm ci
```

4. 可选自检：

```powershell
npm run doctor
```

5. 启动：

```powershell
npm run dev
```

6. 打开：

```text
http://localhost:3000
```

以后日常启动只需要 `npm run dev`。

---

## Supabase Auth 配置

Authentication → URL Configuration 建议允许：

```text
http://localhost:3000/login
http://localhost:3000/**
```

正式部署后再加入正式域名。

Supabase 默认邮件服务有发送频率限制；正式长期使用建议配置自定义 SMTP。应用已经把常见 Supabase 英文错误转换为中文提示。

---

## 数据模型

账单：

```text
id
user_id
type
amount
category
subcategory
emoji
title
merchant
detail
transaction_date
source
account
created_at
updated_at
```

当前一级分类：

```text
餐饮 / 交通 / 娱乐 / 购物 / 居住 / 订阅服务 / 医疗 / 学习 / 旅行 / 收入 / 其他
```

餐饮细分类：

```text
正餐 / 零食饮料 / 食材生鲜
```

支付方式：

```text
未指定 / 微信 / 支付宝 / 银行卡 / 现金 / 其他
```

---

## 验证命令

安装依赖后：

```powershell
npm run doctor
npm run typecheck
npm run lint
npm run test
npm run build
```

也可以一次：

```powershell
npm run check
```

`tests/browser-smoke.ts` 是历史浏览器回归脚本，部分选择器需要按当前界面更新。本轮 UI 验收使用隔离内存合成账本，实际验证范围记录在审查文档中。

`tests/postgres-integration.ts` 为显式启用的真实 PostgreSQL 集成验证，仅接受 `TEST_DATABASE_URL`，强制限制到 `127.0.0.1:55439` 和 `youjile_test_*` 临时数据库，不读取 `DATABASE_URL` 作为回退。配合 `tests/fixtures/local-ledger.sql` 使用，仅可在隔离的合成数据库中运行。默认 `npm test` 不启动数据库或运行迁移。

---

## 部署

代码可部署到 Vercel/其他 Next.js Node 平台。Supabase 直连模式只需要在部署平台配置：

```text
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
DISABLE_DEMO=true
```

不要提交 `.env.local`、密码、secret/service_role key。

## 1.1 补旧账模式

「账单」页新增「补旧账」入口。可锁定某一天连续输入账单、前后切换日期，并支持多行批量解析/保存。该功能不需要数据库迁移。
