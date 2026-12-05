# 采购优化模块接口（purchase.ts）

## 通用约定

- 挂载：`app.use('/api', purchaseRouter)`（由统筹在 `routes.ts` 做，本文件不改 `routes.ts`）。本文件内路径已含 `/purchase` 前缀。
- 认证：全部接口走会话登录；租户取自登录态。跨租户引用门店/商品/政策/单据一律 403。
- 方法映射：GET 查 `list*`，POST 其余。GET 参数在 query，POST 参数在 JSON body。
- **金额单位：出入参一律用元（number，保留 2 位小数）。规格书中 `*_cents` 命名的响应字段，其值也为元**（部署 numeric(12,2) 元；artifact 的“分”已在边界 ÷100 换算）。
- ID：部署版用 UUID 字符串；`sku_id` 为商品 id 的文本快照（本系统无独立 SKU，与 artifact 一致）。
- **恒为 0 的量（附录 F 疑点 5）**：采购中 / 调拨中 / 订单锁定量——本系统采购入库与调拨即时到账、无在途单据、无订单锁定状态，接口如实返回 `purchasing_qty: 0`、`transfer_qty: 0`、`locked_qty: 0`，不编造在途单据。
- 财务依赖：办理时生成的供应商应收（fin_bills）属财务模块，`fin_bills` 表尚未进 schema，`process-pur-cashback` 返回 `bill_id: null`，待财务模块落地后回填；预挂确认记账走 `postFlow`（`routes/common.ts` 占位实现），**财务模块落地前 `confirm-pur-hang` 会返回 500「资金流水模块尚未实现」且回滚**，待落地后复测。
- 新列表初始为空，不造假数据。

## 接口清单（23 个）

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/purchase/list-purchases | 采购入库单列表（Phase 1 表只读） | storeId?, limit≤100 |
| GET | /api/purchase/list-pur-policies | 价保返利政策列表（含关联返利价保单数） | status?, kind?, limit≤200 |
| POST | /api/purchase/save-pur-policy | 新建/编辑政策（编号自动生成；已作废不可编辑） | id?, name, supplier?, statSupplier?, policyType=ST\|SO, kind=rebate\|price, mode=fixed\|target, storeId?, effectiveFrom?, effectiveTo?, scopeType=product\|category, scopeValue?, productType?, note? |
| POST | /api/purchase/set-pur-policy-status | 变更政策状态 | id, status=active\|done\|voided |
| POST | /api/purchase/copy-pur-policy | 复制政策为新的进行中政策（新编号） | id |
| GET | /api/purchase/list-pur-policy-products | 政策生效商品明细（按商品/分类范围实时解析） | policyId |
| GET | /api/purchase/list-pur-cashbacks | 返利价保单列表（商品明细维度） | status?, bizType?, storeId?, limit≤200 |
| POST | /api/purchase/save-pur-cashback | 新建/编辑返利价保单（仅草稿可编辑；总调减 = 单台 × 数量，预挂默认等于总调减） | id?, policyId?, title?, storeId, bizType=rebate\|price, supplier?, productType?, productId?, productName?, spec?, brand?, serialNo?, unitAdjYuan, qty, hangYuan? |
| POST | /api/purchase/set-pur-cashback-status | 单据流转 submit/approve/reject | id, action=submit\|approve\|reject |
| POST | /api/purchase/generate-pur-cashback-from-policy | 从政策生成返利价保单草稿（按生效商品逐个生成，已有草稿的跳过） | policyId, storeId |
| POST | /api/purchase/process-pur-cashback | 办理（已审核→已办理）：预挂拆到库存商品/单台生成预挂明细 | id |
| GET | /api/purchase/list-pur-hang-items | 预挂确认明细行（价保版/返利版） | bizType=rebate\|price（必填）, status?, storeId?, limit≤300 |
| POST | /api/purchase/confirm-pur-hang | 确认预挂（逐笔/批量共用；记「采购返利确认/采购价保确认」流水；待确认归零自动完结） | accountId?, items[{hangItemId, amountYuan}]（1-200 笔） |
| POST | /api/purchase/finish-pur-hang | 批量完结预挂明细（未确认差额记完结差额留痕，不产生流水） | ids[] |
| GET | /api/purchase/list-pur-hang-confirms | 预挂确认明细（按确认时间倒序） | bizType=rebate\|price（必填）, limit≤300 |
| GET | /api/purchase/list-pur-store-requests | 门店要货单（含实时库存、全店现货、7 天销量） | status?, storeId?, limit≤200 |
| POST | /api/purchase/create-pur-store-request | 新增门店要货单（待审核；快照提交时现有库存） | storeId, productId, qty, statTag?, reason?, note? |
| POST | /api/purchase/audit-pur-store-requests | 批量审核/拒绝要货单（审核可逐单改审核数量；通过按审核数量生成待备货） | ids[], decision=approve\|reject, quantities[{id,qty}]?, auditNote? |
| GET | /api/purchase/list-pur-prepare | 待备货列表（含需求/已处理/待处理、门店现货、全店现货、7 天销量与可调拨来源门店） | status?, limit≤200 |
| POST | /api/purchase/batch-prepare-purchase | 待备货批量采购（生成采购单并入库到要货门店；成本取商品当前成本价；串号商品须逐台填串号） | supplier?, items[{prepareId, imeis[]}] |
| POST | /api/purchase/batch-prepare-transfer | 待备货批量调拨（从有库存的门店调拨；未指定取库存最多的一家；串号自动挑在库串号；库存不足按现有量部分调拨） | items[{prepareId, fromStoreId?}] |
| POST | /api/purchase/delete-pur-prepare | 批量删除待备货记录（源要货单保留） | ids[] |
| GET | /api/purchase/list-transfer-sources | 最近的门店调拨出库流水（供从调拨单生成物流单时选用） | limit≤100 |

