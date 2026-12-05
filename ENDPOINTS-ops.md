# 运营模块接口（ops.ts）

## 通用约定

- 挂载：`app.use('/api', opsRouter)`（由统筹在 `routes.ts` 做，本文件不改 `routes.ts`）。本文件内路径已含 `/ops` 前缀。
- 认证：全部接口走会话登录；租户取自登录态（`requireTenant`），`tenant_admin` 用自身商户，`super_admin` 用当前查看商户；`get-platform-ops-stats` 仅 `super_admin` 可用。跨租户引用门店/会员/订单一律 403。
- 方法映射：GET 查 `list*` / `get*`，POST 其余。GET 参数在 query，POST 参数在 JSON body。
- **金额单位：出入参一律用元（number，保留 2 位小数）。规格书中 `*_cents` 命名的响应字段，其值也为元**（部署 numeric(12,2) 元；artifact 的“分”已在边界 ÷100 换算）。例如 `total_cents: 25` 表示 25 元。
- ID：部署版用 UUID 字符串（artifact 的整数 id 在此均为字符串），`storeId` / `memberId` / `orderId` 等同理。
- 记账：激励发放、乐捐收支走 `postFlow`（`routes/common.ts` 占位实现）。**财务模块落地 `postFlow` 实现前，调用这些接口会返回 500「资金流水模块尚未实现」，且业务写操作随事务回滚**；待财务模块落地后复测。不影响纯查询与不记账的写接口。
- 新列表初始为空，不造假数据。

