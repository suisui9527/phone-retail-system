/**
 * ops.ts — 运营模块（v26 同步，48 + 平台汇总 1 = 49 个接口）。
 * 挂载方式（由统筹在 routes.ts 做）：app.use('/api', opsRouter)，本文件内路径已含 /ops 前缀。
 * 金额单位：出入参一律用元（number，保留 2 位小数）；规格书中 *_cents 命名的响应字段值也为元，
 * 与 artifact 的“分”单位不同（边界已 ÷100 换算），见 ENDPOINTS-ops.md。
 * 记账统一走 postFlow（common.ts 占位实现，财务模块落地前调用会抛错并回滚事务，见文档说明）。
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import express, { Request, Response } from 'express';
import { assertStoreInTenant, err, num, requireAuth, round2 } from '../auth';
import { db } from '../db';
import {
  members,
  opsCheckItems,
  opsCheckins,
  opsComplaints,
  opsDisplayChecks,
  opsDisplayItems,
  opsDonations,
  opsIncentivePayouts,
  opsIncentivePlans,
  opsInspections,
  opsLeaves,
  opsParttimers,
  opsPeakConfigs,
  opsPtActivities,
  opsRankConfigs,
  opsRectifications,
  opsReviewTags,
  opsReviews,
  opsTasks,
  opsThirdMerchants,
  opsThirdOrders,
  orderItems,
  orders,
  products,
  staff,
  stores,
  tenants,
} from '../db/schema';
import { fail, msToDate, postFlow, tenant, wrap } from './common';

export const opsRouter = express.Router();
opsRouter.use(requireAuth);

/* ---------------- 共享帮手 ---------------- */
const s = (v: any): string => String(v ?? '').trim();
const iso = (d: any): string => (d ? new Date(d).toISOString() : '');
const yuan = (v: any): number => round2(num(v));
const moneyStr = (v: any): string => String(round2(num(v)));
/** 查看者本地日期 key（YYYY-MM-DD），与 artifact 的 repDayKey 一致。 */
function dayKey(ms: number, tzOff: number): string {
  const d = new Date(ms + tzOff * 60000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
function limitOf(req: Request, def: number, max: number): number {
  const n = Number(req.query.limit ?? (req.body || {}).limit ?? def);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : def;
}
function boolOf(v: any, def: boolean): boolean {
  if (v === undefined || v === null || v === '') return def;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v === 'true' || v === '1';
  return !!v;
}
async function storeNames(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  return new Map(rows.map((r) => [r.id, r.name]));
}
async function needStore(tid: string, storeId: any): Promise<void> {
  if (!storeId) return;
  if (!(await assertStoreInTenant(String(storeId), tid))) fail('门店不属于当前商户', 403);
}
async function needMember(tid: string, memberId: any): Promise<any | null> {
  if (!memberId) return null;
  const rows = await db
    .select()
    .from(members)
    .where(and(eq(members.id, String(memberId)), eq(members.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('会员不存在或不属于当前商户', 403);
  return rows[0];
}
async function needOrder(tid: string, orderId: any): Promise<any | null> {
  if (!orderId) return null;
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, String(orderId)), eq(orders.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('销售单不存在或不属于当前商户', 403);
  return rows[0];
}
function parseJson(text: string | null | undefined, fallback: any): any {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}
function superOnly(req: Request, res: Response): boolean {
  if (!req.user) {
    err(res, 401, '请先登录');
    return false;
  }
  if (req.user.role !== 'super_admin') {
    err(res, 403, '仅平台超级管理员可操作');
    return false;
  }
  return true;
}

/* ---------------- 行映射 ---------------- */
function complaintRow(r: any, names: Map<string, string>) {
  return {
    id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
    member_id: r.memberId, customer_name: r.customerName, customer_phone: r.customerPhone,
    order_id: r.orderId, order_no: r.orderNo, type: r.type, content: r.content,
    handler_name: r.handlerName, result: r.result, status: r.status,
    classification: r.classification, resp_area: r.respArea,
    deduction_points: yuan(r.deductionPoints), created_at: iso(r.createdAt),
  };
}
function inspectionRow(r: any, names: Map<string, string>) {
  const items = parseJson(r.items, []);
  return {
    id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '', kind: r.kind,
    inspector_name: r.inspectorName, items, total_score: r.totalScore, max_score: r.maxScore,
    score_pct: r.maxScore > 0 ? round2((r.totalScore / r.maxScore) * 100) : 0,
    issues: r.issues, reviewer_name: r.reviewerName,
    reviewed_at: r.reviewedAt ? new Date(r.reviewedAt).toISOString() : '',
    review_result: r.reviewResult, created_at: iso(r.createdAt),
  };
}
function rectRow(r: any, names: Map<string, string>) {
  const overdue = r.status !== 'done' && r.dueAt != null && r.dueAt < Date.now();
  return {
    id: r.id, inspection_id: r.inspectionId, store_id: r.storeId,
    store_name: names.get(r.storeId) ?? '', problem: r.problem, assignee_name: r.assigneeName,
    due_at: r.dueAt ?? null, submitted_at: r.submittedAt ?? null, status: r.status,
    acceptor_name: r.acceptorName, accepted_at: r.acceptedAt ?? null,
    accept_result: r.acceptResult, overdue, created_at: iso(r.createdAt),
  };
}
function payoutRow(r: any, names: Map<string, string>) {
  return {
    id: r.id, plan_id: r.planId, plan_name: r.planName, store_id: r.storeId,
    store_name: r.storeId ? (names.get(r.storeId) ?? '') : '', staff_name: r.staffName,
    period: r.period, metric_cents: yuan(r.metricYuan), metric_qty: r.metricQty,
    amount_cents: yuan(r.amountYuan), account_id: r.accountId, note: r.note,
    created_at: iso(r.createdAt),
  };
}

/* ---------------- 投诉评价 ---------------- */
opsRouter.get(
  '/ops/list-complaints',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsComplaints.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsComplaints.storeId, String(req.query.storeId)));
    const status = s(req.query.status) || 'all';
    if (status !== 'all') conds.push(eq(opsComplaints.status, status));
    const all = await db.select().from(opsComplaints).where(eq(opsComplaints.tenantId, tid));
    const rows = await db
      .select()
      .from(opsComplaints)
      .where(and(...conds))
      .orderBy(desc(opsComplaints.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    return res.json({
      complaints: rows.map((r) => complaintRow(r, names)),
      pending_count: all.filter((r) => r.status === 'pending').length,
      processing_count: all.filter((r) => r.status === 'processing').length,
      resolved_count: all.filter((r) => r.status === 'resolved').length,
    });
  }),
);

opsRouter.post(
  '/ops/save-complaint',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId) fail('请选择门店');
    if (!s(b.type)) fail('请填写投诉类型');
    if (!s(b.content)) fail('请填写投诉内容');
    if (!['pending', 'processing', 'resolved'].includes(s(b.status) || 'pending')) fail('状态不正确');
    if (!['', 'valid', 'invalid'].includes(s(b.classification ?? ''))) fail('定性分类不正确');
    if (s(b.status) === 'resolved' && !s(b.result)) fail('标记已解决时请填写处理结果');
    await needStore(tid, b.storeId);
    const member = await needMember(tid, b.memberId);
    const order = await needOrder(tid, b.orderId);
    // 扣分只对有效投诉生效：未传扣分值时取配置默认值；无效/未定性一律 0
    let deduction = 0;
    if (s(b.classification) === 'valid') {
      if (b.deductionPoints != null && b.deductionPoints !== '') deduction = round2(num(b.deductionPoints));
      else {
        const cfg = await db.select().from(opsRankConfigs).where(eq(opsRankConfigs.tenantId, tid)).limit(1);
        deduction = cfg.length ? yuan(cfg[0].defaultDeductionPoints) : 1;
      }
    }
    const values: any = {
      tenantId: tid, storeId: String(b.storeId), memberId: b.memberId ? String(b.memberId) : null,
      customerName: s(b.customerName) || member?.name || '',
      customerPhone: s(b.customerPhone), orderId: b.orderId ? String(b.orderId) : null,
      orderNo: order?.orderNo || '', type: s(b.type), content: s(b.content),
      handlerName: s(b.handlerName), result: s(b.result), status: s(b.status) || 'pending',
      classification: s(b.classification ?? ''), respArea: s(b.respArea) || 'store',
      deductionPoints: moneyStr(deduction),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsComplaints)
        .set(values)
        .where(and(eq(opsComplaints.id, String(b.id)), eq(opsComplaints.tenantId, tid)))
        .returning();
      if (!updated.length) fail('投诉记录不存在', 404);
      row = updated[0];
    } else {
      const inserted = await db.insert(opsComplaints).values(values).returning();
      row = inserted[0];
    }
    const names = await storeNames(tid);
    return res.json({ complaint: complaintRow(row, names) });
  }),
);

