# 售后模块接口文档（部署代码 /api/aftersales）

> 来源：SPEC-artifact-v26.md §11（35 个动作）+ §16 getPlatformAfterSalesStats。
> 挂载由统筹在 `server/src/routes.ts` 做（本文件只导出 `aftersalesRouter`，基址 `/api/aftersales`）。
> 约定：
> - 金额出入参一律用**元**（number，2 位小数）；响应沿用 artifact 的 `*_cents` 字段名，但值是元（÷100 换算后）。
> - 所有 id 均为部署的 **uuid 字符串**，不是 artifact 的整数 id。
> - 全部接口需登录（`requireAuth`）；租户取自会话，跨租户引用一律 403。
> - 记账统一走 `postFlow`（`common.ts` 占位实现）：**财务模块实现前调用会抛错，业务写操作随事务回滚**，
>   即售后完成记账、旧件转售、厂家买断、价保发放等带记账动作在财务落地前会失败，属已知待办，见文末。
> - 金额为 0 的流水不记账（附录 C：金额必须为正）。
> - **被略过的上传入口（按用户决定不同步）**：`uploadAsQuoteImage`、`clearAsQuoteImage` 未实现，
>   未引用 `server/src/lib/storage.ts`；`as_quotes.image_key/image_url` 字段保留但恒为空，
>   `list-as-quotes` 返回的 `image_url` 恒为 `""`。报价的新增/查询/启用停用与接件带入逻辑照常。

## 新增表（9 张，共 168 列）

| 表 | 列数 | 说明 |
|---|---|---|
| `as_orders` | 41 | 售后单（kind repair/return/exchange；status pending_check→pending_quote→pending_repair→repairing→pending_pickup→done/cancelled；fee_posted/parts_posted 防重复记账；reversed 退换冲减标记；buyout 厂家买断标记；converted_to sales/recycle） |
| `as_factory_orders` | 29 | 厂家单（status sent/repairing/returned；buyout_status pending/bought 单独跟踪） |
| `as_quotes` | 17 | 维修报价表（按机型+故障类型；store_id 为空=全部门店通用；图片字段留空，见上） |
| `as_transfers` | 17 | 维修单转地区记录（status pending/received/cancelled） |
| `as_old_parts` | 16 | 旧件库存（status in_stock/sold/scrapped/used） |
| `as_old_part_sales` | 13 | 旧件转售记录 |
| `as_discount_rules` | 9 | 折退规则（days_limit 天内、rate_bp 万分比按原价折价退回） |
| `as_price_rules` | 8 | 价格保护规则（购机后 days 天内降价补差） |
| `as_price_payouts` | 18 | 价格保护补差发放记录（status pending/paid/cancelled；同规则同明细不重复生成） |

## 接口清单（34 个：33 个售后动作 + 1 个平台汇总）

