# 分销模块接口（ENDPOINTS-distribution）

> 移植自 Artifact v26 §7（21 个动作）+ §16 `getPlatformDistStats`。
> 实现：`server/src/routes/distribution.ts`（导出 `distributionRouter`），表见 `server/src/db/schema.ts` 的 `__TABLES_DISTRIBUTION__` 段。

## 挂载（由统筹在 routes.ts 接入，不要改本文件）

```ts
import { distributionRouter } from './routes/distribution';
router.use('/distribution', distributionRouter);
```

挂载后路径为 `/api/distribution/<动作 kebab 名>`。全部接口需登录（cookie 会话）；租户取自会话，请求体里的 `token` / `tenantId`（artifact 旧字段）**不需要传**。`get-platform-dist-stats` 仅超级管理员可用。

## 通用约定

- **金额一律用元**（number，2 位小数）。规格书里标“分”的字段在边界换算为元；响应里金额字段以 `Yuan` 结尾（如 `totalYuan`、`dueYuan`、`rebateYuan`），与规格书的 `*_cents` 字段一一对应。
- **id 一律为 uuid 字符串**（部署主键是 uuid，artifact 的整数 id 只作参考）。
- 成功返回 `res.json({...})`；业务错误返回 `{ error: '中文原因' }` + 4xx；`set-*` / 收款类写操作成功返回 `{ ok: true }`（收款另附 `dueYuan`）。
- 日期 `YYYY-MM-DD` 用字符串；毫秒时间戳用 number。
- 多步写操作包在 `db.transaction` 里；记账走 `postFlow`（目前为财务模块待实现的占位——调用它在类型检查上通过，但在财务模块实现 postFlow 之前，凡触发 postFlow 的接口在运行时会返回 500「资金流水模块尚未实现」，见下文“已知限制”）。
- 分销与零售严格分开记账：分销出库扣本店库存、串号置 `sold`；欠款记 `fin_bills` 应收（往来单位 = 分销商对应的 `fin_partners`，`source='dist'`）。
- 库存流水类型：出库 `dist_out`、退货 `dist_return`、换货退回 `dist_exchange_in` / 换出 `dist_exchange_out`（与零售 `sale` 区分，便于报表口径区分）。

## 接口清单（22 个：规格 21 个 + 全平台汇总 1 个）

### 分销商档案

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/distribution/list-distributors` | 列出分销商（含已停用的） | — |
| POST | `/api/distribution/save-distributor` | 新增/编辑分销商 | `name`（必填）、`contact`、`phone`、`region`、`level`、`settleMode`（`cash` 现结 \| `credit` 账期）、`creditDays`（0~365）、`id`（有则编辑） |
| POST | `/api/distribution/set-distributor-active` | 启用/停用分销商 | `id`、`active` |

建档时同步在财务往来单位（`fin_partners`，kind=`customer`）里建客户档案，`partnerId` 回写到分销商；编辑时同步更新往来单位名称/联系人/电话。停用后不能再开新分销单，历史单据不受影响。

### 分销单

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/distribution/lookup-dist-serial` | 快速分销扫码：按串号查本店在库机器 | `storeId`、`imei`（query）→ `found`、`inStock`、`productId`、`productName`、`spec`、`priceYuan`（零售价）、`costYuan`、`message` |
| POST | `/api/distribution/create-dist-order` | 新增分销单 | `storeId`、`distributorId`、`paidYuan`（本次已付）、`accountId`（可选）、`note`、`items[]`（`productId`、`qty`、`priceYuan` 分销单价、`imeis[]`） |
| GET | `/api/distribution/list-dist-orders` | 分销单列表（含明细行与串号） | `distributorId`、`storeId`、`payState`（unpaid/partial/settled）、`fromMs`、`toMs`、`keyword`（单号/分销商名）、`limit`（≤500） |
| POST | `/api/distribution/collect-dist-payment` | 分销单收款（核销应收 +「核销收款」流水） | `orderId`、`amountYuan`（>0，≤欠款）、`accountId`（可选）→ `{ok, dueYuan}` |

开单规则：串号商品必须逐台选串号（数量与串号数一致、串号属于所选商品且在本店在库），非串号商品按数量扣库存且不填串号；库存不足或串号不在库时报错；`paidYuan` 不能大于总额；账期分销商按 `creditDays` 算 `dueDate`；欠款（总额 − 已付 − 已退）> 0 时自动生成/同步 `fin_bills` 应收单；已付部分记 `postFlow`「分销收款」。单内 `dueYuan = totalYuan − paidYuan − returnedYuan`，`payState` 按欠款推导。

