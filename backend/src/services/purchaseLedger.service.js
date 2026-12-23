// ============================================================
// অগ্রিম বিলিং: দাম হিসাব, কিস্তি, আর প্ল্যান বদলালে বাকি দিনের সমন্বয়।
// খাতা হিসেবে tenant_invoices ব্যবহার হয় (total_amount = টাকা)।
// seat_breakdown[0]-এ থাকে: kind ('advance' | 'installment'), booking_id,
// contract (মোট মূল্য, শুরু, শেষ, আগের জমা থেকে আনা ক্রেডিট)।
// frontend/src/constants/planPricing.js-এর quotePurchase()-এর সাথে সূত্র এক রাখতে হবে।
// ============================================================
const { getFallbackRate } = require('../constants/planRates');
const { BOOKABLE_ROLES } = require('./seatRates.service');

const ADVANCE_PCT = 40;
const DAY_MS = 86400000;

// '_inst' = ৪০% অগ্রিম + মাসিক কিস্তি (ছাড় অর্ধেক)
const CYCLES = {
  monthly:    { months: 1,  days: 30,  discount: 0 },
  '1yr':      { months: 12, days: 365, discount: 15 },
  '2yr':      { months: 24, days: 730, discount: 25 },
  '1yr_inst': { months: 12, days: 365, discount: 7.5,  installments: true },
  '2yr_inst': { months: 24, days: 730, discount: 12.5, installments: true },
};

const quotePurchase = (plan, seatCounts, cycle) => {
  const c = CYCLES[cycle] || CYCLES.monthly;
  let monthly = getFallbackRate(plan, 'admin') || 0;
  for (const role of BOOKABLE_ROLES) {
    monthly += (getFallbackRate(plan, role) || 0) * (Number(seatCounts?.[role]) || 0);
  }
  const total = Math.round(monthly * c.months * (1 - c.discount / 100));
  const payNow = c.installments ? Math.round(total * ADVANCE_PCT / 100) : total;
  const installments = [];
  if (c.installments) {
    // অগ্রিমই প্রথম মাস — বাকি টাকা ২য় মাস থেকে, প্রতি মাসের শুরুতে
    const count = c.months - 1;
    const each = Math.floor((total - payNow) / count);
    for (let i = 1; i <= count; i++) {
      installments.push(i === count ? total - payNow - each * (count - 1) : each);
    }
  }
  return { total, payNow, installments, days: c.days };
};

const dateOnly = (d) => new Date(d).toISOString().slice(0, 10);
const addMonths = (d, n) => {
  const x = new Date(d);
  const day = x.getUTCDate();
  x.setUTCDate(1);
  x.setUTCMonth(x.getUTCMonth() + n);
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
  x.setUTCDate(Math.min(day, last));
  return x;
};

// চলমান কেনাগুলোর অব্যবহৃত টাকা = (জমা দেওয়া) − (যতটুকু সময় ব্যবহার হয়েছে তার মূল্য)
const unusedCredit = (rows, now = Date.now()) => {
  const contracts = {};
  for (const r of rows) {
    const meta = r.seat_breakdown?.[0];
    if (!meta?.contract || meta.closed) continue;
    const k = (contracts[meta.booking_id] ??= { ...meta.contract, paid: Number(meta.contract.credit) || 0 });
    if (r.status === 'paid') k.paid += Number(r.total_amount) || 0;
  }
  let credit = 0;
  for (const k of Object.values(contracts)) {
    const start = new Date(k.start).getTime();
    const end = new Date(k.end).getTime();
    if (end <= now) continue;
    const used = Math.min(Math.max((now - start) / (end - start), 0), 1);
    credit += Math.max(k.paid - k.total * used, 0);
  }
  return Math.floor(credit);
};

