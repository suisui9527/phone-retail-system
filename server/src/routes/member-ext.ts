/**
 * member-ext.ts — 会员优化模块（v26 同步，21 个接口）。
 * 挂载方式（由统筹在 routes.ts 做）：app.use('/api', memberExtRouter)，本文件内路径已含 /members-ext 前缀。
 * 金额单位：出入参一律用元（number，保留 2 位小数）；规格书中 *_cents 命名的响应字段值也为元，
 * 与 artifact 的“分”单位不同（边界已 ÷100 换算），见 ENDPOINTS-member-ext.md。
 * 本次调整（用户决定）：附件/照片上传不同步——submitMemberCert 不上传认证照片，photo_key/photo_url
 * 恒为空；本文件不引用 server/src/lib/storage.ts。认证申请与审核流程完整保留。
 * 另注：限时购任务（code=flash）的服务端核验依赖营销模块 mkt_flash_records 表，该表尚未进
 * schema，本次暂按“无行为数据源、由门店核对后登记”处理（与 browse/quiz 同口径），营销模块
 * 落地后补核验；profile/address/firstbuy 按档案与订单真实核验。
 */
import { and, desc, eq } from 'drizzle-orm';
import express, { Request, Response } from 'express';
import { num, requireAuth, round2 } from '../auth';
import { db } from '../db';
import {
  memberCerts,
  memberPointsFlows,
  memberTaskDefs,
  memberTaskRecords,
  members,
  orders,
  rvConfigs,
  rvDetails,
  rvScheduleRules,
  rvTasks,
  stores,
} from '../db/schema';
import { fail, msToDate, tenant, wrap } from './common';

export const memberExtRouter = express.Router();
memberExtRouter.use(requireAuth);

