/**
 * distribution.ts — 分销模块路由（v26 同步）。
 * 挂载（由统筹在 routes.ts 接入）：router.use('/distribution', distributionRouter)
 * 金额：接口一律用元（number，2 位小数）；DB 用 numeric(12,2) 元。
 * 分销与零售严格分开记账：分销出库扣本店库存、串号置 sold；欠款记 fin_bills 应收
 * （往来单位 = 分销商对应的 fin_partners，source='dist'）。
 */
import { and, desc, eq, gte, ilike, inArray, lte, or } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { requireAuth, requireSuper } from '../auth';
import { db } from '../db';
import {
  distExchanges,
  distOrderItems,
  distOrders,
  distPriceProtections,
  distRebateRules,
  distRebates,
  distReturns,
  distributors,
  finBills,
  finPartners,
  finWriteoffs,
  products,
  serials,
  stock,
  stockMovements,
  stores,
  tenants,
} from '../db/schema';
import { assertSerialSellable, express, fail, num, postFlow, round2, tenant, wrap, writeOpLog } from './common';

export const distributionRouter = express.Router();
distributionRouter.use(requireAuth);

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

function orderNo(prefix: string): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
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

async function requireDistributor(q: any, tid: string, distributorId: string) {
  const rows = await q
    .select()
    .from(distributors)
    .where(and(eq(distributors.id, distributorId), eq(distributors.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('分销商不存在', 404);
  return rows[0];
}

async function requireDistOrder(q: any, tid: string, orderId: string) {
  const rows = await q
    .select()
    .from(distOrders)
    .where(and(eq(distOrders.id, orderId), eq(distOrders.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('分销单不存在', 404);
  return rows[0];
}

/** 往来单位按名查找，不存在时新建（kind='customer'），返回 id。 */
async function findOrCreatePartner(q: any, tid: string, name: string, kind: string): Promise<string | null> {
  const rows = await q
    .select()
    .from(finPartners)
    .where(and(eq(finPartners.tenantId, tid), eq(finPartners.name, name), eq(finPartners.kind, kind)))
    .limit(1);
  if (rows.length) return rows[0].id;
  const [p] = await q.insert(finPartners).values({ tenantId: tid, name, kind }).returning();
  return p ? p.id : null;
}

/** 分销商对应的往来单位 id（建档时已同步建，无则现建）。 */
async function distPartnerId(q: any, tid: string, distributor: any): Promise<string | null> {
  if (distributor.partnerId) return distributor.partnerId;
  const pid = await findOrCreatePartner(q, tid, distributor.name, 'customer');
  if (pid) {
    await q.update(distributors).set({ partnerId: pid }).where(eq(distributors.id, distributor.id));
  }
  return pid;
}

/** 分销单欠款 = total − paid − returned。 */
const distDue = (o: any): number => round2(num(o.totalAmount) - num(o.paidAmount) - num(o.returnedAmount));

/**
 * 同步分销单的财务应收单（fin_bills，source='dist'）：
 * 欠款 > 0 时建单或把金额同步为 settled + due；欠款归 0 时把已开应收置已结。
 */
async function syncDistBill(q: any, tid: string, order: any): Promise<string | null> {
  const due = distDue(order);
  let bill: any;
  if (order.billId) {
    const rows = await q
      .select()
      .from(finBills)
      .where(and(eq(finBills.id, order.billId), eq(finBills.tenantId, tid)))
      .limit(1);
    bill = rows[0];
  }
  if (due <= 0) {
    if (bill && bill.status === 'open') {
      await q
        .update(finBills)
        .set({ settledAmount: num(bill.amount).toFixed(2), status: 'settled' })
        .where(eq(finBills.id, bill.id));
    }
    return order.billId ?? null;
  }
  const distributor = await requireDistributor(q, tid, order.distributorId);
  const partnerId = await distPartnerId(q, tid, distributor);
  if (bill && bill.status === 'open') {
    await q
      .update(finBills)
      .set({ amount: round2(num(bill.settledAmount) + due).toFixed(2) })
      .where(eq(finBills.id, bill.id));
    return bill.id;
  }
  const [created] = await q
    .insert(finBills)
    .values({
      tenantId: tid,
      storeId: order.storeId,
      partnerId,
      partnerName: order.distributorName,
      kind: 'receivable',
      amount: due.toFixed(2),
      dueDate: order.dueDate || '',
      source: 'dist',
      sourceId: order.id,
      note: `分销单 ${order.orderNo}`,
    })
    .returning();
  if (!created) return order.billId ?? null;
  await q.update(distOrders).set({ billId: created.id }).where(eq(distOrders.id, order.id));
  return created.id;
}

/**
 * 冲减某分销单的欠款（退货/换货负差价用）：先冲应收，应收不够的部分按现金退回
 * 并记「分销退款」流水。返回更新后的订单。
 */
async function offsetDistDue(
  q: any,
  tid: string,
  order: any,
  amountYuan: number,
  accountId: string | null,
  label: string,
): Promise<any> {
  if (amountYuan <= 0) return order;
  const due = Math.max(0, distDue(order));
  const fromDue = Math.min(amountYuan, due);
  const cashBack = round2(amountYuan - fromDue);
  let paid = num(order.paidAmount);
  let returned = round2(num(order.returnedAmount) + fromDue);
  if (cashBack > 0) {
    const refund = Math.min(cashBack, paid);
    if (refund > 0) {
      await postFlow(q, {
        tenantId: tid,
        storeId: order.storeId,
        accountId,
        direction: 'out',
        amount: refund,
        category: '分销退款',
        sourceType: 'dist',
        sourceId: order.id,
        remark: `${label} · 退回已收款`,
      });
      paid = round2(paid - refund);
      returned = round2(returned + refund);
    }
  }
  await q
    .update(distOrders)
    .set({ paidAmount: paid.toFixed(2), returnedAmount: returned.toFixed(2) })
    .where(eq(distOrders.id, order.id));
  const fresh = await requireDistOrder(q, tid, order.id);
  await syncDistBill(q, tid, fresh);
  return requireDistOrder(q, tid, order.id);
}

/**
 * 抵货款：把金额逐单抵到该分销商未结清的分销单上（最早的先抵）——分销单已收口径增加、
 * 对应财务应收单记一笔核销（无现金流水）。欠款不足直接报错。
 */
async function applyDistCredit(
  q: any,
  tid: string,
  distributorId: string,
  amountYuan: number,
  note: string,
): Promise<void> {
  const orders = await q
    .select()
    .from(distOrders)
    .where(
      and(eq(distOrders.tenantId, tid), eq(distOrders.distributorId, distributorId), eq(distOrders.status, 'active')),
    )
    .orderBy(distOrders.createdAt);
  const open = orders.map((o: any) => ({ o, due: distDue(o) })).filter((x: any) => x.due > 0);
  const openTotal = round2(open.reduce((a: number, x: any) => a + x.due, 0));
  if (openTotal < amountYuan) {
    fail(`该分销商未结分销欠款只有 ${openTotal} 元，不够抵扣 ${amountYuan} 元，可改选「打款」处理`);
  }
  let left = amountYuan;
  for (const { o, due } of open) {
    if (left <= 0) break;
    const take = Math.min(left, due);
    const billId = await syncDistBill(q, tid, o);
    if (billId) {
      const bills = await q
        .select()
        .from(finBills)
        .where(and(eq(finBills.id, billId), eq(finBills.tenantId, tid)))
        .limit(1);
      const bill = bills[0];
      if (bill && bill.status === 'open') {
        await q.insert(finWriteoffs).values({
          tenantId: tid,
          billId: bill.id,
          accountId: null,
          amount: take.toFixed(2),
          note,
        });
        const settled = round2(num(bill.settledAmount) + take);
        await q
          .update(finBills)
          .set({ settledAmount: settled.toFixed(2), status: settled >= num(bill.amount) ? 'settled' : 'open' })
          .where(eq(finBills.id, bill.id));
      }
    }
    await q
      .update(distOrders)
      .set({ paidAmount: round2(num(o.paidAmount) + take).toFixed(2) })
      .where(eq(distOrders.id, o.id));
    left = round2(left - take);
  }
}

/** 某分销商在统计期内的分销业绩（净额：分销单总额 − 退货；销量同理）。 */
async function distPeriodSales(
  q: any,
  tid: string,
  distributorId: string,
  fromMs: number,
  toMs: number,
): Promise<{ sales: number; qty: number }> {
  const conds: any[] = [
    eq(distOrders.tenantId, tid),
    eq(distOrders.distributorId, distributorId),
    eq(distOrders.status, 'active'),
  ];
  if (fromMs > 0) conds.push(gte(distOrders.createdAt, new Date(fromMs)));
  if (toMs > 0) conds.push(lte(distOrders.createdAt, new Date(toMs)));
  const orderRows = await q.select().from(distOrders).where(and(...conds));
  let sales = round2(orderRows.reduce((a: number, o: any) => a + num(o.totalAmount) - num(o.returnedAmount), 0));
  let qty = 0;
  if (orderRows.length > 0) {
    const items = await q
      .select()
      .from(distOrderItems)
      .where(inArray(distOrderItems.orderId, orderRows.map((o: any) => o.id)));
    qty = items.reduce((a: number, i: any) => a + num(i.qty), 0);
    const rets = await q
      .select()
      .from(distReturns)
      .where(and(eq(distReturns.tenantId, tid), eq(distReturns.distributorId, distributorId)));
    qty -= rets
      .filter(
        (r: any) =>
          (fromMs <= 0 || new Date(r.createdAt).getTime() >= fromMs) &&
          (toMs <= 0 || new Date(r.createdAt).getTime() < toMs),
      )
      .reduce((a: number, r: any) => a + num(r.qty), 0);
  }
  if (sales < 0) sales = 0;
  if (qty < 0) qty = 0;
  return { sales, qty };
}

/** 库存增减（无库存行时建行；只在数量充足时由调用方保证不为负）。 */
async function stockDelta(
  q: any,
  tid: string,
  storeId: string,
  productId: string,
  delta: number,
): Promise<void> {
  const rows = await q
    .select()
    .from(stock)
    .where(and(eq(stock.storeId, storeId), eq(stock.productId, productId)))
    .limit(1);
  if (rows.length) {
    await q
      .update(stock)
      .set({ qty: num(rows[0].qty) + delta })
      .where(eq(stock.id, rows[0].id));
  } else {
    await q.insert(stock).values({ tenantId: tid, storeId, productId, qty: delta });
  }
}

function distributorOut(d: any) {
  return {
    id: d.id,
    name: d.name,
    contact: d.contact,
    phone: d.phone,
    region: d.region,
    level: d.level,
    settleMode: d.settleMode,
    creditDays: num(d.creditDays),
    partnerId: d.partnerId,
    active: !!d.active,
    createdAt: iso(d.createdAt),
  };
}

function distOrderOut(o: any, items: any[] = [], storeName = '') {
  const due = distDue(o);
  const payState = due <= 0 ? 'settled' : num(o.paidAmount) + num(o.returnedAmount) > 0 ? 'partial' : 'unpaid';
  return {
    id: o.id,
    storeId: o.storeId,
    storeName,
    orderNo: o.orderNo,
    distributorId: o.distributorId,
    distributorName: o.distributorName,
    totalYuan: num(o.totalAmount),
    paidYuan: num(o.paidAmount),
    returnedYuan: num(o.returnedAmount),
    dueYuan: due,
    payState,
    settleMode: o.settleMode,
    dueDate: o.dueDate,
    billId: o.billId,
    status: o.status,
    note: o.note,
    createdAt: iso(o.createdAt),
    items: items.map((i: any) => ({
      id: i.id,
      productId: i.productId,
      name: i.name,
      spec: i.spec,
      priceYuan: num(i.price),
      qty: num(i.qty),
      imeis: JSON.parse(i.imeis || '[]'),
    })),
  };
}

/* ---------------- 分销商档案 ---------------- */
distributionRouter.get(
  '/list-distributors',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(distributors)
      .where(eq(distributors.tenantId, tid))
      .orderBy(desc(distributors.createdAt));
    return res.json({ distributors: rows.map(distributorOut) });
  }),
);

distributionRouter.post(
  '/save-distributor',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    if (!name) fail('请填写分销商名称');
    const settleMode = s(b.settleMode) || 'cash';
    if (settleMode !== 'cash' && settleMode !== 'credit') fail('结算方式只能是 cash（现结）或 credit（账期）');
    const creditDays = Math.max(0, Math.min(365, Math.floor(num(b.creditDays))));
    const values = {
      tenantId: tid,
      name,
      contact: s(b.contact),
      phone: s(b.phone),
      region: s(b.region),
      level: s(b.level),
      settleMode,
      creditDays,
    };
    const id = idOrNull(b.id);
    let row: any;
    await db.transaction(async (tx) => {
      if (id) {
        const [u] = await tx
          .update(distributors)
          .set(values)
          .where(and(eq(distributors.id, id), eq(distributors.tenantId, tid)))
          .returning();
        if (!u) fail('分销商不存在', 404);
        row = u;
        // 同步更新往来单位档案
        if (u.partnerId) {
          await tx
            .update(finPartners)
            .set({ name, contact: s(b.contact), phone: s(b.phone) })
            .where(eq(finPartners.id, u.partnerId));
        }
      } else {
        const [ins] = await tx.insert(distributors).values(values).returning();
        row = ins;
        // 建档时同步在财务往来单位里建客户档案
        const pid = await findOrCreatePartner(tx, tid, name, 'customer');
        if (pid) {
          const [u2] = await tx
            .update(distributors)
            .set({ partnerId: pid })
            .where(eq(distributors.id, ins.id))
            .returning();
          row = u2 ?? ins;
        }
      }
    });
    return res.json({ distributor: distributorOut(row) });
  }),
);

distributionRouter.post(
  '/set-distributor-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '分销商 id');
    const [u] = await db
      .update(distributors)
      .set({ active: !!b.active })
      .where(and(eq(distributors.id, id), eq(distributors.tenantId, tid)))
      .returning();
    if (!u) fail('分销商不存在', 404);
    return res.json({ ok: true });
  }),
);

