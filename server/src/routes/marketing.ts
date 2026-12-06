/**
 * marketing.ts — 营销模块路由（v26 同步）。
 * 挂载（由统筹在 routes.ts 接入）：router.use('/marketing', marketingRouter)
 * 金额：接口一律用元（number，2 位小数）；DB 用 numeric(12,2) 元。
 * 收银 checkout 里的四处联动（抢购价结算、优惠券核销、订金抵扣、买即赠券自动发券）
 * 不在本文件改 routes.ts；本文件底部导出供统筹调用的帮手，并在
 * ENDPOINTS-marketing.md「checkout 集成点」一节写明接入契约。
 */
import { and, desc, eq, gte, ilike, inArray, lte, or } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { requireAuth, requireSuper } from '../auth';
import { db } from '../db';
import {
  finDeposits,
  memberPointsFlows,
  members,
  mktBookings,
  mktCoupons,
  mktFlashRecords,
  mktFlashSales,
  mktGiftRules,
  mktLotteries,
  mktLotteryDraws,
  mktLotteryPrizes,
  mktMemberCoupons,
  mktNewMemberRules,
  mktReferralRules,
  mktReferrals,
  products,
  stores,
  tenants,
} from '../db/schema';
import { express, fail, num, postFlow, round2, tenant, wrap } from './common';

export const marketingRouter = express.Router();
marketingRouter.use(requireAuth);

/* ---------------- 小帮手 ---------------- */
const s = (v: any): string => (v == null ? '' : String(v).trim());
const idOrNull = (v: any): string | null => (v == null || v === '' ? null : String(v));
const reqId = (v: any, label: string): string => {
  const id = idOrNull(v);
  if (!id) fail(`${label}不能为空`);
  return id as string;
};
const yuan = (v: any): number => round2(num(v));
const iso = (v: any): string | null => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const pad2 = (n: number) => String(n).padStart(2, '0');
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
/**
 * 积分流水（与 routes.ts 的 writePointsFlow 同口径）：凡改 members.points 必须同事务补写
 * member_points_flows，否则会员积分明细查不到变动。delta/balanceAfter 均 Math.trunc 取整。
 */
async function writePointsFlowLocal(
  q: any,
  tenantId: string,
  memberId: string,
  delta: number,
  balanceAfter: number,
  source: string,
  note: string,
): Promise<void> {
  const d = Math.trunc(delta);
  if (!d) return;
  await q.insert(memberPointsFlows).values({
    tenantId,
    memberId,
    delta: d,
    balanceAfter: Math.trunc(balanceAfter),
    source,
    note,
  });
}

function orderNo(prefix: string): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  return `${prefix}${ymd}-${String(Math.floor(100000 + Math.random() * 900000))}`;
}

async function mustStore(q: any, storeId: string, tid: string) {
  const rows = await q
    .select()
    .from(stores)
    .where(and(eq(stores.id, storeId), eq(stores.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('门店不存在或不属于当前商户', 403);
  return rows[0];
}

export function couponInValidity(coupon: any, today: string): boolean {
  if (!today) return true;
  if (coupon.validFrom && today < coupon.validFrom) return false;
  if (coupon.validTo && today > coupon.validTo) return false;
  return true;
}

/** 券的指定商品 id 集合（第十六批多选）：优先 productIds（JSON 数组字符串），回退旧 productId 单选。 */
export function couponProductIds(coupon: any): string[] {
  const raw = coupon?.productIds;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        const out = arr.map((x) => String(x)).filter(Boolean);
        if (out.length) return out;
      }
    } catch { /* 落到单选回退 */ }
  }
  if (Array.isArray(raw) && raw.length) return raw.map((x: any) => String(x)).filter(Boolean);
  return coupon?.productId ? [String(coupon.productId)] : [];
}

/**
 * 会员券的生效限制（第十六批快照口径）：发放时已把模板限制快照到会员券，
 * 改模板不影响已发券；快照为空（存量券）时回退模板现值。
 * 返回一个只替换了限制字段（scope/productId/productIds/category/brand）的券对象，
 * 面额/门槛/有效期等仍取模板现值。
 */
export function couponWithMemberRestriction(memberCoupon: any, coupon: any): any {
  if (!memberCoupon || !memberCoupon.scopeSnap) return coupon;
  return {
    ...coupon,
    scope: memberCoupon.scopeSnap,
    productIds: memberCoupon.productIdsSnap ?? '',
    productId: null,
    category: memberCoupon.categorySnap ?? '',
    brand: memberCoupon.brandSnap ?? '',
  };
}

/**
 * 发一张券到会员账户（指定发放/按等级/领券中心/新人礼/推荐/抽奖/买即赠共用）：
 * 校验券启用、总量与每人限领；不满足返回 false（不抛错，由调用方计 skipped）。
 */
export async function grantCouponToMember(
  q: any,
  tenantId: string,
  coupon: any,
  memberId: string,
  source: string,
  sourceLabel: string,
  grantOrderId: string | null = null,
  grantedBy = '',
): Promise<boolean> {
  if (!coupon.active) return false;
  const held = await q
    .select({ id: mktMemberCoupons.id })
    .from(mktMemberCoupons)
    .where(and(eq(mktMemberCoupons.tenantId, tenantId), eq(mktMemberCoupons.couponId, coupon.id)));
  if (num(coupon.totalQty) > 0 && held.length >= num(coupon.totalQty)) return false;
  if (num(coupon.perMemberLimit) > 0) {
    const mine = await q
      .select({ id: mktMemberCoupons.id })
      .from(mktMemberCoupons)
      .where(
        and(
          eq(mktMemberCoupons.tenantId, tenantId),
          eq(mktMemberCoupons.couponId, coupon.id),
          eq(mktMemberCoupons.memberId, memberId),
        ),
      );
    if (mine.length >= num(coupon.perMemberLimit)) return false;
  }
  await q.insert(mktMemberCoupons).values({
    tenantId,
    couponId: coupon.id,
    memberId,
    source,
    sourceLabel,
    grantOrderId,
    grantedBy,
    // 使用产品限制快照（第十六批）：发放这一刻的模板限制，之后改模板不影响这张已发券
    scopeSnap: coupon.scope ?? 'all',
    productIdsSnap: typeof coupon.productIds === 'string' ? coupon.productIds : '',
    categorySnap: coupon.category ?? '',
    brandSnap: coupon.brand ?? '',
  });
  return true;
}

