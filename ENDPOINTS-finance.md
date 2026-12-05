# 财务模块接口（v26 同步）

> 路由文件：`server/src/routes/finance.ts`（导出 `financeRouter`，挂载前缀由统筹决定，约定 `/api/finance/<kebab 动作名>`）。
> postFlow / ensureDefaultAccount 实现：`server/src/routes/common.ts`。
> 表结构：`server/src/db/schema.ts` 的 `__TABLES_FINANCE__` 段（另见下表说明）。

## 通用约定

- **认证**：会话 cookie（`requireAuth` 中间件已挂在 financeRouter 上）；租户取自会话
  （tenant_admin 用自身商户，super_admin 用已选商户）。请求体里的 `token`/`tenantId` 不再使用。
  `GET /api/finance/get-platform-fin-stats` 另需超级管理员（`requireSuper`）。
- **租户隔离**：所有查询过滤 `tenant_id`；引用的门店/资金账户/往来单位/单据/流水不属于本租户时返回 403。
- **金额单位**：接口出入参一律用**元**（number，2 位小数），数据库 `numeric(12,2)` 存元。
  响应字段名按规格书保留 `*_cents` 后缀，但**值是元**（即 artifact 分值 ÷100）。
  例：`total_balance_cents: 1234.56` 表示 ¥1234.56；`amount_cents: 100` 表示 ¥100。
  唯一的例外是 Phase 1 已有的 `orders.trade_in_cents`（整数分），与本模块无关。
- **id**：一律 uuid 字符串（部署主键）；响应里的 `flow_id` / `bill_id` / `deposit_id` /
  `expense_id` / `invoice_id` / `profile_id` / `subject_id` / `writeoff_id` 同样是 uuid 字符串；
  `docIds` / `items` 数组元素也是 uuid 字符串。
- **时间**：`created_at` 等出参为 ISO 字符串；`fromMs`/`toMs` 入参为毫秒时间戳；
  `due_date` / `expense_date` / `issue_date` / `month` / `today` 为 `YYYY-MM-DD` / `YYYY-MM` 字符串。
- **单据状态机**：`draft 草稿 → pending 待审核 → approved 已审核 → posted 已记账 → red 已红冲`；
  驳回回 `draft` 并留 `reject_reason`。只有 `posted` 才生成流水与凭证（`flow_ids` 记录）；
  未记账单据不产生流水与凭证。`adjust`/`hedge` 记账时冲减 `fin_bills`，`posting_json` 记录冲减明细供红冲回滚。
- **资金账户余额**：不落库，余额 = 期初 + 流水净额（查询时实时算）。
- **postFlow**：每笔资金变动写 `fin_flows` 一行 + 自动生成一张凭证（`vouchers`，凭证号 `PZ-<flowId>`）。
  借贷方向：入账借资金科目、贷对方科目；出账反之；对方科目按类别映射（附录 C），未列出的类别默认
  `6602 管理费用`；`debitSubject`/`creditSubject` 显式传入时直接用作借/贷科目代码。
  `accountId` 不传（undefined）时用商户默认资金账户（没有则自动建“现金账户”）；
  明确传 `null` 表示不指定账户（仅往来调整/往来结算等纯记账流水）。
  首次使用财务时自动带入 16 条通用科目（1001/1002/1012/1122/1405/1601/2202/2203/2241/
  6001/6301/6401/6601/6602/6603/6711）。
- **错误**：业务错误返回 HTTP 400/403 + `{ error: "中文原因" }`。

## 新增表（schema.ts）

