// Run: node tests/e2e_multi_service_invoice.js   (npm i jspdf, or JSPDF=<path to jspdf.umd.min.js>)
//
// Two services on one visit, each with its own stylist, on ONE invoice and ONE
// token. The thing being protected is the rolled-up shape: invoice_items is
// additive detail, and invoices / queue must still carry exactly what every
// existing reader expects, because mw-sync-minicuts turns one DONE queue row
// into one mw_transactions row and all of Zen's analytics rest on that.
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('playwright-core')); }
const fs = require('fs'); const path = require('path');
// jspdf is stubbed into the page from disk: JSPDF=<path>, else from node_modules (npm i jspdf).
function jspdfFile() { if (process.env.JSPDF) return process.env.JSPDF;
  try { return require.resolve('jspdf/dist/jspdf.umd.min.js'); }
  catch (e) { throw new Error('jspdf not found: set JSPDF=<path to jspdf.umd.min.js> or run `npm install jspdf`'); } }
const ROOT = path.resolve(__dirname, '..');
const today = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();

const DB = {
  customers: [{ id: 'c1', name: 'Layla', mobile: '971501112233', gender: 'girl', dob: '2018-04-02', location: 'Mirdif', heard_via: 'Google', stamps: 1, redemptions: 0, game_points: 0, tc_accepted: true }],
  // already called to the chair, which is what checkout requires
  queue: [{ id: 'q1', customer_id: 'c1', customer_name: 'Layla', mobile: '971501112233', service: 'Haircut', token_number: 4, checkin_date: today, checkin_time: new Date().toISOString(), called_at: new Date().toISOString(), status: 'called', stylist: 'Lester', stylist2: 'George', is_guest: false }],
  invoices: [], invoice_items: [], appointments: [], visits: [],
  staff_config: [{ key: 'co_settings', value: JSON.stringify({ bname: 'MiNiCUTS FZCO', trn: '100123456700003', taxrate: 5, tax_incl: 'inclusive', prefix: 'MC' }) }],
  salon_services: [{ id: 's1', name: 'Haircut', gender: 'Boy', price: 50, duration: 30, status: 'active' }, { id: 's2', name: 'Styling', gender: 'Girl', price: 80, duration: 45, status: 'active' }],
  staff: [{ id: 'st1', name: 'Lester', role: 'Stylist', off_days: [] }, { id: 'st2', name: 'George', role: 'Stylist', off_days: [] }],
  staff_leaves: [], staff_roster: [],
};
const like = (val, pat) => new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i').test(String(val == null ? '' : val));
const filt = (rows, qs) => { qs.forEach((v, k) => { if (['select', 'order', 'limit', 'offset'].includes(k)) return; let m;
  if (k === 'or' && (m = /^\((.*)\)$/.exec(v))) { const conds = m[1].split(',').map(c => /^(\w+)\.ilike\.(.*)$/.exec(c)); if (conds.every(Boolean)) rows = rows.filter(r => conds.some(c => like(r[c[1]], decodeURIComponent(c[2])))); return; }
  if ((m = /^ilike\.(.*)$/.exec(v))) { rows = rows.filter(r => like(r[k], m[1])); return; }
  if (/^is\.null$/.test(v)) { rows = rows.filter(r => r[k] == null); return; }
  if ((m = /^eq\.(.*)$/.exec(v))) rows = rows.filter(r => String(r[k]) === m[1]);
  else if ((m = /^in\.\((.*)\)$/.exec(v))) rows = rows.filter(r => m[1].split(',').includes(String(r[k])));
  else if ((m = /^gte\.(.*)$/.exec(v))) rows = rows.filter(r => String(r[k]) >= m[1]);
  else if ((m = /^lte\.(.*)$/.exec(v))) rows = rows.filter(r => String(r[k]) <= m[1]); }); return rows; };