async function requireCoupon(q: any, tid: string, couponId: string) {
  const rows = await q
    .select()
    .from(mktCoupons)
    .where(and(eq(mktCoupons.id, couponId), eq(mktCoupons.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('优惠券不存在', 404);
  return rows[0];
}

async function requireMember(q: any, tid: string, memberId: string) {
  const rows = await q
    .select()
    .from(members)
    .where(and(eq(members.id, memberId), eq(members.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('会员不存在', 404);
  return rows[0];
}

/** 券对一单的适用金额基数：全场=整单小计；指定商品（多选）/指定品类/指定品牌=对应行金额。 */
export function calcCouponDiscountYuan(
  coupon: any,
  items: { productId: string; category: string; brand?: string; qty: number; priceYuan: number }[],
): number {
  let base = 0;
  if (coupon.scope === 'product') {
    const ids = new Set(couponProductIds(coupon));
    base = items.filter((i) => ids.has(i.productId)).reduce((a, i) => a + i.priceYuan * i.qty, 0);
  } else if (coupon.scope === 'category') {
    base = items.filter((i) => i.category === coupon.category).reduce((a, i) => a + i.priceYuan * i.qty, 0);
  } else if (coupon.scope === 'brand') {
    base = items.filter((i) => (i.brand ?? '') === (coupon.brand ?? '')).reduce((a, i) => a + i.priceYuan * i.qty, 0);
  } else {
    base = items.reduce((a, i) => a + i.priceYuan * i.qty, 0);
  }
  base = round2(base);
  if (base <= 0) return 0;
  if (coupon.kind === 'discount') {
    const pay = round2((base * num(coupon.rateBp)) / 10000);
    return round2(Math.max(0, base - pay));
  }
  return round2(Math.min(num(coupon.valueAmount), base));
}

/**
 * checkout 用：校验一张会员持券是否可核销（归属/状态/券启用/有效期），返回持券与券配置。
 * 门槛与适用范围由 checkout 用 calcCouponDiscountYuan + base 计算后校验（见 ENDPOINTS 文档）。
 */
export async function validateMemberCouponForCheckout(
  q: any,
  tenantId: string,
  memberCouponId: string,
  memberId: string,
  today: string,
): Promise<{ memberCoupon: any; coupon: any }> {
  const mcRows = await q
    .select()
    .from(mktMemberCoupons)
    .where(and(eq(mktMemberCoupons.id, memberCouponId), eq(mktMemberCoupons.tenantId, tenantId)))
    .limit(1);
  const memberCoupon = mcRows[0];
  if (!memberCoupon) fail('这张优惠券不存在', 404);
  if (memberCoupon.memberId !== memberId) fail('这张优惠券不属于当前会员');
  if (memberCoupon.status === 'used') fail('这张优惠券已经用过了');
  if (memberCoupon.status === 'disabled') fail('这张优惠券已停用，不能使用');
  const coupon = await requireCoupon(q, tenantId, memberCoupon.couponId);
  if (!coupon.active) fail('这张优惠券已停用，不能使用');
  if (!couponInValidity(coupon, today)) fail('这张优惠券不在有效期内');
  // 限制字段以会员券快照为准（第十六批）：改模板不影响已发券；存量券无快照时即模板现值
  return { memberCoupon, coupon: couponWithMemberRestriction(memberCoupon, coupon) };
}

/** checkout 用：把一张会员持券标记为已核销（供 checkout 结算成功后调用）。 */
export async function markMemberCouponUsed(q: any, memberCouponId: string, orderId: string): Promise<void> {
  await q
    .update(mktMemberCoupons)
    .set({ status: 'used', usedOrderId: orderId, usedAt: Date.now() })
    .where(eq(mktMemberCoupons.id, memberCouponId));
}

/**
 * checkout 用：查一批商品当前生效的抢购价。
 * 返回 [{ productId, flashId, flashPriceYuan, remainingQty }]（无生效活动则不含该商品）。
 */
export async function getActiveFlashForProducts(
  q: any,
  tenantId: string,
  productIds: string[],
  nowMs: number,
  memberId: string | null = null,
): Promise<{ productId: string; flashId: string; flashPriceYuan: number; remainingQty: number; allowPoints: boolean }[]> {
  if (!productIds.length) return [];
  const rows = await q
    .select()
    .from(mktFlashSales)
    .where(
      and(
        eq(mktFlashSales.tenantId, tenantId),
        eq(mktFlashSales.active, true),
        inArray(mktFlashSales.productId, productIds),
      ),
    );
  const out: { productId: string; flashId: string; flashPriceYuan: number; remainingQty: number; allowPoints: boolean }[] = [];
  for (const f of rows) {
    if (nowMs < num(f.startAt) || nowMs >= num(f.endAt)) continue;
    let remain = num(f.totalQty) > 0 ? Math.max(0, num(f.totalQty) - num(f.soldQty)) : Number.MAX_SAFE_INTEGER;
    if (num(f.perMemberLimit) > 0 && memberId) {
      const recs = await q
        .select()
        .from(mktFlashRecords)
        .where(
          and(
            eq(mktFlashRecords.tenantId, tenantId),
            eq(mktFlashRecords.flashId, f.id),
            eq(mktFlashRecords.memberId, memberId),
          ),
        );
      const bought = recs.reduce((a: number, r: any) => a + num(r.qty), 0);
      remain = Math.min(remain, Math.max(0, num(f.perMemberLimit) - bought));
    }
    if (remain <= 0) continue;
    out.push({
      productId: f.productId,
      flashId: f.id,
      flashPriceYuan: num(f.flashPrice),
      // 是否允许积分抵扣（第三十批）：默认否，结账据此把抢购行金额剔出积分抵扣基数
      allowPoints: !!f.allowPoints,
      // totalQty=0 为不限量：返回一个极大值供 checkout 按 min(剩余额度, 购买数) 结算；
      // 列表接口展示时再把极大值还原为 0（见 get-flash-for-products）。
      remainingQty: remain,
    });
  }
  return out;
}

/** checkout 用：抢购成交记一笔（soldQty 累加 + 成交记录，供每人限购与作废回滚）。 */
export async function recordFlashSale(
  q: any,
  tenantId: string,
  flashId: string,
  orderId: string,
  memberId: string | null,
  qty: number,
): Promise<void> {
  const rows = await q.select().from(mktFlashSales).where(eq(mktFlashSales.id, flashId)).limit(1);
  if (!rows.length) return;
  await q
    .update(mktFlashSales)
    .set({ soldQty: num(rows[0].soldQty) + qty })
    .where(eq(mktFlashSales.id, flashId));
  await q.insert(mktFlashRecords).values({ tenantId, flashId, orderId, memberId, qty });
}

/**
 * checkout 用：结算成功后按买即赠券规则自动发券（仅会员单）。
 * items 为结算后的商品行 [{ productId }]，orderTotalYuan 为结算前商品小计。
 * 返回实际发放的券名列表。
 */
export async function applyGiftRulesForOrder(
  q: any,
  tenantId: string,
  orderId: string,
  memberId: string,
  orderTotalYuan: number,
  items: { productId: string }[],
): Promise<string[]> {
  const rules = await q
    .select()
    .from(mktGiftRules)
    .where(and(eq(mktGiftRules.tenantId, tenantId), eq(mktGiftRules.active, true)));
  const granted: string[] = [];
  for (const rule of rules) {
    let hit = false;
    if (rule.triggerType === 'product') {
      hit = items.some((i) => i.productId === rule.productId);
    } else {
      hit = orderTotalYuan >= num(rule.thresholdAmount);
    }
    if (!hit) continue;
    const coupon = await q
      .select()
      .from(mktCoupons)
      .where(and(eq(mktCoupons.id, rule.couponId), eq(mktCoupons.tenantId, tenantId)))
      .limit(1);
    if (!coupon.length) continue;
    for (let i = 0; i < num(rule.giftQty); i++) {
      if (await grantCouponToMember(q, tenantId, coupon[0], memberId, 'gift', rule.name, orderId)) {
        granted.push(coupon[0].name);
      }
    }
  }
  return granted;
}

/**
 * checkout 用：订金预订单提货抵扣——预订单置已提货并关联销售单，订金台账置已抵扣。
 * 返回抵扣的订金金额（元）。预订单不是待提货状态时抛错。
 */
export async function applyBookingPickup(
  q: any,
  tenantId: string,
  bookingId: string,
  orderId: string,
): Promise<number> {
  const rows = await q
    .select()
    .from(mktBookings)
    .where(and(eq(mktBookings.id, bookingId), eq(mktBookings.tenantId, tenantId)))
    .limit(1);
  const booking = rows[0];
  if (!booking) fail('订金预订单不存在', 404);
  if (booking.status !== 'booked') fail('这张预订单已经提货或退款了');
  await q
    .update(mktBookings)
    .set({ status: 'picked', orderId })
    .where(eq(mktBookings.id, booking.id));
  if (booking.depositId) {
    await q.update(finDeposits).set({ status: 'applied' }).where(eq(finDeposits.id, booking.depositId));
  }
  return num(booking.depositAmount);
}

/**
 * 会员注册用：新人礼规则 +（有推荐人时）好朋友计划，双方奖励与推荐记录一并落地。
 * 由统筹在 routes.ts 的 saveMember（新建会员）成功后调用。返回给新会员的奖励说明。
 */
export async function applyNewMemberRewards(
  q: any,
  tenantId: string,
  newMemberId: string,
  referrerMemberId: string | null = null,
): Promise<string[]> {
  const notes: string[] = [];
  const newRows = await q.select().from(members).where(eq(members.id, newMemberId)).limit(1);
  const newMember = newRows[0];
  if (!newMember) return notes;
  const newRules = await q
    .select()
    .from(mktNewMemberRules)
    .where(and(eq(mktNewMemberRules.tenantId, tenantId), eq(mktNewMemberRules.active, true)));
  for (const rule of newRules) {
    if (rule.rewardType === 'coupon' && rule.couponId) {
      const coupon = await q
        .select()
        .from(mktCoupons)
        .where(and(eq(mktCoupons.id, rule.couponId), eq(mktCoupons.tenantId, tenantId)))
        .limit(1);
      if (coupon.length) {
        let got = 0;
        for (let i = 0; i < num(rule.couponQty); i++) {
          if (await grantCouponToMember(q, tenantId, coupon[0], newMember.id, 'newmember', rule.name)) got++;
        }
        if (got > 0) notes.push(`新人礼「${rule.name}」：${coupon[0].name} ×${got}`);
      }
    } else if (rule.rewardType === 'points' && num(rule.points) > 0) {
      const cur = await q.select().from(members).where(eq(members.id, newMember.id)).limit(1);
      if (cur.length) {
        const delta = Math.trunc(num(rule.points));
        const balanceAfter = num(cur[0].points) + delta;
        await q
          .update(members)
          .set({ points: balanceAfter })
          .where(eq(members.id, newMember.id));
        await writePointsFlowLocal(q, tenantId, newMember.id, delta, balanceAfter, '新人礼', `新人礼「${rule.name}」：积分 +${delta}`);
        notes.push(`新人礼「${rule.name}」：积分 +${num(rule.points)}`);
      }
    }
  }
  if (referrerMemberId && referrerMemberId !== newMember.id) {
    const refRows = await q.select().from(members).where(eq(members.id, referrerMemberId)).limit(1);
    const referrer = refRows[0];
    if (referrer) {
      const refRules = await q
        .select()
        .from(mktReferralRules)
        .where(and(eq(mktReferralRules.tenantId, tenantId), eq(mktReferralRules.active, true)));
      let refLabel = '';
      let newLabel = '';
      for (const rule of refRules) {
        if (rule.referrerRewardType === 'coupon' && rule.referrerCouponId) {
          const c = await q
            .select()
            .from(mktCoupons)
            .where(and(eq(mktCoupons.id, rule.referrerCouponId), eq(mktCoupons.tenantId, tenantId)))
            .limit(1);
          if (
            c.length &&
            (await grantCouponToMember(q, tenantId, c[0], referrer.id, 'referral', `推荐 ${newMember.name} 注册`))
          ) {
            refLabel = refLabel ? `${refLabel}；${c[0].name}` : c[0].name;
          }
        } else if (rule.referrerRewardType === 'points' && num(rule.referrerPoints) > 0) {
          const cur = await q.select().from(members).where(eq(members.id, referrer.id)).limit(1);
          if (cur.length) {
            const delta = Math.trunc(num(rule.referrerPoints));
            const balanceAfter = num(cur[0].points) + delta;
            await q
              .update(members)
              .set({ points: balanceAfter })
              .where(eq(members.id, referrer.id));
            await writePointsFlowLocal(q, tenantId, referrer.id, delta, balanceAfter, '推荐奖励', `推荐奖励（推荐人）「${rule.name}」：推荐 ${newMember.name} 注册，积分 +${delta}`);
            refLabel = refLabel ? `${refLabel}；积分 +${num(rule.referrerPoints)}` : `积分 +${num(rule.referrerPoints)}`;
          }
        }
        if (rule.newRewardType === 'coupon' && rule.newCouponId) {
          const c = await q
            .select()
            .from(mktCoupons)
            .where(and(eq(mktCoupons.id, rule.newCouponId), eq(mktCoupons.tenantId, tenantId)))
            .limit(1);
          if (
            c.length &&
            (await grantCouponToMember(q, tenantId, c[0], newMember.id, 'referral', `由 ${referrer.name} 推荐注册`))
          ) {
            newLabel = newLabel ? `${newLabel}；${c[0].name}` : c[0].name;
          }
        } else if (rule.newRewardType === 'points' && num(rule.newPoints) > 0) {
          const cur = await q.select().from(members).where(eq(members.id, newMember.id)).limit(1);
          if (cur.length) {
            const delta = Math.trunc(num(rule.newPoints));
            const balanceAfter = num(cur[0].points) + delta;
            await q
              .update(members)
              .set({ points: balanceAfter })
              .where(eq(members.id, newMember.id));
            await writePointsFlowLocal(q, tenantId, newMember.id, delta, balanceAfter, '推荐奖励', `推荐奖励（被推荐人）「${rule.name}」：由 ${referrer.name} 推荐注册，积分 +${delta}`);
            newLabel = newLabel ? `${newLabel}；积分 +${num(rule.newPoints)}` : `积分 +${num(rule.newPoints)}`;
          }
        }
      }
      await q.insert(mktReferrals).values({
        tenantId,
        referrerMemberId: referrer.id,
        newMemberId: newMember.id,
        referrerRewardLabel: refLabel,
        newRewardLabel: newLabel,
      });
      if (newLabel) notes.push(`推荐奖励：${newLabel}`);
    }
  }
  return notes;
}

function couponOut(c: any, issued = 0, used = 0) {
  return {
    id: c.id,
    name: c.name,
    ruleCode: c.ruleCode,
    kind: c.kind,
    valueYuan: num(c.valueAmount),
    rateBp: num(c.rateBp),
    thresholdYuan: num(c.thresholdAmount),
    scope: c.scope,
    productId: c.productId,
    productIds: couponProductIds(c),
    brand: c.brand ?? '',
    category: c.category,
    totalQty: num(c.totalQty),
    perMemberLimit: num(c.perMemberLimit),
    validFrom: c.validFrom,
    validTo: c.validTo,
    claimable: !!c.claimable,
    active: !!c.active,
    issuedCount: issued,
    usedCount: used,
    createdAt: iso(c.createdAt),
  };
}

/* ---------------- 优惠券配置 ---------------- */
marketingRouter.get(
  '/list-coupons',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(mktCoupons)
      .where(eq(mktCoupons.tenantId, tid))
      .orderBy(desc(mktCoupons.createdAt));
    const held = rows.length
      ? await db
          .select()
          .from(mktMemberCoupons)
          .where(
            and(eq(mktMemberCoupons.tenantId, tid), inArray(mktMemberCoupons.couponId, rows.map((r: any) => r.id))),
          )
      : [];
    return res.json({
      coupons: rows.map((c: any) => {
        const mine = held.filter((h: any) => h.couponId === c.id);
        return couponOut(c, mine.length, mine.filter((h: any) => h.status === 'used').length);
      }),
    });
  }),
);

marketingRouter.post(
  '/save-coupon',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    if (!name) fail('请填写优惠券名称');
    const kind = s(b.kind) || 'full';
    if (!['full', 'cash', 'discount'].includes(kind)) fail('券类型只能是 full / cash / discount');
    const scope = s(b.scope) || 'all';
    if (!['all', 'product', 'category', 'brand'].includes(scope)) fail('适用范围只能是 all / product / category / brand');
    // 指定商品：多选（第十六批）。兼容旧入参 productId 单选。
    const toIdList = (v: any): string[] =>
      Array.isArray(v) ? [...new Set<string>(v.map((x: any) => String(x)).filter((x: string) => !!x))] : [];
    let productIdList: string[] = toIdList(b.productIds).length ? toIdList(b.productIds) : toIdList(b.product_ids);
    const legacyProductId = idOrNull(b.productId);
    if (scope === 'product') {
      if (!productIdList.length && legacyProductId) productIdList = [legacyProductId];
      if (!productIdList.length) fail('指定商品范围时请选择至少一个商品');
    }
    if (scope === 'category' && !s(b.category)) fail('指定品类范围时请填写品类');
    if (scope === 'brand' && !s(b.brand)) fail('指定品牌范围时请填写品牌');
    const productId = scope === 'product' ? (productIdList[0] ?? null) : legacyProductId;
    for (const pid of productIdList) {
      const p = await db
        .select()
        .from(products)
        .where(and(eq(products.id, pid), eq(products.tenantId, tid)))
        .limit(1);
      if (!p.length) fail('适用商品不存在', 404);
    }
    const rateBp = Math.floor(num(b.rateBp) || 9000);
    if (rateBp < 1 || rateBp > 9999) fail('折扣率要在 1~9999（万分比）之间');
    // 模板保存校验（新建/更新同样适用）：现金券面额必须大于 0（折扣券面额为 0、走 rateBp，上面已校验）、有效期起止不能倒置
    if (kind !== 'discount' && yuan(b.valueYuan) <= 0) fail('优惠券面额必须大于 0');
    const validFromIn = s(b.validFrom);
    const validToIn = s(b.validTo);
    if (validFromIn && validToIn && validFromIn > validToIn) fail('有效期开始日期不能晚于结束日期');
    const totalQtyIn = Math.max(0, Math.floor(num(b.totalQty)));
    const editId = idOrNull(b.id);
    if (editId && totalQtyIn > 0) {
      // 更新已有模板：发行总量不得小于已发放数（totalQty=0 为不限量，不受此限）
      const issuedRows = await db
        .select({ id: mktMemberCoupons.id })
        .from(mktMemberCoupons)
        .where(and(eq(mktMemberCoupons.tenantId, tid), eq(mktMemberCoupons.couponId, editId)));
      if (totalQtyIn < issuedRows.length) {
        fail(`发行总量不能小于已发放数量（已发放 ${issuedRows.length} 张），请调大总量后再保存`);
      }
    }
    const values = {
      tenantId: tid,
      name,
      kind,
      valueAmount: yuan(b.valueYuan).toFixed(2),
      rateBp,
      thresholdAmount: yuan(b.thresholdYuan).toFixed(2),
      scope,
      productId,
      productIds: scope === 'product' ? JSON.stringify(productIdList) : '',
      brand: scope === 'brand' ? s(b.brand) : '',
      category: s(b.category),
      totalQty: Math.max(0, Math.floor(num(b.totalQty))),
      perMemberLimit: Math.max(0, Math.floor(num(b.perMemberLimit))),
      validFrom: s(b.validFrom),
      validTo: s(b.validTo),
      claimable: !!b.claimable,
    };
    const id = idOrNull(b.id);
    let row: any;
    if (id) {
      const [u] = await db
        .update(mktCoupons)
        .set(values)
        .where(and(eq(mktCoupons.id, id), eq(mktCoupons.tenantId, tid)))
        .returning();
      if (!u) fail('优惠券不存在', 404);
      row = u;
    } else {
      const d = new Date();
      // 秒级时间戳 + 4 位随机后缀，防同秒新建两张券 ruleCode 碰撞
      const randSuffix = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0');
      const ruleCode = `${String(d.getFullYear()).slice(2)}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}${randSuffix}`;
      const [ins] = await db.insert(mktCoupons).values({ ...values, ruleCode }).returning();
      row = ins;
    }
    return res.json({ coupon: couponOut(row) });
  }),
);

marketingRouter.post(
  '/set-coupon-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '优惠券 id');
    const [u] = await db
      .update(mktCoupons)
      .set({ active: !!b.active })
      .where(and(eq(mktCoupons.id, id), eq(mktCoupons.tenantId, tid)))
      .returning();
    if (!u) fail('优惠券不存在', 404);
    return res.json({ ok: true });
  }),
);