// (tenant_id, period_start) ইউনিক — একই দিনে আরেকটা ইনভয়েস থাকলে পরের ফাঁকা দিনে বসে,
// যাতে দুটো অঙ্ক কখনো মিশে না যায়
const insertInvoice = async (client, { tenantId, plan, date, endDate, amount, status, meta, seq }) => {
  for (let shift = 0; shift < 31; shift++) {
    const day = dateOnly(new Date(new Date(date).getTime() + shift * DAY_MS));
    const res = await client.query(
      `INSERT INTO tenant_invoices
         (tenant_id, invoice_number, period_start, period_end, plan, seat_breakdown, total_amount, status, paid_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text, CASE WHEN $8::text = 'paid' THEN NOW() END)
       ON CONFLICT (tenant_id, period_start) DO NOTHING
       RETURNING id`,
      [tenantId, `INV-${day.replace(/-/g, '')}-${String(tenantId).slice(0, 8).toUpperCase()}-${seq}`,
       day, dateOnly(endDate), plan, JSON.stringify([meta]), amount, status]
    );
    if (res?.rowCount !== 0) return;
  }
  throw new Error('ইনভয়েস তৈরি করা যায়নি।');
};

// অনুমোদনের সময় কল হয়। before = আগের tenant row (নতুন কাস্টমারে null)।
// ফেরত: subscription কত দিন বাড়বে (বাকি-টাকার বোনাস দিনসহ)।
const recordPurchase = async (client, { tenantId, booking, before = null, now = new Date() }) => {
  const q = quotePurchase(booking.requested_plan, booking.seat_counts, booking.billing_cycle);
  const renewal = !!before && before.status === 'active' && before.plan === booking.requested_plan;

  let credit = 0;
  if (before && !renewal) {
    const res = await client.query(
      `SELECT id, status, total_amount, seat_breakdown FROM tenant_invoices WHERE tenant_id = $1`,
      [tenantId]
    );
    const rows = res?.rows || [];
    credit = unusedCredit(rows, now.getTime());
    // পুরনো প্ল্যানের ভবিষ্যৎ কিস্তি বাতিল (বকেয়া কিস্তি থেকে যায়), পুরনো চুক্তি বন্ধ
    await client.query(
      `DELETE FROM tenant_invoices
       WHERE tenant_id = $1 AND status = 'pending' AND period_start > CURRENT_DATE
         AND seat_breakdown->0->>'kind' = 'installment'`,
      [tenantId]
    );
    await client.query(
      `UPDATE tenant_invoices SET seat_breakdown = jsonb_set(seat_breakdown, '{0,closed}', 'true')
       WHERE tenant_id = $1 AND seat_breakdown->0->>'contract' IS NOT NULL`,
      [tenantId]
    );
  }

  const bonusDays = q.total > 0 ? Math.floor(credit / (q.total / q.days)) : 0;
  const days = q.days + bonusDays;
  const start = renewal && before.subscription_ends_at && new Date(before.subscription_ends_at) > now
    ? new Date(before.subscription_ends_at) : now;
  const end = new Date(start.getTime() + days * DAY_MS);
  const contract = { total: q.total + credit, credit, start: start.toISOString(), end: end.toISOString() };
  const line = (role, amount, kind) => ({
    role, seat_count: 1, rate: amount, subtotal: amount, kind, booking_id: booking.id, contract,
  });

  await insertInvoice(client, {
    tenantId, plan: booking.requested_plan, date: start > now ? start : now, endDate: end,
    amount: q.payNow, status: 'paid', seq: String(booking.id).slice(0, 6),
    meta: { ...line(q.installments.length ? `Advance ${ADVANCE_PCT}%` : 'Full payment', q.payNow, 'advance'), trx_id: booking.trx_id },
  });
  for (let i = 0; i < q.installments.length; i++) {
    const due = addMonths(start, i + 1);
    await insertInvoice(client, {
      tenantId, plan: booking.requested_plan, date: due, endDate: addMonths(start, i + 2),
      amount: q.installments[i], status: 'pending', seq: `${String(booking.id).slice(0, 6)}-${i + 1}`,
      meta: line(`Installment ${i + 1}/${q.installments.length}`, q.installments[i], 'installment'),
    });
  }
  return { days, bonusDays, credit, quote: q };
};

module.exports = { CYCLES, ADVANCE_PCT, quotePurchase, unusedCredit, recordPurchase };
