// Run: node tests/e2e_edit_lock.js — History "Edit": an invoiced visit keeps its amount (tip and payment can change); without an invoice everything can be corrected
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('playwright-core')); } const path = require('path'); const fs = require('fs'); const ROOT = path.resolve(__dirname, '..');
// jspdf is stubbed into the page from disk: JSPDF=<path>, else from node_modules (npm i jspdf).
function jspdfFile() { if (process.env.JSPDF) return process.env.JSPDF;
  try { return require.resolve('jspdf/dist/jspdf.umd.min.js'); }
  catch (e) { throw new Error('jspdf not found: set JSPDF=<path to jspdf.umd.min.js> or run `npm install jspdf`'); } }
(async () => {
  const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox'] } : { args: ['--no-sandbox'] }); const pg = await b.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.route('**/*', r => { const u = r.request().url(); if (/cdnjs.*jspdf/.test(u)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(jspdfFile()) }); return u.startsWith('file:') ? r.continue() : r.fulfill({ status: 200, contentType: 'text/plain', body: '' }); });
  const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
  await pg.goto('file://' + ROOT + '/minicuts-staff.html?demo=1'); await pg.waitForTimeout(1200);
  // make a legacy-style done record WITHOUT an invoice, with revenue, so the old code would have allowed editing
  await pg.evaluate(async () => { await MC.sb('queue', 'PATCH', { status: 'done', service_value: 60, tip: 5, payment_type: 'Cash', invoice_id: null }, 'id=eq.q2'); });
  await pg.evaluate(() => { _histData = [Object.assign({}, _qdata.find(x => x.id === 'q2'), { status: 'done', service_value: 60, tip: 5, payment_type: 'Cash', invoice_id: null })]; editHistRow('q2'); });
  await pg.waitForSelector('#eh-val');
  ok(!(await pg.$eval('#eh-val', e => e.disabled)) && !(await pg.$eval('#eh-tip', e => e.disabled)) && !(await pg.$eval('#eh-pmt', e => e.disabled)), 'without an invoice, amount, tip and payment can be corrected');
  await pg.fill('#eh-rem', 'note only'); await pg.evaluate(() => saveHistEdit('q2', document.querySelector('button[onclick^="saveHistEdit"]'))); await pg.waitForTimeout(600);
  const row = await pg.evaluate(() => JSON.parse(localStorage.getItem('mc_demo_db_v2')).queue.find(x => x.id === 'q2'));
  ok(row.remark === 'note only' && row.service_value === 60 && row.tip === 5 && row.payment_type === 'Cash', 'remark saved; revenue 60, tip 5, Cash unchanged');
  await pg.evaluate(() => { document.querySelectorAll('[style*=fixed]').forEach(x => x.remove()); _histData[0].invoice_id = 'inv-1'; _histData[0].invoice_number = 'MC/26/0001'; editHistRow('q2'); });
  await pg.waitForSelector('#eh-val');
  ok(await pg.$eval('#eh-val', e => e.disabled) && !(await pg.$eval('#eh-tip', e => e.disabled)) && !(await pg.$eval('#eh-pmt', e => e.disabled)), 'with an invoice: amount locked, tip and payment open');
  await pg.evaluate(() => { document.getElementById('eh-val').disabled = false; document.getElementById('eh-val').value = '999'; saveHistEdit('q2', document.querySelector('button[onclick^="saveHistEdit"]')); }); await pg.waitForTimeout(600);
  const row2 = await pg.evaluate(() => JSON.parse(localStorage.getItem('mc_demo_db_v2')).queue.find(x => x.id === 'q2'));
  ok(row2.service_value === 60, 'an invoiced amount is not saved even if the field is forced open');
  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs)); await b.close();
})();