const s = (v: any): string => String(v ?? '').trim();
const iso = (d: any): string => (d ? new Date(d).toISOString() : '');
const yuan = (v: any): number => round2(num(v));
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
async function needMember(tid: string, memberId: any): Promise<any> {
  const rows = await db
    .select()
    .from(members)
    .where(and(eq(members.id, String(memberId)), eq(members.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('会员不存在或不属于当前商户', 403);
  return rows[0];
}

const DEFAULT_MEMBER_TASKS = [
  { code: 'profile', name: '完善个人信息', category: 'basic', conditionText: '完善性别、生日', rewardPoints: 100, sortOrder: 1 },
  { code: 'address', name: '完善收货地址', category: 'basic', conditionText: '填写收货地址', rewardPoints: 50, sortOrder: 2 },
  { code: 'firstbuy', name: '首次移动端购买', category: 'basic', conditionText: '首次使用移动端购买商品', rewardPoints: 50, sortOrder: 3 },
  { code: 'browse', name: '浏览商品', category: 'daily', conditionText: '浏览任意 3 个商品，每日限完成 1 次', rewardPoints: 5, sortOrder: 4 },
  { code: 'quiz', name: '完成答题', category: 'daily', conditionText: '完成 5 道题，每日限完成 1 次', rewardPoints: 15, sortOrder: 5 },
  { code: 'flash', name: '完成限时购', category: 'advanced', conditionText: '完成一次限时购', rewardPoints: 10, sortOrder: 6 },
];

async function ensureMemberTaskDefs(tid: string): Promise<any[]> {
  const rows = await db.select().from(memberTaskDefs).where(eq(memberTaskDefs.tenantId, tid));
  if (rows.length > 0) return rows.sort((a, b) => a.sortOrder - b.sortOrder);
  const inserted: any[] = [];
  for (const t of DEFAULT_MEMBER_TASKS) {
    const r = (
      await db
        .insert(memberTaskDefs)
        .values({
          tenantId: tid, code: t.code, name: t.name, category: t.category,
          conditionText: t.conditionText, rewardPoints: t.rewardPoints, sortOrder: t.sortOrder,
        })
        .returning()
    )[0];
    inserted.push(r);
  }
  return inserted.sort((a, b) => a.sortOrder - b.sortOrder);
}
function taskDefRow(d: any) {
  return {
    id: d.id, code: d.code, name: d.name, category: d.category,
    condition_text: d.conditionText, reward_points: d.rewardPoints, active: d.active,
  };
}

/* ---------------- 会员看板 ---------------- */
memberExtRouter.get(
  '/members-ext/get-member-board',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const tzOff = Number(req.query.tzOffsetMinutes ?? 480) || 480;
    const fromMs = Number(req.query.fromMs ?? 0) || 0;
    const toMs = Number(req.query.toMs ?? 0) || 0;
    const storeId = req.query.storeId && String(req.query.storeId) !== 'all' ? String(req.query.storeId) : null;
    const allMembers = await db.select().from(members).where(eq(members.tenantId, tid));
    const paidOrders = await db
      .select()
      .from(orders)
      .where(and(eq(orders.tenantId, tid), eq(orders.status, 'paid')));
    const spentAll = new Map<string, { cents: number; orders: number; lastMs: number }>();
    const spentStore = new Map<string, { cents: number; orders: number; lastMs: number }>();
    for (const o of paidOrders) {
      if (!o.memberId) continue;
      const t = new Date(o.createdAt).getTime();
      const a = spentAll.get(o.memberId) ?? { cents: 0, orders: 0, lastMs: 0 };
      a.cents = round2(a.cents + yuan(o.total));
      a.orders += 1;
      a.lastMs = Math.max(a.lastMs, t);
      spentAll.set(o.memberId, a);
      if (storeId && o.storeId === storeId) {
        const x = spentStore.get(o.memberId) ?? { cents: 0, orders: 0, lastMs: 0 };
        x.cents = round2(x.cents + yuan(o.total));
        x.orders += 1;
        x.lastMs = Math.max(x.lastMs, t);
        spentStore.set(o.memberId, x);
      }
    }
    const inScope = storeId == null ? allMembers : allMembers.filter((m) => spentStore.has(m.id));
    const spentOf = (id: string) => (storeId == null ? spentAll.get(id) : spentStore.get(id));
    const now = Date.now();
    const dayMs = 86400000;
    const newMembers = inScope.filter((m) => {
      const t = new Date(m.createdAt).getTime();
      return (fromMs === 0 || t >= fromMs) && (toMs === 0 || t < toMs);
    });
    const newConsumers = newMembers.filter((m) => spentOf(m.id) != null).length;
    const active = inScope.filter((m) => {
      const x = spentOf(m.id);
      return x != null && now - x.lastMs <= 30 * dayMs;
    }).length;
    const sleeping = inScope.filter((m) => {
      const x = spentOf(m.id);
      const last = Math.max(new Date(m.createdAt).getTime(), x?.lastMs ?? 0);
      return now - last > 90 * dayMs;
    }).length;
    const dist = (labels: string[], keyOf: (m: any) => string) => {
      const counts = new Map<string, number>();
      for (const m of inScope) counts.set(keyOf(m), (counts.get(keyOf(m)) ?? 0) + 1);
      const out = labels.map((label) => ({ label, count: counts.get(label) ?? 0 }));
      for (const [label, count] of counts) if (!labels.includes(label)) out.push({ label, count });
      return out.filter((x) => x.count > 0 || labels.includes(x.label));
    };
    const ageLabel = (m: any): string => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(m.birthday || '')) return '未知';
      const [by = 0, bm = 1, bd = 1] = (m.birthday as string).split('-').map(Number);
      const nowD = new Date(now + tzOff * 60000);
      let age = nowD.getUTCFullYear() - by;
      if (nowD.getUTCMonth() + 1 < bm || (nowD.getUTCMonth() + 1 === bm && nowD.getUTCDate() < bd)) age -= 1;
      if (age < 0 || age > 120) return '未知';
      if (age < 18) return '18岁以下';
      if (age <= 25) return '18–25岁';
      if (age <= 35) return '26–35岁';
      if (age <= 45) return '36–45岁';
      if (age <= 55) return '46–55岁';
      return '56岁以上';
    };
    const consumers = inScope.filter((m) => spentOf(m.id) != null);
    const consumerSpent = round2(consumers.reduce((a, m) => a + (spentOf(m.id)?.cents ?? 0), 0));
    const consumerOrders = consumers.reduce((a, m) => a + (spentOf(m.id)?.orders ?? 0), 0);
    const levelMap = new Map<string, { count: number; spent_cents: number }>();
    for (const m of consumers) {
      const e = levelMap.get(m.tier) ?? { count: 0, spent_cents: 0 };
      e.count += 1;
      e.spent_cents = round2(e.spent_cents + (spentOf(m.id)?.cents ?? 0));
      levelMap.set(m.tier, e);
    }
    const tagMap = new Map<string, { member_count: number; consumer_count: number; spent_cents: number }>();
    for (const m of inScope) {
      const tags = (m.tags || '').split(/[,，、]/).map((t: string) => t.trim()).filter(Boolean);
      for (const tag of tags) {
        const e = tagMap.get(tag) ?? { member_count: 0, consumer_count: 0, spent_cents: 0 };
        e.member_count += 1;
        const x = spentOf(m.id);
        if (x) {
          e.consumer_count += 1;
          e.spent_cents = round2(e.spent_cents + x.cents);
        }
        tagMap.set(tag, e);
      }
    }
    return res.json({
      total_members: inScope.length,
      new_members: newMembers.length,
      new_conversion_pct: newMembers.length > 0 ? round2((newConsumers / newMembers.length) * 100) : 0,
      active_members: active,
      sleeping_members: sleeping,
      consumer_count: consumers.length,
      consumer_spent_cents: consumerSpent,
      consumer_order_count: consumerOrders,
      by_level: dist([], (m) => m.tier || '普通会员'),
      by_source: dist(['未标注'], (m) => s(m.source) || '未标注'),
      by_gender: dist(['男', '女', '未知'], (m) => (m.gender === '男' || m.gender === '女' ? m.gender : '未知')),
      by_age: dist(['18岁以下', '18–25岁', '26–35岁', '36–45岁', '46–55岁', '56岁以上', '未知'], ageLabel),
      consumers_by_level: [...levelMap.entries()]
        .map(([label, v]) => ({ label, count: v.count, spent_cents: v.spent_cents }))
        .sort((a, b) => b.spent_cents - a.spent_cents),
      intent: [...tagMap.entries()]
        .map(([tag, v]) => ({ tag, member_count: v.member_count, consumer_count: v.consumer_count, spent_cents: v.spent_cents }))
        .sort((a, b) => b.member_count - a.member_count),
    });
  }),
);

