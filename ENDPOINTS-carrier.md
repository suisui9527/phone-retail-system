# 运营商模块接口（carrier.ts）

> 金额约定（全模块统一）：接口出入参一律用**元**（number，2 位小数）。为与规格书字段名保持一致，
> 响应里仍沿用 artifact 的 `*_cents` 字段名（如 `amount_cents`、`total_amount_cents`、`fixed_cents`），
> 但其值是**元**不是分（部署 numeric(12,2) 存元；artifact 的分在边界 ÷100 换算）。
> 入参金额字段名为 `*Yuan`（如 `amountYuan`、`commissionYuan`、`priceYuan`、`ratePct` 为百分比）。
> id 一律为 **uuid 字符串**（部署主键是 uuid，不是 artifact 的自增整数）。
> 认证：全部接口需登录（session cookie）；租户取自会话（`tenant_admin` 用自身商户，
> `super_admin` 需先选定查看商户）；平台汇总接口另需 `super_admin` 角色。
> 列表默认倒序（最新在前）。新列表初始为空，不造假数据。

## 新增表（schema.ts，`__TABLES_CARRIER__` 处，共 11 张）

| 表 | 列数 | 说明 |
|---|---|---|
| `carrier_configs` | 6 | 业务配置 kind=operator/biztype，可自定义、停用 |
| `carrier_plans` | 9 | 套餐目录（price 元） |
| `carrier_channels` | 10 | 运营商渠道（结算方式、联系人） |
| `carrier_worker_nos` | 8 | 工号登记（worker_no，附录 A 漏列，以 artifact schema 为准补上） |
| `carrier_orders` | 24 | 业务单（status active/refunded、commission_paid、account_id；附录 A 漏列 status/worker_no/account_id，以 artifact 为准补上） |
| `carrier_rule_categories` | 5 | 佣金规则类别 |
| `carrier_schemes` | 9 | 佣金方案 scope=all/store/worker |
| `carrier_commission_rules` | 13 | 佣金规则：rate_bp 万分比，fixed_amount 元；scheme_id 空=通用规则 |
| `carrier_targets` | 10 | 达量任务（月度，附录 A 漏列 store_id/note，以 artifact 为准补上） |
| `carrier_rewards` | 12 | 达量奖励明细 status pending/paid |
| `carrier_plan_users` | 10 | 套餐用户（CSV 导入） |

关联列只用 uuid，不加外键（tenant_id 除外，引用 tenants.id）；金额 numeric(12,2)（元）。

## 接口清单（28 个）