### 售后单

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/aftersales/list-after-sales-orders` | 售后单列表 | `kind?（repair/return/exchange/all，默认all）, status?, storeId?, fromMs?, toMs?, buyoutOnly?（true=只列待厂家买断）, keyword?, limit?（默认200）` |
| POST | `/api/aftersales/create-after-sales-order` | 添加售后单（维修/退货/换货；可关联销售订单、会员、商品串号；可挂折退规则） | `storeId, kind, customerName, customerPhone?, memberId?, salesOrderId?, productId?, productName?, imei?, faultType?, faultDesc?, warranty?, quoteYuan?, refundYuan?, ruleId?, exchangeProductId?, exchangeImei?, exchangeDiffYuan?, note?`。返回 `id, order_no, suggested_refund_cents`（折退规则按原价比例算出的建议退款额，元；仅规则+原单+商品齐全且在天数内时有值） |
| POST | `/api/aftersales/update-after-sales-order` | 更新售后单：检测结果、报价、维修费、配件成本、收款账户、退款/差价、买断标记 | `id` + 需改字段（`inspectionResult?, faultType?, warranty?, quoteYuan?, feeYuan?, partsCostYuan?, accountId?, refundYuan?, exchangeDiffYuan?, buyout?, buyoutFactory?, buyoutYuan?, note?`，仅传非 null 的字段生效）。已记账的维修费/配件成本不可再改 |
| POST | `/api/aftersales/set-after-sales-status` | 推进状态（待检测→待报价→待维修→维修中→待取机→已完成/已取消） | `id, status`。完成维修单记「维修收款」+「维修配件支出」（各只记一次）；完成退换单先冲减原订单（商品回库、串号恢复、退款/差价流水、会员累计消费冲回），再置完成 |
| POST | `/api/aftersales/transfer-after-sales` | 维修单转地区（转本商户其他门店或外部维修中心），售后单标记已转出待接收 | `id, toStoreId?, toLabel?, note?`（二者至少填其一） |
| POST | `/api/aftersales/receive-as-transfer` | 转地区接收确认：归属变更到转入门店（或记外部位置） | `id`（转地区记录 id） |
| POST | `/api/aftersales/cancel-as-transfer` | 撤销待接收的转地区记录，售后单恢复原门店处理 | `id`（转地区记录 id） |
| GET | `/api/aftersales/list-after-sales-transfers` | 转地区记录列表 | `asOrderId?, fromStoreId?, toStoreId?, status?, warranty?, productType?, fromMs?, toMs?, limit?` |
| POST | `/api/aftersales/convert-after-sales-to-stock` | 已完成售后单机器转库存：转销售库存（生成二手机商品+串号）或转回收库存 | `id, target（sales/recycle）, priceYuan?, costYuan?, name?`。返回 `converted_id` |

### 厂家单

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/aftersales/list-factory-orders` | 厂家单列表 | `status?, storeId?, keyword?（厂家/厂家单号/快递单号/售后单号/原因）, limit?` |
| POST | `/api/aftersales/create-factory-order` | 厂家单录入（返厂维修，可带配件明细与接件人/维修人，可关联售后单） | `storeId, asOrderId?, factoryName, factoryNo?, channel?, warranty?, sentDate?, expressNo?, reason?, partName?, partSpec?, barcode?, productId?, partCostYuan?, partFeeYuan?, qty?, receiverName?, repairerName?, note?`。返回 `id` |
| GET | `/api/aftersales/list-factory-buyouts` | 厂家买断跟踪列表（与厂家单同一批记录） | `storeId?, factoryNo?, buyoutStatus?（pending/bought）, fromMs?, toMs?, limit?` |
| POST | `/api/aftersales/buyout-factory-orders` | 批量买断：逐单填买断金额、统一买断日期；金额记「厂家买断结算」（应收待结算），同步关联售后单买断标记 | `items[{id, buyoutYuan}], buyoutDate?`。返回 `bought, total_cents（元）`。已买断的单报错 |
| POST | `/api/aftersales/set-factory-order-status` | 厂家单返厂状态：已寄出→维修中→已返回 | `id, status（sent/repairing/returned）, returnDate?（返回时）` |

### 维修报价

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/aftersales/list-as-quotes` | 维修报价查询：按门店（通用报价一并返回）、机型、故障类型、配件名称、分类；关联配件商品带实时库存 | `storeId?, model?, faultType?, partName?, category?, includeInactive?（默认false）, limit?`。接件开维修单时按机型+故障类型查同一接口带入报价 |
| POST | `/api/aftersales/save-as-quote` | 新增/修改维修报价（可拆配件费与人工费；可限定门店、关联配件商品） | `id?, storeId?, model, faultType, productId?, partName?, spec?, category?, quoteYuan, partsYuan?, laborYuan?, note?`。返回 `id` |
| POST | `/api/aftersales/set-as-quote-active` | 启用/停用一条维修报价 | `id, active` |

### 旧件管理

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/aftersales/list-old-parts` | 旧件库存列表 | `status?, storeId?, warranty?, fromMs?, toMs?, keyword?, limit?` |
| POST | `/api/aftersales/create-old-part` | 旧件入库（可关联来源售后单） | `storeId, asOrderId?, name, spec?, productId?, serial?, costYuan?, warranty?, collector?, qty?, note?`。返回 `id` |
| POST | `/api/aftersales/set-old-part-status` | 变更旧件状态：报废/再利用（售罄由转售自动置位） | `id, status（in_stock/scrapped/used）` |
| GET | `/api/aftersales/list-old-part-sales` | 旧件转售列表；同时返回在库旧件总库存量与总成本（页脚口径） | `storeId?, keyword?, channel?, accountId?, fromMs?, toMs?, limit?`。返回 `sales, total_stock_qty, total_stock_cost_cents（元）` |
| POST | `/api/aftersales/sell-old-part` | 旧件转售：扣减库存，售罄自动置已转售，收入记「旧件转售收入」 | `partId, qty?, priceYuan（本次转售总金额）, buyer?, channel?, accountId?, saleDate?`。返回 `id` |

