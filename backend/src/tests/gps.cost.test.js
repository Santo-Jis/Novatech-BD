// GPS খরচ কমানো: trail-নোড ছোট, স্থির অবস্থায় trail নয় (live সবসময়), দিনের রেঞ্জ-কুয়েরি,
// ক্লিনআপ জব মেমরি-সীমিত, requireCheckin ইতিবাচক-ক্যাশ।
const { createFakeRtdb } = require('./helpers/fakeRtdb');

jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
let mockDb;
const mockSetLive = jest.fn(async () => {});
const mockAddTrail = jest.fn(async () => {});
jest.mock('../config/firebase', () => ({
  getDB: () => mockDb,
  setLiveLocation: (...a) => mockSetLive(...a),
  addGpsTrail: (...a) => mockAddTrail(...a),
  setPresence: jest.fn(),
}));
const mockQuery = jest.fn();
jest.mock('../config/db', () => ({ query: (...a) => mockQuery(...a) }));
const mockCache = new Map();
jest.mock('../config/cache', () => ({
  cacheGet: async (k) => (mockCache.has(k) ? mockCache.get(k) : null),
  cacheSet: async (k, v) => { mockCache.set(k, v); },
}));

const loc = require('../controllers/location.controller');
const { cleanOldGpsTrails, cleanUserTrail } = require('../jobs/gpsTrail.job');
const requireCheckin = require('../middlewares/requireCheckin');

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const T0 = Date.parse('2026-12-10T10:00:00+06:00');
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => { jest.clearAllMocks(); mockCache.clear(); loc.__test.lastTrailPoint.clear(); });

describe('📍 shouldWriteTrail — স্থির অবস্থায় trail বাদ', () => {
  const { shouldWriteTrail } = loc.__test;
  const p = (lat, lng) => ({ latitude: lat, longitude: lng });

  test('প্রথম বিন্দু সবসময় লেখা হয়', () => expect(shouldWriteTrail('u1', p(23.78, 90.41), T0)).toBe(true));

  test('জায়গায় থাকলে (< ১৫ মি) পরের বিন্দু বাদ', () => {
    shouldWriteTrail('u1', p(23.78, 90.41), T0);
    expect(shouldWriteTrail('u1', p(23.78002, 90.41001), T0 + 30_000)).toBe(false);   // ~২.৫ মি
    expect(shouldWriteTrail('u1', p(23.78003, 90.41), T0 + 60_000)).toBe(false);
  });

  test('১৫ মিটারের বেশি সরলে লেখা হয়', () => {
    shouldWriteTrail('u1', p(23.78, 90.41), T0);
    expect(shouldWriteTrail('u1', p(23.7802, 90.41), T0 + 30_000)).toBe(true);        // ~২২ মি
  });

  test('স্থির থাকলেও প্রতি ৫ মিনিটে একটা হৃৎস্পন্দন-বিন্দু লেখা হয়', () => {
    shouldWriteTrail('u1', p(23.78, 90.41), T0);
    expect(shouldWriteTrail('u1', p(23.78, 90.41), T0 + 4 * 60_000)).toBe(false);
    expect(shouldWriteTrail('u1', p(23.78, 90.41), T0 + 5 * 60_000 + 1)).toBe(true);
  });

  test('ইউজার আলাদা — একজনের অবস্থা অন্যকে প্রভাবিত করে না', () => {
    shouldWriteTrail('u1', p(23.78, 90.41), T0);
    expect(shouldWriteTrail('u2', p(23.78, 90.41), T0 + 1000)).toBe(true);
  });

  test('মেমরি সীমা: Map অসীম বাড়ে না', () => {
    for (let i = 0; i < 6000; i++) shouldWriteTrail('user' + i, p(23 + i * 1e-4, 90), T0);
    expect(loc.__test.lastTrailPoint.size).toBeLessThanOrEqual(5000);
  });
});

