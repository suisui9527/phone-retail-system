# 手机零售销售系统 — Artifact v26 移植规格书

> 来源：artifact `shou-ji-ling-shou-xiao-shou-xi-tong` v26 服务端源码只读提取。
> 提取方法说明：本子代理无 `artifact.list_actions` 工具可用（命名空间仅含 restore/share/unshare），
> 因此直接只读解析本地与 v26 完全一致的源码树 `~/workspace/ts-spaces/shou-ji-ling-shou-xiao-shou-xi-tong/`
> （已与 `~/workspace/space-versions/shou-ji-ling-shou-xiao-shou-xi-tong/v26/tree/` 逐文件 diff，比对一致），
> 动作规格来自 `server/src/actions.ts` 的 `defineAction({ description, request, response, handler })`，
> 表结构来自 `server/src/schema.ts`（Drizzle/SQLite），唯一索引来自 `drizzle/*.sql` 迁移。
> 未调用 `artifact.invoke_action`，未改 artifact、未改部署代码、未做任何推送。
> 业务规则文字另参考同目录 `DATA-PLAN.md`（各期模块说明），与源码冲突时以源码为准。

- **动作总数：410 个**（无重名）；**表总数：136 张**；总列数：1284。
- **金额单位（重要换算）**：artifact **存储层**金额一律以**整数分**存储（DB 列名多以 `_cents` 结尾）；
  但**请求层**多数金额字段以 **元** 传入（字段名以 `*Yuan` 结尾，如 `amountYuan`、`priceYuan`），服务端 ×100 转分入库；
  少数请求字段直接用分（以 `*Cents` 结尾，如 checkout 的 `discountCents`、`priceCents`）。规格书每个金额字段后都标注了单位。
  部署代码 `~/workspace/phone-retail-deploy/server/src/db/schema.ts` 用 `numeric(12,2)` 元。
  移植换算：存储层 分 ÷ 100 = 元；请求层 `*Yuan` 可直接用元，`*Cents` 需 ÷100。
- **多租户隔离**：除平台超级管理员动作外，全部业务动作请求体含 `token`（登录会话）+ `tenantId`，
  服务端逐动作校验租户归属，跨租户访问直接报错；`tenantId` 绝不可信任客户端传入的其它值。
- **时间**：时间戳为毫秒整数（`timestamp_ms`）；日期分桶/有效期按查看者本地时区判定，客户端传 `tzOffsetMinutes`。
- **软删除/状态**：多数字典与单据用 `active`/`status` 控制，删除多为状态置 `deleted`/`voided` 而非物理删除。
- **不确定标记**：标注“（推断）”的为从字段名/注释/相邻代码推断、未在源码中逐行核实的口径。