### 业务配置 / 套餐 / 渠道 / 工号

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/carrier/list-carrier-configs` | 列出运营商/业务类型配置 | — |
| POST | `/api/carrier/save-carrier-config` | 新增或编辑配置（传 id 为编辑） | `kind` operator\|biztype，`name`（≤30），`active` |
| GET | `/api/carrier/list-carrier-plans` | 列出套餐目录 | — |
| POST | `/api/carrier/save-carrier-plan` | 新增或编辑套餐 | `operatorName`，`bizType`，`name`，`priceYuan`（元），`note`，`active` |
| GET | `/api/carrier/list-carrier-channels` | 列出渠道 | — |
| POST | `/api/carrier/save-carrier-channel` | 新增或编辑渠道 | `operatorName`，`name`，`contact`，`phone`，`settleMethod`，`note`，`active` |
| GET | `/api/carrier/list-carrier-worker-nos` | 列出工号登记 | — |
| POST | `/api/carrier/save-carrier-worker-no` | 新增或编辑工号 | `storeId`（可空=全店通用），`workerNo`，`staffName`，`operatorName`，`active` |

### 业务单

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| POST | `/api/carrier/create-carrier-order` | 办业务：新办卡/合约机/套餐变更/话费充值/宽带等；收款记「运营商业务收款」流水；佣金按所选方案规则自动算，也可手工覆盖；可关联会员与销售订单（合约机手机仍走销售单出库） | `storeId`，`operatorName`，`bizType`，`planId?`，`planName?`，`memberId?`（自动带出客户姓名/电话），`customerName`，`customerPhone`，`idCard`，`workerNo`，`amountYuan`，`commissionYuan?`（null=自动算），`schemeId?`，`linkedOrderId?`，`accountId?`，`note`。返回 `{order}`（含自动算出的 `commission_cents`（元）与命中的 `commission_rule_id`） |
| GET | `/api/carrier/list-carrier-orders` | 列业务单（业务明细与导出共用） | `storeId?`，`operatorName?`，`bizType?`，`status?` active\|refunded，`keyword?`（单号/姓名/电话/套餐/工号），`fromMs?`，`toMs?`，`limit?`（默认 200，≤500） |
| POST | `/api/carrier/refund-carrier-orders` | 批量退款：逐单记「运营商业务退款」冲回收款；已结算佣金同时记「运营商佣金冲回」并清掉已结算标记 | `ids[]`（1–100），`note?`。返回 `{refunded, skipped}`（已退款的单计入 skipped） |
| POST | `/api/carrier/pay-carrier-commissions` | 结算所选业务单佣金：逐单标已结算，合计记一笔「运营商佣金支出」 | `ids[]`（1–200），`accountId?`。返回 `{paid_count, total_cents}`（total 为元） |
| GET | `/api/carrier/get-carrier-stats` | 业务统计：按运营商/业务类型/门店汇总（已退款单不计） | `storeId?`，`fromMs?`，`toMs?`（缺省为本月）。返回 `total_count`、`total_amount_cents`（元）、`total_commission_cents`（元）、`refunded_count`、`by_operator`、`by_biztype`、`by_store` |

佣金自动算口径（与 artifact `matchCommission` 一致）：只取启用规则；指定方案时只用该方案的规则，
未指定方案时只用通用规则（scheme_id 为空）；空字段表示不限；匹配优先级套餐名 > 业务类型 > 运营商
（得分 4/2/1，取最高分）；percent 模式佣金 = 金额 × rate_bp / 10000（保留 2 位小数），fixed 模式取固定金额。

### 套餐用户导入

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| POST | `/api/carrier/import-carrier-plan-users` | 导入套餐用户（CSV 解析后的行）；同商户同手机号同套餐重复行跳过 | `storeId?`，`rows[]`（每行 `operatorName`/`planName`/`customerName`/`phone`/`idCard`/`note`，≤1000 行）。返回 `{ok_count, fail_count, errors[{row, message}]}`（row 为原 CSV 行号，含表头偏移） |
| GET | `/api/carrier/list-carrier-plan-users` | 列出已导入套餐用户 | `keyword?`（姓名/手机号/套餐/运营商），`limit?`（默认 200，≤500） |

### 佣金规则 / 方案 / 达量

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/carrier/list-carrier-rule-categories` | 列出佣金规则类别 | — |
| POST | `/api/carrier/save-carrier-rule-category` | 新增或编辑类别（改名同步更新规则上的类别名快照） | `id?`，`name`（≤30），`note` |
| GET | `/api/carrier/list-carrier-schemes` | 列出佣金方案 | — |
| POST | `/api/carrier/save-carrier-scheme` | 新增或编辑方案 | `id?`，`name`（≤40），`scope` all\|store\|worker，`storeId?`，`workerNo?`，`note`，`active` |
| GET | `/api/carrier/list-carrier-rules` | 列出佣金规则 | —（返回含 `rate_bp`（万分比）、`rate_pct`（百分比，换算后）与 `fixed_cents`（元）） |
| POST | `/api/carrier/save-carrier-rule` | 新增或编辑规则；比例用百分比填，服务端换算为万分比存 | `id?`，`categoryId?`，`schemeId?`，`operatorName?`，`bizType?`，`planName?`，`mode` percent\|fixed，`ratePct`（0–100），`fixedYuan`（元），`active` |
| GET | `/api/carrier/list-carrier-targets` | 列出达量任务及实时进度（按月、门店/工号汇总当月已办理业务单） | `month?`（YYYY-MM，空=全部）。返回每任务 `achieved_count`、`achieved_amount_cents`（元）、`count_pct`、`amount_pct`（封顶 100）、`reached`（单量与金额目标都达标；目标为 0 的项不计） |
| POST | `/api/carrier/save-carrier-target` | 新增或编辑达量任务 | `id?`，`month`（YYYY-MM），`storeId?`，`workerNo?`，`targetCount`，`targetAmountYuan`，`rewardYuan`，`note`（单量与金额目标至少设一个） |
| POST | `/api/carrier/generate-carrier-rewards` | 按达量任务生成奖励：已达标且尚未生成奖励的任务各生成一条待发放奖励 | `month`（YYYY-MM）。返回 `{created}`（奖励为 0 的任务不生成；同一任务不重复生成） |
| GET | `/api/carrier/list-carrier-rewards` | 列出达量奖励明细（待发放/已发放） | `limit?`（默认 100，≤300） |
| POST | `/api/carrier/pay-carrier-reward` | 发放一条达量奖励：标记已发放并记一笔「运营商达量奖励」流水 | `id`，`accountId?`。已发放的重复发放报错 |

