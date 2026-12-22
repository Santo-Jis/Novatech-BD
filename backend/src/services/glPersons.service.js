const cashLedger = require('./cashLedger.service');
const accounting = require('./accounting.service');

// ============================================================
// Accounting Phase 3 — ব্যক্তির পাওনা (ব্যক্তি / SR / Ex-SR)
//   ধার দেওয়া  → cash_ledger 'person_lend'  (out) → অটো-পোস্টিং চালু থাকলে Dr 1440 / Cr নগদ
//   ফেরত পাওয়া → cash_ledger 'person_repay' (in)  → Dr নগদ / Cr 1440
//   শুরুর বাকি  → শুধু এখানে (ওপেনিং ব্যালেন্স জার্নাল আপনি ম্যানুয়ালি দেন)
// ক্যাশ বুক ও জেনারেল লেজার দুটোই একই লেনদেন থেকে ওঠে, তাই কখনো গরমিল হয় না।
// ============================================================

const KINDS = ['person', 'sr', 'ex_sr'];
const ENTRY_TYPES = ['opening', 'lend', 'repay'];
const PERSON_ACCOUNT_CODE = '1440';
const MAX_AMOUNT = 100000000;

const fail = (message, code = 'PERSON_ERROR', status = 400) => Object.assign(new Error(message), { code, status });
const q = (client) => (sql, params) => client.query(sql, params);
const round2 = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const isYmd = (s) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const clean = (v, max) => (v === undefined || v === null) ? null : (String(v).trim().slice(0, max) || null);

// ব্যালেন্স = শুরুর বাকি + ধার − ফেরত (বাতিল এন্ট্রি বাদ)
const balanceSql = (a = 'e') => `
    COALESCE(SUM(CASE WHEN ${a}.voided_at IS NOT NULL THEN 0
                      WHEN ${a}.entry_type IN ('opening','lend') THEN ${a}.amount
                      WHEN ${a}.entry_type = 'repay' THEN -${a}.amount END), 0)`;
const BALANCE_SQL = balanceSql('e');
// আমাদের দেনা (ব্যক্তি আমাদের ধার দিয়েছে) = শুরুর দেনা + ধার নেওয়া − ফেরত দেওয়া
const loanSql = (a = 'e') => `
    COALESCE(SUM(CASE WHEN ${a}.voided_at IS NOT NULL THEN 0
                      WHEN ${a}.entry_type IN ('opening_due','borrow') THEN ${a}.amount
                      WHEN ${a}.entry_type = 'payback' THEN -${a}.amount END), 0)`;
const LOAN_TYPES = ['opening_due', 'borrow', 'payback'];

const listPersons = async (client, tenantId, { includeInactive = false } = {}) => {
    const rows = (await q(client)(
        `SELECT p.id, p.name, p.kind, p.phone, p.note, p.is_active, p.created_at,
                ${BALANCE_SQL}::numeric AS balance,
                MAX(e.entry_date) FILTER (WHERE e.voided_at IS NULL) AS last_entry_date
           FROM gl_persons p
           LEFT JOIN gl_person_entries e ON e.person_id = p.id AND e.tenant_id = p.tenant_id
          WHERE p.tenant_id = $1 ${includeInactive ? '' : 'AND p.is_active'}
          GROUP BY p.id
          HAVING NOT (COUNT(*) FILTER (WHERE e.entry_type IN ('opening_due','borrow','payback')) > 0
                      AND COUNT(*) FILTER (WHERE e.entry_type IN ('opening','lend','repay')) = 0)
          ORDER BY ${BALANCE_SQL} DESC, p.name`, [tenantId])).rows
        .map(r => ({ ...r, balance: round2(r.balance) }));

    const total = round2(rows.reduce((a, r) => a + r.balance, 0));
    const byKind = Object.fromEntries(KINDS.map(k => [k, round2(rows.filter(r => r.kind === k).reduce((a, r) => a + r.balance, 0))]));

    // জেনারেল লেজারে 1440-এর ব্যালেন্স (পোস্টেড জার্নাল) — তালিকার সাথে তুলনার জন্য
    let glBalance = null;
    try {
        const g = (await q(client)(
            `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS bal
               FROM gl_journal_lines l
               JOIN gl_journals j  ON j.id = l.journal_id
               JOIN gl_accounts a  ON a.id = l.account_id
              WHERE j.tenant_id = $1 AND j.status = 'posted' AND a.code = $2`, [tenantId, PERSON_ACCOUNT_CODE])).rows[0];
        glBalance = round2(g.bal);
    } catch (e) { glBalance = null; }
    return {
        persons: rows,
        summary: { total, by_kind: byKind, gl_balance: glBalance,
                   difference: glBalance === null ? null : round2(total - glBalance) },
    };
};