/* ---------------- 优惠券发放与领券 ---------------- */
marketingRouter.post(
  '/issue-coupons',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const couponId = reqId(b.couponId, '优惠券 id');
    const memberIds = Array.isArray(b.memberIds) ? b.memberIds.map((x: any) => String(x)) : [];
    if (!memberIds.length) fail('请选择要发放的会员');
    const coupon = await requireCoupon(db, tid, couponId);
    if (!coupon.active) fail('这张优惠券已停用，不能发放');
    const grantedBy = (req as any).user?.username ?? '';
    let issued = 0;
    let skipped = 0;
    await db.transaction(async (tx) => {
      for (const mid of memberIds) {
        const m = await tx
          .select()
          .from(members)
          .where(and(eq(members.id, mid), eq(members.tenantId, tid)))
          .limit(1);
        if (!m.length) {
          skipped++;
          continue;
        }
        if (await grantCouponToMember(tx, tid, coupon, mid, 'manual', '', null, grantedBy)) issued++;
        else skipped++;
      }
    });
    return res.json({ issued, skipped });
  }),
);

marketingRouter.post(
  '/issue-coupons-by-level',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const couponId = reqId(b.couponId, '优惠券 id');
    const level = s(b.level);
    if (!level) fail('请填写会员等级');
    const coupon = await requireCoupon(db, tid, couponId);
    if (!coupon.active) fail('这张优惠券已停用，不能发放');
    const grantedBy = (req as any).user?.username ?? '';
    const targets = await db
      .select()
      .from(members)
      .where(and(eq(members.tenantId, tid), eq(members.tier, level)));
    let issued = 0;
    let skipped = 0;
    await db.transaction(async (tx) => {
      for (const m of targets) {
        if (await grantCouponToMember(tx, tid, coupon, m.id, 'level', level, null, grantedBy)) issued++;
        else skipped++;
      }
    });
    return res.json({ issued, skipped, memberCount: targets.length });
  }),
);