opsRouter.get(
  '/ops/get-rank-config',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const cfg = await db.select().from(opsRankConfigs).where(eq(opsRankConfigs.tenantId, tid)).limit(1);
    return res.json({ default_deduction_points: cfg.length ? yuan(cfg[0].defaultDeductionPoints) : 1 });
  }),
);

opsRouter.post(
  '/ops/save-rank-config',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const v = round2(num(b.defaultDeductionPoints));
    if (v < 0) fail('默认扣分值不能为负');
    const existing = await db.select().from(opsRankConfigs).where(eq(opsRankConfigs.tenantId, tid)).limit(1);
    if (existing.length) {
      await db.update(opsRankConfigs).set({ defaultDeductionPoints: moneyStr(v) }).where(eq(opsRankConfigs.id, existing[0].id));
    } else {
      await db.insert(opsRankConfigs).values({ tenantId: tid, defaultDeductionPoints: moneyStr(v) });
    }
    return res.json({ default_deduction_points: v });
  }),
);

opsRouter.get(
  '/ops/list-review-tags',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(opsReviewTags)
      .where(eq(opsReviewTags.tenantId, tid))
      .orderBy(opsReviewTags.createdAt);
    const includeInactive = boolOf(req.query.includeInactive, true);
    return res.json({
      tags: rows
        .filter((r) => includeInactive || r.active)
        .map((r) => ({ id: r.id, name: r.name, sentiment: r.sentiment, active: r.active, created_at: iso(r.createdAt) })),
    });
  }),
);

opsRouter.post(
  '/ops/save-review-tag',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写标签名称');
    const values: any = {
      tenantId: tid, name: s(b.name), sentiment: s(b.sentiment) || 'positive',
      active: boolOf(b.active, true),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsReviewTags)
        .set(values)
        .where(and(eq(opsReviewTags.id, String(b.id)), eq(opsReviewTags.tenantId, tid)))
        .returning();
      if (!updated.length) fail('评价标签不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsReviewTags).values(values).returning())[0];
    }
    return res.json({ tag: { id: row.id, name: row.name, sentiment: row.sentiment, active: row.active, created_at: iso(row.createdAt) } });
  }),
);

opsRouter.get(
  '/ops/list-reviews',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsReviews.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsReviews.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(opsReviews)
      .where(and(...conds))
      .orderBy(desc(opsReviews.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    const avg = rows.length ? round2(rows.reduce((a, r) => a + r.rating, 0) / rows.length) : 0;
    return res.json({
      reviews: rows.map((r) => ({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        member_id: r.memberId, customer_name: r.customerName, order_id: r.orderId, order_no: r.orderNo,
        rating: r.rating, content: r.content, tags: parseJson(r.tags, []), created_at: iso(r.createdAt),
      })),
      count: rows.length,
      avg_rating: avg,
    });
  }),
);

opsRouter.post(
  '/ops/save-review',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId) fail('请选择门店');
    const rating = Number(b.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail('评分应为 1-5 星');
    await needStore(tid, b.storeId);
    await needMember(tid, b.memberId);
    const order = await needOrder(tid, b.orderId);
    const tags = Array.isArray(b.tags) ? b.tags.map((t: any) => s(t)).filter(Boolean) : [];
    const row = (
      await db
        .insert(opsReviews)
        .values({
          tenantId: tid, storeId: String(b.storeId), memberId: b.memberId ? String(b.memberId) : null,
          customerName: s(b.customerName), orderId: b.orderId ? String(b.orderId) : null,
          orderNo: order?.orderNo || '', rating, content: s(b.content), tags: JSON.stringify(tags),
        })
        .returning()
    )[0];
    return res.json({
      review: {
        id: row.id, store_id: row.storeId, member_id: row.memberId, customer_name: row.customerName,
        order_id: row.orderId, order_no: row.orderNo, rating: row.rating, content: row.content,
        tags, created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.get(
  '/ops/get-review-stats',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const tzOff = Number(req.query.tzOffsetMinutes ?? 480) || 480;
    const from = s(req.query.from);
    const to = s(req.query.to);
    const all = await db.select().from(opsReviews).where(eq(opsReviews.tenantId, tid));
    const inRange = all.filter((r) => {
      const k = dayKey(new Date(r.createdAt).getTime(), tzOff);
      return (!from || k >= from) && (!to || k <= to);
    });
    const names = await storeNames(tid);
    const byStore = new Map<string, any[]>();
    for (const r of inRange) {
      const arr = byStore.get(r.storeId) ?? [];
      arr.push(r);
      byStore.set(r.storeId, arr);
    }
    const stores = [...byStore.entries()].map(([sid, arr]) => {
      const dist: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
      for (const r of arr) dist[String(r.rating)] = (dist[String(r.rating)] ?? 0) + 1;
      return {
        store_id: sid, store_name: names.get(sid) ?? '', count: arr.length,
        avg: arr.length ? round2(arr.reduce((a, r) => a + r.rating, 0) / arr.length) : 0,
        stars: dist,
      };
    });
    const tagCounts: Record<string, number> = {};
    for (const r of inRange) for (const t of parseJson(r.tags, [])) tagCounts[t] = (tagCounts[t] ?? 0) + 1;
    return res.json({
      total_count: inRange.length,
      total_avg: inRange.length ? round2(inRange.reduce((a, r) => a + r.rating, 0) / inRange.length) : 0,
      stores,
      tag_counts: tagCounts,
    });
  }),
);

/* ---------------- 巡店自检与整改 ---------------- */
opsRouter.get(
  '/ops/list-check-items',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(opsCheckItems).where(eq(opsCheckItems.tenantId, tid)).orderBy(opsCheckItems.createdAt);
    const includeInactive = boolOf(req.query.includeInactive, true);
    return res.json({
      items: rows
        .filter((r) => includeInactive || r.active)
        .map((r) => ({ id: r.id, name: r.name, max_score: r.maxScore, kind: r.kind, active: r.active, created_at: iso(r.createdAt) })),
    });
  }),
);