## 接口清单（49 个）

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/ops/list-complaints | 投诉列表 + 各状态计数 | storeId?, status=all\|pending\|processing\|resolved, limit≤200 |
| POST | /api/ops/save-complaint | 登记/更新投诉（定性、扣分） | storeId, type, content, status, classification=''valid\|invalid, respArea=store\|region, deductionPoints?（有效投诉未传时取排行配置默认 1 分；无效/未定性记 0） |
| GET | /api/ops/get-rank-config | 排行配置：有效投诉默认扣分值 | — |
| POST | /api/ops/save-rank-config | 保存排行配置 | defaultDeductionPoints（分） |
| GET | /api/ops/list-review-tags | 评价标签列表 | includeInactive=true |
| POST | /api/ops/save-review-tag | 新增/修改评价标签 | id?, name, sentiment=positive\|negative, active |
| GET | /api/ops/list-reviews | 评价列表 + 评价数/平均分 | storeId?, limit≤200 |
| POST | /api/ops/save-review | 登记评价 | storeId, rating 1-5, content, tags[]（标签名数组）, memberId?, orderId? |
| GET | /api/ops/get-review-stats | 评价得分统计（按门店、星级分布） | from, to（YYYY-MM-DD）, tzOffsetMinutes=480 |
| GET | /api/ops/list-check-items | 巡店/自检检查项目配置 | includeInactive=true |
| POST | /api/ops/save-check-item | 新增/修改检查项目 | id?, name, maxScore 1-100, kind=both\|inspect\|self, active |
| GET | /api/ops/list-inspections | 巡店/自检记录 | kind=all\|inspect\|self, storeId?, limit≤200 |
| POST | /api/ops/save-inspection | 登记巡店/自检（逐项打分，分数钳制 0~满分，服务端汇总总分） | storeId, kind=inspect\|self, inspectorName, items[{item,score,max,note}], issues |
| POST | /api/ops/review-inspection | 自检复核（复核人/时间/通过与否留痕） | inspectionId, reviewerName, result=pass\|fail |
| POST | /api/ops/create-rectification | 为巡店记录新建整改项（默认带出发现的问题） | inspectionId, problem?, assigneeName, dueAt?（毫秒时间戳） |
| GET | /api/ops/list-rectifications | 整改项列表（超时未完成排最前并标 overdue） | storeId?, status=all\|pending\|doing\|review\|done, limit≤200 |
| POST | /api/ops/update-rectification | 整改推进 assign/submit/accept | id, op=assign\|submit\|accept, assigneeName?, dueAt?, acceptorName?, acceptResult=pass\|fail（不通过退回整改中） |
| GET | /api/ops/get-ranking | 服务运营排行 | from?, to?（YYYY-MM-DD）, tzOffsetMinutes=480 |
| GET | /api/ops/get-recog-code-stats | 识别码加单统计（按店员识别码汇总已付款订单） | storeId?, from, to（YYYY-MM-DD）, tzOffsetMinutes=480, keyword? |
| GET | /api/ops/list-incentive-plans | 激励方案列表 | includeInactive=true |
| POST | /api/ops/save-incentive-plan | 新增/修改激励方案 | id?, name, basis=sales\|qty, mode=flat\|percent\|perunit, thresholdYuan, thresholdQty, rewardYuan, rateBp |
| POST | /api/ops/generate-incentive-payouts | 按方案生成激励发放（未达门槛拦截；每人一份，记「销售激励支出」流水） | planId, storeId, period=YYYY-MM, staffNames[], accountId?, note?, tzOffsetMinutes=480 |
| GET | /api/ops/list-incentive-payouts | 激励发放记录 + 发放总额 | planId?, period?, limit≤200 |
| GET | /api/ops/list-peak-configs | 高峰预警配置 | storeId? |
| POST | /api/ops/save-peak-config | 新增/修改高峰预警配置 | id?, storeId, startTime, endTime, thresholdCount, note, active |
| GET | /api/ops/list-leaves | 暂离登记 + 暂离中人数/今日人次/总时长 | storeId?, limit≤200, tzOffsetMinutes=480 |
| POST | /api/ops/start-leave | 登记暂离（开始时间默认当前时刻） | storeId, staffName, reason?, startAt? |
| POST | /api/ops/end-leave | 结束暂离（回岗） | id |
| GET | /api/ops/list-checkins | 外出签到记录 | storeId?, limit≤200 |
| POST | /api/ops/save-checkin | 登记外出签到（时刻为当前时间） | storeId, staffName, place, purpose?, note? |
| GET | /api/ops/list-display-items | 陈列物料登记 | includeInactive=true |
| POST | /api/ops/save-display-item | 新增/修改陈列物料 | id?, name, spec?, note?, active |
| GET | /api/ops/list-display-checks | 门店陈列检查记录 | storeId?, limit≤200 |
| POST | /api/ops/save-display-check | 登记一次陈列检查（逐项合格/不合格，物料名按登记快照保存） | storeId, checkerName, results[{itemId,ok,note}], note? |
| GET | /api/ops/list-donations | 乐捐登记 + 捐入/支出/结余汇总 | storeId?, limit≤200 |
| POST | /api/ops/save-donation | 登记乐捐（捐入记「乐捐收入」/支出记「乐捐支出」流水） | storeId?, direction=in\|out, personName, amountYuan, accountId?, reason? |
| GET | /api/ops/list-tasks | 任务列表 + 各状态计数 | status=all\|todo\|doing\|done, storeId?, limit≤200 |
| POST | /api/ops/save-task | 派发/修改任务 | id?, title, detail?, assigneeName, storeId?, dueAt? |
| POST | /api/ops/set-task-status | 变更任务状态（完成记完成时刻与说明；退回清空） | id, status=todo\|doing\|done, completeNote? |
| GET | /api/ops/list-pt-activities | 兼职招聘活动 | — |
| POST | /api/ops/save-pt-activity | 新增/修改兼职招聘活动 | id?, title, storeId?, workDate?, headcount, payNote?, status=recruiting\|ongoing\|done, note? |
| GET | /api/ops/list-parttimers | 兼职库 | includeInactive=true |
| POST | /api/ops/save-parttimer | 登记/修改兼职人员 | id?, name, phone?, skills?, availableTime?, note?, active |
| GET | /api/ops/list-third-merchants | 三方商户配置（附各商户订单数与金额汇总） | includeInactive=true |
| POST | /api/ops/save-third-merchant | 新增/修改三方商户 | id?, name, channel?, contact?, phone?, note?, active |
| GET | /api/ops/list-third-orders | 三方订单查询 | merchantId?, status=all\|pending\|done\|cancelled, limit≤200 |
| POST | /api/ops/save-third-order | 登记/修改三方订单 | id?, merchantId, storeId?, externalNo?, customerName?, productDesc?, amountYuan, status=pending\|done\|cancelled, note? |
| GET | /api/ops/get-ops-stats | 运营概览数字 | — |
| GET | /api/ops/get-platform-ops-stats | 全平台运营汇总（仅超级管理员） | — |