/* ---------------- 任务中心 ---------------- */
memberExtRouter.get(
  '/members-ext/list-member-tasks',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const defs = await ensureMemberTaskDefs(tid);
    const today = s(req.query.today);
    const states: any[] = [];
    if (req.query.memberId) {
      const member = await needMember(tid, req.query.memberId);
      const recs = await db
        .select()
        .from(memberTaskRecords)
        .where(and(eq(memberTaskRecords.tenantId, tid), eq(memberTaskRecords.memberId, member.id)))
        .orderBy(desc(memberTaskRecords.createdAt));
      for (const d of defs) {
        const mine = recs.filter((r) => r.taskDefId === d.id);
        states.push({
          task_def_id: d.id,
          done_ever: mine.length > 0,
          done_today: today !== '' && mine.some((r) => r.dayKey === today),
          last_at: mine[0] ? iso(mine[0].createdAt) : '',
        });
      }
    }
    return res.json({ tasks: defs.map(taskDefRow), states });
  }),
);

memberExtRouter.post(
  '/members-ext/update-member-task',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.taskDefId) fail('缺少任务');
    const rewardPoints = Number(b.rewardPoints);
    if (!Number.isInteger(rewardPoints) || rewardPoints < 0) fail('奖励积分应为非负整数');
    await ensureMemberTaskDefs(tid);
    const updated = await db
      .update(memberTaskDefs)
      .set({ rewardPoints, active: !!b.active })
      .where(and(eq(memberTaskDefs.id, String(b.taskDefId)), eq(memberTaskDefs.tenantId, tid)))
      .returning();
    if (!updated.length) fail('任务不存在', 404);
    return res.json({ task: taskDefRow(updated[0]) });
  }),
);