marketingRouter.get(
  '/list-member-coupons',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const today = s(q.today) || localToday();
    const conds: any[] = [eq(mktMemberCoupons.tenantId, tid)];
    if (q.memberId) conds.push(eq(mktMemberCoupons.memberId, String(q.memberId)));
    if (s(q.source) && s(q.source) !== 'all') conds.push(eq(mktMemberCoupons.source, s(q.source)));
    if (s(q.state) === 'enabled') conds.push(or(eq(mktMemberCoupons.status, 'unused'), eq(mktMemberCoupons.status, 'used')));
    if (s(q.state) === 'disabled') conds.push(eq(mktMemberCoupons.status, 'disabled'));
    const fromMs = num(q.fromMs);
    const toMs = num(q.toMs);
    if (fromMs > 0) conds.push(gte(mktMemberCoupons.createdAt, new Date(fromMs)));
    if (toMs > 0) conds.push(lte(mktMemberCoupons.createdAt, new Date(toMs)));
    const limit = Math.min(1000, Math.max(1, Math.floor(num(q.limit) || 200)));
    const rows = await db
      .select()
      .from(mktMemberCoupons)
      .where(and(...conds))
      .orderBy(desc(mktMemberCoupons.createdAt))
      .limit(limit);
    const couponIds = [...new Set(rows.map((r: any) => r.couponId))];
    const memberIds = [...new Set(rows.map((r: any) => r.memberId))];
    const coupons = couponIds.length
      ? await db.select().from(mktCoupons).where(inArray(mktCoupons.id, couponIds))
      : [];
    const mems = memberIds.length
      ? await db.select().from(members).where(inArray(members.id, memberIds))
      : [];
    const couponMap = new Map(coupons.map((c: any) => [c.id, c]));
    const memberMap = new Map(mems.map((m: any) => [m.id, m]));
    const prodIds = [
      ...new Set(
        rows.flatMap((r: any) => {
          const c = couponMap.get(r.couponId);
          return c ? couponProductIds(couponWithMemberRestriction(r, c)) : [];
        }),
      ),
    ];
    const prods = prodIds.length
      ? await db.select().from(products).where(inArray(products.id, prodIds))
      : [];
    const productMap = new Map(prods.map((p: any) => [p.id, p.name]));
    const effectiveStatus = (r: any, c: any): string => {
      if (r.status === 'used') return 'used';
      if (r.status === 'disabled') return 'disabled';
      if (c && c.validFrom && today < c.validFrom) return 'pending';
      if (c && c.validTo && today > c.validTo) return 'expired';
      return 'unused';
    };
    let out = rows.map((r: any) => {
      const c = couponMap.get(r.couponId);
      const m = memberMap.get(r.memberId);
      // 限制字段以会员券快照为准（第十六批），与结账校验同一口径
      const eff = c ? couponWithMemberRestriction(r, c) : null;
      const effProductIds = eff ? couponProductIds(eff) : [];
      return {
        id: r.id,
        couponId: r.couponId,
        couponName: c?.name ?? '',
        ruleCode: c?.ruleCode ?? '',
        kind: c?.kind ?? '',
        valueYuan: num(c?.valueAmount),
        rateBp: num(c?.rateBp),
        thresholdYuan: num(c?.thresholdAmount),
        scope: eff?.scope ?? '',
        productId: effProductIds[0] ?? null,
        productIds: effProductIds,
        productName: effProductIds.length ? productMap.get(effProductIds[0]) ?? '' : '',
        productNames: effProductIds.map((pid) => productMap.get(pid) ?? '').filter(Boolean),
        brand: eff?.brand ?? '',
        category: eff?.category ?? '',
        validFrom: c?.validFrom ?? '',
        validTo: c?.validTo ?? '',
        memberId: r.memberId,
        memberName: m?.name ?? '',
        memberPhone: m?.phone ?? '',
        memberTier: m?.tier ?? '',
        status: r.status,
        effectiveStatus: effectiveStatus(r, c),
        source: r.source,
        sourceLabel: r.sourceLabel,
        grantedBy: r.grantedBy,
        usedOrderId: r.usedOrderId,
        grantOrderId: r.grantOrderId,
        usedAt: r.usedAt ? Number(r.usedAt) : null,
        disabledAt: r.disabledAt ? Number(r.disabledAt) : null,
        disabledBy: r.disabledBy,
        createdAt: iso(r.createdAt),
      };
    });
    if (s(q.couponName)) out = out.filter((o) => o.couponName.includes(s(q.couponName)));
    if (s(q.productName)) out = out.filter((o) => o.productName.includes(s(q.productName)));
    if (s(q.kind) && s(q.kind) !== 'all') out = out.filter((o) => o.kind === s(q.kind));
    if (s(q.status) && s(q.status) !== 'all') out = out.filter((o) => o.effectiveStatus === s(q.status));
    if (s(q.useStatus) && s(q.useStatus) !== 'all') {
      out = out.filter((o) => o.effectiveStatus === s(q.useStatus));
    }
    const totalValueYuan = round2(out.reduce((a, o) => a + (o.kind === 'discount' ? 0 : num(o.valueYuan)), 0));
    return res.json({ coupons: out, totalCount: out.length, totalValueYuan });
  }),
);

marketingRouter.post(
  '/disable-member-coupons',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const ids = Array.isArray((req.body || {}).ids) ? (req.body as any).ids.map((x: any) => String(x)) : [];
    if (!ids.length) fail('请选择要停用的优惠券');
    const disabledBy = (req as any).user?.username ?? '';
    let disabled = 0;
    let skipped = 0;
    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(mktMemberCoupons)
        .where(and(eq(mktMemberCoupons.tenantId, tid), inArray(mktMemberCoupons.id, ids)));
      for (const r of rows) {
        if (r.status !== 'unused') {
          skipped++;
          continue;
        }
        await tx
          .update(mktMemberCoupons)
          .set({ status: 'disabled', disabledAt: Date.now(), disabledBy })
          .where(eq(mktMemberCoupons.id, r.id));
        disabled++;
      }
      skipped += ids.length - rows.length;
    });
    return res.json({ disabled, skipped });
  }),
);

marketingRouter.get(
  '/list-claimable-coupons',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const today = s(q.today) || localToday();
    const memberId = q.memberId ? String(q.memberId) : null;
    const rows = await db
      .select()
      .from(mktCoupons)
      .where(
        and(eq(mktCoupons.tenantId, tid), eq(mktCoupons.claimable, true), eq(mktCoupons.active, true)),
      )
      .orderBy(desc(mktCoupons.createdAt));
    const list = rows.filter((c: any) => couponInValidity(c, today));
    let claimedMap = new Map<string, number>();
    if (memberId && list.length) {
      const held = await db
        .select()
        .from(mktMemberCoupons)
        .where(
          and(
            eq(mktMemberCoupons.tenantId, tid),
            eq(mktMemberCoupons.memberId, memberId),
            inArray(mktMemberCoupons.couponId, list.map((c: any) => c.id)),
          ),
        );
      for (const h of held) claimedMap.set(h.couponId, (claimedMap.get(h.couponId) ?? 0) + 1);
    }
    return res.json({
      coupons: list.map((c: any) => ({
        ...couponOut(c),
        claimedCount: claimedMap.get(c.id) ?? 0,
      })),
    });
  }),
);

