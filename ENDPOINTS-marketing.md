# 营销模块接口（ENDPOINTS-marketing）

> 移植自 Artifact v26 §8（33 个动作）+ §16 `getPlatformMarketingStats`。
> 实现：`server/src/routes/marketing.ts`（导出 `marketingRouter`），表见 `server/src/db/schema.ts` 的 `__TABLES_MARKETING__` 段（表名以附录 A 为准，使用 `mkt_*` 前缀）。

## 挂载（由统筹在 routes.ts 接入，不要改本文件）

```ts
import { marketingRouter } from './routes/marketing';
router.use('/marketing', marketingRouter);
```

挂载后路径为 `/api/marketing/<动作 kebab 名>`。全部接口需登录（cookie 会话）；租户取自会话，请求体里的 `token` / `tenantId`（artifact 旧字段）**不需要传**。`get-platform-marketing-stats` 仅超级管理员可用。

## 通用约定

- **金额一律用元**（number，2 位小数）。规格书里标“分”的字段在边界换算为元；响应里金额字段以 `Yuan` 结尾（如 `valueYuan`、`flashPriceYuan`、`depositYuan`），与规格书的 `*_cents` 字段一一对应。
- **id 一律为 uuid 字符串**（部署主键是 uuid，artifact 的整数 id 只作参考）。
- 成功返回 `res.json({...})`；业务错误返回 `{ error: '中文原因' }` + 4xx；`set-*` 类写操作成功返回 `{ ok: true }`。
- 日期 `YYYY-MM-DD` 用字符串；毫秒时间戳用 number（抢购/抽奖的起止时间、持券核销/停用时间均为 ms）。
- 优惠券有效期过期按券 `validTo` 与查询 `today` 实时判定，不落状态；持券状态只有 `unused` / `used` / `disabled` 三种。
- 多步写操作包在 `db.transaction` 里；订金收/退走 `postFlow`（目前为财务模块待实现的占位——调用它在类型检查上通过，但在财务模块实现 postFlow 之前，`create-booking`（订金 > 0 时）与 `refund-booking` 在运行时会返回 500「资金流水模块尚未实现」，见下文“已知限制”）。

## 接口清单（34 个：规格 33 个 + 全平台汇总 1 个）

### 优惠券配置与发放

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/marketing/list-coupons` | 列出优惠券配置（含已发放/已核销数量） | — → 每券附 `issuedCount`、`usedCount` |
| POST | `/api/marketing/save-coupon` | 新增/修改优惠券 | `name`（必填）、`kind`（`full` 满减 \| `cash` 代金 \| `discount` 折扣）、`valueYuan`、`rateBp`（折扣券万分比，默认 9000）、`thresholdYuan`、`scope`（`all`\|`product`\|`category`）、`productId`、`category`、`totalQty`（0=不限）、`perMemberLimit`（0=不限）、`validFrom`、`validTo`、`claimable`、`id` |
| POST | `/api/marketing/set-coupon-active` | 启用/停用优惠券 | `id`、`active`（停用后不能再发放、领取与核销） |
| POST | `/api/marketing/issue-coupons` | 指定发放 | `couponId`、`memberIds[]` → `{issued, skipped}` |
| POST | `/api/marketing/issue-coupons-by-level` | 按会员等级批量发放 | `couponId`、`level` → `{issued, skipped, memberCount}` |
| GET | `/api/marketing/list-member-coupons` | 会员持券 / 发放明细台账 | `memberId`、`status`（all/unused/used/expired/disabled，按有效期实时判定）、`couponName`、`productName`、`kind`、`useStatus`、`state`（all/enabled/disabled）、`source`（all/manual/level/claim/gift/newmember/referral/lottery）、`fromMs`、`toMs`、`today`、`limit`（≤1000）→ `{coupons, totalCount, totalValueYuan}` |
| POST | `/api/marketing/disable-member-coupons` | 批量停用已发放券（仅未使用可停用） | `ids[]` → `{disabled, skipped}`（记录停用人与停用时间，停用后收银不可再核销） |
| GET | `/api/marketing/list-claimable-coupons` | 领券中心：开放自领且在有效期内的券 | `memberId`（可选，返回每券该会员已领数量 `claimedCount`）、`today` |
| POST | `/api/marketing/claim-coupon` | 会员自领一张券 | `couponId`、`memberId`、`today`（可选） |

发放约束（指定/按等级/自领/新人礼/推荐/抽奖/买即赠共用同一 `grantCouponToMember`）：券须启用、总量未满（`totalQty`>0 时）、每人未超限领（`perMemberLimit`>0 时）；不满足计 `skipped`，不抛错。新券 `ruleCode` 按创建时间生成 `YYMMDDHHmmss`。

### 限时抢购

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/marketing/list-flash-sales` | 列出抢购活动 | — → 每活动附 `stage`（not_started/active/ended/sold_out/disabled）、`remainingQty`、`origPriceYuan` |
| POST | `/api/marketing/save-flash-sale` | 新增/修改抢购活动 | `productId`、`flashPriceYuan`（>0）、`startAtMs`、`endAtMs`（须 > startAtMs）、`totalQty`（0=不限量）、`perMemberLimit`（0=不限）、`id` → `{id}` |
| POST | `/api/marketing/set-flash-sale-active` | 启用/停用抢购活动 | `id`、`active`（停用后商品立即恢复原价） |
| GET | `/api/marketing/get-flash-for-products` | 查一批商品当前生效的抢购价（收银用） | `productIds`（query，逗号分隔或重复参数）、`memberId`（可选，用于每人限购剩余额度）→ `flashes[]`（`productId`、`flashId`、`flashPriceYuan`、`remainingQty`） |

