# 库存优化模块接口（inventory-ext.ts）

## 通用约定

- 挂载：`app.use('/api', inventoryExtRouter)`（由统筹在 `routes.ts` 做，本文件不改 `routes.ts`）。本文件内路径已含 `/inventory` 前缀。
- 认证：全部接口走会话登录；租户取自登录态。跨租户引用门店/商品/串号一律 403。
- 方法映射：GET 查 `list*` / `get*`，POST 其余。GET 参数在 query，POST 参数在 JSON body。
- **金额单位：出入参一律用元（number，保留 2 位小数）。规格书中 `*_cents` 命名的响应字段，其值也为元**（部署 numeric(12,2) 元；artifact 的“分”已在边界 ÷100 换算）。
- ID：部署版用 UUID 字符串。
- **恒为 0 的量**：调拨在途 / 采购在途——采购与调拨即时到账、无在途单据，安全库存接口如实返回 `in_transit_purchase: 0`、`in_transit_transfer: 0`，不编造在途单据。
- 记账：物流费用结算走 `postFlow`（`routes/common.ts` 占位实现）。**财务模块落地前 `settle-logistics` 会返回 500「资金流水模块尚未实现」且回滚**，待落地后复测。
- 不改现有 `/api/stock`：收银、调拨、分销、以旧换新选串号时用的仍是 Phase 1 的 `GET /api/stock`；本模块新增 `GET /api/inventory/list-serials` 返回带优出标记与库龄的串号列表供各处选用。
- 新列表初始为空，不造假数据。

## 接口清单（18 个）

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/inventory/list-serials | 某门店某商品在库串号（优出标记排最前，带优出标记与库龄） | storeId（必填）, productId（必填） |
| POST | /api/inventory/check-serials | 串码存在性预检（批量入库用，只读）：返回入参中已在本商户建档的串码及状态 | serials: string[]（上限 5000） |
| GET | /api/inventory/list-priority-rules | 序列号优出配置（含每条规则当前已标记的优出台数） | — |
| POST | /api/inventory/save-priority-rule | 新增/编辑优出配置（字段留空 = 不限；保存后需手动执行才打标） | id?, title, category?, brand?, productId?, skuId?, imei?, storeId?, supplier?, costRatioPct?, ageOp=''gt\|lt, ageDays, active |
| POST | /api/inventory/set-priority-rule-active | 启用/停用优出配置（停用清掉该规则打下的优出标记） | id, active |
| POST | /api/inventory/delete-priority-rule | 删除优出配置（同时清掉该规则打下的优出标记） | id |
| POST | /api/inventory/execute-priority-rule | 手动执行优出配置（扫描在库串号打优出标记；不传 id 则执行全部启用规则） | id? |
| GET | /api/inventory/list-safety-stock | 安全库存配置及实时现货（可只看低于安全库存的） | storeId?, belowOnly=false, keyword? |
| POST | /api/inventory/save-safety-stock | 添加/修改安全库存配置（同门店同商品已有则更新），并写一条历史记录 | id?, storeId, productId, safetyQty≥0, note? |
| POST | /api/inventory/import-safety-stock | 批量导入安全库存配置（同门店同商品已有则更新，每行写一条导入历史） | rows[{storeId, productId, safetyQty, note?}] |
| POST | /api/inventory/delete-safety-stock | 批量删除安全库存配置（每条写一条删除历史留痕） | ids[] |
| GET | /api/inventory/list-safety-stock-history | 安全库存历史记录（添加/修改/删除/导入留痕） | limit≤200 |
| GET | /api/inventory/get-safety-stock-alert | 安全库存预警汇总（已配置条数与低于安全库存的条数，供库存页顶部横幅） | — |
| GET | /api/inventory/list-logistics | 物流单列表 | fromStoreId?, toStoreId?, keyword?, status?, method?, fromMs?, toMs?, limit≤300 |
| POST | /api/inventory/create-logistics | 新增物流单（单号自动生成 WL+日期+随机；类别分自定义/调拨单，调拨单可关联调拨业务单号） | kind=custom\|transfer, bizNo?, fromStoreId?, toStoreId?, toStoreName?, sender?, receiver?, receiverPhone?, receiverAddress?, method, trackingNo?, feeYuan, note? |
| POST | /api/inventory/ship-logistics | 物流单发货确认（填快递单号与快递状态，状态置已发货） | id, trackingNo?, expressStatus? |
| POST | /api/inventory/sign-logistics | 物流单签收确认（状态置已签收） | id |
| POST | /api/inventory/cancel-logistics | 取消物流单（已签收/已结算费用的不能取消） | id |
| POST | /api/inventory/settle-logistics | 物流费用结算（从选定资金账户出账，记「物流费用」流水，物流单置已结算） | id, accountId? |

