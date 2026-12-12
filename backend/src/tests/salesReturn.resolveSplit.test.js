jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }));
const { resolveSplit } = require('../services/salesReturn.service');

describe('resolveSplit — SR/ম্যানেজারের টাকার ভাগের প্রস্তাব', () => {
    test('কিছু না বাছলে null (হিসাব বিভাগ ঠিক করবে)', () => {
        expect(resolveSplit(400, null)).toBeNull();
        expect(resolveSplit(400, { mode: 'none' })).toBeNull();
    });
    test('এক ধরনেই পুরো টাকা', () => {
        expect(resolveSplit(400, { mode: 'due' })).toMatchObject({ due: 400, cash: 0, credit: 0, method: null });
        expect(resolveSplit(400, { mode: 'credit' })).toMatchObject({ due: 0, cash: 0, credit: 400 });
        expect(resolveSplit(400, { mode: 'cash', method: 'bkash' })).toMatchObject({ due: 0, cash: 400, credit: 0, method: 'bkash' });
    });
    test('ভাগ করে: বাকিটা ক্রেডিট ব্যালেন্সে', () => {
        expect(resolveSplit(1000, { mode: 'custom', due: '300', cash: '200' }, 'manager'))
            .toMatchObject({ due: 300, cash: 200, credit: 500, method: 'cash', by: 'manager' });
    });
    test('যোগফল মূল্যের বেশি হলে আটকায়', () => {
        expect(() => resolveSplit(400, { mode: 'custom', due: 300, cash: 200 })).toThrow(/বেশি/);
    });
    test('ঋণাত্মক অঙ্ক, অচেনা ধরন ও অচেনা মাধ্যম আটকায়', () => {
        expect(() => resolveSplit(400, { mode: 'custom', due: -1, cash: 0 })).toThrow();
        expect(() => resolveSplit(400, { mode: 'xyz' })).toThrow(/ধরন/);
        expect(() => resolveSplit(400, { mode: 'cash', method: 'card' })).toThrow(/পদ্ধতি/);
        expect(() => resolveSplit(400, { mode: 'cash', method: 'sr_holding' })).toThrow(/পদ্ধতি/);
    });
});