| 表（部署名） | 列数 | 说明 |
|---|---|---|
| `fin_accounts` | 7 | 资金账户：name/kind/opening（元）/active |
| `fin_flows` | 16 | 资金流水：direction/amount（元）/category/ref_type/ref_id/ref_label/note/settled/settled_amount/settle_state/anomaly/anomaly_note |
| `fin_partners` | 11 | 往来单位（与国补模块共用，定义在 `__TABLES_SUBSIDY__` 段，本模块直接 import） |
| `fin_bills` | 13 | 应收/应付单（共用表，同上）：amount/settled_amount/due_date/source/source_id/status |
| `fin_writeoffs` | 7 | 核销记录（共用表，同上） |
| `fin_deposits` | 10 | 订金台账（共用表，同上）：customer_name/amount/status |
| `expense_categories` | 4 | 费用类别 |
| `expenses` | 11 | 费用单：category/amount/expense_date/amortize_months/status |
| `expense_budgets` | 7 | 费用预算（按类别按月）：month/budget（元） |
| `invoice_profiles` | 10 | 开票户头：tax_no/bank_name/bank_account/address/is_default |
| `invoices` | 13 | 发票：direction/invoice_no/title/amount/tax/order_id/purchase_id/status/issue_date |
| `fin_subjects` | 7 | 会计科目：code/name/parent_code/kind |
| `vouchers` | 12 | 凭证：flow_id/voucher_no/subject_code(+name)/counter_code(+name)/summary/debit/credit |
| `fin_docs` | 60 | 手工财务单据：doc_type/doc_no/status/printed/amount/fee/…/flow_ids/posting_json/审核流留痕 |
| `fin_settlements` | 10 | 到账结算明细：flow_id/amount/fee/account_id/operator_name/status |
| `fin_anomalies` | 16 | 支付异常登记：flow_id/doc_no/refund_category/amount/anomaly_note/status/处理留痕 |

共 16 张表（12 张在本模块段内定义，4 张共用表定义在国补段）。摊销无独立表：
`getAmortization` 由 `expenses.amortize_months` 实时计算，`fin_docs` 费用单摊销由其摊销字段实时计算（与 artifact 一致）。

## 接口清单（54 个：53 财务 + 1 平台汇总）

### 资金账户 / 流水

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/finance/list-fin-accounts | 列资金账户及余额（期初+流水净额）+ 全账户余额汇总 | `includeInactive`（默认 true） |
| POST | /api/finance/save-fin-account | 新增/修改资金账户（名称/类型/期初/启停） | `id?`、`name`、`kind`（现金/微信/支付宝/银行卡/会员余额/其他）、`openingYuan`、`active` |
| GET | /api/finance/list-fin-flows | 查资金流水，可按门店/账户/类别/方向/异常/待结算/时间筛选 | `storeId?`、`accountId?`、`category?`、`direction?`（in/out）、`anomalyOnly`、`pendingOnly`、`fromMs`、`toMs`、`limit`（≤1000） |
| POST | /api/finance/create-receipt | 登记收款单：关联销售订单记“销售收款”，否则“手动收款”；进账+流水+凭证 | `storeId?`、`accountId?`、`amountYuan`（>0）、`orderId?`、`settled`（默认 true）、`note` |
| POST | /api/finance/create-payment | 登记付款单：关联采购单记“采购付款”，否则“手动付款”；出账+流水+凭证 | `storeId?`、`accountId?`、`amountYuan`（>0）、`purchaseId?`、`settled`、`note` |
| POST | /api/finance/create-transfer | 内部转账：两边各记一笔流水与凭证 | `fromAccountId`、`toAccountId`（不能相同）、`amountYuan`（>0）、`note` |
| POST | /api/finance/settle-flow | 到账结算：把一笔待结算流水标记已到账 | `flowId` |
| POST | /api/finance/set-flow-anomaly | 流水标记/解除支付异常 | `flowId`、`anomaly`、`note` |
| GET | /api/finance/get-fin-stats | 收支汇总：按类别/门店汇总收入支出 + 销售订单按支付方式统计 | `storeId?`、`fromMs`、`toMs` |

