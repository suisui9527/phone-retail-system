# 资产模块接口（assets.ts）

## 通用约定

- 挂载：`app.use('/api', assetsRouter)`（由统筹在 `routes.ts` 做，本文件不改 `routes.ts`）。本文件内路径已含 `/assets` 前缀。
- 认证：全部接口走会话登录；租户取自登录态；`get-platform-asset-stats` 仅 `super_admin` 可用。跨租户引用门店/资产一律 403。
- 方法映射：GET 查 `list*` / `get*`，POST 其余。GET 参数在 query，POST 参数在 JSON body。
- **金额单位：出入参一律用元（number，保留 2 位小数）。规格书中 `*_cents` 命名的响应字段，其值也为元**（部署 numeric(12,2) 元；artifact 的“分”已在边界 ÷100 换算）。例如 `original_cents: 5000` 表示 5000 元。
- ID：部署版用 UUID 字符串。
- 记账：资产购入、折旧、维修支出、报废损失、售出收入、办公用品购入走 `postFlow`（`routes/common.ts` 占位实现）。**财务模块落地 `postFlow` 实现前，调用这些接口会返回 500「资金流水模块尚未实现」，且业务写操作随事务回滚**；待财务模块落地后复测。不记账的查询与纯登记类接口不受影响。
- 新列表初始为空，不造假数据。

## 接口清单（20 个）

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/assets/list-asset-products | 资产商品目录 | kind=fixed\|office（必填）, includeInactive=true |
| POST | /api/assets/save-asset-product | 新增/修改资产商品 | id?, kind=fixed\|office, name, category?, spec?, unit, refPriceYuan |
| POST | /api/assets/set-asset-product-active | 启用/停用资产商品 | id, active |
| POST | /api/assets/register-fixed-asset | 登记固定资产（直线法；记「资产购入」流水 + 购入变动留痕） | productId?, name, category?, purchaseDate=YYYY-MM-DD, originalYuan, lifeYears 1-50, residualBp=500, storeId, custodianName?, accountId?, note? |
| GET | /api/assets/list-fixed-assets | 固定资产列表（每台带累计折旧与净值） | storeId?, status?, category?, limit≤300 |
| GET | /api/assets/list-my-fixed-assets | 当前登录人保管的资产（保管人姓名 = 登录账号名） | — |
| POST | /api/assets/post-depreciation | 按月计提折旧至指定月份（补齐未计提月份；每台合计记一笔「固定资产折旧」流水） | period=YYYY-MM |
| GET | /api/assets/list-asset-depreciations | 折旧明细 | assetId?, period?, limit≤500 |
| POST | /api/assets/change-fixed-asset | 资产变动：调拨/送修/维修完成/报废/状态变更（全程留痕） | assetId, type=transfer\|repair\|repair_done\|scrap\|status, toStoreId?, statusTarget=in_use\|idle, costYuan?, accountId?, detail? |
| POST | /api/assets/sell-fixed-asset | 出售资产（售出收入记「资产售出收入」流水，状态置已售出） | assetId, saleDate=YYYY-MM-DD, priceYuan, buyer?, accountId?, note? |
| GET | /api/assets/list-asset-changes | 固定资产变动明细 | assetId?, type?, limit≤300 |
| GET | /api/assets/list-asset-sales | 固定资产售出明细 + 售价总额 | limit≤300 |
| GET | /api/assets/list-office-supplies | 办公用品库存（按门店，带每项库存总值） | storeId?, limit≤300 |
| POST | /api/assets/register-office-supply | 登记办公用品入库（记入库变动；选了付款账户时记「办公用品购入」流水） | productId?, name, spec?, storeId, qty≥1, priceYuan, accountId? |
| POST | /api/assets/adjust-office-supply | 办公用品调整：restock 入库 / stocktake 盘点校准 / loss 报损 | supplyId, type=restock\|stocktake\|loss, qty, accountId?, note? |
| POST | /api/assets/use-office-supply | 办公用品领用（库存不足拦截；生成领用记录与变动记录） | supplyId, userName, qty≥1, useDate=YYYY-MM-DD, purpose? |
| GET | /api/assets/list-office-usages | 办公用品领用记录 | supplyId?, limit≤300 |
| GET | /api/assets/list-office-movements | 办公用品变动记录 | supplyId?, type?, limit≤300 |
| GET | /api/assets/get-asset-stats | 资产统计（固定资产总值/累计折旧/净值、办公用品库存总值，按门店汇总） | — |
| GET | /api/assets/get-platform-asset-stats | 全平台资产汇总（仅超级管理员） | — |