### 买即赠券

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/marketing/list-gift-rules` | 列出买即赠券规则 | — |
| POST | `/api/marketing/save-gift-rule` | 新增/修改买即赠券规则 | `name`、`triggerType`（`product` 买指定商品 \| `amount` 满指定金额）、`productId`、`thresholdYuan`、`couponId`（必填）、`giftQty`（1~100）、`id` |
| POST | `/api/marketing/set-gift-rule-active` | 启用/停用买即赠券规则 | `id`、`active` |

结算时自动赠券的逻辑不在本文件，见下文「checkout 集成点」。

### 订金预订

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/marketing/list-bookings` | 列出订金预订单 | `storeId`、`status`（all/booked/picked/refunded）、`memberId`、`limit` → 附 `heldYuan`（待提货订金总额）、`heldCount`、`pickedYuan`、`refundedYuan` |
| POST | `/api/marketing/create-booking` | 新建订金预订单 | `storeId`、`memberId`（可选）、`customerName`、`phone`、`productId`、`qty`、`unitPriceYuan`、`depositYuan`（≤ 商品总价）、`accountId`（可选）、`note` → `{bookingId, bookingNo}` |
| POST | `/api/marketing/refund-booking` | 订金预订退款 | `bookingId` |

创建时同步登记 `fin_deposits` 订金台账（`held`）并记 `postFlow`「订金」（方向 in，对方科目预收账款）；退款时台账置 `refunded` 并记 `postFlow`「订金退回」（方向 out）。提货抵扣不在本接口，见「checkout 集成点」。

