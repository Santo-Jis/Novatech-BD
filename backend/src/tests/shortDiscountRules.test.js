const { roundDownCap, effectiveMax } = require('../services/shortDiscountRules');

describe('রাউন্ড-অঙ্ক সীমা (step ৫০)', () => {
    test.each([
        [4050, 0], [4000, 0], [3100, 0],
        [4070, 20], [4020, 20], [4099, 49], [3125, 25], [4070.5, 20.5], [49, 49], [0, 0],
    ])('বিল %p → %p', (bill, cap) => expect(roundDownCap(bill, 50)).toBe(cap));

    test('step=০ হলে নিয়ম বন্ধ', () => expect(roundDownCap(4070, 0)).toBe(Infinity));
});

describe('চূড়ান্ত সর্বোচ্চ ছাড় (step ৫০, বিলের ১%)', () => {
    const max = (bill, extra = {}) => effectiveMax({ netAmount: bill, step: 50, flat: 0, pct: 1, ...extra });

    test.each([
        [4040, 40],    // খুচরা ৪০, বিলের ~১% → চলে
        [1040, 10],    // ৪০ এই বিলে বেশি → ১% এ নেমে ১০
        [4070, 20],    // রাউন্ড সীমা ছোট
        [4050, 0],     // রাউন্ড বিল
        [4000, 0],
        [4099, 40],    // রাউন্ড ৪৯, ১% = ৪০.৯৯ → ৪০
        [10040, 40],   // বড় বিলেও খুচরা অংশের বেশি নয়
        [520, 5],      // রাউন্ড ২০, ১% = ৫.২ → ৫
        [1049, 10],
        [99, 0],       // ১% = ০.৯৯ → ০ — এত ছোট বিলে ছাড় নয়
        [3100, 0],
    ])('বিল %p → সর্বোচ্চ ছাড় %p', (bill, expected) => expect(max(bill)).toBe(expected));

    test('ফ্ল্যাট সীমা থাকলে ছোটটা খাটে', () => {
        expect(max(4040, { flat: 25 })).toBe(25);
        expect(max(4040, { flat: 100 })).toBe(40);
    });

    test('% সীমা ০ হলে শুধু রাউন্ড সীমা', () => {
        expect(max(1040, { pct: 0 })).toBe(40);
    });

    test('দশমিক বিলে ফল পূর্ণ টাকায় নিচে', () => {
        expect(max(4070.5)).toBe(20);
    });
});
