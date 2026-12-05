// Run: node tests/e2e_chain_token_to_invoice.js   (npm i jspdf, or JSPDF=<path to jspdf.umd.min.js>)
//
// One continuous walk of the money path, on the real pages, against a mocked
// Supabase: kiosk token -> staff queue -> stylists -> clear -> checkout ->
// invoice -> PDF -> stamp -> visits -> sales + tax reports -> void -> re-issue.
//
// The point is not that each screen works (other suites cover that). It is that
// nothing is DROPPED between screens, and that nothing is DESTROYED: every
// request is recorded, so a DELETE, or a PATCH that blanks a field, is visible.
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('playwright-core')); }
const fs = require('fs'); const path = require('path');
// jspdf is stubbed into the page from disk: JSPDF=<path>, else from node_modules (npm i jspdf).
function jspdfFile() { if (process.env.JSPDF) return process.env.JSPDF;
  try { return require.resolve('jspdf/dist/jspdf.umd.min.js'); }
  catch (e) { throw new Error('jspdf not found: set JSPDF=<path to jspdf.umd.min.js> or run `npm install jspdf`'); } }
const ROOT = path.resolve(__dirname, '..');
const today = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();

// A fully registered child, so the kiosk issues a token with no extra questions.
const DB = {
  customers: [{ id: 'c1', name: 'Omar', mobile: '971507654321', parent: 'Sara', gender: 'boy', dob: '2019-01-01', location: 'Mirdif', heard_via: 'Google', stamps: 2, redemptions: 0, game_points: 0, tc_accepted: true }],
  queue: [], invoices: [], appointments: [], visits: [],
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

const calls = [];                       // every write, for the data-loss checks
const blanked = [];                     // PATCHes that set a field to null/0
let CURRENT_STEP = 'start';

(async () => {
  const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox'] } : { args: ['--no-sandbox'] });
  const pg = await b.newPage({ viewport: { width: 1280, height: 950 } });
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  pg.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  let pdfBytes = 0, waCall = null;

  await pg.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.endsWith('supabase.co')) {
      const j = (o, s) => route.fulfill({ status: s || 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
      if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      if (u.pathname.startsWith('/storage/')) { pdfBytes = route.request().postDataBuffer().length; return j({ Key: 'x' }); }
      if (u.pathname.startsWith('/functions/')) { try { waCall = JSON.parse(route.request().postData()); } catch { /* no body */ } return j({ ok: true }); }
      const t = u.pathname.split('/rest/v1/')[1];
      const rows = DB[t] || (DB[t] = []);
      if (m === 'GET') { let r = filt(rows, u.searchParams); const o = u.searchParams.get('order'); if (o) { const [f, d] = o.split(',')[0].split('.'); r = [...r].sort((a, c) => (a[f] > c[f] ? 1 : -1) * (d === 'desc' ? -1 : 1)); } const l = +u.searchParams.get('limit'); return j(l ? r.slice(0, l) : r); }
      const body = JSON.parse(route.request().postData() || '{}');
      calls.push({ m, t, body });
      if (m === 'DELETE') { return j([]); }          // recorded, never applied
      if (m === 'POST') { const arr = [].concat(body).map(x => Object.assign({ id: 'id' + Math.random().toString(16).slice(2, 8) }, x));
        if (t === 'invoices' && arr.some(x => DB.invoices.some(i => i.fy === x.fy && i.seq === x.seq))) return j({ code: '23505', message: 'duplicate key' }, 409);
        rows.push(...arr); return j(arr, 201); }
      if (m === 'PATCH') { const r = filt(rows, u.searchParams);
        Object.entries(body).forEach(([k, v]) => { if (v === null || v === 0) blanked.push({ t, k, v, n: r.length, step: CURRENT_STEP }); });
        r.forEach(x => Object.assign(x, body)); return j(r); }
      return j([]);
    }
    if (/cdnjs.*jspdf/.test(u.href)) return route.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(jspdfFile()) });
    if (u.protocol === 'file:' || u.hostname === 'local.test') return route.continue();
    return route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
  });

  let pass = 0, fail = 0;
  const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (c) pass++; else { fail++; process.exitCode = 1; } };
  const step = n => { CURRENT_STEP = n; console.log('\n--- ' + n + ' ---'); };

  // ───────── 1. kiosk: the token ─────────
  step('1. Kiosk: parent checks the child in');
  await pg.goto('file://' + ROOT + '/minicuts-checkin.html'); await pg.waitForTimeout(600);
  await pg.selectOption('#lu-pfx', '050'); await pg.fill('#lu-num', '7654321');
  await pg.waitForSelector('#lu-btn', { state: 'visible' }); await pg.waitForTimeout(400);
  await pg.click('#lu-btn'); await pg.waitForTimeout(1000);

  ok(DB.queue.length === 1, 'a token row was created (' + DB.queue.length + ')');
  const q = DB.queue[0];
  ok(q.customer_id === 'c1', 'token carries the customer id, not just a name');
  ok(q.customer_name === 'Omar' && q.mobile === '971507654321', 'token carries name and mobile');
  ok(Number(q.token_number) > 0, 'a token number was issued (' + q.token_number + ')');
  ok(q.checkin_date === today, 'token dated today');
  ok(q.status === 'waiting', 'token starts as waiting (' + q.status + ')');
  ok(q.is_guest === false, 'a registered child is not marked a guest');
  ok(!!q.service, 'token carries a provisional service (' + q.service + ')');
  ok(q.service_value == null || Number(q.service_value) === 0, 'no money on the token yet');
  const stampsAtToken = DB.customers[0].stamps;
  ok(stampsAtToken === 2, 'stamps untouched by check-in (' + stampsAtToken + ')');

  // ───────── 2. staff app sees it ─────────
  step('2. Staff app: the token appears in the queue');
  await pg.goto('file://' + ROOT + '/minicuts-staff.html'); await pg.waitForTimeout(1000);
  await pg.evaluate(() => { showTab('t-queue'); loadQ(); }); await pg.waitForTimeout(900);
  ok(await pg.locator('#qr-' + q.id).count() === 1, 'the token is rendered in the queue');
  const rowTxt = await pg.innerText('#qr-' + q.id);
  ok(/Omar/.test(rowTxt), 'the row shows the child');

  // ───────── 3. two stylists ─────────
  step('3. Two stylists assigned');
  await pg.evaluate(id => updF(id, 'stylist', 'Lester'), q.id); await pg.waitForTimeout(500);
  await pg.evaluate(id => updF(id, 'stylist2', 'George'), q.id); await pg.waitForTimeout(500);
  const q3 = DB.queue[0];
  ok(q3.stylist === 'Lester' && q3.stylist2 === 'George', 'both stylists saved on the token ' + JSON.stringify([q3.stylist, q3.stylist2]));

  // ───────── 3b. clear the customer ─────────
  step('3b. Clear: the customer is called to the chair');
  ok(await pg.getAttribute('#qr-' + q.id + ' .btn-g', 'disabled') !== null,
     'checkout is BLOCKED while the customer is only waiting ("Call the customer first")');
  await pg.click('#qr-' + q.id + ' button:has-text("Call")'); await pg.waitForTimeout(900);
  const q3b = DB.queue[0];
  ok(q3b.status === 'called', 'the token moved to called (' + q3b.status + ')');
  ok(!!q3b.called_at, 'called_at was recorded');
  ok(q3b.stylist === 'Lester' && q3b.stylist2 === 'George', 'calling did not clear the stylists');

  // ───────── 3c. a staff remark ─────────
  // markDone() reads the remark out of the row's first text input and PATCHes it,
  // so a remark is the field most exposed to a UI change. Pin it down.
  step('3c. Staff types a remark on the token');
  await pg.fill('#qr-' + q.id + ' input[type="text"]', 'bring booster seat');
  await pg.locator('#qr-' + q.id + ' input[type="text"]').blur(); await pg.waitForTimeout(700);
  ok(DB.queue[0].remark === 'bring booster seat', 'remark saved on blur (' + DB.queue[0].remark + ')');

  // ───────── 4. checkout ─────────
  step('4. Checkout: service from the price list, 10% off, AED 5 tip, Cash');
  await pg.evaluate(() => { showTab('t-queue'); loadQ(); }); await pg.waitForTimeout(900);
  ok(await pg.getAttribute('#aed-' + q.id, 'type') === 'hidden', 'the amount cannot be typed into the grid');
  ok(await pg.getAttribute('#qr-' + q.id + ' .btn-g', 'disabled') === null, 'checkout is now allowed');
  await pg.click('#qr-' + q.id + ' .btn-g'); await pg.waitForSelector('#mcc-issue');
  await pg.fill('#mcc-svcname', 'Haircut'); await pg.waitForSelector('#mcc-list [data-i]');
  await pg.evaluate(() => { const i = MC.billing.services.findIndex(x => x.name.trim() === 'Haircut'); document.querySelector('#mcc-list [data-i="' + i + '"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
  ok(await pg.inputValue('#mcc-price') === '50', 'price comes from the price list, not typed');
  await pg.click('.mc-chip[data-p="10"]'); await pg.click('.mc-pay[data-v="Cash"]'); await pg.fill('#mcc-tip', '5');
  const invCountBefore = DB.invoices.length;
  await pg.click('#mcc-issue'); await pg.waitForSelector('#mci-close', { timeout: 10000 });

  // ───────── 5. the invoice ─────────
  step('5. The invoice');
  ok(DB.invoices.length === invCountBefore + 1, 'exactly one invoice was created');
  const inv = DB.invoices[DB.invoices.length - 1];
  ok(inv.invoice_number === 'MC/' + new Date().getFullYear() + '/00001', 'invoice number ' + inv.invoice_number);
  ok(inv.list_price === 50, 'list price 50');
  ok(inv.discount_pct === 10 && inv.discount_amount === 5, 'discount 10% = 5');
  ok(inv.payable_amount === 45, 'payable 45');
  ok(inv.base_amount === 42.86 && inv.tax_amount === 2.14, 'VAT split of 45 inclusive: 42.86 + 2.14 ' + JSON.stringify([inv.base_amount, inv.tax_amount]));
  ok(Math.abs((inv.base_amount + inv.tax_amount) - inv.payable_amount) < 0.011, 'base + tax = payable (no rounding loss)');
  ok(inv.tip === 5 && inv.total_amount === 50, 'tip 5, total to collect 50');
  ok(inv.payment_type === 'Cash', 'payment type kept');
  ok(inv.status === 'paid', 'issued as paid');
  // the hop that matters: nothing lost from token -> invoice
  ok(inv.queue_id === q.id, 'invoice points back at the token');
  ok(inv.customer_id === 'c1', 'invoice carries the customer id');
  ok(inv.customer_name === 'Omar' && inv.mobile === '971507654321', 'invoice carries name and mobile');
  ok(inv.stylist === 'Lester' && inv.stylist2 === 'George', 'BOTH stylists carried onto the invoice ' + JSON.stringify([inv.stylist, inv.stylist2]));
  ok(inv.service === 'Haircut', 'invoice service is the price-list service (' + inv.service + ')');
  ok(inv.checkin_date === today, 'invoice dated to the visit');
  ok(!!inv.fy && Number(inv.seq) === 1, 'financial year and sequence set ' + JSON.stringify([inv.fy, inv.seq]));
  ok(!!inv.tax_id && !!inv.seller, 'seller details and TRN stamped onto the invoice');
  ok(pdfBytes > 1000 && /invoices\/.*\.pdf$/.test(inv.pdf_url || ''), 'PDF built and uploaded (' + pdfBytes + ' bytes)');

  // ───────── 6. the token after checkout ─────────
  step('6. The token after checkout');
  const q6 = DB.queue[0];
  ok(q6.invoice_id === inv.id, 'token linked to the invoice');
  ok(q6.invoice_number === inv.invoice_number, 'token carries the invoice number');
  ok(Number(q6.service_value) === inv.payable_amount, 'queue.service_value === invoice.payable_amount (' + q6.service_value + ')');
  ok(Number(q6.list_price) === inv.list_price, 'queue.list_price === invoice.list_price');
  ok(Number(q6.discount_pct) === inv.discount_pct, 'queue.discount_pct === invoice.discount_pct');
  ok(q6.service === inv.service, 'queue.service === invoice.service (checkout overwrites the kiosk guess)');
  ok(q6.stylist === inv.stylist && q6.stylist2 === inv.stylist2, 'stylists agree on both rows');
  ok(Number(q6.tip) === inv.tip, 'tip agrees on both rows');

  // ───────── 7. stamping ─────────
  step('7. Stamp the visit');
  ok(DB.queue[0].status !== 'done', 'not stamped until the invoice screen is confirmed (' + DB.queue[0].status + ')');
  await pg.click('#mci-close'); await pg.waitForTimeout(1200);
  const q7 = DB.queue[0];
  ok(q7.status === 'done', 'visit closed as done');
  ok(Number(q7.service_value) === 45 && q7.payment_type === 'Cash', 'money survived the stamp ' + JSON.stringify([q7.service_value, q7.payment_type]));
  ok(DB.customers[0].stamps === stampsAtToken + 1, 'exactly one stamp added (' + stampsAtToken + ' -> ' + DB.customers[0].stamps + ')');
  ok(q7.remark === 'bring booster seat', 'THE STAFF REMARK SURVIVED CHECKOUT AND STAMPING (' + q7.remark + ')');
  const v = (DB.visits || []).find(x => Number(x.service_value) === 45);
  ok(!!v, 'a visits row was written');
  if (v) { ok(v.customer_id === 'c1', 'visits row carries the customer');
    ok(v.stylist === 'Lester' && v.stylist2 === 'George', 'visits row carries both stylists');
    ok(Number(v.tip) === 5, 'visits row carries the tip'); }

  // ───────── 8. reports ─────────
  step('8. Sales and tax reports');
  // Stamping raises the WhatsApp receipt prompt over the page.
  const overlays = await pg.evaluate(() => [...document.querySelectorAll('div')]
    .filter(d => /position:\s*fixed/.test(d.getAttribute('style') || '') && /inset:\s*0/.test(d.getAttribute('style') || '')).length);
  ok(overlays > 0, 'stamping raises the WhatsApp receipt prompt (' + overlays + ' overlay)');
  await pg.evaluate(() => [...document.querySelectorAll('div')]
    .filter(d => /position:\s*fixed/.test(d.getAttribute('style') || '') && /inset:\s*0/.test(d.getAttribute('style') || ''))
    .forEach(d => d.remove()));
  await pg.evaluate(() => document.querySelectorAll('.mc-ov').forEach(o => o.remove()));
  await pg.waitForTimeout(300);
  await pg.evaluate(() => { showTab('t-reports'); MC.reports.init(); });
  await pg.fill('#mr-pin', '8065'); await pg.click('#mr-go'); await pg.waitForTimeout(1200);
  const sales = (await pg.innerText('#mr-out')).replace(/\s+/g, ' ');
  ok(/Total/.test(sales), 'sales report renders');
  ok(/50\.00/.test(sales) && /45\.00|42\.86/.test(sales), 'sales report shows the list price and the net/total');
  await pg.click('[data-t="tax"]'); await pg.waitForTimeout(900);
  const tax = (await pg.innerText('#mr-out')).replace(/\s+/g, ' ');
  ok(new RegExp(inv.invoice_number.replace(/\//g, '\\/')).test(tax), 'tax register lists the invoice');
  ok(/42\.86/.test(tax) && /2\.14/.test(tax), 'tax register shows taxable value and VAT');
  ok(/100123456700003/.test(tax), 'tax register shows the TRN');

  // ───────── 9. void: a correction must not destroy the record ─────────
  step('9. Void and re-issue');
  await pg.evaluate(() => { showTab('t-history'); histSetDate(today()); }); await pg.evaluate(() => loadHist()); await pg.waitForTimeout(900);
  const invRowsBefore = DB.invoices.length;
  await pg.locator('text=✕ Void').first().click(); await pg.waitForSelector('#mcv-yes'); await pg.click('#mcv-yes'); await pg.waitForTimeout(900);
  ok(DB.invoices.length === invRowsBefore, 'voiding DELETED NOTHING — the invoice row is still there');
  ok(DB.invoices[0].status === 'void', 'the invoice is marked void, not removed');
  ok(!!DB.invoices[0].invoice_number, 'the voided invoice keeps its number (numbers are never reused)');
  ok(!DB.queue[0].invoice_id, 'the visit is released for re-checkout');
  await pg.locator('text=💳 Checkout').first().click(); await pg.waitForSelector('#mcc-issue');
  await pg.fill('#mcc-svcname', 'Haircut'); await pg.waitForSelector('#mcc-list [data-i]');
  await pg.evaluate(() => { const i = MC.billing.services.findIndex(x => x.name.trim() === 'Haircut'); document.querySelector('#mcc-list [data-i="' + i + '"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
  await pg.click('.mc-pay[data-v="Credit"]'); await pg.click('#mcc-issue'); await pg.waitForSelector('#mci-close', { timeout: 10000 });
  const inv2 = DB.invoices[DB.invoices.length - 1];
  ok(DB.invoices.length === invRowsBefore + 1, 'the re-issue added a new invoice rather than overwriting');
  ok(inv2.invoice_number.endsWith('/00002'), 'new number after void: ' + inv2.invoice_number);
  ok(DB.invoices[0].invoice_number !== inv2.invoice_number, 'the voided number was not reused');
  await pg.click('#mci-close'); await pg.waitForTimeout(900);

  // ───────── 10. data-loss sweep ─────────
  step('10. Data-loss sweep across the whole run');
  const deletes = calls.filter(c => c.m === 'DELETE');
  ok(deletes.length === 0, 'no DELETE was issued anywhere in the chain (' + deletes.length + ')');
  ok(DB.customers.length === 1, 'the customer row was never duplicated or removed');
  ok(DB.queue.length === 1, 'the token was never duplicated (' + DB.queue.length + ')');
  ok(DB.customers[0].stamps >= stampsAtToken, 'stamps never went backwards');
  ok(DB.customers[0].dob === '2019-01-01' && DB.customers[0].location === 'Mirdif' && DB.customers[0].heard_via === 'Google' && DB.customers[0].parent === 'Sara',
     'the registration details were never blanked by the money path');
  // The only legitimate blanking is the void releasing the visit's money fields.
  // `remark` is listed because markDone() rewrites it from the DOM on every stamp;
  // that it is rewritten to the SAME value is asserted in step 7, which is the
  // guarantee that matters. If that step ever fails, a remark is being lost.
  const allowed = { queue: ['invoice_id', 'invoice_number', 'service_value', 'tip', 'discount_pct', 'list_price', 'remark'] };
  const badBlank = blanked.filter(x => !(allowed[x.t] || []).includes(x.k));
  ok(badBlank.length === 0, 'no field outside the queue money fields was ever blanked ' + JSON.stringify(badBlank.slice(0, 4)));
  ok(errs.length === 0, 'no console or page errors ' + JSON.stringify(errs.slice(0, 3)));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close();
})();
