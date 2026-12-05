# 报表模块接口（reports.ts）

> 金额约定（全模块统一）：接口出入参一律用**元**（number，2 位小数）。为与规格书字段名保持一致，
> 响应里仍沿用 artifact 的 `*_cents` 字段名（如 `sales_cents`、`assess_gross_cents`、`cost_cents`），
> 但其值是**元**不是分（部署 numeric(12,2) 存元；artifact 的分在边界 ÷100 换算）。
> 比率类字段（毛利比/考核毛利比/转化率/销量配比）是 0–1 的小数，与 artifact 一致。
> id 一律为 **uuid 字符串**（部署主键是 uuid，不是 artifact 的自增整数）。
> 认证：全部接口需登录（session cookie）；租户取自会话；平台汇总接口另需 `super_admin` 角色。
> 报表全部是只读汇总，由已付款销售单 / 业务单实时算，不写中间表；新列表初始为空，不造假数据。

## 新增表（schema.ts，`__TABLES_REPORTS__` 处，共 3 张）

| 表 | 列数 | 说明 |
|---|---|---|
| `report_configs` | 6 | 旧版自定义报表配置：名称 + 维度 + 指标（metrics 逗号分隔，附录 A 漏列，以 artifact schema 为准补上） |
| `report_stat_items` | 21 | 任务式报表统计项：13 指标之一 + 订单限制 + 关联商品口径 + 同步至任务项标记（附录 A 漏列 activity_type/product_type/exclude_* /stat_tag/category 等列，以 artifact schema 为准补上；task_id 为运营模块任务 id，见下节契约） |
| `report_groups` | 6 | 任务式报表配置：名称 + 是否启用 + 关联统计项（stat_item_ids 逗号分隔的 uuid） |

## 考核毛利口径（已核实，以 artifact 源码与 DATA-PLAN 为准）

- 毛利 = 销售额 − 成本；销售额 = 已付款订单 `total`（实收）；成本 = 明细行数量 × 商品**当前**成本价。
- **考核毛利 = 毛利 − 赠品成本 − 订单优惠承担**；
  **订单优惠承担 = 整单优惠 `discount`（已含优惠券抵扣）＋ 积分抵现（`pointsUsed`，100 积分 = 1 元）**。
  附录 D 的“优惠券抵扣另加”说法是错的（`discount` 已含券抵扣，再加会重复计算），**不用**。
- 考核成本 = 成本 ＋ 赠品成本 ＋ 订单优惠承担；赠品成本 = 成交价 0 元行数量 × 商品成本价。
- 按商品行分组（品牌/品类/价位段）时优惠承担按行金额占比分摊（整单行金额为 0 时不分摊）。
- 分销口径单独定义：毛利 =（销售额 − 退货冲减）− 净销量成本；考核毛利 = 毛利 − 已给价保 − 已给返利；考核成本 = 成本 + 价保 + 返利。
- 财务汇总：**不另写一套**——销售报表的成本口径与财务 `getFinReport` 利润表同一口径
  （明细行数量 × 商品当前成本价）；财务汇总页直接复用 `getFinReport`（财务模块实现）。
- 对比时间：`getSalesReport` 默认附带上一周期对比（与本期等长紧邻上一段），
  返回 `comparison { from_ms, to_ms, summary, change_rate }`，change_rate 为销售额变化率
  （对比期销售额为 0 时为 null）。
- 店员维度：销售单没有店员字段的历史订单（2026-12-05 前）在按店员汇总时归入
  「未记店员（门店团队）」，并在返回的 `note` 里注明；部署用订单上的店员快照
  （`staffName`/`staffCode`）汇总。

## 接口清单（21 个）

