# 国补模块接口（ENDPOINTS-subsidy）

> 移植自 Artifact v26 §6（25 个动作）+ §16 `getPlatformSubsidyStats`。
> 实现：`server/src/routes/subsidy.ts`（导出 `subsidyRouter`），表见 `server/src/db/schema.ts` 的 `__TABLES_SUBSIDY__` 段。

## 挂载（由统筹在 routes.ts 接入，不要改本文件）

```ts
import { subsidyRouter } from './routes/subsidy';
router.use('/subsidy', subsidyRouter);
```

挂载后路径为 `/api/subsidy/<动作 kebab 名>`。全部接口需登录（cookie 会话）；租户取自会话（`tenant_admin` 用自身租户，`super_admin` 用已选的 view-tenant），请求体里的 `token` / `tenantId`（artifact 旧字段）**不需要传**，传了也会被忽略。`get-platform-subsidy-stats` 仅超级管理员可用。

## 通用约定

- **金额一律用元**（number，2 位小数）。规格书里标“分”的字段（`subsidy_cents` 等）在边界换算为元；响应里金额字段以 `Yuan` 结尾（如 `subsidyYuan`、`paidYuan`、`capYuan`），与规格书的 `*_cents` 字段一一对应。
- **id 一律为 uuid 字符串**（部署主键是 uuid，artifact 的整数 id 只作参考，不可直接沿用）。
- 成功返回 `res.json({...})`（无 `ok` 包裹层，与 Phase 1 路由一致）；业务错误返回 `{ error: '中文原因' }` + 4xx 状态码；`set-*` 类写操作成功返回 `{ ok: true }`。
- 日期 `YYYY-MM-DD` 用字符串；毫秒时间戳用 number。
- 多步写操作包在 `db.transaction` 里；记账走 `postFlow`（`server/src/routes/common.ts`，目前为财务模块待实现的占位——调用它在类型检查上通过，但在财务模块实现 postFlow 之前，凡触发 postFlow 的接口在运行时会返回 500「资金流水模块尚未实现」，见下文“已知限制”）。

## 接口清单（24 个：规格 25 个 − 跳过 2 个上传入口 + 全平台汇总 1 个）

### 补贴政策

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/subsidy/list-subsidy-policies` | 列出补贴政策（含停用的） | — |
| POST | `/api/subsidy/save-subsidy-policy` | 新增/编辑政策 | `name`（必填）、`mode`（`percent`\|`fixed`）、`ratePercent`（0~100）、`fixedYuan`、`capYuan`（0=不限）、`categories`（逗号分隔，空=全部）、`validFrom`、`validTo`、`perCustomerLimit`（0=不限）、`subsidyType`、`id`（有则编辑） |
| POST | `/api/subsidy/set-subsidy-policy-active` | 启用/停用政策 | `id`、`active` |
| POST | `/api/subsidy/calc-subsidy` | 按政策试算补贴 | `policyId`、`priceYuan` → 返回 `subsidyYuan`、`paidYuan`、`capped`、`capYuan` |

政策计算：`percent` 按 `price × ratePercent%`，`fixed` 按固定金额；超过 `capYuan`（>0 时）截断并置 `capped=true`。

### 国补订单

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| POST | `/api/subsidy/create-subsidy-order` | 新建国补订单（收银方式驱动） | `storeId`、`customerName`、`idCard`（必填）、`phone`、`productId`（可选）、`productName`、`imei`、`priceYuan`（>0）、`subsidyYuan`（null=按政策自动算）、`policyId`（可选）、`linkedOrderId`（关联销售订单）、`cashierMethodId`（必填，已启用）、`address`、`staffName`、`today`（`YYYY-MM-DD`，政策有效期校验用）、`note` |
| GET | `/api/subsidy/list-subsidy-orders` | 订单明细列表 | `storeId`、`status`（draft/submitted/approved/received/rejected）、`cashierType`、`settleStatus`、`declareStatus`、`attachReview`（none/pending/approved/rejected）、`fromMs`、`toMs`、`keyword`（单号/客户/电话/身份证/商品/串号）、`limit`（≤500） |
| POST | `/api/subsidy/submit-subsidy-order` | 提交（draft → submitted） | `orderId` |
| POST | `/api/subsidy/review-subsidy-order` | 审核（通过/驳回） | `orderId`、`decision`（`approve`\|`reject`）、`note`（驳回必填） |
| POST | `/api/subsidy/receive-subsidy-order` | 标记到账（核销应收 + 记「国补到账」流水） | `orderId`、`accountId`（可选） |
| POST | `/api/subsidy/set-subsidy-order-progress` | 更新结算/申报状态 | `orderId`、`settleStatus`（unsettled/settling/settled）、`declareStatus`（undeclared/declared/passed/failed） |
| GET | `/api/subsidy/get-subsidy-stats` | 国补统计 | `storeId`、`fromMs`、`toMs` → `orderCount`、`subsidyYuan`、`receivedYuan`、`pendingYuan`、`paidYuan`、各状态计数、`byStore` |

建单校验（与 artifact 一致）：未配置任何启用的国补收银方式时报错引导先去配置；规则 `snCheck` 开启时必填串号，`addressRequired` 开启时必填地址；政策须启用、在有效期内、适用商品类别、同一身份证同一政策未超限购（已驳回的不占名额）；有启用中的补贴商品配置时商品必须命中至少一条当前生效的配置；补贴 ≤ 原价，`noPremium` 开启时补贴须 > 0；客户实付 = 原价 − 补贴。

状态机（附录 B4）：`draft → submitted → approved → received`；`submitted/approved → rejected`（`rejectReason` 留痕）。审核通过时生成 `fin_bills` 应收单（往来单位「国家补贴」，`source='subsidy'`），附件一并标记通过；驳回时订单与待审附件都记驳回原因。到账时核销应收（`fin_writeoffs`）并记 `postFlow`「国补到账」，订单置 `received` 且 `settleStatus='settled'`。

### 附件（只读查询；上传入口本次不同步）

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/subsidy/list-subsidy-attachments` | 列出某订单的全部附件（含审核留痕） | `orderId`（query）→ `attachments[]`（`kind`、`fileName`、`blobKey`、`url`、`reviewStatus`、`reviewNote`） |