describe('updateLocation — live সবসময়, trail শর্তসাপেক্ষ', () => {
  const req = (lat, lng) => ({ body: { latitude: lat, longitude: lng, accuracy: 8 }, user: { id: 'w1', name_bn: 'রহিম', employee_code: 'E1', role: 'worker' } });

  test('দাঁড়িয়ে থাকা SR: ৫টা পিং → liveLocations ৫ বার, trail মাত্র ১ বার', async () => {
    for (let i = 0; i < 5; i++) await loc.updateLocation(req(23.78, 90.41), mkRes());
    expect(mockSetLive).toHaveBeenCalledTimes(5);   // লাইভ ম্যাপ সবসময় সতেজ
    expect(mockAddTrail).toHaveBeenCalledTimes(1);
  });

  test('চলমান SR: প্রতিটা পিংয়ে trail', async () => {
    for (let i = 0; i < 4; i++) await loc.updateLocation(req(23.78 + i * 0.001, 90.41), mkRes());   // ~১১০ মি করে
    expect(mockAddTrail).toHaveBeenCalledTimes(4);
  });

  test('স্থির থেকে সরে গেলে আবার trail শুরু', async () => {
    await loc.updateLocation(req(23.78, 90.41), mkRes());
    await loc.updateLocation(req(23.78, 90.41), mkRes());
    await loc.updateLocation(req(23.79, 90.41), mkRes());
    expect(mockAddTrail).toHaveBeenCalledTimes(2);
  });

  test('কোঅর্ডিনেট না থাকলে 400, কিছু লেখা হয় না', async () => {
    const res = mkRes();
    await loc.updateLocation({ body: {}, user: { id: 'w1' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockSetLive).not.toHaveBeenCalled();
  });
});

describe('getGpsTrail — শুধু ওই দিনের রেঞ্জ ডাউনলোড', () => {
  const mkTrail = () => {
    const trail = {};
    // ১০ দিনের ডেটা, প্রতিদিন ৫টা বিন্দু
    for (let d = 0; d < 10; d++) for (let i = 0; i < 5; i++) {
      const ts = Date.parse('2026-12-01T09:00:00+06:00') + d * DAY + i * 60_000;
      trail[ts] = { latitude: 23.78 + i * 0.001, longitude: 90.41, accuracy: 5 };
    }
    return { gpsTrail: { w1: trail } };
  };
  const adminReq = (date) => ({ query: { workerId: 'w1', date }, params: { workerId: 'w1' }, user: { id: 'a', role: 'admin' }, tenantId: 't1' });

  beforeEach(() => { mockQuery.mockResolvedValue({ rows: [{ name_bn: 'রহিম', employee_code: 'E1' }] }); });

  test('এক দিনের ৫টা বিন্দুই আসে, অন্য দিনের নয়; দূরত্ব ঠিক', async () => {
    mockDb = createFakeRtdb(mkTrail());
    const res = mkRes();
    await loc.getGpsTrail(adminReq('2026-12-04'), res);
    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    expect(body.totalPoints).toBe(5);
    expect(body.points.map((p) => p.timestamp)).toEqual([...body.points.map((p) => p.timestamp)].sort((a, b) => a - b));
    expect(body.points.every((p) => new Date(p.timestamp + 6 * 3600e3).toISOString().startsWith('2026-12-04'))).toBe(true);
    expect(parseFloat(body.totalKm)).toBeCloseTo(0.44, 1);        // ৪ ধাপ × ~১১১ মি
  });

  test('🔒 পুরো ইতিহাস নামে না: Firebase-এ রেঞ্জ-কুয়েরি (orderByKey+startAt+endAt) হয়', async () => {
    mockDb = createFakeRtdb(mkTrail());
    await loc.getGpsTrail(adminReq('2026-12-04'), mkRes());
    const q = mockDb.calls.once.find((c) => c.path === 'gpsTrail/w1');
    expect(q.q.byKey).toBe(true);
    expect(q.q.start).toBe(String(Date.parse('2026-12-04T00:00:00+06:00')));
    expect(q.q.end).toBe(String(Date.parse('2026-12-04T23:59:59+06:00')));
  });

  test('পুরনো (বড়) নোড-ফরম্যাটও ঠিকঠাক পড়া যায়', async () => {
    const ts = Date.parse('2026-12-04T10:00:00+06:00');
    mockDb = createFakeRtdb({ gpsTrail: { w1: { [ts]: { latitude: 23.7, longitude: 90.4, name_bn: 'x', employee_code: 'E', role: 'worker', timestamp: ts } } } });
    const res = mkRes();
    await loc.getGpsTrail(adminReq('2026-12-04'), res);
    expect(res.json.mock.calls[0][0].points).toHaveLength(1);
  });

  test('দিনের সীমানা: শেষ সেকেন্ড ও পরের দিনের প্রথম সেকেন্ড', async () => {
    const dayEnd = Date.parse('2026-12-04T23:59:59+06:00');
    mockDb = createFakeRtdb({ gpsTrail: { w1: {
      [dayEnd]: { latitude: 1, longitude: 1 }, [dayEnd + 1000]: { latitude: 2, longitude: 2 },
      [Date.parse('2026-12-04T00:00:00+06:00')]: { latitude: 3, longitude: 3 },
      [Date.parse('2026-12-03T23:59:59+06:00')]: { latitude: 4, longitude: 4 },
    } } });
    const res = mkRes();
    await loc.getGpsTrail(adminReq('2026-12-04'), res);
    expect(res.json.mock.calls[0][0].totalPoints).toBe(2);
  });

  test('অবৈধ তারিখে 400 (Firebase ছোঁয়া হয় না)', async () => {
    mockDb = createFakeRtdb(mkTrail());
    const res = mkRes();
    await loc.getGpsTrail(adminReq('not-a-date'), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockDb.calls.once).toHaveLength(0);
  });

  test('ডেটা নেই এমন দিনে খালি তালিকা, এরর নয়', async () => {
    mockDb = createFakeRtdb(mkTrail());
    const res = mkRes();
    await loc.getGpsTrail(adminReq('2027-01-15'), res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: true, totalPoints: 0, totalKm: '0.00' });
  });
});

describe('🗑️ gpsTrail ক্লিনআপ জব', () => {
  const NOW = Date.now();
  const mk = (n, ageDays, base = 0) => Object.fromEntries(Array.from({ length: n }, (_, i) => [String(NOW - ageDays * DAY + base + i), { latitude: 1, longitude: 1 }]));

  test('শুধু ৩৬৫+ দিনের পুরনো মোছে, নতুন রাখে', async () => {
    mockDb = createFakeRtdb({ gpsTrail: { w1: { ...mk(30, 400), ...mk(20, 10) } } });
    mockQuery.mockResolvedValue({ rows: [{ id: 'w1' }] });
    const r = await cleanOldGpsTrails();
    expect(r.deleted).toBe(30);
    expect(Object.keys(mockDb.root.gpsTrail.w1)).toHaveLength(20);
  });

  test('🔒 পুরো gpsTrail গাছ কখনো নামায় না (আগে একবারেই সব নামত)', async () => {
    mockDb = createFakeRtdb({ gpsTrail: { w1: mk(10, 400), w2: mk(10, 400), w3: mk(5, 1) } });
    mockQuery.mockResolvedValue({ rows: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }] });
    await cleanOldGpsTrails();
    expect(mockDb.calls.onceRoot).toHaveLength(0);
    expect(mockDb.calls.once.every((c) => c.path.startsWith('gpsTrail/') && c.q.byKey && c.q.limit)).toBe(true);
  });

  test('বড় ব্যাকলগ পাতায় পাতায় মোছে (প্রতি পাতা ≤ ৫০০), শেষ অবধি', async () => {
    mockDb = createFakeRtdb({ gpsTrail: { w1: mk(1300, 500) } });
    const n = await cleanUserTrail(mockDb, 'w1', NOW - 365 * DAY);
    expect(n).toBe(1300);
    expect(Math.max(...mockDb.calls.updates.map((u) => Object.keys(u).length))).toBeLessThanOrEqual(500);
    expect(Object.keys(mockDb.root.gpsTrail.w1 || {})).toHaveLength(0);   // আসল RTDB-তে খালি নোড নিজেই উধাও হয়
  });

  test('এক ইউজারে ব্যর্থ হলে বাকিদের ক্লিনআপ থামে না', async () => {
    mockDb = createFakeRtdb({ gpsTrail: { w1: mk(5, 400), w2: mk(5, 400) } });
    const orig = mockDb.ref;
    mockDb.ref = (p = '') => { if (p.startsWith('gpsTrail/w1')) throw new Error('boom'); return orig(p); };
    mockQuery.mockResolvedValue({ rows: [{ id: 'w1' }, { id: 'w2' }] });
    const r = await cleanOldGpsTrails();
    expect(r).toMatchObject({ deleted: 5, failed: 1 });
  });

  test('ডেটা না থাকলে নিঃশব্দে 0', async () => {
    mockDb = createFakeRtdb({});
    mockQuery.mockResolvedValue({ rows: [{ id: 'w1' }] });
    expect((await cleanOldGpsTrails()).deleted).toBe(0);
  });
});

