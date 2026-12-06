// Run: node tests/history_new_returning.test.js
//
// MC.visitKinds — the one rule behind the History tab's "🌟 1st visit" badge, the
// New customers / Returning / Guests tiles, and the row filter. One rule in one
// place is the point: before this, the tiles computed new-vs-returning themselves,
// so a badge and a tile could have disagreed on the same screen.

const assert = require('assert');
const MC = require('../mc-common.js');
let n = 0;
const t = (name, f) => { f(); n++; console.log('PASS', name); };

const PER = { from: '2026-12-01', to: '2026-12-31' };
/* created_at is what tells new from returning. Stored UTC, read as a Dubai date. */
const CUST = {
  c_new: { created_at: '2026-12-03T06:00:00+00:00' },   // registered inside the period
  c_old: { created_at: '2026-08-14T06:00:00+00:00' },   // registered long before
  c_edge: { created_at: '2026-11-30T20:30:00+00:00' },  // 00:30 on 1 Dec in Dubai -> inside
  c_nocreated: {},                                       // we don't know -> cannot claim new
};
const row = (id, cust, date, time, status) => ({ id, customer_id: cust || null, checkin_date: date, checkin_time: time, status: status || 'done' });
const kinds = (rows, voided) => MC.visitKinds(rows, CUST, PER, voided || (() => false)).byRow;

// ── the basic three ───────────────────────────────────────────────────────

t('a child registered in the period is new; one registered before is returning', () => {
  const k = kinds([row('r1', 'c_new', '2026-12-03', '11:00'), row('r2', 'c_old', '2026-12-03', '12:00')]);
  assert.equal(k.r1, 'new');
  assert.equal(k.r2, 'ret');
});

t('a walk-in with no profile is a guest, not a new customer', () => {
  // Guests are the gap in our data, not an acquisition. Counting them as new
  // would have inflated the New customers tile with every unregistered walk-in.
  assert.equal(kinds([row('r1', null, '2026-12-03', '11:00')]).r1, 'guest');
});

t('a child with no created_at is returning, never new', () => {
  // Claiming "1st visit" on a record we cannot date would be a guess shown as a fact.
  assert.equal(kinds([row('r1', 'c_nocreated', '2026-12-03', '11:00')]).r1, 'ret');
});

// ── only the first visit of a new child is the new one ────────────────────

t('a new child who comes twice in the range is new once, then returning', () => {
  // This is what makes the New tile and the New filter agree: the tile counts
  // distinct new children, and exactly one row per new child is badged new.
  const k = kinds([
    row('r1', 'c_new', '2026-12-03', '11:00'),
    row('r2', 'c_new', '2026-12-18', '15:00'),
    row('r3', 'c_new', '2026-12-27', '10:00'),
  ]);
  assert.deepEqual([k.r1, k.r2, k.r3], ['new', 'ret', 'ret']);
  assert.equal(Object.values(k).filter(x => x === 'new').length, 1);
});

t('the first visit is found however the rows arrive', () => {
  // The queue query orders by date then token, but nothing should depend on that.
  const k = kinds([
    row('late', 'c_new', '2026-12-27', '10:00'),
    row('first', 'c_new', '2026-12-03', '11:00'),
    row('mid', 'c_new', '2026-12-18', '15:00'),
  ]);
  assert.equal(k.first, 'new');
  assert.deepEqual([k.late, k.mid], ['ret', 'ret']);
});

t('two visits on the same day are split by check-in time', () => {
  const k = kinds([row('pm', 'c_new', '2026-12-03', '16:20'), row('am', 'c_new', '2026-12-03', '10:05')]);
  assert.equal(k.am, 'new');
  assert.equal(k.pm, 'ret');
});

// ── the badge follows the visit that actually happened ────────────────────

t('a cancelled earlier visit does not steal the badge from the real one', () => {
  const k = kinds([
    row('cancelled', 'c_new', '2026-12-03', '10:00', 'cancelled'),
    row('served', 'c_new', '2026-12-03', '14:00', 'done'),
  ]);
  assert.equal(k.served, 'new', 'the visit we served is the first visit');
  assert.equal(k.cancelled, 'ret');
});

t('a voided bill does not steal the badge either', () => {
  const voided = r => r.id === 'voided';
  const k = kinds([
    row('voided', 'c_new', '2026-12-03', '10:00', 'done'),
    row('served', 'c_new', '2026-12-03', '14:00', 'done'),
  ], voided);
  assert.equal(k.served, 'new');
  assert.equal(k.voided, 'ret');
});