opsRouter.post(
  '/ops/save-check-item',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写检查项目名称');
    const maxScore = Number(b.maxScore);
    if (!Number.isInteger(maxScore) || maxScore < 1 || maxScore > 100) fail('满分应为 1-100');
    const values: any = {
      tenantId: tid, name: s(b.name), maxScore,
      kind: s(b.kind) || 'both', active: boolOf(b.active, true),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsCheckItems)
        .set(values)
        .where(and(eq(opsCheckItems.id, String(b.id)), eq(opsCheckItems.tenantId, tid)))
        .returning();
      if (!updated.length) fail('检查项目不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsCheckItems).values(values).returning())[0];
    }
    return res.json({ item: { id: row.id, name: row.name, max_score: row.maxScore, kind: row.kind, active: row.active, created_at: iso(row.createdAt) } });
  }),
);

opsRouter.get(
  '/ops/list-inspections',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsInspections.tenantId, tid)];
    const kind = s(req.query.kind) || 'all';
    if (kind !== 'all') conds.push(eq(opsInspections.kind, kind));
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsInspections.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(opsInspections)
      .where(and(...conds))
      .orderBy(desc(opsInspections.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    return res.json({ inspections: rows.map((r) => inspectionRow(r, names)) });
  }),
);

opsRouter.post(
  '/ops/save-inspection',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId) fail('请选择门店');
    if (!['inspect', 'self'].includes(s(b.kind))) fail('类型应为 inspect 或 self');
    if (!s(b.inspectorName)) fail('请填写检查人');
    if (!Array.isArray(b.items) || !b.items.length) fail('请填写逐项打分');
    await needStore(tid, b.storeId);
    const items = b.items.map((it: any) => {
      const max = Math.max(1, Number(it.max) || 0);
      const score = Math.min(max, Math.max(0, Number(it.score) || 0));
      return { item: s(it.item), score, max, note: s(it.note) };
    });
    const totalScore = items.reduce((a: number, it: any) => a + it.score, 0);
    const maxScore = items.reduce((a: number, it: any) => a + it.max, 0);
    const row = (
      await db
        .insert(opsInspections)
        .values({
          tenantId: tid, storeId: String(b.storeId), kind: s(b.kind),
          inspectorName: s(b.inspectorName), items: JSON.stringify(items),
          totalScore, maxScore, issues: s(b.issues),
        })
        .returning()
    )[0];
    const names = await storeNames(tid);
    return res.json({ inspection: inspectionRow(row, names) });
  }),
);

opsRouter.post(
  '/ops/review-inspection',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.inspectionId) fail('缺少巡店记录');
    if (!s(b.reviewerName)) fail('请填写复核人');
    if (!['pass', 'fail'].includes(s(b.result))) fail('复核结果应为 pass 或 fail');
    const updated = await db
      .update(opsInspections)
      .set({ reviewerName: s(b.reviewerName), reviewedAt: Date.now(), reviewResult: s(b.result) })
      .where(and(eq(opsInspections.id, String(b.inspectionId)), eq(opsInspections.tenantId, tid)))
      .returning();
    if (!updated.length) fail('巡店记录不存在', 404);
    const names = await storeNames(tid);
    return res.json({ inspection: inspectionRow(updated[0], names) });
  }),
);

opsRouter.post(
  '/ops/create-rectification',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.inspectionId) fail('缺少巡店记录');
    const insp = await db
      .select()
      .from(opsInspections)
      .where(and(eq(opsInspections.id, String(b.inspectionId)), eq(opsInspections.tenantId, tid)))
      .limit(1);
    if (!insp.length) fail('巡店记录不存在', 404);
    const row = (
      await db
        .insert(opsRectifications)
        .values({
          tenantId: tid, inspectionId: String(b.inspectionId), storeId: insp[0].storeId,
          problem: s(b.problem) || insp[0].issues, assigneeName: s(b.assigneeName),
          dueAt: b.dueAt ? Number(b.dueAt) : null, status: 'pending',
        })
        .returning()
    )[0];
    const names = await storeNames(tid);
    return res.json({ rectification: rectRow(row, names) });
  }),
);

opsRouter.get(
  '/ops/list-rectifications',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsRectifications.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsRectifications.storeId, String(req.query.storeId)));
    const status = s(req.query.status) || 'all';
    if (status !== 'all') conds.push(eq(opsRectifications.status, status));
    const rows = await db
      .select()
      .from(opsRectifications)
      .where(and(...conds))
      .orderBy(desc(opsRectifications.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    const mapped = rows.map((r) => rectRow(r, names));
    // 超时未完成的排最前并标记 overdue
    mapped.sort((a, b) => Number(b.overdue) - Number(a.overdue));
    return res.json({
      rectifications: mapped,
      overdue_count: mapped.filter((r) => r.overdue).length,
    });
  }),
);

opsRouter.post(
  '/ops/update-rectification',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少整改项');
    if (!['assign', 'submit', 'accept'].includes(s(b.op))) fail('操作不正确');
    const cur = await db
      .select()
      .from(opsRectifications)
      .where(and(eq(opsRectifications.id, String(b.id)), eq(opsRectifications.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('整改项不存在', 404);
    const r = cur[0];
    const patch: any = {};
    if (s(b.op) === 'assign') {
      if (r.status !== 'pending') fail('只有待整改的项可以指派');
      patch.status = 'doing';
      if (s(b.assigneeName)) patch.assigneeName = s(b.assigneeName);
      if (b.dueAt) patch.dueAt = Number(b.dueAt);
    } else if (s(b.op) === 'submit') {
      if (r.status !== 'doing') fail('只有整改中的项可以提交验收');
      patch.status = 'review';
      patch.submittedAt = Date.now();
    } else {
      if (r.status !== 'review') fail('只有待验收的项可以验收');
      if (!['pass', 'fail'].includes(s(b.acceptResult))) fail('验收结果应为 pass 或 fail');
      patch.acceptorName = s(b.acceptorName);
      patch.acceptedAt = Date.now();
      patch.acceptResult = s(b.acceptResult);
      patch.status = s(b.acceptResult) === 'pass' ? 'done' : 'doing'; // 不通过退回整改中
    }
    const updated = await db.update(opsRectifications).set(patch).where(eq(opsRectifications.id, r.id)).returning();
    const names = await storeNames(tid);
    return res.json({ rectification: rectRow(updated[0], names) });
  }),
);

/* ---------------- 服务运营排行与识别码统计 ---------------- */
opsRouter.get(
  '/ops/get-ranking',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const tzOff = Number(req.query.tzOffsetMinutes ?? 480) || 480;
    const from = s(req.query.from) || null;
    const to = s(req.query.to) || null;
    const inRange = (d: any) => {
      if (!from || !to) return true;
      const k = dayKey(new Date(d).getTime(), tzOff);
      return k >= from && k <= to;
    };
    const insps = (await db.select().from(opsInspections).where(eq(opsInspections.tenantId, tid))).filter((r) => inRange(r.createdAt));
    const revs = (await db.select().from(opsReviews).where(eq(opsReviews.tenantId, tid))).filter((r) => inRange(r.createdAt));
    const comps = (await db.select().from(opsComplaints).where(eq(opsComplaints.tenantId, tid))).filter((r) => inRange(r.createdAt));
    const payouts = (await db.select().from(opsIncentivePayouts).where(eq(opsIncentivePayouts.tenantId, tid))).filter((r) => inRange(r.createdAt));
    const donations = (await db.select().from(opsDonations).where(eq(opsDonations.tenantId, tid))).filter((r) => inRange(r.createdAt));
    const paidOrders = (await db.select().from(orders).where(and(eq(orders.tenantId, tid), eq(orders.status, 'paid')))).filter((r) => inRange(r.createdAt));
    const pct = (arr: any[]) => {
      const valid = arr.filter((r) => r.maxScore > 0);
      if (!valid.length) return 0;
      return round2((valid.reduce((a, r) => a + r.totalScore / r.maxScore, 0) / valid.length) * 100);
    };
    const names = await storeNames(tid);
    const out = [...names.entries()].map(([sid, sname]) => {
      const si = insps.filter((r) => r.storeId === sid && r.kind === 'inspect');
      const ss = insps.filter((r) => r.storeId === sid && r.kind === 'self');
      const sr = revs.filter((r) => r.storeId === sid);
      const reviewDed = sr.reduce((a, r) => a + Math.max(0, 5 - r.rating), 0);
      const complaintDed = comps
        .filter((r) => r.storeId === sid && r.classification === 'valid')
        .reduce((a, r) => a + yuan(r.deductionPoints), 0);
      // 运营管控加减分：激励发放笔数（+1/笔）− 乐捐捐入笔数（−1/笔）；巡店得分单列不进公式
      const control = payouts.filter((r) => r.storeId === sid).length - donations.filter((r) => r.storeId === sid && r.direction === 'in').length;
      return {
        store_id: sid, store_name: sname, rank: 0,
        service_score: round2(100 - reviewDed - complaintDed + control),
        review_deduction: round2(reviewDed), complaint_deduction: round2(complaintDed),
        control_score: control, inspection_score: pct(si),
        inspect_count: si.length, inspect_avg_pct: pct(si),
        self_count: ss.length, self_avg_pct: pct(ss),
        review_count: sr.length,
        review_avg: sr.length ? round2(sr.reduce((a, r) => a + r.rating, 0) / sr.length) : 0,
        pending_complaints: comps.filter((r) => r.storeId === sid && r.status === 'pending').length,
        valid_complaints: comps.filter((r) => r.storeId === sid && r.classification === 'valid').length,
        sales_cents: round2(paidOrders.filter((r) => r.storeId === sid).reduce((a, r) => a + yuan(r.total), 0)),
      };
    });
    out.sort((a, b) => b.service_score - a.service_score || b.inspection_score - a.inspection_score);
    out.forEach((r, i) => { r.rank = i + 1; });
    return res.json({ stores: out });
  }),
);