### 往来单位 / 应收应付 / 核销

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/finance/list-fin-partners | 列往来单位，含各自未结应收/应付余额 | `kind?`（supplier/customer）、`includeInactive`（默认 false） |
| POST | /api/finance/save-fin-partner | 新增/修改往来单位 | `id?`、`name`、`kind`、`contact`、`phone`、`note`、`creditLimitYuan`、`creditDays`、`active` |
| GET | /api/finance/list-fin-bills | 列应收/应付单，可按类型/单位/状态筛；含账期与未结余额 | `kind?`、`partnerId?`、`status?`（open/settled/voided）、`limit`（≤500） |
| POST | /api/finance/create-fin-bill | 手工登记一笔应收/应付，可设账期到期日 | `storeId?`、`partnerId?`、`partnerName?`、`kind`、`amountYuan`（>0）、`dueDate?`、`note` |
| POST | /api/finance/void-fin-bill | 作废未结清且无核销记录的应收/应付单 | `billId` |
| POST | /api/finance/create-writeoff | 往来核销：生成核销记录+资金流水，未结余额扣减，结清自动关闭账款单 | `billId`、`amountYuan`（>0，≤未结余额）、`accountId?`、`note` |
| GET | /api/finance/list-fin-writeoffs | 列核销记录，可按账款单过滤 | `billId?`、`limit`（≤500） |

### 订金

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/finance/list-fin-deposits | 列订金台账与统计（收取中/已抵扣/已退回） | `limit`（≤500） |
| POST | /api/finance/create-deposit | 收取客户订金：登记台账 + “订金”收入流水 | `storeId?`、`customerName`、`phone?`、`amountYuan`（>0）、`accountId?`、`note` |
| POST | /api/finance/set-deposit-status | 订金处理：已抵扣，或退回（退回自动记“订金退回”流水） | `depositId`、`status`（applied/refunded） |

### 费用 / 摊销 / 预算

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/finance/list-expense-categories | 列费用类别 | — |
| POST | /api/finance/save-expense-category | 新增费用类别或改名（同步费用单类别名快照） | `id?`、`name` |
| GET | /api/finance/list-expenses | 列费用单，可按门店/类别/月份筛；含本期费用合计 | `storeId?`、`categoryId?`、`month?`（YYYY-MM）、`limit`（≤500） |
| POST | /api/finance/create-expense | 登记费用单；选了付款账户自动记“费用支出”流水；摊销月数>1 进摊销列表 | `storeId?`、`categoryId?`、`categoryName?`、`amountYuan`（>0）、`accountId?`、`expenseDate?`、`amortizeMonths`（1–60）、`note` |
| POST | /api/finance/void-expense | 作废费用单；当初从资金账户付款的自动反向冲回一笔流水 | `expenseId` |
| GET | /api/finance/get-amortization | 费用摊销列表：摊销月数>1 的费用单按月均摊，算已摊/未摊 | — |
| GET | /api/finance/list-budgets | 某月费用预算与实际支出对照（按类别：预算/实际/是否超支） | `month`（YYYY-MM，必填） |
| POST | /api/finance/save-budget | 设置某类别某月预算（同类别同月重复设置即覆盖） | `categoryId?`、`categoryName`、`month`、`budgetYuan` |

### 发票

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/finance/list-invoice-profiles | 列开票户头 | — |
| POST | /api/finance/save-invoice-profile | 新增/修改开票户头；设默认时取消其他户头默认 | `id?`、`name`、`taxNo?`、`bankName?`、`bankAccount?`、`address?`、`phone?`、`isDefault` |
| GET | /api/finance/list-invoices | 列发票：out=给客户开的票，in=供应商采购发票 | `direction`（out/in，必填）、`limit`（≤500） |
| POST | /api/finance/create-invoice | 登记发票：给客户开票（可关联销售订单）或供应商采购发票（可关联采购单） | `direction`、`invoiceNo?`、`title`、`taxNo?`、`amountYuan`（>0）、`taxYuan`、`orderId?`、`purchaseId?`、`partnerName?`、`issueDate?`、`note` |
| POST | /api/finance/set-invoice-status | 变更发票状态：开票作废、采购发票核销/取消核销 | `invoiceId`、`status`（已开票/已作废/未核销/已核销） |