memberExtRouter.post(
  '/members-ext/complete-member-task',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.memberId) fail('缺少会员');
    if (!b.taskDefId) fail('缺少任务');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s(b.today))) fail('缺少当日日期（YYYY-MM-DD）');
    const member = await needMember(tid, b.memberId);
    const defs = await ensureMemberTaskDefs(tid);
    const def = defs.find((d) => d.id === String(b.taskDefId));
    if (!def) fail('任务不存在', 404);
    if (!def.active) fail('这个任务已停用，不能登记完成');
    const prev = await db
      .select()
      .from(memberTaskRecords)
      .where(
        and(
          eq(memberTaskRecords.tenantId, tid),
          eq(memberTaskRecords.memberId, member.id),
          eq(memberTaskRecords.taskDefId, def.id),
        ),
      );
    if (def.category === 'daily') {
      if (prev.some((r) => r.dayKey === s(b.today))) fail('这个日常任务今天已经完成过了，明天再来');
    } else if (prev.length > 0) {
      fail('这个任务已经完成过了，不能重复领取');
    }
    if (def.code === 'profile' && (!member.gender || !member.birthday)) {
      fail('会员的性别和生日还没完善，先在会员档案里补全再登记');
    }
    if (def.code === 'address' && !s(member.address)) {
      fail('会员还没填写收货地址，先在会员档案里补全再登记');
    }
    if (def.code === 'firstbuy') {
      const bought = await db
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.tenantId, tid), eq(orders.memberId, member.id), eq(orders.status, 'paid')))
        .limit(1);
      if (!bought.length) fail('会员还没有购买记录，暂不能登记首次购买任务');
    }
    // flash（限时购）核验依赖营销模块表，暂不校验，由门店核对后登记（见文件头说明）
    const newPoints = member.points + def.rewardPoints;
    const record = await db.transaction(async (tx) => {
      const rec = (
        await tx
          .insert(memberTaskRecords)
          .values({
            tenantId: tid, memberId: member.id, taskDefId: def.id,
            taskName: def.name, category: def.category,
            rewardPoints: def.rewardPoints, dayKey: s(b.today),
          })
          .returning()
      )[0];
      if (def.rewardPoints > 0) {
        await tx.update(members).set({ points: newPoints }).where(eq(members.id, member.id));
        await tx.insert(memberPointsFlows).values({
          tenantId: tid, memberId: member.id, delta: def.rewardPoints,
          balanceAfter: newPoints, source: '任务奖励', note: `完成任务「${def.name}」`,
        });
      }
      return rec;
    });
    return res.json({
      record: {
        id: record.id, member_id: record.memberId, member_name: member.name,
        member_phone: member.phone, task_def_id: record.taskDefId, task_name: record.taskName,
        category: record.category, reward_points: record.rewardPoints,
        day_key: record.dayKey, created_at: iso(record.createdAt),
      },
      points: newPoints,
    });
  }),
);

memberExtRouter.get(
  '/members-ext/list-member-task-records',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(memberTaskRecords.tenantId, tid)];
    if (req.query.memberId) conds.push(eq(memberTaskRecords.memberId, String(req.query.memberId)));
    const rows = await db
      .select()
      .from(memberTaskRecords)
      .where(and(...conds))
      .orderBy(desc(memberTaskRecords.createdAt))
      .limit(limitOf(req, 200, 500));
    const memberIds = [...new Set(rows.map((r) => r.memberId))];
    const ms = memberIds.length
      ? await db.select().from(members).where(eq(members.tenantId, tid))
      : [];
    const byId = new Map(ms.map((m) => [m.id, m]));
    return res.json({
      records: rows.map((r) => ({
        id: r.id, member_id: r.memberId, member_name: byId.get(r.memberId)?.name ?? '',
        member_phone: byId.get(r.memberId)?.phone ?? '', task_def_id: r.taskDefId,
        task_name: r.taskName, category: r.category, reward_points: r.rewardPoints,
        day_key: r.dayKey, created_at: iso(r.createdAt),
      })),
    });
  }),
);