opsRouter.get(
  '/ops/get-recog-code-stats',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const tzOff = Number(req.query.tzOffsetMinutes ?? 480) || 480;
    const from = s(req.query.from);
    const to = s(req.query.to);
    if (!from || !to) fail('请传 from / to（YYYY-MM-DD）');
    const conds: any[] = [eq(orders.tenantId, tid), eq(orders.status, 'paid')];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(orders.storeId, String(req.query.storeId)));
    const allOrders = await db.select().from(orders).where(and(...conds));
    const inRange = allOrders.filter((o) => {
      const k = dayKey(new Date(o.createdAt).getTime(), tzOff);
      return k >= from && k <= to;
    });
    const staffRows = await db.select().from(staff).where(eq(staff.tenantId, tid));
    // 部署版 orders 表无 staff_id，只存 staff_code（工号）与 staff_name 快照；
    // 按员工档案当前识别码归集：先按工号（staff_code → employee_no）匹配，工号为空时按姓名匹配。
    const byNo = new Map(staffRows.filter((x) => x.employeeNo).map((x) => [x.employeeNo!, x]));
    const byName = new Map(staffRows.map((x) => [x.name, x]));
    const staffOf = (o: any) => (o.staffCode ? byNo.get(o.staffCode) : undefined) ?? (o.staffName ? byName.get(o.staffName) : undefined);
    const withCode = inRange.filter((o) => {
      const st = staffOf(o);
      return st && s(st.recogCode);
    });
    const unrecorded = inRange.length - withCode.length;
    const orderIds = withCode.map((o) => o.id);
    const items = orderIds.length
      ? await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds))
      : [];
    const prods = await db.select().from(products).where(eq(products.tenantId, tid));
    const costMap = new Map(prods.map((p) => [p.id, yuan(p.costPrice)]));
    const costByOrder = new Map<string, number>();
    for (const it of items) {
      costByOrder.set(it.orderId, (costByOrder.get(it.orderId) ?? 0) + it.qty * (costMap.get(it.productId) ?? 0));
    }
    const kw = s(req.query.keyword).toLowerCase();
    const acc = new Map<string, any>();
    const names = await storeNames(tid);
    for (const o of withCode) {
      const st = staffOf(o)!;
      const key = `${st.id}:${o.storeId}`;
      const row = acc.get(key) ?? {
        recog_code: st.recogCode, staff_id: st.id, staff_name: o.staffName || st.name,
        store_id: o.storeId, store_name: names.get(o.storeId) ?? '',
        order_count: 0, sales_cents: 0, gross_cents: 0,
      };
      row.order_count += 1;
      row.sales_cents = round2(row.sales_cents + yuan(o.total));
      row.gross_cents = round2(row.gross_cents + yuan(o.total) - (costByOrder.get(o.id) ?? 0));
      acc.set(key, row);
    }
    const rows = [...acc.values()]
      .filter((r) => !kw || r.recog_code.toLowerCase().includes(kw) || r.staff_name.toLowerCase().includes(kw))
      .sort((a, b) => b.sales_cents - a.sales_cents || b.order_count - a.order_count);
    return res.json({
      rows,
      total_orders: rows.reduce((a, r) => a + r.order_count, 0),
      total_sales_cents: round2(rows.reduce((a, r) => a + r.sales_cents, 0)),
      total_gross_cents: round2(rows.reduce((a, r) => a + r.gross_cents, 0)),
      unrecorded_orders: unrecorded,
    });
  }),
);

/* ---------------- 销售激励 ---------------- */
opsRouter.get(
  '/ops/list-incentive-plans',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(opsIncentivePlans).where(eq(opsIncentivePlans.tenantId, tid)).orderBy(opsIncentivePlans.createdAt);
    const includeInactive = boolOf(req.query.includeInactive, true);
    return res.json({
      plans: rows
        .filter((r) => includeInactive || r.active)
        .map((r) => ({
          id: r.id, name: r.name, basis: r.basis, mode: r.mode,
          threshold_cents: yuan(r.thresholdYuan), threshold_qty: r.thresholdQty,
          reward_cents: yuan(r.rewardYuan), rate_bp: r.rateBp, active: r.active,
          created_at: iso(r.createdAt),
        })),
    });
  }),
);

