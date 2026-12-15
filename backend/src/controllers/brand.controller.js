// ============================================================
// brand.controller.js — ব্র্যান্ড তালিকা + ব্র্যান্ড→কোম্পানি (সাপ্লায়ার) সংযোগ
// Base: /api/brands
// ============================================================
const { query } = require('../config/db');
const logger = require('../config/logger');
const { bumpVersion } = require('../config/cache');
const { cleanBrandName, brandKey, MAX_NAME, KEY_SQL } = require('../services/brand.service');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v) => UUID_RE.test(String(v));
const canSeeCompany = (req) => ['admin', 'manager'].includes(req.user?.role);
const fail = (res, code, message) => res.status(code).json({ success: false, message });

// সাপ্লায়ার এই tenant-এর কিনা (null/'' = সংযোগ মুছে ফেলা)
async function checkSupplier(tenantId, supplierId) {
    if (supplierId === null || supplierId === '' ) return { ok: true, value: null };
    if (!isUuid(supplierId)) return { ok: false };
    const r = await query(`SELECT id FROM suppliers WHERE id = $1 AND tenant_id = $2`, [supplierId, tenantId]);
    return r.rows[0] ? { ok: true, value: supplierId } : { ok: false };
}

// GET /api/brands  (সব রোল; কোম্পানি/সাপ্লায়ার শুধু admin/manager দেখে)
const getBrands = async (req, res) => {
    try {
        const all = req.query.all === '1' || req.query.all === 'true';
        const r = await query(
            `SELECT b.id, b.name, b.is_active, b.supplier_id, s.name AS supplier_name,
                    COUNT(p.id)::int AS product_count
             FROM brands b
             LEFT JOIN suppliers s ON s.id = b.supplier_id AND s.tenant_id = b.tenant_id
             LEFT JOIN products p ON p.brand_id = b.id AND p.tenant_id = b.tenant_id
             WHERE b.tenant_id = $1 ${all ? '' : 'AND b.is_active = true'}
             GROUP BY b.id, s.name
             ORDER BY lower(b.name)`,
            [req.tenantId]
        );
        const rows = canSeeCompany(req)
            ? r.rows
            : r.rows.map(({ supplier_id, supplier_name, ...rest }) => rest);
        return res.status(200).json({ success: true, data: rows });
    } catch (e) {
        logger.error('❌ getBrands Error:', e.message);
        return fail(res, 500, 'ব্র্যান্ড তালিকা আনতে সমস্যা হয়েছে।');
    }
};

// POST /api/brands  { name, supplier_id? }
const createBrand = async (req, res) => {
    try {
        const name = cleanBrandName(req.body?.name);
        if (!name) return fail(res, 400, 'ব্র্যান্ডের নাম দিন।');
        if (name.length > MAX_NAME) return fail(res, 400, `ব্র্যান্ডের নাম সর্বোচ্চ ${MAX_NAME} অক্ষর।`);
        const sup = await checkSupplier(req.tenantId, req.body?.supplier_id ?? null);
        if (!sup.ok) return fail(res, 400, 'সাপ্লায়ার পাওয়া যায়নি।');

        const dup = await query(`SELECT id, name FROM brands WHERE tenant_id = $1 AND ${KEY_SQL} = $2`, [req.tenantId, brandKey(name)]);
        if (dup.rows[0]) return fail(res, 409, `এই ব্র্যান্ড আগে থেকেই আছে: "${dup.rows[0].name}"।`);

        const ins = await query(
            `INSERT INTO brands (tenant_id, name, supplier_id) VALUES ($1, $2, $3) RETURNING id, name, supplier_id, is_active`,
            [req.tenantId, name, sup.value]
        );
        return res.status(201).json({ success: true, message: 'ব্র্যান্ড তৈরি হয়েছে।', data: ins.rows[0] });
    } catch (e) {
        logger.error('❌ createBrand Error:', e.message);
        return fail(res, 500, 'ব্র্যান্ড তৈরিতে সমস্যা হয়েছে।');
    }
};