**被略过的上传入口**（用户 2026-12-05 已决定本次不同步）：`addSubsidyAttachment`、`deleteSubsidyAttachment` 未实现，不引用 `server/src/lib/storage.ts`（该文件已删除）。`subsidy_attachments` 表保留记录结构；`list-subsidy-attachments` 与 `review-subsidy-order` 的附件审核标记逻辑保留。`submit` / `review` 时的附件校验仍按规则执行（开启时要求至少 1 张附件且含身份证照片），附件记录需由后续批次或财务模块补齐上传入口后才能满足。

### 国补收银方式

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/subsidy/list-subsidy-cashier-methods` | 列出收银方式（含停用的） | — |
| POST | `/api/subsidy/save-subsidy-cashier-method` | 新增/编辑收银方式 | `cashierType`（必填，如 第三方支付/刷卡支付/现金）、`name`（必填）、`invoiceProfileName`、`barcodeCheck`、`id`（有则编辑） |
| POST | `/api/subsidy/set-subsidy-cashier-method-active` | 启用/停用收银方式 | `id`、`active` |

只有启用中的方式能用于新建国补订单；停用后历史订单保留快照仍可查看与流转。

### 订单规则 / 补贴商品配置 / 自动开票配置

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/subsidy/get-subsidy-rules` | 读取订单规则（未保存过返回默认值） | — |
| POST | `/api/subsidy/save-subsidy-rules` | 保存订单规则（每商户一行） | `attachCheck`、`snCheck`、`noPremium`、`addressRequired`、`priceDiffRefund`、`discountRefund`、`watermarkCamera`、`anomalyHours`（1~8760）、`attachNote`（必填） |
| GET | `/api/subsidy/list-subsidy-product-configs` | 列出补贴商品配置 | `today`（可选，用于判定生效状态 `effectStatus`：effective/not_started/expired/disabled） |
| POST | `/api/subsidy/save-subsidy-product-config` | 新增/编辑商品配置 | `name`、`region`、`validFrom`、`validTo`、`dimension`（`category`\|`sku`）、`targets`（分类名或商品 id，逗号分隔）、`id` |
| POST | `/api/subsidy/set-subsidy-product-config-active` | 启用/停用商品配置 | `id`、`active` |
| GET | `/api/subsidy/list-subsidy-auto-invoice-configs` | 列出自动开票配置 | — |
| POST | `/api/subsidy/save-subsidy-auto-invoice-config` | 新增/编辑自动开票配置 | `templateName`、`autoMode`（`auto`\|`none`）、`invoiceType`、`invoiceTemplate`、`cashierMethodId`、`productCategory`、`id` |
| POST | `/api/subsidy/delete-subsidy-auto-invoice-config` | 删除自动开票配置 | `id` |

规则默认值：全部开关开、`watermarkCamera` 关、`anomalyHours=24`、`attachNote='附件需要设备SN码+客户姓名+身份证正反面+手机号码'`。自动开票配置仅作记录，不自动对外开票。