describe('requireCheckin — ইতিবাচক ফল ক্যাশ', () => {
  const run = async (userId = 'u1') => {
    const next = jest.fn(); const res = mkRes();
    await requireCheckin({ user: { id: userId } }, res, next);
    return { next, res };
  };

  test('প্রথমবার DB, দ্বিতীয়বার ক্যাশ — DB কুয়েরি ১টাই', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: 1 }] });
    expect((await run()).next).toHaveBeenCalled();
    expect((await run()).next).toHaveBeenCalled();
    expect((await run()).next).toHaveBeenCalled();
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test('🔒 চেক-ইন না থাকলে 403 এবং তা ক্যাশ হয় না — চেক-ইন করার সাথে সাথে কাজ শুরু', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const a = await run();
    expect(a.res.status).toHaveBeenCalledWith(403);
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 9 }] });          // এখন চেক-ইন করেছে
    expect((await run()).next).toHaveBeenCalled();                    // সাথে সাথে অনুমোদিত
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  test('ক্যাশ ইউজার-ভিত্তিক: একজনের চেক-ইন অন্যকে অনুমতি দেয় না', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] });
    await run('alice');
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect((await run('bob')).res.status).toHaveBeenCalledWith(403);
  });

  test('লগইন ছাড়া 401', async () => {
    const res = mkRes();
    await requireCheckin({ user: null }, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('DB এরর হলে 500 (ক্যাশ ফাঁকা)', async () => {
    mockQuery.mockRejectedValueOnce(new Error('db down'));
    expect((await run()).res.status).toHaveBeenCalledWith(500);
  });
});