(async () => {
  const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox'] } : { args: ['--no-sandbox'] });
  const pg = await b.newPage({ viewport: { width: 1280, height: 950 } });
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  pg.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  let pdfBytes = 0, itemsTableMissing = false;

  await pg.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.endsWith('supabase.co')) {
      const j = (o, s) => route.fulfill({ status: s || 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
      if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      if (u.pathname.startsWith('/storage/')) { pdfBytes = route.request().postDataBuffer().length; return j({ Key: 'x' }); }
      if (u.pathname.startsWith('/functions/')) return j({ ok: true });
      const t = u.pathname.split('/rest/v1/')[1];
      // NOITEMS rehearses the salon running this build before sql/004 is applied
      if (process.env.NOITEMS && t && t.startsWith('invoice_items')) { itemsTableMissing = true; return j({ message: 'relation "public.invoice_items" does not exist' }, 404); }
      const rows = DB[t] || (DB[t] = []);
      if (m === 'GET') { let r = filt(rows, u.searchParams); const o = u.searchParams.get('order'); if (o) { const [f, d] = o.split(',')[0].split('.'); r = [...r].sort((a, c) => (a[f] > c[f] ? 1 : -1) * (d === 'desc' ? -1 : 1)); } const l = +u.searchParams.get('limit'); return j(l ? r.slice(0, l) : r); }
      const body = JSON.parse(route.request().postData() || '{}');
      if (m === 'POST') { const arr = [].concat(body).map(x => Object.assign({ id: 'id' + Math.random().toString(16).slice(2, 8) }, x)); rows.push(...arr); return j(arr, 201); }
      if (m === 'PATCH') { const r = filt(rows, u.searchParams); r.forEach(x => Object.assign(x, body)); return j(r); }
      return j([]);
    }
    if (/cdnjs.*jspdf/.test(u.href)) return route.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(jspdfFile()) });
    if (u.protocol === 'file:' || u.hostname === 'local.test') return route.continue();
    return route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
  });

  let pass = 0, fail = 0;
  const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (c) pass++; else { fail++; process.exitCode = 1; } };
  const r2 = n => Math.round(n * 100) / 100;

  await pg.goto('file://' + ROOT + '/minicuts-staff.html'); await pg.waitForTimeout(1000);
  await pg.evaluate(() => { showTab('t-queue'); loadQ(); }); await pg.waitForTimeout(900);

  const pick = name => pg.evaluate(n => { const i = MC.billing.services.findIndex(x => x.name.trim() === n); document.querySelector('#mcc-list [data-i="' + i + '"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); }, name);
  const typeSvc = async n => { await pg.fill('#mcc-svcname', ''); await pg.fill('#mcc-svcname', n); await pg.waitForSelector('#mcc-list [data-i]'); };

  // ───────── add two services, one per stylist ─────────
  await pg.click('#qr-q1 .btn-g'); await pg.waitForSelector('#mcc-issue');
  ok(await pg.locator('#mcc-add').count() === 1, 'checkout offers "+ Add another service"');
  ok(await pg.locator('#mcc-sty').count() === 1, 'checkout offers a stylist per service');
  ok(await pg.inputValue('#mcc-sty') === 'Lester', "the first line defaults to the visit's stylist");

  await typeSvc('Haircut'); await pick('Haircut');
  ok(await pg.inputValue('#mcc-price') === '50', 'first line priced from the list');
  await pg.click('#mcc-add'); await pg.waitForTimeout(300);
  ok(await pg.isVisible('#mcc-lines'), 'the added line is shown');
  ok(/Haircut/.test(await pg.innerText('#mcc-lines')) && /Lester/.test(await pg.innerText('#mcc-lines')), 'the added line names the service and its stylist');
  ok(await pg.inputValue('#mcc-svcname') === '' && await pg.inputValue('#mcc-price') === '', 'the picker is cleared for the next service');
  ok(await pg.inputValue('#mcc-sty') === 'George', "the next line defaults to the visit's other stylist");

  await typeSvc('Styling'); await pick('Styling');
  ok(await pg.inputValue('#mcc-price') === '80', 'second line priced from the list');
  const sum = await pg.innerText('#mcc-sum');
  ok(/130\.00/.test(sum), 'the summary adds the two services up to 130.00');
  ok(/2 services/.test(sum), 'the summary says how many services');

  await pg.click('.mc-chip[data-p="10"]'); await pg.click('.mc-pay[data-v="Cash"]');
  await pg.click('#mcc-issue'); await pg.waitForSelector('#mci-close', { timeout: 10000 });

  // ───────── one invoice, rolled up ─────────
  ok(DB.invoices.length === 1, 'exactly ONE invoice for the visit');
  const inv = DB.invoices[0];
  ok(inv.service === 'Haircut + Styling', 'invoices.service is a summary of both (' + inv.service + ')');
  ok(inv.list_price === 130, 'invoices.list_price is the sum (' + inv.list_price + ')');
  ok(inv.discount_pct === 10 && inv.discount_amount === 13, 'discount applied to the subtotal: 10% of 130 = 13');
  ok(inv.payable_amount === 117, 'payable 117');
  ok(inv.base_amount === 111.43 && inv.tax_amount === 5.57, 'VAT split of 117 inclusive ' + JSON.stringify([inv.base_amount, inv.tax_amount]));
  ok(r2(inv.base_amount + inv.tax_amount) === inv.payable_amount, 'base + tax = payable, no rounding loss');
  ok(inv.stylist === 'Lester' && inv.stylist2 === 'George', 'both stylists on the invoice, from the lines ' + JSON.stringify([inv.stylist, inv.stylist2]));

  // ───────── before sql/004: the invoice must still be issued ─────────
  if (process.env.NOITEMS) {
    ok(itemsTableMissing, 'the app did try to write line items');
    ok(DB.invoices.length === 1 && inv.payable_amount === 117, 'the invoice is issued anyway — a missing invoice_items table never loses the sale');
    ok(inv.service === 'Haircut + Styling', 'both services are still recorded in invoices.service');
    ok(Number(DB.queue[0].service_value) === 117, 'the token still carries the full amount');
    ok(pdfBytes > 1000, 'the PDF is still built');
    const before0 = DB.customers[0].stamps;
    await pg.click('#mci-close'); await pg.waitForTimeout(1200);
    ok(DB.customers[0].stamps === before0 + 1, 'the visit still stamps exactly once');
    ok(errs.length === 0, 'no console or page errors ' + JSON.stringify(errs.slice(0, 3)));
    console.log('\n' + pass + ' passed, ' + fail + ' failed  (NOITEMS: pre-migration mode)');
    await b.close(); return;
  }

  // ───────── the line items ─────────
  const its = DB.invoice_items.filter(i => i.invoice_id === inv.id).sort((a, c) => a.line_no - c.line_no);
  ok(its.length === 2, 'two line items written (' + its.length + ')');
  ok(its[0].line_no === 1 && its[1].line_no === 2, 'lines numbered 1 and 2');
  ok(its[0].service === 'Haircut' && its[0].stylist === 'Lester', 'line 1 is the haircut, by Lester');
  ok(its[1].service === 'Styling' && its[1].stylist === 'George', 'line 2 is the styling, by George');
  ok(its[0].list_price === 50 && its[1].list_price === 80, 'each line keeps its own price');
  ok(its[0].discount_amount === 5 && its[1].discount_amount === 8, 'the 13 discount splits by value: 5 and 8 ' + JSON.stringify(its.map(i => i.discount_amount)));
  ok(its[0].line_total === 45 && its[1].line_total === 72, 'line totals 45 and 72');
  // the invariant the migration documents
  ok(r2(its.reduce((s, i) => s + i.line_total, 0)) === r2(inv.list_price - inv.discount_amount),
     'THE LINES ADD UP: sum(line_total) = list_price - discount_amount (' + its.reduce((s, i) => s + i.line_total, 0) + ')');

  // ───────── the token: still ONE visit ─────────
  const q = DB.queue[0];
  ok(DB.queue.length === 1, 'still exactly ONE queue row — Zen must not see two visits');
  ok(Number(q.service_value) === inv.payable_amount, 'queue.service_value is the TOTAL paid (' + q.service_value + ')');
  ok(Number(q.list_price) === 130, 'queue.list_price is the subtotal');
  ok(q.service === 'Haircut + Styling', 'queue.service carries the summary');
  ok(q.invoice_id === inv.id, 'token linked to the one invoice');
  ok(pdfBytes > 1000 && /invoices\/.*\.pdf$/.test(inv.pdf_url || ''), 'itemised PDF built and uploaded (' + pdfBytes + ' bytes)');

  // ───────── one stamp, not one per service ─────────
  const before = DB.customers[0].stamps;
  await pg.click('#mci-close'); await pg.waitForTimeout(1200);
  ok(DB.queue[0].status === 'done', 'visit closed as done');
  ok(DB.customers[0].stamps === before + 1, 'EXACTLY ONE STAMP for a two-service visit (' + before + ' -> ' + DB.customers[0].stamps + ')');
  ok((DB.visits || []).length === 1, 'one visits row, not one per service');
  ok(errs.length === 0, 'no console or page errors ' + JSON.stringify(errs.slice(0, 3)));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close();
})();
