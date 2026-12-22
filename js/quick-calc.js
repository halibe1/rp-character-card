/*
 * quick-calc.js — вкладка «Калькулятор»: быстрый подсчёт статов в процентах, без сохранения и без связи с персонажем.
 * Математика — в engine.js (quickStats): те же правила, что у карточки. Значения живут, пока открыта страница.
 *
 *   RPQuickCalc.html()        -> разметка вкладки
 *   RPQuickCalc.bind(root)    -> обработчики (один раз, на модалку)
 *   RPQuickCalc.update()      -> пересчитать и показать результаты
 */
(function () {
  'use strict';

  var U = window.RPUtil, $ = U.$, $$ = U.$$, esc = U.esc, fmt = U.fmt, E = window.RPEngine, RULES = (window.RP_DATA || {}).rules;
  var STATS = E.PHYS, SOURCES = E.QUICK_SOURCES;
  var NAMES = { attribute: 'Атрибут', trait: 'Трейты', style: 'Стиль', artifact: 'Артефакты', external: 'Внешний' };
  var HINTS = { external: 'саппорты, чужие способности и дебафы врагов' };

  /** Общие усиления: чьи проценты растут у всех статов. */
  var BOOSTS = [['attribute', 'Сила атрибута', 'с силой атрибута'], ['style', 'Сила боевого искусства', 'с силой БИ']];

  /** Один расчёт: что вписано в поля, как есть (текстом). v — ключ поля → текст. */
  function blank() { var v = {}; STATS.forEach(function (s) { v[s + '.base'] = String(RULES.startStats[s]); }); return v; }
  var pages = [blank(), blank()], cur = 0;

  function field(key, label, cls) {
    return '<input type="text" inputmode="decimal" autocomplete="off" data-q="' + key + '" class="' + (cls || '') + '" placeholder="0" aria-label="' + esc(label) + '" value="' + esc(pages[cur][key] || '') + '">';
  }
  function row(key, name, label, hint) {
    return '<div class="qc-row"><span class="qc-src"' + (hint ? ' title="' + esc(hint) + '"' : '') + '>' + esc(name) + '</span>' +
      field(key + '.buff', label + ': бафф, %') + field(key + '.debuff', label + ': дебафф, %', 'deb') + '<b class="qc-k" data-qk="' + key + '"></b></div>';
  }
  function head(name) { return '<div class="qc-row qc-head" aria-hidden="true"><span>' + name + '</span><span>Бафф, %</span><span>Дебафф, %</span><span>Итог</span></div>'; }

  function html() {
    var other = cur ? 1 : 2;
    return '<div class="qc">' +
      '<div class="qc-bar"><div class="seg" role="group" aria-label="Расчёт">' + pages.map(function (p, i) { return '<button type="button" data-qpage="' + i + '" aria-pressed="' + (i === cur) + '">Расчёт ' + (i + 1) + '</button>'; }).join('') + '</div>' +
      '<button type="button" class="mini-btn accent" data-qact="copy">Скопировать проценты → в расчёт ' + other + '</button>' +
      '<button type="button" class="mini-btn" data-qact="zero">Убрать проценты</button><button type="button" class="mini-btn" data-qact="reset">Сбросить всё</button></div>' +
      '<p class="qc-note">Впиши базу и проценты: +150% это 150. Несколько бонусов одного источника складывай прямо в поле: 40+60. Ничего не сохраняется.</p>' +
      '<div class="qc-grid">' + BOOSTS.map(function (b) {
        return '<section class="calc qc-boost"><h3>' + b[1] + '</h3><div class="sub">Усиливает строку «' + NAMES[b[0]] + '» у всех статов: +100% при силе +50% станет +150%.</div>' +
          head('') + row('boost.' + b[0], 'Усиление', b[1]) + '<div class="qc-cap" data-qcap="' + b[0] + '"></div></section>';
      }).join('') + '</div>' +
      '<div class="qc-grid">' + STATS.map(function (s) {
        var d = RULES.stats[s];
        return '<section class="calc qc-card"><div class="qc-top"><div><h3>' + esc(d.label) + '</h3><label class="qc-base">База, ' + esc(d.unit) + field(s + '.base', d.label + ': база, ' + d.unit) + '</label></div>' +
          '<div class="qc-res" aria-live="polite"><strong data-qres="' + s + '"></strong><span data-qdiff="' + s + '"></span></div></div>' + head('Источник') +
          SOURCES.map(function (src) { return row(s + '.' + src, NAMES[src], d.label + ', ' + NAMES[src].toLowerCase(), HINTS[src]); }).join('') +
          '<div class="formula" data-qf="' + s + '"></div></section>';
      }).join('') + '</div></div>';
  }

  function signed(p) { return (p < 0 ? '−' : '+') + fmt(Math.abs(p), 2) + '%'; }

  function update() {
    var v = pages[cur], bad = {}, root = $('.qc');
    if (!root) return;
    function get(k) { var x = E.sumPercents(v[k]); if (x === null) { bad[k] = 1; return 0; } return x; }
    var input = { base: {}, boost: {}, percents: {} };
    BOOSTS.forEach(function (b) { input.boost[b[0]] = { buff: get('boost.' + b[0] + '.buff'), debuff: get('boost.' + b[0] + '.debuff') }; });
    STATS.forEach(function (s) {
      input.base[s] = Math.max(0, get(s + '.base')); input.percents[s] = {};
      SOURCES.forEach(function (src) { input.percents[s][src] = { buff: get(s + '.' + src + '.buff'), debuff: get(s + '.' + src + '.debuff') }; });
    });
    var r = E.quickStats(input, RULES);
    $$('[data-q]', root).forEach(function (i) { i.setAttribute('aria-invalid', bad[i.getAttribute('data-q')] ? 'true' : 'false'); });
    function show(key, op, f) { var el = $('[data-qk="' + key + '"]', root); el.textContent = f === 1 ? '—' : op + fmt(f, 3); el.className = 'qc-k' + (f === 1 ? '' : ' on'); }
    BOOSTS.forEach(function (b) {
      var x = r.boost[b[0]];
      show('boost.' + b[0], x.factor < 1 ? '÷' : '×', x.factor < 1 ? 1 / x.factor : x.factor);
      $('[data-qcap="' + b[0] + '"]', root).textContent = x.capped ? 'Сработал лимит статусов: ' + x.capped.join(', ') + '.' : '';
    });
    STATS.forEach(function (s) {
      var st = r.stats[s], d = RULES.stats[s], by = {};
      st.steps.forEach(function (g) { by[g.source] = g; });
      SOURCES.forEach(function (src) { var g = by[src]; show(s + '.' + src, g ? g.op : '', g ? g.factor : 1); });
      $('[data-qres="' + s + '"]', root).innerHTML = fmt(st.value, 2) + ' <small>' + esc(d.unit) + '</small>';
      var ch = st.base ? (st.value / st.base - 1) * 100 : 0;
      $('[data-qdiff="' + s + '"]', root).textContent = Math.abs(ch) < 0.005 ? 'как в базе' : d.betterLower ? (ch < 0 ? 'быстрее' : 'медленнее') + ' ×' + fmt(ch < 0 ? st.base / st.value : st.value / st.base, 2) : signed(ch) + ' к базе';
      var parts = st.steps.filter(function (g) { return g.factor !== 1; }).map(function (g) {
        var why = NAMES[g.source].toLowerCase() + ' ' + signed(g.percent);
        if (g.mixed) why += ': ' + fmt(g.buffPercent, 2) + ' − ' + fmt(g.debuffPercent, 2);
        BOOSTS.forEach(function (b) { if (g.source === b[0] && r.boost[b[0]].factor !== 1) why += ', ' + b[2]; });
        return g.op + ' ' + fmt(g.factor, 3) + ' (' + why + ')';
      });
      $('[data-qf="' + s + '"]', root).textContent = parts.length ? fmt(st.base, 2) + ' ' + parts.join(' ') + ' = ' + fmt(st.value, 2) + ' ' + d.unit : 'Впиши проценты, здесь появится формула.';
    });
  }

  function redraw(focus) {
    var box = $('.qc'); if (!box) return;
    box.outerHTML = html(); update();
    var f = $(focus); if (f) f.focus();
  }
  function isPercent(k) { return !/\.base$/.test(k); }

  function bind(root) {
    root.addEventListener('input', function (e) {
      var k = e.target.getAttribute && e.target.getAttribute('data-q'); if (!k) return;
      pages[cur][k] = e.target.value; update();
    });
    root.addEventListener('focusin', function (e) { if (e.target.matches('[data-q]')) e.target.select(); });
    root.addEventListener('click', function (e) {
      var p = e.target.closest('[data-qpage]'), a = e.target.closest('[data-qact]'), v = pages[cur];
      if (p) { cur = +p.getAttribute('data-qpage'); redraw('[data-qpage="' + cur + '"]'); return; }
      if (!a) return;
      var act = a.getAttribute('data-qact');
      if (act === 'copy') {
        var to = pages[1 - cur];
        Object.keys(to).filter(isPercent).forEach(function (k) { delete to[k]; });
        Object.keys(v).filter(isPercent).forEach(function (k) { to[k] = v[k]; });
        U.toast('Проценты скопированы в расчёт ' + (2 - cur) + ', база там своя'); return;
      }
      if (act === 'zero') Object.keys(v).filter(isPercent).forEach(function (k) { delete v[k]; });
      if (act === 'reset') pages[cur] = blank();
      redraw('[data-qact="' + act + '"]');
    });
  }

  window.RPQuickCalc = { html: html, bind: bind, update: update };
})();
