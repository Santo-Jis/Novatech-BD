// ছোট নকল Firebase Realtime Database — শুধু আমাদের কোড যা ব্যবহার করে তার জন্য।
// আসল RTDB-র আচরণ: কী-গুলো lexicographic ক্রমে (১৩-অঙ্কের timestamp কী ৩২-বিট পূর্ণসংখ্যা নয়,
// তাই সংখ্যা-ক্রম নয়, স্ট্রিং-ক্রম প্রযোজ্য — সমান দৈর্ঘ্য বলে দুটোই একই)।
function createFakeRtdb(initial = {}) {
  const root = JSON.parse(JSON.stringify(initial));
  const calls = { onceRoot: [], once: [], updates: [], sets: [] };

  const getAt = (path) => path.split('/').filter(Boolean).reduce((n, k) => (n == null ? n : n[k]), root);
  const setAt = (path, value) => {
    const parts = path.split('/').filter(Boolean);
    let n = root;
    parts.slice(0, -1).forEach((k) => { n[k] = n[k] || {}; n = n[k]; });
    if (value === null) delete n[parts[parts.length - 1]]; else n[parts[parts.length - 1]] = value;
  };

  const makeQuery = (path, q = {}) => ({
    orderByKey: () => makeQuery(path, { ...q, byKey: true }),
    startAt: (v) => makeQuery(path, { ...q, start: v }),
    endAt: (v) => makeQuery(path, { ...q, end: v }),
    limitToFirst: (n) => makeQuery(path, { ...q, limit: n }),
    once: async () => {
      calls.once.push({ path, q });
      if (path === 'gpsTrail' && !q.byKey) calls.onceRoot.push(path);
      const node = getAt(path);
      if (node == null) return { val: () => null };
      if (!q.byKey) return { val: () => JSON.parse(JSON.stringify(node)) };
      let keys = Object.keys(node).sort();                       // lexicographic
      if (q.start !== undefined) keys = keys.filter((k) => k >= q.start);
      if (q.end   !== undefined) keys = keys.filter((k) => k <= q.end);
      if (q.limit !== undefined) keys = keys.slice(0, q.limit);
      if (!keys.length) return { val: () => null };
      return { val: () => Object.fromEntries(keys.map((k) => [k, JSON.parse(JSON.stringify(node[k]))])) };
    },
  });

  const ref = (path = '') => ({
    ...makeQuery(path),
    set: async (v) => { calls.sets.push({ path, v }); setAt(path, v); },
    remove: async () => setAt(path, null),
    update: async (updates) => { calls.updates.push(updates); Object.entries(updates).forEach(([p, v]) => setAt(p, v)); },
  });

  return { ref, calls, root };
}
module.exports = { createFakeRtdb };