/* ---------------- 快速分销扫码 ---------------- */
distributionRouter.get(
  '/lookup-dist-serial',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const storeId = reqId(q.storeId, '门店 id');
    const imei = s(q.imei);
    if (!imei) fail('请填写串号');
    await mustStore(db, storeId, tid);
    const rows = await db
      .select()
      .from(serials)
      .where(and(eq(serials.serial, imei), eq(serials.tenantId, tid), eq(serials.storeId, storeId)))
      .limit(1);
    if (!rows.length) {
      return res.json({ found: false, inStock: false, message: '串号不存在或不在本店' });
    }
    const ser = rows[0];
    const p = await db
      .select()
      .from(products)
      .where(and(eq(products.id, ser.productId), eq(products.tenantId, tid)))
      .limit(1);
    const inStock = ser.status === 'in_stock';
    return res.json({
      found: true,
      inStock,
      productId: ser.productId,
      productName: p[0]?.name ?? '',
      spec: p[0]?.spec ?? '',
      priceYuan: num(p[0]?.retailPrice),
      costYuan: num(p[0]?.costPrice),
      message: inStock ? '在库，可出库' : '该串号已出库，不在库中',
    });
  }),
);

/* ---------------- 分销单 ---------------- */
distributionRouter.post(
  '/create-dist-order',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const storeId = reqId(b.storeId, '门店 id');
    const distributorId = reqId(b.distributorId, '分销商 id');
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) fail('分销单是空的');
    const paidYuan = yuan(b.paidYuan);
    if (paidYuan < 0) fail('本次已付金额不能小于 0');
    const accountId = idOrNull(b.accountId);

    const created = await db.transaction(async (tx) => {
      await mustStore(tx, storeId, tid);
      const distributor = await requireDistributor(tx, tid, distributorId);
      if (!distributor.active) fail('这个分销商已停用，不能再开分销单');
      const productIds: string[] = [...new Set<string>(items.map((i: any) => String(i.productId)))];
      const prods = await tx
        .select()
        .from(products)
        .where(and(eq(products.tenantId, tid), inArray(products.id, productIds)));
      const productById = new Map(prods.map((p: any) => [p.id, p]));
      const qtyByProduct = new Map<string, number>();
      const allImeis: string[] = [];
      for (const item of items) {
        const pid = String(item.productId);
        const p = productById.get(pid);
        if (!p) fail('单子里有不属于当前商户的商品');
        const qty = Math.floor(num(item.qty));
        if (qty < 1) fail('商品数量要大于 0');
        qtyByProduct.set(pid, (qtyByProduct.get(pid) ?? 0) + qty);
        const imeis = Array.isArray(item.imeis) ? item.imeis.map((x: any) => s(x)).filter(Boolean) : [];
        if (p.serialManaged) {
          if (imeis.length !== qty) {
            fail(`「${p.name}」是串号商品，分销出库必须逐台选串号（要出 ${qty} 台，已选 ${imeis.length} 个串号）`);
          }
          allImeis.push(...imeis);
        } else if (imeis.length > 0) {
          fail(`「${p.name}」不是串号商品，不用填串号`);
        }
      }
      if (new Set(allImeis).size !== allImeis.length) fail('同一台机器不能出库两次，请检查串号');
      const stockRows = await tx
        .select()
        .from(stock)
        .where(and(eq(stock.storeId, storeId), inArray(stock.productId, productIds)));
      const stockByProduct = new Map(stockRows.map((x: any) => [x.productId, x]));
      for (const [pid, qty] of qtyByProduct) {
        const have = num(stockByProduct.get(pid)?.qty ?? 0);
        if (have < qty) fail(`「${productById.get(pid)?.name ?? '商品'}」本店库存不足（现有 ${have}，要出 ${qty}）`);
      }
      let serialRows: any[] = [];
      if (allImeis.length > 0) {
        serialRows = await tx
          .select()
          .from(serials)
          .where(
            and(
              eq(serials.storeId, storeId),
              eq(serials.status, 'in_stock'),
              inArray(serials.serial, allImeis),
            ),
          );
        if (serialRows.length !== allImeis.length) fail('有串号不在本店库存中，请重新选择');
        // 可售校验（第二十八批）：与 POS 同口径，业务态隔离/陈列机禁售的串码不能分销出库
        for (const sr of serialRows) await assertSerialSellable(tx, tid, sr);
        const serialProduct = new Map(serialRows.map((x: any) => [x.serial, x.productId]));
        for (const item of items) {
          const imeis = Array.isArray(item.imeis) ? item.imeis : [];
          for (const imei of imeis) {
            if (serialProduct.get(s(imei)) !== String(item.productId)) {
              fail(`串号 ${imei} 不属于所选商品，请重新选择`);
            }
          }
        }
      }
      const totalYuan = round2(
        items.reduce((a: number, i: any) => a + yuan(i.priceYuan) * Math.floor(num(i.qty)), 0),
      );
      if (paidYuan > totalYuan) fail('本次已付金额不能大于分销单总额');
      const now = new Date();
      const dueDate =
        distributor.settleMode === 'credit' && num(distributor.creditDays) > 0
          ? new Date(now.getTime() + num(distributor.creditDays) * 86400000).toISOString().slice(0, 10)
          : '';
      const orderNoVal = orderNo('FX');
      const [order] = await tx
        .insert(distOrders)
        .values({
          tenantId: tid,
          storeId,
          orderNo: orderNoVal,
          distributorId: distributor.id,
          distributorName: distributor.name,
          totalAmount: totalYuan.toFixed(2),
          paidAmount: paidYuan.toFixed(2),
          returnedAmount: '0',
          settleMode: distributor.settleMode,
          dueDate,
          note: s(b.note),
        })
        .returning();
      if (!order) fail('开单失败，请重试');
      for (const item of items) {
        const p = productById.get(String(item.productId))!;
        const imeis = Array.isArray(item.imeis) ? item.imeis.map((x: any) => s(x)) : [];
        await tx.insert(distOrderItems).values({
          orderId: order.id,
          productId: String(item.productId),
          name: p.name,
          spec: p.spec ?? '',
          price: yuan(item.priceYuan).toFixed(2),
          qty: Math.floor(num(item.qty)),
          imeis: JSON.stringify(imeis),
        });
      }
      for (const [pid, qty] of qtyByProduct) {
        const p = productById.get(pid)!;
        await stockDelta(tx, tid, storeId, pid, -qty);
        await tx.insert(stockMovements).values({
          tenantId: tid,
          storeId,
          productId: pid,
          type: 'dist_out',
          qtyChange: -qty,
          refId: order.id,
          remark: `分销单 ${orderNoVal} · ${distributor.name} · ${p.name}`,
        });
      }
      for (const sr of serialRows) {
        await tx
          .update(serials)
          .set({ status: 'sold', orderId: order.id })
          .where(eq(serials.id, sr.id));
      }
      const fresh = await requireDistOrder(tx, tid, order.id);
      await syncDistBill(tx, tid, fresh);
      if (paidYuan > 0) {
        await postFlow(tx, {
          tenantId: tid,
          storeId,
          accountId,
          direction: 'in',
          amount: paidYuan,
          category: '分销收款',
          sourceType: 'dist',
          sourceId: order.id,
          remark: `分销商 ${distributor.name}${distributor.settleMode === 'credit' ? ' · 账期预付' : ' · 现结'}`,
        });
      }
      return order;
    });
    const savedItems = await db
      .select()
      .from(distOrderItems)
      .where(eq(distOrderItems.orderId, created.id));
    const storeRows = await db
      .select()
      .from(stores)
      .where(and(eq(stores.id, created.storeId), eq(stores.tenantId, tid)))
      .limit(1);
    return res.json({ order: distOrderOut(created, savedItems, storeRows[0]?.name ?? '') });
  }),
);

