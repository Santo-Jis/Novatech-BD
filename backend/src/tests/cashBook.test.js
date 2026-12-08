/** cashBook.test.js — ক্যাশ-বুক তালিকা/CSV এবং ম্যানুয়াল অ্যাডজাস্টমেন্টের নিয়ম */
jest.mock('../config/db', () => {
    const query = jest.fn();
    const client = { query: jest.fn() };
    return { query, withTransaction: jest.fn(async (cb) => cb(client)), __client: client };
});
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../services/cashLedger.service', () => ({
    postCash: jest.fn(),
    reverseCash: jest.fn(),
    getBalancesByAccount: jest.fn(),
    ACCOUNTS: ['cash', 'bkash', 'nagad', 'rocket', 'bank'],
    CATEGORIES: ['cash_sale', 'collection', 'credit_payment', 'shortage_payment', 'expense', 'supplier_payment', 'salary', 'salary_advance', 'opening', 'adjustment'],
    todayBD: () => '2026-12-07',
    ledgerStart: () => '2026-12-01',
}));

const db = require('../config/db');
const led = require('../services/cashLedger.service');
const { listEntries, buildCsv, csvCell } = require('../services/cashBook.service');
const ctl = require('../controllers/cashBook.controller');

const client = db.__client;
const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); r.send = jest.fn(() => r); r.setHeader = jest.fn(); return r; };
const req = (o = {}) => ({ tenantId: 'T', user: { id: 'U' }, params: {}, query: {}, body: {}, ...o });
const accts = { cash: { balance: 100 }, bkash: { balance: 5 }, nagad: { balance: 0 }, rocket: { balance: 0 }, bank: { balance: 0 } };

beforeEach(() => { jest.clearAllMocks(); led.getBalancesByAccount.mockResolvedValue(accts); });

const mockBook = (rows = []) => {
    db.query
        .mockResolvedValueOnce({ rows: [{ opening: '100', total_in: '50', total_out: '20', transfer_in: '0', transfer_out: '0' }] })
        .mockResolvedValueOnce({ rows });
};

describe('listEntries', () => {
    test('closing = opening + in − out', async () => {
        mockBook();
        const r = await listEntries('T', { account: 'cash', from: '2026-12-01', to: '2026-12-07' });
        expect(r).toMatchObject({ opening: 100, total_in: 50, total_out: 20, closing: 130, total: 0 });
    });
    test('SR স্থানান্তর আলাদা: in/out-এ নেই, closing-এ আছে', async () => {
        db.query
            .mockResolvedValueOnce({ rows: [{ opening: '0', total_in: '100', total_out: '40', transfer_in: '10', transfer_out: '30' }] })
            .mockResolvedValueOnce({ rows: [] });
        const r = await listEntries('T', { account: 'cash', from: '2026-12-01', to: '2026-12-07' });
        expect(r).toMatchObject({ total_in: 100, total_out: 40, transfer_in: 10, transfer_out: 30, closing: 40 });   // 100 − 40 + 10 − 30
        expect(db.query.mock.calls[0][0]).toMatch(/category <> 'sr_settlement'/);
    });
    test('ভুল ইনপুট বাতিল', async () => {
        await expect(listEntries('T', { account: 'xx', from: '2026-12-01', to: '2026-12-07' })).rejects.toMatchObject({ code: 'CASH_BOOK_INVALID' });
        await expect(listEntries('T', { account: 'cash', from: '2026-02-30', to: '2026-12-07' })).rejects.toMatchObject({ code: 'CASH_BOOK_INVALID' });
        await expect(listEntries('T', { account: 'cash', from: '2026-12-08', to: '2026-12-07' })).rejects.toMatchObject({ code: 'CASH_BOOK_INVALID' });
        await expect(listEntries('T', { account: 'cash', from: '2026-12-01', to: '2026-12-07', category: 'zzz' })).rejects.toMatchObject({ code: 'CASH_BOOK_INVALID' });
        expect(db.query).not.toHaveBeenCalled();
    });
    test('সারি ম্যাপ: তারিখ, লেবেল, উল্টো চিহ্ন', async () => {
        mockBook([{ id: '1', entry_date: '2026-12-03', created_at: new Date(), account: 'cash', direction: 'in', amount: '10', category: 'adjustment', reverses_id: 'x', balance_after: '110', total_rows: '1' }]);
        const r = await listEntries('T', { account: 'cash', from: '2026-12-01', to: '2026-12-07' });
        expect(r.total).toBe(1);
        expect(r.rows[0]).toMatchObject({ amount: 10, balance_after: 110, is_reversal: true, category_label: 'ম্যানুয়াল অ্যাডজাস্টমেন্ট' });
    });
});

describe('CSV', () => {
    test('সূত্র-ইনজেকশন আটকায়, কমা/উদ্ধৃতি ঠিক', () => {
        expect(csvCell('=1+1')).toBe("'=1+1");
        expect(csvCell('-5')).toBe("'-5");
        expect(csvCell('a,b')).toBe('"a,b"');
        expect(csvCell('say "hi"')).toBe('"say ""hi"""');
        expect(csvCell(null)).toBe('');
    });
    test('BOM + শুরু/মোট সারি', async () => {
        mockBook([{ id: '1', entry_date: '2026-12-03', created_at: new Date(), account: 'cash', direction: 'out', amount: '20', category: 'expense', note: '=cmd', balance_after: '80', total_rows: '1' }]);
        const { csv } = await buildCsv('T', { account: 'cash', from: '2026-12-01', to: '2026-12-07' });
        expect(csv.charCodeAt(0)).toBe(0xFEFF);
        expect(csv).toContain("'=cmd");
        expect(csv).toContain('মোট');
    });
});