### 科目 / 凭证 / 报表

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/finance/list-fin-subjects | 列会计科目；首次使用自动带入通用科目 | — |
| POST | /api/finance/save-fin-subject | 新增细分科目（挂通用科目下）或修改科目名称 | `id?`、`code`、`name`、`parentCode?`、`kind`（资产/负债/收入/成本/费用） |
| GET | /api/finance/list-vouchers | 列凭证记录（每笔收支自动生成） | `limit`（≤500） |
| GET | /api/finance/get-fin-report | 财务报表：资产负债表（时点）/现金流量表与业务利润表（期间）/其它损益明细 | `storeId?`、`fromMs`、`toMs` |
| GET | /api/finance/get-platform-fin-stats | 全平台财务汇总（仅超级管理员）：每商户资金余额/未结应收应付/本月收支 | `monthStartMs?`（默认本月 1 号 0 点） |

### 手工财务单据（审核流）

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/finance/list-fin-docs | 列手工单据，可按类型/状态/往来结算类别筛 | `docType?`（receipt/payment/transfer/adjust/expense/hedge）、`status?`（draft/pending/approved/posted/red）、`hedgeType?`、`limit`（≤500） |
| POST | /api/finance/create-fin-doc | 新建手工单据（草稿）：收款/付款/内部转账/往来调整/费用/往来结算；草稿不产生流水与凭证 | `docType`、`storeId?`、`title?`、`amountYuan`、`feeYuan`、`accountId?`、`partnerType?`、`partnerId?`、`profitLossType?`、`cashFlowItem?`、`subjectText?`、`bizType?`、`bizNo?`、`note?`、付款单对方信息（`payeeName`/`payeeBankCard`/`payeeBank`/`payNote`/`payeeMethod`/`payeeBankBranch`/`payeeAccountNo`/`payeeAccountName`）、转账（`fromAccountId`/`toAccountId`/`payAmountYuan`/`recvAmountYuan`）、调整（`category?`/`adjustType`/`debitSubject?`/`creditSubject?`）、费用（`expenseCategory?`/`amortizeType?`/`amortizeMonths`）、结算（`hedgeType`/`partnerAType`/`partnerAId`/`amountAYuan`/`partnerBType`/`partnerBId`/`amountBYuan`） |
| POST | /api/finance/submit-fin-doc | 提交审核：草稿 → 待审核 | `docId` |
| POST | /api/finance/audit-fin-doc | 审核：通过 → 已审核；驳回必填原因，退回草稿 | `docId`、`approve`、`reason?` |
| POST | /api/finance/batch-audit-fin-docs | 批量审核待审核单据（通过/驳回） | `docIds[]`（1–100）、`approve`、`reason?`（驳回必填） |
| POST | /api/finance/post-fin-doc | 记账：仅已审核可记账；生成流水与凭证，往来调整/结算冲减往来余额 | `docId` |
| POST | /api/finance/batch-post-fin-docs | 批量记账已审核单据（逐张记账，失败单列） | `docIds[]`（1–100） |
| POST | /api/finance/red-fin-doc | 红冲：仅已记账可红冲；生成反向流水，往来冲减回滚，原单标记已红冲 | `docId` |
| POST | /api/finance/set-fin-doc-printed | 标记单据打印状态 | `docId`、`printed` |
| POST | /api/finance/set-fin-doc-stop-amortize | 设置费用单是否停止摊销 | `docId`、`stop` |