// PUT /api/brands/:id  { name?, supplier_id? (null = মুছুন), is_active? }
const updateBrand = async (req, res) => {
    try {
        const { id } = req.params;
        if (!isUuid(id)) return fail(res, 400, 'অবৈধ ব্র্যান্ড আইডি।');
        const cur = await query(`SELECT id, name FROM brands WHERE id = $1 AND tenant_id = $2`, [id, req.tenantId]);
        if (!cur.rows[0]) return fail(res, 404, 'ব্র্যান্ড পাওয়া যায়নি।');

        const b = req.body || {};
        let name = null;
        if (b.name !== undefined) {
            name = cleanBrandName(b.name);
            if (!name) return fail(res, 400, 'ব্র্যান্ডের নাম ফাঁকা হতে পারে না।');
            if (name.length > MAX_NAME) return fail(res, 400, `ব্র্যান্ডের নাম সর্বোচ্চ ${MAX_NAME} অক্ষর।`);
            const dup = await query(
                `SELECT id, name FROM brands WHERE tenant_id = $1 AND ${KEY_SQL} = $2 AND id <> $3`,
                [req.tenantId, brandKey(name), id]
            );
            if (dup.rows[0]) return fail(res, 409, `এই নামে আরেকটা ব্র্যান্ড আছে: "${dup.rows[0].name}"। এক করতে চাইলে "মার্জ" ব্যবহার করুন।`);
        }
        const supProvided = b.supplier_id !== undefined;
        let supVal = null;
        if (supProvided) {
            const sup = await checkSupplier(req.tenantId, b.supplier_id);
            if (!sup.ok) return fail(res, 400, 'সাপ্লায়ার পাওয়া যায়নি।');
            supVal = sup.value;
        }
        if (b.is_active !== undefined && typeof b.is_active !== 'boolean') return fail(res, 400, 'is_active সত্য/মিথ্যা হতে হবে।');

        const upd = await query(
            `UPDATE brands SET
                name        = COALESCE($3, name),
                supplier_id = CASE WHEN $4::boolean THEN $5::uuid ELSE supplier_id END,
                is_active   = COALESCE($6, is_active),
                updated_at  = NOW()
             WHERE id = $1 AND tenant_id = $2
             RETURNING id, name, supplier_id, is_active`,
            [id, req.tenantId, name, supProvided, supVal, b.is_active ?? null]
        );
        // নাম বদলালে পণ্যের টেক্সট brand-ও সঙ্গে বদলায় (পুরনো রিপোর্ট/ফিল্টার ঠিক থাকে)
        if (name !== null && name !== cur.rows[0].name) {
            await query(`UPDATE products SET brand = $3, updated_at = NOW() WHERE brand_id = $1 AND tenant_id = $2`, [id, req.tenantId, name]);
        }
        await bumpVersion(`products:${req.tenantId}`);
        return res.status(200).json({ success: true, message: 'ব্র্যান্ড আপডেট সফল।', data: upd.rows[0] });
    } catch (e) {
        logger.error('❌ updateBrand Error:', e.message);
        return fail(res, 500, 'ব্র্যান্ড আপডেটে সমস্যা হয়েছে।');
    }
};

// POST /api/brands/:id/merge  { into_id } — :id-এর সব পণ্য into_id-তে যায়, :id মুছে যায়
const mergeBrand = async (req, res) => {
    try {
        const { id } = req.params;
        const intoId = req.body?.into_id;
        if (!isUuid(id) || !isUuid(intoId)) return fail(res, 400, 'অবৈধ ব্র্যান্ড আইডি।');
        if (String(id) === String(intoId)) return fail(res, 400, 'একই ব্র্যান্ডের সাথে মার্জ করা যায় না।');
        const r = await query(`SELECT id, name FROM brands WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [req.tenantId, [id, intoId]]);
        const from = r.rows.find(x => x.id === id), into = r.rows.find(x => x.id === intoId);
        if (!from || !into) return fail(res, 404, 'ব্র্যান্ড পাওয়া যায়নি।');

        // আগে পণ্য সরানো, তারপর ব্র্যান্ড মোছা — মাঝপথে থামলেও কোনো পণ্য ব্র্যান্ডহীন হয় না
        const moved = await query(
            `UPDATE products SET brand_id = $3, brand = $4, updated_at = NOW()
             WHERE brand_id = $1 AND tenant_id = $2`,
            [id, req.tenantId, intoId, into.name]
        );
        await query(`DELETE FROM brands WHERE id = $1 AND tenant_id = $2`, [id, req.tenantId]);
        await bumpVersion(`products:${req.tenantId}`);
        return res.status(200).json({
            success: true,
            message: `"${from.name}" → "${into.name}" মার্জ হয়েছে।`,
            data: { moved_products: moved.rowCount ?? 0, into_id: intoId },
        });
    } catch (e) {
        logger.error('❌ mergeBrand Error:', e.message);
        return fail(res, 500, 'মার্জে সমস্যা হয়েছে।');
    }
};

module.exports = { getBrands, createBrand, updateBrand, mergeBrand };