distributionRouter.get(
  '/list-dist-orders',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const conds: any[] = [eq(distOrders.tenantId, tid), inArray(distOrders.status, ['active', 'voided'])];
    if (q.distributorId) conds.push(eq(distOrders.distributorId, String(q.distributorId)));
    if (q.storeId && String(q.storeId) !== 'all') conds.push(eq(distOrders.storeId, String(q.storeId)));
    const fromMs = num(q.fromMs);
    const toMs = num(q.toMs);
    if (fromMs > 0) conds.push(gte(distOrders.createdAt, new Date(fromMs)));
    if (toMs > 0) conds.push(lte(distOrders.createdAt, new Date(toMs)));
    if (s(q.keyword)) {
      const kw = `%${s(q.keyword)}%`;
      conds.push(or(ilike(distOrders.orderNo, kw), ilike(distOrders.distributorName, kw)));
    }
    const limit = Math.min(500, Math.max(1, Math.floor(num(q.limit) || 200)));
    let rows = await db
      .select()
      .from(distOrders)
      .where(and(...conds))
      .orderBy(desc(distOrders.createdAt))
      .limit(limit);
    if (s(q.payState)) {
      rows = rows.filter((r: any) => {
        const due = distDue(r);
        const state = due <= 0 ? 'settled' : num(r.paidAmount) + num(r.returnedAmount) > 0 ? 'partial' : 'unpaid';
        return state === s(q.payState);
      });
    }
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const storeName = new Map(storeRows.map((x: any) => [x.id, x.name]));
    const items =
      rows.length > 0
        ? await db
            .select()
            .from(distOrderItems)
            .where(inArray(distOrderItems.orderId, rows.map((r: any) => r.id)))
        : [];
    const itemsByOrder = new Map<string, any[]>();
    for (const i of items) {
      const list = itemsByOrder.get(i.orderId) ?? [];
      list.push(i);
      itemsByOrder.set(i.orderId, list);
    }
    return res.json({
      orders: rows.map((r: any) =>
        distOrderOut(r, itemsByOrder.get(r.id) ?? [], storeName.get(r.storeId) ?? ''),
      ),
    });
  }),
);

