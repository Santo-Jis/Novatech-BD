const { isMonthClosed } = require('../services/salaryAdvance.service');

describe('isMonthClosed — মাস শেষ হলেই বেতন পাওনা', () => {
    const dec6 = new Date('2026-12-05T19:00:00Z'); // ঢাকায় ৬ ডিসেম্বর ০১:০০

    test('চলতি মাস (ডিসেম্বর ২০২৬) বন্ধ নয়', () => expect(isMonthClosed(12, 2026, dec6)).toBe(false));
    test('গত মাস (নভেম্বর ২০২৬) বন্ধ', () => expect(isMonthClosed(11, 2026, dec6)).toBe(true));
    test('ভবিষ্যৎ মাস বন্ধ নয়', () => expect(isMonthClosed(1, 2027, dec6)).toBe(false));
    test('গত বছর বন্ধ', () => expect(isMonthClosed(12, 2025, dec6)).toBe(true));
    test('ঢাকার সময়: ৩০ নভেম্বর UTC ১৮:০০ = ১ ডিসেম্বর ঢাকা → নভেম্বর বন্ধ',
        () => expect(isMonthClosed(11, 2026, new Date('2026-11-30T18:00:00Z'))).toBe(true));
});
