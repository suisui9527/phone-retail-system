# 回收模块接口文档（部署代码 /api/recycle）

> 来源：SPEC-artifact-v26.md §3（25 个动作）+ §16 getPlatformRecycleStats。
> 挂载由统筹在 `server/src/routes.ts` 做（本文件只导出 `recycleRouter`，基址 `/api/recycle`）。
> 约定：
> - 金额出入参一律用**元**（number，2 位小数）；响应沿用 artifact 的 `*_cents` 字段名，但值是元（÷100 换算后）。
>   例外：`trade_in_cents` 对应 `orders.trade_in_cents` 列，单位仍是**分**（整数）。
> - 所有 id（订单/库存台/门店/商品/会员等）均为部署的 **uuid 字符串**，不是 artifact 的整数 id。
> - 全部接口需登录（`requireAuth`）；租户取自会话，跨租户引用一律 403。
> - 记账统一走 `postFlow`（`common.ts` 占位实现）：**财务模块实现前调用会抛错，业务写操作随事务回滚**，
>   即确认回收/转售/增值完成等带记账动作在财务落地前会失败，属已知待办，见文末。
> - 金额为 0 的流水不记账（附录 C：金额必须为正）。

## 新增表（10 张，共 116 列）

| 表 | 列数 | 说明 |
|---|---|---|
| `recycle_orders` | 19 | 回收单（status pending/recycled/cancelled/resold；source direct/tradein/purchase） |
| `recycle_stock` | 13 | 回收库存逐台（与销售库存严格分开；status in_stock/resold/converted/returned/removed） |
| `recycle_transfers` | 7 | 回收库存调拨单 |
| `recycle_stocktakes` | 7 | 回收库存盘点 |
| `recycle_value_adds` | 20 | 回收机增值单（pending/done/void；增值后成本=回收成本+维修成本） |
| `recycle_cancel_feedbacks` | 17 | 回收取消回访（取消单时自动生成，recovered null=待回访） |
| `recycle_purchases` | 10 | 回收采购单（paid/unpaid 快照未付差额） |
| `recycle_resales` | 8 | 回收转售单 |
| `recycle_returns` | 7 | 回收退货记录 |
| `trade_ins` | 8 | 以旧换新单（连接销售单与回收单） |

另：回收采购未付差额写入财务模块的 `fin_bills`（kind=payable、source=recycle_purchase、status=open；
供应商无往来档案时 `partner_id` 为空，以 `partner_name` 认供应商）。

## 接口清单（26 个：25 个回收动作 + 1 个平台汇总）

### 回收单

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| POST | `/api/recycle/create-recycle-order` | 新增回收单（待检测） | `storeId, brand, model, imei, grade, inspection[{item,result}], priceYuan, customerName, customerPhone, accountId?, note`。同串号已在回收库存中时 400 |
| GET | `/api/recycle/list-recycle-orders` | 列出回收单 | `status?（pending/recycled/cancelled/resold）, storeId?, keyword?（品牌/型号/串号/客户/单号）, limit?（默认100）` |
| POST | `/api/recycle/confirm-recycle-order` | 确认回收：入回收库存 + 记「回收付款」出账 | `orderId, accountId?（默认单上账户）`。仅 pending 可确认 |
| POST | `/api/recycle/cancel-recycle-order` | 取消回收单（必填原因）；已回收且在库的移出库存并记「回收退款」冲回；自动生成待回访记录 | `orderId, reason`。已转售/已转销售机不可取消 |