opsRouter.post(
  '/ops/save-incentive-plan',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写方案名称');
    if (!['sales', 'qty'].includes(s(b.basis))) fail('门槛口径应为 sales 或 qty');
    if (!['flat', 'percent', 'perunit'].includes(s(b.mode))) fail('奖励方式不正确');
    if (s(b.mode) === 'percent' && s(b.basis) !== 'sales') fail('按比例奖励只能用于按销售额的方案');
    if (s(b.mode) === 'perunit' && s(b.basis) !== 'qty') fail('按件计奖励只能用于按销量的方案');
    if (s(b.mode) === 'percent' && Number(b.rateBp) <= 0) fail('按比例奖励请填写奖励比例');
    if (s(b.mode) !== 'percent' && num(b.rewardYuan) <= 0) fail('请填写奖励金额');
    const values: any = {
      tenantId: tid, name: s(b.name), basis: s(b.basis), mode: s(b.mode),
      thresholdYuan: moneyStr(b.thresholdYuan), thresholdQty: Number(b.thresholdQty) || 0,
      rewardYuan: moneyStr(b.rewardYuan), rateBp: Number(b.rateBp) || 0,
      active: boolOf(b.active, true),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsIncentivePlans)
        .set(values)
        .where(and(eq(opsIncentivePlans.id, String(b.id)), eq(opsIncentivePlans.tenantId, tid)))
        .returning();
      if (!updated.length) fail('激励方案不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsIncentivePlans).values(values).returning())[0];
    }
    return res.json({
      plan: {
        id: row.id, name: row.name, basis: row.basis, mode: row.mode,
        threshold_cents: yuan(row.thresholdYuan), threshold_qty: row.thresholdQty,
        reward_cents: yuan(row.rewardYuan), rate_bp: row.rateBp, active: row.active,
        created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.post(
  '/ops/generate-incentive-payouts',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.planId) fail('缺少激励方案');
    if (!b.storeId) fail('请选择门店');
    if (!/^\d{4}-\d{2}$/.test(s(b.period))) fail('统计月份格式应为 YYYY-MM');
    if (!Array.isArray(b.staffNames) || !b.staffNames.length) fail('至少选择一位发放员工');
    const tzOff = Number(b.tzOffsetMinutes ?? 480) || 480;
    await needStore(tid, b.storeId);
    const planRows = await db
      .select()
      .from(opsIncentivePlans)
      .where(and(eq(opsIncentivePlans.id, String(b.planId)), eq(opsIncentivePlans.tenantId, tid)))
      .limit(1);
    const plan = planRows[0];
    if (!plan) fail('激励方案不存在', 404);
    if (!plan.active) fail('该激励方案已停用');
    const [yy, mm] = s(b.period).split('-').map(Number);
    const fromMs = Date.UTC(yy, mm - 1, 1) - tzOff * 60000;
    const toMs = Date.UTC(yy, mm, 1) - tzOff * 60000 - 1;
    const paidOrders = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tid), eq(orders.storeId, String(b.storeId)), eq(orders.status, 'paid'),
          sql`${orders.createdAt} >= ${new Date(fromMs)}`,
          sql`${orders.createdAt} <= ${new Date(toMs)}`,
        ),
      );
    const metricYuan = round2(paidOrders.reduce((a, o) => a + yuan(o.total), 0));
    let metricQty = 0;
    if (paidOrders.length) {
      const items = await db.select().from(orderItems).where(inArray(orderItems.orderId, paidOrders.map((o) => o.id)));
      metricQty = items.reduce((a, i) => a + i.qty, 0);
    }
    if (plan.basis === 'sales' && metricYuan < yuan(plan.thresholdYuan)) {
      fail(`该门店 ${s(b.period)} 销售额 ${metricYuan} 未达到方案门槛 ${yuan(plan.thresholdYuan)}，不能发放`);
    }
    if (plan.basis === 'qty' && metricQty < plan.thresholdQty) {
      fail(`该门店 ${s(b.period)} 销量 ${metricQty} 件未达到方案门槛 ${plan.thresholdQty} 件，不能发放`);
    }
    let amount = 0;
    if (plan.mode === 'flat') amount = yuan(plan.rewardYuan);
    else if (plan.mode === 'percent') amount = round2((metricYuan * plan.rateBp) / 10000);
    else amount = round2(metricQty * yuan(plan.rewardYuan));
    if (amount <= 0) fail('按方案算出的奖励金额为 0，未生成发放记录');
    const names = await storeNames(tid);
    const created: any[] = await db.transaction(async (tx) => {
      const out: any[] = [];
      for (const name of b.staffNames.map((x: any) => s(x)).filter(Boolean)) {
        const row = (
          await tx
            .insert(opsIncentivePayouts)
            .values({
              tenantId: tid, planId: plan.id, planName: plan.name, storeId: String(b.storeId),
              staffName: name, period: s(b.period), metricYuan: moneyStr(metricYuan),
              metricQty, amountYuan: moneyStr(amount),
              accountId: b.accountId ? String(b.accountId) : null, note: s(b.note),
            })
            .returning()
        )[0];
        // 发放口径为门店团队业绩：每位员工各发一份，各记一笔「销售激励支出」流水
        await postFlow(tx, {
          tenantId: tid, storeId: String(b.storeId), accountId: b.accountId ? String(b.accountId) : null,
          direction: 'out', amount, category: '销售激励支出', sourceType: 'incentive', sourceId: row.id,
          remark: `${s(b.period)} 门店业绩：销售额 ${metricYuan} / 销量 ${metricQty} 件 · ${plan.name} · ${name}`,
        });
        out.push(row);
      }
      return out;
    });
    return res.json({
      metric_cents: metricYuan, metric_qty: metricQty, amount_each_cents: amount,
      payouts: created.map((r) => payoutRow(r, names)),
    });
  }),
);

opsRouter.get(
  '/ops/list-incentive-payouts',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsIncentivePayouts.tenantId, tid)];
    if (req.query.planId) conds.push(eq(opsIncentivePayouts.planId, String(req.query.planId)));
    if (s(req.query.period)) conds.push(eq(opsIncentivePayouts.period, s(req.query.period)));
    const rows = await db
      .select()
      .from(opsIncentivePayouts)
      .where(and(...conds))
      .orderBy(desc(opsIncentivePayouts.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    return res.json({
      payouts: rows.map((r) => payoutRow(r, names)),
      total_cents: round2(rows.reduce((a, r) => a + yuan(r.amountYuan), 0)),
    });
  }),
);

/* ---------------- 门店运营：高峰/暂离/签到/陈列/乐捐 ---------------- */
opsRouter.get(
  '/ops/list-peak-configs',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsPeakConfigs.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsPeakConfigs.storeId, String(req.query.storeId)));
    const rows = await db.select().from(opsPeakConfigs).where(and(...conds)).orderBy(opsPeakConfigs.createdAt);
    const names = await storeNames(tid);
    return res.json({
      configs: rows.map((r) => ({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        start_time: r.startTime, end_time: r.endTime, threshold_count: r.thresholdCount,
        note: r.note, active: r.active, created_at: iso(r.createdAt),
      })),
    });
  }),
);

