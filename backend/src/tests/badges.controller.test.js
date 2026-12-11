// P1-1: /api/badges — role অনুযায়ী সঠিক query, এক response-এ দুই count
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
const mockQuery = jest.fn();
jest.mock('../config/db', () => ({ query: (...a) => mockQuery(...a) }));
jest.mock('../controllers/notification.controller', () => ({ buildStaffVisibilityClause: () => 'TRUE' }));

const { getBadges } = require('../controllers/badges.controller');

const mkRes = () => {
  const res = {};
  res.json = jest.fn(() => res);
  res.status = jest.fn(() => res);
  res.set = jest.fn(() => res);
  return res;
};
const mkReq = (role) => ({ user: { id: 'u1', role, manager_id: 'm1', tenantId: 't1' }, tenantId: 't1' });

beforeEach(() => mockQuery.mockReset());

test('admin: personal + support + notification যোগফল', async () => {
  mockQuery.mockImplementation(async (sql) => {
    if (sql.includes("thread_type = 'personal'")) return { rows: [{ n: 3 }] };
    if (sql.includes("thread_type = 'support'")) return { rows: [{ n: 2 }] };
    if (sql.includes('notification_reads')) return { rows: [{ unread: 4 }] };
    return { rows: [], rowCount: 0 };
  });
  const res = mkRes();
  await getBadges(mkReq('admin'), res);
  expect(res.json).toHaveBeenCalledWith({ success: true, data: { chat_unread: 5, notification_unread: 4 } });
  expect(res.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
});

test('worker: support query চালায় না যদি agent না হয়', async () => {
  const sqls = [];
  mockQuery.mockImplementation(async (sql) => {
    sqls.push(sql);
    if (sql.includes('tenant_support_agents')) return { rows: [], rowCount: 0 };
    if (sql.includes("thread_type = 'personal'")) return { rows: [{ n: 1 }] };
    if (sql.includes('notification_reads')) return { rows: [{ unread: 0 }] };
    return { rows: [{ n: 99 }], rowCount: 1 };
  });
  const res = mkRes();
  await getBadges(mkReq('worker'), res);
  expect(res.json).toHaveBeenCalledWith({ success: true, data: { chat_unread: 1, notification_unread: 0 } });
  expect(sqls.some((s) => s.includes("thread_type = 'support'"))).toBe(false);
  // worker query-তে নিজের assignment-এ সীমাবদ্ধ
  expect(sqls.find((s) => s.includes("thread_type = 'personal'"))).toContain('ca.worker_id');
});

test('manager: route manager_id দিয়ে সীমাবদ্ধ', async () => {
  const sqls = [];
  mockQuery.mockImplementation(async (sql) => {
    sqls.push(sql);
    if (sql.includes('tenant_support_agents')) return { rows: [], rowCount: 0 };
    if (sql.includes("thread_type = 'personal'")) return { rows: [{ n: 2 }] };
    if (sql.includes('notification_reads')) return { rows: [{ unread: 1 }] };
    return { rows: [{ n: 0 }], rowCount: 0 };
  });
  await getBadges(mkReq('manager'), mkRes());
  expect(sqls.find((s) => s.includes("thread_type = 'personal'"))).toContain('r.manager_id');
});

test('DB error হলে 500', async () => {
  mockQuery.mockRejectedValue(new Error('db down'));
  const res = mkRes();
  await getBadges(mkReq('admin'), res);
  expect(res.status).toHaveBeenCalledWith(500);
});
