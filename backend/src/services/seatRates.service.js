// প্ল্যান কেনা/বদলানোর সময় tenant_seats-এর সংখ্যা ও রেট নতুন প্ল্যানের সাথে মেলানো।
// ইনভয়েস জব rate_locked আর tenant_seat_history দেখেই বিল করে, তাই দুটোই আপডেট হয়।
const { getFallbackRate } = require('../constants/planRates');

const BOOKABLE_ROLES = ['worker', 'manager', 'stock_keeper', 'shop_keeper'];

// seatCounts = null হলে সিট-সংখ্যা অপরিবর্তিত, শুধু রেট বদলাবে (Super Admin প্ল্যান বদল)।
// keepLowerRate: একই প্ল্যান রিনিউ করলে আগের কম রেট বহাল থাকে (রেট-লক)।
const syncSeats = async (client, tenantId, plan, seatCounts = null, { keepLowerRate = false } = {}) => {
  const res = await client.query(
    `SELECT role, seat_count, rate_locked FROM tenant_seats WHERE tenant_id = $1 FOR UPDATE`,
    [tenantId]
  );
  const current = Object.fromEntries((res?.rows || []).map((r) => [r.role, r]));

  for (const role of ['admin', ...BOOKABLE_ROLES]) {
    const old = current[role];
    let count;
    if (role === 'admin') count = old?.seat_count || 1;
    else if (seatCounts) count = Number(seatCounts[role] || 0);
    else count = old?.seat_count || 0;
    if (!old && count <= 0) continue;

    let rate = getFallbackRate(plan, role);
    if (rate == null) continue;
    if (keepLowerRate && old?.rate_locked != null) rate = Math.min(Number(old.rate_locked), rate);

    await client.query(
      `INSERT INTO tenant_seats (tenant_id, role, seat_count, rate_locked)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, role) DO UPDATE SET seat_count = EXCLUDED.seat_count, rate_locked = EXCLUDED.rate_locked`,
      [tenantId, role, count, rate]
    );
    await client.query(
      `INSERT INTO tenant_seat_history (tenant_id, role, seat_count, rate_locked, changed_reason)
       VALUES ($1, $2, $3, $4, 'plan_upgrade')`,
      [tenantId, role, count, rate]
    );
  }
};

module.exports = { syncSeats, BOOKABLE_ROLES };
