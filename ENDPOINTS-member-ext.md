# 会员优化模块接口（member-ext.ts）

## 通用约定

- 挂载：`app.use('/api', memberExtRouter)`（由统筹在 `routes.ts` 做，本文件不改 `routes.ts`）。本文件内路径已含 `/members-ext` 前缀。
- 认证：全部接口走会话登录；租户取自登录态。跨租户引用会员一律 403。
- 方法映射：GET 查 `list*` / `get*`，POST 其余。GET 参数在 query，POST 参数在 JSON body。
- **金额单位：出入参一律用元（number，保留 2 位小数）。规格书中 `*_cents` 命名的响应字段，其值也为元**（部署 numeric(12,2) 元；artifact 的“分”已在边界 ÷100 换算）。
- ID：部署版用 UUID 字符串。
- 会员档案扩展字段：`members` 表已追加 `gender`（男/女/空）、`birthday`（YYYY-MM-DD）、`source`（注册渠道）、`address`（收货地址）、`tags`（逗号分隔）五列（Phase 1 会员接口读写时不受影响，旧会员为空）。
- **本次调整（用户决定）：附件/照片上传不同步**——`submit-member-cert` 不上传认证照片，`photo_key` / `photo_url` 恒为空；本文件不引用 `server/src/lib/storage.ts`（该文件已删除）。认证申请与审核流程完整保留。
- 新列表初始为空，不造假数据。

## 接口清单（21 个）

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | /api/members-ext/get-member-board | 会员看板：总数/新增/转化率/活跃/沉睡 + 等级/渠道/性别/年龄分布 + 消费会员/意向分析 | storeId?, fromMs?, toMs?, tzOffsetMinutes=480 |
| GET | /api/members-ext/list-member-tasks | 任务中心（首次读取带入 6 个默认任务；传 memberId 时附带完成状态） | memberId?, today?（YYYY-MM-DD） |
| POST | /api/members-ext/update-member-task | 修改任务配置：奖励积分与启停 | taskDefId, rewardPoints, active |
| POST | /api/members-ext/complete-member-task | 登记会员完成任务（服务端核验条件；通过发积分并记流水） | memberId, taskDefId, today=YYYY-MM-DD（必填） |
| GET | /api/members-ext/list-member-task-records | 任务完成明细 | memberId?, limit≤500 |
| GET | /api/members-ext/list-member-points-flows | 会员积分流水 | memberId（必填）, limit≤200 |
| GET | /api/members-ext/list-rv-configs | 回访配置列表（线索来源/话术/标签类型/标签） | kind? |
| POST | /api/members-ext/save-rv-config | 新增/修改回访配置 | id?, kind=source\|script\|tag_type\|tag, name, note?, active |
| POST | /api/members-ext/delete-rv-config | 删除回访配置 | id |
| GET | /api/members-ext/list-rv-schedule-rules | 定时回访规则列表（仅配置记录，不自动外呼） | — |
| POST | /api/members-ext/save-rv-schedule-rule | 新增/修改定时回访规则 | id?, name, cycleText?, sourceName?, scriptName?, note?, active |
| POST | /api/members-ext/delete-rv-schedule-rule | 删除定时回访规则 | id |
| GET | /api/members-ext/list-rv-tasks | 回访任务列表（含分配线索量/回访量/转化量） | name?, source?, fromMs?, toMs?, includeDeleted=false, limit≤500 |
| POST | /api/members-ext/save-rv-task | 添加/编辑回访任务（创建时间即下发时间） | id?, name, type=intent\|scheduled, sourceName?, scriptName?, validFrom?, validTo? |
| POST | /api/members-ext/delete-rv-task | 删除回访任务（软删除，明细保留） | id |
| POST | /api/members-ext/import-rv-users | 往回访任务导入用户（线索）；带 memberId 的与会员档案打通，同任务同会员不重复导入 | taskId, storeId?, rows[{memberId?, name?, phone?}] |
| GET | /api/members-ext/list-rv-details | 回访明细列表 | taskId?, memberId?, limit≤1000 |
| POST | /api/members-ext/record-rv-visit | 登记回访结果（回访次数 +1） | detailId, visitor?, result?, converted?, intentLevel?, tags? |
| POST | /api/members-ext/submit-member-cert | 提交会员认证申请（学生或政企），状态待审核（照片本次不上传，字段留空） | memberId, kind=student\|corporate, schoolName?, certNo?, enrollDate?, gradDate?, education?, companyName?, employeeNo?, certDate?, expireDate? |
| GET | /api/members-ext/list-member-certs | 认证申请列表（含审核留痕；通过后档案侧以 expire_date 为有效期） | kind?, status?, memberId?, limit≤500 |
| POST | /api/members-ext/review-member-cert | 审核认证申请（通过/驳回留痕；驳回必填原因） | certId, approve=true\|false, rejectReason? |