### 抽奖活动

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/marketing/list-lotteries` | 列出抽奖活动（含奖品与参与人次） | — → 每活动附 `prizes[]`、`drawCount`、`stage` |
| POST | `/api/marketing/save-lottery` | 新增/修改抽奖活动 | `name`、`startAtMs`、`endAtMs`、`perMemberLimit`（0=不限）、`prizes[]`（`name`、`prizeType`（coupon/product/points/none）、`couponId`、`productId`、`points`、`probabilityBp` 万分比、`stockQty`）、`id` → `{id}` |
| POST | `/api/marketing/set-lottery-active` | 启用/停用抽奖活动 | `id`、`active` |
| POST | `/api/marketing/draw-lottery` | 会员抽奖一次 | `lotteryId`、`memberId` → `{won, prizeName, prizeType, detail}` |
| GET | `/api/marketing/list-lottery-draws` | 抽奖记录列表 | `lotteryId`（可选）、`limit` |

修改活动时奖品整体替换，已抽奖记录不受影响。抽奖：校验活动时间与每人参与次数，按奖品概率（`probabilityBp` 累计区间，roll ∈ [0,10000)）抽取；库存发完的奖品跳过（本次未中奖）；中券立即发券到会员账户（券领完/限领时本次不中奖），中积分直接入账，中商品凭记录到店领取；每次抽奖都写一条 `mkt_lottery_draws` 记录（未中奖 `prizeId` 为空）。

### 新人礼 / 好朋友计划

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/marketing/list-new-member-rules` | 列出新人礼规则 | — |
| POST | `/api/marketing/save-new-member-rule` | 新增/修改新人礼规则 | `name`、`rewardType`（`coupon`\|`points`）、`couponId`、`couponQty`（1~100）、`points`、`id` |
| POST | `/api/marketing/set-new-member-rule-active` | 启用/停用新人礼规则 | `id`、`active` |
| GET | `/api/marketing/list-referral-rules` | 列出好朋友计划规则 | — |
| POST | `/api/marketing/save-referral-rule` | 新增/修改好朋友计划规则 | `name`、`referrerRewardType` / `newRewardType`（`coupon`\|`points`\|`none`）、`referrerCouponId` / `newCouponId`、`referrerPoints` / `newPoints`、`id` |
| POST | `/api/marketing/set-referral-rule-active` | 启用/停用好朋友计划规则 | `id`、`active` |
| GET | `/api/marketing/list-referrals` | 推荐记录列表 | `limit` |

新人礼与好朋友计划在新会员注册时自动发放（可多条同时启用，逐条发放），触发点在 `routes.ts` 的会员新建逻辑里，见下文「会员注册集成点」。

### 营销日历 / 营销汇总 / 全平台汇总

| 方法 | 路径 | 用途 | 关键入参 |
|---|---|---|---|
| GET | `/api/marketing/get-marketing-calendar` | 营销日历 | `today`（可选）→ `events[]`（`type` coupon/flash/lottery、`id`、`name`、`start`、`end`、`status` 进行中 upcoming / active / 已结束 ended） |
| GET | `/api/marketing/get-marketing-stats` | 营销汇总 | — → `couponCount`、`issuedCount`、`usedCount`、`unusedCount`、`couponDiscountYuan`、`flashActive`、`flashSoldQty`、`bookingHeldYuan`、`bookingHeldCount`、`lotteryDraws`、`referralCount` |
| GET | `/api/marketing/get-platform-marketing-stats` | 全平台营销汇总（仅超级管理员） | — → `totalIssued`、`totalUsed`、`totalDiscountYuan`、`totalHeldYuan`、`tenants[]` |

`couponDiscountYuan` 口径说明：现为“已核销券的面额之和”（折扣券按 0 计）；精确口径（按订单实际抵扣）待 checkout 把券抵扣写入订单后改用订单汇总，见「checkout 集成点」末尾。

## 冒烟测试

前置：已登录商户会话，商户下有 1 个门店（`STORE_ID`）、1 个商品（`PRODUCT_ID`，零售价 1000 元）、1 个会员（`MEMBER_ID`）。

