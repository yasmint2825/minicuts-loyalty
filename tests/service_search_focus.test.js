//   npm install --no-save --no-package-lock jsdom
//   node tests/service_search_focus.test.js
//
// (--no-save --no-package-lock to match the repo's existing convention;
//  node_modules and package-lock.json are both gitignored.)
//
// Two bugs in the Service Catalog search, both reported from the salon:
//   1. typing one letter lost focus and closed the phone keyboard
//   2. "Cut & Wash" matched nothing, while "amp" matched seven services
//
// Both are about the real catalog, so the fixtures use the real names.

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '..', 'minicuts-staff.html'), 'utf8');

// Lift the four functions out of the page, so the test exercises the
// shipped source rather than a copy of it.
function lift(name) {
  const i = html.indexOf('function ' + name + '(');
  assert.ok(i > -1, 'not found in page: ' + name);
  let depth = 0, started = false;
  for (let j = i; j < html.length; j++) {
    if (html[j] === '{') { depth++; started = true; }
    else if (html[j] === '}') { depth--; if (started && depth === 0) return html.slice(i, j + 1); }
  }
  throw new Error('unbalanced: ' + name);
}
const source = ['svEsc', '_svRowsHtml', '_svDrawRows', '_svDraw'].map(lift).join('\n');

const dom = new JSDOM('<!DOCTYPE html><div id="mc-settings-services"></div>', { pretendToBeVisual: true });
const { window } = dom;
global.document = window.document;

// The real catalog's shape, including the seven ampersand names.
const services = [
  { id: 1, name: 'Princess Sparkling Cut & Wash - Long',  cat: 'Girls', price: 85, duration: 40, status: 'active' },
  { id: 2, name: 'Princess Sparkling Cut & Wash - Short', cat: 'Girls', price: 75, duration: 30, status: 'active' },
  { id: 3, name: 'First Haircut with Certificate & Keepsake', cat: 'Packages', price: 85, duration: 45, status: 'active' },
  { id: 4, name: 'Hair & Makeup - Girl',                   cat: 'Girls', price: 150, duration: 60, status: 'active' },
  { id: 5, name: 'Classic Boy Cut',                        cat: 'Boys',  price: 55, duration: 25, status: 'active' },
  { id: 6, name: 'Head Shave',                             cat: 'Boys',  price: 50, duration: 20, status: 'inactive' },
];

const ctx = window.eval(`(function(){ let _svAll=[]; ${source};
  return { set:v=>{_svAll=v;}, _svDraw, _svDrawRows, _svRowsHtml }; })()`);
ctx.set(services);

let pass = 0;
const check = (name, fn) => { fn(); console.log('  ok  ' + name); pass++; };

const box = () => window.document.getElementById('mc-settings-services');
const input = () => window.document.getElementById('svc-q');
const type = v => { input().value = v; ctx._svDrawRows(); };

ctx._svDraw(box());

check('the card renders with a search box and a rows container', () => {
  assert.ok(input(), 'search input exists');
  assert.ok(window.document.getElementById('svc-rows'), 'rows container exists');
});

check('BUG 1: typing does not replace the input element', () => {
  const before = input();
  before.focus();
  assert.strictEqual(window.document.activeElement, before, 'precondition: input has focus');
  type('c');
  assert.strictEqual(input(), before, 'the SAME element object must survive the redraw');
  assert.strictEqual(window.document.activeElement, before, 'focus is still on it after one letter');
  assert.strictEqual(input().value, 'c', 'and the letter is still there');
});

check('BUG 1: focus survives a whole word, not just one letter', () => {
  const before = input();
  before.focus();
  for (const v of ['p','pr','pri','prin','princ','prince','princes','princess']) type(v);
  assert.strictEqual(input(), before);
  assert.strictEqual(window.document.activeElement, before);
});

check('BUG 1: the oninput handler is _svDrawRows, never _svDraw', () => {
  // _svDraw rewrites the card the input lives in - wiring it back to
  // oninput is exactly the regression this test exists to catch.
  const attr = input().getAttribute('oninput');
  assert.strictEqual(attr, '_svDrawRows()', 'got: ' + attr);
});

check('BUG 2: "cut & wash" finds both Princess services', () => {
  type('cut & wash');
  const rows = window.document.getElementById('svc-rows').innerHTML;
  assert.ok(rows.includes('Princess Sparkling Cut &amp; Wash - Long'),  'Long missing');
  assert.ok(rows.includes('Princess Sparkling Cut &amp; Wash - Short'), 'Short missing');
  assert.ok(!rows.includes('Classic Boy Cut'), 'unrelated service leaked in');
});

check('BUG 2: a bare "&" finds every ampersand service', () => {
  type('&');
  const rows = window.document.getElementById('svc-rows').innerHTML;
  for (const n of ['Cut &amp; Wash - Long', 'Cut &amp; Wash - Short', 'Certificate &amp; Keepsake', 'Hair &amp; Makeup - Girl'])
    assert.ok(rows.includes(n), 'missing: ' + n);
});

check('BUG 2: "amp" no longer matches anything', () => {
  // It used to match all seven, by hitting the "&amp;" entity.
  type('amp');
  assert.ok(window.document.getElementById('svc-rows').innerHTML.includes('No services match'),
    '"amp" should match nothing now');
});

check('names are still HTML-escaped on the way out', () => {
  ctx.set([{ id: 9, name: '<script>alert(1)</script>', cat: 'X', price: 1, duration: 1, status: 'active' }]);
  type('');
  const rows = window.document.getElementById('svc-rows').innerHTML;
  assert.ok(!rows.includes('<script>'), 'raw tag must not reach the DOM');
  assert.ok(rows.includes('&lt;script&gt;'), 'it should be escaped instead');
  ctx.set(services);
});

check('searching by category still works', () => {
  type('boys');
  const rows = window.document.getElementById('svc-rows').innerHTML;
  assert.ok(rows.includes('Classic Boy Cut'));
  assert.ok(!rows.includes('Princess'), 'girls services should be filtered out');
});

check('an empty catalog says so without throwing', () => {
  ctx.set([]);
  type('');
  assert.ok(window.document.getElementById('svc-rows').innerHTML.includes('No services yet'));
  ctx.set(services);
});

check('_svDrawRows falls back to a full draw if the card is gone', () => {
  box().innerHTML = '';
  ctx._svDrawRows();
  assert.ok(input(), 'the card was rebuilt rather than silently doing nothing');
});

console.log('\n' + pass + ' passed');