### 到账结算 / 支付异常 / 账期

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/finance/list-settlements | 到账结算列表：以收款流水为数据源，逐笔给收银金额/已结/未结/手续费/结算状态与最近结算明细 | `storeId?`、`settleStatus?`（unsettled/partial/settled/none）、`limit`（≤500） |
| POST | /api/finance/settle-flow-amount | 到账结算：登记本次结算金额与手续费（手续费记“结算手续费”财务费用流水），累加已结，结清变已结 | `flowId`、`amountYuan`（>0，≤未结金额）、`feeYuan`、`accountId?`、`note?` |
| POST | /api/finance/set-flow-settle-state | 标记无需结算（none），或把已结/无需结算转回未结清（结算明细冲回、已结金额清零） | `flowId`、`mode`（none/revert） |
| GET | /api/finance/list-pay-anomalies | 支付异常列表：退款流水标记的异常 + 手动登记的异常，可按处理状态筛 | `status?`（pending/done）、`limit`（≤500） |
| POST | /api/finance/create-pay-anomaly | 手动登记支付异常 | `storeId?`、`docNo?`、`refundCategory?`（默认“退款异常”）、`amountYuan`、`refundMethod?`、`anomalyNote`（必填） |
| POST | /api/finance/handle-pay-anomaly | 处理支付异常（支持批量）：手动异常标已处理；流水异常解除标记并留处理记录 | `items[]`（每项 `{anomalyId? , flowId?}`，1–100 条）、`handleNote?` |
| GET | /api/finance/list-bill-periods | 账期列表：按往来单位汇总已用/可用/透支额度与已超期/未超期金额、账期起止与剩余天数；已超期置顶，含超期汇总 | `today`（YYYY-MM-DD，必填） |

## 移植差异说明（相对 artifact）

1. **id**：artifact 整数自增 → 部署 uuid；`flow_id` 等出参为 uuid 字符串。
2. **金额**：artifact 分（整数）→ 部署元（`numeric(12,2)`）；API 字段名保留 `*_cents` 后缀但值为元。
3. **布尔**：artifact 整数 0/1（active/settled/anomaly/printed/stop_amortize/is_default）→ 部署 boolean。
4. **时间戳**：artifact 毫秒整数（submitted_at/audited_at/posted_at/red_at/refund_at/handled_at/created_at）
   → 部署 `timestamp with time zone`，出参为 ISO 字符串。
5. **认证**：artifact 动作自带 `token`+`tenantId` 参数 → 部署走会话 cookie + 会话租户；`actorName`
   取登录账号的 `username`（部署 accounts 表无 displayName）。
6. **`listBillPeriods`**：artifact 还会读分销商表（`distributors`，结算方式+账期天数）合并账期；
   分销模块表尚未进入部署 schema，本次实现只用往来单位档案（`creditDays`/`creditLimit`），
   `category` 按往来单位 kind 取“供应商/客户”。分销模块落地后可再补分销商口径。
7. **`fin_docs` 费用单摊销**：`finDocRow` 的已摊金额按“记账后每 30 天一期”估算（与 artifact 同口径）。
8. **默认科目**：artifact 默认 14 条；部署补了附录 C 出现的 `1601 固定资产` 与 `6603 财务费用`，共 16 条，
   在 `postFlow` 与 `listFinSubjects` 首次使用时自动带入。
9. **`createTransfer` 出参**：除 artifact 的 `flow_id`（转出流水）外，多返一个 `in_flow_id`（转入流水），便于对账。

## 冒烟测试

> 前置：已登录商户管理员（会话 cookie），商户下已有门店（记下 `STORE_ID`，可选）。
> 全部金额单位为元；响应里 `*_cents` 字段的值也是元。
> 设 `B=http://localhost:3001`（按实际端口改），cookie 用 `-b cookie.txt`（登录后保存的会话）。

### 链路 1：建资金账户 → 收款单提交 → 审核 → 记账 → 查流水与凭证 → 红冲 → 余额归零