```bash
BASE=http://localhost:3001/api/marketing
# 1. 建满减券：满 500 减 100，总量 10，每人限领 2，有效期 2026-12-01~2026-12-31，开放自领
curl -X POST $BASE/save-coupon -H 'Content-Type: application/json' \
  -d '{"name":"满500减100","kind":"full","valueYuan":100,"thresholdYuan":500,"scope":"all","totalQty":10,"perMemberLimit":2,"validFrom":"2026-12-01","validTo":"2026-12-31","claimable":true}'
# 期望：200，返回 coupon（含 id 记为 COUPON_ID，ruleCode 为 12 位时间码）

# 2. 指定发放给会员
curl -X POST $BASE/issue-coupons -H 'Content-Type: application/json' \
  -d '{"couponId":"COUPON_ID","memberIds":["MEMBER_ID"]}'
# 期望：200，{"issued":1,"skipped":0}

# 3. 领券中心自领（每人限领 2，已领 1 张，应成功再领 1 张）
curl -X POST $BASE/claim-coupon -H 'Content-Type: application/json' \
  -d '{"couponId":"COUPON_ID","memberId":"MEMBER_ID","today":"2026-12-05"}'
# 期望：200，{"ok":true}；再领一次应返回 400（达到每人限领）

# 4. 台账核对
curl "$BASE/list-member-coupons?memberId=MEMBER_ID"
# 期望：coupons 长度 2（1 张 manual + 1 张 claim），totalCount=2，totalValueYuan=200

# 5. 批量停用其中 1 张（取其中一张持券 id 记为 MC_ID），停用后不可核销
curl -X POST $BASE/disable-member-coupons -H 'Content-Type: application/json' \
  -d '{"ids":["MC_ID"]}'
# 期望：200，{"disabled":1,"skipped":0}；再查台账该券 effectiveStatus=disabled；
#      checkout 校验该券时应报「这张优惠券已停用，不能使用」（见 checkout 集成点）

# 6. 订金预订：收订金 200 元（订金 ≤ 总价 1000 元）
curl -X POST $BASE/create-booking -H 'Content-Type: application/json' \
  -d '{"storeId":"STORE_ID","memberId":"MEMBER_ID","customerName":"王五","phone":"13700000000","productId":"PRODUCT_ID","qty":1,"unitPriceYuan":1000,"depositYuan":200}'
# 期望：200，返回 {bookingId, bookingNo}；fin_deposits 台账新增 held 记录。
# 注意：本步调 postFlow「订金」，目前占位实现返回 500「资金流水模块尚未实现」；
#      待财务模块实现 postFlow 后重测；订金为 0 时不调 postFlow，可先行验证建单逻辑。

# 7. 订金退款（仅待提货可退）
curl -X POST $BASE/refund-booking -H 'Content-Type: application/json' \
  -d '{"bookingId":"BOOKING_ID"}'
# 期望：200，{"ok":true}；预订单 status=refunded，台账同步 refunded。
# 注意：同上调 postFlow「订金退回」，实现前返回 500。

# 8. 抢购与抽奖
curl -X POST $BASE/save-flash-sale -H 'Content-Type: application/json' \
  -d '{"productId":"PRODUCT_ID","flashPriceYuan":799,"startAtMs":1764900000000,"endAtMs":1765500000000,"totalQty":10,"perMemberLimit":1}'
# 期望：200，返回 {id}（记为 FLASH_ID）
curl "$BASE/get-flash-for-products?productIds=PRODUCT_ID"
# 期望：在活动时间窗内返回 flashes[0].flashPriceYuan=799，remainingQty=10
curl -X POST $BASE/save-lottery -H 'Content-Type: application/json' \
  -d '{"name":"开业抽奖","startAtMs":1764900000000,"endAtMs":1765500000000,"perMemberLimit":3,"prizes":[{"name":"100元代金券","prizeType":"coupon","couponId":"COUPON_ID","probabilityBp":1000,"stockQty":5},{"name":"谢谢参与","prizeType":"none","probabilityBp":9000,"stockQty":0}]}'
curl -X POST $BASE/draw-lottery -H 'Content-Type: application/json' \
  -d '{"lotteryId":"LOTTERY_ID","memberId":"MEMBER_ID"}'
# 期望：200，返回 {won, prizeName, prizeType, detail}；中券时会员账户多一张 source=lottery 的券
```

## checkout 集成点（由统筹统一接入 checkout，不要改 routes.ts 之外的文件）

以下四处发生在收银 `checkout` 里（`server/src/routes.ts` 的 checkout，目前没有这些逻辑）。本文件已导出可直接调用的帮手（`server/src/routes/marketing.ts`），统筹在 `routes.ts` 的 checkout 事务内按下列顺序调用；**不要自己改 routes.ts**。

### 0. 前置约定

- checkout 现有入参需新增（由统筹在 `routes.ts` 的 checkout 请求体里加，均为可选）：
  - `memberCouponId`：string | null，本单核销的会员持券 id（`mkt_member_coupons.id`）
  - `bookingId`：string | null，本单提货抵扣的订金预订单 id（`mkt_bookings.id`）
  - `today`：string，查看者本地日期 `YYYY-MM-DD`（券有效期校验用；不传时用服务端本地日期）
