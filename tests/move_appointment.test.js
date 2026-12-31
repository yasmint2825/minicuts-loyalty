// Run: node tests/move_appointment.test.js
//
// MC.appt.openMove — moving a booked appointment to another time or stylist.
//
// The whole feature rests on one easily-missed rule: the appointment being
// moved must be taken OUT of the day's list before free slots are worked
// out. Leave it in and it blocks its own time — the slot the child already
// holds reads as taken, so you cannot put it back after a mis-tap, and the
// half-hour it occupies is hidden from the stylist you are moving it to.
//
// The database reschedule has the same rule (`x.id <> a.id` in
// mw_reschedule_appointment). These tests pin the browser half of it.

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', 'mc-appointments.js'), 'utf8');

let pass = 0;
const check = (name, fn) => { fn(); console.log('  ok  ' + name); pass++; };

/* ── the self-blocking rule, as the shipped source states it ───────────── */

check('the day list is filtered before slots are computed', () => {
  const m = src.match(/const others = day\.filter\((.*)$/m);
  assert.ok(m, 'openMove must filter the day list');
  assert.ok(/x\.id.*!==.*a\.id/.test(m[1]), 'it must exclude the appointment being moved, got: ' + m[1]);
});

check('the filtered list — not the raw one — is what A.slots receives', () => {
  const call = src.slice(src.indexOf('A.openMove')).match(/A\.slots\(\{[\s\S]{0,400}?\}\)/);
  assert.ok(call, 'openMove must call A.slots');
  assert.ok(/appts:\s*others/.test(call[0]), 'A.slots must be given `others`, not `day`');
});

check('the pre-save conflict check also excludes itself', () => {
  // A second, independent place the same mistake can be made: the re-read
  // just before PATCH. Including itself there makes every save fail with
  // "someone just took that slot" — against its own row.
  const save = src.slice(src.indexOf('$(\'mv-save\').onclick'));
  const busy = save.match(/const busy = fresh\.filter\((.*)$/m);
  assert.ok(busy, 'the save path must re-read and filter');
  assert.ok(/x\.id.*!==.*a\.id/.test(busy[1]), 'got: ' + busy[1]);
});

/* ── duration ──────────────────────────────────────────────────────────── */

check('the stored duration is reused, not recomputed with the buffer again', () => {
  // openNew stores duration_min ALREADY including cfg.buffer. Adding the
  // buffer a second time here would lengthen an appointment a little more
  // on every move, and the drift would never be obvious on screen.
  const body = src.slice(src.indexOf('A.openMove'), src.indexOf('A.openAppt = function'));
  assert.ok(/durationMin:\s*a\.duration_min\b/.test(body), 'slots must use a.duration_min as-is');
  assert.ok(!/a\.duration_min\s*\+\s*S\.cfg\.buffer/.test(body), 'buffer must not be added again');
  assert.ok(/MC\.fromMin\(s0 \+ a\.duration_min\)/.test(body), 'end_time = start + stored duration');
});

/* ── what it is allowed to change ──────────────────────────────────────── */

check('only stylist, time, end time and notes are written', () => {
  const patch = src.slice(src.indexOf('A.openMove')).match(/MC\.sb\('appointments', 'PATCH', \{([\s\S]*?)\}, 'id=eq/);
  assert.ok(patch, 'openMove must PATCH the appointment');
  const keys = [...patch[1].matchAll(/(\w+)\s*:/g)].map(m => m[1]).sort();
  assert.deepStrictEqual(keys, ['end_time','notes','start_time','stylist','updated_at'].sort(),
    'unexpected fields in the patch: ' + keys.join(','));
  // The child, the service and the day are re-bookings, not moves.
  for (const forbidden of ['customer_id','service_id','appt_date','status'])
    assert.ok(!new RegExp(forbidden + '\\s*:').test(patch[1]), forbidden + ' must not be changed by a move');
});

check('the move is recorded in the notes, like the WhatsApp one is', () => {
  const body = src.slice(src.indexOf('A.openMove'), src.indexOf('A.openAppt = function'));
  assert.ok(/Moved in salon from/.test(body), 'the old time should be written into notes');
  // The WhatsApp RPC writes "[Moved on WhatsApp from ...]" — a different
  // wording on purpose, so the grid says which side made the change.
  assert.ok(!/Moved on WhatsApp/.test(body), 'must not claim a staff move came from WhatsApp');
});

/* ── entry point and guards ────────────────────────────────────────────── */

check('the button appears only on a booked appointment', () => {
  const line = src.split('\n').find(l => l.includes('mp-mv'));
  assert.ok(line, 'openAppt must offer the change button');
  assert.ok(/a\.status === 'booked'/.test(line), 'it must be gated on status booked, got: ' + line.trim());
});

check('a no-op save closes without writing', () => {
  const save = src.slice(src.indexOf('$(\'mv-save\').onclick'));
  assert.ok(/pick === a\.start_time\.slice\(0, 5\) && sty === a\.stylist/.test(save),
    'saving with nothing changed should not PATCH');
});

check('a stale slot list cannot overwrite a newer one', () => {
  // The stylist dropdown can be changed twice quickly; the first fetch must
  // not paint over the second's result.
  const body = src.slice(src.indexOf('A.openMove'), src.indexOf('A.openAppt = function'));
  assert.ok(/const my = \+\+reqId/.test(body) && /my !== reqId/.test(body),
    'refresh must guard against out-of-order responses');
});

check('every element the code reaches for is in the markup it builds', () => {
  const body = src.slice(src.indexOf('A.openMove'), src.indexOf('A.openAppt = function'));
  const ids = new Set([...body.matchAll(/id="(mv-[a-z]+)"/g)].map(m => m[1]));
  const used = new Set([...body.matchAll(/\$\('(mv-[a-z]+)'\)/g)].map(m => m[1]));
  for (const u of used) assert.ok(ids.has(u), 'uses #' + u + ' but never creates it');
});

console.log('\n' + pass + ' passed');