### 多销售明细 · 运营商页签 / 平台汇总

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/carrier/get-carrier-detail-report` | 运营商业务明细（多销售明细页签） | `fromMs?`，`toMs?`，`storeId?`，`bizType?`，`planName?`（模糊），`workerNo?`（模糊），`operatorName?`，`status?` active\|refunded。返回 `{total_count, rows, note}`；note 说明业务单未登记渠道与订单来源，故不提供这两项筛选 |
| GET | `/api/carrier/get-platform-carrier-stats` | 全平台运营商汇总（仅超级管理员） | —。返回 `total_count`、`total_amount_cents`（元）、`total_commission_cents`（元）、`total_unpaid_commission_cents`（元）、`tenants[]`（每商户业务单量/金额/佣金/待结算佣金，仅计未退款单） |

## postFlow 流水类别（附录 C）

| 动作 | 类别 | 方向 |
|---|---|---|
| createCarrierOrder（金额 > 0） | 运营商业务收款 | in（对方科目 6001 主营业务收入） |
| refundCarrierOrders（逐单） | 运营商业务退款 | out（6001） |
| refundCarrierOrders（已结算佣金） | 运营商佣金冲回 | in（6602 管理费用） |
| payCarrierCommissions（合计一笔） | 运营商佣金支出 | out（6602） |
| payCarrierReward | 运营商达量奖励 | out（6602） |

多步写操作包在 `db.transaction` 里，与业务写同进同退。**当前限制：`postFlow` 在
`server/src/routes/common.ts` 里仍是占位实现（财务模块未落地），带记账的动作
（办单收款、退款、佣金结算、奖励发放）在运行时会返回 500「资金流水模块尚未实现」，
业务写操作随事务回滚，不产生半截数据；待财务模块实现 postFlow 后无需改本文件即可打通。**
`account_name` 在业务单返回里暂为空（资金账户名来自财务 `fin_accounts`，接入后补）。

## 冒烟测试

> 前置：已登录商户会话（cookie），`$TID` 为商户 id（uuid）、`$SID` 为门店 id（uuid）。
> 注意：在财务模块实现 postFlow 之前，第 3 步及第 5 步会返回 500「资金流水模块尚未实现」
> （预期内，见上节）；第 1–2、4 步不依赖 postFlow，可先跑通。postFlow 落地后重跑 3、5 步应全部通过。

```bash
# 1. 建一条 10% 比例佣金规则（新办卡，通用规则）
curl -s -X POST localhost:3001/api/carrier/save-carrier-rule \
  -H 'Content-Type: application/json' -b cookie.txt \
  -d '{"operatorName":"移动","bizType":"新办卡","mode":"percent","ratePct":10}'
# 期望：{"ok":true,"id":"<uuid>"}

# 2. 建一个达量任务（本月，目标 1 单 / 100 元，奖励 20 元）
curl -s -X POST localhost:3001/api/carrier/save-carrier-target \
  -H 'Content-Type: application/json' -b cookie.txt \
  -d '{"month":"2026-12","targetCount":1,"targetAmountYuan":100,"rewardYuan":20}'
# 期望：{"ok":true,"id":"<uuid>"}

# 3. 办一单业务：移动新办卡 200 元，不填佣金 → 自动算
curl -s -X POST localhost:3001/api/carrier/create-carrier-order \
  -H 'Content-Type: application/json' -b cookie.txt \
  -d '{"storeId":"'$SID'","operatorName":"移动","bizType":"新办卡","customerName":"测试客户","customerPhone":"13800000000","amountYuan":200}'
# 期望：order.amount_cents = 200（元），order.commission_cents = 20（元，200×10%），
#       并记一笔「运营商业务收款」200 元流水（postFlow 落地后）

# 4. 查达量进度：本月任务应为 achieved_count=1、achieved_amount_cents=200、reached=true
curl -s "localhost:3001/api/carrier/list-carrier-targets?month=2026-12" -b cookie.txt

# 5. 生成并结算：先生成奖励，再结算佣金
curl -s -X POST localhost:3001/api/carrier/generate-carrier-rewards \
  -H 'Content-Type: application/json' -b cookie.txt -d '{"month":"2026-12"}'
# 期望：{"created":1}
curl -s "localhost:3001/api/carrier/list-carrier-orders?operatorName=移动" -b cookie.txt
# 取上单 id 为 $OID 后结算：
curl -s -X POST localhost:3001/api/carrier/pay-carrier-commissions \
  -H 'Content-Type: application/json' -b cookie.txt -d '{"ids":["'$OID'"]}'
# 期望：{"paid_count":1,"total_cents":20}（元），并记一笔「运营商佣金支出」20 元流水（postFlow 落地后）；
#       再查该单 commission_paid=true
# 奖励发放：
curl -s "localhost:3001/api/carrier/list-carrier-rewards" -b cookie.txt
# 取奖励 id 为 $RID：
curl -s -X POST localhost:3001/api/carrier/pay-carrier-reward \
  -H 'Content-Type: application/json' -b cookie.txt -d '{"id":"'$RID'"}'