### 全平台汇总

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/subsidy/get-platform-subsidy-stats` | 全平台国补汇总（仅超级管理员） | — → `totalCount`、`totalSubsidyYuan`、`totalReceivedYuan`、`totalPendingYuan`、`tenants[]`（每商户订单数/补贴总额/已到账/待结算） |

## 冒烟测试

前置：已登录商户会话（cookie），商户下至少有 1 个门店（`STORE_ID`）、1 个商品（`PRODUCT_ID`，如手机类）。金额均为元。

```bash
BASE=http://localhost:3001/api/subsidy
# 1. 配国补收银方式（未配置时建单应报错引导先去配置）
curl -X POST $BASE/save-subsidy-cashier-method -H 'Content-Type: application/json' \
  -d '{"cashierType":"第三方支付","name":"微信支付","invoiceProfileName":"立奇电机","barcodeCheck":false}'
# 期望：200，返回 method（含 id，记为 METHOD_ID）

# 2. 建补贴政策：9 折式改为比例 15%，单件上限 500 元
curl -X POST $BASE/save-subsidy-policy -H 'Content-Type: application/json' \
  -d '{"name":"以旧换新补贴","mode":"percent","ratePercent":15,"capYuan":500,"categories":"","validFrom":"","validTo":"","perCustomerLimit":1}'
# 期望：200，返回 policy（记为 POLICY_ID）

# 3. 试算：原价 4000 元 → 补贴 500 元（触顶），实付 3500 元
curl -X POST $BASE/calc-subsidy -H 'Content-Type: application/json' \
  -d '{"policyId":"POLICY_ID","priceYuan":4000}'
# 期望：200，{"subsidyYuan":500,"paidYuan":3500,"capped":true,"capYuan":500}

# 4. 建国补单（规则默认 snCheck/addressRequired 全开，故 imei 与 address 必填）
curl -X POST $BASE/create-subsidy-order -H 'Content-Type: application/json' \
  -d '{"storeId":"STORE_ID","customerName":"张三","idCard":"110101199001011234","phone":"13800000000","productId":"PRODUCT_ID","imei":"867900000000001","priceYuan":4000,"policyId":"POLICY_ID","cashierMethodId":"METHOD_ID","address":"深圳市宝安区","staffName":"店员A","today":"2026-12-05"}'
# 期望：200，order.status=draft，subsidyYuan=500，paidYuan=3500

# 5. 提交（附件校验默认开启、无附件时应失败；先由后续批次补上传入口，或临时关掉规则再提交）
curl -X POST $BASE/save-subsidy-rules -H 'Content-Type: application/json' \
  -d '{"attachCheck":false,"snCheck":true,"noPremium":true,"addressRequired":true,"priceDiffRefund":true,"discountRefund":true,"watermarkCamera":false,"anomalyHours":24,"attachNote":"附件需要设备SN码+客户姓名+身份证正反面+手机号码"}'
curl -X POST $BASE/submit-subsidy-order -H 'Content-Type: application/json' \
  -d '{"orderId":"ORDER_ID"}'
# 期望：200，{"ok":true}；订单变为 submitted

# 6. 审核通过 → 生成 fin_bills 应收（往来单位「国家补贴」）
curl -X POST $BASE/review-subsidy-order -H 'Content-Type: application/json' \
  -d '{"orderId":"ORDER_ID","decision":"approve","note":"资料齐全"}'
# 期望：200，{"ok":true}；订单变为 approved 且 billId 非空

# 7. 到账 → 核销应收 + 记「国补到账」流水
curl -X POST $BASE/receive-subsidy-order -H 'Content-Type: application/json' \
  -d '{"orderId":"ORDER_ID"}'
# 期望：200，{"ok":true}；订单变为 received，settleStatus=settled
# 注意：本步调 postFlow，目前占位实现会返回 500「资金流水模块尚未实现」，
#      待财务模块实现 postFlow 后重测；前 6 步不受影响。

# 8. 统计核对
curl "$BASE/get-subsidy-stats"
# 期望：orderCount=1，subsidyYuan=500，receivedYuan=500，pendingYuan=0，receivedCount=1
```

## 已知限制（须由其他模块/后续批次解决）

1. **附件上传入口未同步**（用户决定）：`addSubsidyAttachment` / `deleteSubsidyAttachment` 不存在；`attachCheck` 开启时提交/审核会因无附件而失败，冒烟测试第 5 步需先关掉该规则或等上传入口补齐。
2. **postFlow 占位**：`receive-subsidy-order` 的到账流水依赖财务模块实现 `common.ts` 的 `postFlow`；实现前该接口返回 500，但订单状态与应收核销逻辑本身已完整写在事务内。
3. **fin_bills / fin_partners / fin_writeoffs / fin_deposits 四张财务共用表由本批次先行定义**（附录 A 同构），财务模块已确认不再重复定义，直接 import 使用。
4. 响应字段名为驼峰 + `Yuan` 后缀（如 `subsidyYuan`），对应规格书的 `subsidy_cents` 等字段，值已由分换算为元。