### 折退规则 / 价格保护

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/aftersales/list-discount-rules` | 折退规则列表 | `includeInactive?（默认true）` |
| POST | `/api/aftersales/save-discount-rule` | 新增/修改折退规则 | `id?, name, category?, daysLimit?, ratePercent（0–100，入库转万分比 rate_bp）, note?`。返回 `id` |
| POST | `/api/aftersales/set-discount-rule-active` | 启用/停用折退规则 | `id, active` |
| GET | `/api/aftersales/list-price-rules` | 价格保护规则列表 | `includeInactive?（默认true）` |
| POST | `/api/aftersales/save-price-rule` | 新增/修改价格保护规则 | `id?, name, days（1–3650）, category?, note?`。返回 `id` |
| POST | `/api/aftersales/set-price-rule-active` | 启用/停用价格保护规则 | `id, active` |
| POST | `/api/aftersales/generate-price-payouts` | 按规则生成补差：扫描规则天数内已付款销售单，现价低于购买价的明细行生成待发放补差（同规则同明细不重复） | `ruleId`。返回 `created` |
| GET | `/api/aftersales/list-price-payouts` | 补差发放记录列表 | `status?, storeId?, limit?` |
| POST | `/api/aftersales/pay-price-payout` | 发放补差：记「价格保护支出」，记录置已发放 | `id, accountId?` |
| POST | `/api/aftersales/cancel-price-payout` | 取消待发放的补差记录（不记账） | `id` |

### 统计 / 平台汇总

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/aftersales/get-after-sales-stats` | 售后统计：单数、维修收入、配件成本、退换单数与退款、待处理、厂家买断、旧件转售、价保发放，按门店汇总 | `storeId?, fromMs?, toMs?` |
| GET | `/api/aftersales/platform-after-sales-stats` | 全平台售后汇总（仅超级管理员） | 无 |

## 冒烟测试

前置：已登录商户会话（cookie），`STORE_A` 为本商户门店 uuid。金额均为元。

### 链路 1：售后单流转 → 完成记维修收款

1. `POST /api/aftersales/save-as-quote` `{model:"iPhone 15", faultType:"换屏", quoteYuan:580, partsYuan:380, laborYuan:200}` → `{id: QUOTE_ID}`。
2. `GET /api/aftersales/list-as-quotes?model=iPhone 15&faultType=换屏` → 1 条，`quote_cents=580, parts_cents=380, labor_cents=200`（接件带入用同一接口）。
3. `POST /api/aftersales/create-after-sales-order` `{storeId: STORE_A, kind:"repair", customerName:"赵六", customerPhone:"13900000002", productName:"iPhone 15", imei:"AS-001", faultType:"换屏", faultDesc:"屏幕碎裂", quoteYuan:580}` → `{id: AS_ID, order_no}`。
4. 依次 `POST /api/aftersales/set-after-sales-status` `{id: AS_ID, status:"pending_quote"}` → `"pending_repair"` → `"repairing"` → `"pending_pickup"`，每次 `{ok:true}`。
5. `POST /api/aftersales/update-after-sales-order` `{id: AS_ID, feeYuan:580, partsCostYuan:380}` → `{ok:true}`。
6. `POST /api/aftersales/set-after-sales-status` `{id: AS_ID, status:"done"}` → `{ok:true}`（财务模块实现前此步会因 postFlow 占位抛错而回滚，见文末；财务落地后应成功，并记「维修收款」580 入账与「维修配件支出」380 出账，各只记一次）。
7. `GET /api/aftersales/list-after-sales-orders?status=done` → 该单 `status=done, fee_posted=true, parts_posted=true`。
8. `GET /api/aftersales/get-after-sales-stats` → `total_count=1, repair_count=1, repair_income_cents=580, parts_cost_cents=380, done_count=1`。

