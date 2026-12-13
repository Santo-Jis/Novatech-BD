// ============================================================
// Accounting Phase 4a — আর্থিক রিপোর্ট (শুধু পড়ে; কিছু বদলায় না)
//   ট্রায়াল ব্যালেন্স · লাভ-ক্ষতি (Profit & Loss) · ব্যালেন্স শিট
// উৎস: শুধু পোস্টেড জার্নাল (gl_journals.status = 'posted')।
// ============================================================
const accounting = require('./accounting.service');

const fail = (message, code = 'REPORT_ERROR', status = 400) => Object.assign(new Error(message), { code, status });
const cents = (v) => Math.round((parseFloat(v) || 0) * 100);
const money = (c) => c / 100;
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())
    && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

// COGS = ব্যয়-ধরনের অ্যাকাউন্ট যার code ৫ দিয়ে শুরু; বাকি ব্যয় পরিচালন ব্যয়
const isCogs = (a) => a.type === 'expense' && String(a.code).startsWith('5');

/** প্রতিটি অ্যাকাউন্টের (from..to) মোট ডেবিট/ক্রেডিট (সেন্টে)। from না দিলে শুরু থেকে। */
const sumsByAccount = async (client, tenantId, from, to) => {
    const params = [tenantId, to];
    let cond = 'j.entry_date <= $2';
    if (from) { params.push(from); cond += ` AND j.entry_date >= $${params.length}`; }
    const r = await client.query(
        `SELECT l.account_id, COALESCE(SUM(l.debit),0) AS debit, COALESCE(SUM(l.credit),0) AS credit
           FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id
          WHERE l.tenant_id = $1 AND j.status = 'posted' AND ${cond}
          GROUP BY l.account_id`, params);
    return new Map(r.rows.map(x => [x.account_id, { d: cents(x.debit), c: cents(x.credit) }]));
};

const loadAccounts = async (client, tenantId) => {
    await accounting.ensureChartOfAccounts(client, tenantId);
    const all = await accounting.listAccounts(client, tenantId);
    return all.filter(a => !a.is_group);
};

const asOfDate = (v) => {
    const d = v || accounting.todayBD();
    if (!isYmd(d)) throw fail('তারিখ ঠিক নয় (YYYY-MM-DD)।', 'BAD_DATE');
    return d;
};

// ── ট্রায়াল ব্যালেন্স ───────────────────────────────────────
const trialBalance = async (client, tenantId, asOf) => {
    const date = asOfDate(asOf);
    const accounts = await loadAccounts(client, tenantId);
    const sums = await sumsByAccount(client, tenantId, null, date);
    const rows = [];
    let td = 0, tc = 0, bd = 0, bc = 0;
    for (const a of accounts) {
        const s = sums.get(a.id);
        if (!s || (s.d === 0 && s.c === 0)) continue;
        const net = s.d - s.c;
        const row = {
            account_id: a.id, code: a.code, name_bn: a.name_bn, name_en: a.name_en, type: a.type,
            debit: money(s.d), credit: money(s.c),
            closing_debit: money(net > 0 ? net : 0), closing_credit: money(net < 0 ? -net : 0),
        };
        td += s.d; tc += s.c; bd += net > 0 ? net : 0; bc += net < 0 ? -net : 0;
        rows.push(row);
    }
    rows.sort((x, y) => String(x.code).localeCompare(String(y.code)));
    return { as_of: date, rows, totals: { debit: money(td), credit: money(tc), closing_debit: money(bd), closing_credit: money(bc) },
             balanced: td === tc && bd === bc };
};

// ── লাভ-ক্ষতি ───────────────────────────────────────────────
const profitLoss = async (client, tenantId, from, to) => {
    const end = asOfDate(to);
    const start = from || `${end.slice(0, 7)}-01`;
    if (!isYmd(start)) throw fail('শুরুর তারিখ ঠিক নয়।', 'BAD_DATE');
    if (start > end) throw fail('শুরুর তারিখ শেষের তারিখের পরে হতে পারে না।', 'BAD_RANGE');
    const accounts = await loadAccounts(client, tenantId);
    const sums = await sumsByAccount(client, tenantId, start, end);
    const sec = { revenue: [], cogs: [], opex: [] };
    const tot = { revenue: 0, cogs: 0, opex: 0 };
    for (const a of accounts) {
        const s = sums.get(a.id);
        if (!s || (s.d === 0 && s.c === 0)) continue;
        let key; let amt;
        if (a.type === 'income') { key = 'revenue'; amt = s.c - s.d; }      // ছাড়/ফেরত (debit-normal) আপনা-আপনি বিয়োগ হয়
        else if (a.type === 'expense') { key = isCogs(a) ? 'cogs' : 'opex'; amt = s.d - s.c; }
        else continue;
        sec[key].push({ code: a.code, name_bn: a.name_bn, name_en: a.name_en, amount: money(amt) });
        tot[key] += amt;
    }
    Object.values(sec).forEach(l => l.sort((x, y) => String(x.code).localeCompare(String(y.code))));
    const gross = tot.revenue - tot.cogs;
    const net = gross - tot.opex;
    return {
        from: start, to: end, revenue: sec.revenue, cogs: sec.cogs, opex: sec.opex,
        totals: { revenue: money(tot.revenue), cogs: money(tot.cogs), gross_profit: money(gross), opex: money(tot.opex), net_profit: money(net) },
    };
};

// ── ব্যালেন্স শিট ───────────────────────────────────────────
const balanceSheet = async (client, tenantId, asOf) => {
    const date = asOfDate(asOf);
    const accounts = await loadAccounts(client, tenantId);
    const sums = await sumsByAccount(client, tenantId, null, date);
    const sec = { assets: [], liabilities: [], equity: [] };
    const tot = { assets: 0, liabilities: 0, equity: 0 };
    let income = 0, expense = 0;
    for (const a of accounts) {
        const s = sums.get(a.id);
        if (!s || (s.d === 0 && s.c === 0)) continue;
        if (a.type === 'income') { income += s.c - s.d; continue; }
        if (a.type === 'expense') { expense += s.d - s.c; continue; }
        const key = a.type === 'asset' ? 'assets' : a.type === 'liability' ? 'liabilities' : 'equity';
        const amt = key === 'assets' ? s.d - s.c : s.c - s.d;   // contra (জমাকৃত অবচয়, উত্তোলন) ঋণাত্মক দেখায়
        sec[key].push({ code: a.code, name_bn: a.name_bn, name_en: a.name_en, amount: money(amt) });
        tot[key] += amt;
    }
    Object.values(sec).forEach(l => l.sort((x, y) => String(x.code).localeCompare(String(y.code))));
    const earnings = income - expense;   // চলতি/জমা মুনাফা (বছর-শেষের ক্লোজিং এন্ট্রি না হওয়া পর্যন্ত এখানেই থাকে)
    const equityTotal = tot.equity + earnings;
    return {
        as_of: date, assets: sec.assets, liabilities: sec.liabilities, equity: sec.equity,
        current_earnings: money(earnings),
        totals: { assets: money(tot.assets), liabilities: money(tot.liabilities), equity: money(equityTotal),
                  liabilities_and_equity: money(tot.liabilities + equityTotal) },
        balanced: tot.assets === tot.liabilities + equityTotal,
    };
};

module.exports = { trialBalance, profitLoss, balanceSheet };