### 销售分析 / 统计 / 明细

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/reports/get-sales-report` | 销售分析：趋势（按日补零）、按日/周/月统计、按门店/店员/品牌/品类汇总、热销商品排行、价位段统计，全部带考核毛利列与对比时间 | `storeId?`，`fromMs?`，`toMs?`（缺省本月），`tzOffsetMinutes?`（默认 480）。返回 `summary`（含 `assess_gross_cents`/`assess_cost_cents`/`gift_cost_cents`/`burden_cents`，均为元）、`trend`、`periods{day,week,month}`、`by_store`、`by_staff`、`by_brand`、`by_category`、`hot_products`（前 50）、`price_bands`（6 档：<1000/1000–1999/2000–2999/3000–4999/5000–7999/≥8000 元）、`comparison`、`note` |
| GET | `/api/reports/get-sales-detail` | 销售明细：时间段内每一笔销售单含商品行 | `storeId?`，`fromMs?`，`toMs?`，`limit?`（默认 200，≤500）。返回 `{total_count, orders[], note}`；每单含成本/毛利/赠品成本/优惠承担/考核毛利/考核成本、`biz_type`、`activity_type`、`items[{name, spec, price_cents（元）, qty, imei}]`（imei 取自串号） |
| GET | `/api/reports/get-sales-extras` | 销售附属：赠品明细、会员卡售出、服务统计与明细 | `storeId?`，`fromMs?`，`toMs?`。返回 `{gifts{row_count, qty, rows}, member_cards{count, total_cents, balance_used_cents, rows, note}, services{count, amount_cents, commission_cents, by_operator, by_biztype, rows}}`（金额为元；会员卡部分见“待其他模块”） |

### 进销存报表

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/reports/get-inventory-report` | 进销存：库存日报（某日各门店期初/入/出/期末，由库存流水反推）与日报明细、回收库存日报与明细、门店库存销量对照、采购统计与明细 | `storeId?`，`fromMs?`，`toMs?`，`dayFromMs?`，`dayToMs?`（所选日期的本地起止戳）。返回 `stock_daily`、`stock_daily_detail`、`recycle_daily`、`recycle_daily_detail`、`recycle_note`、`store_stock_sales`、`purchase_stats{count, qty, total_cost_cents（元）, by_supplier, detail}` |

### 自定义报表（旧版）与任务式报表

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/reports/list-report-configs` | 列出旧版自定义报表配置 | — |
| POST | `/api/reports/save-report-config` | 保存一条旧版配置（名称 + 维度 + 指标） | `name`（≤40），`dimension` store\|day\|week\|month\|brand\|category\|staff，`metrics[]`（sales\|qty\|gross\|avg，1–4 个）。返回 `{id}` |
| POST | `/api/reports/delete-report-config` | 删除一条旧版配置 | `id` |
| POST | `/api/reports/run-custom-report` | 按自选维度生成自定义报表（指标全量返回由界面挑选展示） | `dimension`，`storeId?`，`fromMs?`，`toMs?`，`tzOffsetMinutes?`。返回 `{rows[], note}`（店员维度 note 注明未记店员归属） |
| GET | `/api/reports/list-report-stat-items` | 列出任务式统计项配置（含订单限制、关联商品口径与同步任务信息） | —（返回含 `metric_label`、`linked_report_names`、`task_id`） |
| POST | `/api/reports/save-report-stat-item` | 新增或修改一条统计项；`syncToTask=true` 时标记同步至任务项 | `id?`，`name`（≤100），`metric`（13 指标之一，见下），`syncToTask`，`orderSource`（""\|member\|guest\|tradein\|booking），`activityType`（""\|flash\|coupon\|none），`productType`（""\|serial\|normal），`excludeStaff`，`excludePointsOnly`，`excludeCoupon`，`excludeRefund`，`statTag`，`category`，`brand`，`productIds`，`skuIds`，`excludeProductIds`，`excludeSkuIds`（id 串为逗号分隔的 uuid；sku_id 即商品 id）。返回 `{id, task_id}`（task_id 回填契约见下节） |
| POST | `/api/reports/delete-report-stat-item` | 删除一条统计项，并把它从各报表配置的关联中移除 | `id` |
| GET | `/api/reports/list-report-groups` | 列出任务式报表配置 | —（返回 `stat_item_ids[]`（uuid）与 `stat_item_names[]`） |
| POST | `/api/reports/save-report-group` | 新增或修改一条报表配置（名称、是否启用、关联统计项多选） | `id?`，`name`（≤100），`active`，`statItemIds[]`（≤30）。返回 `{id}` |
| POST | `/api/reports/delete-report-group` | 删除一条报表配置（不影响统计项本身） | `id` |
| POST | `/api/reports/run-task-report` | 按报表配置生成任务式报表：按大区/小区/门店/员工维度汇总，每个统计项一列 | `groupId`，`dimension` region\|sub_region\|store\|staff，`storeId?`，`fromMs?`，`toMs?`。返回 `{group_name, columns[{item_id, name, metric}], rows[{key, label, values[]}], note}` |

13 指标：`sales` 销售额 / `qty` 商品销量 / `gross` 毛利 / `assess_gross` 考核毛利 /
`gross_ratio` 毛利比 / `assess_ratio` 考核毛利比 / `svc_gross` 自营服务毛利 /
`svc_ratio` 自营服务毛利比 / `avg_assess` 平均考核毛利 / `avg_gross` 平均毛利 /
`conversion` 转化率 / `gross_ex_gift` 剔除赠品成本后毛利 / `qty_ratio` 销量配比。
自营服务毛利 = 运营商业务单佣金（本系统唯一的服务类销售），按业务单门店归组；
员工维度下不归集到任何店员。转化率 = 搭售订单占比。作废单按统计项 `excludeRefund`
决定剔除或按负数冲减；大区/小区取自门店 `region`/`district` 字段，未填写归入「未分组」。

### 补缺报表

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/reports/get-value-added-report` | 增值业务分析：按主商品统计搭售服务/配件与连带回收（裸单、配比、毛利比、连带单毛等） | `storeId?`，`fromMs?`，`toMs?`。主商品 = 串号商品或分类含「手机」；搭售归属到本单金额最大的主商品；连带回收数暂为 0（见“待其他模块”） |
| GET | `/api/reports/get-repair-detail-report` | 维修业务明细统计（售后维修单逐单汇总） | `storeId?`，`fromMs?`，`toMs?`。暂返回空列表 + note（售后模块未接入，见下） |
| GET | `/api/reports/get-inspection-report` | 电子验机明细（应验机/已验机/未验机合计） | 同上。暂返回空列表 + 零合计 + note |
| GET | `/api/reports/get-service-gap-reports` | 年包兑换明细 / 年包销售明细 / 切膜统计 | 同上。本系统无该类业务记录，**如实返回空列表 + 数据源说明，不编造** |
| GET | `/api/reports/get-dist-report` | 分销报表：按分销商与按商品汇总分销销量、销售额、已收、欠款、退货与逐单明细 | `storeId?`，`fromMs?`，`toMs?`。暂返回零值 + 空列表 + note（分销模块未接入，见下）；口径见“考核毛利口径”一节的分销定义 |
| GET | `/api/reports/get-platform-report-stats` | 全平台报表汇总（本月，仅超级管理员） | `monthStartMs?`（缺省本月 1 日）。返回 `total_sales_cents`（元）、`total_orders`、`total_gross_cents`（元）、`tenants[{id, name, sales_cents, order_count, gross_cents, recycled_count, carrier_count}]` |

