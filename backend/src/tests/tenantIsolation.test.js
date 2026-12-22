// কোম্পানি আলাদা রাখার রিগ্রেশন টেস্ট (mock DB)
jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../services/fcm.service', () => ({ sendPushToMany: jest.fn(), sendPushNotification: jest.fn() }));
jest.mock('../services/firebase.notify', () => ({ firebaseNotify: jest.fn() }));

const express = require('express');
const request = require('supertest');
const fs = require('fs');
const path = require('path');
const { query } = require('../config/db');
const { sendPushToMany, sendPushNotification } = require('../services/fcm.service');

const MINE = '11111111-1111-1111-1111-111111111111';
const res = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };

beforeEach(() => jest.resetAllMocks());

// প্রতিটা SQL-এ tenant_id আছে এবং params-এ এই কোম্পানির id আছে
const expectAllScoped = (tenant) => {
    expect(query.mock.calls.length).toBeGreaterThan(0);
    for (const [sql, params] of query.mock.calls) {
        expect(sql).toMatch(/tenant_id/);
        expect(params).toContain(tenant);
    }
};

describe('JIS-AI WhatsApp গেটওয়ে', () => {
    const app = express();
    app.use(express.json());
    require('../routes/jisai.routes')(app);
    const call = (r) => r.set('x-api-secret', 'k'.repeat(32));

    beforeEach(() => { process.env.API_SECRET = 'k'.repeat(32); process.env.JISAI_TENANT_ID = MINE; });
    afterAll(() => { delete process.env.JISAI_TENANT_ID; });

    test.each([
        ['/api/products-public?search=a'],
        ['/api/products-public/22222222-2222-2222-2222-222222222222'],
        ['/api/customer-by-phone?phone=01700000000'],
        ['/api/order-public/5'],
    ])('GET %s শুধু নিজের কোম্পানি', async (url) => {
        query.mockResolvedValue({ rows: [] });
        await call(request(app).get(url));
        expectAllScoped(MINE);
    });

    test('অর্ডার তৈরি ও নোটিফিকেশন শুধু নিজের কোম্পানিতে', async () => {
        query
            .mockResolvedValueOnce({ rows: [{ id: 'c1', shop_name: 'S' }] })
            .mockResolvedValueOnce({ rows: [{ id: 'p1', name: 'P', price: '10' }] })
            .mockResolvedValueOnce({ rows: [{ id: 'o1', created_at: new Date() }] })
            .mockResolvedValueOnce({ rows: [{ id: 'admin1' }] });
        const r = await call(request(app).post('/api/whatsapp-order'))
            .send({ customer_id: 'c1', items: [{ product_id: 'p1', qty: 1 }] });
        expect(r.status).toBe(201);
        expectAllScoped(MINE);
        expect(sendPushToMany).toHaveBeenCalledWith(['admin1'], expect.anything());
    });

    test('অর্ডার বাতিলের প্রতিটা query নিজের কোম্পানিতে', async () => {
        query
            .mockResolvedValueOnce({ rows: [{ id: 'c1' }] })
            .mockResolvedValueOnce({ rows: [{ id: 'o1', status: 'pending' }] })
            .mockResolvedValueOnce({ rows: [] });
        await call(request(app).post('/api/whatsapp-order-cancel')).send({ order_id: 'o1', phone: '01700000000' });
        expectAllScoped(MINE);
    });
});

describe('ক্রেডিট সেটিংস ও ব্যাটারি অ্যালার্ট', () => {
    test('ক্রেডিট সেটিংস পড়া ও লেখা কোম্পানিভিত্তিক', async () => {
        const { getSettings, updateSettings } = require('../controllers/creditApproval.controller');
        query.mockResolvedValue({ rows: [] });
        await getSettings({ tenantId: MINE }, res());
        await updateSettings({ tenantId: MINE, user: { id: 'u' }, body: { alert_threshold_pct: 70 } }, res());
        expectAllScoped(MINE);
        const insert = query.mock.calls[1][0];
        expect(insert).toMatch(/ON CONFLICT \(tenant_id\)/);
        expect(insert).not.toMatch(/\(id,/);
    });

    test('ব্যাটারি অ্যালার্ট অন্য কোম্পানির admin পায় না', async () => {
        const { reportBatteryLow } = require('../controllers/battery.controller');
        query
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [{ name_bn: 'SR' }] })
            .mockResolvedValueOnce({ rows: [{ id: 'a1' }] });
        await reportBatteryLow({ tenantId: MINE, user: { id: 'u' }, body: { level: 5 } }, res());
        expectAllScoped(MINE);
        expect(sendPushNotification).toHaveBeenCalledWith('a1', expect.anything());
    });
});

describe('কোড প্রিফিক্স', () => {
    test('তিন ধরনের কোডই tenantId ছাড়া তৈরি হয় না, আর tenantId পাঠায়', async () => {
        const emp = require('../services/employee.service');
        const { generateInvoiceNumber } = require('../services/invoice.service');
        await expect(emp.generateCustomerCode(new Date())).rejects.toThrow('tenantId');
        await expect(emp.generateEmployeeCode('worker', new Date())).rejects.toThrow('tenantId');
        await expect(generateInvoiceNumber()).rejects.toThrow('tenantId');
        query.mockResolvedValue({ rows: [{ code: 'X', invoice_number: 'Y' }] });
        await emp.generateCustomerCode(new Date(), MINE);
        await emp.generateEmployeeCode('worker', new Date(), MINE);
        await generateInvoiceNumber(MINE);
        for (const [, params] of query.mock.calls) expect(params).toContain(MINE);
    });
});

describe('সোর্সে tenant ফিল্টার ছাড়া settings পড়া নেই', () => {
    test.each(['controllers/sales.controller.js', 'controllers/customer.controller.js', 'controllers/battery.controller.js'])('%s', (f) => {
        const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
        const hits = src.match(/FROM system_settings WHERE key = [^`"]*/g) || [];
        expect(hits.length).toBeGreaterThan(0);
        hits.forEach((h) => expect(h).toMatch(/tenant_id/));
    });
});