```bash
# 1. 建资金账户“现金账户”，期初 0
curl -s -b cookie.txt -X POST $B/api/finance/save-fin-account \
  -H 'Content-Type: application/json' \
  -d '{"name":"现金账户","kind":"现金","openingYuan":0,"active":true}'
# 期望：返回 { account: { id: "<ACC_ID>", name: "现金账户", kind: "现金",
#   opening_cents: 0, balance_cents: 0, active: true } }，记下 ACC_ID

# 2. 查账户余额应为 0
curl -s -b cookie.txt "$B/api/finance/list-fin-accounts"
# 期望：accounts 含该账户，balance_cents 为 0，total_balance_cents 为 0

# 3. 新建手工收款单（草稿）1000 元
curl -s -b cookie.txt -X POST $B/api/finance/create-fin-doc \
  -H 'Content-Type: application/json' \
  -d '{"docType":"receipt","title":"测试收款","amountYuan":1000,"accountId":"<ACC_ID>"}'
# 期望：返回 { doc: { doc_no: "SKD-<uuid>", status: "draft", amount_cents: 1000, ... } }，记下 DOC_ID

# 4. 草稿不产生流水：查流水应为空
curl -s -b cookie.txt "$B/api/finance/list-fin-flows?limit=10"
# 期望：flows 为 []，total_in_cents/total_out_cents 为 0

# 5. 提交审核 → 审核通过
curl -s -b cookie.txt -X POST $B/api/finance/submit-fin-doc \
  -H 'Content-Type: application/json' -d "{\"docId\":\"<DOC_ID>\"}"
# 期望：doc.status 为 "pending"
curl -s -b cookie.txt -X POST $B/api/finance/audit-fin-doc \
  -H 'Content-Type: application/json' -d "{\"docId\":\"<DOC_ID>\",\"approve\":true}"
# 期望：doc.status 为 "approved"

# 6. 记账
curl -s -b cookie.txt -X POST $B/api/finance/post-fin-doc \
  -H 'Content-Type: application/json' -d "{\"docId\":\"<DOC_ID>\"}"
# 期望：doc.status 为 "posted"

# 7. 查流水与凭证：应各有一条，金额 1000；账户余额 1000
curl -s -b cookie.txt "$B/api/finance/list-fin-flows?limit=10"
# 期望：flows[0].category 为 "手动收款"，direction 为 "in"，amount_cents 为 1000，settled 为 true
curl -s -b cookie.txt "$B/api/finance/list-vouchers?limit=10"
# 期望：vouchers[0].subject_code 为 "1001"（库存现金，借方），counter_code 为 "6301"（营业外收入），
#   debit_cents 与 credit_cents 均为 1000，summary 含“手动收款”
curl -s -b cookie.txt "$B/api/finance/list-fin-accounts"
# 期望：该账户 balance_cents 为 1000，total_balance_cents 为 1000

# 8. 红冲
curl -s -b cookie.txt -X POST $B/api/finance/red-fin-doc \
  -H 'Content-Type: application/json' -d "{\"docId\":\"<DOC_ID>\"}"
# 期望：doc.status 为 "red"

# 9. 余额归零：应多一条方向相反的“手动收款”流水，余额回到 0
curl -s -b cookie.txt "$B/api/finance/list-fin-flows?limit=10"
# 期望：flows 共 2 条（一 in 一 out，金额均为 1000），total_in_cents 与 total_out_cents 均为 1000
curl -s -b cookie.txt "$B/api/finance/list-fin-accounts"
# 期望：该账户 balance_cents 为 0，total_balance_cents 为 0
```

### 链路 2：到账结算扣手续费

