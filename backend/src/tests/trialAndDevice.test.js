jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));

const fs = require('fs');
const path = require('path');
const { query } = require('../config/db');
const { registerCompany, normalizeTrialPhone } = require('../controllers/onboarding.controller');

process.env.SIGNUP_OTP_REQUIRED = 'false';
const res = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };

describe('ট্রায়ালের ফোন নম্বর', () => {
    test.each(['01712345678', '+8801712345678', '880 1712-345678', '008801712345678', '1712345678'])(
        '%s → একই নম্বর', (p) => expect(normalizeTrialPhone(p)).toBe('01712345678'));

    test('+88 দিয়ে দ্বিতীয়বার ট্রায়াল আটকায়', async () => {
        query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: 1 }] });
        const r = res();
        await registerCompany({ body: { company_name: 'A', slug: 'abc', admin_phone: '+8801712345678', password: 'secret1' } }, r);
        expect(query.mock.calls[1][1]).toEqual(['01712345678']);
        expect(r.status).toHaveBeenCalledWith(409);
    });
});

describe('পোর্টাল ডিভাইস', () => {
    test('প্রতিটা INSERT কাস্টমারের tenant_id বসায়', () => {
        const src = fs.readFileSync(path.join(__dirname, '../controllers/customerPortal.controller.js'), 'utf8');
        const inserts = src.match(/INSERT INTO customer_portal_devices[\s\S]*?ON CONFLICT/g);
        expect(inserts).toHaveLength(2);
        inserts.forEach((s) => expect(s).toMatch(/SELECT tenant_id FROM customers WHERE id = \$1/));
    });
});