### 回收库存 / 调拨 / 盘点

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/recycle/list-recycle-stock` | 查询回收库存（逐台） | `keyword?, storeId?, status?（默认 in_stock）, limit?（默认200）`。返回 `units, in_stock_count, in_stock_value_cents（元）, in_stock_cost_cents（元）` |
| POST | `/api/recycle/transfer-recycle-stock` | 回收机调拨到另一门店，生成调拨单 | `stockId, toStoreId, note?`。仅在库可调拨 |
| GET | `/api/recycle/list-recycle-transfers` | 列出回收调拨单 | `limit?（默认100）` |
| POST | `/api/recycle/create-recycle-stocktake` | 回收库存盘点；盘亏串号移出在库 | `storeId, countedCount, missingImeis[], note?`。返回 `ok, expected_count, counted_count, removed_count` |
| GET | `/api/recycle/list-recycle-stocktakes` | 列出盘点记录 | `storeId?, limit?（默认50）` |

### 转销售机 / 增值

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| POST | `/api/recycle/convert-recycle-to-product` | 回收机转销售机：生成二手机商品（串号管理）进正常库存 | `stockId, priceYuan, name?`。返回 `product_id`。商品 category=`二手机`，barcode 置空（避免租户内 barcode 唯一冲突） |
| POST | `/api/recycle/add-recycle-value-add` | 新增增值单（待处理）：成本=回收成本+维修成本自动算 | `stockId, kind（维修/换件/翻新/其他）, costYuan, newValueYuan?, partName?, partSerial?, partCostYuan?, accountId?, note?`。返回 `ok, id, doc_no` |
| POST | `/api/recycle/complete-recycle-value-add` | 完成增值单：按当前成本重算更新库存台成本与估值，记「回收增值支出」 | `id`。仅 pending 可完成 |
| POST | `/api/recycle/void-recycle-value-add` | 作废待处理增值单 | `id`。已完成/已作废不可再作废 |
| GET | `/api/recycle/list-recycle-value-adds` | 列出增值单 | `stockId?, storeId?, status?, keyword?（单号）, dateFrom?, dateTo?, limit?` |

### 取消回访

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/recycle/list-recycle-cancel-feedbacks` | 列出取消回访记录 | `storeId?, recovered?（pending/yes/no）, dateFrom?, dateTo?, limit?` |
| POST | `/api/recycle/register-recycle-cancel-feedback` | 登记回访反馈（可再次登记修正） | `feedbackId, recovered（bool）, feedbackDate?（默认今天）, note?` |

### 回收采购 / 退货 / 转售

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| POST | `/api/recycle/create-recycle-purchase` | 批量收购：每台生成已回收的回收单并入回收库存；付款记「回收付款」，未付差额记 `fin_bills` 供应商应付 | `storeId, supplier, items[{brand, model, imei, grade, priceYuan}], paidYuan?（默认全额）, dueDate?, accountId?, note?`。返回 `purchase_id, total_cost_cents（元）` |
| GET | `/api/recycle/list-recycle-purchases` | 回收采购入库列表（含每台机器状态） | `limit?（默认50）` |
| POST | `/api/recycle/return-recycle-stock` | 回收采购退货；有退款记「回收退货退款」 | `stockId, reason, refundYuan?（默认0）, accountId?` |
| POST | `/api/recycle/create-recycle-resale` | 回收转售出库，记「回收转售收款」，来源回收单同步为已转售 | `stockId, buyerName?, priceYuan, accountId?`。返回 `resale_id` |
| GET | `/api/recycle/list-recycle-resales` | 列出转售记录（含成本、售价、毛利 `gross_cents`） | `storeId?, limit?` |

### 以旧换新

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| POST | `/api/recycle/create-trade-in-order` | 以旧换新开单：旧机抵扣计入新机销售单优惠并单列，实收减少；旧机进回收库存（不记回收付款流水），新机正常出库扣串号 | `storeId, memberId?, staffId?, payMethod（现金/微信/支付宝/银行卡/会员余额/其他）, discountCents?（分→元）, pointsToUse?, items[{productId, qty, priceCents（分→元）, imei?}], oldBrand?, oldModel, oldImei, oldGrade?, tradeInYuan, customerName?, customerPhone?`。返回 `order_id, order_no, total_cents（实收，元）, points_earned, recycle_order_id, trade_in_cents（分）`；实收按支付方式记「销售收款」/「会员余额消费」。作废新机单连带取消回收单：`routes.ts` 的 voidOrder 未动，需统筹补（见下） |
| GET | `/api/recycle/list-trade-ins` | 以旧换新订单管理列表 | `storeId?, limit?` |