- checkout 现有商品行入参（`items[]`）保持不变；抢购价结算后商品行按抢购价计价，行单价以结算后的 `effItems` 为准。
- 以下帮手均接受 drizzle 事务客户端 `tx`（checkout 事务内传 `tx`，与开单同进同退）；`tenantId` 为会话租户 id。

### 1. 抢购价结算

checkout 在算小计之前，对本单商品查生效抢购价：

```ts
import { getActiveFlashForProducts, recordFlashSale } from './routes/marketing';

const flashes = await getActiveFlashForProducts(tx, tenantId, productIds, Date.now(), memberId ?? null);
// 返回 [{ productId, flashId, flashPriceYuan, remainingQty }]，无生效活动则不含该商品
// remainingQty 已扣每人限购（按 mkt_flash_records 统计该会员已购数）与活动剩余额度
```

- 对每个命中活动的商品：本单按抢购价结算的台数 `n = min(remainingQty, 该商品购买台数)`；`n` 台按 `flashPriceYuan` 计价，其余台数按原价；串号商品每台一行，抢购行与原价行分开记。
- 结算成功后，对每个实际按抢购价结算的活动记成交（soldQty 累加 + 成交记录，供每人限购与作废回滚）：

```ts
await recordFlashSale(tx, tenantId, flashId, order.id, memberId ?? null, qty);
```

- 作废订单时须按 `mkt_flash_records` 把对应活动的 `soldQty` 扣回（checkout 作废逻辑由统筹补，`recordFlashSale` 的反向操作：`soldQty -= qty` 并删除对应 `mkt_flash_records` 行）。

### 2. 优惠券核销

checkout 在算小计之后、积分抵现之前核销券：

```ts
import { validateMemberCouponForCheckout, calcCouponDiscountYuan, markMemberCouponUsed } from './routes/marketing';

// a. 校验（归属 / 状态 / 券启用 / 有效期；不满足时抛中文错）
const { memberCoupon, coupon } = await validateMemberCouponForCheckout(tx, tenantId, memberCouponId, member.id, today);
// b. 适用金额基数与门槛（全场=整单小计；指定商品=该商品行金额；指定品类=该品类行金额；行单价用抢购价调整后的 effItems）
const base = ...; // 按 coupon.scope 对 effItems 求和
if (base <= 0) throw new Error('购物车里没有这张券适用的商品');
if (coupon.thresholdAmount > 0 && base < coupon.thresholdAmount) throw new Error(`这张券需满 ${coupon.thresholdAmount} 元才能用（当前适用金额 ${base} 元）`);
// c. 抵扣金额（满减/代金取 min(面额, base)；折扣券按 rateBp 算应付差额）
const couponDiscount = calcCouponDiscountYuan(coupon, effItemsWithCategory);
//    effItemsWithCategory: [{ productId, category, qty, priceYuan }]，priceYuan 为抢购价调整后的行单价
if (couponDiscount <= 0) throw new Error('这张优惠券算不出抵扣金额');
// d. 抵扣计入订单优惠：orders.discount += couponDiscount（couponDiscount 单列见下）
// e. 结算成功后标记核销
await markMemberCouponUsed(tx, memberCoupon.id, order.id);
//    置 status='used'、usedOrderId=订单 id、usedAt=当前 ms
```

- 停用/已核销/过期/不属于该会员的券在 `validateMemberCouponForCheckout` 里直接报错，checkout 不得绕过。
- **orders 表缺口**：部署的 `orders` 表目前没有 `coupon_cents`（券抵扣单列）与 `deposit_cents`（订金抵扣单列）字段；artifact 的 checkout 把券抵扣记在 `coupon_cents`、订金抵扣记在 `deposit_cents`。统筹接入时二选一：(a) 在 `orders` 表上加 `coupon_amount` / `deposit_amount` 两列 numeric(12,2)（推荐，便于 `get-marketing-stats` 的 `couponDiscountYuan` 改按订单实际抵扣汇总）；(b) 暂把券抵扣并入 `orders.discount`，订金抵扣只体现在应收差额里，并在文档注明。本移植不改 `orders` 表，由统筹决定。
- 作废订单时须把已核销的券恢复为 `unused`（`usedOrderId` / `usedAt` 清空；买即赠券来源的未用赠券按 `grantOrderId` 回收）。

### 3. 订金抵扣