marketingRouter.post(
  '/claim-coupon',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const couponId = reqId(b.couponId, '优惠券 id');
    const memberId = reqId(b.memberId, '会员 id');
    // 有效期一律以服务端日期为准，不吃客户端传入的 today（防改本地日期领过期券）
    const today = localToday();
    await db.transaction(async (tx) => {
      const coupon = await requireCoupon(tx, tid, couponId);
      if (!coupon.active) fail('这张优惠券已停用');
      if (!coupon.claimable) fail('这张优惠券不开放自领');
      if (!couponInValidity(coupon, today)) fail('这张优惠券不在有效期内');
      await requireMember(tx, tid, memberId);
      const ok = await grantCouponToMember(tx, tid, coupon, memberId, 'claim', '领券中心自领');
      if (!ok) fail('券已领完或达到每人限领');
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 限时抢购 ---------------- */
marketingRouter.get(
  '/list-flash-sales',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(mktFlashSales)
      .where(eq(mktFlashSales.tenantId, tid))
      .orderBy(desc(mktFlashSales.createdAt));
    const prodIds = [...new Set(rows.map((r: any) => r.productId))];
    const prods = prodIds.length
      ? await db.select().from(products).where(inArray(products.id, prodIds))
      : [];
    const productMap = new Map(prods.map((p: any) => [p.id, p]));
    const nowMs = Date.now();
    return res.json({
      sales: rows.map((r: any) => {
        const p = productMap.get(r.productId);
        let stage = 'active';
        if (!r.active) stage = 'disabled';
        else if (num(r.totalQty) > 0 && num(r.soldQty) >= num(r.totalQty)) stage = 'sold_out';
        else if (nowMs < num(r.startAt)) stage = 'not_started';
        else if (nowMs >= num(r.endAt)) stage = 'ended';
        return {
          id: r.id,
          productId: r.productId,
          productName: p?.name ?? '',
          spec: p?.spec ?? '',
          origPriceYuan: num(p?.retailPrice),
          flashPriceYuan: num(r.flashPrice),
          startAtMs: Number(r.startAt),
          endAtMs: Number(r.endAt),
          totalQty: num(r.totalQty),
          soldQty: num(r.soldQty),
          remainingQty: num(r.totalQty) > 0 ? Math.max(0, num(r.totalQty) - num(r.soldQty)) : 0,
          perMemberLimit: num(r.perMemberLimit),
          allowPoints: !!r.allowPoints,
          active: !!r.active,
          stage,
          createdAt: iso(r.createdAt),
        };
      }),
    });
  }),
);

marketingRouter.post(
  '/save-flash-sale',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const productId = reqId(b.productId, '商品 id');
    const flashPriceYuan = yuan(b.flashPriceYuan);
    if (flashPriceYuan <= 0) fail('抢购价要大于 0');
    const startAtMs = Math.floor(num(b.startAtMs));
    const endAtMs = Math.floor(num(b.endAtMs));
    if (startAtMs <= 0 || endAtMs <= 0 || endAtMs <= startAtMs) fail('抢购起止时间不正确');
    const p = await db
      .select()
      .from(products)
      .where(and(eq(products.id, productId), eq(products.tenantId, tid)))
      .limit(1);
    if (!p.length) fail('商品不存在', 404);
    const id = idOrNull(b.id);
    // 是否允许积分抵扣（第三十批）：新建默认否（对齐九讯云）；编辑时未传则沿用原值
    let allowPoints = false;
    if (b.allowPoints != null) {
      allowPoints = !!b.allowPoints;
    } else if (id) {
      const cur = await db.select().from(mktFlashSales).where(and(eq(mktFlashSales.id, id), eq(mktFlashSales.tenantId, tid))).limit(1);
      allowPoints = !!cur[0]?.allowPoints;
    }
    const values = {
      tenantId: tid,
      productId,
      flashPrice: flashPriceYuan.toFixed(2),
      startAt: startAtMs,
      endAt: endAtMs,
      totalQty: Math.max(0, Math.floor(num(b.totalQty))),
      perMemberLimit: Math.max(0, Math.floor(num(b.perMemberLimit))),
      allowPoints,
    };
    let row: any;
    if (id) {
      const [u] = await db
        .update(mktFlashSales)
        .set(values)
        .where(and(eq(mktFlashSales.id, id), eq(mktFlashSales.tenantId, tid)))
        .returning();
      if (!u) fail('抢购活动不存在', 404);
      row = u;
    } else {
      const [ins] = await db.insert(mktFlashSales).values(values).returning();
      row = ins;
    }
    return res.json({ id: row.id });
  }),
);

marketingRouter.post(
  '/set-flash-sale-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '抢购活动 id');
    const [u] = await db
      .update(mktFlashSales)
      .set({ active: !!b.active })
      .where(and(eq(mktFlashSales.id, id), eq(mktFlashSales.tenantId, tid)))
      .returning();
    if (!u) fail('抢购活动不存在', 404);
    return res.json({ ok: true });
  }),
);

marketingRouter.get(
  '/get-flash-for-products',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const raw = q.productIds;
    const productIds: string[] = Array.isArray(raw)
      ? raw.map((x: any) => String(x))
      : s(raw)
        ? s(raw)
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : [];
    const memberId = q.memberId ? String(q.memberId) : null;
    if (memberId) await requireMember(db, tid, memberId);
    const flashes = await getActiveFlashForProducts(db, tid, productIds, Date.now(), memberId);
    return res.json({
      flashes: flashes.map((f) => ({
        productId: f.productId,
        flashId: f.flashId,
        flashPriceYuan: f.flashPriceYuan,
        // 不限量活动展示为 0（与 list-flash-sales 口径一致）
        remainingQty: f.remainingQty >= Number.MAX_SAFE_INTEGER ? 0 : f.remainingQty,
      })),
    });
  }),
);

/* ---------------- 买即赠券 ---------------- */
marketingRouter.get(
  '/list-gift-rules',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(mktGiftRules)
      .where(eq(mktGiftRules.tenantId, tid))
      .orderBy(desc(mktGiftRules.createdAt));
    const couponIds = [...new Set(rows.map((r: any) => r.couponId))];
    const coupons = couponIds.length
      ? await db.select().from(mktCoupons).where(inArray(mktCoupons.id, couponIds))
      : [];
    const couponMap = new Map(coupons.map((c: any) => [c.id, c]));
    const prodIds = [...new Set(rows.map((r: any) => r.productId).filter(Boolean))];
    const prods = prodIds.length
      ? await db.select().from(products).where(inArray(products.id, prodIds))
      : [];
    const productMap = new Map(prods.map((p: any) => [p.id, p.name]));
    return res.json({
      rules: rows.map((r: any) => ({
        id: r.id,
        name: r.name,
        triggerType: r.triggerType,
        productId: r.productId,
        productName: r.productId ? productMap.get(r.productId) ?? '' : '',
        thresholdYuan: num(r.thresholdAmount),
        couponId: r.couponId,
        couponName: couponMap.get(r.couponId)?.name ?? '',
        giftQty: num(r.giftQty),
        active: !!r.active,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

marketingRouter.post(
  '/save-gift-rule',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    if (!name) fail('请填写规则名称');
    const triggerType = s(b.triggerType) || 'amount';
    if (triggerType !== 'product' && triggerType !== 'amount') fail('触发类型只能是 product 或 amount');
    const productId = idOrNull(b.productId);
    if (triggerType === 'product' && !productId) fail('买指定商品触发时请填写商品 id');
    const couponId = reqId(b.couponId, '赠送优惠券 id');
    await requireCoupon(db, tid, couponId);
    const giftQty = Math.floor(num(b.giftQty) || 1);
    if (giftQty < 1 || giftQty > 100) fail('赠券数量要在 1~100 之间');
    const values = {
      tenantId: tid,
      name,
      triggerType,
      productId,
      thresholdAmount: yuan(b.thresholdYuan).toFixed(2),
      couponId,
      giftQty,
    };
    const id = idOrNull(b.id);
    let row: any;
    if (id) {
      const [u] = await db
        .update(mktGiftRules)
        .set(values)
        .where(and(eq(mktGiftRules.id, id), eq(mktGiftRules.tenantId, tid)))
        .returning();
      if (!u) fail('规则不存在', 404);
      row = u;
    } else {
      const [ins] = await db.insert(mktGiftRules).values(values).returning();
      row = ins;
    }
    return res.json({ rule: { id: row.id, name: row.name, triggerType: row.triggerType, productId: row.productId, thresholdYuan: num(row.thresholdAmount), couponId: row.couponId, giftQty: num(row.giftQty), active: !!row.active } });
  }),
);

marketingRouter.post(
  '/set-gift-rule-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '规则 id');
    const [u] = await db
      .update(mktGiftRules)
      .set({ active: !!b.active })
      .where(and(eq(mktGiftRules.id, id), eq(mktGiftRules.tenantId, tid)))
      .returning();
    if (!u) fail('规则不存在', 404);
    return res.json({ ok: true });
  }),
);

/* ---------------- 订金预订 ---------------- */
marketingRouter.get(
  '/list-bookings',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const conds: any[] = [eq(mktBookings.tenantId, tid)];
    if (q.storeId && String(q.storeId) !== 'all') conds.push(eq(mktBookings.storeId, String(q.storeId)));
    if (s(q.status) && s(q.status) !== 'all') conds.push(eq(mktBookings.status, s(q.status)));
    if (q.memberId) conds.push(eq(mktBookings.memberId, String(q.memberId)));
    const limit = Math.min(500, Math.max(1, Math.floor(num(q.limit) || 200)));
    const rows = await db
      .select()
      .from(mktBookings)
      .where(and(...conds))
      .orderBy(desc(mktBookings.createdAt))
      .limit(limit);
    const heldYuan = round2(
      rows.filter((r: any) => r.status === 'booked').reduce((a: number, r: any) => a + num(r.depositAmount), 0),
    );
    const heldCount = rows.filter((r: any) => r.status === 'booked').length;
    const pickedYuan = round2(
      rows.filter((r: any) => r.status === 'picked').reduce((a: number, r: any) => a + num(r.depositAmount), 0),
    );
    const refundedYuan = round2(
      rows.filter((r: any) => r.status === 'refunded').reduce((a: number, r: any) => a + num(r.depositAmount), 0),
    );
    return res.json({
      bookings: rows.map((r: any) => ({
        id: r.id,
        storeId: r.storeId,
        bookingNo: r.bookingNo,
        memberId: r.memberId,
        customerName: r.customerName,
        phone: r.phone,
        productId: r.productId,
        productName: r.productName,
        qty: num(r.qty),
        unitPriceYuan: num(r.unitPrice),
        totalYuan: round2(num(r.unitPrice) * num(r.qty)),
        depositYuan: num(r.depositAmount),
        depositId: r.depositId,
        accountId: r.accountId,
        status: r.status,
        orderId: r.orderId,
        note: r.note,
        createdAt: iso(r.createdAt),
      })),
      heldYuan,
      heldCount,
      pickedYuan,
      refundedYuan,
    });
  }),
);