distributionRouter.post(
  '/collect-dist-payment',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const orderId = reqId(b.orderId, '分销单 id');
    const amountYuan = yuan(b.amountYuan);
    if (amountYuan <= 0) fail('收款金额要大于 0');
    const accountId = idOrNull(b.accountId);
    const dueAfter = await db.transaction(async (tx) => {
      const order = await requireDistOrder(tx, tid, orderId);
      if (order.status !== 'active') fail('这张分销单已作废，不能收款');
      const due = distDue(order);
      if (due <= 0) fail('这张分销单已经结清，没有欠款');
      if (amountYuan > due) fail(`收款金额不能大于欠款 ${due} 元`);
      // 先把应收单同步到当前欠款，再核销本次收款
      const billId = await syncDistBill(tx, tid, order);
      if (billId) {
        const bills = await tx
          .select()
          .from(finBills)
          .where(and(eq(finBills.id, billId), eq(finBills.tenantId, tid)))
          .limit(1);
        const bill = bills[0];
        if (bill && bill.status === 'open') {
          await tx.insert(finWriteoffs).values({
            tenantId: tid,
            billId: bill.id,
            accountId,
            amount: amountYuan.toFixed(2),
            note: `分销单 ${order.orderNo} 收款`,
          });
          const settled = round2(num(bill.settledAmount) + amountYuan);
          await tx
            .update(finBills)
            .set({ settledAmount: settled.toFixed(2), status: settled >= num(bill.amount) ? 'settled' : 'open' })
            .where(eq(finBills.id, bill.id));
        }
      }
      await tx
        .update(distOrders)
        .set({ paidAmount: round2(num(order.paidAmount) + amountYuan).toFixed(2) })
        .where(eq(distOrders.id, order.id));
      await postFlow(tx, {
        tenantId: tid,
        storeId: order.storeId,
        accountId,
        direction: 'in',
        amount: amountYuan,
        category: '核销收款',
        sourceType: 'dist',
        sourceId: order.id,
        remark: `分销单 ${order.orderNo} 收款`,
      });
      const fresh = await requireDistOrder(tx, tid, order.id);
      return distDue(fresh);
    });
    return res.json({ ok: true, dueYuan: dueAfter });
  }),
);

/* ---------------- 分销退货 ---------------- */
distributionRouter.post(
  '/create-dist-return',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const orderId = reqId(b.orderId, '分销单 id');
    const productId = reqId(b.productId, '商品 id');
    const qty = Math.floor(num(b.qty));
    if (qty < 1) fail('退货数量要大于 0');
    const imeis = Array.isArray(b.imeis) ? b.imeis.map((x: any) => s(x)).filter(Boolean) : [];
    const accountId = idOrNull(b.accountId);
    const created = await db.transaction(async (tx) => {
      const order = await requireDistOrder(tx, tid, orderId);
      if (order.status !== 'active') fail('这张分销单已作废，不能退货');
      const itemRows = await tx
        .select()
        .from(distOrderItems)
        .where(and(eq(distOrderItems.orderId, order.id), eq(distOrderItems.productId, productId)))
        .limit(1);
      const item = itemRows[0];
      if (!item) fail('该商品不在这张分销单里');
      const prevRets = await tx
        .select()
        .from(distReturns)
        .where(
          and(
            eq(distReturns.orderId, order.id),
            eq(distReturns.productId, productId),
            eq(distReturns.tenantId, tid),
          ),
        );
      const alreadyReturned = prevRets.reduce((a: number, r: any) => a + num(r.qty), 0);
      if (qty > num(item.qty) - alreadyReturned) {
        fail(`该商品本单可退数量只有 ${num(item.qty) - alreadyReturned} 台`);
      }
      const p = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.tenantId, tid)))
        .limit(1);
      const product = p[0];
      const itemImeis: string[] = JSON.parse(item.imeis || '[]');
      let serialRows: any[] = [];
      if (product?.serialManaged) {
        if (imeis.length !== qty) fail(`「${product.name}」是串号商品，退货必须逐台选串号（要退 ${qty} 台，已选 ${imeis.length} 个串号）`);
        for (const imei of imeis) {
          if (!itemImeis.includes(imei)) fail(`串号 ${imei} 不属于这张分销单`);
        }
        serialRows = await tx
          .select()
          .from(serials)
          .where(
            and(
              eq(serials.storeId, order.storeId),
              eq(serials.status, 'sold'),
              inArray(serials.serial, imeis),
            ),
          );
        if (serialRows.length !== imeis.length) fail('有串号不在已出库状态，请重新选择');
      } else if (imeis.length > 0) {
        fail(`「${product?.name ?? '商品'}」不是串号商品，不用填串号`);
      }
      const amountYuan = round2(num(item.price) * qty);
      const [ret] = await tx
        .insert(distReturns)
        .values({
          tenantId: tid,
          storeId: order.storeId,
          orderId: order.id,
          distributorId: order.distributorId,
          productId,
          productName: item.name,
          qty,
          imeis: JSON.stringify(imeis),
          amount: amountYuan.toFixed(2),
          note: s(b.note),
        })
        .returning();
      // 串号逐台回库存、数量回库存
      await stockDelta(tx, tid, order.storeId, productId, qty);
      await tx.insert(stockMovements).values({
        tenantId: tid,
        storeId: order.storeId,
        productId,
        type: 'dist_return',
        qtyChange: qty,
        refId: order.id,
        remark: `分销退货 ${order.orderNo} · ${item.name}`,
      });
      for (const sr of serialRows) {
        await tx
          .update(serials)
          .set({ status: 'in_stock', orderId: null })
          .where(eq(serials.id, sr.id));
      }
      // 退货金额按原分销价冲减该单应收，应收不够的部分退回已收款并记「分销退款」流水
      await offsetDistDue(tx, tid, order, amountYuan, accountId, `分销退货 · ${item.name}`);
      return ret;
    });
    return res.json({
      return: {
        id: created.id,
        orderId: created.orderId,
        productId: created.productId,
        productName: created.productName,
        qty: num(created.qty),
        imeis: JSON.parse(created.imeis || '[]'),
        amountYuan: num(created.amount),
        note: created.note,
        createdAt: iso(created.createdAt),
      },
    });
  }),
);