## 口径说明

- 返利价保单状态机：draft 草稿 → pending 待审核 → approved 已审核 → processed 已办理（驳回：pending → draft）。
- 办理预挂拆分：序列号数量与单据数量一致时逐台挂（一台一行，金额均分、最后一台补差）；否则整单一行。预挂明细状态 open 未完结 / done 已完结；待确认 = 预挂 − 已确认。
- 确认金额不得超过该笔待确认金额；确认后待确认归零自动完结。批量完结允许带差额（`close_diff_cents` 留痕，不产生流水）。
- 政策范围：`scope_type=product` 时 `scope_value` 存商品 id 逗号分隔；`category` 时存分类名逗号分隔，空 = 全部商品。
- 待备货批量采购：未付款部分记供应商应付——应付单（fin_bills）属财务模块，表未接入，本次只生成采购单与入库，不产生应付记录，待财务模块落地后补。

## 冒烟测试

以下序列需先登录（会话 cookie）并选定商户；`$STORE` 为门店 id、`$PROD` 为商品 id。确认核销步骤需财务模块 `postFlow` 落地后才可通过。

1. 价保政策 → 生成返利价保单 → 办理预挂 → 确认核销
   - `POST /api/purchase/save-pur-policy` `{name:"12月返利", supplier:"供应商A", policyType:"ST", kind:"rebate", mode:"fixed", scopeType:"product", scopeValue:$PROD}` → 得 policyId 与 policy_no。
   - `POST /api/purchase/generate-pur-cashback-from-policy` `{policyId, storeId:$STORE}` → `created` 1（商品已有草稿时再次调用 `skipped` 1）。
   - `GET /api/purchase/list-pur-cashbacks?status=draft` → 该草稿在列，`hang_cents` 为 0。
   - `POST /api/purchase/save-pur-cashback` `{id:<草稿id>, storeId:$STORE, bizType:"rebate", unitAdjYuan:10, qty:5}` → `total_adj_cents` 50（元），`hang_cents` 50（元）。
   - `POST /api/purchase/set-pur-cashback-status` `{id, action:"submit"}` → pending；`{action:"approve"}` → approved。
   - `POST /api/purchase/process-pur-cashback` `{id}` → `ok:true, hang_items:1, bill_id:null`（bill_id 待财务模块回填）。
   - `GET /api/purchase/list-pur-hang-items?bizType=rebate` → 1 行，`hang_cents` 50，`pending_cents` 50。
   - `POST /api/purchase/confirm-pur-hang` `{items:[{hangItemId:<id>, amountYuan:20}]}`（需 `postFlow` 落地）→ 成功后该行 `confirmed_cents` 20，`pending_cents` 30，状态仍 open。
   - 再确认 30 元 → 该行状态 done，`pending_cents` 0。`GET /api/purchase/list-pur-hang-confirms?bizType=rebate` 有 2 条确认记录。
   - 超额确认：另起一笔预挂后确认超过待确认的金额 → 400「超过待确认金额」。
2. 要货 → 审核 → 备货
   - `POST /api/purchase/create-pur-store-request` `{storeId:$STORE, productId:$PROD, qty:10, reason:"补货"}` → 状态 pending，`locked_qty` 0，`stock_snapshot` 为提交时库存。
   - `POST /api/purchase/audit-pur-store-requests` `{ids:[<id>], decision:"approve", quantities:[{id:<id>, qty:8}]}` → 通过；`GET /api/purchase/list-pur-prepare` 有 1 条待备货，`demand_qty` 8，`pending_qty` 8。
   - `POST /api/purchase/batch-prepare-purchase` `{supplier:"供应商A", items:[{prepareId:<id>, imeis:[]}]}`（非串号商品）→ 返回 purchase_ids 1 个，`total_cents` 为成本 × 8（元）；待备货状态 done；要货门店库存 +8。
   - 拒绝链路：另建要货单后 `{decision:"reject"}` → 状态 rejected，不生成待备货。
