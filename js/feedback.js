/*
 * feedback.js — форма «Отзыв»: игрок пишет недочёт или идею, отзыв уходит в Cloudflare Worker,
 * а тот создаёт Issue в GitHub (worker/feedback-worker.js, настройка — NOTES.md → «Отзывы игроков»).
 * Лимит 1 отзыв в сутки держит воркер (по IP). Здесь он только показывается заранее,
 * чтобы игрок не писал текст впустую: время последней отправки хранится в localStorage.
 * Без data/config.js → feedbackUrl кнопка «Отзыв» не показывается.
 */
(function () {
  'use strict';

  var cfg = ((window.RP_DATA || {}).config) || {};
  var URL_ = String(cfg.feedbackUrl || '').trim();
  var LS = 'rp-feedback-next';          // момент (мс), когда снова можно отправить
  var MIN = 10, MAX = 2000;
  var DRAFT = 'rp-feedback-draft';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var lastFocus = null, timer = null;

  function nextAt() { try { return Number(localStorage.getItem(LS)) || 0; } catch (e) { return 0; } }
  function setNext(sec) { try { localStorage.setItem(LS, String(Date.now() + sec * 1000)); } catch (e) { /* ок */ } }
  function leftSec() { return Math.max(0, Math.ceil((nextAt() - Date.now()) / 1000)); }

  function human(sec) {
    var h = Math.floor(sec / 3600), m = Math.ceil((sec % 3600) / 60);
    if (m === 60) { h++; m = 0; }
    if (h && m) return h + ' ч ' + m + ' мин';
    if (h) return h + ' ч';
    return Math.max(1, m) + ' мин';
  }

  function build() {
    var el = document.createElement('div');
    el.className = 'modal fb-modal'; el.id = 'feedback'; el.hidden = true;
    el.innerHTML =
      '<div class="modal-backdrop" data-fclose></div>' +
      '<form class="modal-box panel fb-box" role="dialog" aria-modal="true" aria-labelledby="fbTitle" novalidate>' +
        '<div class="modal-head">' +
          '<h2 class="fb-title" id="fbTitle"><span class="fb-ico" aria-hidden="true">✉</span>Отзыв о сайте</h2>' +
          '<button type="button" class="close-btn" data-fclose aria-label="Закрыть">✕</button>' +
        '</div>' +
        '<div class="modal-body fb-body">' +
          '<p class="fb-lead">Нашёл недочёт или знаешь, что добавить? Напиши — отзыв сразу уйдёт автору сайта.</p>' +
          '<div class="fb-kinds" role="radiogroup" aria-label="Тип отзыва">' +
            kind('bug', '⚠', 'Недочёт', 'ошибка, неверный расчёт, что-то сломалось', true) +
            kind('idea', '✦', 'Идея', 'что добавить или сделать удобнее') +
            kind('other', '…', 'Другое', 'всё остальное') +
          '</div>' +
          '<label class="field fb-field"><span>Текст отзыва</span>' +
            '<textarea id="fbText" rows="6" maxlength="' + MAX + '" placeholder="Что случилось и где. Если ошибка в расчёте — какое число и каким оно должно быть." required></textarea>' +
            '<span class="fb-count" id="fbCount">0 / ' + MAX + '</span>' +
          '</label>' +
          '<label class="field fb-field"><span>Подпись <i>необязательно</i></span>' +
            '<input type="text" id="fbName" maxlength="60" autocomplete="nickname" placeholder="ник в Discord, чтобы можно было ответить">' +
          '</label>' +
          '<label class="fb-hp" aria-hidden="true">Сайт<input type="text" name="website" id="fbHp" tabindex="-1" autocomplete="off"></label>' +
          '<div class="fb-ctx" id="fbCtx"></div>' +
          '<div class="fb-status" id="fbStatus" role="status" aria-live="polite"></div>' +
        '</div>' +
        '<div class="editor-foot fb-foot">' +
          '<small class="fb-note">1 отзыв в сутки · отзыв публикуется открыто в GitHub, не пиши личных данных</small>' +
          '<button type="submit" class="mini-btn accent big" id="fbSend">Отправить</button>' +
        '</div>' +
      '</form>';
    document.body.appendChild(el);
    return el;
  }
  function kind(id, ico, title, sub, on) {
    return '<label class="fb-kind"><input type="radio" name="fbKind" value="' + id + '"' + (on ? ' checked' : '') + '>' +
      '<span class="fb-kind-ico" aria-hidden="true">' + ico + '</span><b>' + title + '</b><small>' + sub + '</small></label>';
  }

  function charName() {
    var n = $('#charName'); var t = n ? n.textContent.trim() : '';
    return t && t !== '—' ? t : '';
  }

  function status(text, tone) {
    var s = $('#fbStatus'); s.textContent = text || ''; s.className = 'fb-status' + (tone ? ' ' + tone : '');
  }

  /** Состояние кнопки и счётчика: лимит, длина текста, идёт отправка. */
  function sync() {
    var t = $('#fbText').value.trim().length, left = leftSec(), busy = $('#feedback').dataset.busy === '1';
    $('#fbCount').textContent = $('#fbText').value.length + ' / ' + MAX;
    $('#fbCount').classList.toggle('warn', t > 0 && t < MIN);
    $('#fbSend').disabled = busy || left > 0 || t < MIN;
    $('#feedback').classList.toggle('locked', left > 0);
    var done = $('#fbStatus').classList.contains('ok');
    if (left > 0 && !busy && !done) status('Ты уже отправлял отзыв сегодня. Следующий можно через ' + human(left) + '.', 'wait');
    else if (!busy && $('#fbStatus').classList.contains('wait')) status('');
  }

  function open() {
    var el = $('#feedback') || build();
    lastFocus = document.activeElement;
    el.hidden = false; document.body.style.overflow = 'hidden';
    var c = charName();
    $('#fbCtx').innerHTML = c ? 'Прикрепится автоматически: персонаж <b></b> и ссылка на страницу.' : '';
    if (c) $('#fbCtx b').textContent = c;
    try { if (!$('#fbText').value) $('#fbText').value = sessionStorage.getItem(DRAFT) || ''; } catch (e) { /* ок */ }
    if (!($('#fbStatus').classList.contains('ok') && leftSec())) status('');
    sync();
    clearInterval(timer); timer = setInterval(sync, 30000);
    setTimeout(function () { (leftSec() ? $('.close-btn', el) : $('#fbText')).focus(); }, 30);
    // сервер знает лимит точнее (очищенный браузер, другое устройство в той же сети)
    fetch(URL_, { method: 'GET' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (j && typeof j.retryAfter === 'number') { if (j.retryAfter > 0) setNext(j.retryAfter); else if (leftSec()) try { localStorage.removeItem(LS); } catch (e) { /* ок */ } sync(); }
    }).catch(function () { /* проверим при отправке */ });
  }

  function close() {
    var el = $('#feedback'); if (!el || el.hidden) return;
    el.hidden = true; clearInterval(timer);
    if ($('#modal').hidden && $('#editor').hidden) document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function send(e) {
    e.preventDefault();
    var el = $('#feedback'), text = $('#fbText').value.trim();
    if (text.length < MIN || leftSec() || el.dataset.busy === '1') { sync(); return; }
    var checked = $('input[name=fbKind]:checked', el);
    var payload = {
      kind: checked ? checked.value : 'other',
      text: text,
      name: $('#fbName').value.trim(),
      character: charName(),
      page: /^https?:/.test(location.protocol) ? location.href : '',
      website: $('#fbHp').value
    };
    el.dataset.busy = '1'; $('#fbSend').textContent = 'Отправка…'; status('Отправляю…'); sync();
    fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, code: r.status, j: j }; }); })
      .then(function (res) {
        if (res.j && res.j.retryAfter) setNext(res.j.retryAfter);
        if (!res.ok) throw new Error(res.j && res.j.error ? res.j.error : 'ошибка ' + res.code);
        $('#fbText').value = '';
        try { sessionStorage.removeItem(DRAFT); } catch (x) { /* ок */ }
        status('Спасибо! Отзыв отправлен' + (res.j.number ? ' (№' + res.j.number + ')' : '') + '.', 'ok');
      })
      .catch(function (err) {
        var msg = err && err.message && !/Failed to fetch|NetworkError|Load failed/i.test(err.message) ? err.message : 'Нет связи с сервером отзывов. Попробуй позже, текст сохранён.';
        status(msg, 'err');
      })
      .then(function () {
        el.dataset.busy = ''; $('#fbSend').textContent = 'Отправить'; sync();
        if (leftSec() > 0 && $('#fbStatus').classList.contains('ok')) {
          var s = $('#fbStatus'); s.textContent += ' Следующий можно через ' + human(leftSec()) + '.';
        }
      });
  }

  function init() {
    var btn = $('#btnFeedback');
    if (!btn || !URL_) return;
    btn.hidden = false;
    btn.addEventListener('click', open);
    document.addEventListener('click', function (e) { if (e.target.closest('[data-fclose]')) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('#feedback') && !$('#feedback').hidden) { e.stopImmediatePropagation(); close(); } }, true);
    document.addEventListener('input', function (e) {
      if (e.target.id !== 'fbText') return;
      try { sessionStorage.setItem(DRAFT, e.target.value); } catch (x) { /* ок */ }
      if ($('#fbStatus').classList.contains('err') || $('#fbStatus').classList.contains('ok')) status('');
      sync();
    });
    document.addEventListener('submit', function (e) { if (e.target.closest('#feedback')) send(e); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
