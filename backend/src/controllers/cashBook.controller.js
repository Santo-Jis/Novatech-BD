// ক্যাশ-বুক (শুধু Admin): লেজারের তালিকা, অ্যাকাউন্ট-ভিত্তিক ব্যালেন্স, CSV, ম্যানুয়াল অ্যাডজাস্টমেন্ট।
// অ্যাডজাস্টমেন্ট কোনো এন্ট্রি বদলায় না/মোছে না — নতুন এন্ট্রি লেখে; ভুল হলে উল্টো এন্ট্রি।
const { withTransaction } = require('../config/db');
const logger = require('../config/logger');
const {
    postCash, reverseCash, getBalancesByAccount, ACCOUNTS, todayBD, ledgerStart,
} = require('../services/cashLedger.service');
const { listEntries, buildCsv } = require('../services/cashBook.service');

const monthStart = () => todayBD().slice(0, 8) + '01';
const clampInt = (v, d, min, max) => Math.min(max, Math.max(min, parseInt(v, 10) || d));

const filtersFrom = (q) => ({
    account:  q.account || 'cash',
    from:     q.from || monthStart(),
    to:       q.to || todayBD(),
    category: q.category || null,
});

const handleKnown = (res, e, fallback) => {
    if (e.code === 'CASH_BOOK_INVALID' || e.code === 'CASH_LEDGER_INVALID') {
        return res.status(400).json({ success: false, message: e.message });
    }
    if (e.code === 'CASH_LEDGER_CONFLICT') {
        return res.status(409).json({ success: false, message: 'এই অনুরোধ আগেই ভিন্ন তথ্য দিয়ে জমা হয়েছে। পাতা রিফ্রেশ করে আবার চেষ্টা করুন।' });
    }
    logger.error(`❌ ${fallback}:`, e.message);
    return res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
};

// GET /api/admin/cash-book?account=&from=&to=&category=&page=&limit=
const getCashBook = async (req, res) => {
    try {
        const f = filtersFrom(req.query);
        const limit = clampInt(req.query.limit, 50, 1, 100);
        const page  = clampInt(req.query.page, 1, 1, 100000);
        const [book, accounts] = await Promise.all([
            listEntries(req.tenantId, { ...f, limit, offset: (page - 1) * limit }),
            getBalancesByAccount(req.tenantId),
        ]);
        return res.status(200).json({
            success: true,
            data: book.rows,
            summary: { account: f.account, from: f.from, to: f.to, opening: book.opening, total_in: book.total_in, total_out: book.total_out, transfer_in: book.transfer_in, transfer_out: book.transfer_out, closing: book.closing },
            accounts: Object.fromEntries(ACCOUNTS.map(a => [a, accounts[a].balance])),
            ledger_start: ledgerStart(),
            pagination: { page, limit, total: book.total, totalPages: Math.max(1, Math.ceil(book.total / limit)) },
        });
    } catch (e) {
        return handleKnown(res, e, 'Cash Book Error');
    }
};