### 分销退货 / 换货

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| POST | `/api/distribution/create-dist-return` | 分销退货（按商品行） | `orderId`、`productId`、`qty`、`imeis[]`（串号商品逐台）、`accountId`（可选）、`note` |
| GET | `/api/distribution/list-dist-returns` | 分销退货列表 | `distributorId`、`storeId`、`fromMs`、`toMs`、`limit` |
| POST | `/api/distribution/create-dist-exchange` | 分销换货（一退一换） | `orderId`、`inImei`（退回旧机串号）、`outProductId`、`outImei`（串号新机）、`outPriceYuan`（新机分销价）、`accountId`（可选）、`note` |
| GET | `/api/distribution/list-dist-exchanges` | 分销换货列表 | `distributorId`、`storeId`、`fromMs`、`toMs`、`limit` |

退货：串号逐台回库存（状态回 `in_stock`）、数量回库存；退货金额按原分销价冲减该单应收，应收不够的部分退回已收款并记 `postFlow`「分销退款」。退货数量不得超过该商品本单未退数量。
换货：旧串号须属于本单已出库机器，新串号须在本店在库；差价 = 新机分销价 − 旧机原分销价，正差价计入该单应收（订单总额增加并同步应收单），负差价冲减应收（不够冲退现金，记「分销退款」）。

### 价保 / 返利

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| POST | `/api/distribution/create-price-protection` | 新增价保单 | `distributorId`、`productId`（可选）、`productName`、`qty`、`oldPriceYuan`、`newPriceYuan`、`note` → 补偿额 `(原价−现价)×数量`，现价不低于原价时报错 |
| GET | `/api/distribution/list-price-protections` | 价保单列表 | `distributorId`、`status`（pending/applied/paid）、`limit` |
| POST | `/api/distribution/settle-price-protection` | 处理价保单 | `id`、`mode`（`offset` 抵货款 \| `pay` 打款）、`accountId`（打款时可选） |
| GET | `/api/distribution/list-rebate-rules` | 列出返利规则 | — |
| POST | `/api/distribution/save-rebate-rule` | 新增/编辑返利规则 | `name`、`distributorId`（空=全部）、`basis`（`amount` 按销售额 \| `qty` 按销量）、`mode`（`percent`\|`fixed`）、`ratePercent`、`fixedYuan`、`thresholdYuan`、`thresholdQty`、`id` |
| POST | `/api/distribution/set-rebate-rule-active` | 启用/停用返利规则 | `id`、`active` |
| POST | `/api/distribution/generate-rebate` | 按规则生成返利单 | `ruleId`、`distributorId`、`periodFrom`、`periodTo`（`YYYY-MM-DD`）、`note` → 未达门槛直接报错 |
| GET | `/api/distribution/list-rebates` | 返利单列表 | `distributorId`、`status`（pending/applied/paid）、`limit` |
| POST | `/api/distribution/settle-rebate` | 处理返利单 | `id`、`mode`（`offset`\|`pay`）、`accountId`（可选） |

价保/返利处理：抵货款 = 逐单核销该分销商未结的分销单（最早的先抵，`fin_writeoffs` 留痕，无现金流水；欠款不足时报错并提示改选打款）；打款 = 记一笔 `postFlow` 费用流水（价保「分销价保支出」/ 返利「分销返利支出」）。返利生成统计口径：统计期内分销单净额（总额 − 退货）与净销量（明细台数 − 退货台数）；比例返利按销售额 × 比例，固定返利按固定金额。

### 分销报表 / 全平台汇总

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/distribution/get-distributor-summary` | 分销商订单汇总 | `storeId`（可选）→ `rows[]`（每分销商：单数、销售额、已收、未结欠款、退货金额、已给返利与价保金额） |
| GET | `/api/distribution/get-platform-dist-stats` | 全平台分销汇总（仅超级管理员） | — → `totalDistributors`、`totalOrders`、`totalSalesYuan`、`totalDueYuan`、`tenants[]` |

## 冒烟测试

前置：已登录商户会话，商户下有 1 个门店（`STORE_ID`）、1 个串号商品（`PRODUCT_ID`，`serialManaged=true`，本店库存 ≥ 2 台，串号 `IMEI_A`、`IMEI_B` 在库）与 1 个非串号商品（`PRODUCT_ID2`，库存充足）。

```bash
BASE=http://localhost:3001/api/distribution
# 1. 建分销商（现结），同步建财务往来单位客户档案
curl -X POST $BASE/save-distributor -H 'Content-Type: application/json' \
  -d '{"name":"华强北渠道商","contact":"李四","phone":"13900000000","region":"华南","level":"一级","settleMode":"cash","creditDays":0}'