memberExtRouter.get(
  '/members-ext/list-member-points-flows',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (!req.query.memberId) fail('请传 memberId');
    await needMember(tid, req.query.memberId);
    const rows = await db
      .select()
      .from(memberPointsFlows)
      .where(and(eq(memberPointsFlows.tenantId, tid), eq(memberPointsFlows.memberId, String(req.query.memberId))))
      .orderBy(desc(memberPointsFlows.createdAt))
      .limit(limitOf(req, 100, 200));
    return res.json({
      flows: rows.map((r) => ({
        id: r.id, member_id: r.memberId, delta: r.delta, balance_after: r.balanceAfter,
        source: r.source, note: r.note, created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 回访配置 ---------------- */
memberExtRouter.get(
  '/members-ext/list-rv-configs',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(rvConfigs.tenantId, tid)];
    if (s(req.query.kind)) conds.push(eq(rvConfigs.kind, s(req.query.kind)));
    const rows = await db.select().from(rvConfigs).where(and(...conds)).orderBy(rvConfigs.createdAt);
    return res.json({
      configs: rows.map((r) => ({
        id: r.id, kind: r.kind, name: r.name, note: r.note, active: r.active,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

memberExtRouter.post(
  '/members-ext/save-rv-config',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!['source', 'script', 'tag_type', 'tag'].includes(s(b.kind))) fail('配置类型不正确');
    if (!s(b.name)) fail('请填写名称');
    const values: any = { tenantId: tid, kind: s(b.kind), name: s(b.name), note: s(b.note), active: boolOf(b.active, true) };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(rvConfigs)
        .set(values)
        .where(and(eq(rvConfigs.id, String(b.id)), eq(rvConfigs.tenantId, tid)))
        .returning();
      if (!updated.length) fail('回访配置不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(rvConfigs).values(values).returning())[0];
    }
    return res.json({ config: { id: row.id, kind: row.kind, name: row.name, note: row.note, active: row.active, created_at: iso(row.createdAt) } });
  }),
);

memberExtRouter.post(
  '/members-ext/delete-rv-config',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少配置');
    const deleted = await db
      .delete(rvConfigs)
      .where(and(eq(rvConfigs.id, String(b.id)), eq(rvConfigs.tenantId, tid)))
      .returning();
    if (!deleted.length) fail('回访配置不存在', 404);
    return res.json({ ok: true });
  }),
);

/* ---------------- 定时回访规则 ---------------- */
memberExtRouter.get(
  '/members-ext/list-rv-schedule-rules',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(rvScheduleRules).where(eq(rvScheduleRules.tenantId, tid)).orderBy(rvScheduleRules.createdAt);
    return res.json({
      rules: rows.map((r) => ({
        id: r.id, name: r.name, cycle_text: r.cycleText, source_name: r.sourceName,
        script_name: r.scriptName, note: r.note, active: r.active, created_at: iso(r.createdAt),
      })),
    });
  }),
);

memberExtRouter.post(
  '/members-ext/save-rv-schedule-rule',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写规则名称');
    const values: any = {
      tenantId: tid, name: s(b.name), cycleText: s(b.cycleText), sourceName: s(b.sourceName),
      scriptName: s(b.scriptName), note: s(b.note), active: boolOf(b.active, true),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(rvScheduleRules)
        .set(values)
        .where(and(eq(rvScheduleRules.id, String(b.id)), eq(rvScheduleRules.tenantId, tid)))
        .returning();
      if (!updated.length) fail('定时回访规则不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(rvScheduleRules).values(values).returning())[0];
    }
    return res.json({
      rule: {
        id: row.id, name: row.name, cycle_text: row.cycleText, source_name: row.sourceName,
        script_name: row.scriptName, note: row.note, active: row.active, created_at: iso(row.createdAt),
      },
    });
  }),
);

memberExtRouter.post(
  '/members-ext/delete-rv-schedule-rule',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少规则');
    const deleted = await db
      .delete(rvScheduleRules)
      .where(and(eq(rvScheduleRules.id, String(b.id)), eq(rvScheduleRules.tenantId, tid)))
      .returning();
    if (!deleted.length) fail('定时回访规则不存在', 404);
    return res.json({ ok: true });
  }),
);

/* ---------------- 回访任务与明细 ---------------- */
memberExtRouter.get(
  '/members-ext/list-rv-tasks',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(rvTasks.tenantId, tid)];
    if (!boolOf(req.query.includeDeleted, false)) conds.push(eq(rvTasks.status, 'active'));
    const rows = await db.select().from(rvTasks).where(and(...conds)).orderBy(desc(rvTasks.createdAt));
    const fromMs = msToDate(req.query.fromMs);
    const toMs = msToDate(req.query.toMs);
    const nameKw = s(req.query.name).toLowerCase();
    const sourceKw = s(req.query.source).toLowerCase();
    const details = await db.select().from(rvDetails).where(eq(rvDetails.tenantId, tid));
    const out = [];
    for (const t of rows) {
      if (fromMs && new Date(t.createdAt).getTime() < fromMs.getTime()) continue;
      if (toMs && new Date(t.createdAt).getTime() >= toMs.getTime()) continue;
      if (nameKw && !t.name.toLowerCase().includes(nameKw)) continue;
      if (sourceKw && !t.sourceName.toLowerCase().includes(sourceKw)) continue;
      const mine = details.filter((d) => d.taskId === t.id);
      out.push({
        id: t.id, name: t.name, type: t.type, source_name: t.sourceName,
        script_name: t.scriptName, valid_from: t.validFrom, valid_to: t.validTo,
        status: t.status, assigned_count: mine.length,
        visited_count: mine.filter((d) => d.visitCount > 0).length,
        converted_count: mine.filter((d) => d.converted).length,
        created_at: iso(t.createdAt),
      });
    }
    return res.json({ tasks: out.slice(0, limitOf(req, 200, 500)) });
  }),
);