## 「同步至任务项」接口契约（运营模块提供后接入）

`saveReportStatItem` 在 `syncToTask=true` 时，当前只保存标记并返回 `task_id: null`
（`ops_tasks` 表是运营模块的，本模块不自建）。运营模块落地后需提供以下写入口，
本模块在 `saveReportStatItem` 内补一次调用并回填 `taskId`（改动点已在代码注释中标出）：

- `POST /api/ops/report-stat-task`（由运营模块实现）
  - 入参：`{ statItemId: string (uuid), title: string, detail: string }`
    - `title` = `报表统计项：<统计项名称>`
    - `detail` = 三行文本：`统计指标：<指标中文名>` / `任务组（关联报表）：<关联报表名，用、连接；未关联时为“未关联报表”>` /
      `由报表「统计项配置」同步生成，完成情况请到对应报表查看页核对。`
  - 返回：`{ taskId: string (uuid) }`——新建任务时返回新任务 id；已存在对应任务时返回既有任务 id
    （运营模块按 `statItemId` 去重，更新标题与内容）。
  - 语义与 artifact 一致：任务组 = 关联报表名（写在任务内容里，本系统任务无分组字段）。

## 冒烟测试

> 前置：已登录商户会话（cookie）；商户已有若干已付款销售单（可用收银开单产生，或用 Phase 1 的
> 订单接口建单）。`$TID` 为商户 id。时间区间取 2026-12-01 至 2026-12-31（毫秒戳自行换算）。