opsRouter.post(
  '/ops/save-peak-config',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId) fail('请选择门店');
    if (!s(b.startTime) || !s(b.endTime)) fail('请填写高峰时段');
    const threshold = Number(b.thresholdCount);
    if (!Number.isInteger(threshold) || threshold < 1) fail('客流预警阈值应为正整数');
    await needStore(tid, b.storeId);
    const values: any = {
      tenantId: tid, storeId: String(b.storeId), startTime: s(b.startTime), endTime: s(b.endTime),
      thresholdCount: threshold, note: s(b.note), active: boolOf(b.active, true),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsPeakConfigs)
        .set(values)
        .where(and(eq(opsPeakConfigs.id, String(b.id)), eq(opsPeakConfigs.tenantId, tid)))
        .returning();
      if (!updated.length) fail('高峰预警配置不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsPeakConfigs).values(values).returning())[0];
    }
    return res.json({
      config: {
        id: row.id, store_id: row.storeId, start_time: row.startTime, end_time: row.endTime,
        threshold_count: row.thresholdCount, note: row.note, active: row.active, created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.get(
  '/ops/list-leaves',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const tzOff = Number(req.query.tzOffsetMinutes ?? 480) || 480;
    const conds: any[] = [eq(opsLeaves.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsLeaves.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(opsLeaves)
      .where(and(...conds))
      .orderBy(desc(opsLeaves.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    const now = Date.now();
    const todayK = dayKey(now, tzOff);
    const todayRows = rows.filter((r) => dayKey(r.startAt, tzOff) === todayK);
    return res.json({
      leaves: rows.map((r) => ({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        staff_name: r.staffName, reason: r.reason, start_at: r.startAt, end_at: r.endAt ?? null,
        away: r.endAt == null, created_at: iso(r.createdAt),
      })),
      away_count: rows.filter((r) => r.endAt == null).length,
      today_count: todayRows.length,
      today_minutes: Math.round(
        todayRows.reduce((a, r) => a + ((r.endAt ?? now) - r.startAt), 0) / 60000,
      ),
    });
  }),
);

opsRouter.post(
  '/ops/start-leave',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId) fail('请选择门店');
    if (!s(b.staffName)) fail('请填写暂离员工');
    await needStore(tid, b.storeId);
    const row = (
      await db
        .insert(opsLeaves)
        .values({
          tenantId: tid, storeId: String(b.storeId), staffName: s(b.staffName),
          reason: s(b.reason), startAt: b.startAt ? Number(b.startAt) : Date.now(),
        })
        .returning()
    )[0];
    return res.json({
      leave: {
        id: row.id, store_id: row.storeId, staff_name: row.staffName, reason: row.reason,
        start_at: row.startAt, end_at: row.endAt ?? null, created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.post(
  '/ops/end-leave',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少暂离登记');
    const updated = await db
      .update(opsLeaves)
      .set({ endAt: Date.now() })
      .where(and(eq(opsLeaves.id, String(b.id)), eq(opsLeaves.tenantId, tid)))
      .returning();
    if (!updated.length) fail('暂离登记不存在', 404);
    const row = updated[0];
    return res.json({
      leave: {
        id: row.id, store_id: row.storeId, staff_name: row.staffName, reason: row.reason,
        start_at: row.startAt, end_at: row.endAt ?? null, created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.get(
  '/ops/list-checkins',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsCheckins.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsCheckins.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(opsCheckins)
      .where(and(...conds))
      .orderBy(desc(opsCheckins.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    return res.json({
      checkins: rows.map((r) => ({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        staff_name: r.staffName, place: r.place, purpose: r.purpose, note: r.note,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

opsRouter.post(
  '/ops/save-checkin',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId) fail('请选择门店');
    if (!s(b.staffName)) fail('请填写签到员工');
    if (!s(b.place)) fail('请填写签到地点');
    await needStore(tid, b.storeId);
    const row = (
      await db
        .insert(opsCheckins)
        .values({
          tenantId: tid, storeId: String(b.storeId), staffName: s(b.staffName),
          place: s(b.place), purpose: s(b.purpose), note: s(b.note),
        })
        .returning()
    )[0];
    return res.json({
      checkin: {
        id: row.id, store_id: row.storeId, staff_name: row.staffName, place: row.place,
        purpose: row.purpose, note: row.note, created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.get(
  '/ops/list-display-items',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(opsDisplayItems).where(eq(opsDisplayItems.tenantId, tid)).orderBy(opsDisplayItems.createdAt);
    const includeInactive = boolOf(req.query.includeInactive, true);
    return res.json({
      items: rows
        .filter((r) => includeInactive || r.active)
        .map((r) => ({ id: r.id, name: r.name, spec: r.spec, note: r.note, active: r.active, created_at: iso(r.createdAt) })),
    });
  }),
);

opsRouter.post(
  '/ops/save-display-item',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写物料名称');
    const values: any = { tenantId: tid, name: s(b.name), spec: s(b.spec), note: s(b.note), active: boolOf(b.active, true) };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsDisplayItems)
        .set(values)
        .where(and(eq(opsDisplayItems.id, String(b.id)), eq(opsDisplayItems.tenantId, tid)))
        .returning();
      if (!updated.length) fail('陈列物料不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsDisplayItems).values(values).returning())[0];
    }
    return res.json({ item: { id: row.id, name: row.name, spec: row.spec, note: row.note, active: row.active, created_at: iso(row.createdAt) } });
  }),
);

opsRouter.get(
  '/ops/list-display-checks',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsDisplayChecks.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsDisplayChecks.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(opsDisplayChecks)
      .where(and(...conds))
      .orderBy(desc(opsDisplayChecks.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    return res.json({
      checks: rows.map((r) => ({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        checker_name: r.checkerName, results: parseJson(r.results, []), note: r.note,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

opsRouter.post(
  '/ops/save-display-check',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId) fail('请选择门店');
    if (!s(b.checkerName)) fail('请填写检查人');
    if (!Array.isArray(b.results) || !b.results.length) fail('请填写逐项检查结果');
    await needStore(tid, b.storeId);
    const items = await db.select().from(opsDisplayItems).where(eq(opsDisplayItems.tenantId, tid));
    const byId = new Map(items.map((i) => [i.id, i]));
    const results = b.results.map((it: any) => {
      const item = byId.get(String(it.itemId));
      if (!item) fail('陈列物料不存在或不属于当前商户', 403);
      return { item_id: item.id, item_name: item.name, ok: !!it.ok, note: s(it.note) };
    });
    const row = (
      await db
        .insert(opsDisplayChecks)
        .values({
          tenantId: tid, storeId: String(b.storeId), checkerName: s(b.checkerName),
          results: JSON.stringify(results), note: s(b.note),
        })
        .returning()
    )[0];
    return res.json({
      check: {
        id: row.id, store_id: row.storeId, checker_name: row.checkerName,
        results, note: row.note, created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.get(
  '/ops/list-donations',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsDonations.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsDonations.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(opsDonations)
      .where(and(...conds))
      .orderBy(desc(opsDonations.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    const inSum = rows.filter((r) => r.direction === 'in').reduce((a, r) => a + yuan(r.amountYuan), 0);
    const outSum = rows.filter((r) => r.direction === 'out').reduce((a, r) => a + yuan(r.amountYuan), 0);
    return res.json({
      donations: rows.map((r) => ({
        id: r.id, store_id: r.storeId, store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        direction: r.direction, person_name: r.personName, amount_cents: yuan(r.amountYuan),
        account_id: r.accountId, reason: r.reason, created_at: iso(r.createdAt),
      })),
      in_cents: round2(inSum),
      out_cents: round2(outSum),
      balance_cents: round2(inSum - outSum),
    });
  }),
);

opsRouter.post(
  '/ops/save-donation',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!['in', 'out'].includes(s(b.direction))) fail('乐捐方向应为 in 或 out');
    if (!s(b.personName)) fail('请填写人员');
    const amount = round2(num(b.amountYuan));
    if (amount <= 0) fail('乐捐金额必须大于 0');
    if (b.storeId) await needStore(tid, b.storeId);
    const row = await db.transaction(async (tx) => {
      const inserted = (
        await tx
          .insert(opsDonations)
          .values({
            tenantId: tid, storeId: b.storeId ? String(b.storeId) : null,
            direction: s(b.direction), personName: s(b.personName), amountYuan: moneyStr(amount),
            accountId: b.accountId ? String(b.accountId) : null, reason: s(b.reason),
          })
          .returning()
      )[0];
      await postFlow(tx, {
        tenantId: tid, storeId: b.storeId ? String(b.storeId) : null,
        accountId: b.accountId ? String(b.accountId) : null,
        direction: s(b.direction) as 'in' | 'out', amount,
        category: s(b.direction) === 'in' ? '乐捐收入' : '乐捐支出',
        sourceType: 'donation', sourceId: inserted.id,
        remark: `${s(b.personName)}：${s(b.reason)}`,
      });
      return inserted;
    });
    return res.json({
      donation: {
        id: row.id, store_id: row.storeId, direction: row.direction, person_name: row.personName,
        amount_cents: yuan(row.amountYuan), account_id: row.accountId, reason: row.reason,
        created_at: iso(row.createdAt),
      },
    });
  }),
);

/* ---------------- 任务 / 兼职 / 三方商户 ---------------- */
opsRouter.get(
  '/ops/list-tasks',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsTasks.tenantId, tid)];
    const status = s(req.query.status) || 'all';
    if (status !== 'all') conds.push(eq(opsTasks.status, status));
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(opsTasks.storeId, String(req.query.storeId)));
    const all = await db.select().from(opsTasks).where(eq(opsTasks.tenantId, tid));
    const rows = await db
      .select()
      .from(opsTasks)
      .where(and(...conds))
      .orderBy(desc(opsTasks.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    const now = Date.now();
    return res.json({
      tasks: rows.map((r) => ({
        id: r.id, title: r.title, detail: r.detail, assignee_name: r.assigneeName,
        store_id: r.storeId, store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        due_at: r.dueAt ?? null, status: r.status,
        completed_at: r.completedAt ?? null, complete_note: r.completeNote,
        overdue: r.status !== 'done' && r.dueAt != null && r.dueAt < now,
        created_at: iso(r.createdAt),
      })),
      todo_count: all.filter((r) => r.status === 'todo').length,
      doing_count: all.filter((r) => r.status === 'doing').length,
      done_count: all.filter((r) => r.status === 'done').length,
    });
  }),
);

opsRouter.post(
  '/ops/save-task',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.title)) fail('请填写任务标题');
    if (!s(b.assigneeName)) fail('请填写负责人');
    if (b.storeId) await needStore(tid, b.storeId);
    const values: any = {
      tenantId: tid, title: s(b.title), detail: s(b.detail), assigneeName: s(b.assigneeName),
      storeId: b.storeId ? String(b.storeId) : null,
      dueAt: b.dueAt ? Number(b.dueAt) : null,
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsTasks)
        .set(values)
        .where(and(eq(opsTasks.id, String(b.id)), eq(opsTasks.tenantId, tid)))
        .returning();
      if (!updated.length) fail('任务不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsTasks).values({ ...values, status: 'todo' }).returning())[0];
    }
    return res.json({
      task: {
        id: row.id, title: row.title, detail: row.detail, assignee_name: row.assigneeName,
        store_id: row.storeId, due_at: row.dueAt ?? null, status: row.status,
        completed_at: row.completedAt ?? null, complete_note: row.completeNote,
        created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.post(
  '/ops/set-task-status',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少任务');
    if (!['todo', 'doing', 'done'].includes(s(b.status))) fail('任务状态不正确');
    const patch: any = { status: s(b.status) };
    if (s(b.status) === 'done') {
      patch.completedAt = Date.now();
      patch.completeNote = s(b.completeNote);
    } else {
      patch.completedAt = null;
      patch.completeNote = '';
    }
    const updated = await db
      .update(opsTasks)
      .set(patch)
      .where(and(eq(opsTasks.id, String(b.id)), eq(opsTasks.tenantId, tid)))
      .returning();
    if (!updated.length) fail('任务不存在', 404);
    const row = updated[0];
    return res.json({
      task: {
        id: row.id, title: row.title, detail: row.detail, assignee_name: row.assigneeName,
        store_id: row.storeId, due_at: row.dueAt ?? null, status: row.status,
        completed_at: row.completedAt ?? null, complete_note: row.completeNote,
        created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.get(
  '/ops/list-pt-activities',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(opsPtActivities).where(eq(opsPtActivities.tenantId, tid)).orderBy(desc(opsPtActivities.createdAt));
    const names = await storeNames(tid);
    return res.json({
      activities: rows.map((r) => ({
        id: r.id, title: r.title, store_id: r.storeId,
        store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        work_date: r.workDate, headcount: r.headcount, pay_note: r.payNote,
        status: r.status, note: r.note, created_at: iso(r.createdAt),
      })),
    });
  }),
);

opsRouter.post(
  '/ops/save-pt-activity',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.title)) fail('请填写活动标题');
    if (b.storeId) await needStore(tid, b.storeId);
    const values: any = {
      tenantId: tid, title: s(b.title), storeId: b.storeId ? String(b.storeId) : null,
      workDate: s(b.workDate), headcount: Number(b.headcount) || 0, payNote: s(b.payNote),
      status: s(b.status) || 'recruiting', note: s(b.note),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsPtActivities)
        .set(values)
        .where(and(eq(opsPtActivities.id, String(b.id)), eq(opsPtActivities.tenantId, tid)))
        .returning();
      if (!updated.length) fail('兼职活动不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsPtActivities).values(values).returning())[0];
    }
    return res.json({
      activity: {
        id: row.id, title: row.title, store_id: row.storeId, work_date: row.workDate,
        headcount: row.headcount, pay_note: row.payNote, status: row.status,
        note: row.note, created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.get(
  '/ops/list-parttimers',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(opsParttimers).where(eq(opsParttimers.tenantId, tid)).orderBy(opsParttimers.createdAt);
    const includeInactive = boolOf(req.query.includeInactive, true);
    return res.json({
      parttimers: rows
        .filter((r) => includeInactive || r.active)
        .map((r) => ({
          id: r.id, name: r.name, phone: r.phone, skills: r.skills,
          available_time: r.availableTime, note: r.note, active: r.active,
          created_at: iso(r.createdAt),
        })),
    });
  }),
);

opsRouter.post(
  '/ops/save-parttimer',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写兼职人员姓名');
    const values: any = {
      tenantId: tid, name: s(b.name), phone: s(b.phone), skills: s(b.skills),
      availableTime: s(b.availableTime), note: s(b.note), active: boolOf(b.active, true),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsParttimers)
        .set(values)
        .where(and(eq(opsParttimers.id, String(b.id)), eq(opsParttimers.tenantId, tid)))
        .returning();
      if (!updated.length) fail('兼职人员不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsParttimers).values(values).returning())[0];
    }
    return res.json({
      parttimer: {
        id: row.id, name: row.name, phone: row.phone, skills: row.skills,
        available_time: row.availableTime, note: row.note, active: row.active,
        created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.get(
  '/ops/list-third-merchants',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(opsThirdMerchants).where(eq(opsThirdMerchants.tenantId, tid)).orderBy(opsThirdMerchants.createdAt);
    const allOrders = await db.select().from(opsThirdOrders).where(eq(opsThirdOrders.tenantId, tid));
    const includeInactive = boolOf(req.query.includeInactive, true);
    return res.json({
      merchants: rows
        .filter((r) => includeInactive || r.active)
        .map((r) => {
          const mine = allOrders.filter((o) => o.merchantId === r.id && o.status !== 'cancelled');
          return {
            id: r.id, name: r.name, channel: r.channel, contact: r.contact, phone: r.phone,
            note: r.note, active: r.active, order_count: mine.length,
            total_cents: round2(mine.reduce((a, o) => a + yuan(o.amountYuan), 0)),
            created_at: iso(r.createdAt),
          };
        }),
    });
  }),
);

opsRouter.post(
  '/ops/save-third-merchant',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写三方商户名称');
    const values: any = {
      tenantId: tid, name: s(b.name), channel: s(b.channel), contact: s(b.contact),
      phone: s(b.phone), note: s(b.note), active: boolOf(b.active, true),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsThirdMerchants)
        .set(values)
        .where(and(eq(opsThirdMerchants.id, String(b.id)), eq(opsThirdMerchants.tenantId, tid)))
        .returning();
      if (!updated.length) fail('三方商户不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsThirdMerchants).values(values).returning())[0];
    }
    return res.json({
      merchant: {
        id: row.id, name: row.name, channel: row.channel, contact: row.contact,
        phone: row.phone, note: row.note, active: row.active, created_at: iso(row.createdAt),
      },
    });
  }),
);

opsRouter.get(
  '/ops/list-third-orders',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(opsThirdOrders.tenantId, tid)];
    if (req.query.merchantId) conds.push(eq(opsThirdOrders.merchantId, String(req.query.merchantId)));
    const status = s(req.query.status) || 'all';
    if (status !== 'all') conds.push(eq(opsThirdOrders.status, status));
    const rows = await db
      .select()
      .from(opsThirdOrders)
      .where(and(...conds))
      .orderBy(desc(opsThirdOrders.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    return res.json({
      orders: rows.map((r) => ({
        id: r.id, merchant_id: r.merchantId, merchant_name: r.merchantName,
        store_id: r.storeId, store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        external_no: r.externalNo, customer_name: r.customerName, customer_phone: r.customerPhone,
        product_desc: r.productDesc, amount_cents: yuan(r.amountYuan), status: r.status,
        note: r.note, created_at: iso(r.createdAt),
      })),
      total_cents: round2(rows.filter((r) => r.status !== 'cancelled').reduce((a, r) => a + yuan(r.amountYuan), 0)),
    });
  }),
);

opsRouter.post(
  '/ops/save-third-order',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.merchantId) fail('请选择三方商户');
    const m = await db
      .select()
      .from(opsThirdMerchants)
      .where(and(eq(opsThirdMerchants.id, String(b.merchantId)), eq(opsThirdMerchants.tenantId, tid)))
      .limit(1);
    if (!m.length) fail('三方商户不存在或不属于当前商户', 403);
    if (b.storeId) await needStore(tid, b.storeId);
    const values: any = {
      tenantId: tid, merchantId: String(b.merchantId), merchantName: m[0].name,
      storeId: b.storeId ? String(b.storeId) : null, externalNo: s(b.externalNo),
      customerName: s(b.customerName), customerPhone: s(b.customerPhone),
      productDesc: s(b.productDesc), amountYuan: moneyStr(b.amountYuan),
      status: s(b.status) || 'pending', note: s(b.note),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(opsThirdOrders)
        .set(values)
        .where(and(eq(opsThirdOrders.id, String(b.id)), eq(opsThirdOrders.tenantId, tid)))
        .returning();
      if (!updated.length) fail('三方订单不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(opsThirdOrders).values(values).returning())[0];
    }
    return res.json({
      order: {
        id: row.id, merchant_id: row.merchantId, merchant_name: row.merchantName,
        store_id: row.storeId, external_no: row.externalNo, customer_name: row.customerName,
        customer_phone: row.customerPhone, product_desc: row.productDesc,
        amount_cents: yuan(row.amountYuan), status: row.status, note: row.note,
        created_at: iso(row.createdAt),
      },
    });
  }),
);

/* ---------------- 运营概览与全平台汇总 ---------------- */
opsRouter.get(
  '/ops/get-ops-stats',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const comps = await db.select().from(opsComplaints).where(eq(opsComplaints.tenantId, tid));
    const revs = await db.select().from(opsReviews).where(eq(opsReviews.tenantId, tid));
    const insps = await db.select().from(opsInspections).where(eq(opsInspections.tenantId, tid));
    const tasks = await db.select().from(opsTasks).where(eq(opsTasks.tenantId, tid));
    const rects = await db.select().from(opsRectifications).where(eq(opsRectifications.tenantId, tid));
    const payouts = await db.select().from(opsIncentivePayouts).where(eq(opsIncentivePayouts.tenantId, tid));
    const dons = await db.select().from(opsDonations).where(eq(opsDonations.tenantId, tid));
    const thirds = await db.select().from(opsThirdOrders).where(eq(opsThirdOrders.tenantId, tid));
    const donIn = dons.filter((r) => r.direction === 'in').reduce((a, r) => a + yuan(r.amountYuan), 0);
    const donOut = dons.filter((r) => r.direction === 'out').reduce((a, r) => a + yuan(r.amountYuan), 0);
    return res.json({
      pending_complaints: comps.filter((r) => r.status === 'pending').length,
      review_count: revs.length,
      review_avg: revs.length ? round2(revs.reduce((a, r) => a + r.rating, 0) / revs.length) : 0,
      inspection_count: insps.length,
      open_tasks: tasks.filter((r) => r.status !== 'done').length,
      todo_task_count: tasks.filter((r) => r.status === 'todo').length,
      pending_rectification_count: rects.filter((r) => r.status !== 'done').length,
      incentive_paid_cents: round2(payouts.reduce((a, r) => a + yuan(r.amountYuan), 0)),
      donation_balance_cents: round2(donIn - donOut),
      third_pending: thirds.filter((r) => r.status === 'pending').length,
    });
  }),
);

opsRouter.get(
  '/ops/get-platform-ops-stats',
  wrap(async (req, res) => {
    if (!superOnly(req, res)) return;
    const tenantRows = await db.select().from(tenants).orderBy(tenants.createdAt);
    const out: any[] = [];
    for (const t of tenantRows) {
      const comps = await db.select().from(opsComplaints).where(eq(opsComplaints.tenantId, t.id));
      const revs = await db.select().from(opsReviews).where(eq(opsReviews.tenantId, t.id));
      const insps = await db.select().from(opsInspections).where(eq(opsInspections.tenantId, t.id));
      const payouts = await db.select().from(opsIncentivePayouts).where(eq(opsIncentivePayouts.tenantId, t.id));
      const dons = await db.select().from(opsDonations).where(eq(opsDonations.tenantId, t.id));
      const tasks = await db.select().from(opsTasks).where(eq(opsTasks.tenantId, t.id));
      const thirds = await db.select().from(opsThirdOrders).where(eq(opsThirdOrders.tenantId, t.id));
      const validThirds = thirds.filter((r) => r.status !== 'cancelled');
      const donIn = dons.filter((r) => r.direction === 'in').reduce((a, r) => a + yuan(r.amountYuan), 0);
      const donOut = dons.filter((r) => r.direction === 'out').reduce((a, r) => a + yuan(r.amountYuan), 0);
      out.push({
        id: t.id, name: t.name,
        complaint_count: comps.length,
        pending_complaints: comps.filter((r) => r.status === 'pending').length,
        review_count: revs.length,
        review_avg: revs.length ? round2(revs.reduce((a, r) => a + r.rating, 0) / revs.length) : 0,
        inspection_count: insps.length,
        incentive_cents: round2(payouts.reduce((a, r) => a + yuan(r.amountYuan), 0)),
        donation_balance_cents: round2(donIn - donOut),
        open_tasks: tasks.filter((r) => r.status !== 'done').length,
        third_order_count: validThirds.length,
        third_amount_cents: round2(validThirds.reduce((a, r) => a + yuan(r.amountYuan), 0)),
      });
    }
    return res.json({
      total_pending_complaints: out.reduce((a, t) => a + t.pending_complaints, 0),
      total_incentive_cents: round2(out.reduce((a, t) => a + t.incentive_cents, 0)),
      tenants: out,
    });
  }),
);