memberExtRouter.post(
  '/members-ext/save-rv-task',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写任务名称');
    if (!['intent', 'scheduled'].includes(s(b.type))) fail('任务类型应为 intent 或 scheduled');
    const values: any = {
      tenantId: tid, name: s(b.name), type: s(b.type), sourceName: s(b.sourceName),
      scriptName: s(b.scriptName), validFrom: s(b.validFrom), validTo: s(b.validTo),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(rvTasks)
        .set(values)
        .where(and(eq(rvTasks.id, String(b.id)), eq(rvTasks.tenantId, tid)))
        .returning();
      if (!updated.length) fail('回访任务不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(rvTasks).values({ ...values, status: 'active' }).returning())[0];
    }
    return res.json({ task_id: row.id });
  }),
);

memberExtRouter.post(
  '/members-ext/delete-rv-task',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少任务');
    const updated = await db
      .update(rvTasks)
      .set({ status: 'deleted' })
      .where(and(eq(rvTasks.id, String(b.id)), eq(rvTasks.tenantId, tid)))
      .returning();
    if (!updated.length) fail('回访任务不存在', 404);
    return res.json({ ok: true });
  }),
);

memberExtRouter.post(
  '/members-ext/import-rv-users',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.taskId) fail('缺少回访任务');
    if (!Array.isArray(b.rows) || !b.rows.length) fail('请提供要导入的用户');
    const task = await db
      .select()
      .from(rvTasks)
      .where(and(eq(rvTasks.id, String(b.taskId)), eq(rvTasks.tenantId, tid)))
      .limit(1);
    if (!task.length || task[0].status === 'deleted') fail('回访任务不存在', 404);
    let storeName = '';
    if (b.storeId) {
      const st = await db
        .select()
        .from(stores)
        .where(and(eq(stores.id, String(b.storeId)), eq(stores.tenantId, tid)))
        .limit(1);
      if (!st.length) fail('门店不属于当前商户', 403);
      storeName = st[0].name;
    }
    const existing = await db
      .select()
      .from(rvDetails)
      .where(and(eq(rvDetails.tenantId, tid), eq(rvDetails.taskId, task[0].id)));
    const existingMemberIds = new Set(existing.filter((d) => d.memberId).map((d) => d.memberId));
    let added = 0;
    let skipped = 0;
    for (const r of b.rows) {
      const memberId = r.memberId ? String(r.memberId) : null;
      if (memberId && existingMemberIds.has(memberId)) {
        skipped += 1;
        continue;
      }
      let name = s(r.name);
      let phone = s(r.phone);
      if (memberId) {
        const m = await db
          .select()
          .from(members)
          .where(and(eq(members.id, memberId), eq(members.tenantId, tid)))
          .limit(1);
        if (!m.length) {
          skipped += 1;
          continue;
        }
        name = name || m[0].name;
        phone = phone || m[0].phone;
      }
      if (!name && !phone) {
        skipped += 1;
        continue;
      }
      await db.insert(rvDetails).values({
        tenantId: tid, taskId: task[0].id, memberId, memberName: name, phone,
        storeId: b.storeId ? String(b.storeId) : null, storeName,
      });
      if (memberId) existingMemberIds.add(memberId);
      added += 1;
    }
    return res.json({ added, skipped });
  }),
);

