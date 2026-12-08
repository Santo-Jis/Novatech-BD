// SR-এর হাতে থাকা নগদ (sr_holding) ↔ কোম্পানির নগদ।
// SR-এর নগদ বিক্রি/আদায় প্রথমে sr_holding-এ জমা হয় (প্রতিটি সারিতে SR-এর id)।
// সেটেলমেন্ট অনুমোদন/বিতর্কে: SR-এর হাতের পুরো ব্যালেন্স খালাস (sr_holding থেকে বেরোয়) এবং
// SR-এর আসলে জমা দেওয়া নগদ (cash_collected) কোম্পানির নগদে ঢোকে।
// ঘাটতি (সিস্টেম − জমা) লেজারে থাকে না — সেটা আগের মতোই SR-এর বকেয়ায় (dues_ledger) থাকে,
// শোধ হলে payShortage কোম্পানির নগদে ঢোকায়।
const { postCash, todayBD } = require('./cashLedger.service');

const round2 = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;

/** এই SR-এর হাতে লেজার অনুযায়ী এখন কত নগদ */
const getHeldCash = async (client, tenantId, workerId) => {
    const r = await client.query(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS held
           FROM cash_ledger WHERE tenant_id = $1 AND account = 'sr_holding' AND worker_id = $2`,
        [tenantId, workerId]
    );
    return round2(r.rows[0]?.held);
};

/**
 * @param {object} p.settlement - daily_settlements সারি (id, worker_id, cash_collected, settlement_date)
 * পুনরায় ডাকলেও নিরাপদ (উৎস একই, তাই duplicate ধরা পড়ে)।
 */
const releaseSettlementCash = async (client, { tenantId, settlement, userId, status = 'approved' }) => {
    const workerId = settlement.worker_id;
    const srCash   = round2(settlement.cash_collected);
    const date     = todayBD();
    const label    = status === 'disputed' ? 'সেটেলমেন্ট (বিতর্কিত)' : 'সেটেলমেন্ট অনুমোদন';

    // এই সেটেলমেন্ট যতটা নগদ কভার করেছে (সিস্টেম হিসাব = জমা − ফারাক) ততটাই খালাস হয়।
    // জমা দেওয়ার পরে অনুমোদনের আগে SR আরও বিক্রি/আদায় করলে সেটা তার হাতেই থাকে, পরের সেটেলমেন্টে যায়।
    const systemCash = round2(round2(settlement.cash_collected) - round2(settlement.cash_difference));
    const held = await getHeldCash(client, tenantId, workerId);
    const releaseAmt = Math.min(held, systemCash);
    let released = null;
    if (releaseAmt > 0) {
        released = await postCash(client, {
            tenantId, entryDate: date, direction: 'out', amount: releaseAmt, category: 'sr_settlement',
            account: 'sr_holding', workerId, sourceTable: 'settlement_holding', sourceId: settlement.id,
            note: `${label}: SR-এর হাতের নগদ খালাস ৳${releaseAmt}`, createdBy: userId,
        });
    }
    const received = await postCash(client, {
        tenantId, entryDate: date, direction: 'in', amount: srCash, category: 'sr_settlement',
        account: 'cash', workerId, sourceTable: 'settlement_cash', sourceId: settlement.id,
        note: `${label}: SR জমা ৳${srCash}${releaseAmt > 0 && releaseAmt !== srCash ? ` (সিস্টেম হিসাব ৳${releaseAmt})` : ''}`, createdBy: userId,
    });
    return { held, releaseAmt, released, received };
};

module.exports = { getHeldCash, releaseSettlementCash };
