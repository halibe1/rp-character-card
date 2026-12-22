/*
 * ai-fill.js — окно «Заполнить с ИИ»: три шага (скопировать запрос → спросить ИИ → вставить ответ).
 * Запрос и разбор ответа — в ai-import.js. Сайт сам никуда ничего не отправляет: игрок копирует текст руками.
 *
 *   RPAiFill.open({ rules, current: { name, template } | null, onApply(result, target) })   target: 'new' | 'current'
 */
(function () {
  'use strict';

  var U = window.RPUtil, $ = U.$, $$ = U.$$, esc = U.esc, AI = window.RPAiImport;
  var KEY_A = 'rp-ai-anketa', KEY_R = 'rp-ai-answer';   // на телефоне вкладка может перезагрузиться, пока игрок в чате
  var CHATS = [['ChatGPT', 'https://chatgpt.com/'], ['Claude', 'https://claude.ai/new'], ['Gemini', 'https://gemini.google.com/app'], ['DeepSeek', 'https://chat.deepseek.com/']];
  var ctx = null, el = null, result = null, fixText = '', lastFocus = null, timer = null;

  function load(k) { try { return sessionStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function save(k, v) { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch (e) { /* ок */ } }

  function step(n, title, body) { return '<section class="ai-step"><span class="ai-n" aria-hidden="true">' + n + '</span><div class="ai-c"><h3>' + title + '</h3>' + body + '</div></section>'; }

  function build() {
    el = document.createElement('div');
    el.className = 'modal ai-modal'; el.id = 'aiFill'; el.hidden = true;
    el.innerHTML = '<div class="modal-backdrop" data-aiclose></div>' +
      '<div class="modal-box panel ai-box" role="dialog" aria-modal="true" aria-labelledby="aiTitle">' +
      '<div class="modal-head"><h2 class="editor-title" id="aiTitle">Заполнить с ИИ</h2><button type="button" class="close-btn" data-aiclose aria-label="Закрыть">✕</button></div>' +
      '<div class="modal-body ai-body">' +
      '<p class="ai-lead">Есть анкета? Нейросеть прочитает её и заполнит карточку за тебя: статы, способности, трейты и бафы. Подойдёт любой чат, хватит бесплатного.</p>' +
      step(1, 'Вставь анкету и скопируй запрос',
        '<label class="sr-only" for="aiAnketa">Текст анкеты</label><textarea id="aiAnketa" rows="5" placeholder="Вставь сюда текст анкеты целиком: статы, атрибут, способности, трейты, стиль боя…"></textarea>' +
        '<div class="ai-row"><button type="button" class="mini-btn accent big" id="aiCopy">Скопировать запрос</button><span class="ai-ok" id="aiCopied" role="status" aria-live="polite"></span></div>' +
        '<p class="ai-hint">Анкета в файле или на скриншотах? Оставь поле пустым, скопируй запрос и приложи файл прямо в чате.</p>' +
        '<details class="ai-more" id="aiPromptBox"><summary>Посмотреть запрос</summary><p class="ai-hint">Запрос на английском: так нейросети точнее следуют правилам. Имя, описания и названия останутся на языке анкеты.</p><textarea id="aiPrompt" rows="8" readonly aria-label="Текст запроса"></textarea></details>') +
      step(2, 'Отправь запрос нейросети',
        '<p class="ai-hint">Открой любой чат, вставь запрос и отправь. Запрос длинный, так и надо: в нём правила сервера и формат сайта.</p>' +
        '<div class="ai-row">' + CHATS.map(function (c) { return '<a class="mini-btn" href="' + c[1] + '" target="_blank" rel="noopener noreferrer">' + c[0] + ' ↗</a>'; }).join('') + '</div>' +
        '<p class="ai-hint">В ответ придёт блок с кодом. Скопируй его кнопкой «Копировать» в углу блока.</p>') +
      step(3, 'Вставь ответ сюда',
        '<label class="sr-only" for="aiAnswer">Ответ нейросети</label><textarea id="aiAnswer" rows="5" spellcheck="false" placeholder="Вставь ответ целиком, вместе со скобками { }"></textarea>' +
        '<div id="aiResult" role="status" aria-live="polite"></div>') +
      '<details class="ai-more ai-help"><summary>Если что-то не получилось</summary><ul>' +
      '<li><b>ИИ ответил обычным текстом.</b> Напиши ему: «Ответь одним блоком JSON по образцу».</li>' +
      '<li><b>Ответ обрывается.</b> Напиши: «Пришли JSON ещё раз целиком, одним блоком».</li>' +
      '<li><b>Числа не те.</b> Поправь их в форме перед сохранением или напиши ИИ, что исправить, и вставь новый ответ.</li>' +
      '<li><b>Чат пишет, что текст слишком длинный.</b> Попробуй другой чат из списка.</li>' +
      '</ul></details>' +
      '<p class="ai-hint">Сайт никуда не отправляет твою анкету: ты сам копируешь её в чат, который выбрал.</p>' +
      '</div></div>';
    document.body.appendChild(el);
    el.addEventListener('click', onClick);
    $('#aiAnketa', el).addEventListener('input', function () { save(KEY_A, this.value); $('#aiCopied', el).textContent = ''; fillPrompt(); clearTimeout(timer); timer = setTimeout(check, 250); });
    $('#aiAnswer', el).addEventListener('input', function () { save(KEY_R, this.value); clearTimeout(timer); timer = setTimeout(check, 250); });
    $('#aiPromptBox', el).addEventListener('toggle', fillPrompt);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && el && !el.hidden) { e.stopImmediatePropagation(); close(); } }, true);
  }

  function promptText() { return AI.prompt($('#aiAnketa', el).value, ctx.rules); }
  function fillPrompt() { if ($('#aiPromptBox', el).open) $('#aiPrompt', el).value = promptText(); }

  /** Копирование: Clipboard API, иначе старый способ (file://, старые браузеры). */
  function copyText(t) {
    function old() {
      var ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.className = 'ai-offscreen';
      el.appendChild(ta); ta.select(); ta.setSelectionRange(0, t.length);
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      return ok ? Promise.resolve() : Promise.reject(new Error('copy'));
    }
    return navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(t).catch(old) : old();
  }
  function copy() {
    var out = $('#aiCopied', el), empty = !$('#aiAnketa', el).value.trim();
    copyText(promptText()).then(function () {
      out.className = 'ai-ok';
      out.textContent = empty ? '✓ Скопировано без анкеты: приложи её в чате' : '✓ Скопировано вместе с анкетой';
      $('#aiCopy', el).focus();
    }).catch(function () {
      var box = $('#aiPromptBox', el), ta = $('#aiPrompt', el); box.open = true; ta.value = promptText(); ta.focus(); ta.select();
      out.className = 'ai-ok err'; out.textContent = 'Браузер не дал скопировать. Текст выделен ниже, скопируй его сам.';
    });
  }

  function plural(n, one, few, many) { var a = n % 10, b = n % 100; return n + ' ' + (a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many); }
  function list(title, items, cls) { return items.length ? '<div class="ai-list ' + cls + '"><b>' + title + '</b><ul>' + items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>' : ''; }

  /** Кнопка «скопировать замечания»: игрок отправляет их в тот же чат и вставляет исправленный ответ. */
  function fixRow(problems) {
    fixText = problems.length ? AI.fixPrompt(problems) : '';
    return fixText ? '<div class="ai-row"><button type="button" class="mini-btn" id="aiFix">Скопировать замечания для ИИ</button><span class="ai-hint" id="aiFixed" role="status" aria-live="polite">Отправь их в тот же чат и вставь сюда новый ответ.</span></div>' : '';
  }
  function copyFix() {
    var out = $('#aiFixed', el);
    copyText(fixText).then(function () { out.textContent = '✓ Скопировано. Отправь в тот же чат и вставь сюда новый ответ.'; $('#aiFix', el).focus(); })
      .catch(function () { out.textContent = 'Браузер не дал скопировать. Перепиши замечания в чат сам.'; });
  }

  function check() {
    var box = $('#aiResult', el), text = $('#aiAnswer', el).value;
    result = null; fixText = '';
    if (!text.trim()) { box.innerHTML = ''; return; }
    try { result = AI.convert(AI.parse(text), ctx.rules, $('#aiAnketa', el).value); }
    catch (e) { box.innerHTML = '<div class="ai-res err">' + esc(e.message) + (e.ask ? fixRow([e.ask]) : '') + '</div>'; return; }
    var c = result.character, cur = ctx.current, S = ctx.rules.stats;
    var stats = Object.keys(c.stats).map(function (k) { return '<span class="tag">' + esc(S[k].label) + ' <b>' + U.fmt(c.stats[k], 1) + ' ' + esc(S[k].unit) + '</b></span>'; }).join('');
    var opt = function (v, title, sub, on) { return '<label class="ai-opt"><input type="radio" name="aiTarget" value="' + v + '"' + (on ? ' checked' : '') + '><span><b>' + title + '</b><small>' + sub + '</small></span></label>'; };
    box.innerHTML = '<div class="ai-res"><div class="ai-name">' + esc(c.name || 'Без имени') + (c.attribute.name ? ' <small>Атрибут · ' + esc(c.attribute.name) + '</small>' : '') + '</div>' +
      (stats ? '<div class="ai-tags">' + stats + '</div>' : '') +
      '<div class="ai-sum">' + [plural(c.abilities.length, 'способность', 'способности', 'способностей'), plural(c.buffs.length, 'бафф', 'бафа', 'бафов'), plural(c.traits.length, 'трейт', 'трейта', 'трейтов'), plural(c.styles.length, 'стиль боя', 'стиля боя', 'стилей боя')].join(' · ') + '</div>' +
      list('Проверь', result.warnings, 'warn') + fixRow(result.warnings) +
      (result.missing.length ? '<div class="ai-list"><b>Не нашлось в анкете</b><p>' + esc(result.missing.join(', ')) + '. Впиши в форме.</p></div>' : '') +
      list('Заметки ИИ', result.notes, '') +
      (cur ? '<div class="ai-opts" role="radiogroup" aria-label="Куда записать">' +
        opt('new', 'Новый персонаж', 'остальные не изменятся', !cur.template) +
        opt('current', cur.template ? 'Вместо пустой заготовки' : 'Обновить «' + esc(cur.name) + '»', cur.template ? '«' + esc(cur.name) + '» ещё не заполнен' : 'заменится то, что нашлось в анкете; арт и картинки останутся', !!cur.template) + '</div>' : '') +
      '<div class="ai-row"><button type="button" class="mini-btn accent big" id="aiApply">Открыть в форме</button><span class="ai-hint">ИИ может ошибиться. Проверь числа и нажми «Сохранить»: до этого ничего не запишется.</span></div></div>';
  }

  function onClick(e) {
    if (e.target.closest('[data-aiclose]')) { close(); return; }
    if (e.target.closest('#aiCopy')) { copy(); return; }
    if (e.target.closest('#aiFix')) { copyFix(); return; }
    if (e.target.closest('#aiApply') && result) {
      var t = $('input[name=aiTarget]:checked', el), r = result;
      close(); save(KEY_R, ''); $('#aiAnswer', el).value = ''; $('#aiResult', el).innerHTML = '';
      ctx.onApply(r, t ? t.value : 'new');
    }
  }

  function open(o) {
    ctx = o; if (!el) build();
    lastFocus = document.activeElement;
    $('#aiAnketa', el).value = load(KEY_A); $('#aiAnswer', el).value = load(KEY_R); $('#aiCopied', el).textContent = '';
    el.hidden = false; document.body.style.overflow = 'hidden';
    fillPrompt(); check();
    $('.ai-body', el).scrollTop = 0;
    $('#aiAnketa', el).focus({ preventScroll: true });
  }
  function close() {
    if (!el || el.hidden) return;
    el.hidden = true; document.body.style.overflow = '';
    if (lastFocus && lastFocus.isConnected) lastFocus.focus();
  }

  window.RPAiFill = { open: open };
})();
