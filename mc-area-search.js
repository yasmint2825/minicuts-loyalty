/* mc-area-search.js — turns the long "Area" dropdowns into a type-to-search picker.
 * The original <select> stays in the page (hidden) and keeps its value, so every
 * existing read/write of sel.value keeps working. Pickers are found automatically,
 * including ones added later by modals. */
(function () {
  var IDS = ['rg-loc', 'g-loc', 'md-loc', 'mn-loc', 'ce-loc', 'pd-loc'];
  var proto = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');

  function css() {
    if (document.getElementById('as-css')) return;
    var s = document.createElement('style'); s.id = 'as-css';
    s.textContent =
      '.as-wrap{position:relative}' +
      '.as-wrap input.fi{width:100%;box-sizing:border-box;padding-right:30px}' +
      '.as-wrap .as-caret{position:absolute;right:10px;top:50%;transform:translateY(-50%);pointer-events:none;color:#9CA3AF;font-size:12px}' +
      '.as-list{position:absolute;left:0;right:0;top:100%;margin-top:4px;background:#fff;border:1.5px solid #E5E7EB;border-radius:10px;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.12);max-height:240px;overflow-y:auto;z-index:9999;display:none;-webkit-overflow-scrolling:touch}' +
      '.as-list.open{display:block}' +
      '.as-item{padding:11px 12px;font-size:14px;cursor:pointer;border-bottom:1px solid #F3F4F6;text-align:left}' +
      '.as-item:last-child{border-bottom:none}' +
      '.as-item.on,.as-item:hover{background:#FEF3F7}' +
      '.as-item b{color:inherit;background:#FDE68A;font-weight:inherit;border-radius:2px}' +
      '.as-none{padding:11px 12px;font-size:13px;color:#9CA3AF}';
    document.head.appendChild(s);
  }

  function norm(t) { return (t || '').toLowerCase().replace(/[()\/\-]/g, ' ').replace(/\s+/g, ' ').trim(); }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function enhance(sel) {
    if (sel.dataset.asDone) return;
    sel.dataset.asDone = '1';
    css();
    var wrap = document.createElement('div'); wrap.className = 'as-wrap';
    var inp = document.createElement('input');
    inp.type = 'text'; inp.className = sel.className || 'fi'; inp.autocomplete = 'off';
    inp.setAttribute('autocapitalize', 'off'); inp.setAttribute('spellcheck', 'false');
    inp.placeholder = '🔍 Type to search your area…';
    if (sel.getAttribute('style')) inp.setAttribute('style', sel.getAttribute('style'));
    var caret = document.createElement('span'); caret.className = 'as-caret'; caret.textContent = '▼';
    var list = document.createElement('div'); list.className = 'as-list';
    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(inp); wrap.appendChild(caret); wrap.appendChild(list); wrap.appendChild(sel);
    sel.style.display = 'none';
    var active = -1, shown = [];

    function opts() {
      return Array.prototype.filter.call(sel.options, function (o) { return o.value !== ''; })
        .map(function (o) { return o.value; });
    }
    function sync() { inp.value = proto.get.call(sel) || ''; }
    Object.defineProperty(sel, 'value', {
      configurable: true,
      get: function () { return proto.get.call(sel); },
      set: function (v) { proto.set.call(sel, v); sync(); }
    });

    function render(q) {
      var all = opts(), nq = norm(q);
      if (!nq) shown = all;
      else {
        var starts = [], has = [];
        all.forEach(function (a) {
          var na = norm(a);
          if (/^other/i.test(a)) return;
          if (na.indexOf(nq) === 0 || na.split(' ').some(function (w) { return w.indexOf(nq) === 0; })) starts.push(a);
          else if (na.indexOf(nq) >= 0) has.push(a);
        });
        shown = starts.concat(has);
        var other = all.filter(function (a) { return /^other/i.test(a); });
        shown = shown.concat(other);
      }
      active = shown.length && nq ? 0 : -1;
      list.innerHTML = shown.length ? shown.map(function (a, i) {
        var label = esc(a);
        if (nq) {
          var ix = a.toLowerCase().indexOf(q.trim().toLowerCase());
          if (ix >= 0) label = esc(a.slice(0, ix)) + '<b>' + esc(a.substr(ix, q.trim().length)) + '</b>' + esc(a.slice(ix + q.trim().length));
        }
        return '<div class="as-item' + (i === active ? ' on' : '') + '" data-i="' + i + '">' + label + '</div>';
      }).join('') : '<div class="as-none">No match — pick "Other / Outside Dubai"</div>';
      list.classList.add('open');
    }
    function pick(v) {
      proto.set.call(sel, v); sync();
      list.classList.remove('open');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      inp.blur();
    }
    function close() {
      list.classList.remove('open');
      var t = inp.value.trim();
      var hit = opts().filter(function (a) { return norm(a) === norm(t); })[0];
      if (hit && hit !== proto.get.call(sel)) { pick(hit); return; }
      sync();
    }

    inp.addEventListener('focus', function () { inp.select(); render(''); });
    inp.addEventListener('input', function () { render(inp.value); });
    inp.addEventListener('keydown', function (e) {
      if (!list.classList.contains('open')) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        active = Math.max(0, Math.min(shown.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
        Array.prototype.forEach.call(list.children, function (c, i) { c.classList.toggle('on', i === active); });
        if (list.children[active]) list.children[active].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault(); if (active >= 0 && shown[active]) pick(shown[active]);
      } else if (e.key === 'Escape') { inp.blur(); }
    });
    // mousedown (not click) so the choice lands before the input loses focus
    list.addEventListener('mousedown', function (e) {
      var it = e.target.closest('.as-item'); if (!it) return;
      e.preventDefault(); pick(shown[+it.dataset.i]);
    });
    inp.addEventListener('blur', function () { setTimeout(close, 120); });
    sync();
  }

  function scan(root) {
    IDS.forEach(function (id) {
      var el = (root.getElementById ? root : document).getElementById(id);
      if (el && el.tagName === 'SELECT') enhance(el);
    });
  }
  function start() {
    scan(document);
    new MutationObserver(function () { scan(document); })
      .observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  window.MCAreaSearch = { enhance: enhance };
})();