## 目录
- 1. [基础](#1-基础动作)（27 个动作）
- 2. [财务](#2-财务动作)（53 个动作）
- 3. [回收](#3-回收动作)（25 个动作）
- 4. [运营商](#4-运营商动作)（27 个动作）
- 5. [报表](#5-报表动作)（20 个动作）
- 6. [国补](#6-国补动作)（25 个动作）
- 7. [分销](#7-分销动作)（21 个动作）
- 8. [营销](#8-营销动作)（33 个动作）
- 9. [运营](#9-运营动作)（48 个动作）
- 10. [资产](#10-资产动作)（19 个动作）
- 11. [售后](#11-售后动作)（35 个动作）
- 12. [采购优化](#12-采购优化动作)（23 个动作）
- 13. [库存优化](#13-库存优化动作)（18 个动作）
- 14. [会员优化](#14-会员优化动作)（21 个动作）
- 15. [收银店员](#15-收银店员动作)（4 个动作）
- 16. [平台汇总](#16-平台汇总动作)（11 个动作）
- 附录 A：合并表清单（136 张）
- 附录 B：状态机总汇
- 附录 C：postFlow 资金流水与凭证科目映射
- 附录 D：考核毛利口径
- 附录 E：文件上传类动作
- 附录 F：规格疑点与缺口

## 1. 基础动作（27 个）

平台/租户/门店/员工账号、商品、库存、采购入库、订单、会员、导入、仪表盘。对应部署代码 Phase 1 已有的 14 张表与 37 个接口的超集。

### listTenants

列出全部商户（租户）。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
- 响应顶层字段：`tenants`

### createTenant

开通一个新商户（租户），同时建第一家门店、管理员档案和商户登录账号。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
  - `name`: string，必填，min=1、max=60、trim
  - `contact`: string，必填，max=30、trim，默认 ""
  - `phone`: string，必填，max=20、trim，默认 ""
  - `firstStoreName`: string，必填，min=1、max=60、trim
  - `adminName`: string，必填，min=1、max=30、trim
  - `adminUsername`: string，必填，min=3、max=30、trim
  - `adminPassword`: string，必填，min=6、max=64
- 响应顶层字段：`tenant`、`store_id`、`admin_username`

### getTenantData

读取某商户的门店与员工列表。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`stores`、`staff`

### createStore

为商户新增一家门店（大区/小区归属可选，供报表按大区/小区维度分组）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `name`: string，必填，min=1、max=60、trim
  - `address`: string，必填，max=120、trim，默认 ""
  - `phone`: string，必填，max=20、trim，默认 ""
  - `region`: string，必填，max=40、trim，默认 ""
  - `subRegion`: string，必填，max=40、trim，默认 ""
- 响应顶层字段：`store`

### updateStore

修改门店信息或启用/停用门店（含大区/小区归属）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `name`: string，必填，min=1、max=60、trim
  - `address`: string，必填，max=120、trim，默认 ""
  - `phone`: string，必填，max=20、trim，默认 ""
  - `region`: string，必填，max=40、trim，默认 ""
  - `subRegion`: string，必填，max=40、trim，默认 ""
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listProducts

列出商户的商品目录，可按名称/条码/品牌搜索。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `search`: string，必填，max=60、trim，默认 ""
  - `includeInactive`: boolean，必填，默认 false
- 响应顶层字段：`products`

### saveProduct

新增商品，或修改已有商品（传 id 即为修改）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=80、trim
  - `barcode`: string，必填，max=40、trim，默认 ""
  - `brand`: string，必填，max=40、trim，默认 ""
  - `category`: string，必填，max=30、trim，默认 "手机"
  - `spec`: string，必填，max=60、trim，默认 ""
  - `costYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `priceYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `serialTracked`: boolean，必填，默认 false
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`product`

### listStoreStock

列出某门店全部商品的当前库存（含库存为 0 的商品）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
- 响应顶层字段：`items`

### purchaseIn

采购入库：按入库单给某门店增加库存，串号商品逐台登记 IMEI，并记库存流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `supplier`: string，必填，max=60、trim，默认 ""
  - `note`: string，必填，max=120、trim，默认 ""
  - `partnerId`: number，必填/可null，int、>0，默认 null
  - `paidYuan`: number，必填/可null，min=0、max=100000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `payAccountId`: number，必填/可null，int、>0，默认 null
  - `dueDate`: string，必填，max=10、trim，默认 ""
  - `items`: array<object{productId, qty, costYuan, imeis}>，必填，int、>0、min=1、max=100000、trim，默认 []
- 响应顶层字段：`purchase_id`、`total_cost_cents`
- 触发 postFlow 资金流水类别：`采购付款`（见附录 C 科目映射）

### adjustStock

盘点调整：把某门店某商品库存直接改成盘点数，差额记入流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `productId`: number，必填，int、>0
  - `newQty`: number，必填，int、min=0、max=1000000
  - `note`: string，必填，max=120、trim，默认 "盘点调整"
- 响应顶层字段：`（非内联 object，见源码）`

### transferStock

门店间调拨：把某商品库存从一家门店调到另一家（串号商品按串号调拨）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `fromStoreId`: number，必填，int、>0
  - `toStoreId`: number，必填，int、>0
  - `productId`: number，必填，int、>0
  - `qty`: number，必填，int、min=1、max=100000
  - `imeis`: array<string>，必填，min=1、max=30、trim，默认 []
- 响应顶层字段：`（非内联 object，见源码）`

### listMovements

查询库存流水台账（可按门店过滤）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 60
- 响应顶层字段：`movements`

### listMembers

列出商户会员，可按姓名/手机号搜索。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `search`: string，必填，max=60、trim，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`members`

### findMemberByPhone

按手机号精确查找会员（开单时挂会员用）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `phone`: string，必填，min=1、max=20、trim
- 响应顶层字段：`member`

### saveMember

新增会员，或修改已有会员（传 id 即为修改）。手机号在同一商户内不能重复。新增会员时自动发放新人礼；填了推荐人手机号且命中好朋友计划时，双方自动得奖励并记推荐记录。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=30、trim
  - `phone`: string，必填，min=1、max=20、trim
  - `level`: string，必填，max=20、trim，默认 "普通会员"
  - `gender`: string，必填，max=4、trim，默认 ""
  - `birthday`: string，必填，max=10、trim，默认 ""
  - `source`: string，必填，max=30、trim，默认 ""
  - `address`: string，必填，max=200、trim，默认 ""
  - `tags`: string，必填，max=200、trim，默认 ""
  - `referrerPhone`: string，必填，max=20、trim，默认 ""
- 响应顶层字段：`member`、`reward_notes`

### rechargeMember

会员储值充值：给会员余额增加一笔金额。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `memberId`: number，必填，int、>0
  - `amountYuan`: number，必填，>0、max=1000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
- 响应顶层字段：`member`
- 触发 postFlow 资金流水类别：`会员充值`（见附录 C 科目映射）

### listOrders

列出销售单（可按门店、店员过滤），含订单行与订单上的店员姓名/工号快照。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `staffId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 50
- 响应顶层字段：`orders`

### voidOrder

作废销售单：库存与串号退回，会员积分、余额、累计消费一并冲回。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`退款`（见附录 C 科目映射）

### getDashboard

经营概览：今日销售额与单量、库存总值、会员数、低库存商品。dayStartMs 为查看者本地今日零点时间戳。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `dayStartMs`: number，必填，int、>=0
- 响应顶层字段：`today_sales_cents`、`today_orders`、`month_sales_cents`、`member_count`、`product_count`、`stock_units`、`stock_value_cents`、`low_stock`

### importData

批量导入现成数据：商品目录、会员名单或某门店期初库存（库存按条码或名称匹配已有商品）。逐行校验，返回成功/失败明细。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `kind`: enum[products|members|stock]，必填
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `rows`: array<record>，必填，min=1、max=2000
- 响应顶层字段：`ok_count`、`fail_count`、`errors`

### getAuthState

查询平台是否已初始化超级管理员账号（首次打开时决定显示初始化还是登录）。

- 请求字段：无（空请求体）。
- 响应顶层字段：`initialized`

### setupSuperAdmin

首次初始化：创建平台超级管理员账号并直接登录。已有超级管理员时拒绝。

- 请求字段：
  - `username`: string，必填，min=3、max=30、trim
  - `password`: string，必填，min=6、max=64
  - `displayName`: string，必填，max=30、trim，默认 ""
- 响应顶层字段：`token`、`account`

### login

账号密码登录：超级管理员进平台管理，商户管理员进自己商户。返回会话 token。

- 请求字段：
  - `username`: string，必填，min=1、max=30、trim
  - `password`: string，必填，min=1、max=64
- 响应顶层字段：`token`、`account`

### logout

退出登录：销毁当前会话 token。

- 请求字段：
  - `token`: string，必填，max=200
- 响应顶层字段：`（非内联 object，见源码）`

### getSession

用会话 token 换取当前登录账号信息；token 无效或过期时 account 为 null（不报错）。

- 请求字段：
  - `token`: string，必填，max=200
- 响应顶层字段：`account`

### changePassword

修改当前登录账号的密码（超级管理员与商户管理员都可用）。

- 请求字段：
  - `token`: string，必填，min=1
  - `oldPassword`: string，必填，min=1、max=64
  - `newPassword`: string，必填，min=6、max=64
- 响应顶层字段：`（非内联 object，见源码）`

### setTenantAdmin

为某商户设置或重置其管理员登录账号与密码。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `username`: string，必填，min=3、max=30、trim
  - `password`: string，必填，min=6、max=64
- 响应顶层字段：`ok`、`username`

## 2. 财务动作（53 个）

资金账户、资金流水、往来单位、应收应付、核销、订金台账、费用、发票、会计科目、凭证、手工单据审核流、到账结算、支付异常、账期。

### listFinAccounts

列出商户的资金账户及当前余额（期初+流水净额），并给全账户余额汇总。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`accounts`、`total_balance_cents`

### saveFinAccount

新增资金账户，或修改已有账户（名称/类型/期初/启停）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `kind`: enum[现金|微信|支付宝|银行卡|会员余额|其他]，必填
  - `openingYuan`: number，必填，max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`account`

### listFinFlows

查询资金流水/收支明细，可按门店、账户、类别、方向、异常、时间范围筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `category`: string，必填，max=20、trim，默认 ""
  - `direction`: enum[in|out]，必填，默认 ""
  - `anomalyOnly`: boolean，必填，默认 false
  - `pendingOnly`: boolean，必填，默认 false
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `limit`: number，必填，int、>0、max=1000，默认 200
- 响应顶层字段：`flows`、`total_in_cents`、`total_out_cents`

### createReceipt

登记收款单：可关联一张销售订单（记销售收款），或手动收款。资金进所选账户并生成流水与凭证。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `orderId`: number，必填/可null，int、>0，默认 null
  - `settled`: boolean，必填，默认 true
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`flow_id`

### createPayment

登记付款单：可关联一张采购单（记采购付款），或手动付款。资金出所选账户并生成流水与凭证。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `purchaseId`: number，必填/可null，int、>0，默认 null
  - `settled`: boolean，必填，默认 true
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`flow_id`

### createTransfer

内部转账单：资金从一个账户转到另一个账户，两边各记一笔流水与凭证。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `fromAccountId`: number，必填，int、>0
  - `toAccountId`: number，必填，int、>0
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`flow_id`
- 触发 postFlow 资金流水类别：`内部转账`（见附录 C 科目映射）

### settleFlow

到账结算：把一笔待结算流水标记为已到账。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `flowId`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### setFlowAnomaly

把一笔流水标记为支付异常待处理，或处理完成解除标记。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `flowId`: number，必填，int、>0
  - `anomaly`: boolean，必填
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### getFinStats

收支汇总：按类别、按门店汇总指定时间段的收入/支出，并给销售订单按支付方式的统计（其它收银方式统计）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
- 响应顶层字段：`total_in_cents`、`total_out_cents`、`by_category`、`by_store`、`pay_methods`

### listFinPartners

列出往来单位（供应商/客户），含各自未结应收、应付余额。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `kind`: enum[supplier|customer]，必填，默认 ""
  - `includeInactive`: boolean，必填，默认 false
- 响应顶层字段：`partners`

### saveFinPartner

新增往来单位，或修改已有往来单位。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `kind`: enum[supplier|customer]，必填
  - `contact`: string，必填，max=30、trim，默认 ""
  - `phone`: string，必填，max=20、trim，默认 ""
  - `note`: string，必填，max=120、trim，默认 ""
  - `creditLimitYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `creditDays`: number，必填，int、min=0、max=3650，默认 0
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`partner`

### listFinBills

列出应收/应付单（往来账款），可按类型、往来单位、状态筛选；含账期与未结余额。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `kind`: enum[payable|receivable]，必填，默认 ""
  - `partnerId`: number，必填/可null，int、>0，默认 null
  - `status`: enum[open|settled|voided]，必填，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`bills`、`open_payable_cents`、`open_receivable_cents`

### createFinBill

手工登记一笔应收或应付（往来账款），可设账期到期日。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `partnerId`: number，必填/可null，int、>0，默认 null
  - `partnerName`: string，必填，max=60、trim，默认 ""
  - `kind`: enum[payable|receivable]，必填
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `dueDate`: string，必填，max=10、trim，默认 ""
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`bill_id`

### voidFinBill

作废一笔未结清的应收/应付单（已核销的部分不能作废）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `billId`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### createWriteoff

往来核销：对一笔应收/应付单登记结算，生成核销记录与资金流水，未结余额自动扣减，结清后自动关闭账款单。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `billId`: number，必填，int、>0
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`writeoff_id`、`remaining_cents`

### listFinWriteoffs

列出核销记录（往来结算单据），可按账款单过滤。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `billId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=500，默认 100
- 响应顶层字段：`writeoffs`

### listFinDeposits

列出订金台账与订金统计（收取中/已抵扣/已退回）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`deposits`、`held_cents`、`applied_cents`、`refunded_cents`、`held_count`

### createDeposit

收取客户订金：登记订金台账并记一笔订金收入流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `customerName`: string，必填，min=1、max=30、trim
  - `phone`: string，必填，max=20、trim，默认 ""
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`deposit_id`
- 触发 postFlow 资金流水类别：`订金`（见附录 C 科目映射）

### setDepositStatus

订金处理：标记已抵扣，或退回订金（退回自动记一笔订金退回流水）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `depositId`: number，必填，int、>0
  - `status`: enum[applied|refunded]，必填
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`订金退回`（见附录 C 科目映射）

### listExpenseCategories

列出费用类别（可自定义）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`categories`

### saveExpenseCategory

新增费用类别，或改名。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=30、trim
- 响应顶层字段：`category`

### listExpenses

列出费用单，可按门店、类别、月份筛选；含本期费用合计。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `categoryId`: number，必填/可null，int、>0，默认 null
  - `month`: string，必填，max=7、trim，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`expenses`、`total_cents`

### createExpense

登记费用单：关联门店与费用类别；选了付款账户时自动记一笔费用支出流水。摊销月数大于 1 时进入摊销列表。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `categoryId`: number，必填/可null，int、>0，默认 null
  - `categoryName`: string，必填，max=30、trim，默认 ""
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `expenseDate`: string，必填，max=10、trim，默认 ""
  - `amortizeMonths`: number，必填，int、min=1、max=60，默认 1
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`expense_id`
- 触发 postFlow 资金流水类别：`费用支出`（见附录 C 科目映射）

### voidExpense

作废费用单：若当初从资金账户付款，自动反向冲回一笔流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `expenseId`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`费用支出`（见附录 C 科目映射）

### getAmortization

费用摊销列表：摊销月数大于 1 的费用单，按月均摊，算已摊/未摊金额。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`items`

### listBudgets

某月费用预算与实际支出对照：按类别给预算、实际、是否超支。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `month`: string，必填，min=7、max=7、trim
- 响应顶层字段：`rows`、`total_budget_cents`、`total_actual_cents`

### saveBudget

设置某类别某月的费用预算（同类别同月重复设置即覆盖）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `categoryId`: number，必填/可null，int、>0，默认 null
  - `categoryName`: string，必填，min=1、max=30、trim
  - `month`: string，必填，min=7、max=7、trim
  - `budgetYuan`: number，必填，min=0、max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
- 响应顶层字段：`（非内联 object，见源码）`

### listInvoiceProfiles

列出开票户头（我方开票信息）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`profiles`

### saveInvoiceProfile

新增开票户头，或修改已有户头。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=80、trim
  - `taxNo`: string，必填，max=30、trim，默认 ""
  - `bankName`: string，必填，max=60、trim，默认 ""
  - `bankAccount`: string，必填，max=40、trim，默认 ""
  - `address`: string，必填，max=120、trim，默认 ""
  - `phone`: string，必填，max=20、trim，默认 ""
  - `isDefault`: boolean，必填，默认 false
- 响应顶层字段：`profile_id`

### listInvoices

列出发票：direction=out 为给客户开的票，in 为供应商采购发票（含核销状态）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `direction`: enum[out|in]，必填
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`invoices`、`total_amount_cents`

### createInvoice

登记一张发票：给客户开票（可关联销售订单）或登记供应商采购发票（可关联采购单）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `direction`: enum[out|in]，必填
  - `invoiceNo`: string，必填，max=40、trim，默认 ""
  - `title`: string，必填，min=1、max=80、trim
  - `taxNo`: string，必填，max=30、trim，默认 ""
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `taxYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `orderId`: number，必填/可null，int、>0，默认 null
  - `purchaseId`: number，必填/可null，int、>0，默认 null
  - `partnerName`: string，必填，max=60、trim，默认 ""
  - `issueDate`: string，必填，max=10、trim，默认 ""
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`invoice_id`

### setInvoiceStatus

变更发票状态：开票作废、采购发票核销/取消核销。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `invoiceId`: number，必填，int、>0
  - `status`: enum[已开票|已作废|未核销|已核销]，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listFinSubjects

列出会计科目；商户首次使用时自动带入一套通用科目，可再加细分科目。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`subjects`

### saveFinSubject

新增细分科目（挂在某个通用科目下），或修改科目名称。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `code`: string，必填，min=1、max=20、trim
  - `name`: string，必填，min=1、max=40、trim
  - `parentCode`: string，必填，max=20、trim，默认 ""
  - `kind`: enum[资产|负债|收入|成本|费用]，必填
- 响应顶层字段：`subject_id`

### listVouchers

列出凭证记录（每笔收支自动生成），可查看借贷科目与摘要。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=500，默认 100
- 响应顶层字段：`vouchers`

### getFinReport

财务报表：资产负债表（时点）、现金流量表与业务利润表（期间）、其它损益明细。数字全部由订单/采购/流水/费用实时汇总。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0
  - `toMs`: number，必填，int、>=0
- 响应顶层字段：`balance_sheet`、`cashflow`、`profit`、`other_items`

### listFinDocs

列出手工财务单据（收款单/付款单/内部转账单/往来调整单/费用单/往来结算单），可按类型、状态、往来结算类别筛选。未记账单据不产生资金流水与凭证。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docType`: enum[receipt|payment|transfer|adjust|expense|hedge]，必填，默认 ""
  - `status`: enum[draft|pending|approved|posted|red]，必填，默认 ""
  - `hedgeType`: string，必填，max=20、trim，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`docs`

### createFinDoc

新建手工财务单据（草稿）：收款单/付款单/内部转账单/往来调整单/费用单/往来结算单。草稿不产生流水与凭证，提交审核→审核→记账后才记账。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docType`: enum[receipt|payment|transfer|adjust|expense|hedge]，必填
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `title`: string，必填，max=80、trim，默认 ""
  - `amountYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `feeYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `partnerType`: string，必填，max=20、trim，默认 ""
  - `partnerId`: number，必填/可null，int、>0，默认 null
  - `profitLossType`: string，必填，max=30、trim，默认 ""
  - `cashFlowItem`: string，必填，max=40、trim，默认 ""
  - `subjectText`: string，必填，max=60、trim，默认 ""
  - `bizType`: string，必填，max=30、trim，默认 ""
  - `bizNo`: string，必填，max=40、trim，默认 ""
  - `note`: string，必填，max=200、trim，默认 ""
  - `payeeName`: string，必填，max=40、trim，默认 ""
  - `payeeBankCard`: string，必填，max=40、trim，默认 ""
  - `payeeBank`: string，必填，max=60、trim，默认 ""
  - `payNote`: string，必填，max=120、trim，默认 ""
  - `fromAccountId`: number，必填/可null，int、>0，默认 null
  - `toAccountId`: number，必填/可null，int、>0，默认 null
  - `payAmountYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `recvAmountYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `category`: string，必填，max=30、trim，默认 ""
  - `adjustType`: string，必填，max=20、trim，默认 ""
  - `debitSubject`: string，必填，max=60、trim，默认 ""
  - `creditSubject`: string，必填，max=60、trim，默认 ""
  - `expenseCategory`: string，必填，max=40、trim，默认 ""
  - `amortizeType`: string，必填，max=20、trim，默认 ""
  - `amortizeMonths`: number，必填，int、min=1、max=120，默认 1
  - `payeeMethod`: string，必填，max=30、trim，默认 ""
  - `payeeBankBranch`: string，必填，max=60、trim，默认 ""
  - `payeeAccountNo`: string，必填，max=40、trim，默认 ""
  - `payeeAccountName`: string，必填，max=40、trim，默认 ""
  - `hedgeType`: string，必填，max=20、trim，默认 ""
  - `partnerAType`: string，必填，max=20、trim，默认 ""
  - `partnerAId`: number，必填/可null，int、>0，默认 null
  - `amountAYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `partnerBType`: string，必填，max=20、trim，默认 ""
  - `partnerBId`: number，必填/可null，int、>0，默认 null
  - `amountBYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
- 响应顶层字段：`doc`

### submitFinDoc

提交手工财务单据审核：草稿 → 待审核，记录提交人与提交时间。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docId`: number，必填，int、>0
- 响应顶层字段：`doc`

### auditFinDoc

审核手工财务单据：通过 → 已审核；驳回必须填写原因并留痕，单据退回草稿。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docId`: number，必填，int、>0
  - `approve`: boolean，必填
  - `reason`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`doc`

### batchAuditFinDocs

批量审核手工财务单据：把选中的待审核单据批量通过，或批量驳回（驳回必填原因）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docIds`: array<number>，必填，int、>0、min=1、max=100
  - `approve`: boolean，必填
  - `reason`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`done_count`、`skipped_count`

### postFinDoc

记账：仅已审核的手工财务单据可记账；记账后生成资金流水与凭证，往来调整/往来结算同时冲减往来余额。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docId`: number，必填，int、>0
- 响应顶层字段：`doc`

### batchPostFinDocs

批量记账：把选中的已审核手工财务单据逐张记账，生成流水与凭证。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docIds`: array<number>，必填，int、>0、min=1、max=100
- 响应顶层字段：`done_count`、`failed`

### redFinDoc

红冲手工财务单据：仅已记账单据可红冲；生成反向流水冲回资金，往来冲减同步回滚，原单据标记已红冲并记录红冲人/时间。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docId`: number，必填，int、>0
- 响应顶层字段：`doc`

### setFinDocPrinted

标记手工财务单据的打印状态（已打印/未打印）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docId`: number，必填，int、>0
  - `printed`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### setFinDocStopAmortize

设置费用单是否停止摊销。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `docId`: number，必填，int、>0
  - `stop`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listSettlements

到账结算列表：以收银收款流水为数据源，逐笔给出收银金额、已结/未结金额、手续费合计、结算状态与最近结算明细。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `settleStatus`: enum[unsettled|partial|settled|none]，必填，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`rows`

### settleFlowAmount

到账结算：对一笔未结清/部分结算的收银流水登记本次结算金额与手续费（手续费记财务费用流水），累加已结金额，结清后状态变已结。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `flowId`: number，必填，int、>0
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `feeYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`结算手续费`（见附录 C 科目映射）

### setFlowSettleState

到账结算状态操作：标记无需结算，或把已结/无需结算的收银流水转回未结清（结算明细标记冲回、已结金额清零）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `flowId`: number，必填，int、>0
  - `mode`: enum[none|revert]，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listPayAnomalies

支付异常列表：合并退款流水上标记的异常与手动登记的异常，可按处理状态筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: enum[pending|done]，必填，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`rows`、`pending_count`

### createPayAnomaly

手动登记支付异常（退款失败、金额不符、方式异常等），进入支付异常列表待处理。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `docNo`: string，必填，max=40、trim，默认 ""
  - `refundCategory`: string，必填，max=30、trim，默认 "退款异常"
  - `amountYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `refundMethod`: string，必填，max=30、trim，默认 ""
  - `anomalyNote`: string，必填，min=1、max=200、trim
- 响应顶层字段：`（非内联 object，见源码）`

### handlePayAnomaly

处理支付异常：标记已处理并写处理备注；流水来源的异常同时解除流水异常标记并留处理记录。支持批量（items 多条）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `items`: array<object{anomalyId, flowId}>，必填/可null，int、>0、min=1、max=100，默认 null
  - `handleNote`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`done_count`

### listBillPeriods

账期列表：按往来单位汇总已用/可用/透支额度与已超期/未超期金额、账期起止与剩余天数；账期与透支额度来自分销商（结算方式+账期天数）与往来单位档案。已超期置顶，含超期汇总。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `today`: string，必填
- 响应顶层字段：`rows`、`overdue_partner_count`、`overdue_total_cents`

## 3. 回收动作（25 个）

回收单、回收库存、调拨、盘点、增值、以旧换新、回收采购、转售、退货、取消回访。

### createRecycleOrder

新增回收单（待检测）：录品牌、型号、串号、成色、检测项、回收价、客户与付款账户；确认后才入回收库存并付款。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `brand`: string，必填，max=30、trim，默认 ""
  - `model`: string，必填，min=1、max=60、trim
  - `imei`: string，必填，min=1、max=30、trim
  - `grade`: string，必填，max=20、trim，默认 ""
  - `inspection`: array<object{item, result}>，必填，min=1、max=40、trim，默认 ""
  - `priceYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `customerName`: string，必填，max=30、trim，默认 ""
  - `customerPhone`: string，必填，max=20、trim，默认 ""
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`order`

### listRecycleOrders

列出回收单，可按状态（待检测/已回收/已取消/已转售）、门店、关键词（品牌/型号/串号/客户）筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: enum[pending|recycled|cancelled|resold]，必填，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `limit`: number，必填，int、>0、max=300，默认 100
- 响应顶层字段：`orders`

### confirmRecycleOrder

确认回收单：旧机进入回收库存，回收付款从选定资金账户自动出账记入财务流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`回收付款`（见附录 C 科目映射）

### cancelRecycleOrder

取消回收单（必须填写原因并留痕）。已确认回收且机器还在库的，会移出回收库存并把回收付款冲回财务。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
  - `reason`: string，必填，min=1、max=120、trim
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`回收退款`（见附录 C 科目映射）

### listRecycleStock

查询回收库存（逐台），可按品牌/型号/串号关键词、门店、状态筛选。与销售库存严格分开。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `status`: enum[in_stock|resold|converted|returned|removed]，必填，默认 "in_stock"
  - `limit`: number，必填，int、>0、max=300，默认 200
- 响应顶层字段：`units`、`in_stock_count`、`in_stock_value_cents`、`in_stock_cost_cents`

### transferRecycleStock

回收库存调拨：把一台在库回收机从当前门店调到另一门店，生成调拨单留痕。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `stockId`: number，必填，int、>0
  - `toStoreId`: number，必填，int、>0
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### listRecycleTransfers

列出回收库存调拨单（含机器品牌型号串号与调出/调入门店）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=300，默认 100
- 响应顶层字段：`transfers`

### createRecycleStocktake

回收库存盘点：登记某门店实盘台数；填了盘亏串号的机器会移出在库（留痕）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `countedCount`: number，必填，int、min=0、max=100000
  - `missingImeis`: array<string>，必填，min=1、max=30、trim，默认 []
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`ok`、`expected_count`、`counted_count`、`removed_count`

### listRecycleStocktakes

列出回收库存盘点记录。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 50
- 响应顶层字段：`stocktakes`

### convertRecycleToProduct

回收机转销售机：把一台在库回收机变成二手机商品（串号管理），进入正常商品库存，定价后可正常开单卖出。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `stockId`: number，必填，int、>0
  - `priceYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `name`: string，必填，max=80、trim，默认 ""
- 响应顶层字段：`product_id`
- 触发 postFlow 资金流水类别：`二手机`（见附录 C 科目映射）

### addRecycleValueAdd

新增回收机增值单（待处理）：选在库回收机（带出回收成本），填维修成本与配件信息，增值后成本 = 回收成本 + 维修成本自动算；点「完成」后才更新库存台成本并出账。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `stockId`: number，必填，int、>0
  - `kind`: enum[维修|换件|翻新|其他]，必填，默认 "维修"
  - `costYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `newValueYuan`: number，必填/可null，min=0、max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `partName`: string，必填，max=60、trim，默认 ""
  - `partSerial`: string，必填，max=40、trim，默认 ""
  - `partCostYuan`: number，必填/可null，min=0、max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`ok`、`id`、`doc_no`

### completeRecycleValueAdd

完成回收机增值单：把该回收库存台的成本更新为增值后成本（完成时按当前成本重算）并同步估值，维修成本按单上付款账户记财务支出流水，留操作人/操作时间。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`回收增值支出`（见附录 C 科目映射）

### voidRecycleValueAdd

作废待处理的回收机增值单（已完成/已作废的不能再作废），留操作人/操作时间。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### listRecycleValueAdds

列出回收机增值单：可按门店、状态（待处理/已完成/已作废）、单号关键词、提交时间范围、某一台机器筛选；含回收成本/维修成本/增值后成本与配件信息。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `stockId`: number，必填/可null，int、>0，默认 null
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `status`: enum[pending|done|void]，必填，默认 ""
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `dateFrom`: string，必填，max=10、trim，默认 ""
  - `dateTo`: string，必填，max=10、trim，默认 ""
  - `limit`: number，必填，int、>0、max=300，默认 100
- 响应顶层字段：`records`

### listRecycleCancelFeedbacks

列出回收取消回访记录（来源：已取消的回收单，取消时自动生成待回访记录）。可按回收门店、是否回收（待回访/是/否）、下单日期范围筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `recovered`: enum[, |, |, ]，必填，默认 ""
  - `dateFrom`: string，必填，max=10、trim，默认 ""
  - `dateTo`: string，必填，max=10、trim，默认 ""
  - `limit`: number，必填，int、>0、max=300，默认 100
- 响应顶层字段：`records`

### registerRecycleCancelFeedback

登记回收取消回访反馈：填反馈时间、是否最终回收、反馈备注；登记后记录状态变为已回访（可再次登记修正）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `feedbackId`: number，必填，int、>0
  - `recovered`: boolean，必填
  - `feedbackDate`: string，必填，max=10、trim，默认 ""
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### createRecyclePurchase

回收采购单：批量收购回收机，每台生成一张已回收的回收单并进入回收库存；付款自动出账，未付差额生成供应商应付。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `supplier`: string，必填，max=60、trim，默认 ""
  - `note`: string，必填，max=120、trim，默认 ""
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `paidYuan`: number，必填/可null，min=0、max=100000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `dueDate`: string，必填，max=10、trim，默认 ""
  - `items`: array<object{brand, model, imei, grade, priceYuan}>，必填，min=1、max=30、trim，默认 ""
- 响应顶层字段：`purchase_id`、`total_cost_cents`
- 触发 postFlow 资金流水类别：`回收付款`（见附录 C 科目映射）

### listRecyclePurchases

回收采购入库列表：采购单及其收购的每台机器（串号、成色、收购价、当前状态）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=200，默认 50
- 响应顶层字段：`purchases`

### returnRecycleStock

回收采购退货：把一台在库回收机退回（给供应商等），有退款时自动记入财务收款流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `stockId`: number，必填，int、>0
  - `reason`: string，必填，min=1、max=120、trim
  - `refundYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`回收退货退款`（见附录 C 科目映射）

### createRecycleResale

回收转售：把一台在库回收机按二手价转售出库，收款自动记入财务流水，来源回收单状态同步为已转售。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `stockId`: number，必填，int、>0
  - `buyerName`: string，必填，max=30、trim，默认 ""
  - `priceYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`resale_id`
- 触发 postFlow 资金流水类别：`回收转售收款`（见附录 C 科目映射）

### listRecycleResales

列出回收转售记录（含机器、成本、售价与毛利）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=300，默认 100
- 响应顶层字段：`resales`

### createTradeInOrder

以旧换新开单：旧机按抵扣价回收进回收库存，抵扣计入新机销售单优惠，实收减少；新机按正常销售出库扣串号。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `staffId`: number，必填/可null，int、>0，默认 null
  - `payMethod`: enum[现金|微信|支付宝|银行卡|会员余额|其他]，必填
  - `discountCents`: number，必填，int、min=0、max=100000000，默认 0（artifact 单位：分；移植时 ÷100 换算为元）
  - `pointsToUse`: number，必填，int、min=0、max=100000000，默认 0
  - `items`: array<object{productId, qty, priceCents, imei}>，必填，int、>0、min=1、max=100000、trim，默认 ""
  - `oldBrand`: string，必填，max=30、trim，默认 ""
  - `oldModel`: string，必填，min=1、max=60、trim
  - `oldImei`: string，必填，min=1、max=30、trim
  - `oldGrade`: string，必填，max=20、trim，默认 ""
  - `tradeInYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `customerName`: string，必填，max=30、trim，默认 ""
  - `customerPhone`: string，必填，max=20、trim，默认 ""
- 响应顶层字段：`order_id`、`order_no`、`total_cents`、`points_earned`、`recycle_order_id`、`trade_in_cents`
- 触发 postFlow 资金流水类别：`会员余额消费`, `销售收款`（见附录 C 科目映射）

### listTradeIns

以旧换新订单管理列表：新机销售单、旧机回收单、抵扣金额与实收金额一一对应。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=300，默认 100
- 响应顶层字段：`trade_ins`

### getRecycleStats

回收统计：时间段内回收数量/金额、转售数量/金额、以旧换新数量/抵扣，及当前回收库存台数与价值，按门店汇总。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
- 响应顶层字段：`recycled_count`、`recycled_cents`、`resold_count`、`resold_cents`、`resold_cost_cents`、`tradein_count`、`tradein_cents`、`stock_count`、`stock_value_cents`、`stock_cost_cents`、`by_store`

### getRecycleReport

回收报表：回收统计（数量/金额/按门店/按品牌）、转售统计、回收机售出统计与明细（转售 + 转销售机后经销售单售出）。只读汇总。

- 请求字段：
  - `recycled`: object{count, cents, by_store, by_brand}，必填
  - `resales`: object{count, cents, cost_cents, gross_cents}，必填
  - `sold`: object{count, cents, cost_cents, gross_cents, rows}，必填
  - `stock_count`: number，必填
  - `stock_value_cents`: number，必填（artifact 单位：分；移植时 ÷100 换算为元）
- 响应顶层字段：`recycled`、`resales`、`sold`、`stock_count`、`stock_value_cents`

## 4. 运营商动作（27 个）

业务配置、套餐、渠道、工号、业务单、佣金规则/方案、达量任务/奖励、套餐用户导入。

### listCarrierConfigs

列出运营商业务配置：运营商与业务类型（可自定义、停用）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`configs`

### saveCarrierConfig

新增或编辑运营商/业务类型配置（传 id 为编辑，可改名与启停）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `kind`: enum[operator|biztype]，必填
  - `name`: string，必填，min=1、max=30、trim
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`（非内联 object，见源码）`

### listCarrierPlans

列出运营商套餐目录。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`plans`

### saveCarrierPlan

新增或编辑套餐（传 id 为编辑，可改价与启停）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `operatorName`: string，必填，max=30、trim，默认 ""
  - `bizType`: string，必填，max=30、trim，默认 ""
  - `name`: string，必填，min=1、max=60、trim
  - `priceYuan`: number，必填，min=0、max=1000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `note`: string，必填，max=120、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`（非内联 object，见源码）`

### listCarrierChannels

列出运营商渠道（对接渠道/代理商、结算方式与联系人）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`channels`

### saveCarrierChannel

新增或编辑运营商渠道（传 id 为编辑）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `operatorName`: string，必填，max=30、trim，默认 ""
  - `name`: string，必填，min=1、max=60、trim
  - `contact`: string，必填，max=30、trim，默认 ""
  - `phone`: string，必填，max=20、trim，默认 ""
  - `settleMethod`: string，必填，max=40、trim，默认 ""
  - `note`: string，必填，max=120、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`（非内联 object，见源码）`

### listCarrierWorkerNos

列出运营商工号登记（业务员工号与归属门店）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`workers`

### saveCarrierWorkerNo

新增或编辑运营商工号（传 id 为编辑）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `workerNo`: string，必填，min=1、max=30、trim
  - `staffName`: string，必填，max=30、trim，默认 ""
  - `operatorName`: string，必填，max=30、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`（非内联 object，见源码）`

### createCarrierOrder

办理运营商业务：新办卡/合约机/套餐变更/话费充值/宽带等。收款自动记财务流水；佣金按所选方案的规则自动计算，也可手工填写覆盖；可关联会员与销售订单（合约机）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `operatorName`: string，必填，min=1、max=30、trim
  - `bizType`: string，必填，min=1、max=30、trim
  - `planId`: number，必填/可null，int、>0，默认 null
  - `planName`: string，必填，max=60、trim，默认 ""
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `customerName`: string，必填，max=30、trim，默认 ""
  - `customerPhone`: string，必填，max=20、trim，默认 ""
  - `idCard`: string，必填，max=20、trim，默认 ""
  - `workerNo`: string，必填，max=30、trim，默认 ""
  - `amountYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `commissionYuan`: number，必填/可null，min=0、max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `schemeId`: number，必填/可null，int、>0，默认 null
  - `linkedOrderId`: number，必填/可null，int、>0，默认 null
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`order`
- 触发 postFlow 资金流水类别：`运营商业务收款`（见附录 C 科目映射）

### listCarrierOrders

列出运营商业务单，可按门店、运营商、业务类型、状态、关键词、时间段筛选（业务明细与导出共用）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `operatorName`: string，必填，max=30、trim，默认 ""
  - `bizType`: string，必填，max=30、trim，默认 ""
  - `status`: enum[active|refunded]，必填，默认 ""
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `fromMs`: number，必填/可null，int、>=0，默认 null
  - `toMs`: number，必填/可null，int、>=0，默认 null
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`orders`

### refundCarrierOrders

批量退款运营商业务单：逐单记「运营商业务退款」流水冲回收款；已结算的佣金同时记「运营商佣金冲回」。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `ids`: array<number>，必填，int、>0、min=1、max=100
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`refunded`、`skipped`
- 触发 postFlow 资金流水类别：`运营商业务退款`, `运营商佣金冲回`（见附录 C 科目映射）

### payCarrierCommissions

结算所选业务单的佣金：逐单标记已结算，合计记一笔「运营商佣金支出」财务费用流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `ids`: array<number>，必填，int、>0、min=1、max=200
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`paid_count`、`total_cents`
- 触发 postFlow 资金流水类别：`运营商佣金支出`（见附录 C 科目映射）

### getCarrierStats

运营商业务统计：按运营商、业务类型、门店汇总所选时间段的业务量、金额与佣金（已退款单不计）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0
  - `toMs`: number，必填，int、>=0
- 响应顶层字段：`total_count`、`total_amount_cents`、`total_commission_cents`、`refunded_count`、`by_operator`、`by_biztype`、`by_store`

### importCarrierPlanUsers

导入套餐用户数据（CSV 解析后的行）：运营商、套餐、客户姓名、手机号、身份证号、备注；同商户同手机号同套餐的重复行跳过。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `rows`: array<object{operatorName, planName, customerName, phone, idCard, note}>，必填，max=30、trim，默认 ""
- 响应顶层字段：`ok_count`、`fail_count`、`errors`

### listCarrierPlanUsers

列出已导入的套餐用户数据，可按关键词（姓名/手机号/套餐）筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`users`

### listCarrierRuleCategories

列出佣金规则类别。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`categories`

### saveCarrierRuleCategory

新增或编辑佣金规则类别（传 id 为编辑）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=30、trim
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### listCarrierSchemes

列出佣金方案（适用范围：全店/指定门店/指定工号）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`schemes`

### saveCarrierScheme

新增或编辑佣金方案（传 id 为编辑）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `scope`: enum[all|store|worker]，必填，默认 "all"
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `workerNo`: string，必填，max=30、trim，默认 ""
  - `note`: string，必填，max=120、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`（非内联 object，见源码）`

### listCarrierRules

列出佣金规则（按业务类型/套餐设提成比例或固定金额，可挂类别与方案）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`rules`

### saveCarrierRule

新增或编辑佣金规则（传 id 为编辑）。比例用百分比填写，服务端换算为万分比存储。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `categoryId`: number，必填/可null，int、>0，默认 null
  - `schemeId`: number，必填/可null，int、>0，默认 null
  - `operatorName`: string，必填，max=30、trim，默认 ""
  - `bizType`: string，必填，max=30、trim，默认 ""
  - `planName`: string，必填，max=60、trim，默认 ""
  - `mode`: enum[percent|fixed]，必填，默认 "percent"
  - `ratePct`: number，必填，min=0、max=100，默认 0
  - `fixedYuan`: number，必填，min=0、max=1000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`（非内联 object，见源码）`

### listCarrierTargets

列出达量任务及实时进度（按月、门店/工号汇总当月已办理业务单）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `month`: string，必填，max=7、trim，默认 ""
- 响应顶层字段：`targets`

### saveCarrierTarget

新增或编辑达量任务（月度目标：单量/金额/达量奖励，可按门店或工号）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `month`: string，必填，trim
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `workerNo`: string，必填，max=30、trim，默认 ""
  - `targetCount`: number，必填，int、min=0、max=1000000，默认 0
  - `targetAmountYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `rewardYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### generateCarrierRewards

按达量任务生成达量奖励：已达标且尚未生成奖励的任务各生成一条待发放奖励（金额取任务设定的达量奖励）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `month`: string，必填，trim
- 响应顶层字段：`created`

### listCarrierRewards

列出达量奖励明细（待发放/已发放）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=300，默认 100
- 响应顶层字段：`rewards`

### payCarrierReward

发放一条达量奖励：标记已发放并记一笔「运营商达量奖励」财务费用流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`运营商达量奖励`（见附录 C 科目映射）

### getCarrierDetailReport

多销售明细·运营商业务页签：按业务发生时间、门店、分类、业务名称、工号、运营商状态、订单状态筛选运营商业务明细。只读。

- 请求字段：
  - `bizType`: string，必填，max=40、trim，默认 ""
  - `planName`: string，必填，max=60、trim，默认 ""
  - `workerNo`: string，必填，max=40、trim，默认 ""
  - `operatorName`: string，必填，max=40、trim，默认 ""
  - `status`: enum[, |, ]，必填，默认 ""
- 响应顶层字段：`total_count`、`rows`、`note`

## 5. 报表动作（20 个）

销售/库存/回收/分销/增值/维修/验机等只读汇总报表与自定义/任务式报表配置。

### getSalesReport

销售报表汇总：销售额趋势（按日）、按日/周/月统计、按门店/店员/品牌/品类汇总、热销商品排行、价位段统计。按店员用订单上的店员快照汇总，未记店员的订单归入「未记店员（门店团队）」。全部由已付款销售单实时汇总，只读。

- 请求字段：
  - `summary`: object{sales_cents, order_count, qty, cost_cents, gross_cents, avg_order_cents, discount_cents, member_sales_cents, gift_cost_cents, burden_cents, assess_cost_cents, assess_gross_cents}，必填
  - `trend`: array<repBucketOut)>，必填
  - `periods`: object{day, week, month}，必填
  - `by_store`: array<repBucketOut)>，必填
  - `by_staff`: array<repBucketOut)>，必填
  - `by_brand`: array<repGroupXOut)>，必填
  - `by_category`: array<repGroupXOut)>，必填
  - `hot_products`: array<object{product_id, name, spec, brand, qty, sales_cents, gross_cents}>，必填
  - `price_bands`: array<object{label, qty, sales_cents, order_count, cost_cents, gross_cents, gift_cost_cents, burden_cents, assess_cost_cents, assess_gross_cents}>，必填
- 响应顶层字段：`summary`、`trend`、`periods`、`by_store`、`by_staff`、`by_brand`、`by_category`、`hot_products`、`price_bands`

### getSalesDetail

销售明细报表：时间段内每一笔销售单（单号、门店、会员、金额、成本、毛利、支付方式）含商品行，只读。

- 请求字段：
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`total_count`、`orders`

### getSalesExtras

销售附属报表：赠品明细（成交价为 0 的商品行）、会员卡售出统计与明细（会员充值流水）、服务统计与明细（运营商业务单）。只读汇总。

- 请求字段：
  - `gifts`: object{row_count, qty, rows}，必填
  - `member_cards`: object{count, total_cents, balance_used_cents, rows}，必填
  - `services`: object{count, amount_cents, commission_cents, by_operator, by_biztype, rows}，必填
- 响应顶层字段：`gifts`、`member_cards`、`services`

### getInventoryReport

进销存报表：库存日报（某日各门店期初/入/出/期末，由库存流水反推）与日报明细、回收库存日报与明细、门店库存销量对照、采购统计与采购明细。只读汇总。dayFromMs/dayToMs 为所选日期的本地起止时间戳。

- 请求字段：
  - `dayFromMs`: number，必填，int、>=0
  - `dayToMs`: number，必填，int、>=0
- 响应顶层字段：`stock_daily`、`stock_daily_detail`、`recycle_daily`、`recycle_daily_detail`、`store_stock_sales`、`purchase_stats`

### listReportConfigs

列出本商户保存的自定义报表配置（维度 + 指标组合）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`configs`

### saveReportConfig

保存一条自定义报表配置（名称 + 维度 + 指标），之后可一键生成。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `name`: string，必填，min=1、max=40、trim
  - `dimension`: enum[store|day|week|month|brand|category|staff]，必填
  - `metrics`: array<enum[sales|qty|gross|avg]>，必填，min=1、max=4
- 响应顶层字段：`id`

### deleteReportConfig

删除一条自定义报表配置。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### runCustomReport

按自选维度生成自定义报表：维度可选门店/日/周/月/品牌/品类/店员，指标（销售额/销量/毛利/客单价等）全量返回由界面挑选展示。只读汇总。

- 请求字段：
  - `dimension`: enum[store|day|week|month|brand|category|staff]，必填
- 响应顶层字段：`rows`、`note`

### listReportStatItems

列出任务式报表的统计项配置（含订单限制、关联商品口径与同步到任务管理的信息）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`items`

### saveReportStatItem

新增或修改一条统计项配置；开启「同步至任务项」时会在运营模块任务管理里生成/更新对应任务（任务组为关联报表名）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=100、trim
  - `metric`: z.enum(REP_METRIC_KEYS)，必填
  - `syncToTask`: boolean，必填，默认 false
  - `orderSource`: string，必填，max=20、trim，默认 ""
  - `activityType`: string，必填，max=20、trim，默认 ""
  - `productType`: string，必填，max=20、trim，默认 ""
  - `excludeStaff`: boolean，必填，默认 false
  - `excludePointsOnly`: boolean，必填，默认 false
  - `excludeCoupon`: boolean，必填，默认 false
  - `excludeRefund`: boolean，必填，默认 false
  - `statTag`: string，必填，max=40、trim，默认 ""
  - `category`: string，必填，max=40、trim，默认 ""
  - `brand`: string，必填，max=40、trim，默认 ""
  - `productIds`: string，必填，max=500、trim，默认 ""
  - `skuIds`: string，必填，max=500、trim，默认 ""
  - `excludeProductIds`: string，必填，max=500、trim，默认 ""
  - `excludeSkuIds`: string，必填，max=500、trim，默认 ""
- 响应顶层字段：`id`、`task_id`

### deleteReportStatItem

删除一条统计项配置，并把它从各报表配置的关联中移除。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### listReportGroups

列出任务式报表配置（报表名称、是否启用、关联的统计项）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`groups`

### saveReportGroup

新增或修改一条报表配置（报表名称、是否启用、关联统计项多选）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=100、trim
  - `active`: boolean，必填，默认 true
  - `statItemIds`: array<number>，必填，int、>0、max=30，默认 []
- 响应顶层字段：`id`

### deleteReportGroup

删除一条报表配置（不影响统计项本身）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### runTaskReport

按报表配置生成任务式报表：选一个报表（含若干统计项），按大区/小区/门店/员工维度汇总，每个统计项一列。只读汇总。

- 请求字段：
  - `groupId`: number，必填，int、>0
  - `dimension`: enum[region|sub_region|store|staff]，必填
- 响应顶层字段：`group_name`、`columns`、`rows`、`note`

### getValueAddedReport

增值业务分析：按主商品统计搭售服务/配件与连带回收情况（裸单、配比、毛利比、连带单毛等）。只读汇总。

- 请求字段：
  - `rows`: array<object{product_id, name, qty, avg_gross_cents, self_service_cents, official_service_cents, accessory_gross_cents, paid_recycle_qty, total_recycle_qty, total_orders, naked_orders, naked_rate, self_service_ratio, official_service_ratio, accessory_gross_ratio, case_gross_ratio, film_gross_ratio, annual_gross_ratio, recycle_avg_gross_cents, attach_avg_gross_cents, attach_avg_assess_cents}>，必填
  - `note`: string，必填
- 响应顶层字段：`rows`、`note`

### getRepairDetailReport

维修业务明细统计：从售后维修单逐单汇总（接件门店/时间、维修商品、配件成本、维修费用与毛利）。只读汇总。

- 请求字段：
  - `total_count`: number，必填
  - `rows`: array<object{order_no, status, store_name, received_at, pickup_at, product_name, product_spec, product_brand, product_category, imei, parts_name, parts_spec, parts_qty, parts_cost_cents, parts_price_cents, parts_gross_cents, parts_assess_cents, labor_fee_cents, labor_cost_cents, fee_cents, product_cost_cents, total_gross_cents, total_assess_cents, repairer, channel, method, warranty, service_mode, note}>，必填
  - `note`: string，必填
- 响应顶层字段：`total_count`、`rows`、`note`

### getInspectionReport

电子验机明细：从售后单的检测/验机记录汇总，含应验机/已验机/未验机合计。只读汇总。

- 请求字段：
  - `rows`: array<object{store_code, store_name, category, product_type, product_name, spec, product_id, sku_id, imei, inspection_status, inspected_at, inspector, order_no}>，必填
  - `total_should`: number，必填
  - `total_done`: number，必填
  - `total_pending`: number，必填
  - `note`: string，必填
- 响应顶层字段：`rows`、`total_should`、`total_done`、`total_pending`、`note`

### getServiceGapReports

年包兑换明细、年包销售明细、切膜统计：本系统暂无会员卡/年包服务与切膜业务记录，返回空列表并注明数据源情况。只读。

- 请求字段：
  - `exchange_rows`: array<object{service_name, biz_type, store_name, orig_order_no, orig_store_name, orig_sold_at, orig_seller, new_name, new_spec, new_barcode, new_cost_cents, diff_cents, new_imei, orig_name, orig_spec, orig_imei, orig_cost_cents, exchanger, exchanged_at, note}>，必填
  - `exchange_note`: string，必填
  - `pkg_sale_rows`: array<object{customer_name, phone, member_level, service_type, service_name, order_no, biz_type, qty, amount_cents, store_name, linked_product, redeemable_cents, occurred_at, expires_at, last_exchange_at, seller, bound_imei, used_count, total_count, use_status}>，必填
  - `pkg_sale_note`: string，必填
  - `cut_film_rows`: array<object{store_code, store_name, product_name, product_id, film_type, qty}>，必填
  - `cut_film_note`: string，必填
- 响应顶层字段：`exchange_rows`、`exchange_note`、`pkg_sale_rows`、`pkg_sale_note`、`cut_film_rows`、`cut_film_note`

### getDistReport

分销报表：按分销商与按商品汇总统计期内的分销销量、销售额、已收、欠款、退货，并给出逐单销售明细。数字由分销单实时汇总。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
- 响应顶层字段：`order_count`、`qty`、`sales_cents`、`paid_cents`、`due_cents`、`returned_cents`、`rebate_cents`、`protection_cents`、`cost_cents`、`gross_cents`、`assess_cost_cents`、`assess_gross_cents`、`by_distributor`、`by_product`、`detail`

## 6. 国补动作（25 个）

补贴政策、收银方式、订单规则、补贴商品配置、自动开票配置、国补订单与附件审核。

### listSubsidyPolicies

列出国补补贴政策（含停用的），用于政策配置与下单时选择。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`policies`

### saveSubsidyPolicy

新增或编辑补贴政策：补贴比例（百分比）或固定金额、单件补贴上限、适用商品类别、政策有效期、每客户限购数量。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `subsidyType`: string，必填，max=30、trim，默认 ""
  - `mode`: enum[percent|fixed]，必填
  - `ratePercent`: number，必填，min=0、max=100，默认 0
  - `fixedYuan`: number，必填，min=0、max=1000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `capYuan`: number，必填，min=0、max=1000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `categories`: string，必填，max=200、trim，默认 ""
  - `validFrom`: string，必填，max=10、trim，默认 ""
  - `validTo`: string，必填，max=10、trim，默认 ""
  - `perCustomerLimit`: number，必填，int、min=0、max=999，默认 0
- 响应顶层字段：`policy`

### setSubsidyPolicyActive

启用或停用一条补贴政策（停用后不能再用于新订单，历史订单不受影响）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### calcSubsidy

按下单所选政策试算补贴金额（比例/固定额 + 单件上限），返回补贴额、客户实付与是否触顶，供下单表单实时提示。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `policyId`: number，必填，int、>0
  - `priceYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
- 响应顶层字段：`subsidy_cents`、`paid_cents`、`capped`、`cap_cents`

### createSubsidyOrder

添加国补订单（收银方式驱动）：必须选已配置且启用的国补收银方式，未配置时报错引导先去配置；按国补规则校验 SN/客户地址/禁止溢价，按生效中的补贴商品配置校验商品范围；选政策自动算补贴（受单件上限约束），校验政策有效期、适用类别与同一身份证在同一政策下的限购数量；客户实付 = 原价 − 补贴，补贴单独记账。可关联销售订单（手机出库走正常销售流程）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `customerName`: string，必填，min=1、max=30、trim
  - `idCard`: string，必填，min=1、max=20、trim
  - `phone`: string，必填，max=20、trim，默认 ""
  - `productId`: number，必填/可null，int、>0，默认 null
  - `productName`: string，必填，max=80、trim，默认 ""
  - `imei`: string，必填，max=30、trim，默认 ""
  - `priceYuan`: number，必填，max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `subsidyYuan`: number，必填/可null，min=0、max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `subsidyType`: string，必填，max=30、trim，默认 ""
  - `policyId`: number，必填/可null，int、>0，默认 null
  - `linkedOrderId`: number，必填/可null，int、>0，默认 null
  - `cashierMethodId`: number，必填/可null，int、>0，默认 null
  - `address`: string，必填，max=200、trim，默认 ""
  - `staffName`: string，必填，max=30、trim，默认 ""
  - `today`: string，必填，max=10、trim，默认 ""
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`order`

### listSubsidyOrders

国补订单明细列表，可按状态、门店、时间段（毫秒时间戳，0=不限）、关键词、国补收银类型、国补结算状态、国补申报状态与附件审核状态筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `status`: string，必填，max=20、trim，默认 ""
  - `cashierType`: string，必填，max=20、trim，默认 ""
  - `settleStatus`: string，必填，max=20、trim，默认 ""
  - `declareStatus`: string，必填，max=20、trim，默认 ""
  - `attachReview`: string，必填，max=20、trim，默认 ""
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`orders`

### submitSubsidyOrder

提交国补订单（待提交 → 已提交，进入待审核）。国补规则「订单附件校验」开启时，附件不全（无附件，或附件里缺身份证照片）的订单不能提交审核。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### reviewSubsidyOrder

审核国补订单：通过 → 状态已审核、补贴款生成财务应收进入待结算，附件一并标记通过；驳回 → 必须写原因并留痕（订单与附件都记录），附件标记驳回。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
  - `decision`: enum[approve|reject]，必填
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### receiveSubsidyOrder

标记国补补贴款到账：核销对应的财务应收单，并记一笔「国补到账」收款流水（可选到账资金账户）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`国补到账`（见附录 C 科目映射）

### listSubsidyAttachments

列出某个国补订单的全部附件（含图片地址与审核留痕）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
- 响应顶层字段：`attachments`
- ⚠️ 含文件/blob 操作（见附录 E）。

### addSubsidyAttachment

给国补订单上传一张附件照片（发票/身份证/旧机回收证明等），图片存入本系统文件存储。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
  - `kind`: string，必填，min=1、max=20、trim
  - `fileName`: string，必填，max=120、trim，默认 ""
  - `dataBase64`: string，必填，min=1
  - `mimeType`: string，必填，max=60、trim，默认 "image/jpeg"
- 响应顶层字段：`attachment_id`
- ⚠️ 含文件/blob 操作（见附录 E）。

### deleteSubsidyAttachment

删除国补订单的一张附件照片（同时删除存储中的图片文件）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `attachmentId`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`
- ⚠️ 含文件/blob 操作（见附录 E）。

### getSubsidyStats

国补统计：订单数、补贴总额、已到账金额、待结算金额（已审核未到账），可按门店与时间段汇总，并给出各门店明细。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
- 响应顶层字段：`order_count`、`subsidy_cents`、`received_cents`、`pending_cents`、`paid_cents`、`draft_count`、`submitted_count`、`approved_count`、`received_count`、`rejected_count`、`by_store`

### listSubsidyCashierMethods

列出国补收银方式配置（含停用的）：收银类型、收银方式名称、开票户头、商品条码校验与启用状态。只有启用中的方式能用于新建国补订单。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`methods`

### saveSubsidyCashierMethod

新增或编辑国补收银方式：收银类型（第三方支付/刷卡支付/现金等）、收银方式名称、开票户头、商品条码校验开关。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `cashierType`: string，必填，min=1、max=20、trim
  - `name`: string，必填，min=1、max=60、trim
  - `invoiceProfileName`: string，必填，max=80、trim，默认 ""
  - `barcodeCheck`: boolean，必填，默认 false
- 响应顶层字段：`method`

### setSubsidyCashierMethodActive

启用或停用一个国补收银方式。停用后新建订单不能再选它；已用该方式的历史订单保留快照仍可查看与流转，但不再走国补流程和统计口径（界面停用前有确认提示）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### getSubsidyRules

读取国补订单规则配置（每商户一份）：附件校验、SN校验、禁止溢价、客户地址录入、退差价、折价退款、水印相机开关，异常标记时间（小时）与附件上传说明文案；未保存过时返回审计默认值。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`rules`

### saveSubsidyRules

保存国补订单规则配置：规则在建单与附件审核时生效（附件校验开启时附件不全不能提交/通过；SN校验开启时建单必填串号；禁止溢价开启时补贴后售价不得高于原价；客户地址录入开启时建单必填地址）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `attachCheck`: boolean，必填
  - `snCheck`: boolean，必填
  - `noPremium`: boolean，必填
  - `addressRequired`: boolean，必填
  - `priceDiffRefund`: boolean，必填
  - `discountRefund`: boolean，必填
  - `watermarkCamera`: boolean，必填
  - `anomalyHours`: number，必填，int、min=1、max=8760
  - `attachNote`: string，必填，min=1、max=200、trim
- 响应顶层字段：`rules`

### listSubsidyProductConfigs

列出补贴商品配置（含停用的）：配置名称、生效区域、生效时间、维度（按商品分类/按sku）、适用商品或分类、生效状态（按查看者本地日期判定）与启用状态。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `today`: string，必填，max=10、trim，默认 ""
- 响应顶层字段：`configs`

### saveSubsidyProductConfig

新增或编辑补贴商品配置：配置名称、生效区域、生效时间、维度（按商品分类时 targets 填分类名，按 sku 时填商品 id，均逗号分隔）。新建国补订单时按生效中的配置校验商品是否在补贴范围内。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `region`: string，必填，max=60、trim，默认 ""
  - `validFrom`: string，必填，max=10、trim，默认 ""
  - `validTo`: string，必填，max=10、trim，默认 ""
  - `dimension`: enum[category|sku]，必填
  - `targets`: string，必填，min=1、max=500、trim
- 响应顶层字段：`config`

### setSubsidyProductConfigActive

启用或停用一条补贴商品配置（停用后不再参与建单时的补贴范围校验）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listSubsidyAutoInvoiceConfigs

列出国补自动开票配置：模板名称、自动开票设置、发票类型、发票配置模板、国补收银方式、国补商品类别。仅作配置记录，财务开票管理提交发票时按此提示，不自动对外开票。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`configs`

### saveSubsidyAutoInvoiceConfig

新增或编辑国补自动开票配置（仅配置记录）：模板名称、自动开票设置（交易完成自动提交发票/不自动）、发票类型、发票配置模板、国补收银方式、国补商品类别。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `templateName`: string，必填，min=1、max=60、trim
  - `autoMode`: enum[auto|none]，必填
  - `invoiceType`: string，必填，max=40、trim，默认 ""
  - `invoiceTemplate`: string，必填，max=300、trim，默认 ""
  - `cashierMethodId`: number，必填/可null，int、>0，默认 null
  - `productCategory`: string，必填，max=100、trim，默认 ""
- 响应顶层字段：`config`

### deleteSubsidyAutoInvoiceConfig

删除一条国补自动开票配置（仅删配置记录，不影响已登记的发票）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### setSubsidyOrderProgress

更新国补订单的国补结算状态（未结算/结算中/已结算）与国补申报状态（未申报/已申报/申报通过/申报未通过），供订单明细筛选与跟进；不改变订单本身的审核/到账流程。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
  - `settleStatus`: enum[unsettled|settling|settled]，必填/可null，默认 null
  - `declareStatus`: enum[undeclared|declared|passed|failed]，必填/可null，默认 null
- 响应顶层字段：`（非内联 object，见源码）`

## 7. 分销动作（21 个）

分销商、分销单（串号出库）、退货、换货、价保、返利、分销报表。

### listDistributors

列出分销商档案（含已停用的），用于分销商管理与开单时选择。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`distributors`

### saveDistributor

新增或编辑分销商档案：名称、联系人、电话、区域、级别、结算方式（现结/账期）与账期天数；建档时同步在财务往来单位里建客户档案。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `contact`: string，必填，max=30、trim，默认 ""
  - `phone`: string，必填，max=20、trim，默认 ""
  - `region`: string，必填，max=40、trim，默认 ""
  - `level`: string，必填，max=20、trim，默认 ""
  - `settleMode`: enum[cash|credit]，必填
  - `creditDays`: number，必填，int、min=0、max=365，默认 0
- 响应顶层字段：`distributor`

### setDistributorActive

启用或停用一个分销商（停用后不能再开新分销单，历史单据不受影响）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### lookupDistSerial

快速分销扫码：按串号查本店在库机器，返回对应商品与在库状态，供扫码快速开单。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `imei`: string，必填，min=1、max=30、trim
- 响应顶层字段：`found`、`in_stock`、`product_id`、`product_name`、`spec`、`price_cents`、`cost_cents`、`message`

### createDistOrder

新增分销单：选分销商与出库门店，逐行选商品；串号商品必须逐台选串号出库（扣本店库存、串号置已出库），非串号商品按数量扣库存。本次已付金额记「分销收款」流水，未付部分按分销商结算方式记入财务应收（往来单位为分销商）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `distributorId`: number，必填，int、>0
  - `paidYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
  - `items`: array<object{productId, qty, priceYuan, imeis}>，必填，int、>0、min=1、max=100000、trim，默认 []
- 响应顶层字段：`order`
- 触发 postFlow 资金流水类别：`分销收款`（见附录 C 科目映射）

### listDistOrders

分销单列表（含明细行与串号），可按分销商、门店、结清状态（unpaid/partial/settled）、时间段与关键词筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `distributorId`: number，必填/可null，int、>0，默认 null
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `payState`: string，必填，max=20、trim，默认 ""
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`orders`

### collectDistPayment

分销单收款：对未结清的分销单收一笔款，记入财务应收核销并生成「核销收款」流水（可选收款资金账户）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
  - `amountYuan`: number，必填，max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`核销收款`（见附录 C 科目映射）

### createDistReturn

分销退货：分销商把某分销单的商品退回本店——串号逐台回库存（状态回在库）、数量回库存，退货金额按原分销价冲减该单应收，应收不够的部分退回已收款并记「分销退款」流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
  - `productId`: number，必填，int、>0
  - `qty`: number，必填，int、min=1、max=100000
  - `imeis`: array<string>，必填，min=1、max=30、trim，默认 []
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`return`

### listDistReturns

分销退货列表，可按分销商、门店、时间段筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `distributorId`: number，必填/可null，int、>0，默认 null
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`returns`

### createDistExchange

分销换货：分销商退回一台旧机（串号回本店库存），换出一台新机（串号从本店库存出库）；差价 = 新机分销价 − 旧机原分销价，正差价计入该单应收，负差价冲减应收（不够冲退现金）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `orderId`: number，必填，int、>0
  - `inImei`: string，必填，min=1、max=30、trim
  - `outProductId`: number，必填，int、>0
  - `outImei`: string，必填，max=30、trim，默认 ""
  - `outPriceYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`exchange`

### listDistExchanges

分销换货列表，可按分销商、门店、时间段筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `distributorId`: number，必填/可null，int、>0，默认 null
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`exchanges`

### createPriceProtection

新增分销价保单：某商品降价后，按（原分销价 − 现价）× 数量生成给分销商的差价补偿单（待处理，之后可抵货款或打款）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `distributorId`: number，必填，int、>0
  - `productId`: number，必填/可null，int、>0，默认 null
  - `productName`: string，必填，max=80、trim，默认 ""
  - `qty`: number，必填，int、min=1、max=100000
  - `oldPriceYuan`: number，必填，max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `newPriceYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`protection`

### listPriceProtections

分销价保单列表，可按分销商与处理状态筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `distributorId`: number，必填/可null，int、>0，默认 null
  - `status`: string，必填，max=20、trim，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`protections`

### settlePriceProtection

处理价保单：抵货款 = 核销该分销商未结的财务应收；打款 = 记一笔「分销价保支出」费用流水（可选付款资金账户）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `mode`: enum[offset|pay]，必填
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`分销价保支出`（见附录 C 科目映射）

### listRebateRules

列出分销返利规则（含停用的）：按分销商（或全部）、按销售额/销量、比例或固定金额、达标门槛。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`rules`

### saveRebateRule

新增或编辑分销返利规则：适用分销商（空=全部）、按销售额或销量计、比例或固定金额、达标门槛。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `distributorId`: number，必填/可null，int、>0，默认 null
  - `basis`: enum[amount|qty]，必填
  - `mode`: enum[percent|fixed]，必填
  - `ratePercent`: number，必填，min=0、max=100，默认 0
  - `fixedYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `thresholdYuan`: number，必填，min=0、max=1000000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `thresholdQty`: number，必填，int、min=0、max=1000000，默认 0
- 响应顶层字段：`rule`

### setRebateRuleActive

启用或停用一条分销返利规则（停用后不能再用它生成返利单）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### generateRebate

按返利规则生成返利单：统计某分销商在统计期内的分销销售额/销量（已扣退货），未达门槛直接报错；达标后按比例或固定金额算出返利额，生成待处理返利单。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `ruleId`: number，必填，int、>0
  - `distributorId`: number，必填，int、>0
  - `periodFrom`: string，必填，min=1、max=10、trim
  - `periodTo`: string，必填，min=1、max=10、trim
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`rebate`

### listRebates

分销返利单列表，可按分销商与处理状态筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `distributorId`: number，必填/可null，int、>0，默认 null
  - `status`: string，必填，max=20、trim，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`rebates`

### settleRebate

处理返利单：抵货款 = 核销该分销商未结的财务应收；打款 = 记一笔「分销返利支出」费用流水（可选付款资金账户）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `mode`: enum[offset|pay]，必填
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`分销返利支出`（见附录 C 科目映射）

### getDistributorSummary

分销商订单汇总：每个分销商的分销单数、销售额、已收、未结欠款、退货金额、已给返利与价保金额（分销商订单管理用）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`rows`

## 8. 营销动作（33 个）

优惠券（发放台账）、领券中心、限时抢购、买即赠券、订金预订、抽奖、新人礼、好朋友计划、营销日历。

### listCoupons

列出优惠券配置（含已发放/已核销数量统计）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`coupons`

### saveCoupon

新增或修改优惠券配置（满减券/代金券/折扣券，含门槛、适用范围、总量、每人限领、有效期、是否开放自领）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `kind`: enum[full|cash|discount]，必填
  - `valueYuan`: number，必填，min=0、max=1000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `rateBp`: number，必填，int、min=1、max=9999，默认 9000
  - `thresholdYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `scope`: enum[all|product|category]，必填，默认 "all"
  - `productId`: number，必填/可null，int、>0，默认 null
  - `category`: string，必填，max=30、trim，默认 ""
  - `totalQty`: number，必填，int、min=0、max=10000000，默认 0
  - `perMemberLimit`: number，必填，int、min=0、max=1000，默认 0
  - `validFrom`: string，必填，max=10、trim，默认 ""
  - `validTo`: string，必填，max=10、trim，默认 ""
  - `claimable`: boolean，必填，默认 false
- 响应顶层字段：`coupon`

### setCouponActive

启用或停用一张优惠券配置（停用后不能再发放、领取与核销）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### issueCoupons

发放优惠券：给指定会员逐个发放（受券总量与每人限领约束），返回实际发放张数。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `couponId`: number，必填，int、>0
  - `memberIds`: array<number>，必填，int、>0、min=1、max=500
- 响应顶层字段：`issued`、`skipped`

### issueCouponsByLevel

按会员等级批量发放优惠券：给该等级的全部会员各发一张（受券总量与每人限领约束）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `couponId`: number，必填，int、>0
  - `level`: string，必填，min=1、max=20、trim
- 响应顶层字段：`issued`、`skipped`、`member_count`

### listMemberCoupons

会员持券/优惠券发放明细台账：全部发放渠道（指定发放、按等级批量、新人礼、买即赠券、好朋友计划、领券中心、抽奖）的记录统一入账，可按会员、券名、限制商品名、券类型、使用状态、停用状态、渠道来源、发放时间筛选，并返回总记录数与优惠券总金额汇总；过期按券有效期实时判定，核销状态与收银同步。收银选券与发放明细共用。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `status`: enum[all|unused|used|expired|disabled]，必填，默认 "all"
  - `couponName`: string，必填，max=40、trim，默认 ""
  - `productName`: string，必填，max=60、trim，默认 ""
  - `kind`: enum[all|full|cash|discount]，必填，默认 "all"
  - `useStatus`: enum[all|unused|used|expired]，必填，默认 "all"
  - `state`: enum[all|enabled|disabled]，必填，默认 "all"
  - `source`: enum[all|manual|level|claim|gift|newmember|referral|lottery]，必填，默认 "all"
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `today`: string，必填，max=10、trim，默认 ""
  - `limit`: number，必填，int、>0、max=1000，默认 200
- 响应顶层字段：`coupons`、`total_count`、`total_value_cents`

### disableMemberCoupons

批量停用已发放的优惠券（仅未使用可停用，已核销/已停用的跳过）：记录停用人与停用时间，停用后收银不可再核销。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `ids`: array<number>，必填，int、>0、min=1、max=500
- 响应顶层字段：`disabled`、`skipped`

### listClaimableCoupons

领券中心：列出开放自领且在有效期内的优惠券，含每位会员已领数量（配合 memberId）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `today`: string，必填，max=10、trim，默认 ""
- 响应顶层字段：`coupons`

### claimCoupon

会员在领券中心自领一张优惠券（校验开放自领、有效期、总量与每人限领）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `couponId`: number，必填，int、>0
  - `memberId`: number，必填，int、>0
  - `today`: string，必填，max=10、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### listFlashSales

列出限时抢购活动（含阶段：未开始/进行中/已结束/已售罄）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`sales`

### saveFlashSale

新增或修改限时抢购活动（商品、抢购价、起止时间、限量、每人限购）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `productId`: number，必填，int、>0
  - `flashPriceYuan`: number，必填，max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `startAtMs`: number，必填，int、>0
  - `endAtMs`: number，必填，int、>0
  - `totalQty`: number，必填，int、min=0、max=1000000，默认 0
  - `perMemberLimit`: number，必填，int、min=0、max=10000，默认 0
- 响应顶层字段：`id`

### setFlashSaleActive

启用或停用一个限时抢购活动（停用后商品立即恢复原价）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### getFlashForProducts

查一批商品当前生效的抢购价（收银页展示抢购价用）：返回活动 id、抢购价与剩余可抢数量。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `productIds`: array<number>，必填，int、>0、max=500，默认 []
- 响应顶层字段：`flashes`

### listGiftRules

列出买即赠券规则。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`rules`

### saveGiftRule

新增或修改买即赠券规则（买指定商品 / 满指定金额，结算时自动赠券）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `triggerType`: enum[product|amount]，必填
  - `productId`: number，必填/可null，int、>0，默认 null
  - `thresholdYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `couponId`: number，必填，int、>0
  - `giftQty`: number，必填，int、min=1、max=100，默认 1
- 响应顶层字段：`（非内联 object，见源码）`

### setGiftRuleActive

启用或停用一条买即赠券规则。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listBookings

列出订金预订单（含订金统计：待提货订金总额/已抵扣/已退回），可按门店与状态筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `status`: enum[all|booked|picked|refunded]，必填，默认 "all"
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`bookings`、`held_cents`、`held_count`、`picked_cents`、`refunded_cents`

### createBooking

新建订金预订单：收订金并同步登记财务订金台账与「订金」流水，订金在提货时抵扣订单金额。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `customerName`: string，必填，max=30、trim，默认 ""
  - `phone`: string，必填，max=20、trim，默认 ""
  - `productId`: number，必填，int、>0
  - `qty`: number，必填，int、min=1、max=10000，默认 1
  - `unitPriceYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `depositYuan`: number，必填，max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`booking_id`、`booking_no`
- 触发 postFlow 资金流水类别：`订金`（见附录 C 科目映射）

### refundBooking

订金预订退款：未提货的预订单退订金，财务台账置已退回并记一笔「订金退回」流水冲回。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `bookingId`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`订金退回`（见附录 C 科目映射）

### listLotteries

列出抽奖活动（含奖品与参与人次）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`lotteries`

### saveLottery

新增或修改抽奖活动（奖品整体替换：优惠券/商品/积分，含中奖概率与奖品数量）。修改时已抽奖记录不受影响。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `startAtMs`: number，必填，int、>0
  - `endAtMs`: number，必填，int、>0
  - `perMemberLimit`: number，必填，int、min=0、max=10000，默认 0
  - `prizes`: array<object{name, prizeType, couponId, productId, points, probabilityBp, stockQty}>，必填/可null，int、>0、min=1、max=40、trim，默认 null
- 响应顶层字段：`id`

### setLotteryActive

启用或停用一个抽奖活动。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### drawLottery

会员抽奖一次：校验活动时间与每人参与次数，按奖品概率抽取并立即发放（券进会员账户、积分入账、商品奖凭记录到店领取）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `lotteryId`: number，必填，int、>0
  - `memberId`: number，必填，int、>0
- 响应顶层字段：`won`、`prize_name`、`prize_type`、`detail`

### listLotteryDraws

抽奖记录列表（可按活动筛选）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `lotteryId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`draws`

### listNewMemberRules

列出新人礼规则（新会员注册自动发放）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`rules`

### saveNewMemberRule

新增或修改新人礼规则（赠优惠券或积分）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `rewardType`: enum[coupon|points]，必填
  - `couponId`: number，必填/可null，int、>0，默认 null
  - `couponQty`: number，必填，int、min=1、max=100，默认 1
  - `points`: number，必填，int、min=0、max=100000000，默认 0
- 响应顶层字段：`（非内联 object，见源码）`

### setNewMemberRuleActive

启用或停用一条新人礼规则。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listReferralRules

列出好朋友计划规则（推荐双方奖励）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`rules`

### saveReferralRule

新增或修改好朋友计划规则（推荐人与新会员各自的奖励：优惠券/积分/无）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `referrerRewardType`: enum[coupon|points|none]，必填
  - `referrerCouponId`: number，必填/可null，int、>0，默认 null
  - `referrerPoints`: number，必填，int、min=0、max=100000000，默认 0
  - `newRewardType`: enum[coupon|points|none]，必填
  - `newCouponId`: number，必填/可null，int、>0，默认 null
  - `newPoints`: number，必填，int、min=0、max=100000000，默认 0
- 响应顶层字段：`（非内联 object，见源码）`

### setReferralRuleActive

启用或停用一条好朋友计划规则。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listReferrals

推荐记录列表（推荐人、新会员与双方奖励）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`referrals`

### getMarketingCalendar

营销日历：汇总优惠券有效期、抢购、抽奖的时间段事件（含进行中/即将开始/已结束状态）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `today`: string，必填，max=10、trim，默认 ""
- 响应顶层字段：`events`

### getMarketingStats

营销汇总：优惠券发放/核销、进行中抢购、待提货订金、抽奖参与等关键数字。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`coupon_count`、`issued_count`、`used_count`、`unused_count`、`coupon_discount_cents`、`flash_active`、`flash_sold_qty`、`booking_held_cents`、`booking_held_count`、`lottery_draws`、`referral_count`

## 9. 运营动作（48 个）

投诉评价、巡店自检（含整改复核）、销售激励、门店运营（高峰预警/暂离/签到/陈列/乐捐）、任务、兼职、三方商户、识别码加单统计、服务运营排行。

### listOpsComplaints

列出客户投诉，可按门店与处理状态筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `status`: enum[all|pending|processing|resolved]，必填，默认 "all"
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`complaints`、`pending_count`、`processing_count`、`resolved_count`

### saveOpsComplaint

登记客户投诉，或更新已有投诉（处理人、处理结果、状态、定性分类、责任地区、扣分值）。可关联会员与销售单；定性为有效投诉时扣分值计入服务运营排行，未传扣分值时取排行配置的默认值，无效/未定性不扣分。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `storeId`: number，必填，int、>0
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `customerName`: string，必填，max=40、trim，默认 ""
  - `customerPhone`: string，必填，max=20、trim，默认 ""
  - `orderId`: number，必填/可null，int、>0，默认 null
  - `type`: string，必填，min=1、max=20、trim
  - `content`: string，必填，min=1、max=1000、trim
  - `handlerName`: string，必填，max=40、trim，默认 ""
  - `result`: string，必填，max=1000、trim，默认 ""
  - `status`: enum[pending|processing|resolved]，必填，默认 "pending"
  - `classification`: enum[, |, ]，必填，默认 ""
  - `respArea`: enum[store|region]，必填，默认 "store"
  - `deductionPoints`: number，必填/可null，min=0、max=100000，默认 null
- 响应顶层字段：`complaint`

### getOpsRankConfig

读取服务运营排行配置：有效投诉的默认扣分值（未配置过时返回系统默认 1 分）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`default_deduction_points`

### saveOpsRankConfig

保存服务运营排行配置：有效投诉的默认扣分值（登记有效投诉未填扣分时按此值计）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `defaultDeductionPoints`: number，必填，min=0、max=100000
- 响应顶层字段：`default_deduction_points`

### listOpsReviewTags

列出商户自定义的评价标签。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`tags`

### saveOpsReviewTag

新增或修改评价标签（名称、好评向/差评向、启停）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=20、trim
  - `sentiment`: enum[positive|negative]，必填，默认 "positive"
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`tag`

### listOpsReviews

列出客户评价，可按门店筛选，并给出评价数与平均分。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`reviews`、`count`、`avg_rating`

### saveOpsReview

登记客户评价（关联订单、1-5 星评分、评价内容、评价标签）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `customerName`: string，必填，max=40、trim，默认 ""
  - `orderId`: number，必填/可null，int、>0，默认 null
  - `rating`: number，必填，int、min=1、max=5
  - `content`: string，必填，max=1000、trim，默认 ""
  - `tags`: array<string>，必填，min=1、max=20、trim，默认 []
- 响应顶层字段：`review`

### getOpsReviewStats

客户评价得分统计：按门店汇总指定日期范围内的评价数、平均分与星级分布（日期按查看者时区分日）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `from`: string，必填
  - `to`: string，必填
  - `tzOffsetMinutes`: number，必填，int、max=840，默认 480
- 响应顶层字段：`total_count`、`total_avg`、`stores`、`tag_counts`

### listOpsCheckItems

列出巡店/自检检查项目配置。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`items`

### saveOpsCheckItem

新增或修改巡店/自检检查项目（名称、满分、适用类型、启停）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `maxScore`: number，必填，int、min=1、max=100
  - `kind`: enum[both|inspect|self]，必填，默认 "both"
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`item`

### listOpsInspections

列出巡店/自检记录，可按类型与门店筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `kind`: enum[all|inspect|self]，必填，默认 "all"
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`inspections`

### saveOpsInspection

登记巡店或自检记录：逐项打分（分数钳制在 0~满分内），服务端汇总总分，并记录发现的问题。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `kind`: enum[inspect|self]，必填
  - `inspectorName`: string，必填，min=1、max=40、trim
  - `items`: array<object{item, score, max, note}>，必填，int、min=1、max=40、trim，默认 ""
  - `issues`: string，必填，max=1000、trim，默认 ""
- 响应顶层字段：`inspection`

### reviewOpsInspection

给自检记录登记复核：复核人、复核时间（服务端记当前时间）、复核结果（通过/不通过），全程留痕可改。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `inspectionId`: number，必填，int、>0
  - `reviewerName`: string，必填，min=1、max=40、trim
  - `result`: enum[pass|fail]，必填
- 响应顶层字段：`inspection`

### createOpsRectification

为巡店记录新建整改项：整改问题（默认带出巡店发现的问题）、整改人、整改期限；状态从待整改开始。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `inspectionId`: number，必填，int、>0
  - `problem`: string，必填，max=1000、trim，默认 ""
  - `assigneeName`: string，必填，max=40、trim，默认 ""
  - `dueAt`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`rectification`

### listOpsRectifications

列出巡店整改项，可按门店/状态筛选；超时未完成的排在最前并标记 overdue。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `status`: enum[all|pending|doing|review|done]，必填，默认 "all"
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`rectifications`、`overdue_count`

### updateOpsRectification

推进巡店整改项：assign 指派整改（待整改→整改中）、submit 提交整改（→待验收，记整改时间）、accept 验收（通过→已完成，不通过→退回整改中，记验收人/时间/结果）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `op`: enum[assign|submit|accept]，必填
  - `assigneeName`: string，必填，max=40、trim，默认 ""
  - `dueAt`: number，必填/可null，int、>0，默认 null
  - `acceptorName`: string，必填，max=40、trim，默认 ""
  - `acceptResult`: enum[pass|fail]，必填/可null，默认 null
- 响应顶层字段：`rectification`

### getOpsRanking

服务运营排行（按时间段）：服务运营分 = 100 − 评价扣分 − 投诉扣分 + 运营管控加减分，按服务运营分倒序并给名次。评价扣分 = 每条评价 (5 − 星级) 分合计；投诉扣分 = 有效投诉扣分值合计；运营管控加减分 = 激励发放笔数（+1/笔）− 乐捐捐入笔数（−1/笔，处罚类管控记录）；巡店得分 = 巡店平均得分率（沿用巡店口径，单列不进公式）。不传时间段时统计全部。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `from`: string，必填/可null，默认 null
  - `to`: string，必填/可null，默认 null
  - `tzOffsetMinutes`: number，必填，int、max=840，默认 480
- 响应顶层字段：`stores`

### getRecogCodeStats

识别码加单统计：按店员识别码汇总指定时间段内带店员的已付款零售订单（订单数/销售额/毛利，毛利 = 销售额 − 明细成本，与报表口径一致）；分销单与运营商业务单不在订单表内、天然不计入；未记店员或店员未设识别码的订单单列计数不进汇总。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `from`: string，必填
  - `to`: string，必填
  - `tzOffsetMinutes`: number，必填，int、max=840，默认 480
  - `keyword`: string，必填，max=40、trim，默认 ""
- 响应顶层字段：`rows`、`total_orders`、`total_sales_cents`、`total_gross_cents`、`unrecorded_orders`

### listOpsIncentivePlans

列出销售激励方案。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`plans`

### saveOpsIncentivePlan

新增或修改销售激励方案：按销售额/销量设门槛，奖励方式为达标固定额、按销售额比例或按件计。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `basis`: enum[sales|qty]，必填
  - `mode`: enum[flat|percent|perunit]，必填
  - `thresholdYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `thresholdQty`: number，必填，int、min=0、max=1000000，默认 0
  - `rewardYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `rateBp`: number，必填，int、min=0、max=10000，默认 0
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`plan`

### generateOpsIncentivePayouts

按方案生成激励发放：统计指定门店在统计月份的已付款销售额/销量，未达门槛直接报错；达标后按方案算出每人奖励，为每位员工生成发放记录并记「销售激励支出」财务流水。发放口径仍为门店团队业绩（选中的每位员工各发一份）；按店员的个人业绩在报表模块按订单店员字段统计，2026-12-05 前的历史订单无店员记录、仍按门店团队口径。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `planId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `period`: string，必填
  - `staffNames`: array<string>，必填，min=1、max=40、trim
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=200、trim，默认 ""
  - `tzOffsetMinutes`: number，必填，int、max=840，默认 480
- 响应顶层字段：`metric_cents`、`metric_qty`、`amount_each_cents`、`payouts`
- 触发 postFlow 资金流水类别：`销售激励支出`（见附录 C 科目映射）

### listOpsIncentivePayouts

列出激励发放记录与发放总额，可按方案、月份筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `planId`: number，必填/可null，int、>0，默认 null
  - `period`: string，必填，max=7，默认 ""
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`payouts`、`total_cents`

### listOpsPeakConfigs

列出门店高峰预警配置。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`configs`

### saveOpsPeakConfig

新增或修改门店高峰预警配置（高峰时段与客流预警阈值）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `storeId`: number，必填，int、>0
  - `startTime`: string，必填
  - `endTime`: string，必填
  - `thresholdCount`: number，必填，int、min=1、max=100000
  - `note`: string，必填，max=200、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`config`

### listOpsLeaves

列出员工暂离登记，可按门店筛选；附暂离中人数与今日暂离人次/总时长统计。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 100
  - `tzOffsetMinutes`: number，必填，int、max=840，默认 480
- 响应顶层字段：`leaves`、`away_count`、`today_count`、`today_minutes`

### startOpsLeave

登记员工暂离（开始时间默认为当前时刻）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `staffName`: string，必填，min=1、max=40、trim
  - `reason`: string，必填，max=200、trim，默认 ""
  - `startAt`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`leave`

### endOpsLeave

结束员工暂离（回岗），记录结束时刻。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### listOpsCheckins

列出外出签到记录，可按门店筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`checkins`

### saveOpsCheckin

登记一条外出签到（签到时刻为当前时间）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `staffName`: string，必填，min=1、max=40、trim
  - `place`: string，必填，min=1、max=100、trim
  - `purpose`: string，必填，max=100、trim，默认 ""
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`checkin`

### listOpsDisplayItems

列出陈列物料登记。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`items`

### saveOpsDisplayItem

新增或修改陈列物料登记。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `spec`: string，必填，max=60、trim，默认 ""
  - `note`: string，必填，max=200、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`item`

### listOpsDisplayChecks

列出门店陈列检查记录（含每项合格/不合格结果）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`checks`

### saveOpsDisplayCheck

登记一次门店陈列检查：逐项物料标合格/不合格并备注（物料名按登记快照保存）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `checkerName`: string，必填，min=1、max=40、trim
  - `results`: array<object{itemId, ok, note}>，必填，int、>0、min=1、max=200、trim，默认 ""
  - `note`: string，必填，max=500、trim，默认 ""
- 响应顶层字段：`check`

### listOpsDonations

列出乐捐登记，并汇总捐入、支出与结余（与财务流水同源口径）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`donations`、`in_cents`、`out_cents`、`balance_cents`

### saveOpsDonation

登记一笔乐捐（捐入或支出），同步记入财务流水（乐捐收入/乐捐支出）并生成凭证。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `direction`: enum[in|out]，必填
  - `personName`: string，必填，min=1、max=40、trim
  - `amountYuan`: number，必填，min=0、max=1000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `reason`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`donation`

### listOpsTasks

列出任务，可按状态与门店筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: enum[all|todo|doing|done]，必填，默认 "all"
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`tasks`、`todo_count`、`doing_count`、`done_count`

### saveOpsTask

派发新任务，或修改任务（标题、内容、负责人、门店、截止时间）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `title`: string，必填，min=1、max=80、trim
  - `detail`: string，必填，max=1000、trim，默认 ""
  - `assigneeName`: string，必填，min=1、max=40、trim
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `dueAt`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`task`

### setOpsTaskStatus

变更任务状态；标记已完成时记录完成时刻与完成说明（留痕），退回待办/进行中时清空完成信息。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `status`: enum[todo|doing|done]，必填
  - `completeNote`: string，必填，max=500、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### listOpsPtActivities

列出兼职招聘活动。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`activities`

### saveOpsPtActivity

新增或修改兼职招聘活动（标题、门店、用工日期、人数、报酬说明、状态）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `title`: string，必填，min=1、max=80、trim
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `workDate`: string，必填，max=10、trim，默认 ""
  - `headcount`: number，必填，int、min=0、max=1000，默认 0
  - `payNote`: string，必填，max=100、trim，默认 ""
  - `status`: enum[recruiting|ongoing|done]，必填，默认 "recruiting"
  - `note`: string，必填，max=500、trim，默认 ""
- 响应顶层字段：`activity`

### listOpsParttimers

列出兼职库（兼职人员登记）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`parttimers`

### saveOpsParttimer

登记或修改兼职人员（姓名、电话、技能、可工作时间）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=40、trim
  - `phone`: string，必填，max=20、trim，默认 ""
  - `skills`: string，必填，max=200、trim，默认 ""
  - `availableTime`: string，必填，max=200、trim，默认 ""
  - `note`: string，必填，max=500、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`parttimer`

### listOpsThirdMerchants

列出三方合作商户配置，附每个商户的三方订单数与金额汇总。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`merchants`

### saveOpsThirdMerchant

新增或修改三方合作商户配置（名称、渠道、联系人、电话）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `channel`: string，必填，max=40、trim，默认 ""
  - `contact`: string，必填，max=40、trim，默认 ""
  - `phone`: string，必填，max=20、trim，默认 ""
  - `note`: string，必填，max=500、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`merchant`

### listOpsThirdOrders

查询三方渠道订单，可按三方商户与状态筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `merchantId`: number，必填/可null，int、>0，默认 null
  - `status`: enum[all|pending|done|cancelled]，必填，默认 "all"
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`orders`、`total_cents`

### saveOpsThirdOrder

登记或修改一笔三方渠道订单（外部单号、客户、商品、金额、状态）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `merchantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `externalNo`: string，必填，max=60、trim，默认 ""
  - `customerName`: string，必填，max=40、trim，默认 ""
  - `customerPhone`: string，必填，max=20、trim，默认 ""
  - `productDesc`: string，必填，max=200、trim，默认 ""
  - `amountYuan`: number，必填，min=0、max=100000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `status`: enum[pending|done|cancelled]，必填，默认 "pending"
  - `note`: string，必填，max=500、trim，默认 ""
- 响应顶层字段：`order`

### getOpsStats

运营概览数字：待处理投诉、评价平均分、巡店次数、未完成任务、激励累计发放、乐捐结余、三方待处理订单。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`pending_complaints`、`review_count`、`review_avg`、`inspection_count`、`open_tasks`、`incentive_paid_cents`、`donation_balance_cents`、`third_pending`

## 10. 资产动作（19 个）

固定资产（折旧/变动/售出）、办公用品（库存/领用/变动）、资产统计。

### listAssetProducts

列出资产商品目录（kind=fixed 固定资产商品 / office 办公用品商品），登记资产时可从目录带出。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `kind`: enum[fixed|office]，必填
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`products`

### saveAssetProduct

新增或修改一条资产商品（固定资产商品或办公用品商品）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `kind`: enum[fixed|office]，必填
  - `name`: string，必填，min=1、max=60、trim
  - `category`: string，必填，max=30、trim，默认 ""
  - `spec`: string，必填，max=60、trim，默认 ""
  - `unit`: string，必填，min=1、max=10、trim
  - `refPriceYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
- 响应顶层字段：`product`

### setAssetProductActive

启用或停用一条资产商品。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### registerFixedAsset

登记一台固定资产（直线法折旧），同步记「资产购入」财务流水与凭证，并留一条购入变动记录。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `productId`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `category`: string，必填，max=30、trim，默认 ""
  - `purchaseDate`: string，必填
  - `originalYuan`: number，必填，min=0、max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `lifeYears`: number，必填，int、min=1、max=50
  - `residualBp`: number，必填，int、min=0、max=9000，默认 500
  - `storeId`: number，必填，int、>0
  - `custodianName`: string，必填，max=40、trim，默认 ""
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`asset`
- 触发 postFlow 资金流水类别：`资产购入`（见附录 C 科目映射）

### listFixedAssets

列出固定资产，可按门店、状态、类别筛选；每台带累计折旧（已计提）与净值。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `status`: string，必填，max=20、trim，默认 ""
  - `category`: string，必填，max=30、trim，默认 ""
  - `limit`: number，必填，int、>0、max=300，默认 200
- 响应顶层字段：`assets`

### listMyFixedAssets

列出当前登录人保管的固定资产（保管人姓名与登录账号姓名一致，在用/闲置/维修中）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`assets`、`custodian_name`

### postDepreciation

按月计提固定资产折旧（直线法）至指定月份：补齐每台资产尚未计提的月份，每台资产本次计提合计记一笔「固定资产折旧」财务流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `period`: string，必填
- 响应顶层字段：`posted_rows`、`posted_cents`、`asset_count`
- 触发 postFlow 资金流水类别：`固定资产折旧`（见附录 C 科目映射）

### listAssetDepreciations

列出固定资产折旧明细，可按资产或月份筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `assetId`: number，必填/可null，int、>0，默认 null
  - `period`: string，必填，max=7、trim，默认 ""
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`rows`、`total_cents`

### changeFixedAsset

固定资产变动：调拨（换门店）/送修/维修完成（可记维修费）/报废（按净值记报废损失）/状态变更（闲置/重新启用），全部留痕。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `assetId`: number，必填，int、>0
  - `type`: enum[transfer|repair|repair_done|scrap|status]，必填
  - `toStoreId`: number，必填/可null，int、>0，默认 null
  - `statusTarget`: enum[in_use|idle]，必填/可null，默认 null
  - `costYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `detail`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`asset`
- 触发 postFlow 资金流水类别：`资产报废损失`, `资产维修支出`（见附录 C 科目映射）

### sellFixedAsset

出售一台固定资产：生成售出明细，售出收入记「资产售出收入」财务流水，资产状态置为已售出。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `assetId`: number，必填，int、>0
  - `saleDate`: string，必填
  - `priceYuan`: number，必填，min=0、max=100000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `buyer`: string，必填，max=60、trim，默认 ""
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`sale`
- 触发 postFlow 资金流水类别：`资产售出收入`（见附录 C 科目映射）

### listAssetChanges

列出固定资产变动明细（购入/调拨/维修/报废/售出/状态），可按资产或类型筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `assetId`: number，必填/可null，int、>0，默认 null
  - `type`: string，必填，max=20、trim，默认 ""
  - `limit`: number，必填，int、>0、max=300，默认 200
- 响应顶层字段：`changes`

### listAssetSales

列出固定资产售出明细（售价、出售时净值、买方、收款账户）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=300，默认 200
- 响应顶层字段：`sales`、`total_price_cents`

### listOfficeSupplies

列出办公用品库存（按门店），带每项库存总值。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=300，默认 200
- 响应顶层字段：`supplies`、`total_value_cents`

### registerOfficeSupply

登记办公用品入库（名称、规格、数量、单价、存放门店），记一条入库变动；选了付款账户时同步记「办公用品购入」财务流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `productId`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `spec`: string，必填，max=60、trim，默认 ""
  - `storeId`: number，必填，int、>0
  - `qty`: number，必填，int、min=1、max=1000000
  - `priceYuan`: number，必填，min=0、max=1000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`supply`
- 触发 postFlow 资金流水类别：`办公用品购入`（见附录 C 科目映射）

### adjustOfficeSupply

办公用品库存调整：restock 入库 / stocktake 盘点（按盘点数校准）/ loss 报损，全部记变动记录；入库选账户时记「办公用品购入」流水。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `supplyId`: number，必填，int、>0
  - `type`: enum[restock|stocktake|loss]，必填
  - `qty`: number，必填，int、min=0、max=1000000
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`supply`
- 触发 postFlow 资金流水类别：`办公用品购入`（见附录 C 科目映射）

### useOfficeSupply

办公用品领用：扣减库存，生成领用记录与领用变动记录；库存不足直接拦截。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `supplyId`: number，必填，int、>0
  - `userName`: string，必填，min=1、max=40、trim
  - `qty`: number，必填，int、min=1、max=1000000
  - `useDate`: string，必填
  - `purpose`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`usage`

### listOfficeUsages

列出办公用品领用记录，可按用品筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `supplyId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=300，默认 200
- 响应顶层字段：`usages`

### listOfficeMovements

列出办公用品变动记录（入库/领用/盘点/报损），可按用品或类型筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `supplyId`: number，必填/可null，int、>0，默认 null
  - `type`: string，必填，max=20、trim，默认 ""
  - `limit`: number，必填，int、>0、max=300，默认 200
- 响应顶层字段：`movements`

### getAssetStats

资产统计：固定资产总值/累计折旧/净值、办公用品库存总值，并按门店汇总（在用口径，不含已售出与已报废）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`fixed_count`、`fixed_original_cents`、`fixed_accrued_cents`、`fixed_net_cents`、`scrapped_count`、`sold_count`、`sold_income_cents`、`office_kinds`、`office_qty`、`office_value_cents`、`stores`

## 11. 售后动作（35 个）

售后单（维修/退换）、厂家单（含买断）、维修报价、转地区、旧件（库存/转售）、折退规则、价格保护。

### listAfterSalesOrders

售后单列表：可按类型（维修/退货/换货）、状态、门店、时间段、关键词筛选；buyoutOnly 时只列厂家买断单（待厂家买断）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `kind`: enum[repair|return|exchange|all]，必填，默认 "all"
  - `status`: string，必填，max=30、trim，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `buyoutOnly`: boolean，必填，默认 false
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `limit`: number，必填，int、min=1、max=500，默认 200
- 响应顶层字段：`orders`

### createAfterSalesOrder

添加售后单：维修单（故障描述/类型/报价）或退换单（退货/换货，可挂折退规则）；可关联销售订单、会员与商品串号。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `kind`: enum[repair|return|exchange]，必填，默认 "repair"
  - `customerName`: string，必填，min=1、max=40、trim
  - `customerPhone`: string，必填，max=30、trim，默认 ""
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `salesOrderId`: number，必填/可null，int、>0，默认 null
  - `productId`: number，必填/可null，int、>0，默认 null
  - `productName`: string，必填，max=80、trim，默认 ""
  - `imei`: string，必填，max=40、trim，默认 ""
  - `faultType`: string，必填，max=40、trim，默认 ""
  - `faultDesc`: string，必填，max=300、trim，默认 ""
  - `warranty`: string，必填，max=10、trim，默认 ""
  - `quoteYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `refundYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `ruleId`: number，必填/可null，int、>0，默认 null
  - `exchangeProductId`: number，必填/可null，int、>0，默认 null
  - `exchangeImei`: string，必填，max=40、trim，默认 ""
  - `exchangeDiffYuan`: number，必填，max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`id`、`order_no`

### updateAfterSalesOrder

更新售后单：检测结果、维修报价、维修费用、配件成本、收款账户，或标记/取消厂家买断。已记账的金额不可再改。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `inspectionResult`: string，必填/可null，max=300、trim，默认 null
  - `faultType`: string，必填/可null，max=40、trim，默认 null
  - `warranty`: string，必填/可null，max=10、trim，默认 null
  - `quoteYuan`: number，必填/可null，min=0、max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `feeYuan`: number，必填/可null，min=0、max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `partsCostYuan`: number，必填/可null，min=0、max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `refundYuan`: number，必填/可null，min=0、max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `exchangeDiffYuan`: number，必填/可null，max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `buyout`: boolean，必填/可null，默认 null
  - `buyoutFactory`: string，必填/可null，max=60、trim，默认 null
  - `buyoutYuan`: number，必填/可null，min=0、max=10000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `note`: string，必填/可null，max=200、trim，默认 null
- 响应顶层字段：`（非内联 object，见源码）`

### setAfterSalesStatus

推进售后单状态（待检测→待报价→待维修→维修中→待取机→已完成，或取消）。完成维修单时自动记维修收款与配件支出；完成退换单时自动冲减原订单并回库。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `status`: enum[pending_check|pending_quote|pending_repair|repairing|pending_pickup|done|cancelled]，必填
- 响应顶层字段：`（非内联 object，见源码）`

### transferAfterSales

维修单转地区：发起转出（转本商户其他门店或外部地区维修中心），记录进入待接收，售后单标记已转出；转入方接收后才变更归属门店并继续维修流程。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `toStoreId`: number，必填/可null，int、>0，默认 null
  - `toLabel`: string，必填，max=80、trim，默认 ""
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### receiveAsTransfer

转地区接收确认：转入方确认接收后，售后单归属变更到转入门店（或记外部维修中心位置），继续维修流程。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### cancelAsTransfer

撤销一条待接收的转地区记录：售后单恢复在原门店继续处理，撤销留痕可查。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### listAfterSalesTransfers

维修单转地区记录列表：可按售后单、转出/转入地区、接收状态、保修状态、商品类型、提交时间段筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `asOrderId`: number，必填/可null，int、>0，默认 null
  - `fromStoreId`: number，必填/可null，int、>0，默认 null
  - `toStoreId`: number，必填/可null，int、>0，默认 null
  - `status`: string，必填，max=20、trim，默认 ""
  - `warranty`: string，必填，max=10、trim，默认 ""
  - `productType`: string，必填，max=40、trim，默认 ""
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `limit`: number，必填，int、min=1、max=500，默认 200
- 响应顶层字段：`transfers`

### convertAfterSalesToStock

售后转库存：已完成的售后单机器转回销售库存（生成二手机商品+串号）或回收库存（进回收库存逐台管理）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `target`: enum[sales|recycle]，必填
  - `priceYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `costYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `name`: string，必填，max=80、trim，默认 ""
- 响应顶层字段：`converted_id`
- 触发 postFlow 资金流水类别：`二手机`（见附录 C 科目映射）

### listFactoryOrders

厂家单（返厂维修）列表：可按状态（已寄出/维修中/已返回）、门店、关键词（厂家/厂家单号/快递单号/售后单号）筛选；与厂家买断列表共用同一批记录。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: string，必填，max=30、trim，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `limit`: number，必填，int、min=1、max=500，默认 200
- 响应顶层字段：`factory_orders`

### createFactoryOrder

厂家单录入：登记返厂维修（厂家、厂家单号、寄出日期、快递单号、返厂原因），可带配件明细（名称/规格/条码/sku/成本/费用/数量）与接件人/维修人，直接进入厂家买断跟踪（未买断）。可关联一张售后单。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `asOrderId`: number，必填/可null，int、>0，默认 null
  - `factoryName`: string，必填，min=1、max=60、trim
  - `factoryNo`: string，必填，max=60、trim，默认 ""
  - `channel`: string，必填，max=40、trim，默认 ""
  - `warranty`: string，必填，max=10、trim，默认 ""
  - `sentDate`: string，必填，max=10、trim，默认 ""
  - `expressNo`: string，必填，max=60、trim，默认 ""
  - `reason`: string，必填，max=300、trim，默认 ""
  - `partName`: string，必填，max=60、trim，默认 ""
  - `partSpec`: string，必填，max=60、trim，默认 ""
  - `barcode`: string，必填，max=60、trim，默认 ""
  - `productId`: number，必填/可null，int、>0，默认 null
  - `partCostYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `partFeeYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `qty`: number，必填，int、min=1、max=10000，默认 1
  - `receiverName`: string，必填，max=40、trim，默认 ""
  - `repairerName`: string，必填，max=40、trim，默认 ""
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`id`

### listFactoryBuyouts

厂家买断跟踪列表：与厂家单列表同一批记录，可按门店、厂家单号、买断状态（未买断/已买断）、接件时间段筛选；含配件与金额明细字段。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `factoryNo`: string，必填，max=60、trim，默认 ""
  - `buyoutStatus`: string，必填，max=20、trim，默认 ""
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `limit`: number，必填，int、min=1、max=500，默认 200
- 响应顶层字段：`buyouts`

### buyoutFactoryOrders

批量买断厂家单：逐单填买断金额、统一买断日期，确认后状态变为已买断，买断金额记入财务「厂家买断结算」（应收待结算）并同步关联售后单的买断标记；已买断的单跳过并报错提示。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `items`: array<object{id, buyoutYuan}>，必填，int、>0、min=0、max=10000000
  - `buyoutDate`: string，必填，max=10、trim，默认 ""
- 响应顶层字段：`bought`、`total_cents`
- 触发 postFlow 资金流水类别：`厂家买断结算`（见附录 C 科目映射）

### setFactoryOrderStatus

跟踪厂家单返厂状态：已寄出 → 维修中 → 已返回（返回时记返回日期）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `status`: enum[sent|repairing|returned]，必填
  - `returnDate`: string，必填，max=10、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### listAsQuotes

维修报价查询：按门店（通用报价一并返回）、机型、故障类型、配件名称、分类查标准报价表；关联配件商品时带出实时库存与图片。接件开维修单时按机型+故障类型查同一接口带入报价。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `model`: string，必填，max=60、trim，默认 ""
  - `faultType`: string，必填，max=40、trim，默认 ""
  - `partName`: string，必填，max=60、trim，默认 ""
  - `category`: string，必填，max=40、trim，默认 ""
  - `includeInactive`: boolean，必填，默认 false
  - `limit`: number，必填，int、min=1、max=500，默认 200
- 响应顶层字段：`quotes`
- ⚠️ 含文件/blob 操作（见附录 E）。

### saveAsQuote

新增/修改维修报价（机型 + 故障类型 + 报价，可拆配件费与人工费；可限定适用门店、关联配件商品 sku、填配件名称/规格/分类）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `model`: string，必填，min=1、max=60、trim
  - `faultType`: string，必填，min=1、max=40、trim
  - `productId`: number，必填/可null，int、>0，默认 null
  - `partName`: string，必填，max=60、trim，默认 ""
  - `spec`: string，必填，max=60、trim，默认 ""
  - `category`: string，必填，max=40、trim，默认 ""
  - `quoteYuan`: number，必填，min=0、max=1000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `partsYuan`: number，必填，min=0、max=1000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `laborYuan`: number，必填，min=0、max=1000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`id`

### uploadAsQuoteImage

给一条维修报价上传配件图片（存入本系统文件存储，替换旧图）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `quoteId`: number，必填，int、>0
  - `dataBase64`: string，必填，min=1
  - `mimeType`: string，必填，max=60、trim，默认 "image/jpeg"
- 响应顶层字段：`（非内联 object，见源码）`
- ⚠️ 含文件/blob 操作（见附录 E）。

### clearAsQuoteImage

删除一条维修报价的配件图片。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `quoteId`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`
- ⚠️ 含文件/blob 操作（见附录 E）。

### setAsQuoteActive

启用/停用一条维修报价。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listOldParts

旧件库存列表：维修换下来的旧配件（名称、sku、序列号、成本、保修状态、回收人、来源售后单、状态），可按状态/门店/保修状态/回收时间段/关键词筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: string，必填，max=30、trim，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `warranty`: string，必填，max=10、trim，默认 ""
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `limit`: number，必填，int、min=1、max=500，默认 200
- 响应顶层字段：`parts`

### createOldPart

旧件入库：登记维修换下来的旧配件（可填 sku、序列号、旧件成本、保修状态、回收人），可关联来源售后单。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `asOrderId`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `spec`: string，必填，max=60、trim，默认 ""
  - `productId`: number，必填/可null，int、>0，默认 null
  - `serial`: string，必填，max=60、trim，默认 ""
  - `costYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `warranty`: string，必填，max=10、trim，默认 ""
  - `collector`: string，必填，max=40、trim，默认 ""
  - `qty`: number，必填，int、min=1、max=10000，默认 1
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`id`

### setOldPartStatus

变更旧件状态：报废 / 再利用（售罄由转售自动置位）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `status`: enum[in_stock|scrapped|used]，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listOldPartSales

旧件转售列表：旧件出售记录（渠道、资金账户、成本、保修状态、操作人、回收人/回收时间/转售时间），可按门店、旧件名称、回收时间段、转售渠道、资金账户筛选；同时返回在库旧件的总库存量与总成本金额（页脚口径）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `channel`: string，必填，max=40、trim，默认 ""
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
  - `limit`: number，必填，int、min=1、max=500，默认 200
- 响应顶层字段：`sales`、`total_stock_qty`、`total_stock_cost_cents`

### sellOldPart

旧件转售：出售在库旧件（填转售渠道、资金账户、转售金额），扣减库存，售罄自动置已转售状态，出售收入记「旧件转售收入」财务流水入账到所选资金账户，操作人留痕。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `partId`: number，必填，int、>0
  - `qty`: number，必填，int、min=1、max=10000，默认 1
  - `priceYuan`: number，必填，min=0、max=10000000（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `buyer`: string，必填，max=40、trim，默认 ""
  - `channel`: string，必填，max=40、trim，默认 ""
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `saleDate`: string，必填，max=10、trim，默认 ""
- 响应顶层字段：`id`
- 触发 postFlow 资金流水类别：`旧件转售收入`（见附录 C 科目映射）

### listDiscountRules

售后折退配置列表：折价退换规则（适用类别、购买天数内、按原价折价率）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`rules`

### saveDiscountRule

新增/修改折退规则：购买 days_limit 天内、指定类别按原价 rate 折价退回。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `category`: string，必填，max=40、trim，默认 ""
  - `daysLimit`: number，必填，int、min=0、max=3650，默认 0
  - `ratePercent`: number，必填，min=0、max=100
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`id`

### setDiscountRuleActive

启用/停用一条折退规则。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### listPriceRules

价格保护规则列表：购机后 days 天内同商品降价可补差价。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `includeInactive`: boolean，必填，默认 true
- 响应顶层字段：`rules`

### savePriceRule

新增/修改价格保护规则（购机天数、适用类别）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `days`: number，必填，int、min=1、max=3650
  - `category`: string，必填，max=40、trim，默认 ""
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`id`

### setPriceRuleActive

启用/停用一条价格保护规则。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### generatePricePayouts

按价格保护规则生成补差记录：扫描规则天数内已付款销售单，商品现价低于购买价的明细行生成待发放补差（同规则同明细不重复生成）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `ruleId`: number，必填，int、>0
- 响应顶层字段：`created`

### listPricePayouts

价格保护发放（补差）记录列表：可按状态、门店筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: string，必填，max=30、trim，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、min=1、max=500，默认 200
- 响应顶层字段：`payouts`

### payPricePayout

发放价格保护补差：金额记「价格保护支出」财务流水，记录置已发放。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`价格保护支出`（见附录 C 科目映射）

### cancelPricePayout

取消一条待发放的价格保护补差记录（不记账）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### getAfterSalesStats

售后统计：售后单数、维修收入、配件成本、退换单数与退款、待处理单数、厂家买断数，并按门店汇总；可按门店与时间段筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、>=0，默认 0
  - `toMs`: number，必填，int、>=0，默认 0
- 响应顶层字段：`total_count`、`repair_count`、`repair_income_cents`、`parts_cost_cents`、`return_exchange_count`、`refund_cents`、`pending_count`、`done_count`、`buyout_count`、`factory_open_count`、`old_part_sale_cents`、`price_payout_cents`、`stores`

## 12. 采购优化动作（23 个）

采购单列表、价保返利政策/单据、预挂确认、门店要货、待备货（采购/调拨）。

### listPurchases

列出采购入库单（可按门店过滤）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=100，默认 30
- 响应顶层字段：`purchases`

### listPurPolicies

列出价保返利政策（可按状态/业务筛选），含关联返利价保单数。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: string，必填，max=10、trim，默认 ""
  - `kind`: string，必填，max=10、trim，默认 ""
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`policies`

### savePurPolicy

新建或编辑价保返利政策（政策编号自动生成；已作废政策不可编辑）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=80、trim
  - `supplier`: string，必填，max=60、trim，默认 ""
  - `statSupplier`: string，必填，max=60、trim，默认 ""
  - `policyType`: enum[ST|SO]，必填，默认 "ST"
  - `kind`: enum[rebate|price]，必填，默认 "rebate"
  - `mode`: enum[fixed|target]，必填，默认 "fixed"
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `effectiveFrom`: string，必填，max=10、trim，默认 ""
  - `effectiveTo`: string，必填，max=10、trim，默认 ""
  - `scopeType`: enum[product|category]，必填，默认 "product"
  - `scopeValue`: string，必填，max=2000、trim，默认 ""
  - `productType`: string，必填，max=30、trim，默认 ""
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### setPurPolicyStatus

变更价保返利政策状态：完成（done）/ 作废（voided）/ 恢复进行中（active）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `status`: enum[active|done|voided]，必填
- 响应顶层字段：`（非内联 object，见源码）`

### copyPurPolicy

复制一条价保返利政策为新的进行中政策（新政策编号）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### listPurPolicyProducts

查看价保返利政策的生效商品明细（按政策的商品/分类范围实时解析）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `policyId`: number，必填，int、>0
- 响应顶层字段：`products`

### listPurCashbacks

列出返利价保单（商品明细维度，可按状态/业务类型/门店筛选）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: string，必填，max=12、trim，默认 ""
  - `bizType`: string，必填，max=10、trim，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`cashbacks`

### savePurCashback

新建或编辑返利价保单（仅草稿可编辑；总调减金额 = 调减金额 × 数量，预挂金额默认等于总调减金额）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `policyId`: number，必填/可null，int、>0，默认 null
  - `title`: string，必填，max=80、trim，默认 ""
  - `storeId`: number，必填，int、>0
  - `bizType`: enum[rebate|price]，必填，默认 "rebate"
  - `supplier`: string，必填，max=60、trim，默认 ""
  - `productType`: string，必填，max=30、trim，默认 ""
  - `productId`: number，必填/可null，int、>0，默认 null
  - `productName`: string，必填，max=80、trim，默认 ""
  - `spec`: string，必填，max=60、trim，默认 ""
  - `brand`: string，必填，max=40、trim，默认 ""
  - `serialNo`: string，必填，max=500、trim，默认 ""
  - `unitAdjYuan`: number，必填，min=0、max=10000000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `qty`: number，必填，int、min=1、max=100000，默认 1
  - `hangYuan`: number，必填/可null，min=0、max=100000000，默认 null（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
- 响应顶层字段：`（非内联 object，见源码）`

### setPurCashbackStatus

返利价保单流转：提交（草稿→待审核）/ 审核通过（待审核→已审核）/ 驳回（待审核→草稿）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `action`: enum[submit|approve|reject]，必填
- 响应顶层字段：`（非内联 object，见源码）`

### generatePurCashbackFromPolicy

从价保返利政策生成返利价保单草稿：按政策生效商品逐个生成，已有草稿的商品跳过，金额在草稿里补填。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `policyId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
- 响应顶层字段：`ok`、`created`、`skipped`

### processPurCashback

办理返利价保单（已审核→已办理）：预挂金额挂到库存商品/单台机器生成预挂明细，并生成供应商应收（往来）等待逐笔确认核销。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`ok`、`hang_items`、`bill_id`

### listPurHangItems

列出预挂确认明细行（价保版 bizType=price / 返利版 bizType=rebate），含预挂/已确认/待确认金额。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `bizType`: enum[rebate|price]，必填
  - `status`: string，必填，max=10、trim，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=300，默认 200
- 响应顶层字段：`items`

### confirmPurHang

确认预挂金额（逐笔/批量共用）：写确认明细、记财务流水（采购返利确认/采购价保确认）并核销办理时的应收；待确认归零自动完结。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `accountId`: number，必填/可null，int、>0，默认 null
  - `items`: array<object{hangItemId, amountYuan}>，必填，int、>0、min=0、max=100000000
- 响应顶层字段：`（非内联 object，见源码）`

### finishPurHang

批量完结预挂明细：未确认完的差额记为完结差额留痕，状态置已完结（不再产生资金流水）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `ids`: array<number>，必填，int、>0、min=1、max=200
- 响应顶层字段：`（非内联 object，见源码）`

### listPurHangConfirms

列出预挂确认明细（价保版/返利版，按确认时间倒序）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `bizType`: enum[rebate|price]，必填
  - `limit`: number，必填，int、>0、max=300，默认 200
- 响应顶层字段：`confirms`

### listPurStoreRequests

列出门店要货单（含实时库存、全店现货、7 天销量；采购中/调拨中为在途单据量，本系统即时到账恒为 0）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: string，必填，max=12、trim，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`requests`

### createPurStoreRequest

新增门店要货单（待审核）：快照提交时现有库存（订单锁定量本系统恒为 0）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `productId`: number，必填，int、>0
  - `qty`: number，必填，int、min=1、max=100000
  - `statTag`: string，必填，max=40、trim，默认 ""
  - `reason`: string，必填，max=200、trim，默认 ""
  - `note`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### auditPurStoreRequests

批量审核/拒绝门店要货单（审核可逐单改审核数量）；审核通过按审核数量生成待备货。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `ids`: array<number>，必填，int、>0、min=1、max=200
  - `decision`: enum[approve|reject]，必填
  - `quantities`: array<object{id, qty}>，必填，int、>0、min=1、max=100000，默认 []
  - `auditNote`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### listPurPrepare

列出待备货（含需求/已处理/待处理、门店现货、全店现货、7 天销量与可调拨来源门店）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `status`: string，必填，max=10、trim，默认 ""
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`items`

### batchPreparePurchase

待备货批量采购：按待处理量生成采购单并入库到要货门店（成本取商品当前成本价，未付款部分自动记供应商应付；串号商品须逐台填串号）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `supplier`: string，必填，max=60、trim，默认 ""
  - `items`: array<object{prepareId, imeis}>，必填，int、>0、min=1、max=30、trim，默认 []
- 响应顶层字段：`ok`、`purchase_ids`、`total_cents`

### batchPrepareTransfer

待备货批量调拨：从有库存的门店（可指定，未指定取库存最多的一家）调拨到要货门店，串号商品自动挑在库串号；库存不足时按现有量部分调拨。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `items`: array<object{prepareId, fromStoreId}>，必填/可null，int、>0、min=1、max=100，默认 null
- 响应顶层字段：`ok`、`results`

### deletePurPrepare

批量删除待备货记录（源要货单保留，仍可在门店要货里查看）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `ids`: array<number>，必填，int、>0、min=1、max=200
- 响应顶层字段：`（非内联 object，见源码）`

### listTransferSources

列出最近的门店调拨出库流水（供从调拨单生成物流单时选用，含商品、数量、发货/收货门店）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=100，默认 50
- 响应顶层字段：`items`

## 13. 库存优化动作（18 个）

序列号优出规则、安全库存（含历史与预警）、物流单、串号查询。

### listSerials

列出某门店某商品在库的串号（IMEI）。优出标记的机器排在最前，units 带优出标记与库龄，供收银/调拨/分销选串号时优先出优出机器。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `productId`: number，必填，int、>0
- 响应顶层字段：`imeis`、`units`

### listPriorityRules

列出序列号优出配置（含每条规则当前已标记的优出台数）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`rules`

### savePriorityRule

新增或编辑序列号优出配置（字段留空 = 不限；保存后需手动执行才会给库存打优出标记）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `title`: string，必填，min=1、max=60、trim
  - `category`: string，必填，max=30、trim，默认 ""
  - `brand`: string，必填，max=30、trim，默认 ""
  - `productId`: number，必填/可null，int、>0，默认 null
  - `skuId`: string，必填，max=20、trim，默认 ""
  - `imei`: string，必填，max=30、trim，默认 ""
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `supplier`: string，必填，max=60、trim，默认 ""
  - `costRatioPct`: number，必填/可null，min=0、max=1000，默认 null
  - `ageOp`: enum[, |, ]，必填，默认 ""
  - `ageDays`: number，必填，int、min=0、max=3650，默认 0
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`（非内联 object，见源码）`

### setPriorityRuleActive

启用/停用序列号优出配置（停用会清掉该规则打下的优出标记）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### deletePriorityRule

删除序列号优出配置（同时清掉该规则打下的优出标记）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### executePriorityRule

手动执行序列号优出配置：按规则扫描当前在库串号，给命中的机器打上优出标记（出库选串号时优先出）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`ok`、`matched_count`、`rule_count`

### listSafetyStock

列出安全库存配置及其实时现货（现货库存/总现货实时算；本系统采购与调拨即时到账、无在途单据，调拨在途与采购在途恒为 0）。可只看现货低于安全库存的。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `belowOnly`: boolean，必填，默认 false
  - `keyword`: string，必填，max=60、trim，默认 ""
- 响应顶层字段：`items`

### saveSafetyStock

添加或修改安全库存配置（同门店同商品已有配置时更新），并写一条历史记录。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `storeId`: number，必填，int、>0
  - `productId`: number，必填，int、>0
  - `safetyQty`: number，必填，int、min=0、max=1000000
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### importSafetyStock

批量导入安全库存配置（客户端解析 CSV 后逐行提交）：同门店同商品已有配置则更新安全库存数，每行写一条导入历史。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `rows`: array<object{storeId, productId, safetyQty, note}>，必填，int、>0、min=0、max=1000000、trim，默认 ""
- 响应顶层字段：`ok`、`count`

### deleteSafetyStock

批量删除安全库存配置（每条写一条删除历史留痕）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `ids`: array<number>，必填，int、>0、min=1、max=200
- 响应顶层字段：`（非内联 object，见源码）`

### listSafetyStockHistory

查看安全库存历史记录（添加/修改/删除/导入留痕）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=200，默认 80
- 响应顶层字段：`items`

### getSafetyStockAlert

安全库存预警汇总：全商户已配置条数与现货低于安全库存的条数（库存页顶部预警提示用）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`total_configs`、`low_count`

### listLogistics

列出物流单（可按发货门店/收货门店/物流单号/状态/快递方式/提交时间筛选）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `fromStoreId`: number，必填/可null，int、>0，默认 null
  - `toStoreId`: number，必填/可null，int、>0，默认 null
  - `keyword`: string，必填，max=60、trim，默认 ""
  - `status`: string，必填，max=20、trim，默认 ""
  - `method`: string，必填，max=30、trim，默认 ""
  - `fromMs`: number，必填，int、min=0，默认 0
  - `toMs`: number，必填，int、min=0，默认 0
  - `limit`: number，必填，int、>0、max=300，默认 120
- 响应顶层字段：`items`

### createLogistics

新增物流单（物流单号自动生成；类别分自定义物流单/调拨单，调拨单可关联调拨业务单号）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `kind`: enum[custom|transfer]，必填，默认 "custom"
  - `bizNo`: string，必填，max=60、trim，默认 ""
  - `fromStoreId`: number，必填/可null，int、>0，默认 null
  - `toStoreId`: number，必填/可null，int、>0，默认 null
  - `toStoreName`: string，必填，max=60、trim，默认 ""
  - `sender`: string，必填，max=30、trim，默认 ""
  - `receiver`: string，必填，max=30、trim，默认 ""
  - `receiverPhone`: string，必填，max=20、trim，默认 ""
  - `receiverAddress`: string，必填，max=120、trim，默认 ""
  - `method`: string，必填，min=1、max=30、trim
  - `trackingNo`: string，必填，max=40、trim，默认 ""
  - `feeYuan`: number，必填，min=0、max=100000，默认 0（artifact 请求单位：元；服务端 ×100 转分入库；部署 numeric(12,2) 元可直接用）
  - `note`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`ok`、`id`、`no`

### shipLogistics

物流单发货确认（填快递单号与快递状态，状态置已发货）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `trackingNo`: string，必填，max=40、trim，默认 ""
  - `expressStatus`: string，必填，max=30、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### signLogistics

物流单签收确认（状态置已签收）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### cancelLogistics

取消物流单（已签收的不能取消；已结算费用的不能取消）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### settleLogistics

物流单快递费用结算：费用从选定资金账户出账，记入财务「物流费用」流水并生成凭证，物流单置已结算。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
  - `accountId`: number，必填/可null，int、>0，默认 null
- 响应顶层字段：`（非内联 object，见源码）`
- 触发 postFlow 资金流水类别：`物流费用`（见附录 C 科目映射）

## 14. 会员优化动作（21 个）

会员看板、任务中心（含积分流水）、回访任务、学生/政企认证。

### getMemberBoard

会员看板：按现有会员档案与已付款订单实时汇总总数/新增/转化率/活跃/沉睡、等级/渠道/性别/年龄分布、消费会员与按标签的意向分析。可按门店（该门店有消费记录的会员）与时间段（新增口径）筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `fromMs`: number，必填，int、min=0，默认 0
  - `toMs`: number，必填，int、min=0，默认 0
  - `tzOffsetMinutes`: number，必填，int、max=840，默认 480
- 响应顶层字段：`（非内联 object，见源码）`

### listMemberTasks

任务中心：列出任务配置（基础/日常/进阶，含奖励积分与启停），首次读取带入审计口径的 6 个默认任务；传 memberId 时附带该会员各任务的完成状态。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `today`: string，必填，max=10、trim，默认 ""
- 响应顶层字段：`tasks`、`states`

### updateMemberTask

修改任务配置：奖励积分与启停状态。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `taskDefId`: number，必填，int、>0
  - `rewardPoints`: number，必填，int、min=0、max=1000000
  - `active`: boolean，必填
- 响应顶层字段：`task`

### completeMemberTask

登记会员完成任务：可核验的条件（完善资料/地址/首次购买/限时购）由服务端按档案与订单校验，日常任务每日限一次、基础与进阶任务仅一次；通过后自动发放积分并写积分流水与完成记录。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `memberId`: number，必填，int、>0
  - `taskDefId`: number，必填，int、>0
  - `today`: string，必填，min=10、max=10、trim
- 响应顶层字段：`record`、`points`

### listMemberTaskRecords

任务完成明细：可按会员筛选，含任务、奖励积分与完成时间。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`records`

### listMemberPointsFlows

会员积分流水（任务奖励等留痕记录）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `memberId`: number，必填，int、>0
  - `limit`: number，必填，int、>0、max=200，默认 100
- 响应顶层字段：`flows`

### listRvConfigs

回访配置列表：线索来源 / 话术 / 标签类型 / 标签，可按 kind 筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `kind`: string，必填，max=20、trim，默认 ""
- 响应顶层字段：`configs`

### saveRvConfig

新增或修改一条回访配置（线索来源/话术/标签类型/标签）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `kind`: enum[source|script|tag_type|tag]，必填
  - `name`: string，必填，min=1、max=60、trim
  - `note`: string，必填，max=300、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`config`

### deleteRvConfig

删除一条回访配置。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### listRvScheduleRules

定时回访规则列表（仅配置记录，不自动外呼）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
- 响应顶层字段：`rules`

### saveRvScheduleRule

新增或修改一条定时回访规则（仅配置记录）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=60、trim
  - `cycleText`: string，必填，max=60、trim，默认 ""
  - `sourceName`: string，必填，max=60、trim，默认 ""
  - `scriptName`: string，必填，max=60、trim，默认 ""
  - `note`: string，必填，max=300、trim，默认 ""
  - `active`: boolean，必填，默认 true
- 响应顶层字段：`rule`

### deleteRvScheduleRule

删除一条定时回访规则。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### listRvTasks

回访任务列表：含分配线索量/回访量/转化量（由明细实时汇总），可按任务名称、线索来源、下发时间筛选。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `name`: string，必填，max=60、trim，默认 ""
  - `source`: string，必填，max=60、trim，默认 ""
  - `fromMs`: number，必填，int、min=0，默认 0
  - `toMs`: number，必填，int、min=0，默认 0
  - `includeDeleted`: boolean，必填，默认 false
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`tasks`

### saveRvTask

添加或编辑回访任务（创建时间即下发时间）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填/可null，int、>0，默认 null
  - `name`: string，必填，min=1、max=80、trim
  - `type`: enum[intent|scheduled]，必填
  - `sourceName`: string，必填，max=60、trim，默认 ""
  - `scriptName`: string，必填，max=60、trim，默认 ""
  - `validFrom`: string，必填，max=10、trim，默认 ""
  - `validTo`: string，必填，max=10、trim，默认 ""
- 响应顶层字段：`task_id`

### deleteRvTask

删除回访任务（软删除，明细保留）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `id`: number，必填，int、>0
- 响应顶层字段：`（非内联 object，见源码）`

### importRvUsers

往回访任务导入用户（线索）：逐行写入明细；带 memberId 的与会员档案打通，同任务同会员不重复导入。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `taskId`: number，必填，int、>0
  - `storeId`: number，必填/可null，int、>0，默认 null
  - `rows`: array<object{memberId, name, phone}>，必填/可null，int、>0、min=1、max=40、trim，默认 null
- 响应顶层字段：`added`、`skipped`

### listRvDetails

回访明细列表：可按任务或按会员筛选（会员档案里看该会员的回访记录）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `taskId`: number，必填/可null，int、>0，默认 null
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=1000，默认 500
- 响应顶层字段：`details`

### recordRvVisit

登记一条回访明细的回访结果：回访时间、回访人、结果、是否转化、意向等级与标签；每次登记回访次数 +1。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `detailId`: number，必填，int、>0
  - `visitor`: string，必填，max=30、trim，默认 ""
  - `result`: string，必填，max=300、trim，默认 ""
  - `converted`: boolean，必填，默认 false
  - `intentLevel`: string，必填，max=30、trim，默认 ""
  - `tags`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

### submitMemberCert

提交会员认证申请（学生或政企）：在会员详情发起，可附一张认证照片，状态为待审核。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `memberId`: number，必填，int、>0
  - `kind`: enum[student|corporate]，必填
  - `schoolName`: string，必填，max=80、trim，默认 ""
  - `certNo`: string，必填，max=40、trim，默认 ""
  - `enrollDate`: string，必填，max=10、trim，默认 ""
  - `gradDate`: string，必填，max=10、trim，默认 ""
  - `education`: string，必填，max=20、trim，默认 ""
  - `companyName`: string，必填，max=80、trim，默认 ""
  - `employeeNo`: string，必填，max=40、trim，默认 ""
  - `certDate`: string，必填，max=10、trim，默认 ""
  - `expireDate`: string，必填，max=10、trim，默认 ""
  - `photoDataBase64`: string，必填，默认 ""
  - `photoMimeType`: string，必填，max=60、trim，默认 ""
  - `photoFileName`: string，必填，max=120、trim，默认 ""
- 响应顶层字段：`cert_id`
- ⚠️ 含文件/blob 操作（见附录 E）。

### listMemberCerts

认证申请列表：可按认证类型、认证状态、会员筛选，含认证照片地址与审核留痕。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `kind`: string，必填，max=20、trim，默认 ""
  - `status`: string，必填，max=20、trim，默认 ""
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `limit`: number，必填，int、>0、max=500，默认 200
- 响应顶层字段：`certs`
- ⚠️ 含文件/blob 操作（见附录 E）。

### reviewMemberCert

审核认证申请：通过或驳回；驳回必须填写原因，审核人/时间/原因全部留痕。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `certId`: number，必填，int、>0
  - `approve`: boolean，必填
  - `rejectReason`: string，必填，max=200、trim，默认 ""
- 响应顶层字段：`（非内联 object，见源码）`

## 15. 收银店员动作（4 个）

收银开单（checkout）与员工档案（含工号/识别码）。

### createStaff

为商户新增员工并分配角色与门店，可填工号与识别码（识别码商户内唯一，可空）。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `name`: string，必填，min=1、max=30、trim
  - `role`: enum[admin|staff]，必填
  - `storeId`: number，必填/可null，int、>0
  - `phone`: string，必填，max=20、trim，默认 ""
  - `employeeNo`: string，必填，max=30、trim，默认 ""
  - `recogCode`: string，必填，max=40、trim，默认 ""
- 响应顶层字段：`staff`

### updateStaff

编辑员工档案（姓名、角色、归属门店、手机号、工号、识别码）；识别码商户内唯一，可空，不作登录账号。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `staffId`: number，必填，int、>0
  - `name`: string，必填，min=1、max=30、trim
  - `role`: enum[admin|staff]，必填
  - `storeId`: number，必填/可null，int、>0
  - `phone`: string，必填，max=20、trim，默认 ""
  - `employeeNo`: string，必填，max=30、trim，默认 ""
  - `recogCode`: string，必填，max=40、trim，默认 ""
- 响应顶层字段：`staff`

### setStaffActive

启用或停用一名员工。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `staffId`: number，必填，int、>0
  - `active`: boolean，必填
- 响应顶层字段：`（非内联 object，见源码）`

### checkout

收银结算：校验库存与串号，生成销售单，扣库存、记流水，并处理会员积分与储值。可选当班店员（本门店在职员工），其姓名与工号快照随订单保存供报表按店员统计。营销打通：进行中的抢购活动自动按抢购价结算（限量/限购服务端校验）；可核销会员优惠券（抵扣计入订单优惠）；可抵扣订金预订（订金已入账，本次只收差额）；结算后按买即赠券规则自动发券。

- 请求字段：
  - `token`: string，必填，min=1
  - `tenantId`: number，必填，int、>0
  - `storeId`: number，必填，int、>0
  - `memberId`: number，必填/可null，int、>0，默认 null
  - `staffId`: number，必填/可null，int、>0，默认 null
  - `payMethod`: enum[现金|微信|支付宝|银行卡|会员余额|其他]，必填
  - `discountCents`: number，必填，int、min=0、max=100000000，默认 0（artifact 单位：分；移植时 ÷100 换算为元）
  - `pointsToUse`: number，必填，int、min=0、max=100000000，默认 0
  - `memberCouponId`: number，必填/可null，int、>0，默认 null
  - `bookingId`: number，必填/可null，int、>0，默认 null
  - `today`: string，必填，max=10、trim，默认 ""
  - `items`: array<object{productId, qty, priceCents, imei}>，必填，int、>0、min=1、max=100000、trim，默认 ""
- 响应顶层字段：`order_id`、`order_no`、`total_cents`、`points_earned`、`coupon_cents`、`deposit_cents`、`gift_coupons`
- 触发 postFlow 资金流水类别：`会员余额消费`, `销售收款`（见附录 C 科目映射）

## 16. 平台汇总动作（11 个）

仅平台超级管理员可用的全平台汇总（getPlatform*），按模块各一。

### getPlatformStats

全平台数据汇总（每个商户的门店/会员/商品/订单与销售额）。仅平台超级管理员可用。dayStartMs 为查看者本地今日零点。

- 请求字段：
  - `token`: string，必填，min=1
  - `dayStartMs`: number，必填，int、>=0
- 响应顶层字段：`tenant_count`、`store_count`、`member_count`、`total_sales_cents`、`today_sales_cents`、`tenants`

### getPlatformFinStats

全平台财务汇总（每个商户的资金余额、未结应收应付、本月收支）。仅平台超级管理员可用。monthStartMs 为查看者本地本月一号零点。

- 请求字段：
  - `token`: string，必填，min=1
  - `monthStartMs`: number，必填，int、>=0
- 响应顶层字段：`total_cash_cents`、`total_receivable_cents`、`total_payable_cents`、`month_in_cents`、`month_out_cents`、`tenants`

### getPlatformRecycleStats

全平台回收汇总（每个商户的回收台数/金额、转售台数/金额、在库回收机台数与价值）。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
- 响应顶层字段：`total_recycled_count`、`total_recycled_cents`、`total_resold_count`、`total_resold_cents`、`total_stock_count`、`total_stock_value_cents`、`tenants`

### getPlatformCarrierStats

全平台运营商业务汇总（每个商户的业务单量、金额、佣金、待结算佣金）。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
- 响应顶层字段：`total_count`、`total_amount_cents`、`total_commission_cents`、`total_unpaid_commission_cents`、`tenants`

### getPlatformReportStats

全平台报表汇总（本月）：每个商户的销售额、单量、毛利、回收台数、运营商业务量。仅平台超级管理员可用。monthStartMs 为查看者本地本月一号零点。

- 请求字段：
  - `token`: string，必填，min=1
  - `monthStartMs`: number，必填，int、>=0
- 响应顶层字段：`total_sales_cents`、`total_orders`、`total_gross_cents`、`tenants`

### getPlatformSubsidyStats

全平台国补汇总（每个商户的国补订单数、补贴总额、已到账、待结算）。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
- 响应顶层字段：`total_count`、`total_subsidy_cents`、`total_received_cents`、`total_pending_cents`、`tenants`

### getPlatformDistStats

全平台分销汇总（每个商户的分销商数、分销单数、销售额、未结欠款、已处理返利与价保金额）。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
- 响应顶层字段：`total_distributors`、`total_orders`、`total_sales_cents`、`total_due_cents`、`tenants`

### getPlatformMarketingStats

全平台营销汇总（每个商户的券发放/核销、券抵扣总额、抢购销量、待提货订金、抽奖与推荐数）。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
- 响应顶层字段：`total_issued`、`total_used`、`total_discount_cents`、`total_held_cents`、`tenants`

### getPlatformOpsStats

全平台运营汇总（每个商户的投诉、评价、巡店、激励发放、乐捐结余、任务与三方订单）。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
- 响应顶层字段：`total_pending_complaints`、`total_incentive_cents`、`tenants`

### getPlatformAssetStats

全平台资产汇总（每个商户的固定资产原值/累计折旧/净值、办公用品库存总值）。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
- 响应顶层字段：`total_original_cents`、`total_net_cents`、`total_office_cents`、`tenants`

### getPlatformAfterSalesStats

全平台售后汇总（每个商户的售后单数、维修收入、退换单数、待处理单数）。仅平台超级管理员可用。

- 请求字段：
  - `token`: string，必填，min=1
- 响应顶层字段：`total_count`、`total_income_cents`、`total_pending`、`tenants`

---

## 附录 A：合并表清单（136 张）

列类型说明：整数 = SQLite integer（含时间戳 ms、金额分、数量）；文本 = text；实数 = real。
`tenant_id` 几乎所有业务表都有（租户隔离）；下表仅在列中出现时列出。
唯一约束见各表后“唯一：”行；未注明的表除主键 `id` 外无唯一索引（推断：串号唯一性由业务代码校验，如回收在库串号重复拦截）。

### accounts（`accounts`）
登录账号：super=平台超级管理员（tenant_id 为空），tenant=商户管理员（绑定一个商户）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `username` | 文本 | NOT NULL |
| `password_hash` | 文本 | NOT NULL |
| `password_salt` | 文本 | NOT NULL |
| `role` | 文本 | NOT NULL; 枚举：super/tenant |
| `tenant_id` | 整数 | — |
| `active` | 整数 | NOT NULL; 默认 1 |

### sessions（`sessions`）
登录会话（令牌）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `token` | 文本 | NOT NULL |
| `account_id` | 整数 | NOT NULL |
| `expires_at` | 时间戳(ms) | NOT NULL |

### tenants（`tenants`）
商户（租户）—— 以后卖给别的客户，就是多开一个租户

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `name` | 文本 | NOT NULL |
| `contact` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |

### stores（`stores`）
门店（region=大区、sub_region=小区，报表按大区/小区维度分组用；默认空 = 未分组）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `address` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `region` | 文本 | NOT NULL; 默认 "" |
| `sub_region` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### staff（`staff`）
员工与角色：admin=店长/管理员（全店），staff=店员（绑定门店）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `role` | 文本 | NOT NULL; 默认 "staff"; 枚举：admin/staff |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `employee_no` | 文本 | NOT NULL; 默认 "" |

### products（`products`）
商品（租户级目录，各店共用；价格为建议价，开单可改）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `barcode` | 文本 | NOT NULL; 默认 "" |
| `brand` | 文本 | NOT NULL; 默认 "" |
| `category` | 文本 | NOT NULL; 默认 "手机" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `price_cents` | 整数 | NOT NULL; 默认 0 |
| `serial_tracked` | 整数 | NOT NULL; 默认 0 |

### stock（`stock`）
库存（门店 × 商品）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `product_id` | 整数 | NOT NULL |
| `qty` | 整数 | NOT NULL; 默认 0 |

### serials（`serials`）
串号库存（手机整机按台管理）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `product_id` | 整数 | NOT NULL |
| `imei` | 文本 | NOT NULL |
| `status` | 文本 | NOT NULL; 默认 "in_stock"; 枚举：in_stock/sold |
| `order_id` | 整数 | — |
| `priority_rule_id` | 整数 | — |
| `cost_cents` | 整数 | — |
| `supplier` | 文本 | NOT NULL; 默认 "" |

### stock_movements（`stockMovements`）
库存流水（进销存台账）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `product_id` | 整数 | NOT NULL |
| `type` | 文本 | NOT NULL; 枚举：purchase/sale/void/adjust/import/transfer_out/transfer_in |
| `qty_delta` | 整数 | NOT NULL |
| `note` | 文本 | NOT NULL; 默认 "" |

### purchases（`purchases`）
采购入库单

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `supplier` | 文本 | NOT NULL; 默认 "" |
| `total_cost_cents` | 整数 | NOT NULL; 默认 0 |
| `note` | 文本 | NOT NULL; 默认 "" |

### purchase_items（`purchaseItems`）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `purchase_id` | 整数 | NOT NULL |
| `product_id` | 整数 | NOT NULL |
| `qty` | 整数 | NOT NULL |
| `cost_cents` | 整数 | NOT NULL; 默认 0 |

### members（`members`）
会员（gender/birthday/source/address/tags 为会员第三档优化加的档案字段，旧会员为空，看板分布归入「未知/未标注」）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `phone` | 文本 | NOT NULL |
| `level` | 文本 | NOT NULL; 默认 "普通会员" |
| `points` | 整数 | NOT NULL; 默认 0 |
| `balance_cents` | 整数 | NOT NULL; 默认 0 |
| `total_spent_cents` | 整数 | NOT NULL; 默认 0 |
| `gender` | 文本 | NOT NULL; 默认 "" |

### member_points_flows（`memberPointsFlows`）
================= 会员第三档：看板 / 任务中心 / 回访任务 / 认证（迁移 0021） =================；积分流水：任务奖励等积分变动留痕（余额以 members.points 为准，本表只记账目）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `member_id` | 整数 | NOT NULL |
| `delta` | 整数 | NOT NULL |
| `balance_after` | 整数 | NOT NULL |
| `source` | 文本 | NOT NULL; 默认 "" |

### member_task_defs（`memberTaskDefs`）
任务中心配置：每商户一份，首次读取时按审计口径带入 6 个默认任务（配置基线，可改奖励积分/启停）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `code` | 文本 | NOT NULL |
| `category` | 文本 | NOT NULL; 默认 "basic"; 枚举：basic/daily/advanced |
| `condition_text` | 文本 | NOT NULL; 默认 "" |
| `reward_points` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |
| `sort_order` | 整数 | NOT NULL; 默认 0 |

### member_task_records（`memberTaskRecords`）
任务完成记录：day_key 为完成当日（查看者本地日期），日常任务按 会员+任务+day_key 去重

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `member_id` | 整数 | NOT NULL |
| `task_def_id` | 整数 | NOT NULL |
| `task_name` | 文本 | NOT NULL; 默认 "" |
| `category` | 文本 | NOT NULL; 默认 "" |
| `reward_points` | 整数 | NOT NULL; 默认 0 |
| `day_key` | 文本 | NOT NULL; 默认 "" |

### rv_configs（`rvConfigs`）
回访配置：kind=source 线索来源 / script 话术 / tag_type 标签类型 / tag 标签（tag 的 note 存所属标签类型名）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `kind` | 文本 | NOT NULL; 默认 "source"; 枚举：source/script/tag_type/tag |
| `name` | 文本 | NOT NULL |
| `note` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### rv_schedule_rules（`rvScheduleRules`）
定时回访规则：仅配置记录，不自动外呼、不自动生成任务

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `cycle_text` | 文本 | NOT NULL; 默认 "" |
| `source_name` | 文本 | NOT NULL; 默认 "" |
| `script_name` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### rv_tasks（`rvTasks`）
回访任务：created_at 即下发时间；status=deleted 为软删除

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `type` | 文本 | NOT NULL; 默认 "intent"; 枚举：intent/scheduled |
| `source_name` | 文本 | NOT NULL; 默认 "" |
| `script_name` | 文本 | NOT NULL; 默认 "" |
| `valid_from` | 文本 | NOT NULL; 默认 "" |
| `valid_to` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "active"; 枚举：active/deleted |

### rv_details（`rvDetails`）
回访明细：一行 = 一条分配给会员的回访线索；visited_at=0 表示尚未回访

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `task_id` | 整数 | NOT NULL |
| `member_id` | 整数 | — |
| `member_name` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | — |
| `store_name` | 文本 | NOT NULL; 默认 "" |
| `visitor` | 文本 | NOT NULL; 默认 "" |
| `visited_at` | 整数 | NOT NULL; 默认 0 |
| `converted` | 整数 | NOT NULL; 默认 0 |
| `intent_level` | 文本 | NOT NULL; 默认 "" |
| `tags` | 文本 | NOT NULL; 默认 "" |
| `visit_count` | 整数 | NOT NULL; 默认 0 |

### member_certs（`memberCerts`）
学生/政企认证：photo_key 为 ctx.blobs 键；审核留痕 reviewer/reviewed_at，驳回必填 reject_reason

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `member_id` | 整数 | NOT NULL |
| `kind` | 文本 | NOT NULL; 默认 "student"; 枚举：student/corporate |
| `school_name` | 文本 | NOT NULL; 默认 "" |
| `cert_no` | 文本 | NOT NULL; 默认 "" |
| `grad_date` | 文本 | NOT NULL; 默认 "" |
| `education` | 文本 | NOT NULL; 默认 "" |
| `company_name` | 文本 | NOT NULL; 默认 "" |
| `employee_no` | 文本 | NOT NULL; 默认 "" |
| `cert_date` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/approved/rejected |
| `reject_reason` | 文本 | NOT NULL; 默认 "" |
| `reviewer` | 文本 | NOT NULL; 默认 "" |
| `reviewed_at` | 整数 | NOT NULL; 默认 0 |

### orders（`orders`）
销售单

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `order_no` | 文本 | NOT NULL |
| `member_id` | 整数 | — |
| `member_name` | 文本 | NOT NULL; 默认 "" |
| `staff_id` | 整数 | — |
| `discount_cents` | 整数 | NOT NULL; 默认 0 |
| `coupon_cents` | 整数 | NOT NULL; 默认 0 |
| `balance_used_cents` | 整数 | NOT NULL; 默认 0 |
| `total_cents` | 整数 | NOT NULL; 默认 0 |
| `pay_method` | 文本 | NOT NULL; 默认 "现金" |
| `points_earned` | 整数 | NOT NULL; 默认 0 |
| `status` | 文本 | NOT NULL; 默认 "paid"; 枚举：paid/voided |

### order_items（`orderItems`）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `order_id` | 整数 | NOT NULL |
| `product_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `price_cents` | 整数 | NOT NULL |
| `qty` | 整数 | NOT NULL |
| `imei` | 文本 | NOT NULL; 默认 "" |

### fin_accounts（`finAccounts`）
================= 二期：财务核算 =================；资金账户（现金/微信/支付宝/银行卡/会员余额/其他）；余额 = 期初 + 流水净额，不存余额字段避免漂移

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `kind` | 文本 | NOT NULL; 默认 "现金"; 枚举：现金/微信/支付宝/银行卡/会员余额/其他 |
| `opening_cents` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### fin_flows（`finFlows`）
资金流水 / 收支明细：每一笔资金变动留痕；收银、采购、退款、费用、核销等自动写入

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `amount_cents` | 整数 | NOT NULL |
| `category` | 文本 | NOT NULL |
| `ref_label` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `settled` | 整数 | NOT NULL; 默认 1 |

### fin_partners（`finPartners`）
往来单位（供应商 / 客户）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `kind` | 文本 | NOT NULL; 默认 "supplier"; 枚举：supplier/customer |
| `contact` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `credit_limit_cents` | 整数 | NOT NULL; 默认 0 |

### fin_bills（`finBills`）
应收 / 应付单（往来账款）；余额 = amount - settled，由核销推进

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `partner_id` | 整数 | — |
| `partner_name` | 文本 | NOT NULL; 默认 "" |
| `kind` | 文本 | NOT NULL; 枚举：payable/receivable |
| `amount_cents` | 整数 | NOT NULL |
| `settled_cents` | 整数 | NOT NULL; 默认 0 |
| `due_date` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "open"; 枚举：open/settled/voided |

### fin_writeoffs（`finWriteoffs`）
核销记录

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `bill_id` | 整数 | NOT NULL |
| `account_id` | 整数 | — |
| `amount_cents` | 整数 | NOT NULL |
| `note` | 文本 | NOT NULL; 默认 "" |

### fin_deposits（`finDeposits`）
订金（客户预付订金台账）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `customer_name` | 文本 | NOT NULL |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `amount_cents` | 整数 | NOT NULL |
| `account_id` | 整数 | — |
| `status` | 文本 | NOT NULL; 默认 "held"; 枚举：held/applied/refunded |
| `note` | 文本 | NOT NULL; 默认 "" |

### expense_categories（`expenseCategories`）
费用类别（可自定义）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |

### expenses（`expenses`）
费用单

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `category_id` | 整数 | — |
| `category_name` | 文本 | NOT NULL; 默认 "" |
| `amount_cents` | 整数 | NOT NULL |
| `account_id` | 整数 | — |
| `expense_date` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "active"; 枚举：active/voided |

### expense_budgets（`expenseBudgets`）
费用预算（按类别按月）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `category_id` | 整数 | — |
| `category_name` | 文本 | NOT NULL; 默认 "" |
| `month` | 文本 | NOT NULL |

### invoice_profiles（`invoiceProfiles`）
开票户头（我方开票信息）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `tax_no` | 文本 | NOT NULL; 默认 "" |
| `bank_name` | 文本 | NOT NULL; 默认 "" |
| `bank_account` | 文本 | NOT NULL; 默认 "" |
| `address` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `is_default` | 整数 | NOT NULL; 默认 0 |

### invoices（`invoices`）
发票：direction out=给客户开票，in=供应商采购发票

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `direction` | 文本 | NOT NULL; 枚举：out/in |
| `invoice_no` | 文本 | NOT NULL; 默认 "" |
| `title` | 文本 | NOT NULL; 默认 "" |
| `amount_cents` | 整数 | NOT NULL; 默认 0 |
| `tax_cents` | 整数 | NOT NULL; 默认 0 |
| `order_id` | 整数 | — |
| `purchase_id` | 整数 | — |
| `partner_name` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "已开票" |
| `note` | 文本 | NOT NULL; 默认 "" |

### fin_subjects（`finSubjects`）
会计科目（通用科目 + 细分科目）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `code` | 文本 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `parent_code` | 文本 | NOT NULL; 默认 "" |
| `kind` | 文本 | NOT NULL; 默认 "资产" |

### vouchers（`vouchers`）
凭证（每笔流水自动生成）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `flow_id` | 整数 | — |
| `voucher_no` | 文本 | NOT NULL |
| `subject_code` | 文本 | NOT NULL; 默认 "" |
| `subject_name` | 文本 | NOT NULL; 默认 "" |
| `counter_code` | 文本 | NOT NULL; 默认 "" |
| `counter_name` | 文本 | NOT NULL; 默认 "" |
| `summary` | 文本 | NOT NULL; 默认 "" |
| `debit_cents` | 整数 | NOT NULL; 默认 0 |
| `credit_cents` | 整数 | NOT NULL; 默认 0 |

### fin_docs（`finDocs`）
状态 draft 草稿 → pending 待审核 → approved 已审核 → posted 已记账；posted 可红冲为 red；驳回回 draft 并留痕。；只有 posted 才生成 fin_flows 流水与凭证（flow_ids 记录）；adjust/hedge 记账时冲减 fin_bills，posting_json 记录冲减明细供红冲回滚。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `doc_type` | 文本 | NOT NULL; 枚举：receipt/payment/transfer/adjust/expense/hedge |
| `doc_no` | 文本 | NOT NULL; 默认 "" |
| `title` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "draft"; 枚举：draft/pending/approved/posted/red |
| `printed` | 整数 | NOT NULL; 默认 0 |
| `amount_cents` | 整数 | NOT NULL; 默认 0 |
| `fee_cents` | 整数 | NOT NULL; 默认 0 |
| `account_id` | 整数 | — |
| `partner_type` | 文本 | NOT NULL; 默认 "" |
| `partner_id` | 整数 | — |
| `partner_name` | 文本 | NOT NULL; 默认 "" |
| `profit_loss_type` | 文本 | NOT NULL; 默认 "" |
| `cash_flow_item` | 文本 | NOT NULL; 默认 "" |
| `subject_code` | 文本 | NOT NULL; 默认 "" |
| `subject_name` | 文本 | NOT NULL; 默认 "" |
| `biz_type` | 文本 | NOT NULL; 默认 "" |
| `biz_no` | 文本 | NOT NULL; 默认 "" |
| `submit_dept` | 文本 | NOT NULL; 默认 "" |
| `belong_dept` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `payee_bank_card` | 文本 | NOT NULL; 默认 "" |
| `payee_bank` | 文本 | NOT NULL; 默认 "" |
| `pay_note` | 文本 | NOT NULL; 默认 "" |
| `to_account_id` | 整数 | — |
| `pay_amount_cents` | 整数 | NOT NULL; 默认 0 |
| `recv_amount_cents` | 整数 | NOT NULL; 默认 0 |
| `category` | 文本 | NOT NULL; 默认 "" |
| `credit_subject` | 文本 | NOT NULL; 默认 "" |
| `before_balance_cents` | 整数 | NOT NULL; 默认 0 |
| `after_balance_cents` | 整数 | NOT NULL; 默认 0 |
| `amortize_type` | 文本 | NOT NULL; 默认 "" |
| `amortize_months` | 整数 | NOT NULL; 默认 1 |
| `amortized_cents` | 整数 | NOT NULL; 默认 0 |
| `stop_amortize` | 整数 | NOT NULL; 默认 0 |
| `payee_method` | 文本 | NOT NULL; 默认 "" |
| `payee_bank_branch` | 文本 | NOT NULL; 默认 "" |
| `payee_account_no` | 文本 | NOT NULL; 默认 "" |
| `payee_account_name` | 文本 | NOT NULL; 默认 "" |
| `payment_doc_no` | 文本 | NOT NULL; 默认 "" |
| `partner_a_type` | 文本 | NOT NULL; 默认 "" |
| `partner_a_id` | 整数 | — |
| `partner_a_name` | 文本 | NOT NULL; 默认 "" |
| `amount_a_cents` | 整数 | NOT NULL; 默认 0 |
| `partner_b_type` | 文本 | NOT NULL; 默认 "" |
| `partner_b_id` | 整数 | — |
| `partner_b_name` | 文本 | NOT NULL; 默认 "" |
| `amount_b_cents` | 整数 | NOT NULL; 默认 0 |
| `submitted_at` | 整数 | — |
| `auditor_name` | 文本 | NOT NULL; 默认 "" |
| `audited_at` | 整数 | — |
| `reject_reason` | 文本 | NOT NULL; 默认 "" |
| `poster_name` | 文本 | NOT NULL; 默认 "" |
| `posted_at` | 整数 | — |
| `redder_name` | 文本 | NOT NULL; 默认 "" |
| `red_at` | 整数 | — |
| `current_approver` | 文本 | NOT NULL; 默认 "" |
| `flow_ids` | 文本 | NOT NULL; 默认 "" |

### fin_settlements（`finSettlements`）
到账结算明细：一笔收银流水可分多次结算，每次留一条记录

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `flow_id` | 整数 | NOT NULL |
| `amount_cents` | 整数 | NOT NULL |
| `fee_cents` | 整数 | NOT NULL; 默认 0 |
| `account_id` | 整数 | — |
| `operator_name` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "active"; 枚举：active/reversed |

### fin_anomalies（`finAnomalies`）
支付异常登记：来源 = 退款流水被标记异常（flow_id 关联）+ 手动登记

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `flow_id` | 整数 | — |
| `doc_no` | 文本 | NOT NULL; 默认 "" |
| `refund_category` | 文本 | NOT NULL; 默认 "" |
| `amount_cents` | 整数 | NOT NULL; 默认 0 |
| `submitter_name` | 文本 | NOT NULL; 默认 "" |
| `auditor_name` | 文本 | NOT NULL; 默认 "" |
| `refund_method` | 文本 | NOT NULL; 默认 "" |
| `refund_at` | 整数 | — |
| `anomaly_note` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/done |
| `handler_name` | 文本 | NOT NULL; 默认 "" |
| `handled_at` | 整数 | — |
| `handle_note` | 文本 | NOT NULL; 默认 "" |

### recycle_orders（`recycleOrders`）
回收单：pending=待检测，recycled=已回收（已入回收库存），cancelled=已取消（留原因），resold=已转售；source: direct=单台回收，tradein=以旧换新，purchase=回收采购（source_id=采购单 id）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `order_no` | 文本 | NOT NULL |
| `brand` | 文本 | NOT NULL; 默认 "" |
| `model` | 文本 | NOT NULL; 默认 "" |
| `imei` | 文本 | NOT NULL |
| `grade` | 文本 | NOT NULL; 默认 "" |
| `account_id` | 整数 | — |
| `cancel_reason` | 文本 | NOT NULL; 默认 "" |
| `source` | 文本 | NOT NULL; 默认 "direct"; 枚举：direct/tradein/purchase |
| `source_id` | 整数 | — |
| `note` | 文本 | NOT NULL; 默认 "" |

### recycle_stock（`recycleStock`）
回收库存（逐台）：in_stock=在库，resold=已转售，converted=已转销售机，returned=已退货，removed=已移除（取消/盘亏）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `recycle_order_id` | 整数 | — |
| `brand` | 文本 | NOT NULL; 默认 "" |
| `model` | 文本 | NOT NULL; 默认 "" |
| `imei` | 文本 | NOT NULL |
| `grade` | 文本 | NOT NULL; 默认 "" |
| `cost_cents` | 整数 | NOT NULL; 默认 0 |
| `product_id` | 整数 | — |

### recycle_transfers（`recycleTransfers`）
回收库存调拨单

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `stock_id` | 整数 | NOT NULL |
| `from_store_id` | 整数 | NOT NULL |
| `to_store_id` | 整数 | NOT NULL |
| `note` | 文本 | NOT NULL; 默认 "" |

### recycle_stocktakes（`recycleStocktakes`）
回收库存盘点

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `expected_count` | 整数 | NOT NULL; 默认 0 |
| `counted_count` | 整数 | NOT NULL; 默认 0 |
| `diff_note` | 文本 | NOT NULL; 默认 "" |

### recycle_value_adds（`recycleValueAdds`）
口径：增值后成本 = 回收成本（提交时快照）+ 维修成本（cost_cents）。；status: pending=待处理，done=已完成，void=已作废；旧数据（即时生效时代）迁移默认 done。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `stock_id` | 整数 | NOT NULL |
| `doc_no` | 文本 | NOT NULL; 默认 "" |
| `kind` | 文本 | NOT NULL; 默认 "维修" |
| `operator_name` | 文本 | NOT NULL; 默认 "" |
| `operated_at` | 时间戳(ms) | — |
| `note` | 文本 | NOT NULL; 默认 "" |

### recycle_cancel_feedbacks（`recycleCancelFeedbacks`）
回收取消回访：回收单取消时自动生成一条待回访记录（recovered 为空）；登记反馈后 recovered=1/0、feedback_at 落时间。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `recycle_order_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `member_id` | 整数 | — |
| `member_level` | 文本 | NOT NULL; 默认 "" |
| `order_no` | 文本 | NOT NULL; 默认 "" |
| `amount_cents` | 整数 | NOT NULL; 默认 0 |
| `adder_name` | 文本 | NOT NULL; 默认 "" |
| `recovered` | 整数 | — |
| `operator_name` | 文本 | NOT NULL; 默认 "" |

### recycle_purchases（`recyclePurchases`）
回收采购单（批量收购；明细即 source=purchase 的回收单 + 回收库存）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `supplier` | 文本 | NOT NULL; 默认 "" |
| `total_cost_cents` | 整数 | NOT NULL; 默认 0 |
| `note` | 文本 | NOT NULL; 默认 "" |

### recycle_resales（`recycleResales`）
回收转售单

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `stock_id` | 整数 | NOT NULL |
| `buyer_name` | 文本 | NOT NULL; 默认 "" |
| `price_cents` | 整数 | NOT NULL; 默认 0 |
| `account_id` | 整数 | — |

### recycle_returns（`recycleReturns`）
回收退货记录（回收采购退货等）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `stock_id` | 整数 | NOT NULL |
| `reason` | 文本 | NOT NULL; 默认 "" |
| `refund_cents` | 整数 | NOT NULL; 默认 0 |
| `account_id` | 整数 | — |

### carrier_configs（`carrierConfigs`）
业务配置：kind=operator 运营商 / biztype 业务类型（均可自定义、停用）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `kind` | 文本 | NOT NULL; 枚举：operator/biztype |
| `name` | 文本 | NOT NULL |
| `active` | 整数 | NOT NULL; 默认 1 |

### carrier_plans（`carrierPlans`）
套餐目录

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `operator_name` | 文本 | NOT NULL; 默认 "" |
| `biz_type` | 文本 | NOT NULL; 默认 "" |
| `name` | 文本 | NOT NULL |
| `price_cents` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### carrier_channels（`carrierChannels`）
运营商渠道（对接渠道/代理商）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `operator_name` | 文本 | NOT NULL; 默认 "" |
| `name` | 文本 | NOT NULL |
| `contact` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `settle_method` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### carrier_worker_nos（`carrierWorkerNos`）
运营商工号（业务员工号登记）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `staff_name` | 文本 | NOT NULL; 默认 "" |
| `operator_name` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### carrier_orders（`carrierOrders`）
运营商业务单：status active=已办理 refunded=已退款；commission_paid=佣金是否已结算支出

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `order_no` | 文本 | NOT NULL |
| `operator_name` | 文本 | NOT NULL; 默认 "" |
| `biz_type` | 文本 | NOT NULL; 默认 "" |
| `plan_name` | 文本 | NOT NULL; 默认 "" |
| `plan_id` | 整数 | — |
| `member_id` | 整数 | — |
| `customer_name` | 文本 | NOT NULL; 默认 "" |
| `customer_phone` | 文本 | NOT NULL; 默认 "" |
| `id_card` | 文本 | NOT NULL; 默认 "" |
| `amount_cents` | 整数 | NOT NULL; 默认 0 |
| `commission_cents` | 整数 | NOT NULL; 默认 0 |
| `commission_rule_id` | 整数 | — |
| `commission_paid` | 整数 | NOT NULL; 默认 0 |
| `scheme_id` | 整数 | — |
| `linked_order_id` | 整数 | — |
| `refund_note` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |

### carrier_rule_categories（`carrierRuleCategories`）
佣金规则类别

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `note` | 文本 | NOT NULL; 默认 "" |

### carrier_schemes（`carrierSchemes`）
佣金方案（不同门店/员工可适用不同方案）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `scope` | 文本 | NOT NULL; 默认 "all"; 枚举：all/store/worker |
| `store_id` | 整数 | — |
| `worker_no` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### carrier_commission_rules（`carrierCommissionRules`）
佣金规则：mode=percent 按比例（rate_bp 为万分比）/ fixed 固定金额；scheme_id 为空 = 通用规则；匹配优先级：套餐名 > 业务类型 > 运营商（空字段表示不限）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `category_id` | 整数 | — |
| `category_name` | 文本 | NOT NULL; 默认 "" |
| `scheme_id` | 整数 | — |
| `operator_name` | 文本 | NOT NULL; 默认 "" |
| `biz_type` | 文本 | NOT NULL; 默认 "" |
| `plan_name` | 文本 | NOT NULL; 默认 "" |
| `mode` | 文本 | NOT NULL; 默认 "percent"; 枚举：percent/fixed |
| `rate_bp` | 整数 | NOT NULL; 默认 0 |
| `fixed_cents` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### carrier_targets（`carrierTargets`）
达量任务（月度目标）：按门店或工号设定，进度由当月业务单实时汇总

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `month` | 文本 | NOT NULL |
| `worker_no` | 文本 | NOT NULL; 默认 "" |
| `target_count` | 整数 | NOT NULL; 默认 0 |
| `target_amount_cents` | 整数 | NOT NULL; 默认 0 |
| `reward_cents` | 整数 | NOT NULL; 默认 0 |

### carrier_rewards（`carrierRewards`）
达量奖励明细：达标后生成，发放时记财务费用支出

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `target_id` | 整数 | NOT NULL |
| `month` | 文本 | NOT NULL |
| `store_id` | 整数 | — |
| `worker_no` | 文本 | NOT NULL; 默认 "" |
| `achieved_count` | 整数 | NOT NULL; 默认 0 |
| `achieved_amount_cents` | 整数 | NOT NULL; 默认 0 |
| `reward_cents` | 整数 | NOT NULL; 默认 0 |
| `status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/paid |
| `account_id` | 整数 | — |

### carrier_plan_users（`carrierPlanUsers`）
套餐用户数据（CSV 导入）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `operator_name` | 文本 | NOT NULL; 默认 "" |
| `plan_name` | 文本 | NOT NULL; 默认 "" |
| `customer_name` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `id_card` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | — |
| `note` | 文本 | NOT NULL; 默认 "" |

### report_configs（`reportConfigs`）
================= 五期：智能报表 =================；自定义报表配置：维度 + 指标的组合，用户保存后可一键生成。报表本身只读汇总，不落业务数据。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `dimension` | 文本 | NOT NULL; 默认 "store" |

### report_stat_items（`reportStatItems`）
sync_to_task=1 时保存即在运营模块任务管理里生成一条任务（task_id 回填，任务组 = 关联报表名，写在任务内容里）。；product_ids/sku_ids/exclude_* 为逗号分隔的商品 id（本系统无独立 SKU，sku_id 即商品 id）。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `metric` | 文本 | NOT NULL; 默认 "sales" |
| `sync_to_task` | 整数 | NOT NULL; 默认 0 |
| `order_source` | 文本 | NOT NULL; 默认 "" |
| `brand` | 文本 | NOT NULL; 默认 "" |
| `product_ids` | 文本 | NOT NULL; 默认 "" |
| `sku_ids` | 文本 | NOT NULL; 默认 "" |
| `exclude_product_ids` | 文本 | NOT NULL; 默认 "" |
| `exclude_sku_ids` | 文本 | NOT NULL; 默认 "" |
| `task_id` | 整数 | — |

### report_groups（`reportGroups`）
任务式报表——报表配置：一个报表 = 名称 + 是否启用 + 一组统计项（stat_item_ids 逗号分隔）。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `active` | 整数 | NOT NULL; 默认 1 |
| `stat_item_ids` | 文本 | NOT NULL; 默认 "" |

### subsidy_policies（`subsidyPolicies`）
补贴政策：mode=percent 按比例（rate_bp 万分比）/ fixed 固定金额；cap_cents=0 表示不限上限；；categories 逗号分隔，空 = 全部类别；valid_from/valid_to 为 YYYY-MM-DD，空 = 不限；per_customer_limit=0 表示不限购。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `subsidy_type` | 文本 | NOT NULL; 默认 "" |
| `rate_bp` | 整数 | NOT NULL; 默认 0 |
| `fixed_cents` | 整数 | NOT NULL; 默认 0 |
| `cap_cents` | 整数 | NOT NULL; 默认 0 |
| `categories` | 文本 | NOT NULL; 默认 "" |
| `valid_from` | 文本 | NOT NULL; 默认 "" |
| `valid_to` | 文本 | NOT NULL; 默认 "" |
| `per_customer_limit` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### subsidy_orders（`subsidyOrders`）
国补订单：status draft=待提交 submitted=已提交 approved=已审核（待结算） received=已到账 rejected=已驳回；paid_cents = price_cents - subsidy_cents（补贴不计入客户实付）；bill_id 为审核通过后生成的财务应收单。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `order_no` | 文本 | NOT NULL |
| `customer_name` | 文本 | NOT NULL |
| `id_card` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `product_id` | 整数 | — |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `imei` | 文本 | NOT NULL; 默认 "" |
| `price_cents` | 整数 | NOT NULL; 默认 0 |
| `policy_id` | 整数 | — |
| `policy_name` | 文本 | NOT NULL; 默认 "" |
| `linked_order_id` | 整数 | — |
| `reject_reason` | 文本 | NOT NULL; 默认 "" |
| `bill_id` | 整数 | — |
| `account_id` | 整数 | — |

### subsidy_cashier_methods（`subsidyCashierMethods`）
国补收银方式（第二档优化：收银方式驱动）：只有用了已配置且启用的国补收银方式的订单才进入国补流程；；停用某个方式后，用过该方式的新订单不再走国补流程（历史订单保留快照仍可查看流转）。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `cashier_type` | 文本 | NOT NULL; 默认 "" |

### subsidy_rules（`subsidyRules`）
国补订单规则（每商户一行）：开关默认全开，附件水印相机默认关；异常标记时间默认 24 小时；附件上传说明有默认文案。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `attach_check` | 整数 | NOT NULL; 默认 1 |

### subsidy_product_configs（`subsidyProductConfigs`）
补贴商品配置：dimension category=按商品分类 / sku=按商品（targets 存分类名或商品 id，逗号分隔）；；valid_from/valid_to 为 YYYY-MM-DD，空 = 不限；新建国补订单时按生效中的配置校验商品范围。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `region` | 文本 | NOT NULL; 默认 "" |
| `valid_to` | 文本 | NOT NULL; 默认 "" |
| `dimension` | 文本 | NOT NULL; 默认 "category"; 枚举：category/sku |
| `targets` | 文本 | NOT NULL; 默认 "" |

### subsidy_auto_invoice_configs（`subsidyAutoInvoiceConfigs`）
自动开票配置（仅配置记录）：提交发票时在财务开票管理里按此配置提示，不自动对外开票。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `template_name` | 文本 | NOT NULL |
| `auto_mode` | 文本 | NOT NULL; 默认 "none"; 枚举：auto/none |
| `cashier_method_name` | 文本 | NOT NULL; 默认 "" |

### subsidy_attachments（`subsidyAttachments`）
国补附件（照片存 ctx.blobs，这里只存 key 与审核留痕）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `order_id` | 整数 | NOT NULL |
| `kind` | 文本 | NOT NULL; 默认 "其他" |
| `file_name` | 文本 | NOT NULL; 默认 "" |
| `review_status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/approved/rejected |
| `review_note` | 文本 | NOT NULL; 默认 "" |

### distributors（`distributors`）
分销商档案：settle_mode cash=现结 credit=账期（credit_days 账期天数）；partner_id 对应财务往来单位

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `contact` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `region` | 文本 | NOT NULL; 默认 "" |
| `level` | 文本 | NOT NULL; 默认 "" |
| `credit_days` | 整数 | NOT NULL; 默认 0 |
| `partner_id` | 整数 | — |
| `active` | 整数 | NOT NULL; 默认 1 |

### dist_orders（`distOrders`）
分销单：paid_cents 已收金额，returned_cents 已退货冲减金额；应收余额 = total - paid - returned（>0 时对应一张 fin_bills 应收，bill_id）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `order_no` | 文本 | NOT NULL |
| `distributor_id` | 整数 | NOT NULL |
| `distributor_name` | 文本 | NOT NULL; 默认 "" |
| `total_cents` | 整数 | NOT NULL; 默认 0 |
| `paid_cents` | 整数 | NOT NULL; 默认 0 |
| `returned_cents` | 整数 | NOT NULL; 默认 0 |
| `settle_mode` | 文本 | NOT NULL; 默认 "cash"; 枚举：cash/credit |
| `due_date` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "active"; 枚举：active/voided |
| `note` | 文本 | NOT NULL; 默认 "" |

### dist_order_items（`distOrderItems`）
分销单明细：imeis 为 JSON 数组字符串（串号商品逐台记录，非串号商品为空数组）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `order_id` | 整数 | NOT NULL |
| `product_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `price_cents` | 整数 | NOT NULL |
| `imeis` | 文本 | NOT NULL; 默认 "[]" |

### dist_returns（`distReturns`）
分销退货（按商品行）：退回本店库存（串号回 in_stock），金额冲减该分销单应收

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `order_id` | 整数 | NOT NULL |
| `distributor_id` | 整数 | NOT NULL |
| `product_id` | 整数 | NOT NULL |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `qty` | 整数 | NOT NULL |
| `imeis` | 文本 | NOT NULL; 默认 "[]" |
| `amount_cents` | 整数 | NOT NULL; 默认 0 |

### dist_exchanges（`distExchanges`）
分销换货：旧机串号退回库存，新机串号出库；diff_cents = 新价 − 旧价（正 = 分销商补差价进应收，负 = 冲减应收）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `order_id` | 整数 | NOT NULL |
| `distributor_id` | 整数 | NOT NULL |
| `out_product_id` | 整数 | — |
| `out_imei` | 文本 | NOT NULL; 默认 "" |
| `in_product_id` | 整数 | — |
| `in_imei` | 文本 | NOT NULL; 默认 "" |
| `diff_cents` | 整数 | NOT NULL; 默认 0 |
| `note` | 文本 | NOT NULL; 默认 "" |

### dist_price_protections（`distPriceProtections`）
分销价保单：商品降价后给分销商的差价补偿；status pending=待处理 applied=已抵货款 paid=已打款

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `distributor_id` | 整数 | NOT NULL |
| `distributor_name` | 文本 | NOT NULL; 默认 "" |
| `product_id` | 整数 | — |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `qty` | 整数 | NOT NULL; 默认 0 |
| `old_price_cents` | 整数 | NOT NULL; 默认 0 |
| `new_price_cents` | 整数 | NOT NULL; 默认 0 |
| `diff_cents` | 整数 | NOT NULL; 默认 0 |
| `account_id` | 整数 | — |

### dist_rebate_rules（`distRebateRules`）
分销返利规则：basis amount=按销售额 qty=按销量；mode percent 按比例（rate_bp 万分比）/ fixed 固定金额；threshold 为达标门槛（金额分 / 台数）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `distributor_id` | 整数 | — |
| `mode` | 文本 | NOT NULL; 默认 "percent"; 枚举：percent/fixed |
| `rate_bp` | 整数 | NOT NULL; 默认 0 |
| `fixed_cents` | 整数 | NOT NULL; 默认 0 |
| `threshold_cents` | 整数 | NOT NULL; 默认 0 |
| `threshold_qty` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### dist_rebates（`distRebates`）
分销返利单：按规则对某分销商在统计期内的销量/销售额生成；status pending=待处理 applied=已抵货款 paid=已打款

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `distributor_id` | 整数 | NOT NULL |
| `distributor_name` | 文本 | NOT NULL; 默认 "" |
| `rule_id` | 整数 | — |
| `rule_name` | 文本 | NOT NULL; 默认 "" |
| `period_from` | 文本 | NOT NULL; 默认 "" |
| `sales_cents` | 整数 | NOT NULL; 默认 0 |
| `status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/applied/paid |
| `account_id` | 整数 | — |
| `note` | 文本 | NOT NULL; 默认 "" |

### mkt_coupons（`mktCoupons`）
scope all=全场 product=指定商品 category=指定品类；total_qty=0 不限总量；per_member_limit=0 不限每人；；valid_from/valid_to 为 YYYY-MM-DD，空 = 不限；claimable=1 时会员可在领券中心自领。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `rule_code` | 文本 | NOT NULL; 默认 "" |
| `value_cents` | 整数 | NOT NULL; 默认 0 |
| `product_id` | 整数 | — |
| `category` | 文本 | NOT NULL; 默认 "" |
| `total_qty` | 整数 | NOT NULL; 默认 0 |
| `per_member_limit` | 整数 | NOT NULL; 默认 0 |
| `valid_from` | 文本 | NOT NULL; 默认 "" |
| `valid_to` | 文本 | NOT NULL; 默认 "" |
| `claimable` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### mkt_member_coupons（`mktMemberCoupons`）
used_order_id=核销的销售单；grant_order_id=买即赠券来源销售单（作废时回收未用赠券用）；granted_by=发放操作人（店员发起的发放/领取记录账号名，系统自动发放为空）；disabled_at/disabled_by=台账批量停用留痕，停用后不可核销

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `coupon_id` | 整数 | NOT NULL |
| `member_id` | 整数 | NOT NULL |
| `status` | 文本 | NOT NULL; 默认 "unused"; 枚举：unused/used/disabled |
| `source` | 文本 | NOT NULL; 默认 "manual" |
| `source_label` | 文本 | NOT NULL; 默认 "" |
| `granted_by` | 文本 | NOT NULL; 默认 "" |
| `used_order_id` | 整数 | — |
| `grant_order_id` | 整数 | — |
| `used_at` | 时间戳(ms) | — |
| `disabled_at` | 时间戳(ms) | — |
| `disabled_by` | 文本 | NOT NULL; 默认 "" |

### mkt_flash_sales（`mktFlashSales`）
限时抢购：活动时间内商品按 flash_price_cents 销售；sold_qty 达 total_qty（>0 时）或过期自动恢复原价；start_at/end_at 为毫秒时间戳；per_member_limit=0 不限每人。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `product_id` | 整数 | NOT NULL |
| `flash_price_cents` | 整数 | NOT NULL |
| `start_at` | 整数 | NOT NULL |
| `total_qty` | 整数 | NOT NULL; 默认 0 |
| `sold_qty` | 整数 | NOT NULL; 默认 0 |
| `per_member_limit` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### mkt_flash_records（`mktFlashRecords`）
抢购成交记录（每单一行）：用于每人限购统计与作废回滚 sold_qty

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `flash_id` | 整数 | NOT NULL |
| `order_id` | 整数 | NOT NULL |
| `member_id` | 整数 | — |
| `qty` | 整数 | NOT NULL; 默认 0 |

### mkt_gift_rules（`mktGiftRules`）
买即赠券规则：trigger_type product=买指定商品 amount=满指定金额；结算成功后自动发券到会员账户

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `trigger_type` | 文本 | NOT NULL; 默认 "amount"; 枚举：product/amount |
| `product_id` | 整数 | — |
| `threshold_cents` | 整数 | NOT NULL; 默认 0 |
| `coupon_id` | 整数 | NOT NULL |
| `gift_qty` | 整数 | NOT NULL; 默认 1 |
| `active` | 整数 | NOT NULL; 默认 1 |

### mkt_bookings（`mktBookings`）
订金预订单：订金同步登记 fin_deposits 台账（deposit_id）并记「订金」流水；；status booked=已预订 picked=已提货（order_id 为提货销售单） refunded=已退款（台账与流水同步冲回）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `booking_no` | 文本 | NOT NULL |
| `member_id` | 整数 | — |
| `customer_name` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `product_id` | 整数 | NOT NULL |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `unit_price_cents` | 整数 | NOT NULL; 默认 0 |
| `deposit_id` | 整数 | — |
| `order_id` | 整数 | — |
| `note` | 文本 | NOT NULL; 默认 "" |

### mkt_lotteries（`mktLotteries`）
抽奖活动：start_at/end_at 毫秒时间戳；per_member_limit=0 不限参与次数

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `start_at` | 整数 | NOT NULL |
| `end_at` | 整数 | NOT NULL |
| `per_member_limit` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### mkt_lottery_prizes（`mktLotteryPrizes`）
抽奖奖品：prize_type coupon=优惠券 product=商品（凭记录到店领取） points=积分 none=谢谢参与；probability_bp 为万分比中奖概率；stock_qty=0 不限库存；awarded_qty 已发出数

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `lottery_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `prize_type` | 文本 | NOT NULL; 默认 "points"; 枚举：coupon/product/points/none |
| `coupon_id` | 整数 | — |
| `product_id` | 整数 | — |
| `points` | 整数 | NOT NULL; 默认 0 |
| `probability_bp` | 整数 | NOT NULL; 默认 0 |
| `stock_qty` | 整数 | NOT NULL; 默认 0 |
| `awarded_qty` | 整数 | NOT NULL; 默认 0 |

### mkt_lottery_draws（`mktLotteryDraws`）
抽奖记录：prize_id 为空 = 未中奖；detail 记发放说明（券名/积分数/领取提示）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `lottery_id` | 整数 | NOT NULL |
| `member_id` | 整数 | NOT NULL |
| `prize_id` | 整数 | — |
| `prize_name` | 文本 | NOT NULL; 默认 "" |
| `prize_type` | 文本 | NOT NULL; 默认 "none" |
| `detail` | 文本 | NOT NULL; 默认 "" |

### mkt_new_member_rules（`mktNewMemberRules`）
新人礼规则：新会员注册时自动发放（可多条同时启用，逐条发放）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `reward_type` | 文本 | NOT NULL; 默认 "coupon"; 枚举：coupon/points |
| `coupon_id` | 整数 | — |
| `coupon_qty` | 整数 | NOT NULL; 默认 1 |
| `points` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### mkt_referral_rules（`mktReferralRules`）
好朋友计划规则：老会员推荐新会员注册，双方各得一份奖励（可多条同时启用）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `referrer_reward_type` | 文本 | NOT NULL; 默认 "points"; 枚举：coupon/points/none |
| `referrer_coupon_id` | 整数 | — |
| `referrer_points` | 整数 | NOT NULL; 默认 0 |
| `new_reward_type` | 文本 | NOT NULL; 默认 "points"; 枚举：coupon/points/none |
| `new_coupon_id` | 整数 | — |
| `new_points` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### mkt_referrals（`mktReferrals`）
推荐记录：推荐人会员 + 新会员 + 双方实际得到的奖励说明

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `referrer_member_id` | 整数 | NOT NULL |
| `new_member_id` | 整数 | NOT NULL |
| `referrer_reward_label` | 文本 | NOT NULL; 默认 "" |
| `new_reward_label` | 文本 | NOT NULL; 默认 "" |

### ops_complaints（`opsComplaints`）
客户投诉：status pending=待处理 processing=处理中 resolved=已解决；order_id/member_id 可空（关联时快照单号）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `member_id` | 整数 | — |
| `customer_name` | 文本 | NOT NULL; 默认 "" |
| `customer_phone` | 文本 | NOT NULL; 默认 "" |
| `order_id` | 整数 | — |
| `order_no` | 文本 | NOT NULL; 默认 "" |
| `type` | 文本 | NOT NULL; 默认 "其他" |
| `content` | 文本 | NOT NULL; 默认 "" |
| `handler_name` | 文本 | NOT NULL; 默认 "" |
| `result` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/processing/resolved |
| `resp_area` | 文本 | NOT NULL; 默认 "store"; 枚举：store/region |
| `deduction_x100` | 整数 | NOT NULL; 默认 0 |

### ops_rank_configs（`opsRankConfigs`）
服务运营排行配置（每商户一行）：有效投诉的默认扣分值（百分之一分）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `default_deduction_x100` | 整数 | NOT NULL; 默认 100 |

### ops_review_tags（`opsReviewTags`）
评价标签（商户自定义）：sentiment positive=好评向 negative=差评向

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `sentiment` | 文本 | NOT NULL; 默认 "positive"; 枚举：positive/negative |
| `active` | 整数 | NOT NULL; 默认 1 |

### ops_reviews（`opsReviews`）
客户评价：rating 1-5 星；tags 存标签名 JSON 数组（标签改名不影响历史评价）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `member_id` | 整数 | — |
| `customer_name` | 文本 | NOT NULL; 默认 "" |
| `order_id` | 整数 | — |
| `order_no` | 文本 | NOT NULL; 默认 "" |
| `rating` | 整数 | NOT NULL; 默认 5 |
| `content` | 文本 | NOT NULL; 默认 "" |
| `tags` | 文本 | NOT NULL; 默认 "[]" |

### ops_check_items（`opsCheckItems`）
巡店/自检检查项目配置（商户自定义清单）：kind both=巡店自检通用 inspect=仅巡店 self=仅自检

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `max_score` | 整数 | NOT NULL; 默认 10 |
| `kind` | 文本 | NOT NULL; 默认 "both"; 枚举：both/inspect/self |
| `active` | 整数 | NOT NULL; 默认 1 |

### ops_inspections（`opsInspections`）
巡店/自检记录：kind inspect=巡店 self=自检；items 存 [{item, score, max, note}] JSON；得分率 = total/max

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `kind` | 文本 | NOT NULL; 默认 "inspect"; 枚举：inspect/self |
| `inspector_name` | 文本 | NOT NULL; 默认 "" |
| `items` | 文本 | NOT NULL; 默认 "[]" |
| `total_score` | 整数 | NOT NULL; 默认 0 |
| `max_score` | 整数 | NOT NULL; 默认 0 |
| `issues` | 文本 | NOT NULL; 默认 "" |
| `reviewed_at` | 整数 | — |

### ops_rectifications（`opsRectifications`）
巡店整改项（第三档）：一条巡店记录可建多个整改项；状态流 pending 待整改 → doing 整改中 → review 待验收 → done 已完成；验收不通过退回 doing；是否超时由 due_at 与当前时间实时判定，不落状态

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `inspection_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `assignee_name` | 文本 | NOT NULL; 默认 "" |
| `acceptor_name` | 文本 | NOT NULL; 默认 "" |

### ops_incentive_plans（`opsIncentivePlans`）
销售激励方案：basis sales=按销售额 qty=按销量；mode flat=达标发固定额 percent=按销售额比例（rate_bp） perunit=按件计（reward_cents/件）；threshold_cents 为销售额门槛（分），threshold_qty 为销量门槛（件），按 basis 取用

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `basis` | 文本 | NOT NULL; 默认 "sales"; 枚举：sales/qty |
| `mode` | 文本 | NOT NULL; 默认 "flat"; 枚举：flat/percent/perunit |
| `threshold_cents` | 整数 | NOT NULL; 默认 0 |
| `threshold_qty` | 整数 | NOT NULL; 默认 0 |
| `reward_cents` | 整数 | NOT NULL; 默认 0 |
| `rate_bp` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### ops_incentive_payouts（`opsIncentivePayouts`）
激励发放记录：metric 为生成时统计口径快照（销售额分 / 销量件，按方案 basis）；发放即记「销售激励支出」流水

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `plan_id` | 整数 | NOT NULL |
| `plan_name` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | — |
| `staff_name` | 文本 | NOT NULL; 默认 "" |
| `period` | 文本 | NOT NULL; 默认 "" |
| `metric_qty` | 整数 | NOT NULL; 默认 0 |
| `amount_cents` | 整数 | NOT NULL; 默认 0 |
| `account_id` | 整数 | — |
| `note` | 文本 | NOT NULL; 默认 "" |

### ops_peak_configs（`opsPeakConfigs`）
门店高峰预警配置：某门店某时段客流达到 threshold_count 人时预警（配置数据，界面展示）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `start_time` | 文本 | NOT NULL; 默认 "" |
| `threshold_count` | 整数 | NOT NULL; 默认 0 |
| `note` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### ops_leaves（`opsLeaves`）
员工暂离登记：end_at 为空 = 暂离中；start_at/end_at 为毫秒时间戳

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `staff_name` | 文本 | NOT NULL; 默认 "" |
| `reason` | 文本 | NOT NULL; 默认 "" |
| `start_at` | 整数 | NOT NULL |
| `end_at` | 整数 | — |

### ops_checkins（`opsCheckins`）
外出签到记录：签到时刻即 created_at

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `staff_name` | 文本 | NOT NULL; 默认 "" |
| `place` | 文本 | NOT NULL; 默认 "" |
| `purpose` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |

### ops_display_items（`opsDisplayItems`）
陈列物料登记

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### ops_display_checks（`opsDisplayChecks`）
门店陈列检查：results 存 [{item_id, item_name, ok, note}] JSON

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `checker_name` | 文本 | NOT NULL; 默认 "" |
| `results` | 文本 | NOT NULL; 默认 "[]" |
| `note` | 文本 | NOT NULL; 默认 "" |

### ops_donations（`opsDonations`）
乐捐登记：direction in=捐入（记「乐捐收入」流水） out=支出（记「乐捐支出」流水）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `direction` | 文本 | NOT NULL; 默认 "in"; 枚举：in/out |
| `person_name` | 文本 | NOT NULL; 默认 "" |
| `account_id` | 整数 | — |
| `reason` | 文本 | NOT NULL; 默认 "" |

### ops_tasks（`opsTasks`）
任务：status todo=待办 doing=进行中 done=已完成；完成时记 completed_at + complete_note 留痕

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `title` | 文本 | NOT NULL |
| `detail` | 文本 | NOT NULL; 默认 "" |
| `assignee_name` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | — |
| `due_at` | 整数 | — |
| `completed_at` | 整数 | — |
| `complete_note` | 文本 | NOT NULL; 默认 "" |

### ops_pt_activities（`opsPtActivities`）
兼职活动（招聘活动）：status recruiting=招聘中 ongoing=进行中 done=已结束

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `title` | 文本 | NOT NULL |
| `store_id` | 整数 | — |
| `work_date` | 文本 | NOT NULL; 默认 "" |
| `pay_note` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "recruiting"; 枚举：recruiting/ongoing/done |
| `note` | 文本 | NOT NULL; 默认 "" |

### ops_parttimers（`opsParttimers`）
兼职库（兼职人员登记）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `skills` | 文本 | NOT NULL; 默认 "" |
| `available_time` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### ops_third_merchants（`opsThirdMerchants`）
三方商户（合作渠道商户）配置

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL |
| `channel` | 文本 | NOT NULL; 默认 "" |
| `contact` | 文本 | NOT NULL; 默认 "" |
| `phone` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### ops_third_orders（`opsThirdOrders`）
三方商户订单（来自三方渠道的订单登记）：status pending=待处理 done=已完成 cancelled=已取消

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `merchant_id` | 整数 | NOT NULL |
| `merchant_name` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | — |
| `external_no` | 文本 | NOT NULL; 默认 "" |
| `customer_name` | 文本 | NOT NULL; 默认 "" |
| `customer_phone` | 文本 | NOT NULL; 默认 "" |
| `product_desc` | 文本 | NOT NULL; 默认 "" |
| `amount_cents` | 整数 | NOT NULL; 默认 0 |
| `status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/done/cancelled |
| `note` | 文本 | NOT NULL; 默认 "" |

### trade_ins（`tradeIns`）
以旧换新单：连接销售单与回收单，trade_value 即抵扣金额

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `order_id` | 整数 | NOT NULL |
| `recycle_order_id` | 整数 | NOT NULL |
| `trade_value_cents` | 整数 | NOT NULL; 默认 0 |
| `customer_name` | 文本 | NOT NULL; 默认 "" |

### asset_products（`assetProducts`）
---------- 十期：资产管理 ----------；资产商品目录：kind fixed=可登记为固定资产的商品 office=办公用品商品；登记固定资产/办公用品时可从目录带出

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `kind` | 文本 | NOT NULL; 默认 "fixed"; 枚举：fixed/office |
| `name` | 文本 | NOT NULL |
| `category` | 文本 | NOT NULL; 默认 "" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `unit` | 文本 | NOT NULL; 默认 "台" |
| `ref_price_cents` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### fixed_assets（`fixedAssets`）
固定资产台账：直线法折旧，残值率以万分比（residual_bp）存；status in_use=在用 idle=闲置 repair=维修 scrapped=已报废 sold=已售出；累计折旧不落库，由 asset_depreciations 明细实时汇总；净值 = 原值 − 累计折旧

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `product_id` | 整数 | — |
| `name` | 文本 | NOT NULL |
| `category` | 文本 | NOT NULL; 默认 "" |
| `purchase_date` | 文本 | NOT NULL; 默认 "" |
| `life_years` | 整数 | NOT NULL; 默认 5 |
| `residual_bp` | 整数 | NOT NULL; 默认 500 |
| `custodian_name` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "in_use"; 枚举：in_use/idle/repair/scrapped/sold |
| `account_id` | 整数 | — |

### asset_depreciations（`assetDepreciations`）
折旧明细：period 为 YYYY-MM；同一资产同一月份只计提一次（服务端校验）；每行计提同步记「固定资产折旧」财务流水

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `asset_id` | 整数 | NOT NULL |
| `asset_name` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | — |
| `period` | 文本 | NOT NULL; 默认 "" |

### asset_changes（`assetChanges`）
固定资产变动明细：type purchase=购入登记 transfer=调拨 repair=送修 repair_done=维修完成 scrap=报废 sale=售出 status=状态变更（闲置/启用）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `asset_id` | 整数 | NOT NULL |
| `asset_name` | 文本 | NOT NULL; 默认 "" |
| `type` | 文本 | NOT NULL; 默认 "status"; 枚举：purchase/transfer/repair/repair_done/scrap/sale/status |
| `from_store_id` | 整数 | — |
| `to_store_id` | 整数 | — |
| `detail` | 文本 | NOT NULL; 默认 "" |
| `amount_cents` | 整数 | NOT NULL; 默认 0 |

### asset_sales（`assetSales`）
固定资产售出明细：book_value_cents 为出售时净值（原值 − 累计折旧）；售出收入记「资产售出收入」财务流水

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `asset_id` | 整数 | NOT NULL |
| `asset_name` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | — |
| `sale_date` | 文本 | NOT NULL; 默认 "" |
| `book_value_cents` | 整数 | NOT NULL; 默认 0 |
| `buyer` | 文本 | NOT NULL; 默认 "" |
| `account_id` | 整数 | — |
| `note` | 文本 | NOT NULL; 默认 "" |

### office_supplies（`officeSupplies`）
办公用品库存（按门店逐项）：qty 为当前库存数量，price_cents 为单价；库存总值 = Σ qty × 单价

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `product_id` | 整数 | — |
| `name` | 文本 | NOT NULL |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | NOT NULL |
| `qty` | 整数 | NOT NULL; 默认 0 |
| `price_cents` | 整数 | NOT NULL; 默认 0 |

### office_usages（`officeUsages`）
办公用品领用记录

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `supply_id` | 整数 | NOT NULL |
| `supply_name` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | NOT NULL |
| `user_name` | 文本 | NOT NULL; 默认 "" |
| `qty` | 整数 | NOT NULL; 默认 0 |
| `use_date` | 文本 | NOT NULL; 默认 "" |

### office_movements（`officeMovements`）
办公用品变动记录：type in=入库 usage=领用 stocktake=盘点 loss=报损；qty_delta 为带符号变动量，qty_after 为变动后库存

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `supply_id` | 整数 | NOT NULL |
| `supply_name` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | NOT NULL |
| `type` | 文本 | NOT NULL; 默认 "in"; 枚举：in/usage/stocktake/loss |
| `qty_delta` | 整数 | NOT NULL; 默认 0 |
| `qty_after` | 整数 | NOT NULL; 默认 0 |
| `note` | 文本 | NOT NULL; 默认 "" |

### as_orders（`asOrders`）
退换单完成时 reversed=1 表示已冲减原订单并回库；buyout=1 表示厂家买断（待厂家买断列表）；；converted_to sales=已转销售库存 recycle=已转回收库存，converted_id 为对应库存行 id

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `order_no` | 文本 | NOT NULL |
| `kind` | 文本 | NOT NULL; 默认 "repair"; 枚举：repair/return/exchange |
| `customer_name` | 文本 | NOT NULL; 默认 "" |
| `customer_phone` | 文本 | NOT NULL; 默认 "" |
| `member_id` | 整数 | — |
| `sales_order_id` | 整数 | — |
| `sales_order_no` | 文本 | NOT NULL; 默认 "" |
| `product_id` | 整数 | — |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `imei` | 文本 | NOT NULL; 默认 "" |
| `fault_type` | 文本 | NOT NULL; 默认 "" |
| `fault_desc` | 文本 | NOT NULL; 默认 "" |
| `inspection_result` | 文本 | NOT NULL; 默认 "" |
| `quote_cents` | 整数 | NOT NULL; 默认 0 |
| `parts_posted` | 整数 | NOT NULL; 默认 0 |
| `refund_cents` | 整数 | NOT NULL; 默认 0 |
| `exchange_product_id` | 整数 | — |
| `exchange_imei` | 文本 | NOT NULL; 默认 "" |
| `exchange_diff_cents` | 整数 | NOT NULL; 默认 0 |
| `buyout` | 整数 | NOT NULL; 默认 0 |
| `buyout_cents` | 整数 | NOT NULL; 默认 0 |
| `warranty` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "pending_check"; 枚举：pending_check/pending_quote/pending_repair/repairing/pending_pickup/done/cancelled |
| `note` | 文本 | NOT NULL; 默认 "" |

### as_factory_orders（`asFactoryOrders`）
厂家单（返厂维修）：status sent=已寄出 repairing=维修中 returned=已返回

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `as_order_id` | 整数 | — |
| `as_order_no` | 文本 | NOT NULL; 默认 "" |
| `factory_name` | 文本 | NOT NULL; 默认 "" |
| `factory_no` | 文本 | NOT NULL; 默认 "" |
| `reason` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "sent"; 枚举：sent/repairing/returned |
| `return_date` | 文本 | NOT NULL; 默认 "" |
| `buyout_cents` | 整数 | NOT NULL; 默认 0 |
| `note` | 文本 | NOT NULL; 默认 "" |

### as_quotes（`asQuotes`）
维修报价表（按机型 + 故障类型维护标准报价，售后单报价时可查）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | — |
| `active` | 整数 | NOT NULL; 默认 1 |

### as_transfers（`asTransfers`）
维修单转地区记录：to_store_id 为本商户门店时即门店间转单；to_label 为外部地区维修中心名称

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `as_order_id` | 整数 | NOT NULL |
| `as_order_no` | 文本 | NOT NULL; 默认 "" |
| `from_store_id` | 整数 | — |
| `to_store_id` | 整数 | — |
| `to_label` | 文本 | NOT NULL; 默认 "" |
| `warranty` | 文本 | NOT NULL; 默认 "" |

### as_old_parts（`asOldParts`）
旧件库存（维修换下来的旧配件）：status in_stock=在库 sold=已售罄 scrapped=已报废 used=已再利用

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `as_order_id` | 整数 | — |
| `as_order_no` | 文本 | NOT NULL; 默认 "" |
| `name` | 文本 | NOT NULL; 默认 "" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `product_id` | 整数 | — |
| `status` | 文本 | NOT NULL; 默认 "in_stock"; 枚举：in_stock/sold/scrapped/used |
| `note` | 文本 | NOT NULL; 默认 "" |

### as_old_part_sales（`asOldPartSales`）
旧件转售记录：出售收入记「旧件转售收入」财务流水

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `part_id` | 整数 | NOT NULL |
| `part_name` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | — |
| `qty` | 整数 | NOT NULL; 默认 1 |
| `price_cents` | 整数 | NOT NULL; 默认 0 |
| `buyer` | 文本 | NOT NULL; 默认 "" |
| `channel` | 文本 | NOT NULL; 默认 "" |
| `sale_date` | 文本 | NOT NULL; 默认 "" |

### as_discount_rules（`asDiscountRules`）
售后折退配置（折价退换规则）：购买 days_limit 天内、指定类别商品按原价 rate_bp（万分比）折价退回

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL; 默认 "" |
| `category` | 文本 | NOT NULL; 默认 "" |
| `active` | 整数 | NOT NULL; 默认 1 |

### as_price_rules（`asPriceRules`）
价格保护规则：购机后 days 天内同商品降价，客户可按差价补差

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `name` | 文本 | NOT NULL; 默认 "" |
| `days` | 整数 | NOT NULL; 默认 0 |
| `active` | 整数 | NOT NULL; 默认 1 |

### as_price_payouts（`asPricePayouts`）
价格保护发放（补差记录）：按规则由已付款销售单与商品现价比对生成；status pending=待发放 paid=已发放 cancelled=已取消；发放时记「价格保护支出」财务流水；同一销售明细行同一规则只生成一条未取消记录（服务端校验）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `rule_id` | 整数 | NOT NULL |
| `rule_name` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | NOT NULL |
| `sales_order_id` | 整数 | NOT NULL |
| `sales_order_no` | 文本 | NOT NULL; 默认 "" |
| `order_item_id` | 整数 | NOT NULL |
| `customer_name` | 文本 | NOT NULL; 默认 "" |
| `customer_phone` | 文本 | NOT NULL; 默认 "" |
| `product_id` | 整数 | NOT NULL |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `buy_price_cents` | 整数 | NOT NULL; 默认 0 |
| `status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/paid/cancelled |

### pur_policies（`purPolicies`）
价保返利政策：供应商返利/价保政策（ST 提货 / SO 销售；固定 / 达量）；status active=进行中 done=已完成 voided=已作废；scope_type product=按商品（scope_value 存商品 id 逗号分隔）/ category=按分类（scope_value 存分类名逗号分隔，空=全部商品）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `policy_no` | 文本 | NOT NULL; 默认 "" |
| `name` | 文本 | NOT NULL |
| `supplier` | 文本 | NOT NULL; 默认 "" |
| `kind` | 文本 | NOT NULL; 默认 "rebate"; 枚举：rebate/price |
| `scope_type` | 文本 | NOT NULL; 默认 "product"; 枚举：product/category |
| `scope_value` | 文本 | NOT NULL; 默认 "" |
| `product_type` | 文本 | NOT NULL; 默认 "" |
| `submitter` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |

### pur_cashbacks（`purCashbacks`）
返利价保单（一行 = 一条商品明细，与九讯云商品明细维度一致）：status draft=草稿 pending=待审核 approved=已审核 processed=已办理；办理时生成预挂明细（pur_hang_items）+ 财务应收（fin_bills，source=purchase_cashback，bill_id 回填）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `doc_no` | 文本 | NOT NULL; 默认 "" |
| `policy_id` | 整数 | — |
| `title` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | NOT NULL |
| `biz_type` | 文本 | NOT NULL; 默认 "rebate"; 枚举：rebate/price |
| `supplier` | 文本 | NOT NULL; 默认 "" |
| `product_type` | 文本 | NOT NULL; 默认 "" |
| `product_id` | 整数 | — |
| `sku_id` | 文本 | NOT NULL; 默认 "" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `brand` | 文本 | NOT NULL; 默认 "" |
| `serial_no` | 文本 | NOT NULL; 默认 "" |
| `total_adj_cents` | 整数 | NOT NULL; 默认 0 |
| `bill_id` | 整数 | — |
| `submitter` | 文本 | NOT NULL; 默认 "" |
| `submitted_at` | 整数 | NOT NULL; 默认 0 |
| `processed_at` | 整数 | NOT NULL; 默认 0 |

### pur_hang_items（`purHangItems`）
返利价保预挂明细（挂在库存商品/单台机器上）：confirmed 累计已确认，待确认 = hang - confirmed；status open=未完结 done=已完结

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `cashback_id` | 整数 | NOT NULL |
| `doc_no` | 文本 | NOT NULL; 默认 "" |
| `title` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | NOT NULL |
| `biz_type` | 文本 | NOT NULL; 默认 "rebate"; 枚举：rebate/price |
| `supplier` | 文本 | NOT NULL; 默认 "" |
| `product_type` | 文本 | NOT NULL; 默认 "" |
| `product_id` | 整数 | — |
| `sku_id` | 文本 | NOT NULL; 默认 "" |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `brand` | 文本 | NOT NULL; 默认 "" |
| `serial_id` | 整数 | — |
| `qty` | 整数 | NOT NULL; 默认 1 |
| `hang_cents` | 整数 | NOT NULL; 默认 0 |
| `submitter` | 文本 | NOT NULL; 默认 "" |
| `processed_at` | 整数 | NOT NULL; 默认 0 |

### pur_hang_confirms（`purHangConfirms`）
预挂确认明细（每次确认生成一条）：确认金额经 postFlow 记「采购返利确认 / 采购价保确认」流水，并核销办理时挂的应收

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `confirm_no` | 文本 | NOT NULL; 默认 "" |
| `hang_item_id` | 整数 | NOT NULL |
| `cashback_id` | 整数 | NOT NULL |
| `doc_no` | 文本 | NOT NULL; 默认 "" |
| `title` | 文本 | NOT NULL; 默认 "" |
| `store_id` | 整数 | NOT NULL |
| `biz_type` | 文本 | NOT NULL; 默认 "rebate"; 枚举：rebate/price |
| `supplier` | 文本 | NOT NULL; 默认 "" |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `sku_id` | 文本 | NOT NULL; 默认 "" |
| `qty` | 整数 | NOT NULL; 默认 1 |
| `imei` | 文本 | NOT NULL; 默认 "" |
| `hang_cents` | 整数 | NOT NULL; 默认 0 |
| `confirm_cents` | 整数 | NOT NULL; 默认 0 |
| `flow_id` | 整数 | — |

### pur_store_requests（`purStoreRequests`）
门店要货单：status pending=待审核 approved=已审核 rejected=已拒绝；审核通过生成待备货（pur_prepare_items）；stock_snapshot/locked_qty 为提交时快照（本系统无订单锁定状态，锁定量恒为 0）；列表另给实时库存/全店库存/7 天销量

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `sku_id` | 文本 | NOT NULL; 默认 "" |
| `stat_tag` | 文本 | NOT NULL; 默认 "" |
| `approved_qty` | 整数 | — |
| `submitter` | 文本 | NOT NULL; 默认 "" |
| `auditor` | 文本 | NOT NULL; 默认 "" |
| `audited_at` | 整数 | NOT NULL; 默认 0 |
| `reason` | 文本 | NOT NULL; 默认 "" |

### pur_prepare_items（`purPrepareItems`）
待备货列表（要货审核通过生成）：demand=需求量 processed=已处理量 待处理=demand-processed；status pending=待备货 done=已完成；批量采购生成采购单（入库到要货门店）、批量调拨从有库存门店调拨，处理量随之累加

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `request_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `sku_id` | 文本 | NOT NULL; 默认 "" |
| `product_type` | 文本 | NOT NULL; 默认 "" |
| `stat_tag` | 文本 | NOT NULL; 默认 "" |
| `demand_qty` | 整数 | NOT NULL; 默认 0 |
| `processed_qty` | 整数 | NOT NULL; 默认 0 |
| `status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/done |
| `submitter` | 文本 | NOT NULL; 默认 "" |
| `note` | 文本 | NOT NULL; 默认 "" |
| `reason` | 文本 | NOT NULL; 默认 "" |
| `audit_note` | 文本 | NOT NULL; 默认 "" |

### inv_priority_rules（`invPriorityRules`）
规则字段留空 = 不限；costRatioBp 为成本比例（万分比，10000=100%），按该台入库成本占商品成本价的比例判定；；ageOp gt=库龄大于 ageDays 天、lt=库龄小于 ageDays 天。手动执行后命中的在库串号在 serials 上打 priority 标记。

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `title` | 文本 | NOT NULL |
| `category` | 文本 | NOT NULL; 默认 "" |
| `brand` | 文本 | NOT NULL; 默认 "" |
| `product_id` | 整数 | — |
| `cost_ratio_bp` | 整数 | — |
| `active` | 整数 | NOT NULL; 默认 1 |

### safety_stock_configs（`safetyStockConfigs`）
安全库存配置：门店 × 商品 一行；现货库存实时从 stock/serials 算，在途恒为 0（本系统采购与调拨即时到账）

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `store_id` | 整数 | NOT NULL |
| `product_id` | 整数 | NOT NULL |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `sku_id` | 文本 | NOT NULL; 默认 "" |
| `safety_qty` | 整数 | NOT NULL; 默认 0 |
| `note` | 文本 | NOT NULL; 默认 "" |
| `updated_at` | 整数 | NOT NULL; 默认 0 |

### safety_stock_history（`safetyStockHistory`）
安全库存历史记录：添加/修改/删除/导入都留痕

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `config_id` | 整数 | — |
| `store_id` | 整数 | NOT NULL; 默认 0 |
| `product_id` | 整数 | NOT NULL; 默认 0 |
| `product_name` | 文本 | NOT NULL; 默认 "" |
| `spec` | 文本 | NOT NULL; 默认 "" |
| `action` | 文本 | NOT NULL; 默认 "create"; 枚举：create/update/delete/import |
| `safety_qty` | 整数 | NOT NULL; 默认 0 |
| `note` | 文本 | NOT NULL; 默认 "" |
| `operator` | 文本 | NOT NULL; 默认 "" |

### logistics_orders（`logisticsOrders`）
物流单：自定义物流单 / 调拨单两类；费用结算后经 postFlow 记「物流费用」财务流水

| 列（DB 名） | 类型 | 含义/约束 |
|---|---|---|
| `id` | 整数 | 主键自增 |
| `tenant_id` | 整数 | NOT NULL |
| `no` | 文本 | NOT NULL; 默认 "" |
| `biz_no` | 文本 | NOT NULL; 默认 "" |
| `to_store_id` | 整数 | — |
| `from_store_name` | 文本 | NOT NULL; 默认 "" |
| `to_store_name` | 文本 | NOT NULL; 默认 "" |
| `sender` | 文本 | NOT NULL; 默认 "" |
| `receiver` | 文本 | NOT NULL; 默认 "" |
| `receiver_phone` | 文本 | NOT NULL; 默认 "" |
| `receiver_address` | 文本 | NOT NULL; 默认 "" |
| `method` | 文本 | NOT NULL; 默认 "" |
| `fee_cents` | 整数 | NOT NULL; 默认 0 |
| `settle_status` | 文本 | NOT NULL; 默认 "unsettled"; 枚举：unsettled/settled |
| `express_status` | 文本 | NOT NULL; 默认 "" |
| `status` | 文本 | NOT NULL; 默认 "pending"; 枚举：pending/shipped/signed/cancelled |
| `submitter` | 文本 | NOT NULL; 默认 "" |
| `flow_id` | 整数 | — |
| `signed_at` | 整数 | NOT NULL; 默认 0 |
| `settled_at` | 整数 | NOT NULL; 默认 0 |
| `note` | 文本 | NOT NULL; 默认 "" |

#### 唯一索引（迁移文件）

- `CREATE UNIQUE INDEX stock_store_product ON stock (store_id, product_id)`
- `CREATE UNIQUE INDEX accounts_username_unique ON accounts (username)`
- `CREATE UNIQUE INDEX sessions_token_unique ON sessions (token)`
- `CREATE UNIQUE INDEX `staff_tenant_recog_code_idx` ON `staff` (`tenant_id`, `recog_code`) WHERE `recog_code` <> ''`
- `CREATE UNIQUE INDEX `ops_rank_configs_tenant_idx` ON `ops_rank_configs` (`tenant_id`)`

## 附录 B：状态机总汇

### B1. 财务手工单据 fin_docs（doc_type=receipt 收款单 / payment 付款单 / transfer 内部转账单 / adjust 往来调整单 / expense 费用单 / hedge 往来结算单）
```
draft 草稿 → pending 待审核 → approved 已审核 → posted 已记账
  ↘ 驳回（必填原因留痕）→ 回 draft
posted → red 红冲（仅 posted 可红冲，生成反向流水、回滚 fin_bills 冲减）
```
仅 `posted` 生成流水/凭证（`postFlow`，`flow_ids` 记录）；系统自动流水（收银/采购/充值/退款）不走此流。
支持批量审核/批量记账、按状态筛选、打印标记。费用单可摊销（`fin_amortizations`）。

### B2. 回收单 recycle_orders（status）
```
pending 待检测 → recycled 已回收 → resold 已转售
pending → cancelled 已取消（留原因；取消后自动生成一条待回访记录 recycle_cancel_feedbacks）
```
`source`：direct 单台 / tradein 以旧换新 / purchase 回收采购。回收库存 recycle_stock 状态：
`in_stock` 在库 → `resold` 已转售 / `converted` 已转销售机 / `returned` 已退货 / `removed` 已移出。
回收增值 recycle_value_adds 状态：`pending` 待处理 → `done` 已完成 / `void` 已作废（仅待处理可作废；旧数据迁移默认 done）。

### B3. 售后单 as_orders（status）
```
待检测 → 待报价 → 待维修 → 维修中 → 待取机 → 已完成
任意 → 已取消
```
`kind`：repair 维修 / return 退货 / exchange 换货。`fee_posted`/`parts_posted`/`reversed` 防重复记账与冲减；
`buyout` 厂家买断标记。厂家单 as_factory_orders 状态：`sent` 已寄出 → `repairing` 维修中 → `returned` 已返回；
买断状态 `buyout_status` 单独跟踪。转地区 as_transfers 状态：`pending` 待接收 → `received` 已接收 / `cancelled` 已撤销（旧数据默认 received）。
旧件 as_old_parts 状态：`in_stock` / `sold` / `scrapped` / `used`。

### B4. 国补单 subsidy_orders（status）
```
draft 待提交 → submitted 已提交 → approved 已审核待结算 → received 已到账
submitted/approved → rejected 已驳回（reject_reason 留痕）
```
另有 `settle_status`：unsettled / settling / settled（到账时自动置 settled）；
`declare_status`：undeclared / declared / passed / failed。附件 review_status：待审/通过/驳回（订单级审核同步写入附件）。

### B5. 价保返利单（分销 dist_price_protections / dist_rebates；采购 pur_cashbacks）
- 分销价保/返利单：生成后处理二选一——抵货款（`applyDistCredit`，逐单核销未结分销单，无现金流水）或打款（postFlow 支出）。返利生成需达门槛（金额或台数），未达直接报错。
- 采购返利价保单 pur_cashbacks：`draft` 草稿 → `pending` 待审核 → `approved` 已审核 → `processed` 已办理；
  办理时预挂拆到库存商品并生成 fin_bills 应收（source=purchase_cashback）；预挂确认逐笔/批量（`confirmPurHang`），
  待确认归零自动已完结，批量完结允许带差额（`close_diff_cents` 留痕、不产生流水）。

### B6. 其它主要状态
- 订单 orders：`paid` 已付款 / `voided` 已作废（作废反向冲流水、冲回券/抢购/订金/以旧换新回收单）。
- 费用单 expenses：`active` / `voided`；发票 invoices：出 `已开票/已作废`，入 `未核销/已核销/已作废`。
- 应收应付 fin_bills：`open` 未结 / `settled` 已结 / `voided` 作废；核销 fin_writeoffs：`active` / `reversed`。
- 订金 fin_deposits / mkt_bookings：`held` 待提货 / `applied` 已抵扣 / `refunded` 已退回。
- 优惠券 mkt_member_coupons：`unused` 未使用 / `used` 已使用 / `disabled` 已停用（过期按有效期实时判定，不落状态）。
- 抢购 mkt_flash_sales：起止毫秒时间戳 + `sold_qty`；预订 mkt_bookings：`booked` 待提货 / `picked` 已提货 / `refunded` 已退回。
- 固定资产 fixed_assets：`in_use` 在用 / `idle` 闲置 / `repair` 维修 / `scrapped` 报废 / `sold` 售出。
- 物流单 logistics_orders：`pending` 未发货 → `shipped` 已发货 → `signed` 已签收；可取消（已签收/已结算不可取消）。
- 运营任务 ops_tasks：`todo` / `doing` / `done`；整改 ops_rectifications：`pending` 待整改 → `doing` 整改中 → `review` 待验收 → `done` 已完成（验收不通过退回 doing）。
- 投诉 ops_complaints：`pending` / `processing` / `resolved`；定性 classification："" 未定性 / valid 有效 / invalid 无效（仅有效投诉扣分生效）。
- 门店要货 pur_store_requests：提交 → 审核（通过按审核数量生成待备货 / 拒绝留痕）；待备货 pur_prepare_items：`open` / `done`。
- 会员认证 member_certs：`pending` 待审核 / `approved` 通过 / `rejected` 驳回（驳回必填原因）。
- 回访任务 rv_tasks：软删除；明细 rv_details 逐条登记回访（回访次数+1）。

## 附录 C：postFlow 资金流水与凭证科目映射

每笔资金变动都走 `postFlow`：写 `fin_flows` 一行 + 自动生成一张凭证（`vouchers`）。金额必须为正整数分，否则不记账（返回 -1）。
借贷方向：入账（direction=in）时资金账户科目为借方、对方科目为贷方；出账反之（以源码 `postFlow` 实现为准，移植时逐行核对借贷方向）。
资金账户余额不落库：期初 + 流水净额实时汇总。账户类型→资金科目：现金 1001 库存现金、银行卡 1002 银行存款、
微信/支付宝/其他 1012 其他货币资金、会员余额 2241 其他应付款。

| 流水类别 category | 方向 | 对方科目 | 触发事件（源码） |
|---|---|---|---|
| 销售收款 | in | 主营业务收入 6001 | 收银结算成功（按支付方式找同类型资金账户；会员余额支付记「会员余额消费」）；换货补差价亦记此类 |
| 手动收款 | in | 营业外收入 6301 | 手工收款单（fin_docs receipt 记账） |
| 其他收入 | in | 营业外收入 6301 | 手工其他收入 |
| 会员充值 | in | 其他应付款 2241 | 会员充值（进会员余额账户） |
| 会员余额消费 | in | 主营业务收入 6001 | 收银用会员余额支付 |
| 订金 | in | 预收账款 2203 | 订金预订创建（createBooking，2203 预收账款） |
| 订金退回 | out | 预收账款 2203 | 订金退回（refundBooking / fin_deposits refunded） |
| 核销收款 | in | 应收账款 1122 | 应收核销（collectDistPayment 等走 fin_writeoffs） |
| 核销付款 | out | 应付账款 2202 | 应付核销 |
| 采购付款 | out | 应付账款 2202 | 采购入库本次付款；未付差额自动生成供应商应付单 |
| 回收付款 | out | 库存商品 1405 | 确认回收 / 回收采购付款 |
| 回收退款 | in | 库存商品 1405 | 取消已回收单冲回并移出库存 |
| 回收转售收款 | in | 主营业务收入 6001 | 回收机转售成交 |
| 回收退货退款 | in | 库存商品 1405 | 回收退货退款 |
| 回收增值支出 | out | 库存商品 1405 | 回收增值完成（completeRecycleValueAdd） |
| 运营商业务收款 | in | 主营业务收入 6001 | 运营商办单收款 |
| 运营商业务退款 | out | 主营业务收入 6001 | 运营商批量退款（逐单冲回；已结算佣金再记「运营商佣金冲回」） |
| 运营商佣金支出 | out | 管理费用 6602 | 佣金结算 |
| 运营商佣金冲回 | in | 管理费用 6602 | 运营商退款时冲回已结算佣金 |
| 运营商达量奖励 | out | 管理费用 6602 | 达量奖励发放 |
| 国补到账 | in | 应收账款 1122 | 国补标记到账（核销应收 fin_writeoffs） |
| 分销收款 | in | 主营业务收入 6001 | 分销开单已付部分 |
| 分销退款 | out | 主营业务收入 6001 | 分销退货/换货负差价：先冲应收，不够部分退回已收款 |
| 分销价保支出 | out | 管理费用 6602 | 分销价保打款 |
| 分销返利支出 | out | 管理费用 6602 | 分销返利打款 |
| 采购返利确认 | in | 应收账款 1122 | 预挂返利确认（confirmPurHang，冲减办理时生成的应收） |
| 采购价保确认 | in | 应收账款 1122 | 预挂价保确认（同上） |
| 销售激励支出 | out | 管理费用 6602 | 激励发放（每位员工一份记录，逐份记账） |
| 资产购入 | out | 固定资产 1601 | 登记固定资产 |
| 固定资产折旧 | out | 管理费用 6602 | 计提折旧（无资金账户、不影响账户余额） |
| 资产维修支出 | out | 管理费用 6602 | 维修完成有费用 |
| 资产报废损失 | out | 营业外支出 6711 | 报废（按剩余净值；净值 0 时不记流水但变动留痕） |
| 资产售出收入 | in | 营业外收入 6301 | 资产出售 |
| 办公用品购入 | out | 管理费用 6602 | 办公用品登记/补入库（选了付款账户或有金额） |
| 乐捐收入 | in | 营业外收入 6301 | 乐捐捐入 |
| 乐捐支出 | out | 营业外支出 6711 | 乐捐支出 |
| 维修收款 | in | 主营业务收入 6001 | 维修单完成（维修费） |
| 厂家买断结算 | in | 应收账款 1122 | 厂家买断批量结算（settled=false 应收待结算） |
| 维修配件支出 | out | 管理费用 6602 | 维修单完成（配件成本，各只记一次） |
| 旧件转售收入 | in | 营业外收入 6301 | 旧件转售 |
| 价格保护支出 | out | 管理费用 6602 | 售后价格保护发放 |
| 结算手续费 | out | 财务费用 6603 | 到账结算手续费（单独一笔流水） |
| 物流费用 | out | 管理费用 6602 | 物流费用结算（settleLogistics） |
| 往来调整 | — | 应收账款 1122 | 往来调整单记账 |
| 往来结算 | — | 应收账款 1122 | 往来结算（hedge）记账，先开先冲双方 fin_bills |
| 费用支出 | out | 管理费用 6602 | 费用单选了付款账户（作废自动冲回） |
| 手动付款 | out | 管理费用 6602 | 手工付款单记账 |
| 其他支出 | out | 营业外支出 6711 | 手工其他支出 |
| 退款 | out | 主营业务收入 6001 | 作废订单：按原流水反向记退款冲回；售后退货退款/换货退差价挂原销售单（refType=order） |

未在 `counterSubjectFor` 中出现的类别走默认对方科目 **6602 管理费用**。
到账结算：`fin_flows.settled_cents` / `settle_state`（none 无需结算 / 未结清 / 已结清）；收银 checkout 的「销售收款」改为 `settled=false` 先记未结清，其余自动流水不变；结算可分次累加。
支付异常：`fin_flows.anomaly=1` 的退款等流水进入 `fin_anomalies` 处理列表，处理时解除标记并落一条已处理登记留痕；另支持手动登记。

## 附录 D：考核毛利口径

- 毛利 = 销售额 − 成本；销售额 = 已付款订单 `total_cents`（实收，artifact 单位：分）；
  成本 = 明细行数量 × 商品当前成本价（与 `getFinReport` 利润表同一口径）。
- **考核毛利 = 毛利 − 赠品成本 − 订单优惠承担**；
  **订单优惠承担 = 整单优惠（`discount_cents`，已含优惠券抵扣 `coupon_cents`）＋ 积分抵现（`points_used`，100 积分抵 1 元，数值即分）＋ 优惠券抵扣**
  （注：`discount_cents` 已含券抵扣，`coupon_cents` 为单列展示；按 DATA-PLAN 原文订单优惠承担 = 整单优惠 + 积分抵现 + 优惠券抵扣，
  移植时需与源码 `getSalesReport` 的实际求和逐行核对，避免券抵扣重复计算——见附录 F 疑点 1）。
- 考核成本 = 成本 + 赠品成本 + 订单优惠承担；赠品成本 = 成交价 0 元行数量 × 成本价。
- 按商品行分组（品牌/品类/价位段）时，优惠承担按行金额占比分摊；整单优惠不分摊到行（界面有注）。
- 分销口径单独定义：毛利 =（销售额 − 退货冲减）− 净销量成本；考核毛利 = 毛利 − 已给价保 − 已给返利；考核成本 = 成本 + 价保 + 返利。
- 自营服务毛利 = 运营商业务单佣金（本系统唯一的服务类销售）；转化率 = 搭售订单占比。
- 任务式报表 13 指标：销售额/商品销量/毛利/考核毛利/毛利比/考核毛利比/自营服务毛利/自营服务毛利比/平均考核毛利/平均毛利/转化率/剔除赠品成本后毛利/销量配比。
- 员工维度口径：2026-12-05 前开立的订单无店员记录，归入「未记店员（门店团队）」；销售激励仍按门店团队业绩发放，不冒充个人业绩。

## 附录 E：文件上传类动作

文件经 base64 入参 → 服务端 `ctx.blobs` 存 blob，只存 key（`blob_key`/`image_key`/`photo_key`），读取时 `ctx.blobs.getUrl(key)` 返回可访问地址。
部署移植时需另选对象存储（部署代码目前无文件上传存储方案，见主任务说明；建议单独 Aliyun OSS bucket）。

### addSubsidyAttachment

给国补订单上传一张附件照片（发票/身份证/旧机回收证明等），图片存入本系统文件存储。

- `token`: string，必填，min=1
- `tenantId`: number，必填，int、>0
- `orderId`: number，必填，int、>0
- `kind`: string，必填，min=1、max=20、trim
- `fileName`: string，必填，max=120、trim，默认 ""
- `dataBase64`: string，必填，min=1
- `mimeType`: string，必填，max=60、trim，默认 "image/jpeg"

### deleteSubsidyAttachment

删除国补订单的一张附件照片（同时删除存储中的图片文件）。

- `token`: string，必填，min=1
- `tenantId`: number，必填，int、>0
- `attachmentId`: number，必填，int、>0

### uploadAsQuoteImage

给一条维修报价上传配件图片（存入本系统文件存储，替换旧图）。

- `token`: string，必填，min=1
- `tenantId`: number，必填，int、>0
- `quoteId`: number，必填，int、>0
- `dataBase64`: string，必填，min=1
- `mimeType`: string，必填，max=60、trim，默认 "image/jpeg"

### clearAsQuoteImage

删除一条维修报价的配件图片。

- `token`: string，必填，min=1
- `tenantId`: number，必填，int、>0
- `quoteId`: number，必填，int、>0

另含 blob 操作的动作（同表内已列出，此处汇总）：`submitMemberCert`（学生/政企认证照片 `photo_key`）、
`listSubsidyAttachments`/`listAsQuotes`（返回 `image_url`/`photo_url`）、`saveMemberCert` 路径的照片上传。
国补附件 `kind`：发票/身份证/旧机回收证明/其他；`review_status` + `review_note` 审核留痕。

## 附录 F：规格疑点与缺口

1. **考核毛利“订单优惠承担”疑似重复计算**：DATA-PLAN 写“整单优惠（discount_cents，已含优惠券抵扣）+ 积分抵现 + 优惠券抵扣”，
   而 `discount_cents` 已含 `coupon_cents`；若源码求和时三项全加则券抵扣算了两次。移植前必须逐行核对 `getSalesReport`/`runTaskReport` 的实际求和公式。
2. **识别码加单统计口径**：`getRecogCodeStats` 按员工当前 `recog_code` 归集历史订单（订单只存 `staff_id`/姓名/工号快照，未存识别码快照），
   员工改识别码后历史订单按新码归集；是否改为快照口径待用户定夺（DATA-PLAN 已注明此点）。
3. **佣金匹配优先级**：套餐名 > 业务类型 > 运营商，空字段 = 不限；`scheme_id` 为空时用通用规则；手工填佣金覆盖自动计算——移植时需保留该优先级与覆盖逻辑。
4. **串号成本快照**：`serials` 的 `cost_cents`/`supplier` 为采购入库时快照；旧串号无快照时成本比例按商品成本价（即 100%）判定，优出规则据此匹配。
5. **销售单无锁定/在途状态**：门店要货的“订单锁定量”恒为 0、“采购中/调拨中”恒为 0（采购入库与调拨即时到账、无在途单据）；
   安全库存的“现货调拨在途/现货采购在途”恒为 0。移植时保持恒 0 并保留页面注明，不得编造在途单据。
6. **会员充值流水不带门店**：会员卡报表按全商户口径，门店筛选不作用于它；会员档案本身无门店字段（注册门店列恒为“—”）。
7. **销售单经办店员**：2026-12-05 前订单无店员记录；`checkout`/`createTradeInOrder` 的 `staffId` 可选，
   校验为本商户在职员工且归属本门店（管理员归属全店也可）。
8. **国补附件校验**：`attach_check` 开启时附件为空或缺身份证照片的订单不能提交/审核通过；`sn_check` 开启必填串号；
   `no_premium` 开启时补贴额必须 > 0（补贴后售价不得高于原价）。规则默认值见 `subsidy_rules`（未保存过时返回审计默认值，不落行）。
9. **抽奖商品奖**：记“凭记录到店领取”，不扣库存；券奖受总量/限领约束，发不出则本次记未中奖。
10. **折旧口径**：直线法，月折旧 =（原值 − 残值）/（年限 × 12），购入当月不提、次月起提；前 n−1 月取整月额、最后一月补足差额；
    `postDepreciation` 一键补齐至指定月份，重复点击不重复计提（按资产+月份唯一）。
11. **取不到 schema 的动作：无。** 410 个动作全部从源码解析成功（含 `getAuthState` 空请求体）；
    另有 1 处说明：本任务原定用 `artifact.list_actions` 提取，但该工具在本子代理不可用，改用源码只读解析替代，
    动作数 410 高于任务预估的约 370——以源码实际计数为准。
12. **（推断）表间外键**：源码 schema 未声明外键约束，关联（如 `bill_id`、`partner_id`、`linked_order_id`）靠业务代码维护；
    部署移植时建议以外键或应用层校验二选一实现，并在规格书评审时确认。
13. **（推断）`fin_docs` 费用摊销**：`setFinDocStopAmortize` 表明费用单摊销可停止；摊销明细表 `fin_amortizations` 的生成节奏（按月/按次）需再核对源码。
14. **请求层金额单位不统一（已核实）**：多数写动作金额入参用 `*Yuan`（元，服务端 ×100 转分），
    但 checkout 等收银核心动作直接用 `*Cents`（分）。移植时必须按字段名逐个确认单位，不可全按分或全按元处理；
    另有 `amount`（无后缀）等极少数裸数字段，需结合 handler 的换算代码确认。
15. **部署代码对照**：部署代码 `~/workspace/phone-retail-deploy/` 仅 Phase 1（14 表 / 37 接口），
    与本规格书的 410 动作 / 136 表差距即为待移植范围；`push_repo.py` 非空仓库推送路径已知损坏，同步推送前须先修复。