# 期望：{"ok":true}，并记一笔「运营商达量奖励」20 元流水（postFlow 落地后）；重复发放应报错

# 6. 退款冲回：先结算过的单再退款，应同时冲回佣金
curl -s -X POST localhost:3001/api/carrier/refund-carrier-orders \
  -H 'Content-Type: application/json' -b cookie.txt -d '{"ids":["'$OID'"],"note":"客户退办"}'
# 期望：{"refunded":1,"skipped":0}，单据 status=refunded；已结算佣金记「运营商佣金冲回」20 元，
#       commission_paid 变回 false；再次退款同一单计入 skipped
```

## 未做 / 待其他模块

- 未改 `routes.ts`（挂载由统筹做：`carrierRouter` 挂到 `/api/carrier` 前缀下；平台接口在同一 router 内，已自带 `requireAuth` 与超管校验）。
- 未建 0002 迁移，未跑 drizzle-kit generate，未推送、未上 Render。
- 佣金规则/方案/目标等保存接口返回 `{ok:true, id}`（artifact 的 okOut 只含 ok；多给 id 供前端回填）。

## 第十二批 + 第十三批 + 业务类型自定义（2026-12-06 追加）

- 同步修复：`save-carrier-rule` / `save-carrier-scheme` 新增 `scopeStoreIds`（门店 id 数组，空=全店通用）；`list-*` 返回 `scope_store_ids/names`。`matchCommission` 先按订单门店过滤范围（门店专属优先）再打分。`save-carrier-worker-no` 门店必填 + (运营商,工号) 唯一校验。`create-carrier-order` 接受 `workerId`（或按工号解析档案），自动带出归属门店，工号未登记/无归属中文拦截；方案做门店范围校验。
- 提成标准：`list-carrier-commission-standards`、`save-carrier-commission-standard`（门店范围多选 + 运营商/业务类型细分；方式 fixed_per_order/percent/tiered；生效起止月；带 id 可编辑）。
- 提成生成：`generate-carrier-commissions {month}`（当月 active 订单按门店匹配标准、按工号归人；有结算单 actual 时按 actual÷calc 折算标 basis=actual，否则 estimate；重复生成先清后建）、`list-carrier-commissions?month=`。
- 工资明细：`generate-carrier-payroll {month, storeId}`（提成+达量奖励汇总，草稿重生成保留手工项；已确认拦截）、`list-carrier-payrolls?month=`（行含 total_cents 实发）、`save-carrier-payroll-line`（基本工资/补贴/扣款）、`confirm-carrier-payroll`。
- 业务类型：`list-carrier-biztypes`（首次读取把旧写死 5 类播种为 carrier_configs kind=biztype）；增改停走已有 `save-carrier-config`（kind=biztype），改名同步规则/提成标准/套餐的 bizType 引用。
- 统计细分：`get-carrier-store-stats?month=&sort=commission|count`（逐店笔数/预估/实际/折损 + 环比 mom/同比 yoy 的 {delta,pct}，无对比数据为 null）。
- 任务看板：`get-carrier-task-board?month=`（按门店分组，实际值与达量奖励共用 targetProgress/prepaidProgress；完成率 rate_pct 不截断）。达量任务新增 operatorName 维度（迁移 0013），累计逻辑同步过滤。
- 房补门槛指标化（迁移 0015）：`save-carrier-rent-rule` 新增 `thresholdMetric`（count 月业务单量 | commission 月佣金金额 | prepaid_deduct 月预存款扣减额）+ `thresholdValue`（count 为整数单量、金额类为元）；兼容旧入参 thresholdCount。`list-carrier-rent-rules` 返回 threshold_metric / threshold_amount_cents。结算生成带出房补时按所选指标判定（commission 用当月佣金汇总 g.sum；prepaid_deduct 复用 prepaidProgress；count 为存量默认、行为不变）。存量规则 threshold_metric 默认 'count'。
- 退库/采购退货（第十四批，routes.ts）：`POST/GET /return-orders`、`/return-orders/:id/confirm|reject|cancel`（门店账号可发起/撤销本店单，确认/驳回仅管理员）；`POST/GET /purchase-returns`、`/purchase-returns/:id/confirm|cancel`（仅管理员）。stores.is_warehouse 总仓（迁移 0014），GET /stores 自动补建。
- 库存预警（第十五批，inventory-ext）：`GET /inventory/alerts?storeId=`（滞销=与库龄积压同一 computeStaleRows 计算 + 安全库存缺口；含 thresholds 与 totals）、`POST /inventory/stale-threshold {kind: global|store|product, targetId, days}`（days 空/0=清除覆盖；仅管理员）。