const getPerson = async (client, tenantId, id) => {
    const p = (await q(client)('SELECT * FROM gl_persons WHERE tenant_id = $1 AND id = $2', [tenantId, id])).rows[0];
    if (!p) throw fail('ব্যক্তি পাওয়া যায়নি।', 'PERSON_NOT_FOUND', 404);
    const entries = (await q(client)(
        `SELECT id, entry_date, entry_type, amount, account, note, created_at, voided_at, void_reason
           FROM gl_person_entries WHERE tenant_id = $1 AND person_id = $2
          ORDER BY entry_date, created_at`, [tenantId, id])).rows;
    let run = 0; let loanRun = 0;
    const withBalance = entries.map(e => {
        const amt = round2(e.amount);
        const isLoan = LOAN_TYPES.includes(e.entry_type);
        if (!e.voided_at) {
            if (isLoan) loanRun = round2(loanRun + (e.entry_type === 'payback' ? -amt : amt));
            else run = round2(run + (e.entry_type === 'repay' ? -amt : amt));
        }
        return { ...e, amount: amt, running_balance: isLoan ? loanRun : run };
    });
    return { ...p, balance: run, loan_balance: loanRun, entries: withBalance.reverse() };
};

const createPerson = async (client, tenantId, input, userId, todayYmd) => {
    const name = clean(input.name, 120);
    if (!name) throw fail('নাম দিন।', 'NAME_REQUIRED');
    const kind = input.kind || 'person';
    if (!KINDS.includes(kind)) throw fail('ধরন ঠিক নয় (ব্যক্তি / SR / Ex-SR)।', 'BAD_KIND');
    const opening = round2(input.opening_balance);
    if (opening < 0 || opening > MAX_AMOUNT) throw fail('শুরুর বাকির অঙ্ক ঠিক নয়।', 'BAD_AMOUNT');
    const openDate = input.opening_date || todayYmd;
    if (opening > 0 && !isYmd(openDate)) throw fail('তারিখ ঠিক নয় (YYYY-MM-DD)।', 'BAD_DATE');

    let p;
    try {
        p = (await q(client)(
            `INSERT INTO gl_persons (tenant_id, name, kind, phone, note, created_by)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [tenantId, name, kind, clean(input.phone, 30), clean(input.note, 500), userId || null])).rows[0];
    } catch (e) {
        if (e.code === '23505') throw fail('এই নামে আগেই একজন আছেন।', 'DUPLICATE_NAME', 409);
        throw e;
    }
    if (opening > 0) {
        await q(client)(
            `INSERT INTO gl_person_entries (tenant_id, person_id, entry_date, entry_type, amount, note, created_by)
             VALUES ($1,$2,$3,'opening',$4,$5,$6)`,
            [tenantId, p.id, openDate, opening, 'শুরুর বাকি', userId || null]);
    }
    return p;
};

const updatePerson = async (client, tenantId, id, input) => {
    const cur = (await q(client)('SELECT * FROM gl_persons WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, id])).rows[0];
    if (!cur) throw fail('ব্যক্তি পাওয়া যায়নি।', 'PERSON_NOT_FOUND', 404);
    const sets = []; const vals = [tenantId, id];
    const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (input.name !== undefined) { const n = clean(input.name, 120); if (!n) throw fail('নাম খালি হতে পারে না।', 'NAME_REQUIRED'); add('name', n); }
    if (input.kind !== undefined) { if (!KINDS.includes(input.kind)) throw fail('ধরন ঠিক নয়।', 'BAD_KIND'); add('kind', input.kind); }
    if (input.phone !== undefined) add('phone', clean(input.phone, 30));
    if (input.note !== undefined) add('note', clean(input.note, 500));
    if (input.is_active !== undefined) {
        if (!input.is_active) {
            const b = (await q(client)(
                `SELECT ${BALANCE_SQL}::numeric AS bal, ${loanSql('e')}::numeric AS loan FROM gl_person_entries e WHERE e.tenant_id = $1 AND e.person_id = $2`, [tenantId, id])).rows[0];
            if (Math.abs(round2(b.bal)) > 0.005 || Math.abs(round2(b.loan)) > 0.005) throw fail('বাকি থাকলে নিষ্ক্রিয় করা যায় না — আগে শূন্য করুন।', 'BALANCE_NOT_ZERO');
        }
        add('is_active', !!input.is_active);
    }
    if (!sets.length) return cur;
    try {
        return (await q(client)(`UPDATE gl_persons SET ${sets.join(', ')}, updated_at = NOW() WHERE tenant_id = $1 AND id = $2 RETURNING *`, vals)).rows[0];
    } catch (e) {
        if (e.code === '23505') throw fail('এই নামে আগেই একজন আছেন।', 'DUPLICATE_NAME', 409);
        throw e;
    }
};

/** পুরোনো ধার: ক্যাশে হাত দেয় না। অটো-পোস্টিং চালু থাকলে Dr 1440 / Cr 3100 (মূলধন)। */
const postOldLoanJournal = async (client, tenantId, entry, personName, userId) => {
    const st = (await q(client)(
        `SELECT auto_post_enabled, go_live_date::text AS go_live_date FROM gl_settings WHERE tenant_id = $1`, [tenantId])).rows[0];
    if (!st || !st.auto_post_enabled || !st.go_live_date) return;
    const acc = (await q(client)(
        `SELECT code, id FROM gl_accounts WHERE tenant_id = $1 AND code IN ('1440','3100')`, [tenantId])).rows;
    const id = (c) => (acc.find(a => a.code === c) || {}).id;
    if (!id('1440') || !id('3100')) throw fail('অ্যাকাউন্ট 1440 বা 3100 পাওয়া যায়নি।', 'ACCOUNT_MISSING');
    const amount = round2(entry.amount);
    const day = String(input_date(entry));
    await accounting.createJournal(client, tenantId, {
        voucher_type: 'auto', entry_date: day < st.go_live_date ? st.go_live_date : day, post: true,
        description: `পুরোনো ধার (ক্যাশ ছাড়া) — ${personName}, মূল তারিখ ${day}`,
        source_table: 'gl_person_entries', source_id: entry.id,
        lines: [{ account_id: id('1440'), debit: amount, credit: 0 }, { account_id: id('3100'), debit: 0, credit: amount }],
    }, userId, { allowedTypes: ['auto'] });
};
// pg DATE কলাম Date অবজেক্ট হয়ে আসতে পারে
const input_date = (e) => (e.entry_date instanceof Date ? e.entry_date.toLocaleDateString('en-CA') : String(e.entry_date).slice(0, 10));

/**
 * ধার দেওয়া (lend) বা ফেরত নেওয়া (repay)। ক্যাশ বুকে ঢোকে; অটো-পোস্টিং চালু থাকলে জেনারেল লেজারেও।
 */
const addEntry = async (client, tenantId, personId, input, userId, todayYmd) => {
    const type = input.entry_type;
    if (!['opening', 'lend', 'repay'].includes(type)) throw fail('ধরন হবে ধার দেওয়া অথবা ফেরত নেওয়া।', 'BAD_TYPE');
    const amount = round2(input.amount);
    if (!(amount > 0) || amount > MAX_AMOUNT) throw fail('অঙ্ক ঠিক নয়।', 'BAD_AMOUNT');
    const date = input.entry_date || todayYmd;
    if (!isYmd(date)) throw fail('তারিখ ঠিক নয় (YYYY-MM-DD)।', 'BAD_DATE');
    if (todayYmd && date > todayYmd) throw fail('ভবিষ্যতের তারিখ দেওয়া যাবে না।', 'FUTURE_DATE');
    const account = type === 'opening' ? null : cashLedger.accountOf(input.method || 'cash');
    if (type !== 'opening' && !account) throw fail('পেমেন্ট পদ্ধতি ঠিক নয়।', 'BAD_METHOD');

    const person = (await q(client)('SELECT * FROM gl_persons WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, personId])).rows[0];
    if (!person) throw fail('ব্যক্তি পাওয়া যায়নি।', 'PERSON_NOT_FOUND', 404);
    if (!person.is_active) throw fail('এই ব্যক্তি নিষ্ক্রিয়।', 'PERSON_INACTIVE');

    const bal = round2((await q(client)(
        `SELECT ${BALANCE_SQL}::numeric AS bal FROM gl_person_entries e WHERE e.tenant_id = $1 AND e.person_id = $2`,
        [tenantId, personId])).rows[0].bal);
    if (type === 'repay' && amount > bal + 0.005) {
        throw fail(`বাকির চেয়ে বেশি ফেরত নেওয়া যায় না (বাকি ${bal})।`, 'OVER_REPAY');
    }

    const note = clean(input.note, 300);
    const row = (await q(client)(
        `INSERT INTO gl_person_entries (tenant_id, person_id, entry_date, entry_type, amount, account, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [tenantId, personId, date, type, amount, account, note, userId || null])).rows[0];

    if (type === 'opening') {
        await postOldLoanJournal(client, tenantId, { ...row, entry_date: date }, person.name, userId || null);
        return { entry: row, balance: round2(bal + amount) };
    }

    const cash = await cashLedger.postCash(client, {
        tenantId, entryDate: date,
        direction: type === 'lend' ? 'out' : 'in',
        amount, account,
        category: type === 'lend' ? 'person_lend' : 'person_repay',
        sourceTable: 'gl_person_entries', sourceId: row.id,
        note: `${person.name}${note ? ` — ${note}` : ''}`,
        createdBy: userId || null,
    });
    if (cash && cash.entry) {
        await q(client)('UPDATE gl_person_entries SET cash_ledger_id = $1 WHERE id = $2', [cash.entry.id, row.id]);
        row.cash_ledger_id = cash.entry.id;
    }
    return { entry: row, balance: round2(type === 'lend' ? bal + amount : bal - amount) };
};

/** ভুল এন্ট্রি বাতিল — ক্যাশ বুকে উল্টো এন্ট্রি যায় (মোছা হয় না), এন্ট্রি voided চিহ্নিত থাকে। */
const voidEntry = async (client, tenantId, entryId, reason, userId, todayYmd) => {
    const e = (await q(client)(
        'SELECT * FROM gl_person_entries WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, entryId])).rows[0];
    if (!e) throw fail('এন্ট্রি পাওয়া যায়নি।', 'ENTRY_NOT_FOUND', 404);
    if (e.voided_at) throw fail('এন্ট্রি আগেই বাতিল হয়েছে।', 'ALREADY_VOID');
    const why = clean(reason, 300);
    if (!why) throw fail('বাতিলের কারণ লিখুন।', 'REASON_REQUIRED');

    // বাতিল করলে ব্যালেন্স ঋণাত্মক হওয়া চলবে না
    const bal = round2((await q(client)(
        `SELECT ${balanceSql('x')}::numeric AS bal FROM gl_person_entries x
           WHERE x.tenant_id = $1 AND x.person_id = $2 AND x.id <> $3`,
        [tenantId, e.person_id, entryId])).rows[0].bal);
    if (bal < -0.005) throw fail('এই এন্ট্রি বাতিল করলে ব্যক্তির বাকি ঋণাত্মক হয়ে যাবে — আগে পরের এন্ট্রি বাতিল করুন।', 'NEGATIVE_BALANCE');

    if (e.cash_ledger_id) {
        await cashLedger.reverseCash(client, {
            tenantId, sourceTable: 'gl_person_entries', sourceId: e.id,
            reason: `ব্যক্তির পাওনার এন্ট্রি বাতিল: ${why}`, createdBy: userId || null, entryDate: todayYmd || null,
        });
    }
    if (e.entry_type === 'opening') {
        const j = (await q(client)(
            `SELECT id FROM gl_journals WHERE tenant_id = $1 AND source_table = 'gl_person_entries' AND source_id = $2
                AND reverses_id IS NULL AND status = 'posted'`, [tenantId, String(e.id)])).rows[0];
        if (j) await accounting.reverseJournal(client, tenantId, j.id, { entryDate: todayYmd || undefined, reason: why }, userId || null);
    }
    await q(client)(
        'UPDATE gl_person_entries SET voided_at = NOW(), voided_by = $1, void_reason = $2 WHERE id = $3',
        [userId || null, why, entryId]);
    return { id: entryId, voided: true };
};

module.exports = { loanSql, LOAN_TYPES, KINDS, ENTRY_TYPES, PERSON_ACCOUNT_CODE, listPersons, getPerson, createPerson, updatePerson, addEntry, voidEntry };
