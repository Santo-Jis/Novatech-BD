jest.mock('../config/db', () => ({ query: jest.fn() }));
jest.mock('../services/attendance.service', () => ({ getSettings: jest.fn().mockResolvedValue({ salary_due_day: '10' }) }));
jest.mock('../jobs/unpaidSalaryReminder.job', () => ({ UNPAID_SQL: "WHERE u.role = 'worker'" }));
const { query } = require('../config/db');
const { getSalaryOutlook } = require('../services/salaryOutlook.service');

test('গত মাস ও চলতি মাসের বেতন, পরের মাসের ১০ তারিখে দেয়', async () => {
    query.mockResolvedValueOnce({ rows: [] })
         .mockResolvedValueOnce({ rows: [{ basic_salary: '8000', commission: '500', attendance_deduction: '0', advance_total: '1000', outstanding_dues: '0' }] });
    const out = await getSalaryOutlook('T', new Date('2026-12-23T06:00:00Z'));
    expect(out[0]).toEqual({ month: 11, year: 2026, due_date: '2026-12-10', amount: 0 });
    expect(out[1]).toEqual({ month: 12, year: 2026, due_date: '2027-01-10', amount: 7500 });
    expect(query.mock.calls[0][0]).toContain("'manager'");
});