### 统计 / 报表 / 平台汇总

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/recycle/get-recycle-stats` | 回收统计（时间段内回收/转售/以旧换新 + 当前库存，按门店汇总） | `storeId?, fromMs?, toMs?` |
| GET | `/api/recycle/get-recycle-report` | 回收报表（回收按门店/品牌、转售、转销售机后经销售单售出、库存） | `storeId?, fromMs?, toMs?` |
| GET | `/api/recycle/platform-recycle-stats` | 全平台回收汇总（仅超级管理员） | 无 |

## 冒烟测试

前置：已登录商户会话（cookie），`STORE_A`、`STORE_B` 为本商户门店 uuid，`PRODUCT_X` 为串号管理商品，
`SERIAL_X` 为其在 `STORE_A` 的在库串号。金额均为元；`trade_in_cents` 返回分。

### 链路 1：回收单新增 → 确认 → 进回收库存 → 转售出库记流水

1. `POST /api/recycle/create-recycle-order` `{storeId: STORE_A, brand:"苹果", model:"iPhone 15", imei:"REC-001", grade:"95新", inspection:[{item:"屏幕",result:"完好"}], priceYuan:2000, customerName:"张三", customerPhone:"13800000001"}` → 201，`order.status="pending"`。
2. `GET /api/recycle/list-recycle-stock?status=in_stock` → `in_stock_count=0`（未确认不入库存）。
3. `POST /api/recycle/confirm-recycle-order` `{orderId: <上步 order.id>}` → `{ok:true}`（财务模块实现前此步会因 postFlow 占位抛错而回滚，见文末；财务落地后应成功）。
4. `GET /api/recycle/list-recycle-stock?status=in_stock` → 1 台，`cost_cents=2000, value_cents=2000`，`in_stock_value_cents=2000`。
5. `POST /api/recycle/create-recycle-resale` `{stockId: <库存台 id>, buyerName:"李四", priceYuan:2600}` → `{resale_id}`。
6. `GET /api/recycle/list-recycle-resales` → 1 条，`cost_cents=2000, price_cents=2600, gross_cents=600`；`GET /api/recycle/list-recycle-orders?status=resold` → 该单状态 `resold`。
7. `GET /api/recycle/get-recycle-stats` → `recycled_count=1, recycled_cents=2000, resold_count=1, resold_cents=2600, stock_count=0`。

### 链路 2：以旧换新（新机出库、旧机进回收库存、trade_in_cents 有值）

1. `POST /api/recycle/create-trade-in-order` `{storeId: STORE_A, payMethod:"微信", discountCents:0, pointsToUse:0, items:[{productId: PRODUCT_X, qty:1, priceCents:599900, imei: SERIAL_X}], oldBrand:"华为", oldModel:"Mate 60", oldImei:"OLD-001", oldGrade:"9成新", tradeInYuan:1500, customerName:"王五"}` → `order_id, order_no, total_cents=4499（5999-1500）, trade_in_cents=150000, recycle_order_id` 有值。
2. `GET /api/recycle/list-recycle-stock?keyword=OLD-001` → 旧机在库，`cost_cents=1500`。
3. `GET /api/recycle/list-trade-ins` → 1 条，新机单号与旧机回收单号、抵扣 1500、实收 4499 一一对应。
4. 新机串号：`SERIAL_X` 在销售库存中状态变为 `sold`（经由 `/api/orders` 列表或串号查询验证）。

### 链路 3：取消回收单留原因 + 回访

1. 新建一单后 `POST /api/recycle/cancel-recycle-order` `{orderId, reason:"客户反悔"}` → `{ok:true}`；列表中该单 `status=cancelled, cancel_reason="客户反悔"`。
2. `GET /api/recycle/list-recycle-cancel-feedbacks?recovered=pending` → 1 条待回访（`recovered=null`）。
3. `POST /api/recycle/register-recycle-cancel-feedback` `{feedbackId, recovered:false, feedbackDate:"2026-12-05", note:"已电话回访"}` → `{ok:true}`；再查该记录 `status="done", recovered=false`。

## 已知待办（需统筹/财务模块衔接）

1. **postFlow 仍是占位实现**：`common.ts` 的 `postFlow` 目前抛错「资金流水模块尚未实现」。本模块所有记账调用（回收付款/退款、转售收款、增值支出、退货退款、以旧换新收款、采购付款）均已按附录 C 类别接好并放在事务内；财务模块实现 `postFlow` 后自动生效，在此之前带记账的写动作会失败回滚。
2. **作废新机单连带取消回收单**：以旧换新单作废时应连带取消其回收单（回收单状态 recycled→cancelled，旧机移出回收库存）。`routes.ts` 的 `/orders/:id/void` 未动（按任务要求不改），需统筹在 voidOrder 里补：查 `trade_ins.order_id`，再按 cancelRecycleOrder 的规则处理对应回收单。
3. **tsc 现状**：`npx tsc -p server/tsconfig.json --noEmit` 在本模块文件上 0 错误；剩余 8 个错误是 `schema.ts` 里 `fin_partners/fin_bills/fin_writeoffs/fin_deposits` 被财务模块与国补模块重复定义（两处），不在本模块职责内，未动。
