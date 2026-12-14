// ============================================================
// Accounting Phase 4f — "আমাদের দেনা": কার কাছে আমরা কত টাকা দেব (সাপ্লায়ার-ভিত্তিক)
//   গৃহীত মালের মূল্য − ফেরত − পরিশোধ = বাকি। পুরনো PO-তে মাল গ্রহণের পরিমাণ লেখা না থাকলে (status=received)
//   PO-র মোট অঙ্কই গৃহীত ধরা হয়। অগ্রিম = মাল আসার আগে দেওয়া টাকা + কোনো PO-তে বসানো হয়নি এমন পেমেন্ট।
//   এই হিসাব লেজারের 2100 (সাপ্লায়ারের পাওনা) ও 1400 (অগ্রিম)-এর সাথে পাশাপাশি দেখানো হয়।
// ============================================================
const num = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;

const bySupplier = async (client, tenantId) => {
    const po = await client.query(
        `SELECT po.id, po.po_number, po.status, po.supplier_id, s.name AS supplier_name,
                to_char(po.order_date,'YYYY-MM-DD') AS order_date, po.total_amount::float AS total_amount,
                COALESCE((SELECT SUM(i.quantity_received * i.unit_cost) FROM purchase_order_items i WHERE i.purchase_order_id = po.id), 0)::float AS recv_items,
                COALESCE((SELECT SUM(r.total_amount) FROM purchase_returns r WHERE r.purchase_order_id = po.id), 0)::float AS returned,
                COALESCE((SELECT SUM(a.amount) FROM supplier_payment_allocations a WHERE a.purchase_order_id = po.id), 0)::float AS paid
           FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
          WHERE po.tenant_id = $1 AND po.status IN ('ordered','partial','received')
          ORDER BY s.name, po.created_at`, [tenantId]);
    const unalloc = await client.query(
        `SELECT p.supplier_id, COALESCE(SUM(p.amount - COALESCE(a.al,0)),0)::float AS amt
           FROM supplier_payments p
           LEFT JOIN (SELECT payment_id, SUM(amount) al FROM supplier_payment_allocations GROUP BY payment_id) a ON a.payment_id = p.id
          WHERE p.tenant_id = $1 AND p.voided_at IS NULL GROUP BY p.supplier_id`, [tenantId]);
    const names = await client.query('SELECT id, name FROM suppliers WHERE tenant_id = $1', [tenantId]);
    const sup = new Map();
    const ensure = (id, name) => { if (!sup.has(id)) sup.set(id, { supplier_id: id, name, received: 0, returned: 0, paid_on_received: 0, advance: 0, owed: 0, pos: [] }); return sup.get(id); };
    for (const r of po.rows) {
        const s = ensure(r.supplier_id, r.supplier_name);
        const open = r.status === 'ordered';
        if (open) { s.advance += r.paid; continue; }
        const received = r.recv_items > 0 ? r.recv_items : (r.status === 'received' ? r.total_amount : 0);
        const balance = received - r.returned - r.paid;
        s.received += received; s.returned += r.returned; s.paid_on_received += r.paid;
        s.pos.push({ po_number: r.po_number, status: r.status, order_date: r.order_date, received: num(received), returned: num(r.returned), paid: num(r.paid), balance: num(balance) });
    }
    for (const u of unalloc.rows) {
        if (u.amt > 0.004) { const n = names.rows.find(x => x.id === u.supplier_id); ensure(u.supplier_id, n ? n.name : '—').advance += u.amt; }
    }
    const rows = [...sup.values()].map(s => {
        const balance = num(s.received - s.returned - s.paid_on_received);
        return { supplier_id: s.supplier_id, name: s.name, received: num(s.received), returned: num(s.returned),
                 paid: num(s.paid_on_received), balance, advance: num(s.advance), pos: s.pos.filter(p => Math.abs(p.balance) > 0.004) };
    }).filter(s => Math.abs(s.balance) > 0.004 || s.advance > 0.004 || s.received > 0).sort((a, b) => b.balance - a.balance);
    const owed = num(rows.reduce((t, s) => t + Math.max(0, s.balance), 0));
    const overpaid = num(rows.reduce((t, s) => t + Math.min(0, s.balance), 0));
    const advance = num(rows.reduce((t, s) => t + s.advance, 0));
    return { rows, totals: { owed, overpaid, advance, net: num(owed + overpaid) } };
};

/** কাস্টমারের কাছে আমাদের দেনা (অগ্রিম/ক্রেডিট ব্যালেন্স) */
const customerCredits = async (client, tenantId) => {
    const r = await client.query(
        `SELECT id, shop_name, owner_name, credit_balance::float AS amount FROM customers
          WHERE tenant_id = $1 AND credit_balance > 0 ORDER BY credit_balance DESC`, [tenantId]);
    return { rows: r.rows, total: num(r.rows.reduce((t, x) => t + x.amount, 0)) };
};

const payablesOverview = async (client, tenantId, glBalances) => {
    const suppliers = await bySupplier(client, tenantId);
    const customers = await customerCredits(client, tenantId);
    return { suppliers, customers, gl: glBalances || null };
};

module.exports = { bySupplier, customerCredits, payablesOverview };