marketingRouter.post(
  '/create-booking',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const storeId = reqId(b.storeId, '门店 id');
    const productId = reqId(b.productId, '商品 id');
    const qty = Math.floor(num(b.qty) || 1);
    if (qty < 1) fail('预订数量要大于 0');
    const unitPriceYuan = yuan(b.unitPriceYuan);
    const depositYuan = yuan(b.depositYuan);
    if (depositYuan < 0) fail('订金不能小于 0');
    if (depositYuan > round2(unitPriceYuan * qty)) fail('订金不能大于预订商品总价');
    const memberId = idOrNull(b.memberId);
    const accountId = idOrNull(b.accountId);
    const created = await db.transaction(async (tx) => {
      await mustStore(tx, storeId, tid);
      const p = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.tenantId, tid)))
        .limit(1);
      if (!p.length) fail('商品不存在', 404);
      if (memberId) await requireMember(tx, tid, memberId);
      const customerName = s(b.customerName);
      const phone = s(b.phone);
      const bookingNo = orderNo('YD');
      // 订金同步登记财务订金台账
      const [dep] = await tx
        .insert(finDeposits)
        .values({
          tenantId: tid,
          storeId,
          customerName,
          phone,
          amount: depositYuan.toFixed(2),
          accountId,
          status: 'held',
          note: `订金预订 ${bookingNo} · ${p[0].name}`,
        })
        .returning();
      if (!dep) fail('登记订金台账失败，请重试');
      const [bk] = await tx
        .insert(mktBookings)
        .values({
          tenantId: tid,
          storeId,
          bookingNo,
          memberId,
          customerName,
          phone,
          productId,
          productName: `${p[0].name}${p[0].spec ? ` ${p[0].spec}` : ''}`,
          qty,
          unitPrice: unitPriceYuan.toFixed(2),
          depositAmount: depositYuan.toFixed(2),
          depositId: dep.id,
          accountId,
          status: 'booked',
          note: s(b.note),
        })
        .returning();
      if (!bk) fail('创建预订单失败，请重试');
      if (depositYuan > 0) {
        await postFlow(tx, {
          tenantId: tid,
          storeId,
          accountId,
          direction: 'in',
          amount: depositYuan,
          category: '订金',
          sourceType: 'booking',
          sourceId: bk.id,
          remark: `订金预订 ${bookingNo}`,
        });
      }
      return bk;
    });
    return res.json({ bookingId: created.id, bookingNo: created.bookingNo });
  }),
);

marketingRouter.post(
  '/refund-booking',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const bookingId = reqId((req.body || {}).bookingId, '预订单 id');
    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(mktBookings)
        .where(and(eq(mktBookings.id, bookingId), eq(mktBookings.tenantId, tid)))
        .limit(1);
      const booking = rows[0];
      if (!booking) fail('预订单不存在', 404);
      if (booking.status !== 'booked') fail('只有待提货的预订单可以退款');
      if (booking.depositId) {
        await tx
          .update(finDeposits)
          .set({ status: 'refunded' })
          .where(eq(finDeposits.id, booking.depositId));
      }
      const depositYuan = num(booking.depositAmount);
      if (depositYuan > 0) {
        await postFlow(tx, {
          tenantId: tid,
          storeId: booking.storeId,
          accountId: booking.accountId,
          direction: 'out',
          amount: depositYuan,
          category: '订金退回',
          sourceType: 'booking',
          sourceId: booking.id,
          remark: `订金预订退款 ${booking.bookingNo}`,
        });
      }
      await tx
        .update(mktBookings)
        .set({ status: 'refunded' })
        .where(eq(mktBookings.id, booking.id));
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 抽奖活动 ---------------- */
marketingRouter.get(
  '/list-lotteries',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(mktLotteries)
      .where(eq(mktLotteries.tenantId, tid))
      .orderBy(desc(mktLotteries.createdAt));
    const ids = rows.map((r: any) => r.id);
    const prizes = ids.length
      ? await db.select().from(mktLotteryPrizes).where(inArray(mktLotteryPrizes.lotteryId, ids))
      : [];
    const draws = ids.length
      ? await db.select().from(mktLotteryDraws).where(inArray(mktLotteryDraws.lotteryId, ids))
      : [];
    const nowMs = Date.now();
    return res.json({
      lotteries: rows.map((r: any) => {
        let stage = 'active';
        if (!r.active) stage = 'disabled';
        else if (nowMs < num(r.startAt)) stage = 'not_started';
        else if (nowMs >= num(r.endAt)) stage = 'ended';
        return {
          id: r.id,
          name: r.name,
          startAtMs: Number(r.startAt),
          endAtMs: Number(r.endAt),
          perMemberLimit: num(r.perMemberLimit),
          active: !!r.active,
          stage,
          drawCount: draws.filter((d: any) => d.lotteryId === r.id).length,
          prizes: prizes
            .filter((p: any) => p.lotteryId === r.id)
            .map((p: any) => ({
              id: p.id,
              name: p.name,
              prizeType: p.prizeType,
              couponId: p.couponId,
              productId: p.productId,
              points: num(p.points),
              probabilityBp: num(p.probabilityBp),
              stockQty: num(p.stockQty),
              awardedQty: num(p.awardedQty),
            })),
          createdAt: iso(r.createdAt),
        };
      }),
    });
  }),
);

marketingRouter.post(
  '/save-lottery',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    if (!name) fail('请填写活动名称');
    const startAtMs = Math.floor(num(b.startAtMs));
    const endAtMs = Math.floor(num(b.endAtMs));
    if (startAtMs <= 0 || endAtMs <= 0 || endAtMs <= startAtMs) fail('活动起止时间不正确');
    const prizes = Array.isArray(b.prizes) ? b.prizes : [];
    for (const p of prizes) {
      if (!s(p.name)) fail('奖品名称不能为空');
      if (!['coupon', 'product', 'points', 'none'].includes(s(p.prizeType))) {
        fail('奖品类型只能是 coupon / product / points / none');
      }
      if (s(p.prizeType) === 'coupon' && !idOrNull(p.couponId)) fail('优惠券奖品请填写券 id');
    }
    const values = {
      tenantId: tid,
      name,
      startAt: startAtMs,
      endAt: endAtMs,
      perMemberLimit: Math.max(0, Math.floor(num(b.perMemberLimit))),
    };
    const id = idOrNull(b.id);
    let lotteryId: string;
    await db.transaction(async (tx) => {
      if (id) {
        const [u] = await tx
          .update(mktLotteries)
          .set(values)
          .where(and(eq(mktLotteries.id, id), eq(mktLotteries.tenantId, tid)))
          .returning();
        if (!u) fail('抽奖活动不存在', 404);
        lotteryId = u.id;
        // 奖品整体替换；已抽奖记录不受影响
        await tx.delete(mktLotteryPrizes).where(eq(mktLotteryPrizes.lotteryId, lotteryId));
      } else {
        const [ins] = await tx.insert(mktLotteries).values(values).returning();
        lotteryId = ins.id;
      }
      for (const p of prizes) {
        await tx.insert(mktLotteryPrizes).values({
          tenantId: tid,
          lotteryId,
          name: s(p.name),
          prizeType: s(p.prizeType) || 'points',
          couponId: idOrNull(p.couponId),
          productId: idOrNull(p.productId),
          points: Math.max(0, Math.floor(num(p.points))),
          probabilityBp: Math.max(0, Math.min(10000, Math.floor(num(p.probabilityBp)))),
          stockQty: Math.max(0, Math.floor(num(p.stockQty))),
        });
      }
    });
    return res.json({ id: lotteryId! });
  }),
);

marketingRouter.post(
  '/set-lottery-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '抽奖活动 id');
    const [u] = await db
      .update(mktLotteries)
      .set({ active: !!b.active })
      .where(and(eq(mktLotteries.id, id), eq(mktLotteries.tenantId, tid)))
      .returning();
    if (!u) fail('抽奖活动不存在', 404);
    return res.json({ ok: true });
  }),
);