```bash
# 1. 登记一笔待结算收款 500 元（settled=false，模拟收银收款）
curl -s -b cookie.txt -X POST $B/api/finance/create-receipt \
  -H 'Content-Type: application/json' \
  -d '{"accountId":"<ACC_ID>","amountYuan":500,"settled":false,"note":"测试收银"}'
# 期望：返回 { flow_id: "<FLOW_ID>" }，记下 FLOW_ID

# 2. 结算列表里该笔应为未结清
curl -s -b cookie.txt "$B/api/finance/list-settlements?settleStatus=unsettled"
# 期望：rows 中有 flow_id 为 FLOW_ID 的行，amount_cents 500，unsettled_cents 500，settle_status "unsettled"

# 3. 本次结算 300 元，手续费 5 元
curl -s -b cookie.txt -X POST $B/api/finance/settle-flow-amount \
  -H 'Content-Type: application/json' \
  -d '{"flowId":"<FLOW_ID>","amountYuan":300,"feeYuan":5,"accountId":"<ACC_ID>"}'
# 期望：{ ok: true }

# 4. 再查结算列表：已结 300、未结 200、手续费合计 5，状态 partial；流水里多一条 5 元“结算手续费”
curl -s -b cookie.txt "$B/api/finance/list-settlements?settleStatus=partial"
# 期望：该行 settled_cents 300，unsettled_cents 200，fee_total_cents 5，settle_status "partial"
curl -s -b cookie.txt "$B/api/finance/list-fin-flows?category=%E7%BB%93%E7%AE%97%E6%89%8B%E7%BB%AD%E8%B4%B9"
# 期望：有一条 direction "out"、amount_cents 5、category "结算手续费"的流水
curl -s -b cookie.txt "$B/api/finance/list-vouchers?limit=5"
# 期望：手续费凭证 counter_code 为 "6603"（财务费用）

# 5. 结算剩余 200 元（手续费 0），结清
curl -s -b cookie.txt -X POST $B/api/finance/settle-flow-amount \
  -H 'Content-Type: application/json' \
  -d '{"flowId":"<FLOW_ID>","amountYuan":200,"feeYuan":0}'
# 期望：{ ok: true }；再查 list-settlements?settleStatus=settled，该行 settle_status 为 "settled"，unsettled_cents 为 0
```

### 链路 3：账期超期提醒

```bash
# 1. 新建往来单位（客户），账期 30 天、透支额度 10000
curl -s -b cookie.txt -X POST $B/api/finance/save-fin-partner \
  -H 'Content-Type: application/json' \
  -d '{"name":"测试客户","kind":"customer","creditLimitYuan":10000,"creditDays":30}'
# 期望：返回 partner.id，记下 PARTNER_ID

# 2. 登记一笔应收 2000 元，到期日为过去日期（已超期，如 2026-11-01）
curl -s -b cookie.txt -X POST $B/api/finance/create-fin-bill \
  -H 'Content-Type: application/json' \
  -d '{"partnerId":"<PARTNER_ID>","kind":"receivable","amountYuan":2000,"dueDate":"2026-11-01"}'
# 期望：返回 { bill_id: "<BILL_ID>" }

# 3. 账期列表（today 取当天，如 2026-12-05）
curl -s -b cookie.txt "$B/api/finance/list-bill-periods?today=2026-12-05"
# 期望：rows 首行为该客户，status 为 "已超期"，overdue_cents 2000，used_cents 2000，
#   available_cents 8000，credit_limit_cents 10000；
#   overdue_partner_count 为 1，overdue_total_cents 为 2000

# 4. 核销 500 元后，未结余额 1500，超期金额同步变为 1500
curl -s -b cookie.txt -X POST $B/api/finance/create-writeoff \
  -H 'Content-Type: application/json' \
  -d '{"billId":"<BILL_ID>","amountYuan":500,"accountId":"<ACC_ID>"}'
# 期望：返回 { writeoff_id: "<uuid>", remaining_cents: 1500 }；
#   再查 list-bill-periods，该客户 overdue_cents 变为 1500
```

### 链路 4：往来结算冲减（先开先冲）

