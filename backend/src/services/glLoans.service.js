const cashLedger = require('./cashLedger.service');
const persons = require('./glPersons.service');

// ============================================================
// Accounting Phase 4g — ব্যক্তির কাছ থেকে নেওয়া ধার (আমাদের দেনা)
//   ধার নেওয়া   → cash_ledger 'person_borrow'  (in)  → Dr নগদ / Cr 2510
//   ফেরত দেওয়া  → cash_ledger 'person_payback' (out) → Dr 2510 / Cr নগদ
//   শুরুর দেনা   → শুধু এখানে (opening_due); ওপেনিং জার্নাল Dr 3100 / Cr 2510 আলাদাভাবে দিতে হয়
// ============================================================

const LOAN_ACCOUNT_CODE = '2510';
const MAX_AMOUNT = 100000000;
const fail = (message, code = 'LOAN_ERROR', status = 400) => Object.assign(new Error(message), { code, status });
const q = (client) => (sql, params) => client.query(sql, params);
const round2 = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const isYmd = (s) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const clean = (v, max) => (v === undefined || v === null) ? null : (String(v).trim().slice(0, max) || null);
const LOAN_SQL = persons.loanSql('e');

const loanBalance = async (client, tenantId, personId, excludeEntryId = null) => {
    const a = persons.loanSql('x');
    const r = await q(client)(
        `SELECT ${a}::numeric AS bal FROM gl_person_entries x
          WHERE x.tenant_id = $1 AND x.person_id = $2 ${excludeEntryId ? 'AND x.id <> $3' : ''}`,
        excludeEntryId ? [tenantId, personId, excludeEntryId] : [tenantId, personId]);
    return round2(r.rows[0].bal);
};

const listLenders = async (client, tenantId) => {
    const rows = (await q(client)(
        `SELECT p.id, p.name, p.kind, p.phone, p.note, p.is_active,
                to_char(p.loan_due_date, 'YYYY-MM-DD') AS loan_due_date,
                ${LOAN_SQL}::numeric AS balance,
                COALESCE(SUM(e.amount) FILTER (WHERE e.voided_at IS NULL AND e.entry_type IN ('opening_due','borrow')), 0) AS total_borrowed,
                COALESCE(SUM(e.amount) FILTER (WHERE e.voided_at IS NULL AND e.entry_type = 'payback'), 0) AS total_paid,
                MAX(e.entry_date) FILTER (WHERE e.voided_at IS NULL) AS last_entry_date
           FROM gl_persons p
           JOIN gl_person_entries e ON e.person_id = p.id AND e.tenant_id = p.tenant_id
                                   AND e.entry_type IN ('opening_due','borrow','payback')
          WHERE p.tenant_id = $1
          GROUP BY p.id
          ORDER BY ${LOAN_SQL} DESC, p.name`, [tenantId])).rows
        .map(r => ({ ...r, balance: round2(r.balance), total_borrowed: round2(r.total_borrowed), total_paid: round2(r.total_paid) }));
    const total = round2(rows.reduce((a, r) => a + r.balance, 0));
    let glBalance = null;
    try {
        const g = (await q(client)(
            `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS bal
               FROM gl_journal_lines l
               JOIN gl_journals j ON j.id = l.journal_id
               JOIN gl_accounts a ON a.id = l.account_id
              WHERE j.tenant_id = $1 AND j.status = 'posted' AND a.code = $2`, [tenantId, LOAN_ACCOUNT_CODE])).rows[0];
        glBalance = round2(g.bal);
    } catch (e) { glBalance = null; }
    return { lenders: rows, summary: { total, gl_balance: glBalance, difference: glBalance === null ? null : round2(total - glBalance) } };
};

/** নতুন ধারদাতা (বা আগের ব্যক্তি) + ঐচ্ছিক শুরুর দেনা। একই নামে আগে থাকলে সেই ব্যক্তিই ব্যবহার হয়। */
const createLender = async (client, tenantId, input, userId, todayYmd) => {
    const name = clean(input.name, 120);
    if (!name) throw fail('নাম দিন।', 'NAME_REQUIRED');
    const opening = round2(input.opening_due);
    if (opening < 0 || opening > MAX_AMOUNT) throw fail('শুরুর দেনার অঙ্ক ঠিক নয়।', 'BAD_AMOUNT');
    const date = input.opening_date || todayYmd;
    if (opening > 0 && !isYmd(date)) throw fail('তারিখ ঠিক নয় (YYYY-MM-DD)।', 'BAD_DATE');

    let p = (await q(client)('SELECT * FROM gl_persons WHERE tenant_id = $1 AND lower(name) = lower($2)', [tenantId, name])).rows[0];
    if (!p) p = await persons.createPerson(client, tenantId, { name, kind: 'person', phone: input.phone, note: input.note }, userId, todayYmd);
    if (opening > 0) {
        await q(client)(
            `INSERT INTO gl_person_entries (tenant_id, person_id, entry_date, entry_type, amount, note, created_by)
             VALUES ($1,$2,$3,'opening_due',$4,$5,$6)`,
            [tenantId, p.id, date, opening, 'শুরুর দেনা', userId || null]);
    }
    return p;
};

