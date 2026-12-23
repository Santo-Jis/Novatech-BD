// ============================================================
// REPORT EXPORT HELPERS
// Excel ও PDF generation functions — report.controller.js থেকে আলাদা করা হয়েছে
// ============================================================

const PDFDocument = require('pdfkit');
const ExcelJS     = require('exceljs');
const path        = require('path');
const { runExport, yieldToEventLoop, YIELD_EVERY_ROWS } = require('../services/exportGuard');

// ✅ বাংলা ফন্ট: PDFKit-এর ডিফল্ট Helvetica-তে বাংলা glyph নেই — আগে এই PDF-এর সব বাংলা লেখা অপাঠ্য
// গারবেজ (যেমন "šÉ¿™YÍ›¯›") হয়ে ছাপা হতো। চালু ইনভয়েস/রসিদ/PO সার্ভিসের মতোই বান্ডল-করা Hind Siliguri।
const BN_FONT_REGULAR = path.join(__dirname, '../assets/fonts/HindSiliguri-Regular.ttf');
const BN_FONT_BOLD    = path.join(__dirname, '../assets/fonts/HindSiliguri-Bold.ttf');

// ============================================================
// streamExcel — সবগুলো (বিক্রয়/উপস্থিতি/কমিশন/বকেয়া/ব্যাচ) Excel এক্সপোর্টের সাধারণ streaming কাঠামো
//
// কেন: `new ExcelJS.Workbook()` + `wb.xlsx.write(res)` পুরো ওয়ার্কবুক মেমরিতে বানায়। মাপা:
//   বকেয়া ৫০,০০০ সারি → ২৯৮MB ও ২.৪ সে. সার্ভার আটকা; ব্যাচ ৫০,০০০ সারি → ৪৮৭MB (৫১২MB সার্ভারে একাই OOM)।
//   ব্যাচ/বকেয়ায় সারি-সংখ্যার কোনো স্বাভাবিক ঊর্ধ্বসীমা নেই (প্রতি কেনায় ব্যাচ জমে, কাস্টমার বাড়ে)।
// streaming writer সারি লেখার সাথে সাথে zip করে `res`-এ পাঠায় — মেমরি প্রায় ধ্রুবক।
//
// ফাইলের চেহারা (শিরোনাম-মার্জ, হেডার রং, কলাম-প্রস্থ, সারি-স্টাইল) আগের মতোই; প্রতিটি ফাংশনের
// সারি-ক্রম (শিরোনাম, [প্রি-সারি…], ফাঁকা, হেডার, ডেটা, [ফুটার]) হুবহু রাখা হয়েছে।
//
// opts: {
//   sheet, title, mergeTo ('G'|'H'|'I'|'L'), colWidth, headerRow (সারি নম্বর),
//   preRows: [[...], ...]      // শিরোনামের পরে, হেডারের আগে (যেমন "মোট বকেয়া") — না থাকলে একটা ফাঁকা সারি
//   headers: [...], headerFill: 'FFB45309',
//   rows: array, toRow: (row) => [...cells], styleRow: (row, excelRow) => void  // ঐচ্ছিক শর্তাধীন স্টাইল
//   footerRows: [{ cells: [...], bold: true }]  // ডেটার পরে (প্রথমটার আগে একটা ফাঁকা সারি নয় — নিজে দিন)
// }
// ============================================================
const streamExcel = async (res, opts) => {
    const { sheet, title, mergeTo, colWidth, preRows = null, headers, headerFill, rows, toRow, styleRow, footerRows = [] } = opts;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${opts.filename}"`);

    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true, useSharedStrings: false });
    const ws = wb.addWorksheet(sheet);
    ws.columns = Array.from({ length: headers.length }, () => ({ width: colWidth }));

    let n = 1;
    const titleRow = ws.getRow(n++);
    titleRow.getCell(1).value     = title;
    titleRow.getCell(1).font      = { bold: true, size: 14 };
    titleRow.getCell(1).alignment = { horizontal: 'center' };
    ws.mergeCells(`A1:${mergeTo}1`);
    titleRow.commit();

    // শিরোনামের পরের সারি(গুলো): প্রি-সারি না থাকলে একটাই ফাঁকা সারি
    for (const cells of (preRows || [[]])) {
        const r = ws.getRow(n++);
        cells.forEach((v, i) => { r.getCell(i + 1).value = v; });
        r.commit();
    }

    const header = ws.getRow(n++);
    headers.forEach((h, i) => { header.getCell(i + 1).value = h; });
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerFill } };
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.commit();

    for (let i = 0; i < rows.length; i++) {
        const excelRow = ws.getRow(n++);
        toRow(rows[i]).forEach((v, c) => { excelRow.getCell(c + 1).value = v; });
        if (styleRow) styleRow(rows[i], excelRow);
        excelRow.commit();
        if ((i + 1) % YIELD_EVERY_ROWS === 0) await yieldToEventLoop();
    }

    for (const f of footerRows) {
        const r = ws.getRow(n++);
        f.cells.forEach((v, i) => { r.getCell(i + 1).value = v; });
        if (f.bold) r.font = { bold: true };
        r.commit();
    }

    await ws.commit();
    await wb.commit();   // zip শেষ করে `res` বন্ধ করে
};