```bash
# 1. 给同一客户再登一笔应收 800 元（无到期日），再登一笔应付 1000 元
curl -s -b cookie.txt -X POST $B/api/finance/create-fin-bill \
  -H 'Content-Type: application/json' \
  -d '{"partnerId":"<PARTNER_ID>","kind":"receivable","amountYuan":800}'
curl -s -b cookie.txt -X POST $B/api/finance/create-fin-bill \
  -H 'Content-Type: application/json' \
  -d '{"partnerId":"<PARTNER_ID>","kind":"payable","amountYuan":1000}'
# 期望：各返回 bill_id

# 2. 新建往来结算单（应收冲应付）：A 边（应收）冲 800，B 边（应付）冲 800
curl -s -b cookie.txt -X POST $B/api/finance/create-fin-doc \
  -H 'Content-Type: application/json' \
  -d '{"docType":"hedge","hedgeType":"应收冲应付","partnerAType":"customer","partnerAId":"<PARTNER_ID>","amountAYuan":800,"partnerBType":"customer","partnerBId":"<PARTNER_ID>","amountBYuan":800}'
# 期望：返回 doc（draft），记下 HEDGE_DOC_ID

# 3. 提交 → 审核 → 记账
curl -s -b cookie.txt -X POST $B/api/finance/submit-fin-doc \
  -H 'Content-Type: application/json' -d "{\"docId\":\"<HEDGE_DOC_ID>\"}"
curl -s -b cookie.txt -X POST $B/api/finance/audit-fin-doc \
  -H 'Content-Type: application/json' -d "{\"docId\":\"<HEDGE_DOC_ID>\",\"approve\":true}"
curl -s -b cookie.txt -X POST $B/api/finance/post-fin-doc \
  -H 'Content-Type: application/json' -d "{\"docId\":\"<HEDGE_DOC_ID>\"}"
# 期望：doc.status 为 "posted"

# 4. 验冲减结果（先开先冲：链路 3 的应收单剩余 1500 先被冲 800，剩 700；
#    800 元应收单未动；应付单 1000 被冲 800，剩 200）
curl -s -b cookie.txt "$B/api/finance/list-fin-bills?partnerId=<PARTNER_ID>"
# 期望：应收单 2000 元那张 settled_cents 1300（500 核销 + 800 结算冲减），open_cents 700，仍 open；
#   应收单 800 元那张仍 open，settled_cents 0，open_cents 800；
#   应付单 1000 元那张 settled_cents 800，open_cents 200
curl -s -b cookie.txt "$B/api/finance/list-fin-writeoffs?limit=10"
# 期望：多出 2 条核销记录（应收 2000 元单冲 800、应付 1000 元单冲 800），note 含“往来结算冲减”

# 5. 红冲该结算单：冲减回滚
curl -s -b cookie.txt -X POST $B/api/finance/red-fin-doc \
  -H 'Content-Type: application/json' -d "{\"docId\":\"<HEDGE_DOC_ID>\"}"
# 期望：doc.status 为 "red"；再查 list-fin-bills，应收 2000 元单 settled_cents 回到 500，
#   应收 800 元单仍为 open（settled_cents 0），应付 1000 元单 settled_cents 回到 0
```

## 未实现 / 待其他模块补齐

- `listBillPeriods` 的分销商口径（结算方式+账期天数）：分销模块表未进部署 schema，暂只用往来单位档案；见“移植差异说明”第 6 条。
- `fin_amortizations`：artifact 无此表（摊销实时计算），未建表。
- 收银/采购/充值等自动流水的 `postFlow` 调用点在各业务模块（收银、采购、会员等），由各模块接入时调用
  `common.ts` 的 `postFlow`；本模块只负责财务动作本身与 `postFlow` 实现。
- 挂载：`financeRouter` 尚未挂到 `routes.ts`（由统筹做，建议 `app.use('/api/finance', financeRouter)`，
  或并入 `server/src/routes.ts` 的主 router）。
