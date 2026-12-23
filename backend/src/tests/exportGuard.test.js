// exportGuard + report.exports: সারি-সীমা, একসাথে সীমিত সংখ্যা, স্লট-ফাঁস নেই, PDF/Excel আউটপুট অপরিবর্তিত
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
const { PassThrough } = require('stream');

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

describe('runExport — গার্ড', () => {
  let guard;
  beforeEach(() => {
    jest.resetModules();
    process.env.EXPORT_MAX_CONCURRENT = '2'; process.env.EXPORT_MAX_WAITING = '2'; process.env.EXPORT_WAIT_TIMEOUT_MS = '60';
    process.env.EXPORT_MAX_ROWS_PDF = '100'; process.env.EXPORT_MAX_ROWS_EXCEL = '1000';
    guard = require('../services/exportGuard');
  });
  afterEach(() => { ['EXPORT_MAX_CONCURRENT','EXPORT_MAX_WAITING','EXPORT_WAIT_TIMEOUT_MS','EXPORT_MAX_ROWS_PDF','EXPORT_MAX_ROWS_EXCEL'].forEach((k) => delete process.env[k]); });

  test('সীমা ছাড়ালে 413, কাজ চলে না', async () => {
    const fn = jest.fn(); const res = mkRes();
    await guard.runExport(res, 'pdf', 101, fn);
    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json.mock.calls[0][0].message).toMatch(/তারিখের পরিসর ছোট/);
    expect(fn).not.toHaveBeenCalled();
    expect(guard.stats().active).toBe(0);
  });

  test('সীমার ঠিক সমান হলে চলে (সীমানা)', async () => {
    const fn = jest.fn(async () => 'ok');
    expect(await guard.runExport(mkRes(), 'pdf', 100, fn)).toBe('ok');
  });

  test('একসাথে সর্বোচ্চ ২টা চলে; তৃতীয়টা অপেক্ষা করে, একটা শেষ হলেই শুরু', async () => {
    const d = [deferred(), deferred(), deferred()]; const started = [];
    const run = (i) => guard.runExport(mkRes(), 'excel', 1, async () => { started.push(i); await d[i].p; });
    const p0 = run(0), p1 = run(1), p2 = run(2);
    await new Promise((r) => setImmediate(r));
    expect(started).toEqual([0, 1]);                 // ২টা চলছে, ৩য়টা অপেক্ষায়
    expect(guard.stats()).toEqual({ active: 2, waiting: 1 });
    d[0].resolve(); await p0; await new Promise((r) => setImmediate(r));
    expect(started).toEqual([0, 1, 2]);              // স্লট হস্তান্তর
    d[1].resolve(); d[2].resolve(); await Promise.all([p1, p2]);
    expect(guard.stats()).toEqual({ active: 0, waiting: 0 });
  });

  test('অপেক্ষার সীমা ছাড়ালে 429', async () => {
    const hold = deferred();
    const busy = () => guard.runExport(mkRes(), 'excel', 1, () => hold.p);
    const a = busy(), b = busy(), w1 = busy(), w2 = busy();   // ২ চলছে, ২ অপেক্ষায় (সীমা)
    await new Promise((r) => setImmediate(r));
    const res = mkRes();
    await guard.runExport(res, 'excel', 1, jest.fn());          // ৩য় অপেক্ষাকারী → প্রত্যাখ্যান
    expect(res.status).toHaveBeenCalledWith(429);
    hold.resolve(); await Promise.all([a, b, w1, w2]);
  });

  test('অপেক্ষার timeout পেরোলে 429', async () => {
    const hold = deferred();
    const a = guard.runExport(mkRes(), 'excel', 1, () => hold.p), b = guard.runExport(mkRes(), 'excel', 1, () => hold.p);
    await new Promise((r) => setImmediate(r));
    const res = mkRes();
    await guard.runExport(res, 'excel', 1, jest.fn());          // ৬০ms পর timeout
    expect(res.status).toHaveBeenCalledWith(429);
    expect(guard.stats().waiting).toBe(0);                       // অপেক্ষাকারী-তালিকা পরিষ্কার
    hold.resolve(); await Promise.all([a, b]);
  });


  test('🔒 env-এ 0 মানে 0 — EXPORT_MAX_WAITING=0 ডিফল্ট ৮ হয়ে যায় না (আগের বাগ)', async () => {
    jest.resetModules();
    process.env.EXPORT_MAX_CONCURRENT = '1'; process.env.EXPORT_MAX_WAITING = '0';
    const g = require('../services/exportGuard');
    expect(g.config.maxWaiting).toBe(0);
    const hold = deferred();
    const first = g.runExport(mkRes(), 'excel', 1, () => hold.p);
    await new Promise((r) => setImmediate(r));
    const res = mkRes();
    await g.runExport(res, 'excel', 1, jest.fn());               // কোনো অপেক্ষা নয় → সাথে সাথে 429
    expect(res.status).toHaveBeenCalledWith(429);
    hold.resolve(); await first;
  });

  test('অবৈধ env (খালি/ঋণাত্মক/অক্ষর/০ সারি-সীমা) নিরাপদ ডিফল্টে ফেরে', () => {
    jest.resetModules();
    Object.assign(process.env, { EXPORT_MAX_CONCURRENT: '0', EXPORT_MAX_WAITING: '-3', EXPORT_MAX_ROWS_PDF: 'abc', EXPORT_MAX_ROWS_EXCEL: '0', EXPORT_WAIT_TIMEOUT_MS: '' });
    const g = require('../services/exportGuard');
    expect(g.config).toMatchObject({ maxConcurrent: 2, maxWaiting: 8, waitTimeoutMs: 30000 });
    expect(g.config.maxRows).toEqual({ excel: 100000, pdf: 20000 });   // ০ সারি-সীমা মানে সব এক্সপোর্ট বন্ধ — তাই ডিফল্ট
  });

  test('🔒 কাজ ব্যর্থ হলেও স্লট ফেরত — গেট ধীরে ধীরে বন্ধ হয় না', async () => {
    for (let i = 0; i < 10; i++) await guard.runExport(mkRes(), 'excel', 1, async () => { throw new Error('x'); }).catch(() => {});
    expect(guard.stats()).toEqual({ active: 0, waiting: 0 });
    const fn = jest.fn(async () => 1);
    await guard.runExport(mkRes(), 'excel', 1, fn);
    expect(fn).toHaveBeenCalled();
  });
});