## 口径说明

- 优出标记落点：部署版 `serials` 表为 Phase 1 表（按任务要求不改），标记记在新增表 `inv_priority_marks`（rule_id + serial_id），`list-serials` 据此返回 `priority` 与 `priority_rule_id`。停用/删除规则时清掉该规则的标记。
- 成本比例：部署版 `serials` 表无单台成本快照，按附录 F 疑点 4 回退为商品成本价（成本比例恒为 100%）；规则的成本比例阈值 ≤100% 时命中，>100% 时不命中。规则填了供应商时，因无供应商快照字段，不命中（返回 0 台）。
- 库龄 = 串号入库天数（按 `serials.created_at` 计）；`ageOp=gt` 为库龄大于 `ageDays` 天，`lt` 为小于。
- 安全库存现货实时从 `stock` 表算；低于安全库存的配置标红（`below:true`）并可用 `belowOnly=true` 筛选；`get-safety-stock-alert` 供库存页顶部预警横幅用。
- 物流单状态机：pending 未发货 → shipped 已发货 → signed 已签收；可取消（已签收/已结算不可取消）。费用结算后 `settle_status` 为 settled。

## 冒烟测试

以下序列需先登录（会话 cookie）并选定商户；`$STORE` 为门店 id、`$PROD` 为串号管理商品 id（需先有在库串号，可经采购入库产生）。

1. 安全库存预警
   - `POST /api/inventory/save-safety-stock` `{storeId:$STORE, productId:$PROD, safetyQty:10, note:"冒烟"}` → 配置建立。
   - `GET /api/inventory/get-safety-stock-alert` → `total_configs` 1；若该门店现货 <10 则 `low_count` 1，否则 0。
   - `GET /api/inventory/list-safety-stock?belowOnly=true` → 现货低于 10 时该配置在列且 `below:true`，`in_transit_purchase` 与 `in_transit_transfer` 均为 0。
   - `GET /api/inventory/list-safety-stock-history` → 有 1 条 create 记录。
   - `POST /api/inventory/delete-safety-stock` `{ids:[<配置id>]}` → 删除成功；历史里多 1 条 delete 记录。
2. 优出打标与串号列表
   - `POST /api/inventory/save-priority-rule` `{title:"高库龄优先", ageOp:"gt", ageDays:0}` → 得规则 id。
   - `POST /api/inventory/execute-priority-rule` `{id:<规则id>}` → `matched_count` 为该规则命中的在库串号数（库龄 >0 天的全部在库串号），`rule_count` 1。
   - `GET /api/inventory/list-serials?storeId=$STORE&productId=$PROD` → `units` 中命中的串号 `priority:true` 且排在最前，带 `age_days`；未命中的 `priority:false`。
   - `POST /api/inventory/set-priority-rule-active` `{id:<规则id>, active:false}` → 再查 `list-serials`，全部 `priority:false`（标记已清）。
3. 物流单链路
   - `POST /api/inventory/create-logistics` `{kind:"custom", toStoreName:"外仓", method:"顺丰快递", feeYuan:25}` → 返回 `ok:true` 与单号（WL 开头）。
   - `POST /api/inventory/ship-logistics` `{id:<id>, trackingNo:"SF123", expressStatus:"运输中"}` → 状态 shipped。
   - `POST /api/inventory/sign-logistics` `{id:<id>}` → 状态 signed。
   - `POST /api/inventory/cancel-logistics` `{id:<id>}` → 400「已签收的物流单不能取消」。
   - `POST /api/inventory/settle-logistics` `{id:<id>}`（需 `postFlow` 落地）→ `settle_status` settled，费用 25 元记「物流费用」流水。