### 链路 2：维修报价查询带入（接件场景）

1. 同链路 1 第 1–2 步建好报价后，开单时不再手填价格：`GET /api/aftersales/list-as-quotes?storeId=STORE_A&model=iPhone 15&faultType=换屏` 应返回该报价（含通用报价），`quote_cents` 即带入价。
2. 停用验证：`POST /api/aftersales/set-as-quote-active` `{id: QUOTE_ID, active:false}` 后默认查询不再返回该报价；`includeInactive=true` 时返回。

### 链路 3：旧件转售记收入

1. `POST /api/aftersales/create-old-part` `{storeId: STORE_A, name:"旧屏幕", spec:"iPhone 15 原装", serial:"OP-001", costYuan:50, qty:2}` → `{id: PART_ID}`。
2. `GET /api/aftersales/list-old-parts?status=in_stock` → 1 条，`qty=2, cost_cents=50`。
3. `POST /api/aftersales/sell-old-part` `{partId: PART_ID, qty:1, priceYuan:120, channel:"闲鱼", buyer:"孙七"}` → `{id: SALE_ID}`（财务落地前此步因 postFlow 占位抛错，见文末）。
4. `GET /api/aftersales/list-old-parts` → 该旧件 `qty=1, status=in_stock`；再卖 1 件后 `qty=0, status=sold`。
5. `GET /api/aftersales/list-old-part-sales` → 1 条，`price_cents=120`；`total_stock_qty` 与 `total_stock_cost_cents` 为在库旧件汇总。
6. `GET /api/aftersales/get-after-sales-stats` → `old_part_sale_cents=120`。

### 链路 4：退换单完成自动回库与冲减（需先有一张已付款销售单 ORDER_ID，含商品 PRODUCT_Y 与串号 SERIAL_Y）

1. `POST /api/aftersales/create-after-sales-order` `{storeId: STORE_A, kind:"return", customerName:"周八", salesOrderId: ORDER_ID, productId: PRODUCT_Y, productName:"iPhone 15", imei: SERIAL_Y, refundYuan:5999}` → `{id}`。
2. `POST /api/aftersales/set-after-sales-status` `{id, status:"done"}` → `{ok:true}`；商品回库 +1，串号 `SERIAL_Y` 恢复 `in_stock`，记「退款」5999 出账，会员累计消费冲减 5999。
3. `GET /api/aftersales/list-after-sales-orders?status=done` → 该单 `reversed=true`。

## 已知待办（需统筹/财务模块衔接）

1. **postFlow 仍是占位实现**：同回收模块。售后完成记账、退换冲减、旧件转售收入、厂家买断结算、价保发放均已按附录 C 类别接好并放在事务内；财务模块实现 `postFlow` 后自动生效，在此之前带记账的写动作会失败回滚。
2. **被略过的上传入口**：`uploadAsQuoteImage`、`clearAsQuoteImage` 未实现（用户决定本次不同步）；`as_quotes.image_key/image_url` 留空，`list-as-quotes` 的 `image_url` 恒为空字符串。
3. **tsc 现状**：`npx tsc -p server/tsconfig.json --noEmit` 在本模块文件上 0 错误；剩余 8 个错误是 `schema.ts` 里 `fin_partners/fin_bills/fin_writeoffs/fin_deposits` 被财务模块与国补模块重复定义（两处），不在本模块职责内，未动。
4. **附录 C 与源码方向差异一处**：以旧换新用会员余额支付时，artifact 源码记「会员余额消费」方向为 out，附录 C 标为 in；本模块按附录 C（in）实现。