## 口径说明

- 折旧（直线法，附录 F 疑点 10）：月折旧 =（原值 − 残值）/（年限 × 12），残值 = 原值 × residualBp / 10000；购入当月不提、次月起提；前 n−1 月取整月额（向下取整到分）、最后一月补足差额；同一资产同一月份只计提一次，重复点击不重复计提。累计折旧不落库，由折旧明细实时汇总；净值 = 原值 − 累计折旧。
- 资产状态：在用 in_use / 闲置 idle / 维修 repair / 报废 scrapped / 售出 sold；已报废或已售出的资产不能再变动或出售。统计口径为在用口径（在用/闲置/维修），不含已售出与已报废。
- 报废按剩余净值记「资产报废损失」流水（净值 0 时不记流水但变动留痕）；维修完成有费用时记「资产维修支出」流水。
- 办公用品盘点（stocktake）按盘点数校准库存；报损数量超过库存时拦截。
- `list-my-fixed-assets` 按登录人姓名（登录账号 `username`）匹配保管人。

## 冒烟测试

以下序列需先登录（会话 cookie）并选定商户；`$STORE` 为门店 id。记账类步骤需财务模块 `postFlow` 落地后才可通过，在此之前会返回 500 且不落库。

1. 登记固定资产 → 计提折旧 → 净值变化
   - `POST /api/assets/register-fixed-asset` `{name:"收银电脑", category:"电脑设备", purchaseDate:"2026-01-15", originalYuan:12000, lifeYears:5, residualBp:500, storeId:$STORE, custodianName:"<登录账号名>"}` → 返回资产，`accrued_cents` 0，`net_cents` 12000。
   - 月折旧 = (12000 − 600) / 60 = 190 元/月。
   - `POST /api/assets/post-depreciation` `{period:"2026-03"}` → `posted_rows` 2（2026-02、2026-03 两个月，购入当月 2026-01 不提），`posted_cents` 380（元），`asset_count` 1。
   - `GET /api/assets/list-fixed-assets` → 该资产 `accrued_cents` 380，`net_cents` 11620。
   - 再调一次 `POST /api/assets/post-depreciation` `{period:"2026-03"}` → `posted_rows` 0（不重复计提）。
   - `GET /api/assets/list-asset-depreciations?period=2026-02` → 有 1 行 190 元。
2. 变动与出售链路
   - `POST /api/assets/change-fixed-asset` `{assetId:<id>, type:"status", statusTarget:"idle"}` → 状态 idle；再 `{type:"status", statusTarget:"in_use"}` → 回在用。
   - `POST /api/assets/change-fixed-asset` `{assetId:<id>, type:"repair"}` → repair；`{type:"repair_done", costYuan:200}` → 回在用（需 `postFlow` 落地才记维修支出）。
   - `POST /api/assets/sell-fixed-asset` `{assetId:<id>, saleDate:"2026-12-05", priceYuan:9000, buyer:"张三"}` → 返回售出明细，`book_value_cents` 为出售时净值；`GET /api/assets/list-fixed-assets` 里该资产状态为 sold。
3. 办公用品链路
   - `POST /api/assets/register-office-supply` `{name:"A4纸", storeId:$STORE, qty:100, priceYuan:30}` → 库存 100。
   - `POST /api/assets/use-office-supply` `{supplyId:<id>, userName:"李四", qty:120, useDate:"2026-12-05"}` → 400「库存不足」。
   - `POST /api/assets/use-office-supply` `{..., qty:20, ...}` → 成功，库存 80；`GET /api/assets/list-office-movements?supplyId=<id>` 有入库与领用两条记录。