marketingRouter.post(
  '/draw-lottery',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const lotteryId = reqId(b.lotteryId, '抽奖活动 id');
    const memberId = reqId(b.memberId, '会员 id');
    const result = await db.transaction(async (tx) => {
      const lRows = await tx
        .select()
        .from(mktLotteries)
        .where(and(eq(mktLotteries.id, lotteryId), eq(mktLotteries.tenantId, tid)))
        .limit(1);
      const lottery = lRows[0];
      if (!lottery) fail('抽奖活动不存在', 404);
      if (!lottery.active) fail('这个抽奖活动已停用');
      const nowMs = Date.now();
      if (nowMs < num(lottery.startAt)) fail('活动还没开始');
      if (nowMs >= num(lottery.endAt)) fail('活动已经结束了');
      const member = await requireMember(tx, tid, memberId);
      if (num(lottery.perMemberLimit) > 0) {
        const mine = await tx
          .select({ id: mktLotteryDraws.id })
          .from(mktLotteryDraws)
          .where(and(eq(mktLotteryDraws.lotteryId, lottery.id), eq(mktLotteryDraws.memberId, member.id)));
        if (mine.length >= num(lottery.perMemberLimit)) {
          fail(`每位会员最多参与 ${num(lottery.perMemberLimit)} 次，你已经抽满了`);
        }
      }
      const prizes = await tx
        .select()
        .from(mktLotteryPrizes)
        .where(eq(mktLotteryPrizes.lotteryId, lottery.id));
      // 按概率抽取：roll 落在哪个奖品的区间即中哪个；奖品发完的跳过
      const roll = Math.floor(Math.random() * 10000);
      let acc = 0;
      let won: any;
      for (const p of prizes) {
        acc += num(p.probabilityBp);
        if (roll < acc) {
          if (num(p.stockQty) > 0 && num(p.awardedQty) >= num(p.stockQty)) break;
          won = p;
          break;
        }
      }
      let detail = '';
      let prizeName = '';
      let prizeType = 'none';
      if (won) {
        prizeName = won.name;
        prizeType = won.prizeType;
        if (won.prizeType === 'coupon' && won.couponId) {
          const c = await tx
            .select()
            .from(mktCoupons)
            .where(and(eq(mktCoupons.id, won.couponId), eq(mktCoupons.tenantId, tid)))
            .limit(1);
          if (c.length && (await grantCouponToMember(tx, tid, c[0], member.id, 'lottery', lottery.name))) {
            detail = `优惠券「${c[0].name}」已放入会员账户`;
          } else {
            detail = '券已领完或达到限领，本次奖品未能发放';
            prizeType = 'none';
            won = undefined;
          }
        } else if (won && won.prizeType === 'points') {
          const delta = Math.trunc(num(won.points));
          const balanceAfter = num(member.points) + delta;
          await tx
            .update(members)
            .set({ points: balanceAfter })
            .where(eq(members.id, member.id));
          await writePointsFlowLocal(tx, tid, member.id, delta, balanceAfter, '抽奖', `抽奖「${lottery.name}」中奖「${won.name}」：积分 +${delta}`);
          detail = `积分 +${num(won.points)} 已入账`;
        } else if (won && won.prizeType === 'product') {
          const pname = won.productId
            ? (await tx.select().from(products).where(eq(products.id, won.productId)).limit(1))[0]?.name ?? won.name
            : won.name;
          detail = `商品「${pname}」凭本记录到店领取`;
        } else if (won) {
          detail = won.name;
        }
        if (won) {
          await tx
            .update(mktLotteryPrizes)
            .set({ awardedQty: num(won.awardedQty) + 1 })
            .where(eq(mktLotteryPrizes.id, won.id));
        }
      }
      if (!won) {
        prizeName = '';
        prizeType = 'none';
        detail = detail || '未中奖';
      }
      await tx.insert(mktLotteryDraws).values({
        tenantId: tid,
        lotteryId: lottery.id,
        memberId: member.id,
        prizeId: won?.id ?? null,
        prizeName,
        prizeType,
        detail,
      });
      return { won: !!won, prizeName, prizeType, detail };
    });
    return res.json(result);
  }),
);