distributionRouter.get(
  '/list-dist-returns',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const conds: any[] = [eq(distReturns.tenantId, tid)];
    if (q.distributorId) conds.push(eq(distReturns.distributorId, String(q.distributorId)));
    if (q.storeId && String(q.storeId) !== 'all') conds.push(eq(distReturns.storeId, String(q.storeId)));
    const fromMs = num(q.fromMs);
    const toMs = num(q.toMs);
    if (fromMs > 0) conds.push(gte(distReturns.createdAt, new Date(fromMs)));
    if (toMs > 0) conds.push(lte(distReturns.createdAt, new Date(toMs)));
    const limit = Math.min(500, Math.max(1, Math.floor(num(q.limit) || 200)));
    const rows = await db
      .select()
      .from(distReturns)
      .where(and(...conds))
      .orderBy(desc(distReturns.createdAt))
      .limit(limit);
    return res.json({
      returns: rows.map((r: any) => ({
        id: r.id,
        storeId: r.storeId,
        orderId: r.orderId,
        distributorId: r.distributorId,
        productId: r.productId,
        productName: r.productName,
        qty: num(r.qty),
        imeis: JSON.parse(r.imeis || '[]'),
        amountYuan: num(r.amount),
        note: r.note,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 分销换货 ---------------- */
distributionRouter.post(
  '/create-dist-exchange',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const orderId = reqId(b.orderId, '分销单 id');
    const inImei = s(b.inImei);
    if (!inImei) fail('请填写退回旧机的串号');
    const outProductId = reqId(b.outProductId, '换出商品 id');
    const outImei = s(b.outImei);
    const outPriceYuan = yuan(b.outPriceYuan);
    if (outPriceYuan < 0) fail('换出新机分销价不能小于 0');
    const accountId = idOrNull(b.accountId);
    const created = await db.transaction(async (tx) => {
      const order = await requireDistOrder(tx, tid, orderId);
      if (order.status !== 'active') fail('这张分销单已作废，不能换货');
      // 旧机：串号必须属于本单已出库的机器
      const inSerials = await tx
        .select()
        .from(serials)
        .where(
          and(
            eq(serials.serial, inImei),
            eq(serials.storeId, order.storeId),
            eq(serials.status, 'sold'),
            eq(serials.orderId, order.id),
          ),
        )
        .limit(1);
      if (!inSerials.length) fail(`串号 ${inImei} 不属于这张分销单的已出库机器`);
      const inSerial = inSerials[0];
      const inItemRows = await tx
        .select()
        .from(distOrderItems)
        .where(
          and(eq(distOrderItems.orderId, order.id), eq(distOrderItems.productId, inSerial.productId)),
        )
        .limit(1);
      const inItem = inItemRows[0];
      if (!inItem) fail('退回的旧机商品不在这张分销单里');
      const oldPrice = num(inItem.price);
      // 新机：串号商品必须逐台选在库串号
      const outProds = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, outProductId), eq(products.tenantId, tid)))
        .limit(1);
      const outProduct = outProds[0];
      if (!outProduct) fail('换出的商品不存在', 404);
      let outSerial: any = null;
      if (outProduct.serialManaged) {
        if (!outImei) fail('换出的新机是串号商品，请选择串号');
        const outRows = await tx
          .select()
          .from(serials)
          .where(
            and(
              eq(serials.serial, outImei),
              eq(serials.storeId, order.storeId),
              eq(serials.status, 'in_stock'),
              eq(serials.productId, outProductId),
            ),
          )
          .limit(1);
        if (!outRows.length) fail(`串号 ${outImei} 不在本店库存中`);
        outSerial = outRows[0];
        // 可售校验（第二十八批）：换出的新机同样受业务态隔离/陈列机禁售约束
        await assertSerialSellable(tx, tid, outSerial);
      } else if (outImei) {
        fail(`「${outProduct.name}」不是串号商品，不用填串号`);
      }
      const outStockRows = await tx
        .select()
        .from(stock)
        .where(and(eq(stock.storeId, order.storeId), eq(stock.productId, outProductId)))
        .limit(1);
      if (num(outStockRows[0]?.qty ?? 0) < 1) fail(`「${outProduct.name}」本店库存不足`);
      const diffYuan = round2(outPriceYuan - oldPrice);
      const [ex] = await tx
        .insert(distExchanges)
        .values({
          tenantId: tid,
          storeId: order.storeId,
          orderId: order.id,
          distributorId: order.distributorId,
          outProductId,
          outName: outProduct.name,
          outImei,
          outPrice: outPriceYuan.toFixed(2),
          inProductId: inSerial.productId,
          inName: inItem.name,
          inImei,
          diffAmount: diffYuan.toFixed(2),
          note: s(b.note),
        })
        .returning();
      // 旧机回库、新机出库
      await stockDelta(tx, tid, order.storeId, inSerial.productId, 1);
      await tx.insert(stockMovements).values({
        tenantId: tid,
        storeId: order.storeId,
        productId: inSerial.productId,
        type: 'dist_exchange_in',
        qtyChange: 1,
        serial: inImei,
        refId: order.id,
        remark: `分销换货退回 ${order.orderNo} · ${inItem.name}`,
      });
      await tx
        .update(serials)
        .set({ status: 'in_stock', orderId: null })
        .where(eq(serials.id, inSerial.id));
      await stockDelta(tx, tid, order.storeId, outProductId, -1);
      await tx.insert(stockMovements).values({
        tenantId: tid,
        storeId: order.storeId,
        productId: outProductId,
        type: 'dist_exchange_out',
        qtyChange: -1,
        serial: outImei || null,
        refId: order.id,
        remark: `分销换货换出 ${order.orderNo} · ${outProduct.name}`,
      });
      if (outSerial) {
        await tx
          .update(serials)
          .set({ status: 'sold', orderId: order.id })
          .where(eq(serials.id, outSerial.id));
      }
      // 差价：正差价计入该单应收（总额增加），负差价冲减应收（不够冲退现金）
      if (diffYuan > 0) {
        await tx
          .update(distOrders)
          .set({ totalAmount: round2(num(order.totalAmount) + diffYuan).toFixed(2) })
          .where(eq(distOrders.id, order.id));
        const fresh = await requireDistOrder(tx, tid, order.id);
        await syncDistBill(tx, tid, fresh);
      } else if (diffYuan < 0) {
        await offsetDistDue(tx, tid, order, -diffYuan, accountId, `分销换货差价 · ${outProduct.name}`);
      }
      return ex;
    });
    return res.json({
      exchange: {
        id: created.id,
        orderId: created.orderId,
        outProductId: created.outProductId,
        outName: created.outName,
        outImei: created.outImei,
        inProductId: created.inProductId,
        inName: created.inName,
        inImei: created.inImei,
        diffYuan: num(created.diffAmount),
        note: created.note,
        createdAt: iso(created.createdAt),
      },
    });
  }),
);

distributionRouter.get(
  '/list-dist-exchanges',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const conds: any[] = [eq(distExchanges.tenantId, tid)];
    if (q.distributorId) conds.push(eq(distExchanges.distributorId, String(q.distributorId)));
    if (q.storeId && String(q.storeId) !== 'all') conds.push(eq(distExchanges.storeId, String(q.storeId)));
    const fromMs = num(q.fromMs);
    const toMs = num(q.toMs);
    if (fromMs > 0) conds.push(gte(distExchanges.createdAt, new Date(fromMs)));
    if (toMs > 0) conds.push(lte(distExchanges.createdAt, new Date(toMs)));
    const limit = Math.min(500, Math.max(1, Math.floor(num(q.limit) || 200)));
    const rows = await db
      .select()
      .from(distExchanges)
      .where(and(...conds))
      .orderBy(desc(distExchanges.createdAt))
      .limit(limit);
    const orderIds = [...new Set(rows.map((r: any) => r.orderId))];
    const orderRows = orderIds.length
      ? await db.select({ id: distOrders.id, orderNo: distOrders.orderNo }).from(distOrders).where(inArray(distOrders.id, orderIds))
      : [];
    const orderNoById = new Map(orderRows.map((o: any) => [o.id, o.orderNo]));
    return res.json({
      exchanges: rows.map((r: any) => ({
        id: r.id,
        storeId: r.storeId,
        orderId: r.orderId,
        orderNo: orderNoById.get(r.orderId) ?? '',
        distributorId: r.distributorId,
        outProductId: r.outProductId,
        outName: r.outName,
        outImei: r.outImei,
        outPriceYuan: num(r.outPrice),
        inProductId: r.inProductId,
        inName: r.inName,
        inImei: r.inImei,
        diffYuan: num(r.diffAmount),
        note: r.note,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 分销价保 ---------------- */
distributionRouter.post(
  '/create-price-protection',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const distributorId = reqId(b.distributorId, '分销商 id');
    const productId = idOrNull(b.productId);
    let productName = s(b.productName);
    const qty = Math.floor(num(b.qty));
    if (qty < 1) fail('数量要大于 0');
    const oldPriceYuan = yuan(b.oldPriceYuan);
    const newPriceYuan = yuan(b.newPriceYuan);
    if (newPriceYuan < 0) fail('现价不能小于 0');
    const diffYuan = round2((oldPriceYuan - newPriceYuan) * qty);
    if (diffYuan <= 0) fail('现价不低于原价，无需价保');
    const distributor = await requireDistributor(db, tid, distributorId);
    if (productId) {
      const p = await db
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.tenantId, tid)))
        .limit(1);
      if (!p.length) fail('商品不存在', 404);
      if (!productName) productName = p[0].name;
    }
    if (!productName) fail('请填写商品名称');
    const [row] = await db
      .insert(distPriceProtections)
      .values({
        tenantId: tid,
        distributorId: distributor.id,
        distributorName: distributor.name,
        productId,
        productName,
        qty,
        oldPrice: oldPriceYuan.toFixed(2),
        newPrice: newPriceYuan.toFixed(2),
        diffAmount: diffYuan.toFixed(2),
        note: s(b.note),
      })
      .returning();
    return res.json({
      protection: {
        id: row.id,
        distributorId: row.distributorId,
        distributorName: row.distributorName,
        productId: row.productId,
        productName: row.productName,
        qty: num(row.qty),
        oldPriceYuan: num(row.oldPrice),
        newPriceYuan: num(row.newPrice),
        diffYuan: num(row.diffAmount),
        status: row.status,
        note: row.note,
        createdAt: iso(row.createdAt),
      },
    });
  }),
);

distributionRouter.get(
  '/list-price-protections',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const conds: any[] = [eq(distPriceProtections.tenantId, tid)];
    if (q.distributorId) conds.push(eq(distPriceProtections.distributorId, String(q.distributorId)));
    if (s(q.status)) conds.push(eq(distPriceProtections.status, s(q.status)));
    const limit = Math.min(500, Math.max(1, Math.floor(num(q.limit) || 200)));
    const rows = await db
      .select()
      .from(distPriceProtections)
      .where(and(...conds))
      .orderBy(desc(distPriceProtections.createdAt))
      .limit(limit);
    return res.json({
      protections: rows.map((r: any) => ({
        id: r.id,
        distributorId: r.distributorId,
        distributorName: r.distributorName,
        productId: r.productId,
        productName: r.productName,
        qty: num(r.qty),
        oldPriceYuan: num(r.oldPrice),
        newPriceYuan: num(r.newPrice),
        diffYuan: num(r.diffAmount),
        status: r.status,
        accountId: r.accountId,
        note: r.note,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

distributionRouter.post(
  '/settle-price-protection',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '价保单 id');
    const mode = s(b.mode);
    if (mode !== 'offset' && mode !== 'pay') fail('处理方式只能是 offset（抵货款）或 pay（打款）');
    const accountId = idOrNull(b.accountId);
    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(distPriceProtections)
        .where(and(eq(distPriceProtections.id, id), eq(distPriceProtections.tenantId, tid)))
        .limit(1);
      const row = rows[0];
      if (!row) fail('价保单不存在', 404);
      if (row.status !== 'pending') fail('这张价保单已经处理过了');
      const amountYuan = num(row.diffAmount);
      if (mode === 'offset') {
        await applyDistCredit(
          tx,
          tid,
          row.distributorId,
          amountYuan,
          `价保抵扣 · ${row.productName} · 价保单 #${row.id}`,
        );
        await tx
          .update(distPriceProtections)
          .set({ status: 'applied' })
          .where(eq(distPriceProtections.id, row.id));
      } else {
        await postFlow(tx, {
          tenantId: tid,
          accountId,
          direction: 'out',
          amount: amountYuan,
          category: '分销价保支出',
          sourceType: 'dist_protection',
          sourceId: row.id,
          remark: `分销价保打款 · ${row.distributorName} · ${row.productName}`,
        });
        await tx
          .update(distPriceProtections)
          .set({ status: 'paid', accountId })
          .where(eq(distPriceProtections.id, row.id));
      }
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 分销返利 ---------------- */
distributionRouter.get(
  '/list-rebate-rules',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(distRebateRules)
      .where(eq(distRebateRules.tenantId, tid))
      .orderBy(desc(distRebateRules.createdAt));
    return res.json({
      rules: rows.map((r: any) => ({
        id: r.id,
        name: r.name,
        distributorId: r.distributorId,
        basis: r.basis,
        mode: r.mode,
        ratePercent: round2(num(r.rateBp) / 100),
        fixedYuan: num(r.fixedAmount),
        thresholdYuan: num(r.thresholdAmount),
        thresholdQty: num(r.thresholdQty),
        active: !!r.active,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

distributionRouter.post(
  '/save-rebate-rule',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    if (!name) fail('请填写规则名称');
    const basis = s(b.basis) || 'amount';
    if (basis !== 'amount' && basis !== 'qty') fail('计返基数只能是 amount 或 qty');
    const mode = s(b.mode) || 'percent';
    if (mode !== 'percent' && mode !== 'fixed') fail('返利方式只能是 percent 或 fixed');
    const distributorId = idOrNull(b.distributorId);
    if (distributorId) await requireDistributor(db, tid, distributorId);
    const ratePercent = yuan(b.ratePercent);
    if (ratePercent < 0 || ratePercent > 100) fail('返利比例要在 0~100 之间');
    const values = {
      tenantId: tid,
      name,
      distributorId,
      basis,
      mode,
      rateBp: Math.round(ratePercent * 100),
      fixedAmount: yuan(b.fixedYuan).toFixed(2),
      thresholdAmount: yuan(b.thresholdYuan).toFixed(2),
      thresholdQty: Math.max(0, Math.floor(num(b.thresholdQty))),
    };
    const id = idOrNull(b.id);
    let row: any;
    if (id) {
      const [u] = await db
        .update(distRebateRules)
        .set(values)
        .where(and(eq(distRebateRules.id, id), eq(distRebateRules.tenantId, tid)))
        .returning();
      if (!u) fail('返利规则不存在', 404);
      row = u;
    } else {
      const [ins] = await db.insert(distRebateRules).values(values).returning();
      row = ins;
    }
    return res.json({
      rule: {
        id: row.id,
        name: row.name,
        distributorId: row.distributorId,
        basis: row.basis,
        mode: row.mode,
        ratePercent: round2(num(row.rateBp) / 100),
        fixedYuan: num(row.fixedAmount),
        thresholdYuan: num(row.thresholdAmount),
        thresholdQty: num(row.thresholdQty),
        active: !!row.active,
        createdAt: iso(row.createdAt),
      },
    });
  }),
);

distributionRouter.post(
  '/set-rebate-rule-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '规则 id');
    const [u] = await db
      .update(distRebateRules)
      .set({ active: !!b.active })
      .where(and(eq(distRebateRules.id, id), eq(distRebateRules.tenantId, tid)))
      .returning();
    if (!u) fail('返利规则不存在', 404);
    return res.json({ ok: true });
  }),
);

distributionRouter.post(
  '/generate-rebate',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const ruleId = reqId(b.ruleId, '规则 id');
    const distributorId = reqId(b.distributorId, '分销商 id');
    const periodFrom = s(b.periodFrom);
    const periodTo = s(b.periodTo);
    if (!periodFrom || !periodTo) fail('请填写统计起止日期');
    const fromMs = Date.parse(`${periodFrom}T00:00:00`);
    const toMs = Date.parse(`${periodTo}T00:00:00`) + 86400000;
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
      fail('统计起止日期不正确');
    }
    const created = await db.transaction(async (tx) => {
      const ruleRows = await tx
        .select()
        .from(distRebateRules)
        .where(and(eq(distRebateRules.id, ruleId), eq(distRebateRules.tenantId, tid)))
        .limit(1);
      const rule = ruleRows[0];
      if (!rule) fail('返利规则不存在', 404);
      if (!rule.active) fail('这条返利规则已停用，不能生成返利单');
      if (rule.distributorId && rule.distributorId !== distributorId) {
        fail('该规则不适用于所选分销商');
      }
      const distributor = await requireDistributor(tx, tid, distributorId);
      const { sales, qty } = await distPeriodSales(tx, tid, distributorId, fromMs, toMs);
      if (rule.basis === 'amount' && sales < num(rule.thresholdAmount)) {
        fail(`未达到返利门槛：统计期销售额 ${sales} 元，门槛 ${num(rule.thresholdAmount)} 元`);
      }
      if (rule.basis === 'qty' && qty < num(rule.thresholdQty)) {
        fail(`未达到返利门槛：统计期销量 ${qty} 台，门槛 ${num(rule.thresholdQty)} 台`);
      }
      const rebateYuan =
        rule.mode === 'fixed' ? num(rule.fixedAmount) : round2((sales * num(rule.rateBp)) / 10000);
      const [row] = await tx
        .insert(distRebates)
        .values({
          tenantId: tid,
          distributorId: distributor.id,
          distributorName: distributor.name,
          ruleId: rule.id,
          ruleName: rule.name,
          periodFrom,
          periodTo,
          salesAmount: sales.toFixed(2),
          qty,
          rebateAmount: rebateYuan.toFixed(2),
          note: s(b.note),
        })
        .returning();
      return row;
    });
    return res.json({
      rebate: {
        id: created.id,
        distributorId: created.distributorId,
        distributorName: created.distributorName,
        ruleId: created.ruleId,
        ruleName: created.ruleName,
        periodFrom: created.periodFrom,
        periodTo: created.periodTo,
        salesYuan: num(created.salesAmount),
        qty: num(created.qty),
        rebateYuan: num(created.rebateAmount),
        status: created.status,
        note: created.note,
        createdAt: iso(created.createdAt),
      },
    });
  }),
);

distributionRouter.get(
  '/list-rebates',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const conds: any[] = [eq(distRebates.tenantId, tid)];
    if (q.distributorId) conds.push(eq(distRebates.distributorId, String(q.distributorId)));
    if (s(q.status)) conds.push(eq(distRebates.status, s(q.status)));
    const limit = Math.min(500, Math.max(1, Math.floor(num(q.limit) || 200)));
    const rows = await db
      .select()
      .from(distRebates)
      .where(and(...conds))
      .orderBy(desc(distRebates.createdAt))
      .limit(limit);
    return res.json({
      rebates: rows.map((r: any) => ({
        id: r.id,
        distributorId: r.distributorId,
        distributorName: r.distributorName,
        ruleId: r.ruleId,
        ruleName: r.ruleName,
        periodFrom: r.periodFrom,
        periodTo: r.periodTo,
        salesYuan: num(r.salesAmount),
        qty: num(r.qty),
        rebateYuan: num(r.rebateAmount),
        status: r.status,
        accountId: r.accountId,
        note: r.note,
        createdAt: iso(r.createdAt),
      })),
    });
  }),
);

distributionRouter.post(
  '/settle-rebate',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '返利单 id');
    const mode = s(b.mode);
    if (mode !== 'offset' && mode !== 'pay') fail('处理方式只能是 offset（抵货款）或 pay（打款）');
    const accountId = idOrNull(b.accountId);
    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(distRebates)
        .where(and(eq(distRebates.id, id), eq(distRebates.tenantId, tid)))
        .limit(1);
      const row = rows[0];
      if (!row) fail('返利单不存在', 404);
      if (row.status !== 'pending') fail('这张返利单已经处理过了');
      const amountYuan = num(row.rebateAmount);
      if (mode === 'offset') {
        await applyDistCredit(tx, tid, row.distributorId, amountYuan, `返利抵扣 · ${row.ruleName} · 返利单 #${row.id}`);
        await tx.update(distRebates).set({ status: 'applied' }).where(eq(distRebates.id, row.id));
      } else {
        await postFlow(tx, {
          tenantId: tid,
          accountId,
          direction: 'out',
          amount: amountYuan,
          category: '分销返利支出',
          sourceType: 'dist_rebate',
          sourceId: row.id,
          remark: `分销返利打款 · ${row.distributorName} · ${row.ruleName}`,
        });
        await tx
          .update(distRebates)
          .set({ status: 'paid', accountId })
          .where(eq(distRebates.id, row.id));
      }
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 分销商汇总 / 分销报表 ---------------- */
distributionRouter.get(
  '/get-distributor-summary',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const storeId = q.storeId && String(q.storeId) !== 'all' ? String(q.storeId) : null;
    const distributorsRows = await db
      .select()
      .from(distributors)
      .where(eq(distributors.tenantId, tid));
    const orderConds: any[] = [eq(distOrders.tenantId, tid), eq(distOrders.status, 'active')];
    if (storeId) orderConds.push(eq(distOrders.storeId, storeId));
    const orderRows = await db.select().from(distOrders).where(and(...orderConds));
    const retConds: any[] = [eq(distReturns.tenantId, tid)];
    if (storeId) retConds.push(eq(distReturns.storeId, storeId));
    const retRows = await db.select().from(distReturns).where(and(...retConds));
    const rebateRows = await db.select().from(distRebates).where(eq(distRebates.tenantId, tid));
    const protRows = await db.select().from(distPriceProtections).where(eq(distPriceProtections.tenantId, tid));
    const rows = distributorsRows.map((d: any) => {
      const myOrders = orderRows.filter((o: any) => o.distributorId === d.id);
      const sales = round2(
        myOrders.reduce((a: number, o: any) => a + num(o.totalAmount) - num(o.returnedAmount), 0),
      );
      const received = round2(myOrders.reduce((a: number, o: any) => a + num(o.paidAmount), 0));
      const due = round2(myOrders.reduce((a: number, o: any) => a + distDue(o), 0));
      const returnYuan = round2(
        retRows.filter((r: any) => r.distributorId === d.id).reduce((a: number, r: any) => a + num(r.amount), 0),
      );
      const rebateYuan = round2(
        rebateRows
          .filter((r: any) => r.distributorId === d.id && r.status !== 'pending')
          .reduce((a: number, r: any) => a + num(r.rebateAmount), 0),
      );
      const protectionYuan = round2(
        protRows
          .filter((r: any) => r.distributorId === d.id && r.status !== 'pending')
          .reduce((a: number, r: any) => a + num(r.diffAmount), 0),
      );
      return {
        distributorId: d.id,
        distributorName: d.name,
        level: d.level,
        region: d.region,
        orderCount: myOrders.length,
        salesYuan: sales,
        receivedYuan: received,
        dueYuan: due,
        returnYuan,
        rebateYuan,
        protectionYuan,
      };
    });
    return res.json({ rows });
  }),
);

/* ---------------- 全平台分销汇总（仅超级管理员） ---------------- */
distributionRouter.get(
  '/get-platform-dist-stats',
  requireSuper,
  wrap(async (_req: Request, res: Response) => {
    const allTenants = await db.select().from(tenants);
    const allDistributors = await db.select().from(distributors);
    const allOrders = await db
      .select()
      .from(distOrders)
      .where(eq(distOrders.status, 'active'));
    const perTenant = allTenants.map((t: any) => {
      const myOrders = allOrders.filter((o: any) => o.tenantId === t.id);
      const sales = round2(
        myOrders.reduce((a: number, o: any) => a + num(o.totalAmount) - num(o.returnedAmount), 0),
      );
      const due = round2(myOrders.reduce((a: number, o: any) => a + distDue(o), 0));
      return {
        tenantId: t.id,
        tenantName: t.name,
        distributorCount: allDistributors.filter((d: any) => d.tenantId === t.id).length,
        orderCount: myOrders.length,
        salesYuan: sales,
        dueYuan: due,
      };
    });
    const total = (key: string) => round2(perTenant.reduce((a, r) => a + num((r as any)[key]), 0));
    return res.json({
      totalDistributors: perTenant.reduce((a, r) => a + r.distributorCount, 0),
      totalOrders: perTenant.reduce((a, r) => a + r.orderCount, 0),
      totalSalesYuan: total('salesYuan'),
      totalDueYuan: total('dueYuan'),
      tenants: perTenant,
    });
  }),
);

/* ---------------- 分销单作废（第十一批）：完整回滚库存/串码/应收/已收款 ---------------- */

distributionRouter.post(
  '/void-dist-order',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const orderId = reqId(b.orderId ?? b.id, '分销单 id');
    const order = await requireDistOrder(db, tid, orderId);
    if (order.status === 'voided') fail('分销单已作废');
    if (num(order.returnedAmount) > 0) fail('该分销单已有退货记录，不能整单作废；请继续走分销退货处理剩余商品');
    await db.transaction(async (tx) => {
      const items = await tx.select().from(distOrderItems).where(eq(distOrderItems.orderId, order.id));
      for (const it of items) {
        await stockDelta(tx, tid, order.storeId, it.productId, it.qty);
        await tx.insert(stockMovements).values({
          tenantId: tid,
          storeId: order.storeId,
          productId: it.productId,
          type: 'void',
          qtyChange: it.qty,
          refId: order.id,
          remark: `分销单作废回滚 · ${order.orderNo}`,
        });
      }
      const soldSerials = await tx
        .select()
        .from(serials)
        .where(and(eq(serials.orderId, order.id), eq(serials.status, 'sold')));
      for (const sr of soldSerials) {
        await tx.update(serials).set({ status: 'in_stock', orderId: null }).where(eq(serials.id, sr.id));
      }
      const paid = num(order.paidAmount);
      if (paid > 0) {
        await postFlow(tx, {
          tenantId: tid,
          storeId: order.storeId,
          accountId: null,
          direction: 'out',
          amount: paid,
          category: '分销退款',
          sourceType: 'dist',
          sourceId: order.id,
          remark: `分销单作废退回已收款 · ${order.orderNo}`,
        });
      }
      if (order.billId) {
        const bills = await tx
          .select()
          .from(finBills)
          .where(and(eq(finBills.id, order.billId), eq(finBills.tenantId, tid)))
          .limit(1);
        if (bills.length && bills[0].status === 'open') {
          const settled = num(bills[0].settledAmount);
          await tx
            .update(finBills)
            .set({ amount: settled.toFixed(2), status: settled > 0 ? 'settled' : 'voided' })
            .where(eq(finBills.id, bills[0].id));
        }
      }
      await tx.update(distOrders).set({ status: 'voided' }).where(eq(distOrders.id, order.id));
      await writeOpLog(tx, {
        tenantId: tid,
        accountId: (req as any).user?.accountId ?? null,
        action: 'void',
        targetType: 'dist_order',
        targetId: order.id,
        summary: `作废分销单 ${order.orderNo}（总额 ${num(order.totalAmount)} 元，已收 ${paid} 元已退回，库存/串码/应收已回滚）`,
      });
    });
    return res.json({ ok: true });
  }),
);

distributionRouter.post(
  '/update-dist-order-note',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const orderId = reqId(b.orderId ?? b.id, '分销单 id');
    const order = await requireDistOrder(db, tid, orderId);
    if (b.note == null) fail('没有要修改的字段');
    await db.update(distOrders).set({ note: s(b.note) }).where(eq(distOrders.id, order.id));
    await writeOpLog(db, {
      tenantId: tid,
      accountId: (req as any).user?.accountId ?? null,
      action: 'edit',
      targetType: 'dist_order',
      targetId: order.id,
      summary: `修改分销单 ${order.orderNo} 备注`,
    });
    return res.json({ ok: true });
  }),
);