describe('report.exports — আউটপুট ও আচরণ', () => {
  let ExcelJS;
  const exportsMod = () => { jest.resetModules(); ExcelJS = require('exceljs'); return require('../controllers/report.exports'); };   // একই রেজিস্ট্রি: নইলে দুই ExcelJS-ক্লাস মেলে না
  const sink = () => { const s = new PassThrough(); const chunks = []; s.setHeader = (k, v) => { s.h = { ...(s.h || {}), [k]: v }; }; s.status = jest.fn(() => s); s.json = jest.fn(() => s); s.send = (b) => { s.sent = b; s.emit('sent'); }; s.on('data', (c) => chunks.push(c)); s.bytes = () => Buffer.concat(chunks); return s; };
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ date: '2026-12-01', invoice_number: 'INV-' + i, worker_name: 'W' + i, shop_name: 'S' + i, route_name: 'R', total_amount: 100 + i, net_amount: 90 + i, payment_method: 'cash', otp_verified: i % 2 === 0 }));

  test('Excel (স্ট্রিমিং): বৈধ xlsx, হেডার ও সব সারি ঠিক, সঠিক Content-Type', async () => {
    const ex = exportsMod(); const res = sink();
    const done = new Promise((r) => res.on('end', r));
    await ex.exportSalesExcel(res, mk(650), '2026-12-01', '2026-12-31'); await done;
    expect(res.h['Content-Type']).toMatch(/spreadsheetml\.sheet/);
    expect(res.h['Content-Disposition']).toContain('sales_2026-12-01_2026-12-31.xlsx');
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(res.bytes());
    const ws = wb.worksheets[0];
    expect(ws.rowCount).toBe(3 + 650);
    expect(ws.getCell('A3').value).toBe('তারিখ');
    expect(ws.getCell('B4').value).toBe('INV-0');
    expect(ws.getCell('B653').value).toBe('INV-649');
    expect(ws.getCell('I4').value).toBe('✅'); expect(ws.getCell('I5').value).toBe('❌');
  });

  test('Excel: ০টা সারিতেও বৈধ ফাইল (শুধু শিরোনাম+হেডার)', async () => {
    const ex = exportsMod(); const res = sink(); const done = new Promise((r) => res.on('end', r));
    await ex.exportSalesExcel(res, [], 'a', 'b'); await done;
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(res.bytes());
    expect(wb.worksheets[0].rowCount).toBe(3);
  });

  test('PDF: বৈধ PDF, পৃষ্ঠা-সংখ্যা পুরনো কোডের সমান, আর লুপ event-loop-কে ছাড়ে', async () => {
    // পুরনো কোডের কপি থাকলে তবেই তুলনা (CI-তে ঐ /tmp ফাইল থাকে না)
    const fs = require('fs'); const LEGACY = '/tmp/report.exports.legacy.fixed.js';
    const legacy = fs.existsSync(LEGACY)
      ? (() => { const m = { exports: {} }; new Function('module', 'exports', 'require', fs.readFileSync(LEGACY, 'utf8'))(m, m.exports, require); return m.exports; })()
      : null;
    const ex = exportsMod(); const data = mk(1500);

    const run = (fn) => new Promise((resolve) => { const r = sink(); r.on('sent', () => resolve(r.sent)); fn(r); });
    const oldPdf = legacy && await run((r) => legacy.exportSalesPDF(r, data, 'a', 'b'));
    const spy = jest.spyOn(global, 'setImmediate');
    const newPdf = await run((r) => ex.exportSalesPDF(r, data, 'a', 'b'));
    const yields = spy.mock.calls.length; spy.mockRestore();

    const pages = (b) => (b.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
    expect(newPdf.slice(0, 5).toString()).toBe('%PDF-');
    if (oldPdf) expect(pages(newPdf)).toBe(pages(oldPdf));
    expect(pages(newPdf)).toBeGreaterThan(20);
    expect(yields).toBeGreaterThanOrEqual(Math.floor(1500 / 200) - 1);     // ~৭টা yield
  });


  test('🔒 বাংলা ফন্ট: PDF-এ HindSiliguri এমবেড হয় (Helvetica-তে বাংলা অপাঠ্য গারবেজ হতো), আর ডেটায় বাংলা থাকলেও বৈধ PDF', async () => {
    const ex = exportsMod();
    const data = [{ date: '2026-12-01', invoice_number: 'INV-1', worker_name: 'আব্দুর রহিম', shop_name: 'শ্রীকৃষ্ণ স্টোর',
                    total_amount: 100, net_amount: 90, payment_method: 'cash', otp_verified: true }];
    const pdf = await new Promise((resolve) => { const r = sink(); r.on('sent', () => resolve(r.sent)); ex.exportSalesPDF(r, data, 'a', 'b'); });
    const raw = pdf.toString('latin1');
    expect(raw.startsWith('%PDF-')).toBe(true);
    expect(raw).toMatch(/\/FontName \/[A-Z]{6}\+HindSiliguri/);     // বাংলা ফন্ট এমবেড (subset) হয়েছে
    expect(raw).toMatch(/HindSiliguri-Bold/);                         // শিরোনাম/হেডারের বোল্ড ফন্টও
    expect(raw).not.toMatch(/\/BaseFont \/Helvetica/);               // কোনো লেখা Helvetica-য় নয়
  });

  test('সীমার বেশি সারিতে 413 (আসল গার্ডেড ফাংশন)', async () => {
    process.env.EXPORT_MAX_ROWS_PDF = '50';
    const ex = exportsMod(); const res = sink();
    await ex.exportSalesPDF(res, mk(51), 'a', 'b');
    expect(res.status).toHaveBeenCalledWith(413);
    delete process.env.EXPORT_MAX_ROWS_PDF;
  });

  describe('streaming Excel (উপস্থিতি/কমিশন/বকেয়া/ব্যাচ) — চেহারা অপরিবর্তিত', () => {
    const run = async (fn, ...args) => {
      const ex = exportsMod(); const res = sink(); const done = new Promise((r) => res.on('end', r));
      await ex.__impl[fn](res, ...args); await done;
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load(res.bytes());
      return { ws: wb.worksheets[0], res };
    };
    const fillOf = (cell) => cell.fill && cell.fill.fgColor && cell.fill.fgColor.argb;

    test('বকেয়া: "মোট বকেয়া" সারি ২-এ, হেডার সারি ৪-এ, ≥৮০% হলে শুধু বকেয়া-ঘর লাল', async () => {
      const rows = [{ shop_name: 'ক', owner_name: 'খ', route_name: 'গ', sms_phone: null, whatsapp: '018', credit_limit: 100, current_credit: 90, usage_pct: '90.0' },
                    { shop_name: 'ঘ', owner_name: 'ঙ', route_name: null, sms_phone: '017', whatsapp: null, credit_limit: 100, current_credit: 10, usage_pct: '10.0' }];
      const { ws, res } = await run('exportCreditExcel', rows, 100);
      expect(res.h['Content-Disposition']).toContain('credit_report.xlsx');
      expect(String(ws.getCell('A2').value)).toMatch(/^মোট বকেয়া: ৳/);
      expect(ws.getCell('A4').value).toBe('দোকান');
      expect(fillOf(ws.getCell('A4'))).toBe('FFB45309');
      expect(ws.getCell('D5').value).toBe('018');                      // sms_phone নেই → whatsapp
      expect(fillOf(ws.getCell('F5'))).toBe('FFFECACA');               // ৯০% → লাল
      expect(fillOf(ws.getCell('A5'))).toBeFalsy();                    // অন্য ঘর রঙিন নয়
      expect(fillOf(ws.getCell('F6'))).toBeFalsy();                    // ১০% → লাল নয়
      expect(ws.getCell('G5').value).toBe('90.0%');
    });

    test('ব্যাচ: মেয়াদোত্তীর্ণ → লাল সারি, ≤৩০ দিন → হলুদ সারি, নইলে সাদা; শেষে বোল্ড মোট-মূল্য', async () => {
      const mk = (days, v) => ({ product_name: 'প', sku: 'S', batch_number: 'B', status: 'active', supplier_name: null, po_number: null, quantity: 1, unit: 'pcs', manufacture_date: null, expiry_date: null, stock_value: v, received_at: null, days_to_expiry: days });
      const { ws } = await run('exportBatchesExcel', [mk(-5, 100), mk(10, 200), mk(90, 300), mk(null, 400)], 'all');
      expect(ws.getCell('A1').value).toMatch(/সব ব্যাচ/);
      expect(ws.getCell('A3').value).toBe('পণ্য');
      expect(fillOf(ws.getCell('A4'))).toBe('FFFECACA'); expect(fillOf(ws.getCell('L4'))).toBe('FFFECACA');   // পুরো সারি
      expect(fillOf(ws.getCell('A5'))).toBe('FFFEF3C7');
      expect(fillOf(ws.getCell('A6'))).toBeFalsy();
      expect(fillOf(ws.getCell('A7'))).toBeFalsy();                    // মেয়াদ নেই → রঙ নেই
      expect(ws.getCell('D4').value).toBe('সক্রিয়');
      expect(ws.getCell('E4').value).toBe('—');
      // ফুটার: ফাঁকা সারি, তারপর মোট
      const last = ws.getRow(ws.rowCount);
      expect(last.getCell(10).value).toBe('মোট স্টক মূল্য (৳):');
      expect(last.getCell(11).value).toBe('1000.00');
      expect(last.font.bold).toBe(true);
      expect(ws.getRow(ws.rowCount - 1).getCell(1).value).toBeFalsy();
    });

    test('উপস্থিতি ও কমিশন: শিরোনাম, হেডার-রং, ডেটা-সারি, ফাইলের নাম', async () => {
      const a = await run('exportAttendanceExcel', [{ name_bn: 'রহিম', employee_code: 'E1', present: 20, late: 2, absent: 1, leave: 0, total_late_min: 30, total_deduction: 150 }], 2026, 12);
      expect(a.res.h['Content-Disposition']).toContain('attendance_2026_12.xlsx');
      expect(a.ws.getCell('A1').value).toBe('ZovoriX — হাজিরা রিপোর্ট (2026-12)');
      expect(fillOf(a.ws.getCell('A3'))).toBe('FF065F46');
      expect([1, 2, 3, 8].map((c) => a.ws.getRow(4).getCell(c).value)).toEqual(['রহিম', 'E1', 20, 150]);
      const c = await run('exportCommissionExcel', [{ name_bn: 'করিম', employee_code: 'E2', basic_salary: 15000, total_sales: 1, commission: 2, bonus: 3, outstanding_dues: 4, net_payable: 5 }], 2026, 2);
      expect(c.res.h['Content-Disposition']).toContain('commission_2026_2.xlsx');
      expect(c.ws.getCell('A1').value).toBe('ZovoriX — কমিশন রিপোর্ট (2026-02)');
      expect(fillOf(c.ws.getCell('A3'))).toBe('FF7C3AED');
      expect(c.ws.getRow(4).getCell(8).value).toBe(5);
    });

    test('সব চারটা: ০ সারিতেও বৈধ ফাইল', async () => {
      for (const [fn, args] of [['exportAttendanceExcel', [[], 2026, 1]], ['exportCommissionExcel', [[], 2026, 1]], ['exportCreditExcel', [[], 0]], ['exportBatchesExcel', [[], 'all']]]) {
        const { ws } = await run(fn, ...args);
        expect(ws.rowCount).toBeGreaterThanOrEqual(3);
      }
    });

    test('গার্ড এখনো সব চারটাকে ঘিরে আছে (সীমা ছাড়ালে 413)', async () => {
      process.env.EXPORT_MAX_ROWS_EXCEL = '3';
      const ex = exportsMod();
      for (const [fn, args] of [['exportAttendanceExcel', [2026, 1]], ['exportCommissionExcel', [2026, 1]], ['exportCreditExcel', [0]], ['exportBatchesExcel', ['all']]]) {
        const res = sink();
        await ex[fn](res, Array.from({ length: 4 }, () => ({})), ...args);
        expect(res.status).toHaveBeenCalledWith(413);
      }
      delete process.env.EXPORT_MAX_ROWS_EXCEL;
    });
  });
});