// GET /api/admin/cash-book/export
const exportCashBook = async (req, res) => {
    try {
        const f = filtersFrom(req.query);
        const { csv, truncated } = await buildCsv(req.tenantId, f);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="cash-book-${f.account}-${f.from}_${f.to}.csv"`);
        if (truncated) res.setHeader('X-Truncated', 'true');
        return res.status(200).send(csv);
    } catch (e) {
        return handleKnown(res, e, 'Cash Book Export Error');
    }
};

// POST /api/admin/cash-book/adjustments
// body: { account, direction: 'in'|'out', amount, date?, note, idempotency_key }
const createAdjustment = async (req, res) => {
    try {
        const { account, direction, amount, date, note, idempotency_key } = req.body || {};
        const amt = parseFloat(amount);
        const cleanNote = String(note || '').trim();
        const key = String(idempotency_key || '').trim();

        if (!ACCOUNTS.includes(account))            return res.status(400).json({ success: false, message: 'অ্যাকাউন্ট বেছে নিন।' });
        if (!['in', 'out'].includes(direction))      return res.status(400).json({ success: false, message: 'ঢোকা না বেরোনো — বেছে নিন।' });
        if (!(amt > 0) || amt > 1e9)                 return res.status(400).json({ success: false, message: 'সঠিক পরিমাণ দিন।' });
        if (cleanNote.length < 5)                    return res.status(400).json({ success: false, message: 'কেন অ্যাডজাস্ট করছেন — কারণ লিখুন (কমপক্ষে ৫ অক্ষর)।' });
        if (cleanNote.length > 500)                  return res.status(400).json({ success: false, message: 'কারণ ৫০০ অক্ষরের মধ্যে লিখুন।' });
        if (key.length < 8 || key.length > 100)      return res.status(400).json({ success: false, message: 'idempotency_key দরকার।' });

        const entryDate = date || todayBD();
        if (entryDate > todayBD())                   return res.status(400).json({ success: false, message: 'ভবিষ্যতের তারিখে অ্যাডজাস্টমেন্ট হয় না।' });
        if (entryDate < ledgerStart())               return res.status(400).json({ success: false, message: `হিসাব শুরুর (${ledgerStart()}) আগের তারিখ দেওয়া যাবে না।` });

        const result = await withTransaction((client) => postCash(client, {
            tenantId: req.tenantId, entryDate, direction, amount: amt, category: 'adjustment', account,
            sourceTable: 'manual_adjustments', sourceId: key,
            note: `ম্যানুয়াল অ্যাডজাস্টমেন্ট: ${cleanNote}`, createdBy: req.user.id,
        }));
        logger.info(`💼 ম্যানুয়াল ক্যাশ অ্যাডজাস্টমেন্ট: ${account} ${direction} ৳${amt} by ${req.user.id}`);
        return res.status(result.duplicate ? 200 : 201).json({
            success: true, duplicate: result.duplicate, data: result.entry,
            message: result.duplicate ? 'এই অ্যাডজাস্টমেন্ট আগেই জমা হয়েছে।' : 'অ্যাডজাস্টমেন্ট জমা হয়েছে।',
        });
    } catch (e) {
        return handleKnown(res, e, 'Create Adjustment Error');
    }
};

// POST /api/admin/cash-book/adjustments/:id/reverse  body: { reason }
const reverseAdjustment = async (req, res) => {
    try {
        const reason = String(req.body?.reason || '').trim();
        if (reason.length < 5) return res.status(400).json({ success: false, message: 'বাতিলের কারণ লিখুন (কমপক্ষে ৫ অক্ষর)।' });

        const out = await withTransaction(async (client) => {
            const found = await client.query(
                `SELECT source_table, source_id FROM cash_ledger
                  WHERE id = $1 AND tenant_id = $2 AND category = 'adjustment' AND reverses_id IS NULL`,
                [req.params.id, req.tenantId]
            );
            if (!found.rows.length) return { notFound: true };
            const { source_table: sourceTable, source_id: sourceId } = found.rows[0];
            if (!sourceTable) return { notFound: true };
            const rev = await reverseCash(client, {
                tenantId: req.tenantId, sourceTable, sourceId, reason, createdBy: req.user.id,
            });
            return { rev };
        });
        if (out.notFound) return res.status(404).json({ success: false, message: 'অ্যাডজাস্টমেন্ট পাওয়া যায়নি।' });
        if (!out.rev)     return res.status(409).json({ success: false, message: 'এটা আগেই বাতিল করা হয়েছে।' });
        return res.status(200).json({ success: true, data: out.rev, message: 'উল্টো এন্ট্রি দিয়ে বাতিল করা হয়েছে।' });
    } catch (e) {
        return handleKnown(res, e, 'Reverse Adjustment Error');
    }
};

module.exports = { getCashBook, exportCashBook, createAdjustment, reverseAdjustment };
