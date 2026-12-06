// Run: node tests/e2e_history_new_returning.js
//
// History: spot the new customers. On the real staff page, against a mocked
// Supabase, over a 30-day range holding one brand-new child who came three
// times, one long-standing regular, and one walk-in with no profile.
//
// What this pins down:
//   * the "🌟 1st visit" badge lands on the first visit only
//   * tapping the New customers tile shows exactly that many rows
//   * the Totals row under the table follows the filter
//   * the money pills ABOVE the table do NOT — they are the day's
//     reconciliation figures and must not move because someone tapped a tile
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('playwright-core')); }
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const back = n => { const d = new Date(); d.setDate(d.getDate() - n); return ymd(d); };
const today = ymd(new Date());
const isoBack = n => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(9, 0, 0, 0); return d.toISOString(); };

// Zayn registered 20 days ago and has been in three times since — new to us in
// this range. Lina registered last year. The guest has no profile at all.
const DB = {
  customers: [
    { id: 'c_new', name: 'Zayn', mobile: '971501111111', gender: 'boy', created_at: isoBack(20), location: 'Mirdif', heard_via: 'Instagram', stamps: 3 },
    { id: 'c_old', name: 'Lina', mobile: '971502222222', gender: 'girl', created_at: '2025-06-02T09:00:00.000Z', location: 'Al Barsha', heard_via: 'Google', stamps: 9 },
  ],
  queue: [
    { id: 'q1', customer_id: 'c_new', customer_name: 'Zayn', mobile: '971501111111', token_number: 3, checkin_date: back(20), checkin_time: '11:00:00', status: 'done', service: 'Haircut', service_value: 50, tip: 5, payment_type: 'Cash', is_guest: false, stylist: 'Lester' },
    { id: 'q2', customer_id: 'c_new', customer_name: 'Zayn', mobile: '971501111111', token_number: 5, checkin_date: back(12), checkin_time: '12:30:00', status: 'done', service: 'Haircut', service_value: 50, tip: 0, payment_type: 'Cash', is_guest: false, stylist: 'Lester' },
    { id: 'q3', customer_id: 'c_new', customer_name: 'Zayn', mobile: '971501111111', token_number: 2, checkin_date: back(3), checkin_time: '10:15:00', status: 'done', service: 'Haircut', service_value: 50, tip: 0, payment_type: 'Credit', is_guest: false, stylist: 'George' },
    { id: 'q4', customer_id: 'c_old', customer_name: 'Lina', mobile: '971502222222', token_number: 4, checkin_date: back(6), checkin_time: '16:00:00', status: 'done', service: 'Styling', service_value: 80, tip: 10, payment_type: 'Credit', is_guest: false, stylist: 'George' },
    { id: 'q5', customer_id: null, customer_name: 'Walk-in kid', mobile: 'GUEST7', token_number: 7, checkin_date: today, checkin_time: '13:00:00', status: 'done', service: 'Haircut', service_value: 40, tip: 0, payment_type: 'Cash', is_guest: true, heard_via: 'Ad Board', location: 'Mirdif' },
  ],
  invoices: [], visits: [], appointments: [], staff_leaves: [], staff_roster: [],
  staff: [{ id: 'st1', name: 'Lester', role: 'Stylist', off_days: [] }, { id: 'st2', name: 'George', role: 'Stylist', off_days: [] }],
  salon_services: [{ id: 's1', name: 'Haircut', gender: 'Boy', price: 50, duration: 30, status: 'active' }],
  staff_config: [{ key: 'co_settings', value: JSON.stringify({ bname: 'MiNiCUTS FZCO', taxrate: 5, tax_incl: 'inclusive', prefix: 'MC' }) }],
};

const filt = (rows, qs) => { qs.forEach((v, k) => { if (['select', 'order', 'limit', 'offset'].includes(k)) return; let m;
  if ((m = /^eq\.(.*)$/.exec(v))) rows = rows.filter(r => String(r[k]) === m[1]);
  else if ((m = /^in\.\((.*)\)$/.exec(v))) rows = rows.filter(r => m[1].split(',').includes(String(r[k])));
  else if ((m = /^gte\.(.*)$/.exec(v))) rows = rows.filter(r => String(r[k]) >= m[1]);
  else if ((m = /^lte\.(.*)$/.exec(v))) rows = rows.filter(r => String(r[k]) <= m[1]); }); return rows; };