const addLoanEntry = async (client, tenantId, personId, input, userId, todayYmd) => {
    const type = input.entry_type;
    if (!['borrow', 'payback'].includes(type)) throw fail('ধরন হবে ধার নেওয়া অথবা ফেরত দেওয়া।', 'BAD_TYPE');
    const amount = round2(input.amount);
    if (!(amount > 0) || amount > MAX_AMOUNT) throw fail('অঙ্ক ঠিক নয়।', 'BAD_AMOUNT');
    const date = input.entry_date || todayYmd;
    if (!isYmd(date)) throw fail('তারিখ ঠিক নয় (YYYY-MM-DD)।', 'BAD_DATE');
    if (todayYmd && date > todayYmd) throw fail('ভবিষ্যতের তারিখ দেওয়া যাবে না।', 'FUTURE_DATE');
    const account = cashLedger.accountOf(input.method || 'cash');
    if (!account) throw fail('পেমেন্ট পদ্ধতি ঠিক নয়।', 'BAD_METHOD');

    const person = (await q(client)('SELECT * FROM gl_persons WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, personId])).rows[0];
    if (!person) throw fail('ব্যক্তি পাওয়া যায়নি।', 'PERSON_NOT_FOUND', 404);
    if (!person.is_active) throw fail('এই ব্যক্তি নিষ্ক্রিয়।', 'PERSON_INACTIVE');

    const bal = await loanBalance(client, tenantId, personId);
    if (type === 'payback' && amount > bal + 0.005) throw fail(`দেনার চেয়ে বেশি ফেরত দেওয়া যায় না (দেনা ${bal})।`, 'OVER_PAYBACK');

    const note = clean(input.note, 300);
    const row = (await q(client)(
        `INSERT INTO gl_person_entries (tenant_id, person_id, entry_date, entry_type, amount, account, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [tenantId, personId, date, type, amount, account, note, userId || null])).rows[0];

    const cash = await cashLedger.postCash(client, {
        tenantId, entryDate: date,
        direction: type === 'borrow' ? 'in' : 'out',
        amount, account,
        category: type === 'borrow' ? 'person_borrow' : 'person_payback',
        sourceTable: 'gl_person_entries', sourceId: row.id,
        note: `${person.name}${note ? ` — ${note}` : ''}`,
        createdBy: userId || null,
    });
    if (cash && cash.entry) {
        await q(client)('UPDATE gl_person_entries SET cash_ledger_id = $1 WHERE id = $2', [cash.entry.id, row.id]);
        row.cash_ledger_id = cash.entry.id;
    }
    return { entry: row, balance: round2(type === 'borrow' ? bal + amount : bal - amount) };
};

const voidLoanEntry = async (client, tenantId, entryId, reason, userId, todayYmd) => {
    const e = (await q(client)('SELECT * FROM gl_person_entries WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, entryId])).rows[0];
    if (!e || !persons.LOAN_TYPES.includes(e.entry_type)) throw fail('এন্ট্রি পাওয়া যায়নি।', 'ENTRY_NOT_FOUND', 404);
    if (e.voided_at) throw fail('এন্ট্রি আগেই বাতিল হয়েছে।', 'ALREADY_VOID');
    const why = clean(reason, 300);
    if (!why) throw fail('বাতিলের কারণ লিখুন।', 'REASON_REQUIRED');
    if ((await loanBalance(client, tenantId, e.person_id, entryId)) < -0.005) {
        throw fail('এই এন্ট্রি বাতিল করলে দেনা ঋণাত্মক হয়ে যাবে — আগে পরের ফেরত এন্ট্রি বাতিল করুন।', 'NEGATIVE_BALANCE');
    }
    if (e.cash_ledger_id) {
        await cashLedger.reverseCash(client, {
            tenantId, sourceTable: 'gl_person_entries', sourceId: e.id,
            reason: `ধারের এন্ট্রি বাতিল: ${why}`, createdBy: userId || null, entryDate: todayYmd || null,
        });
    }
    await q(client)('UPDATE gl_person_entries SET voided_at = NOW(), voided_by = $1, void_reason = $2 WHERE id = $3', [userId || null, why, entryId]);
    return { id: entryId, voided: true };
};

module.exports = { LOAN_ACCOUNT_CODE, listLenders, createLender, addLoanEntry, voidLoanEntry };