marketingRouter.get(
  '/list-lottery-draws',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const conds: any[] = [eq(mktLotteryDraws.tenantId, tid)];
    if (q.lotteryId) conds.push(eq(mktLotteryDraws.lotteryId, String(q.lotteryId)));
    const limit = Math.min(500, Math.max(1, Math.floor(num(q.limit) || 200)));
    const rows = await db
      .select()
      .from(mktLotteryDraws)
      .where(and(...conds))
      .orderBy(desc(mktLotteryDraws.createdAt))
      .limit(limit);
    const lotteryIds = [...new Set(rows.map((r: any) => r.lotteryId))];
    const memberIds = [...new Set(rows.map((r: any) => r.memberId))];
    const lotteries = lotteryIds.length
      ? await db.select().from(mktLotteries).where(inArray(mktLotteries.id, lotteryIds))
      : [];
    const mems = memberIds.length
      ? await db.select().from(members).where(inArray(members.id, memberIds))
      : [];
    const lotteryName = new Map(lotteries.map((l: any) => [l.id, l.name]));
    const memberMap = new Map(mems.map((m: any) => [m.id, m]));
    return res.json({
      draws: rows.map((r: any) => ({
        id: r.id,
        lotteryId: r.lotteryId,
        lotteryName: lotteryName.get(r.lotteryId) ?? '',
        memberId: r.memberId,
        memberName: memberMap.get(r.memberId)?.name ?? '',
        memberPhone: memberMap.get(r.memberId)?.phone ?? '',
        prizeName: r.prizeName,
        prizeType: r.prizeType,
        detail: r.detail,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 新人礼 ---------------- */
marketingRouter.get(
  '/list-new-member-rules',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(mktNewMemberRules)
      .where(eq(mktNewMemberRules.tenantId, tid))
      .orderBy(desc(mktNewMemberRules.createdAt));
    const couponIds = [...new Set(rows.map((r: any) => r.couponId).filter(Boolean))];
    const coupons = couponIds.length
      ? await db.select().from(mktCoupons).where(inArray(mktCoupons.id, couponIds))
      : [];
    const couponMap = new Map(coupons.map((c: any) => [c.id, c]));
    return res.json({
      rules: rows.map((r: any) => ({
        id: r.id,
        name: r.name,
        rewardType: r.rewardType,
        couponId: r.couponId,
        couponName: r.couponId ? couponMap.get(r.couponId)?.name ?? '' : '',
        couponQty: num(r.couponQty),
        points: num(r.points),
        active: !!r.active,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

marketingRouter.post(
  '/save-new-member-rule',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    if (!name) fail('请填写规则名称');
    const rewardType = s(b.rewardType) || 'coupon';
    if (rewardType !== 'coupon' && rewardType !== 'points') fail('奖励类型只能是 coupon 或 points');
    const couponId = idOrNull(b.couponId);
    if (rewardType === 'coupon' && !couponId) fail('赠优惠券奖励时请填写券 id');
    if (couponId) await requireCoupon(db, tid, couponId);
    const values = {
      tenantId: tid,
      name,
      rewardType,
      couponId,
      couponQty: Math.max(1, Math.min(100, Math.floor(num(b.couponQty) || 1))),
      points: Math.max(0, Math.floor(num(b.points))),
    };
    const id = idOrNull(b.id);
    let row: any;
    if (id) {
      const [u] = await db
        .update(mktNewMemberRules)
        .set(values)
        .where(and(eq(mktNewMemberRules.id, id), eq(mktNewMemberRules.tenantId, tid)))
        .returning();
      if (!u) fail('规则不存在', 404);
      row = u;
    } else {
      const [ins] = await db.insert(mktNewMemberRules).values(values).returning();
      row = ins;
    }
    return res.json({
      rule: {
        id: row.id,
        name: row.name,
        rewardType: row.rewardType,
        couponId: row.couponId,
        couponQty: num(row.couponQty),
        points: num(row.points),
        active: !!row.active,
      },
    });
  }),
);

marketingRouter.post(
  '/set-new-member-rule-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '规则 id');
    const [u] = await db
      .update(mktNewMemberRules)
      .set({ active: !!b.active })
      .where(and(eq(mktNewMemberRules.id, id), eq(mktNewMemberRules.tenantId, tid)))
      .returning();
    if (!u) fail('规则不存在', 404);
    return res.json({ ok: true });
  }),
);

/* ---------------- 好朋友计划 ---------------- */
marketingRouter.get(
  '/list-referral-rules',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(mktReferralRules)
      .where(eq(mktReferralRules.tenantId, tid))
      .orderBy(desc(mktReferralRules.createdAt));
    const couponIds = [
      ...new Set(rows.flatMap((r: any) => [r.referrerCouponId, r.newCouponId]).filter(Boolean)),
    ];
    const coupons = couponIds.length
      ? await db.select().from(mktCoupons).where(inArray(mktCoupons.id, couponIds))
      : [];
    const couponMap = new Map(coupons.map((c: any) => [c.id, c]));
    return res.json({
      rules: rows.map((r: any) => ({
        id: r.id,
        name: r.name,
        referrerRewardType: r.referrerRewardType,
        referrerCouponId: r.referrerCouponId,
        referrerCouponName: r.referrerCouponId ? couponMap.get(r.referrerCouponId)?.name ?? '' : '',
        referrerPoints: num(r.referrerPoints),
        newRewardType: r.newRewardType,
        newCouponId: r.newCouponId,
        newCouponName: r.newCouponId ? couponMap.get(r.newCouponId)?.name ?? '' : '',
        newPoints: num(r.newPoints),
        active: !!r.active,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

marketingRouter.post(
  '/save-referral-rule',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    if (!name) fail('请填写规则名称');
    const referrerRewardType = s(b.referrerRewardType) || 'points';
    const newRewardType = s(b.newRewardType) || 'points';
    for (const t of [referrerRewardType, newRewardType]) {
      if (!['coupon', 'points', 'none'].includes(t)) fail('奖励类型只能是 coupon / points / none');
    }
    const referrerCouponId = idOrNull(b.referrerCouponId);
    const newCouponId = idOrNull(b.newCouponId);
    if (referrerRewardType === 'coupon' && !referrerCouponId) fail('推荐人奖励为优惠券时请填写券 id');
    if (newRewardType === 'coupon' && !newCouponId) fail('新会员奖励为优惠券时请填写券 id');
    if (referrerCouponId) await requireCoupon(db, tid, referrerCouponId);
    if (newCouponId) await requireCoupon(db, tid, newCouponId);
    const values = {
      tenantId: tid,
      name,
      referrerRewardType,
      referrerCouponId,
      referrerPoints: Math.max(0, Math.floor(num(b.referrerPoints))),
      newRewardType,
      newCouponId,
      newPoints: Math.max(0, Math.floor(num(b.newPoints))),
    };
    const id = idOrNull(b.id);
    let row: any;
    if (id) {
      const [u] = await db
        .update(mktReferralRules)
        .set(values)
        .where(and(eq(mktReferralRules.id, id), eq(mktReferralRules.tenantId, tid)))
        .returning();
      if (!u) fail('规则不存在', 404);
      row = u;
    } else {
      const [ins] = await db.insert(mktReferralRules).values(values).returning();
      row = ins;
    }
    return res.json({
      rule: {
        id: row.id,
        name: row.name,
        referrerRewardType: row.referrerRewardType,
        referrerCouponId: row.referrerCouponId,
        referrerPoints: num(row.referrerPoints),
        newRewardType: row.newRewardType,
        newCouponId: row.newCouponId,
        newPoints: num(row.newPoints),
        active: !!row.active,
      },
    });
  }),
);

marketingRouter.post(
  '/set-referral-rule-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '规则 id');
    const [u] = await db
      .update(mktReferralRules)
      .set({ active: !!b.active })
      .where(and(eq(mktReferralRules.id, id), eq(mktReferralRules.tenantId, tid)))
      .returning();
    if (!u) fail('规则不存在', 404);
    return res.json({ ok: true });
  }),
);

marketingRouter.get(
  '/list-referrals',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const limit = Math.min(500, Math.max(1, Math.floor(num(q.limit) || 200)));
    const rows = await db
      .select()
      .from(mktReferrals)
      .where(eq(mktReferrals.tenantId, tid))
      .orderBy(desc(mktReferrals.createdAt))
      .limit(limit);
    const memberIds = [...new Set(rows.flatMap((r: any) => [r.referrerMemberId, r.newMemberId]))];
    const mems = memberIds.length
      ? await db.select().from(members).where(inArray(members.id, memberIds))
      : [];
    const memberMap = new Map(mems.map((m: any) => [m.id, m]));
    return res.json({
      referrals: rows.map((r: any) => ({
        id: r.id,
        referrerMemberId: r.referrerMemberId,
        referrerName: memberMap.get(r.referrerMemberId)?.name ?? '',
        referrerPhone: memberMap.get(r.referrerMemberId)?.phone ?? '',
        newMemberId: r.newMemberId,
        newMemberName: memberMap.get(r.newMemberId)?.name ?? '',
        newMemberPhone: memberMap.get(r.newMemberId)?.phone ?? '',
        referrerRewardLabel: r.referrerRewardLabel,
        newRewardLabel: r.newRewardLabel,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 营销日历 / 营销汇总 ---------------- */
marketingRouter.get(
  '/get-marketing-calendar',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const today = s((req.query as any).today) || localToday();
    const nowMs = Date.now();
    const events: any[] = [];
    const coupons = await db.select().from(mktCoupons).where(eq(mktCoupons.tenantId, tid));
    for (const c of coupons) {
      if (!c.active) continue;
      let status = 'active';
      if (c.validTo && today > c.validTo) status = 'ended';
      else if (c.validFrom && today < c.validFrom) status = 'upcoming';
      events.push({
        type: 'coupon',
        id: c.id,
        name: c.name,
        start: c.validFrom || '',
        end: c.validTo || '',
        status,
      });
    }
    const flashes = await db.select().from(mktFlashSales).where(eq(mktFlashSales.tenantId, tid));
    for (const f of flashes) {
      if (!f.active) continue;
      let status = 'active';
      if (nowMs < num(f.startAt)) status = 'upcoming';
      else if (nowMs >= num(f.endAt)) status = 'ended';
      events.push({
        type: 'flash',
        id: f.id,
        name: `限时抢购 · ${num(f.flashPrice)} 元`,
        start: new Date(num(f.startAt)).toISOString(),
        end: new Date(num(f.endAt)).toISOString(),
        status,
      });
    }
    const lotteries = await db.select().from(mktLotteries).where(eq(mktLotteries.tenantId, tid));
    for (const l of lotteries) {
      if (!l.active) continue;
      let status = 'active';
      if (nowMs < num(l.startAt)) status = 'upcoming';
      else if (nowMs >= num(l.endAt)) status = 'ended';
      events.push({
        type: 'lottery',
        id: l.id,
        name: l.name,
        start: new Date(num(l.startAt)).toISOString(),
        end: new Date(num(l.endAt)).toISOString(),
        status,
      });
    }
    events.sort((a, b) => String(a.start).localeCompare(String(b.start)));
    return res.json({ events });
  }),
);

marketingRouter.get(
  '/get-marketing-stats',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const today = localToday();
    const [coupons, held, flashes, bookings, draws, referrals] = await Promise.all([
      db.select().from(mktCoupons).where(eq(mktCoupons.tenantId, tid)),
      db.select().from(mktMemberCoupons).where(eq(mktMemberCoupons.tenantId, tid)),
      db.select().from(mktFlashSales).where(eq(mktFlashSales.tenantId, tid)),
      db.select().from(mktBookings).where(eq(mktBookings.tenantId, tid)),
      db.select().from(mktLotteryDraws).where(eq(mktLotteryDraws.tenantId, tid)),
      db.select().from(mktReferrals).where(eq(mktReferrals.tenantId, tid)),
    ]);
    const nowMs = Date.now();
    const couponMap = new Map(coupons.map((c: any) => [c.id, c]));
    const used = held.filter((h: any) => h.status === 'used');
    // 券抵扣总额：已核销券的面额之和（折扣券按 0 计，精确口径待 checkout 把券抵扣写入订单后改用订单汇总）
    const couponDiscountYuan = round2(
      used.reduce((a: number, h: any) => {
        const c = couponMap.get(h.couponId);
        if (!c || c.kind === 'discount') return a;
        return a + num(c.valueAmount);
      }, 0),
    );
    const unusedCount = held.filter((h: any) => {
      if (h.status !== 'unused') return false;
      const c = couponMap.get(h.couponId);
      return !(c && c.validTo && today > c.validTo);
    }).length;
    return res.json({
      couponCount: coupons.length,
      issuedCount: held.length,
      usedCount: used.length,
      unusedCount,
      couponDiscountYuan,
      flashActive: flashes.filter(
        (f: any) =>
          f.active && nowMs >= num(f.startAt) && nowMs < num(f.endAt) && (num(f.totalQty) === 0 || num(f.soldQty) < num(f.totalQty)),
      ).length,
      flashSoldQty: flashes.reduce((a: number, f: any) => a + num(f.soldQty), 0),
      bookingHeldYuan: round2(
        bookings.filter((x: any) => x.status === 'booked').reduce((a: number, x: any) => a + num(x.depositAmount), 0),
      ),
      bookingHeldCount: bookings.filter((x: any) => x.status === 'booked').length,
      lotteryDraws: draws.length,
      referralCount: referrals.length,
    });
  }),
);

/* ---------------- 全平台营销汇总（仅超级管理员） ---------------- */
marketingRouter.get(
  '/get-platform-marketing-stats',
  requireSuper,
  wrap(async (_req: Request, res: Response) => {
    const allTenants = await db.select().from(tenants);
    const allHeld = await db.select().from(mktMemberCoupons);
    const allCoupons = await db.select().from(mktCoupons);
    const allBookings = await db.select().from(mktBookings);
    const couponMap = new Map(allCoupons.map((c: any) => [c.id, c]));
    const perTenant = allTenants.map((t: any) => {
      const held = allHeld.filter((h: any) => h.tenantId === t.id);
      const used = held.filter((h: any) => h.status === 'used');
      const discountYuan = round2(
        used.reduce((a: number, h: any) => {
          const c = couponMap.get(h.couponId);
          if (!c || c.kind === 'discount') return a;
          return a + num(c.valueAmount);
        }, 0),
      );
      const heldYuan = round2(
        allBookings
          .filter((x: any) => x.tenantId === t.id && x.status === 'booked')
          .reduce((a: number, x: any) => a + num(x.depositAmount), 0),
      );
      return {
        tenantId: t.id,
        tenantName: t.name,
        issuedCount: held.length,
        usedCount: used.length,
        discountYuan,
        heldYuan,
      };
    });
    const total = (key: string) => round2(perTenant.reduce((a, r) => a + num((r as any)[key]), 0));
    return res.json({
      totalIssued: perTenant.reduce((a, r) => a + r.issuedCount, 0),
      totalUsed: perTenant.reduce((a, r) => a + r.usedCount, 0),
      totalDiscountYuan: total('discountYuan'),
      totalHeldYuan: total('heldYuan'),
      tenants: perTenant,
    });
  }),
);