t('a child whose only visit was cancelled still gets labelled', () => {
  // No row may come out blank — a missing badge reads as a bug, not as "unknown".
  const k = kinds([row('r1', 'c_new', '2026-12-03', '10:00', 'cancelled')]);
  assert.equal(k.r1, 'new');
});

t('every row gets exactly one kind', () => {
  const rows = [row('r1', 'c_new', '2026-12-03', '10:00'), row('r2', 'c_old', '2026-12-04', '10:00'), row('r3', null, '2026-12-05', '10:00')];
  const k = kinds(rows);
  rows.forEach(r => assert.ok(['new', 'ret', 'guest'].includes(k[r.id]), r.id + ' has no kind'));
});

// ── the period boundary, in Dubai time ────────────────────────────────────

t('registered just after midnight Dubai on day one counts as new', () => {
  // 2026-11-30T20:30Z is 00:30 on 1 Dec in Dubai. Read as UTC it would fall
  // outside the period and a genuinely new customer would show as returning.
  assert.equal(kinds([row('r1', 'c_edge', '2026-12-05', '11:00')]).r1, 'new');
});

t('a single-day period still works', () => {
  const one = { from: '2026-12-03', to: '2026-12-03' };
  const k = MC.visitKinds([row('r1', 'c_new', '2026-12-03', '11:00'), row('r2', 'c_old', '2026-12-03', '12:00')], CUST, one, () => false).byRow;
  assert.equal(k.r1, 'new');
  assert.equal(k.r2, 'ret');
});

t('a child registered before the range is returning even on their very first visit to us', () => {
  // Registered in August, first came in December: inside THIS period they are not
  // a new acquisition, and the August tile already counted them.
  assert.equal(kinds([row('r1', 'c_old', '2026-12-03', '11:00')]).r1, 'ret');
});

// ── tolerates the ragged inputs the page actually has ─────────────────────

t('empty and missing inputs do not throw', () => {
  assert.deepEqual(MC.visitKinds([], CUST, PER).byRow, {});
  assert.deepEqual(MC.visitKinds(null, null, null).byRow, {});
  assert.equal(MC.visitKinds([row('r1', 'c_new', '2026-12-03', '11:00')], {}, PER).byRow.r1, 'ret', 'no customer loaded yet -> returning, never a false new');
});

t('a rubbish created_at is treated as unknown, not as new', () => {
  const k = MC.visitKinds([row('r1', 'x', '2026-12-03', '11:00')], { x: { created_at: 'not a date' } }, PER, () => false).byRow;
  assert.equal(k.r1, 'ret');
});

t('firstRowOf names the first visit row of each new child', () => {
  const f = MC.visitKinds([
    row('r1', 'c_new', '2026-12-03', '11:00'),
    row('r2', 'c_new', '2026-12-18', '15:00'),
    row('r3', 'c_old', '2026-12-18', '16:00'),
  ], CUST, PER, () => false).firstRowOf;
  assert.deepEqual(f, { c_new: 'r1' });
});

// ── the tile and the filter must show the same number ────────────────────

t('New customers tile count === rows the New filter shows', () => {
  // The invariant the whole design rests on. Two new children, five visits
  // between them, one guest, one long-standing regular.
  const CU = {
    a: { created_at: '2026-12-02T06:00:00+00:00' },
    b: { created_at: '2026-12-10T06:00:00+00:00' },
    z: { created_at: '2026-01-05T06:00:00+00:00' },
  };
  const rows = [
    row('1', 'a', '2026-12-02', '10:00'), row('2', 'a', '2026-12-14', '10:00'), row('3', 'a', '2026-12-28', '10:00'),
    row('4', 'b', '2026-12-10', '11:00'), row('5', 'b', '2026-12-22', '11:00'),
    row('6', 'z', '2026-12-11', '12:00'),
    row('7', null, '2026-12-11', '13:00'),
  ];
  const byRow = MC.visitKinds(rows, CU, PER, () => false).byRow;
  const served = rows.filter(r => r.status === 'done');
  const newKids = new Set(served.filter(r => r.customer_id && byRow[r.id] === 'new').map(r => r.customer_id));
  const newRows = served.filter(r => byRow[r.id] === 'new');
  assert.equal(newKids.size, 2);
  assert.equal(newRows.length, newKids.size, 'one badged row per new child');
  assert.equal(served.filter(r => byRow[r.id] === 'guest').length, 1);
  assert.equal(served.filter(r => byRow[r.id] === 'ret').length, 4);
});

console.log(n + ' passed');
