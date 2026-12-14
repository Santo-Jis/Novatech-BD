/** gl-payables-selftest.js — Phase 4f: সাপ্লায়ার-ভিত্তিক দেনার হিসাব আসল PostgreSQL-এ যাচাই */
const os = require('os'); const path = require('path'); const assert = require('assert');
const EmbeddedPostgres = require('embedded-postgres').default;
const svc = require('../src/services/glPayables.service.js');
const T = '00000000-0000-0000-0000-0000000000ee';
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };
(async () => {
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-pay-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54338, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glpay');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54338, user: 'postgres', password: 'pw', database: 'glpay' });
    await c.connect();
    try {
        await c.query(`CREATE TABLE suppliers (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID, name TEXT);
          CREATE TABLE purchase_orders (id SERIAL PRIMARY KEY, tenant_id UUID, po_number TEXT, supplier_id UUID, status TEXT, order_date DATE DEFAULT CURRENT_DATE, total_amount NUMERIC DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now());
          CREATE TABLE purchase_order_items (id SERIAL PRIMARY KEY, purchase_order_id INT, quantity_received NUMERIC, unit_cost NUMERIC);
          CREATE TABLE purchase_returns (id SERIAL PRIMARY KEY, purchase_order_id INT, total_amount NUMERIC);
          CREATE TABLE supplier_payments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID, supplier_id UUID, amount NUMERIC, voided_at TIMESTAMPTZ);
          CREATE TABLE supplier_payment_allocations (id SERIAL PRIMARY KEY, payment_id UUID, purchase_order_id INT, amount NUMERIC);
          CREATE TABLE customers (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID, shop_name TEXT, owner_name TEXT, credit_balance NUMERIC DEFAULT 0);`);
        const sid = async (n) => (await c.query(`INSERT INTO suppliers (tenant_id,name) VALUES ('${T}',$1) RETURNING id`, [n])).rows[0].id;
        const A = await sid('A to Z'), R = await sid('Rimlo'), Y = await sid('Yasin');
        const po = async (sup, no, st, total, recv, paid, ret = 0) => {
            const id = (await c.query(`INSERT INTO purchase_orders (tenant_id,po_number,supplier_id,status,total_amount) VALUES ('${T}',$1,$2,$3,$4) RETURNING id`, [no, sup, st, total])).rows[0].id;
            if (recv) await c.query('INSERT INTO purchase_order_items (purchase_order_id,quantity_received,unit_cost) VALUES ($1,1,$2)', [id, recv]);
            if (paid) { const pid = (await c.query(`INSERT INTO supplier_payments (tenant_id,supplier_id,amount) VALUES ('${T}',$1,$2) RETURNING id`, [sup, paid])).rows[0].id; await c.query('INSERT INTO supplier_payment_allocations (payment_id,purchase_order_id,amount) VALUES ($1,$2,$3)', [pid, id, paid]); }
            if (ret) await c.query('INSERT INTO purchase_returns (purchase_order_id,total_amount) VALUES ($1,$2)', [id, ret]);
        };
        await po(A, 'P1', 'received', 40975, 40975, 27215);
        await po(A, 'P2', 'received', 15200, 15200, 0);
        await po(R, 'P3', 'received', 51300, 0, 51300);          // পুরনো: গৃহীত পরিমাণ লেখা নেই
        await po(R, 'P4', 'received', 32545, 0, 32250);          // ছোট বাকি ২৯৫
        await po(Y, 'P5', 'ordered', 12300, 0, 5000);            // অগ্রিম
        await c.query(`INSERT INTO supplier_payments (tenant_id,supplier_id,amount) VALUES ('${T}',$1,700)`, [Y]);   // PO-তে না বসানো পেমেন্ট
        await c.query(`INSERT INTO customers (tenant_id,shop_name,owner_name,credit_balance) VALUES ('${T}','দোকান','মালিক',250),('${T}','অন্য','x',0)`);
        const r = await svc.bySupplier(c, T);
        const by = (n) => r.rows.find(x => x.name === n);
        assert.strictEqual(by('A to Z').balance, 28960); ok('A to Z: ২৮,৯৬০ বাকি (দুই PO)');
        assert.strictEqual(by('Rimlo').received, 83845); assert.strictEqual(by('Rimlo').balance, 295); ok('গৃহীত পরিমাণ ছাড়া পুরনো PO-তে মোট অঙ্ক ধরা, বাকি ২৯৫');
        assert.strictEqual(by('Yasin').advance, 5700); assert.strictEqual(by('Yasin').balance, 0); ok('অগ্রিম: ordered PO-তে ৫০০০ + না-বসানো পেমেন্ট ৭০০');
        assert.deepStrictEqual([r.totals.owed, r.totals.advance, r.totals.net], [29255, 5700, 29255]); ok('মোট');
        assert.strictEqual(by('A to Z').pos.length, 2); assert.strictEqual(by('Rimlo').pos.length, 1); ok('শুধু বাকি থাকা PO দেখায়');
        await c.query(`INSERT INTO purchase_returns (purchase_order_id,total_amount) VALUES (2, 200)`);
        assert.strictEqual((await svc.bySupplier(c, T)).rows.find(x => x.name === 'A to Z').balance, 28760); ok('ফেরত বাদ যায়');
        const cu = await svc.customerCredits(c, T); assert.strictEqual(cu.total, 250); assert.strictEqual(cu.rows.length, 1); ok('কাস্টমারের অগ্রিম');
        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); console.error(e.stack.split('\n').slice(0,4).join('\n')); process.exit(1); });