describe('getCashBook', () => {
    test('সারাংশ, সব অ্যাকাউন্টের ব্যালেন্স, পাতা', async () => {
        mockBook();
        const res = mkRes();
        await ctl.getCashBook(req({ query: { from: '2026-12-01', to: '2026-12-07', limit: '500' } }), res);
        const b = res.json.mock.calls[0][0];
        expect(b.summary.closing).toBe(130);
        expect(b.accounts).toEqual({ cash: 100, bkash: 5, nagad: 0, rocket: 0, bank: 0 });
        expect(b.pagination.limit).toBe(100);
    });
    test('ভুল তারিখে ৪০০', async () => {
        const res = mkRes();
        await ctl.getCashBook(req({ query: { from: 'bad', to: '2026-12-07' } }), res);
        expect(res.status).toHaveBeenCalledWith(400);
    });
});

describe('createAdjustment', () => {
    const body = (o = {}) => ({ account: 'cash', direction: 'in', amount: 500, note: 'গণনায় ফারাক', idempotency_key: 'key-12345678', ...o });
    test('সফল: adjustment ক্যাটাগরি, manual_adjustments সোর্স, ২০১', async () => {
        led.postCash.mockResolvedValue({ entry: { id: 'E' }, duplicate: false });
        const res = mkRes();
        await ctl.createAdjustment(req({ body: body() }), res);
        expect(led.postCash).toHaveBeenCalledWith(client, expect.objectContaining({
            category: 'adjustment', sourceTable: 'manual_adjustments', sourceId: 'key-12345678', entryDate: '2026-12-07', createdBy: 'U', amount: 500,
        }));
        expect(res.status).toHaveBeenCalledWith(201);
    });
    test('একই key আবার → ২০০ duplicate', async () => {
        led.postCash.mockResolvedValue({ entry: { id: 'E' }, duplicate: true });
        const res = mkRes();
        await ctl.createAdjustment(req({ body: body() }), res);
        expect(res.status).toHaveBeenCalledWith(200);
    });
    test.each([
        ['কারণ ছোট', { note: 'ab' }], ['পরিমাণ ০', { amount: 0 }], ['ঋণাত্মক', { amount: -5 }],
        ['ভুল অ্যাকাউন্ট', { account: 'visa' }], ['ভুল দিক', { direction: 'sideways' }],
        ['key নেই', { idempotency_key: '' }], ['ভবিষ্যৎ তারিখ', { date: '2026-12-08' }], ['হিসাব শুরুর আগে', { date: '2026-11-30' }],
    ])('%s → ৪০০, কিছু লেখা হয় না', async (_n, o) => {
        const res = mkRes();
        await ctl.createAdjustment(req({ body: body(o) }), res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(led.postCash).not.toHaveBeenCalled();
    });
    test('একই key ভিন্ন তথ্য → ৪০৯', async () => {
        led.postCash.mockRejectedValue(Object.assign(new Error('x'), { code: 'CASH_LEDGER_CONFLICT' }));
        const res = mkRes();
        await ctl.createAdjustment(req({ body: body() }), res);
        expect(res.status).toHaveBeenCalledWith(409);
    });
});

describe('reverseAdjustment', () => {
    test('কারণ ছাড়া ৪০০', async () => {
        const res = mkRes();
        await ctl.reverseAdjustment(req({ params: { id: 'A' }, body: {} }), res);
        expect(res.status).toHaveBeenCalledWith(400);
    });
    test('অ্যাডজাস্টমেন্ট নয়/অন্য টেন্যান্ট → ৪০৪', async () => {
        client.query.mockResolvedValueOnce({ rows: [] });
        const res = mkRes();
        await ctl.reverseAdjustment(req({ params: { id: 'A' }, body: { reason: 'ভুল ছিল' } }), res);
        expect(res.status).toHaveBeenCalledWith(404);
        expect(led.reverseCash).not.toHaveBeenCalled();
    });
    test('সফল উল্টো এন্ট্রি', async () => {
        client.query.mockResolvedValueOnce({ rows: [{ source_table: 'manual_adjustments', source_id: 'k' }] });
        led.reverseCash.mockResolvedValue({ id: 'R' });
        const res = mkRes();
        await ctl.reverseAdjustment(req({ params: { id: 'A' }, body: { reason: 'ভুল ছিল' } }), res);
        expect(led.reverseCash).toHaveBeenCalledWith(client, expect.objectContaining({ tenantId: 'T', sourceTable: 'manual_adjustments', sourceId: 'k' }));
        expect(res.status).toHaveBeenCalledWith(200);
    });
    test('আগেই বাতিল → ৪০৯', async () => {
        client.query.mockResolvedValueOnce({ rows: [{ source_table: 'manual_adjustments', source_id: 'k' }] });
        led.reverseCash.mockResolvedValue(null);
        const res = mkRes();
        await ctl.reverseAdjustment(req({ params: { id: 'A' }, body: { reason: 'ভুল ছিল' } }), res);
        expect(res.status).toHaveBeenCalledWith(409);
    });
});
