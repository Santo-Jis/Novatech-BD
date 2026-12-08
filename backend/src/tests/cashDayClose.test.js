/** cashDayClose.test.js — দিন বন্ধের নিয়ম */
jest.mock('../config/db', () => {
    const query = jest.fn();
    const client = { query: jest.fn() };
    return { query, withTransaction: jest.fn(async (cb) => cb(client)), __client: client };
});
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../services/cashLedger.service', () => ({
    ACCOUNTS: ['cash', 'bkash', 'nagad', 'rocket', 'bank'],
    todayBD: () => '2026-12-08',
    ledgerStart: () => '2026-12-01',
}));
const db = require('../config/db');
const svc = require('../services/cashDayClose.service');
const ctl = require('../controllers/cashDayClose.controller');
const client = db.__client;
const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };

beforeEach(() => { jest.resetAllMocks(); db.withTransaction.mockImplementation(async (cb) => cb(client)); });

// client.query ক্রম: LOCK, last-close, balances, তারপর প্রতিটি INSERT
const setup = ({ last = null, bal = [{ account: 'cash', bal: '1000' }] } = {}) => {
    client.query
        .mockResolvedValueOnce({}) // LOCK
        .mockResolvedValueOnce({ rows: [{ d: last }] })
        .mockResolvedValueOnce({ rows: bal })
        .mockResolvedValue({ rows: [] });
};
const inserts = () => client.query.mock.calls.filter(c => /INSERT INTO cash_day_closes/.test(c[0]));

describe('closeDay', () => {
    test('মিলে গেলে পাঁচ অ্যাকাউন্টেই সারি লেখে', async () => {
        setup();
        const r = await svc.closeDay('T', { date: '2026-12-07', counts: { cash: 1000 }, userId: 'U', role: 'accountant' });
        expect(r.has_difference).toBe(false);
        expect(inserts()).toHaveLength(5);
        expect(inserts()[0][1]).toEqual(['T', '2026-12-07', 'cash', 1000, 1000, 0, null, 'U', 'accountant']);
        expect(inserts()[1][1][4]).toBeNull(); // গোনা দেওয়া হয়নি
    });
    test('ফারাক + নোট ছাড়া ৪০০', async () => {
        setup();
        await expect(svc.closeDay('T', { date: '2026-12-07', counts: { cash: 900 } })).rejects.toMatchObject({ code: 'CASH_CLOSE_INVALID' });
        expect(inserts()).toHaveLength(0);
    });
    test('ফারাক + নোট থাকলে লেখে, ফারাক ঠিক', async () => {
        setup();
        const r = await svc.closeDay('T', { date: '2026-12-07', counts: { cash: 900 }, note: 'একশ টাকা কম' });
        expect(r.has_difference).toBe(true);
        expect(inserts()[0][1][5]).toBe(-100);
    });
    test.each([
        ['আজ', '2026-12-08'], ['ভবিষ্যৎ', '2026-12-09'], ['হিসাব শুরুর আগে', '2026-11-30'], ['ভুল তারিখ', '2026-02-30'],
    ])('%s বন্ধ করা যায় না', async (_n, date) => {
        await expect(svc.closeDay('T', { date })).rejects.toMatchObject({ code: 'CASH_CLOSE_INVALID' });
        expect(client.query).not.toHaveBeenCalled();
    });
    test('আগেই বন্ধ থাকলে কনফ্লিক্ট', async () => {
        client.query.mockResolvedValueOnce({}).mockResolvedValueOnce({ rows: [{ d: '2026-12-07' }] });
        await expect(svc.closeDay('T', { date: '2026-12-06' })).rejects.toMatchObject({ code: 'CASH_CLOSE_CONFLICT' });
    });
    test('ভুল অ্যাকাউন্ট/অংক বাতিল', async () => {
        await expect(svc.closeDay('T', { date: '2026-12-07', counts: { visa: 1 } })).rejects.toMatchObject({ code: 'CASH_CLOSE_INVALID' });
        await expect(svc.closeDay('T', { date: '2026-12-07', counts: { cash: 'abc' } })).rejects.toMatchObject({ code: 'CASH_CLOSE_INVALID' });
    });
});

describe('getStatus', () => {
    test('কখনো বন্ধ না হলে ১ ডিসেম্বর থেকে গতকাল পর্যন্ত বাকি', async () => {
        db.query.mockResolvedValueOnce({ rows: [{ d: null }] }).mockResolvedValueOnce({ rows: [] });
        const s = await svc.getStatus('T');
        expect(s.pending_dates[0]).toBe('2026-12-01');
        expect(s.pending_dates.at(-1)).toBe('2026-12-07');
        expect(s.next_closable).toBe('2026-12-01');
    });
    test('গতকাল বন্ধ থাকলে কিছু বাকি নেই', async () => {
        db.query.mockResolvedValueOnce({ rows: [{ d: '2026-12-07' }] }).mockResolvedValueOnce({ rows: [] });
        expect((await svc.getStatus('T')).pending_dates).toEqual([]);
    });
});

describe('controller', () => {
    test('সফল → ২০১ এবং ভূমিকা পাঠায়', async () => {
        setup();
        const res = mkRes();
        await ctl.closeDay({ tenantId: 'T', user: { id: 'U', role: 'admin' }, body: { date: '2026-12-07' } }, res);
        expect(res.status).toHaveBeenCalledWith(201);
    });
    test('ইউনিক ভায়োলেশন → ৪০৯', async () => {
        db.withTransaction.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
        const res = mkRes();
        await ctl.closeDay({ tenantId: 'T', user: { id: 'U', role: 'admin' }, body: { date: '2026-12-07' } }, res);
        expect(res.status).toHaveBeenCalledWith(409);
    });
});
