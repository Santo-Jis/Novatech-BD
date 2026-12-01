// backend/src/services/purchaseOrderPdf.service.js
//
// ক্রয় আদেশ (Purchase Order)-এর PDF — সাপ্লায়ারকে পাঠানোর জন্য (WhatsApp/ইমেইল/প্রিন্ট)।
// বিদ্যমান ইনভয়েস/রসিদ PDF-এর মতোই pdfkit + HindSiliguri বাংলা ফন্ট ব্যবহার করে।
// ফন্ট না পাওয়া গেলে Helvetica-তে নামে (বাংলা অক্ষর তখন ঠিক আসবে না, কিন্তু PDF ভাঙবে না)।
//
// ইনপুট: { company, po, items }
//   company: { name, address, phone, email }
//   po:      { po_number, order_date, expected_date, status, notes, total_amount, currency, exchange_rate,
//              supplier_name, supplier_phone, supplier_address, warehouse_name }
//   items:   [{ product_name, sku, unit, quantity_ordered, unit_cost }]

const PDFDocument = require('pdfkit');
const fs   = require('fs');
const path = require('path');

const BN_FONT_REGULAR = path.join(__dirname, '../assets/fonts/HindSiliguri-Regular.ttf');
const BN_FONT_BOLD    = path.join(__dirname, '../assets/fonts/HindSiliguri-Bold.ttf');

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const fmt = (n) => num(n).toLocaleString('en', { maximumFractionDigits: 2 });
const fmtDate = (d) => {
    if (!d) return '—';
    const dt = new Date(d);
    if (isNaN(dt)) return '—';
    return dt.toLocaleDateString('bn-BD', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Dhaka' });
};

const STATUS_LABELS = {
    draft: 'ড্রাফট', ordered: 'অর্ডার করা হয়েছে', partial: 'আংশিক গ্রহণ',
    received: 'সম্পূর্ণ গ্রহণ', cancelled: 'বাতিল',
};

const generatePurchaseOrderPDF = ({ company = {}, po, items = [] }) => new Promise((resolve, reject) => {
    try {
        const doc = new PDFDocument({ margin: 40, size: 'A4' });
        const chunks = [];
        doc.on('data', c => chunks.push(c));
        doc.on('end',  () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        let F = 'Helvetica', FB = 'Helvetica-Bold';
        if (fs.existsSync(BN_FONT_REGULAR) && fs.existsSync(BN_FONT_BOLD)) {
            doc.registerFont('bn', BN_FONT_REGULAR);
            doc.registerFont('bn-bold', BN_FONT_BOLD);
            F = 'bn'; FB = 'bn-bold';
        }

        const L = 40, R = 555, W = R - L;            // A4 (595pt) — বাম/ডান সীমা
        const COL = { sl: L, name: L + 26, qty: 320, unit: 390, total: 475 };
        const COLW = { sl: 22, name: 250, qty: 62, unit: 78, total: R - 475 };
        const BOTTOM = 770;

        // ── হেডার: কোম্পানি + শিরোনাম ──
        doc.fontSize(17).font(FB).fillColor('#111111').text(company.name || '', L, 40, { width: W * 0.6 });
        doc.fontSize(8.5).font(F).fillColor('#555555');
        if (company.address) doc.text(company.address, L, doc.y, { width: W * 0.6 });
        const contact = [company.phone, company.email].filter(Boolean).join('  ·  ');
        if (contact) doc.text(contact, L, doc.y, { width: W * 0.6 });
        const leftEnd = doc.y;

        doc.fontSize(15).font(FB).fillColor('#1e3a8a')
           .text('ক্রয় আদেশ', L + W * 0.6, 40, { width: W * 0.4, align: 'right' });
        doc.fontSize(9).font(F).fillColor('#555555')
           .text('PURCHASE ORDER', L + W * 0.6, doc.y, { width: W * 0.4, align: 'right' });

        let y = Math.max(leftEnd, doc.y) + 10;
        doc.moveTo(L, y).lineTo(R, y).lineWidth(1.2).strokeColor('#1e3a8a').stroke();
        y += 10;

        // ── তথ্য-বক্স: বাঁয়ে PO তথ্য, ডানে সাপ্লায়ার ──
        const half = (W - 20) / 2;
        const label = (t, x, yy) => doc.fontSize(8).font(F).fillColor('#777777').text(t, x, yy, { width: half });
        const value = (t, x, yy, bold = false) => doc.fontSize(10).font(bold ? FB : F).fillColor('#111111').text(t, x, yy, { width: half });

        let yl = y;
        label('PO নম্বর', L, yl);                 value(po.po_number || '—', L, yl + 10, true);   yl += 30;
        label('অর্ডারের তারিখ', L, yl);           value(fmtDate(po.order_date), L, yl + 10);      yl += 30;
        label('প্রত্যাশিত ডেলিভারি', L, yl);       value(fmtDate(po.expected_date), L, yl + 10);   yl += 30;
        if (po.warehouse_name) { label('গুদাম', L, yl); value(po.warehouse_name, L, yl + 10);      yl += 30; }

        const xr = L + half + 20;
        let yr = y;
        label('সাপ্লায়ার', xr, yr);              value(po.supplier_name || '—', xr, yr + 10, true); yr += 30;
        if (po.supplier_phone)   { label('ফোন', xr, yr);   value(po.supplier_phone, xr, yr + 10);   yr += 30; }
        if (po.supplier_address) { label('ঠিকানা', xr, yr); value(po.supplier_address, xr, yr + 10); yr += 30; }
        label('অবস্থা', xr, yr);                  value(STATUS_LABELS[po.status] || po.status || '—', xr, yr + 10);  yr += 30;

        y = Math.max(yl, yr) + 4;
        if (po.currency && po.currency !== 'BDT') {
            doc.fontSize(8.5).font(F).fillColor('#555555')
               .text(`মুদ্রা: ${po.currency} (১ ${po.currency} = ৳${fmt(po.exchange_rate)}) — নিচের সব অংক টাকায়`, L, y, { width: W });
            y = doc.y + 6;
        }

        // ── আইটেম টেবিল ──
        const drawHead = (yy) => {
            doc.rect(L, yy, W, 20).fillColor('#1e3a8a').fill();
            doc.fillColor('#ffffff').fontSize(9).font(FB);
            doc.text('#',          COL.sl,   yy + 5, { width: COLW.sl });
            doc.text('পণ্য',        COL.name, yy + 5, { width: COLW.name });
            doc.text('পরিমাণ',      COL.qty,  yy + 5, { width: COLW.qty,   align: 'right' });
            doc.text('একক দাম',     COL.unit, yy + 5, { width: COLW.unit,  align: 'right' });
            doc.text('মোট',        COL.total, yy + 5, { width: COLW.total - 6, align: 'right' });
            return yy + 24;
        };
        y = drawHead(y);

        let grand = 0;
        items.forEach((it, i) => {
            const qty  = num(it.quantity_ordered);
            const cost = num(it.unit_cost);
            const line = qty * cost;
            grand += line;

            const nameText = `${it.product_name || 'পণ্য'}${it.sku ? `  (${it.sku})` : ''}`;
            doc.fontSize(9.5).font(F);
            const nameH = doc.heightOfString(nameText, { width: COLW.name });
            const rowH = Math.max(nameH, 12) + 8;

            if (y + rowH > BOTTOM) { doc.addPage(); y = drawHead(40); }

            if (i % 2 === 1) doc.rect(L, y - 3, W, rowH).fillColor('#f3f5fb').fill();
            doc.fillColor('#111111').fontSize(9.5).font(F);
            doc.text(String(i + 1), COL.sl, y, { width: COLW.sl });
            doc.text(nameText, COL.name, y, { width: COLW.name });
            doc.text(`${fmt(qty)}${it.unit ? ' ' + it.unit : ''}`, COL.qty, y, { width: COLW.qty, align: 'right' });
            doc.text(`৳${fmt(cost)}`, COL.unit, y, { width: COLW.unit, align: 'right' });
            doc.text(`৳${fmt(line)}`, COL.total, y, { width: COLW.total - 6, align: 'right' });
            y += rowH;
        });

        // ── মোট ──
        if (y + 60 > BOTTOM) { doc.addPage(); y = 40; }
        doc.moveTo(L, y).lineTo(R, y).lineWidth(0.8).strokeColor('#999999').stroke();
        y += 8;
        const total = num(po.total_amount) || grand;
        doc.fontSize(9.5).font(F).fillColor('#555555')
           .text(`মোট আইটেম: ${items.length}টি`, L, y, { width: 200 });
        doc.fontSize(12).font(FB).fillColor('#111111')
           .text(`সর্বমোট: ৳${fmt(total)}`, L + 200, y - 1, { width: W - 200 - 6, align: 'right' });
        y = doc.y + 12;

        // ── নোট ──
        if (po.notes) {
            if (y + 50 > BOTTOM) { doc.addPage(); y = 40; }
            doc.fontSize(8.5).font(FB).fillColor('#555555').text('নোট', L, y, { width: W });
            doc.fontSize(9.5).font(F).fillColor('#111111').text(po.notes, L, doc.y + 2, { width: W });
            y = doc.y + 10;
        }

        // ── স্বাক্ষর ──
        let sy;
        if (y + 70 > BOTTOM) { doc.addPage(); sy = 90; }   // নতুন পেজে হলে ওপরের দিকে
        else                 { sy = Math.max(y + 30, 690); } // নইলে পেজের নিচের দিকে
        doc.moveTo(L, sy).lineTo(L + 150, sy).lineWidth(0.6).strokeColor('#888888').stroke();
        doc.moveTo(R - 150, sy).lineTo(R, sy).stroke();
        doc.fontSize(8.5).font(F).fillColor('#555555')
           .text('অনুমোদনকারী', L, sy + 3, { width: 150 })
           .text('সাপ্লায়ারের স্বাক্ষর', R - 150, sy + 3, { width: 150, align: 'right' });

        doc.fontSize(7.5).font(F).fillColor('#999999')
           // y=785: নিচের মার্জিনের (842−40=802) ভেতরে রাখতে হবে, নইলে pdfkit আলাদা পেজ খুলে ফেলে
           .text('এটি কম্পিউটার-জেনারেটেড ক্রয় আদেশ।', L, 785, { width: W, align: 'center', lineBreak: false });

        doc.end();
    } catch (err) { reject(err); }
});

module.exports = { generatePurchaseOrderPDF };