(async () => {
  const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox'] } : { args: ['--no-sandbox'] });
  const pg = await b.newPage({ viewport: { width: 1340, height: 950 } });
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  pg.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  const writes = [];

  await pg.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.endsWith('supabase.co')) {
      const j = o => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
      if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      if (u.pathname.startsWith('/functions/') || u.pathname.startsWith('/storage/')) return j({ ok: true });
      const t = u.pathname.split('/rest/v1/')[1], rows = DB[t] || (DB[t] = []);
      if (m === 'GET') { let r = filt(rows, u.searchParams); const l = +u.searchParams.get('limit'); return j(l ? r.slice(0, l) : r); }
      writes.push({ m, t });                                     // browsing History must never write
      return j([]);
    }
    if (u.protocol === 'file:' || u.hostname === 'local.test') return route.continue();
    return route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
  });

  let pass = 0, fail = 0;
  const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (c) pass++; else { fail++; process.exitCode = 1; } };
  const step = n => console.log('\n--- ' + n + ' ---');

  const rowIds = async () => pg.$$eval('#hist-body tr', trs => trs.map(tr => {
    const tok = tr.querySelector('.tok-b'); return tok ? tok.textContent.trim() : null;
  }).filter(Boolean));
  // Match the tile's LABEL exactly, never its whole text: the Children tile's
  // sub-line reads "new + returning", so a substring match grabs the wrong tile.
  const tileVal = async label => pg.evaluate(l => {
    const d = [...document.querySelectorAll('#hist-tiles > div')].find(x => x.children[1] && x.children[1].textContent.trim().toUpperCase() === l.toUpperCase());
    return d && d.children[0] ? d.children[0].textContent.trim() : null;
  }, label);
  const totalsRow = async () => pg.evaluate(() => { const tr = [...document.querySelectorAll('#hist-body tr')].find(x => /Totals/.test(x.textContent)); return tr ? tr.innerText.replace(/\s+/g, ' ') : ''; });
  const pills = async () => pg.evaluate(() => {
    const el = [...document.querySelectorAll('#hist-summary span')].filter(s => /Total:|Cash:|Credit:/.test(s.textContent));
    return el.map(s => s.textContent.replace(/\s+/g, ' ').trim()).join(' | ');
  });

  // ───────── load History over the last 30 days ─────────
  step('1. History loads the range');
  await pg.goto('file://' + ROOT + '/minicuts-staff.html'); await pg.waitForTimeout(1200);
  await pg.evaluate(() => { showTab('t-history'); document.getElementById('hist-mode').value = '30'; });
  await pg.evaluate(() => loadHist()); await pg.waitForTimeout(1200);

  const all = await rowIds();
  ok(all.length === 5, 'all five visits are listed (' + all.length + ')');
  ok(errs.length === 0, 'no page errors on load ' + JSON.stringify(errs));

  // ───────── the badge ─────────
  step('2. New vs returning on each row');
  const kinds = await pg.evaluate(() => JSON.parse(JSON.stringify(_histKind)));
  ok(kinds.q1 === 'new', "Zayn's earliest visit is the 1st visit (" + kinds.q1 + ')');
  ok(kinds.q2 === 'ret' && kinds.q3 === 'ret', 'his later two visits are returning ' + JSON.stringify([kinds.q2, kinds.q3]));
  ok(kinds.q4 === 'ret', 'Lina, registered last year, is returning (' + kinds.q4 + ')');
  ok(kinds.q5 === 'guest', 'the walk-in with no profile is a guest (' + kinds.q5 + ')');

  const badges = await pg.$$eval('#hist-body .mc-kind', els => els.map(e => e.textContent.trim()));
  ok(badges.filter(x => /1st visit/.test(x)).length === 1, 'exactly one "1st visit" badge on screen (' + badges.filter(x => /1st visit/.test(x)).length + ')');
  ok(badges.filter(x => /Returning/.test(x)).length === 3, 'three "Returning" badges (' + badges.filter(x => /Returning/.test(x)).length + ')');
  const firstRowTxt = await pg.evaluate(() => { const tr = [...document.querySelectorAll('#hist-body tr')].find(x => x.querySelector('.mc-kind') && /1st visit/.test(x.querySelector('.mc-kind').textContent)); return tr ? tr.innerText.replace(/\s+/g, ' ') : ''; });
  ok(/Zayn/.test(firstRowTxt), 'the badged row is Zayn');
  ok(new RegExp(back(20).slice(5)).test(firstRowTxt) || /03/.test(firstRowTxt), 'and it is his earliest date, not his latest');

  // ───────── the tiles ─────────
  step('3. Tiles count children, not visits');
  ok((await tileVal('New customers')) === '1', 'New customers = 1 (' + await tileVal('New customers') + ')');
  ok((await tileVal('Returning')) === '1', 'Returning = 1 child, not 3 visits (' + await tileVal('Returning') + ')');
  ok((await tileVal('Guests')) === '1', 'Guests = 1 (' + await tileVal('Guests') + ')');
  ok((await tileVal('Visits served')) === '5', 'Visits served = 5 (' + await tileVal('Visits served') + ')');

  // ───────── tap to filter ─────────
  step('4. Tapping New customers shows only them');
  const pillsBefore = await pills(), totalsBefore = await totalsRow();
  await pg.click('[data-histfilter="new"]'); await pg.waitForTimeout(400);
  const newRows = await rowIds();
  ok(newRows.length === 1, 'one row shown, matching the tile (' + newRows.length + ')');
  ok(/Zayn/.test(await pg.innerText('#hist-body')), 'and it is Zayn');
  ok(/1 row/.test(await pg.innerText('#hist-summary')), 'the chip says how many rows are showing');
  ok((await tileVal('New customers')) === '1', 'the tile itself still reads 1 while filtering');

  step('5. The filtered Totals row adds up only what is shown');
  const totalsNew = await totalsRow();
  ok(/AED 50\b/.test(totalsNew), 'revenue is his one visit, AED 50 — ' + totalsNew);
  ok(/AED 5\b/.test(totalsNew), 'and his AED 5 tip');
  ok(/new customers only/i.test(totalsNew), 'the Totals row says it is filtered');
  ok(totalsNew !== totalsBefore, 'the Totals row changed when the filter went on');

  step('6. The reconciliation pills above do NOT move');
  // 50+5 + 50 + 50 + 80+10 + 40 = 285 for the period, filter or no filter.
  ok((await pills()) === pillsBefore, 'the day/period money is unchanged by filtering\n      ' + pillsBefore);
  ok(/285/.test(pillsBefore), 'and it is the whole period (AED 285) — ' + pillsBefore);

  step('7. Tapping the same tile again clears the filter');
  await pg.click('[data-histfilter="new"]'); await pg.waitForTimeout(400);
  ok((await rowIds()).length === 5, 'all five back (' + (await rowIds()).length + ')');
  ok((await totalsRow()) === totalsBefore, 'and the Totals row is back to the full period');

  step('8. Returning and Guests filter too');
  await pg.click('[data-histfilter="ret"]'); await pg.waitForTimeout(400);
  ok((await rowIds()).length === 3, 'Returning shows the 3 returning visits (' + (await rowIds()).length + ')');
  ok(!/Walk-in kid/.test(await pg.innerText('#hist-body')), 'the guest is not among them');
  await pg.click('[data-histfilter="guest"]'); await pg.waitForTimeout(400);
  ok((await rowIds()).length === 1, 'Guests shows the one walk-in (' + (await rowIds()).length + ')');
  ok(/Walk-in kid/.test(await pg.innerText('#hist-body')), 'and it is the walk-in');

  step('9. The page asks for the mc-common.js it was built against');
  // The bug was not in the logic, it was in the loading: minicuts-staff.html pins each
  // module with ?v=, and a new export in mc-common.js is invisible until that token moves.
  const tag = await pg.evaluate(() => { const s = [...document.querySelectorAll('script[src*="mc-common.js"]')][0]; return s ? s.getAttribute('src') : ''; });
  ok(/\?v=/.test(tag), 'mc-common.js is cache-busted (' + tag + ')');
  ok(!/v=20261015d/.test(tag), 'and not on the token that predates MC.visitKinds');
  ok(await pg.evaluate(() => typeof MC.visitKinds === 'function'), 'the loaded mc-common.js actually exports visitKinds');

  step('9b. Show all puts it back');
  await pg.click('#hist-summary button:has-text("Show all")'); await pg.waitForTimeout(400);
  ok((await rowIds()).length === 5, 'back to five (' + (await rowIds()).length + ')');
  ok(!/filtering/.test(await pg.innerText('#hist-summary')), 'no filter chip left');

  step('10. A stale cached mc-common.js says so instead of reporting 0 new');
  // This is how it broke in the salon: the page shipped with the version token on
  // mc-common.js unchanged, so browsers kept the old file, MC.visitKinds was missing,
  // and every child silently counted as returning — 0 new customers, which looked
  // like a real number. Wrong numbers that look plausible are worse than an error.
  await pg.evaluate(() => { window.__vk = MC.visitKinds; delete MC.visitKinds; renderHist(); }); await pg.waitForTimeout(300);
  const warned = await pg.innerText('#hist-summary');
  ok(/old copy of the app/i.test(warned), 'a warning banner explains the stale copy');
  ok(/not reliable/i.test(warned), 'and says the New customers count cannot be trusted');
  ok(/Ctrl\+Shift\+R/i.test(warned), 'and tells them how to fix it');
  ok((await pg.$$('[data-histfilter]')).length === 0, 'the tiles are not offered as filters when there is nothing to filter on');
  ok((await rowIds()).length === 5, 'the visits themselves still list normally (' + (await rowIds()).length + ')');
  await pg.evaluate(() => { MC.visitKinds = window.__vk; renderHist(); }); await pg.waitForTimeout(300);
  ok((await pg.$$('[data-histfilter]')).length === 3, 'and the filters come back once the real file loads');
  ok(!/old copy of the app/i.test(await pg.innerText('#hist-summary')), 'the warning clears');

  step('11. Browsing and filtering never writes');
  ok(writes.length === 0, 'no POST / PATCH / DELETE was issued (' + writes.length + ') ' + JSON.stringify(writes.slice(0, 4)));
  ok(errs.length === 0, 'no console or page errors ' + JSON.stringify(errs));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close();
})();