```bash
FROM=1764508800000  # 2026-12-01 00:00 +08:00
TO=1767187200000    # 2027-01-01 00:00 +08:00

# 1. 销售分析：考核毛利列 = 毛利 − 赠品成本 −（整单优惠＋积分抵现）
curl -s "localhost:3001/api/reports/get-sales-report?fromMs=$FROM&toMs=$TO" -b cookie.txt | python3 -m json.tool | head -40
# 期望：summary.assess_gross_cents = summary.gross_cents − summary.gift_cost_cents − summary.burden_cents
#       （误差 ≤ 0.01 元，来自按行分摊的四舍五入）；summary.burden_cents = discount 合计 + pointsUsed/100 合计；
#       by_brand / by_category / price_bands 每行同样满足 assess = gross − gift − burden；
#       by_staff 中无店员的订单汇总在 label「未记店员（门店团队）」一行。

# 2. 对比时间：返回本期/对比期/变化率
# 期望：comparison.from_ms = FROM − (TO−FROM)，comparison.to_ms = FROM，
#       comparison.summary 为上一周期汇总，comparison.change_rate = (本期销售额 − 对比期销售额)/对比期销售额
#       （对比期销售额为 0 时 change_rate 为 null）。

# 3. 销售明细与考核口径一致
curl -s "localhost:3001/api/reports/get-sales-detail?fromMs=$FROM&toMs=$TO&limit=5" -b cookie.txt
# 期望：total_count 与 get-sales-report 的 summary.order_count 一致；
#       每单 assess_gross_cents = total_cents − cost_cents − gift_cost_cents − burden_cents。

# 4. 旧版自定义报表：按门店维度
curl -s -X POST localhost:3001/api/reports/save-report-config \
  -H 'Content-Type: application/json' -b cookie.txt \
  -d '{"name":"门店销售","dimension":"store","metrics":["sales","qty","gross","avg"]}'
curl -s -X POST localhost:3001/api/reports/run-custom-report \
  -H 'Content-Type: application/json' -b cookie.txt \
  -d '{"dimension":"store","fromMs":'$FROM',"toMs":'$TO'}'
# 期望：rows 每行含 sales_cents / qty / gross_cents / avg_order_cents / assess_gross_cents，按销售额倒序。

# 5. 任务式报表：建统计项（考核毛利）→ 建报表组 → 按门店维度汇总
curl -s -X POST localhost:3001/api/reports/save-report-stat-item \
  -H 'Content-Type: application/json' -b cookie.txt \
  -d '{"name":"考核毛利","metric":"assess_gross","syncToTask":false}'
# 期望：{"id":"<uuid>","task_id":null}（syncToTask=false 时 task_id 为 null 是正常的）
curl -s -X POST localhost:3001/api/reports/save-report-group \
  -H 'Content-Type: application/json' -b cookie.txt \
  -d '{"name":"门店考核表","active":true,"statItemIds":["<上一步返回的 id>"]}'
curl -s -X POST localhost:3001/api/reports/run-task-report \
  -H 'Content-Type: application/json' -b cookie.txt \
  -d '{"groupId":"<报表组 id>","dimension":"store","fromMs":'$FROM',"toMs":'$TO'}'
# 期望：group_name="门店考核表"，columns=[{item_id, name:"考核毛利", metric:"assess_gross"}]，
#       rows 每行 values[0] = 该门店期间考核毛利（元）；note 注明自营服务毛利与转化率口径。

# 6. 年包 / 切膜：如实返回空列表 + 说明
curl -s "localhost:3001/api/reports/get-service-gap-reports?fromMs=$FROM&toMs=$TO" -b cookie.txt
# 期望：exchange_rows / pkg_sale_rows / cut_film_rows 均为 []，三条 *_note 说明无对应记录表。

# 7. 运营商业务联动（需先在运营商模块办一单，见 ENDPOINTS-carrier.md 冒烟测试第 3 步）
curl -s "localhost:3001/api/reports/get-sales-extras?fromMs=$FROM&toMs=$TO" -b cookie.txt
# 期望：services.count ≥ 1，services.amount_cents 为业务单金额合计（元），
#       services.commission_cents 为佣金合计（元）；gifts 只含成交价 0 元的商品行。
```

## 未做 / 待其他模块（均已在接口内如实返回空/零 + note，不编造）

- **财务模块**：`getSalesExtras.member_cards` 需 `fin_flows`「会员充值 / 会员余额消费」流水，
  财务模块落地后按同一口径汇总；`getFinReport` 本身由财务模块实现，本模块不重复实现财务汇总。
- **回收模块**：`getInventoryReport.recycle_*`（`recycle_stock` 等表）、
  `getValueAddedReport` 的连带回收数（`trade_ins`）、`getPlatformReportStats.recycled_count`。
- **售后模块**：`getRepairDetailReport`、`getInspectionReport` 需 `as_orders`。
  口径已按 artifact 落好：维修总毛利 = 维修费用 − 配件成本（未扣人工）；验机按售后单状态计已验机/未验机。
- **分销模块**：`getDistReport` 需 `dist_orders` 等表；接口形状与分销考核口径已就绪，表到位后改为实时汇总。
- **营销 / 订单字段**：部署 `orders` 表暂无 `coupon_cents` / `deposit_cents` 字段、无抢购记录表，
  故 `getSalesDetail.activity_type` 目前只区分「以旧换新 / 普通」（`coupon_cents` 暂为 0），
  任务式报表里 `activityType=coupon/flash`、`orderSource=booking` 目前匹配不到订单；
  待相关模块补列/补表后按同一口径接入（改动点已在代码注释中标出）。
- 任务式报表 `syncToTask` 的任务写入口见上节契约，由运营模块提供。
- 未改 `routes.ts`（挂载由统筹做：`reportsRouter` 挂到 `/api/reports` 前缀下）、未改客户端、
  未建 0002 迁移、未跑 drizzle-kit generate、未推送、未上 Render。