checkout 在算出应付（小计 − 优惠 − 积分抵现）之后、收款之前处理提货抵扣：

```ts
import { applyBookingPickup } from './routes/marketing';

// a. 校验与落账（预订单须为 booked；置 picked 并关联销售单；fin_deposits 台账置 applied）
const depositApplied = await applyBookingPickup(tx, tenantId, bookingId, order.id);
// b. 校验：订金不得大于本单应付，否则报错「订金大于本单应付，请先调整订单内容再提货」
if (depositApplied > payable) throw new Error(`订金 ${depositApplied} 元大于本单应付 ${payable} 元，请先调整订单内容再提货`);
// c. 本次实际要收的钱 cashDue = payable − depositApplied；
//    会员余额支付只扣 cashDue；「订金」流水不再重复记（订金在预订时已入账）。
// d. 预订单须与本单同门店；预订单登记的会员（非空时）须与本单会员一致，否则报错。
```

注意：`applyBookingPickup` 只做“置 picked + 台账 applied”并返回订金金额；同门店/会员一致/订金 ≤ 应付三项校验由 checkout 在调用前做（预订单的 `storeId` / `memberId` / `depositAmount` 可直接读 `mkt_bookings` 行）。

### 4. 买即赠券自动发券

checkout 在结算成功后（订单已落单）按规则自动发券：

```ts
import { applyGiftRulesForOrder } from './routes/marketing';

// orderTotalYuan 为结算前商品小计（抢购价调整后、优惠前）；items 为结算后的商品行 [{ productId }]
const giftCoupons = await applyGiftRulesForOrder(tx, tenantId, order.id, member.id, orderTotalYuan, items);
// 返回实际发放的券名列表；仅会员单发放（散客无 memberId 时跳过本步）
```

- 触发：`triggerType=product` 且订单含指定商品，或 `triggerType=amount` 且 `orderTotalYuan ≥ thresholdYuan`；每条命中规则发 `giftQty` 张（受券总量与每人限领约束，不满足的跳过）。
- 发放记录进 `mkt_member_coupons`（`source='gift'`，`sourceLabel`=规则名，`grantOrderId`=订单 id），供作废回收与台账查询。
- checkout 响应建议附带 `giftCoupons`（券名列表）供收银页提示。

## 会员注册集成点（由统筹接入 routes.ts 的 saveMember）

新会员注册成功后（新建会员，非编辑），在同一事务内调用：

```ts
import { applyNewMemberRewards } from './routes/marketing';

// referrerMemberId：推荐人会员 id（有推荐关系时传，无则传 null；推荐关系来源由统筹定，如注册入参 referrerId / 推荐码）
const notes = await applyNewMemberRewards(tx, tenantId, newMember.id, referrerMemberId ?? null);
// 返回奖励说明（如「新人礼「开业礼」：满500减100 ×1」「推荐奖励：积分 +100」），可随 saveMember 响应返回
```

- 新人礼：全部启用的 `mkt_new_member_rules` 逐条发放（券进会员账户 / 积分入账）。
- 好朋友计划：有推荐人时，全部启用的 `mkt_referral_rules` 逐条给双方发奖励，并写一条 `mkt_referrals` 推荐记录（双方实际得到的奖励说明）。
- 本接口只做规则管理；发放动作由 `applyNewMemberRewards` 在注册时触发。

## 已知限制（须由其他模块/后续批次解决）

1. **postFlow 占位**：`create-booking` / `refund-booking` 的订金流水依赖财务模块实现 `postFlow`；实现前订金 > 0 的建单/退款返回 500。
2. **orders 表缺口**：见「checkout 集成点」第 2 节末尾——券抵扣与订金抵扣目前无单列字段，统筹接入时决定是否加 `coupon_amount` / `deposit_amount` 两列；`couponDiscountYuan` 统计口径届时由“已核销券面额之和”改为订单实际抵扣汇总。
3. 响应字段名为驼峰 + `Yuan` 后缀（如 `valueYuan`），对应规格书的 `value_cents` 等字段，值已由分换算为元。
4. `fin_deposits` 订金台账表由国补模块先行定义（见 ENDPOINTS-subsidy.md），本模块直接 import 使用，不重复定义。