memberExtRouter.get(
  '/members-ext/list-rv-details',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(rvDetails.tenantId, tid)];
    if (req.query.taskId) conds.push(eq(rvDetails.taskId, String(req.query.taskId)));
    if (req.query.memberId) conds.push(eq(rvDetails.memberId, String(req.query.memberId)));
    const rows = await db
      .select()
      .from(rvDetails)
      .where(and(...conds))
      .orderBy(desc(rvDetails.createdAt))
      .limit(limitOf(req, 500, 1000));
    return res.json({
      details: rows.map((r) => ({
        id: r.id, task_id: r.taskId, member_id: r.memberId, member_name: r.memberName,
        phone: r.phone, store_id: r.storeId, store_name: r.storeName, visitor: r.visitor,
        visited_at: r.visitedAt || 0, result: r.result, converted: r.converted,
        intent_level: r.intentLevel, tags: r.tags, visit_count: r.visitCount,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

memberExtRouter.post(
  '/members-ext/record-rv-visit',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.detailId) fail('缺少回访明细');
    const cur = await db
      .select()
      .from(rvDetails)
      .where(and(eq(rvDetails.id, String(b.detailId)), eq(rvDetails.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('回访明细不存在', 404);
    const d = cur[0];
    const updated = await db
      .update(rvDetails)
      .set({
        visitor: s(b.visitor), visitedAt: Date.now(), result: s(b.result),
        converted: !!b.converted, intentLevel: s(b.intentLevel), tags: s(b.tags),
        visitCount: d.visitCount + 1,
      })
      .where(eq(rvDetails.id, d.id))
      .returning();
    const r = updated[0];
    return res.json({
      detail: {
        id: r.id, task_id: r.taskId, member_id: r.memberId, member_name: r.memberName,
        phone: r.phone, visitor: r.visitor, visited_at: r.visitedAt || 0, result: r.result,
        converted: r.converted, intent_level: r.intentLevel, tags: r.tags,
        visit_count: r.visitCount, created_at: iso(r.createdAt),
      },
    });
  }),
);

/* ---------------- 学生 / 政企认证（无照片上传） ---------------- */
memberExtRouter.post(
  '/members-ext/submit-member-cert',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.memberId) fail('缺少会员');
    if (!['student', 'corporate'].includes(s(b.kind))) fail('认证类型应为 student 或 corporate');
    await needMember(tid, b.memberId);
    // 本次不同步照片上传：photoDataBase64 / photoFileName 等入参（如有）直接忽略，photo_key/photo_url 留空
    const row = (
      await db
        .insert(memberCerts)
        .values({
          tenantId: tid, memberId: String(b.memberId), kind: s(b.kind),
          schoolName: s(b.schoolName), certNo: s(b.certNo), enrollDate: s(b.enrollDate),
          gradDate: s(b.gradDate), education: s(b.education), companyName: s(b.companyName),
          employeeNo: s(b.employeeNo), certDate: s(b.certDate), expireDate: s(b.expireDate),
          photoKey: '', photoUrl: '', status: 'pending', rejectReason: '', reviewer: '', reviewedAt: 0,
        })
        .returning()
    )[0];
    return res.json({ cert_id: row.id });
  }),
);

memberExtRouter.get(
  '/members-ext/list-member-certs',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(memberCerts.tenantId, tid)];
    if (s(req.query.kind)) conds.push(eq(memberCerts.kind, s(req.query.kind)));
    if (s(req.query.status)) conds.push(eq(memberCerts.status, s(req.query.status)));
    if (req.query.memberId) conds.push(eq(memberCerts.memberId, String(req.query.memberId)));
    const rows = await db
      .select()
      .from(memberCerts)
      .where(and(...conds))
      .orderBy(desc(memberCerts.createdAt))
      .limit(limitOf(req, 200, 500));
    const memberIds = [...new Set(rows.map((r) => r.memberId))];
    const ms = memberIds.length ? await db.select().from(members).where(eq(members.tenantId, tid)) : [];
    const byId = new Map(ms.map((m) => [m.id, m]));
    return res.json({
      certs: rows.map((r) => {
        const m = byId.get(r.memberId);
        return {
          id: r.id, member_id: r.memberId, member_name: m?.name ?? '',
          member_phone: m?.phone ?? '', kind: r.kind, school_name: r.schoolName,
          cert_no: r.certNo, enroll_date: r.enrollDate, grad_date: r.gradDate,
          education: r.education, company_name: r.companyName, employee_no: r.employeeNo,
          cert_date: r.certDate, expire_date: r.expireDate,
          photo_key: r.photoKey, photo_url: r.photoUrl, status: r.status,
          reject_reason: r.rejectReason, reviewer: r.reviewer,
          reviewed_at: r.reviewedAt || 0, created_at: iso(r.createdAt),
        };
      }),
    });
  }),
);

memberExtRouter.post(
  '/members-ext/review-member-cert',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.certId) fail('缺少认证申请');
    if (b.approve !== true && b.approve !== false) fail('请传 approve（true/false）');
    if (b.approve === false && !s(b.rejectReason)) fail('驳回必须填写原因');
    const cur = await db
      .select()
      .from(memberCerts)
      .where(and(eq(memberCerts.id, String(b.certId)), eq(memberCerts.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('认证申请不存在', 404);
    if (cur[0].status !== 'pending') fail('该申请已审核，不能重复审核');
    const updated = await db
      .update(memberCerts)
      .set({
        status: b.approve === true ? 'approved' : 'rejected',
        rejectReason: b.approve === true ? '' : s(b.rejectReason),
        reviewer: req.user?.username ?? '', reviewedAt: Date.now(),
      })
      .where(eq(memberCerts.id, cur[0].id))
      .returning();
    const r = updated[0];
    return res.json({
      cert: {
        id: r.id, member_id: r.memberId, kind: r.kind, status: r.status,
        reject_reason: r.rejectReason, reviewer: r.reviewer,
        reviewed_at: r.reviewedAt || 0, expire_date: r.expireDate,
        created_at: iso(r.createdAt),
      },
    });
  }),
);