const solid = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

// ── SALES EXCEL ──────────────────────────────────────────────
// ✅ PERF: আগে `new ExcelJS.Workbook()` দিয়ে পুরো ওয়ার্কবুক মেমরিতে বানিয়ে শেষে লেখা হতো — ৩০ হাজার
// সারিতে ~৩০০MB ও ~২ সেকেন্ড সার্ভার আটকা (মাপা)। এখন streaming writer: সারি লেখার সাথে সাথেই
// zip-হয়ে `res`-এ যায়, মেমরি প্রায় ধ্রুবক; প্রতি YIELD_EVERY_ROWS সারিতে event loop-কে ছেড়ে দেওয়া হয়।
// ফাইলের চেহারা (শিরোনাম-মার্জ, হেডার রং/ফন্ট, কলাম-প্রস্থ, কলাম-ক্রম) আগের মতোই।
const exportSalesExcel = async (res, data, from, to) => {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="sales_${from}_${to}.xlsx"`);

    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true, useSharedStrings: false });
    const ws = wb.addWorksheet('বিক্রয় রিপোর্ট');
    ws.columns = Array.from({ length: 9 }, () => ({ width: 18 }));

    const title = ws.getRow(1);
    title.getCell(1).value     = `ZovoriX — বিক্রয় রিপোর্ট (${from} থেকে ${to})`;
    title.getCell(1).font      = { bold: true, size: 14 };
    title.getCell(1).alignment = { horizontal: 'center' };
    ws.mergeCells('A1:I1');
    title.commit();

    ws.getRow(2).commit();   // ফাঁকা সারি (আগের `ws.addRow([])`-এর মতো)

    const header = ws.getRow(3);
    ['তারিখ', 'Invoice', 'SR নাম', 'দোকান', 'রুট', 'মোট', 'নেট', 'পেমেন্ট', 'OTP']
        .forEach((h, i) => { header.getCell(i + 1).value = h; });
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.commit();

    let rowNo = 4;
    for (let i = 0; i < data.length; i++) {
        const row = data[i];
        const r = ws.getRow(rowNo++);
        [
            row.date, row.invoice_number, row.worker_name,
            row.shop_name, row.route_name,
            row.total_amount, row.net_amount,
            row.payment_method, row.otp_verified ? '✅' : '❌'
        ].forEach((v, c) => { r.getCell(c + 1).value = v; });
        r.commit();
        if ((i + 1) % YIELD_EVERY_ROWS === 0) await yieldToEventLoop();
    }

    await ws.commit();
    await wb.commit();   // zip শেষ করে `res` বন্ধ করে (আগের `res.end()`-এর কাজ)
};

// ── ATTENDANCE EXCEL ─────────────────────────────────────────
const exportAttendanceExcel = (res, data, year, month) => streamExcel(res, {
    filename: `attendance_${year}_${month}.xlsx`,
    sheet: 'হাজিরা রিপোর্ট', mergeTo: 'H', colWidth: 16,
    title: `ZovoriX — হাজিরা রিপোর্ট (${year}-${String(month).padStart(2, '0')})`,
    headers: ['নাম', 'কোড', 'উপস্থিত', 'দেরি', 'অনুপস্থিত', 'ছুটি', 'মোট দেরি (মিনিট)', 'কর্তন (৳)'],
    headerFill: 'FF065F46',
    rows: data,
    toRow: (row) => [row.name_bn, row.employee_code, row.present, row.late, row.absent, row.leave, row.total_late_min, row.total_deduction],
});

// ── COMMISSION EXCEL ─────────────────────────────────────────
const exportCommissionExcel = (res, data, year, month) => streamExcel(res, {
    filename: `commission_${year}_${month}.xlsx`,
    sheet: 'কমিশন রিপোর্ট', mergeTo: 'G', colWidth: 16,     // (মার্জ G পর্যন্ত, কলাম ৮টা — আগের অসঙ্গতি হুবহু রাখা)
    title: `ZovoriX — কমিশন রিপোর্ট (${year}-${String(month).padStart(2, '0')})`,
    headers: ['নাম', 'কোড', 'মূল বেতন', 'মোট বিক্রয়', 'কমিশন', 'বোনাস', 'বকেয়া', 'নেট বেতন'],
    headerFill: 'FF7C3AED',
    rows: data,
    toRow: (row) => [row.name_bn, row.employee_code, row.basic_salary, row.total_sales, row.commission, row.bonus, row.outstanding_dues, row.net_payable],
});

// ── CREDIT EXCEL ─────────────────────────────────────────────
const exportCreditExcel = (res, data, totalOutstanding) => streamExcel(res, {
    filename: 'credit_report.xlsx',
    sheet: 'ক্রেডিট রিপোর্ট', mergeTo: 'G', colWidth: 18,
    title: 'ZovoriX — ক্রেডিট রিকভারি রিপোর্ট',
    preRows: [[`মোট বকেয়া: ৳${totalOutstanding.toLocaleString('bn-BD')}`], []],      // সারি ২ = মোট বকেয়া, সারি ৩ = ফাঁকা
    headers: ['দোকান', 'মালিক', 'রুট', 'ফোন', 'লিমিট (৳)', 'বকেয়া (৳)', 'ব্যবহার %'],
    headerFill: 'FFB45309',
    rows: data,
    toRow: (row) => [row.shop_name, row.owner_name, row.route_name, row.sms_phone || row.whatsapp, row.credit_limit, row.current_credit, `${row.usage_pct}%`],
    styleRow: (row, excelRow) => {
        if (parseFloat(row.usage_pct) >= 80) excelRow.getCell(6).fill = solid('FFFECACA');   // ≥৮০% ব্যবহার → বকেয়া ঘর লাল
    },
});

// ── ব্যাচ ও মেয়াদ EXCEL ──────────────────────────────────────
const BATCH_STATUS_LABELS = {
    all:      'সব ব্যাচ',
    expiring: 'মেয়াদ শেষের পথে',
    expired:  'মেয়াদোত্তীর্ণ'
};

const BATCH_STATUS_COL_LABELS = {
    active:                'সক্রিয়',
    quarantine:            'কোয়ারেন্টাইন',
    damaged:                'ক্ষতিগ্রস্ত',
    written_off:            'রাইট-অফ',
    returned_to_supplier:  'সাপ্লায়ারে ফেরত'
};

const exportBatchesExcel = (res, data, status = 'all') => {
    const totalValue = data.reduce((sum, r) => sum + parseFloat(r.stock_value || 0), 0);
    return streamExcel(res, {
        filename: `batches_${status}.xlsx`,
        sheet: 'ব্যাচ ও মেয়াদ', mergeTo: 'L', colWidth: 16,
        title: `ZovoriX — ব্যাচ ও মেয়াদ রিপোর্ট (${BATCH_STATUS_LABELS[status] || 'সব ব্যাচ'})`,
        headers: ['পণ্য', 'SKU', 'ব্যাচ নং', 'অবস্থা', 'সাপ্লায়ার', 'PO নং', 'পরিমাণ', 'ইউনিট', 'উৎপাদন তারিখ', 'মেয়াদ উত্তীর্ণ', 'স্টক মূল্য (৳)', 'গৃহীত তারিখ'],
        headerFill: 'FFB91C1C',
        rows: data,
        toRow: (row) => [
            row.product_name, row.sku, row.batch_number || '—',
            BATCH_STATUS_COL_LABELS[row.status] || row.status || 'সক্রিয়',
            row.supplier_name || '—', row.po_number || '—', row.quantity, row.unit,
            row.manufacture_date ? new Date(row.manufacture_date).toLocaleDateString('en-GB') : '—',
            row.expiry_date ? new Date(row.expiry_date).toLocaleDateString('en-GB') : '—',
            parseFloat(row.stock_value || 0),
            row.received_at ? new Date(row.received_at).toLocaleDateString('en-GB') : '—',
        ],
        styleRow: (row, excelRow) => {
            const days = row.days_to_expiry !== null && row.days_to_expiry !== undefined ? parseInt(row.days_to_expiry, 10) : null;
            if (days !== null && days < 0)        excelRow.eachCell({ includeEmpty: true }, (c) => { c.fill = solid('FFFECACA'); });   // মেয়াদোত্তীর্ণ → লাল সারি
            else if (days !== null && days <= 30) excelRow.eachCell({ includeEmpty: true }, (c) => { c.fill = solid('FFFEF3C7'); });   // ৩০ দিনের মধ্যে → হলুদ সারি
        },
        footerRows: [
            { cells: [] },                                                                                              // ফাঁকা সারি
            { cells: ['', '', '', '', '', '', '', '', '', 'মোট স্টক মূল্য (৳):', totalValue.toFixed(2)], bold: true },
        ],
    });
};

// ── SALES PDF ────────────────────────────────────────────────
const exportSalesPDF = async (res, data, from, to) => {
    const doc    = new PDFDocument({ margin: 40, size: 'A4', layout: 'landscape' });
    const chunks = [];
    doc.registerFont('bn',      BN_FONT_REGULAR);
    doc.registerFont('bn-bold', BN_FONT_BOLD);

    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => {
        const buffer = Buffer.concat(chunks);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="sales_${from}_${to}.pdf"`);
        res.send(buffer);
    });

    doc.fontSize(16).font('bn-bold')
       .text('ZovoriX (Ltd.) — বিক্রয় রিপোর্ট', { align: 'center' });
    doc.fontSize(10).font('bn')
       .text(`${from} থেকে ${to} | মোট: ${data.length} টি invoice`, { align: 'center' });
    doc.moveDown();

    const cols    = [60, 120, 100, 120, 80, 80, 80, 70];
    const headers = ['তারিখ', 'Invoice', 'SR নাম', 'দোকান', 'মোট', 'নেট', 'পেমেন্ট', 'OTP'];
    const tableW  = cols.reduce((a, b) => a + b, 0);
    const ROW_H   = 18;
    const MARGIN  = 40;
    const PAGE_H  = doc.page.height - MARGIN * 2;

    const drawTableHeader = (yPos) => {
        let x = MARGIN;
        headers.forEach((h, i) => {
            doc.rect(x, yPos, cols[i], ROW_H).fill('#1E3A8A');
            doc.fillColor('white').fontSize(9).font('bn-bold')
               .text(h, x + 3, yPos + 4, { width: cols[i] - 6 });
            x += cols[i];
        });
        return yPos + ROW_H;
    };

    let currentY = drawTableHeader(doc.y);

    for (let idx = 0; idx < data.length; idx++) {
        const row = data[idx];
        if (idx > 0 && idx % YIELD_EVERY_ROWS === 0) await yieldToEventLoop();   // ✅ PERF: সিঙ্ক লুপ ভেঙে অন্য request-কে জায়গা
        if (currentY + ROW_H > PAGE_H) {
            doc.addPage();
            currentY = drawTableHeader(MARGIN);
        }

        const bg = idx % 2 === 0 ? '#F8FAFC' : 'white';
        doc.rect(MARGIN, currentY, tableW, ROW_H).fill(bg);

        const vals = [
            row.date, row.invoice_number, row.worker_name,
            row.shop_name, `৳${row.total_amount}`, `৳${row.net_amount}`,
            row.payment_method, row.otp_verified ? 'Yes' : 'No'
        ];

        let x = MARGIN;
        vals.forEach((v, i) => {
            doc.fillColor('#1a202c').fontSize(8).font('bn')
               .text(String(v || ''), x + 3, currentY + 4, { width: cols[i] - 6, ellipsis: true });
            x += cols[i];
        });

        currentY += ROW_H;
    }

    doc.end();
};

// প্রতিটি এক্সপোর্টে সারি-সীমা + একসাথে সর্বোচ্চ N-টা (exportGuard)। সব ফাংশনের প্রথম দুই আর্গুমেন্ট (res, data)।
const guarded = (kind, impl) => (res, data, ...rest) =>
    runExport(res, kind, Array.isArray(data) ? data.length : 0, () => impl(res, data, ...rest));

module.exports = {
    exportSalesExcel:      guarded('excel', exportSalesExcel),
    exportAttendanceExcel: guarded('excel', exportAttendanceExcel),
    exportCommissionExcel: guarded('excel', exportCommissionExcel),
    exportCreditExcel:     guarded('excel', exportCreditExcel),
    exportBatchesExcel:    guarded('excel', exportBatchesExcel),
    exportSalesPDF:        guarded('pdf',   exportSalesPDF),
    __impl: { exportSalesExcel, exportSalesPDF, exportAttendanceExcel, exportCommissionExcel, exportCreditExcel, exportBatchesExcel },   // শুধু টেস্টের জন্য (গার্ড ছাড়া)
};
