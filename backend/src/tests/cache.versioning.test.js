// P0-4 / P1-5: hit-miss counter ও version-based invalidation
const mockStore = new Map();
jest.mock('../config/redis', () => ({
  getRedisClient: async () => ({
    get: async (k) => (mockStore.has(k) ? mockStore.get(k) : null),
    set: async (k, v) => { mockStore.set(k, v); },
    del: async (k) => { mockStore.delete(k); },
  }),
}));
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const { withVersionedCache, bumpVersion, getCacheStats } = require('../config/cache');

beforeEach(() => mockStore.clear());

describe('withVersionedCache', () => {
  test('দ্বিতীয় কলে DB-তে যায় না (hit)', async () => {
    const fn = jest.fn().mockResolvedValue([{ id: 1 }]);
    const a = await withVersionedCache('products:t1', 'list', 30, fn);
    const b = await withVersionedCache('products:t1', 'list', 30, fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(a.fromCache).toBe(false);
    expect(b.fromCache).toBe(true);
    expect(b.data).toEqual([{ id: 1 }]);
  });

  test('bumpVersion-এর পর পুরনো cache আর পড়া হয় না', async () => {
    const fn = jest.fn().mockResolvedValueOnce(['old']).mockResolvedValueOnce(['new']);
    await withVersionedCache('products:t1', 'list', 30, fn);
    await new Promise((r) => setTimeout(r, 3)); // timestamp-version যেন আলাদা হয়
    await bumpVersion('products:t1');
    const after = await withVersionedCache('products:t1', 'list', 30, fn);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(after.data).toEqual(['new']);
  });

  test('এক tenant-এর bump অন্য tenant-এর cache ছোঁয় না', async () => {
    const f1 = jest.fn().mockResolvedValue(['t1']);
    const f2 = jest.fn().mockResolvedValue(['t2']);
    await withVersionedCache('products:t1', 'list', 30, f1);
    await withVersionedCache('products:t2', 'list', 30, f2);
    await bumpVersion('products:t1');
    await withVersionedCache('products:t2', 'list', 30, f2);
    expect(f2).toHaveBeenCalledTimes(1);
  });

  test('getCacheStats hit/miss গোনে', async () => {
    const before = getCacheStats();
    const fn = jest.fn().mockResolvedValue([1]);
    await withVersionedCache('s:x', 'k', 30, fn); // miss
    await withVersionedCache('s:x', 'k', 30, fn); // hit
    const after = getCacheStats();
    expect(after.misses - before.misses).toBe(1);
    expect(after.hits - before.hits).toBe(1);
    expect(after.hitRatio).not.toBeNull();
  });
});