## 口径说明

- 服务运营分 = 100 − 评价扣分 − 投诉扣分 ＋ 运营管控加减分；评价扣分 = 每条评价 (5 − 星级) 分合计；投诉扣分 = 有效投诉扣分值合计；运营管控加减分 = 激励发放笔数（+1/笔）− 乐捐捐入笔数（−1/笔）；巡店得分 = 巡店平均得分率，单列不进公式。`get-ranking` 返回每项分值与名次。
- 识别码加单统计：用员工档案**当前**识别码归集历史订单（订单不存识别码快照）。部署版 orders 表无 `staff_id` 列，只有收银快照 `staff_code`（工号）与 `staff_name`：先按工号（staff_code → 员工 employee_no）匹配，工号为空时按姓名匹配；未记店员或店员未设识别码的订单计入 `unrecorded_orders`，不进汇总。毛利 = 销售额 − 明细成本（商品当前成本价）。
- 整改状态机：pending 待整改 → doing 整改中 → review 待验收 → done 已完成；验收不通过退回 doing。超时由 `due_at` 与当前时间实时判定（`overdue` 字段），不落状态。
- 任务无分组字段：报表模块“同步至任务项”生成的任务，任务组写在任务内容（`detail`）里。
- 激励发放口径为门店团队业绩：按门店当月实际业绩（已付款订单总额/销量）判定门槛，选中的每位员工各发一份。

## 冒烟测试

以下序列需先登录（会话 cookie）并选定商户；`$STORE` 为门店 id。记账类步骤（激励发放、乐捐）需财务模块 `postFlow` 落地后才可通过，在此之前会返回 500 且不落库。

1. 登记投诉定性有效 → 排行扣分变化
   - `GET /api/ops/get-rank-config` → `default_deduction_points` 为 1（未配置过）。
   - `POST /api/ops/save-complaint` `{storeId:$STORE, type:"服务态度", content:"等待过久", classification:"valid"}`（不传 deductionPoints）→ 返回投诉，`deduction_points` 为 1。
   - `GET /api/ops/get-ranking` → 该门店 `complaint_deduction` 为 1，`service_score` 比登记前低 1 分。
   - 再登记一条 `classification:"invalid"` 的投诉 → 排行投诉扣分不变。
2. 巡店记录 → 整改 → 验收完成
   - `POST /api/ops/save-check-item` `{name:"卫生", maxScore:10}` → 得检查项目 id。
   - `POST /api/ops/save-inspection` `{storeId:$STORE, kind:"inspect", inspectorName:"张三", items:[{item:"卫生", score:7, max:10, note:""}], issues:"货架积灰"}` → `total_score` 7，`max_score` 10。
   - `POST /api/ops/create-rectification` `{inspectionId:<id>, assigneeName:"李四", dueAt:<明天毫秒时间戳>}` → 状态 pending。
   - `POST /api/ops/update-rectification` `{id:<整改id>, op:"assign"}` → doing；`{op:"submit"}` → review；`{op:"accept", acceptorName:"王五", acceptResult:"fail"}` → 退回 doing；再 submit 后 `{op:"accept", acceptorName:"王五", acceptResult:"pass"}` → done。
   - `GET /api/ops/list-rectifications?status=done` → 该整改在列。
3. 激励方案 → 生成发放记流水（需先有当月已付款订单；需 `postFlow` 落地）
   - `POST /api/ops/save-incentive-plan` `{name:"月度冲刺", basis:"sales", mode:"flat", thresholdYuan:0, rewardYuan:100}`（门槛 0 便于冒烟）。
   - `POST /api/ops/generate-incentive-payouts` `{planId:<id>, storeId:$STORE, period:<当月 YYYY-MM>, staffNames:["张三","李四"]}` → 返回 2 条发放，`amount_each_cents` 为 100（元），`metric_cents` 为当月销售额（元）。
   - `GET /api/ops/list-incentive-payouts?period=<当月>` → `total_cents` 为 200（元）。
   - 门槛拦截：另建门槛极高的方案再生成 → 返回 400「未达到方案门槛」。