## 口径说明

- 看板：活跃 = 近 30 天有消费；沉睡 = 超 90 天无消费（按注册时间与最后消费时间孰晚计）；新增口径受 `fromMs` / `toMs` 筛选；门店筛选时会员集 = 在该门店有消费记录的会员；消费金额按已付款订单汇总。分布中旧会员的性别/生日/渠道/标签为空时归入「未知/未标注」。
- 任务中心 6 个默认任务（首次读取带入）：完善个人信息（基础，100 分）、完善收货地址（基础，50 分）、首次移动端购买（基础，50 分）、浏览商品（日常，5 分）、完成答题（日常，15 分）、完成限时购（进阶，10 分）。日常任务每日限一次，基础与进阶任务仅一次。
- 任务完成核验：profile 核验性别与生日已完善；address 核验收货地址已填；firstbuy 核验有已付款订单；browse/quiz 无行为数据源，由门店核对后登记。**flash（限时购）核验依赖营销模块 `mkt_flash_records` 表，该表尚未进 schema，本次暂按“无行为数据源、由门店核对后登记”处理，营销模块落地后补核验。**
- 回访明细：`visited_at=0` 表示尚未回访；每次登记回访结果回访次数 +1；任务删除为软删除（明细保留）。
- 认证：学生认证填学校/学号/入学/毕业/学历；政企认证填公司/工号/认证时间/失效时间；审核通过后 `expire_date` 为认证有效期，`reviewer` / `reviewed_at` 留痕；驳回必填原因。照片字段 `photo_key` / `photo_url` 本次恒为空（见文件头）。

## 冒烟测试

以下序列需先登录（会话 cookie）并选定商户；`$MEMBER` 为会员 id（需先在 Phase 1 会员接口建好并补全性别/生日/地址——档案字段由基础会员接口或直接写库补全）。

1. 会员任务完成发积分
   - `GET /api/members-ext/list-member-tasks?memberId=$MEMBER&today=<今天 YYYY-MM-DD>` → 首次读取返回 6 个默认任务，`states` 均为未完成。
   - `POST /api/members-ext/complete-member-task` `{memberId:$MEMBER, taskDefId:<完善个人信息任务id>, today:<今天>}` → 返回 `points`（原积分 +100），`record` 有完成记录。
   - 再调一次同一任务 → 400「这个任务已经完成过了，不能重复领取」。
   - `GET /api/members-ext/list-member-points-flows?memberId=$MEMBER` → 有 1 条 `delta:100, source:"任务奖励"` 的流水。
   - 日常任务：完成「浏览商品」后同一天再登记 → 400「今天已经完成过了」；换明天的 `today` 可再次登记。
   - 核验拦截：用性别/生日未完善的会员登记「完善个人信息」→ 400「性别和生日还没完善」。
2. 回访任务链路
   - `POST /api/members-ext/save-rv-task` `{name:"新客回访", type:"intent", sourceName:"到店"}` → 得 taskId。
   - `POST /api/members-ext/import-rv-users` `{taskId, rows:[{memberId:$MEMBER}]}` → `added` 1；再导同一会员 → `skipped` 1。
   - `GET /api/members-ext/list-rv-tasks` → 该任务 `assigned_count` 1。
   - `GET /api/members-ext/list-rv-details?taskId=<id>` → 得 detailId。
   - `POST /api/members-ext/record-rv-visit` `{detailId, visitor:"张三", result:"有意向", converted:true, intentLevel:"高"}` → `visit_count` 1；`list-rv-tasks` 里该任务 `visited_count` 1，`converted_count` 1。
3. 认证链路（无照片）
   - `POST /api/members-ext/submit-member-cert` `{memberId:$MEMBER, kind:"student", schoolName:"XX大学", certNo:"2026001", enrollDate:"2026-09-01", gradDate:"2030-06-30", education:"本科", expireDate:"2030-06-30"}` → 返回 `cert_id`。
   - `GET /api/members-ext/list-member-certs?memberId=$MEMBER` → 该申请状态 pending，`photo_key` 与 `photo_url` 为空。
   - `POST /api/members-ext/review-member-cert` `{certId:<id>, approve:false}`（不填原因）→ 400「驳回必须填写原因」；带 `rejectReason:"证件不清"` → 状态 rejected，留痕完整。
   - 另起一申请后 `{approve:true}` → 状态 approved，`expire_date` 为提交的失效时间。