# 期望：200，返回 distributor（含 id 记为 DIST_ID，partnerId 非空）

# 2. 开分销单：1 台串号机 3000 元 + 2 件配件各 100 元，本次已付 1000 元
curl -X POST $BASE/create-dist-order -H 'Content-Type: application/json' \
  -d '{"storeId":"STORE_ID","distributorId":"DIST_ID","paidYuan":1000,"items":[{"productId":"PRODUCT_ID","qty":1,"priceYuan":3000,"imeis":["IMEI_A"]},{"productId":"PRODUCT_ID2","qty":2,"priceYuan":100,"imeis":[]}]}'
# 期望：200，order.totalYuan=3200，paidYuan=1000，dueYuan=2200，payState=partial；
#      串号 IMEI_A 置 sold、本店库存扣减；fin_bills 生成 2200 元应收。
# 注意：本步 paidYuan>0 会调 postFlow「分销收款」，目前占位实现返回 500
#      「资金流水模块尚未实现」；待财务模块实现 postFlow 后重测。
#      如需先行验证开单与库存逻辑，可把 paidYuan 改为 0（此时不调 postFlow）。

# 3. 收款 1200 元核销欠款
curl -X POST $BASE/collect-dist-payment -H 'Content-Type: application/json' \
  -d '{"orderId":"ORDER_ID","amountYuan":1200}'
# 期望：200，{"ok":true,"dueYuan":1000}；应收单 settled 金额同步增加。
# 注意：本步同样调 postFlow「核销收款」，实现前返回 500，见上。

# 4. 查单与汇总
curl "$BASE/list-dist-orders?distributorId=DIST_ID"
# 期望：orders[0].dueYuan=1000，payState=partial，items 含串号 IMEI_A
curl "$BASE/get-distributor-summary"
# 期望：rows 中该分销商 orderCount=1，salesYuan=3200，receivedYuan=2200（1000+1200），dueYuan=1000

# 5. 价保：商品降价 3000→2800，1 台，补偿 200 元，抵货款处理
curl -X POST $BASE/create-price-protection -H 'Content-Type: application/json' \
  -d '{"distributorId":"DIST_ID","productId":"PRODUCT_ID","qty":1,"oldPriceYuan":3000,"newPriceYuan":2800}'
# 期望：200，protection.diffYuan=200，status=pending
curl -X POST $BASE/settle-price-protection -H 'Content-Type: application/json' \
  -d '{"id":"PROTECTION_ID","mode":"offset"}'
# 期望：200，{"ok":true}；分销单 paidYuan 增加 200（dueYuan 变为 800），价保单 status=applied。
#      抵货款不走 postFlow，本步不受占位影响。

# 6. 退货：把 IMEI_A 退回（原价 3000 元，先冲应收 800，不够部分退现金 2200 元记「分销退款」）
curl -X POST $BASE/create-dist-return -H 'Content-Type: application/json' \
  -d '{"orderId":"ORDER_ID","productId":"PRODUCT_ID","qty":1,"imeis":["IMEI_A"]}'
# 期望：200，return.amountYuan=3000；串号 IMEI_A 回到 in_stock。
# 注意：现金退回部分调 postFlow「分销退款」，实现前返回 500；可先用未收款的单验证纯冲应收路径。
```

## 已知限制（须由其他模块/后续批次解决）

1. **postFlow 占位**：`create-dist-order`（已付 > 0 时）、`collect-dist-payment`、`create-dist-return` / `create-dist-exchange`（需退现金时）、`settle-price-protection` / `settle-rebate`（打款时）都会调 `postFlow`；财务模块实现前这些分支返回 500「资金流水模块尚未实现」。抵货款（offset）与纯冲应收路径不依赖 postFlow，可正常验证。
2. **换货正差价口径**：正差价通过“订单总额增加 + 同步应收单”实现（artifact 未明示落账方式，本移植据 `due = total − paid − returned` 的一致性口径选定）；如财务模块要求差价单独建应收单，请在联调时提出。
3. 响应字段名为驼峰 + `Yuan` 后缀（如 `totalYuan`），对应规格书的 `total_cents` 等字段，值已由分换算为元。
4. `fin_partners` / `fin_bills` / `fin_writeoffs` 三张财务共用表由国补模块先行定义（见 ENDPOINTS-subsidy.md），本模块直接 import 使用，不重复定义。
