/*
 * ai-import.js — «Заполнить с ИИ»: запрос для нейросети и разбор её ответа. Без DOM, проверяется в Node.
 *
 *   RPAiImport.prompt(anketa, rules) -> текст запроса (формат, правила сервера, анкета)
 *   RPAiImport.parse(text)           -> объект из ответа ИИ (терпит текст вокруг, ```json, «умные» кавычки, лишние запятые)
 *   RPAiImport.convert(raw, rules, anketa?) -> { character, missing: [], warnings: [], notes: [] }
 *   RPAiImport.merge(base, character) -> персонаж: base, в котором заменено найденное в анкете
 *
 * Ответ ИИ — недоверенные данные: берём только известные поля, приводим типы, картинки и ссылки не принимаем.
 */
(function (root) {
  'use strict';

  var E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.RPEngine;

  /* ================= запрос ================= */

  function listOf(map, fn) { return Object.keys(map).filter(Boolean).map(function (k) { return '"' + k + '" — ' + fn(map[k]); }).join('; '); }

  var TEMPLATE = {
    name: 'Имя', gift: null,
    attribute: { name: 'Название', description: 'Описание атрибута', classification: 'universal' },
    stats: { punch: 1000, lift: 200, speed: 20, reaction: 200, stamina: 100 },
    weightKg: null, awakenings: 0, ap: 0, sp: 0,
    styles: [{ name: 'Название стиля', strikeType: 'pierce' }],
    traits: [{ name: 'Название трейта', description: 'Что даёт' }],
    abilities: [{ id: 'a1', parentId: null, name: 'Название', description: 'Текст с метками', pros: [], cons: [], entryCost: 20, upkeepCost: 5, upkeepNote: 'за пост', fixedCost: false, persona: false, ap: 0 }],
    buffs: [{ label: 'Название эффекта', source: 'attribute', mode: 'passive', stat: 'reaction', type: 'buff', percent: 40, max: null, scope: 'all' }],
    notes: ['Чего не нашлось в анкете или что стоит проверить']
  };

  function prompt(anketa, rules) {
    var A = rules.abilities;
    anketa = String(anketa || '').trim();
    return [
      'Перенеси анкету РП-персонажа в JSON для сайта с карточками персонажей. Прочитай анкету целиком и ответь ОДНИМ блоком кода с JSON, без текста до и после него.',
      '',
      '## Главные правила',
      '1. Ничего не выдумывай. Чего нет в анкете, то null (для списков — []). В notes — не больше 8 коротких строк: только то, что игроку надо проверить или добавить самому.',
      '2. Числа пиши без единиц и пробелов: 1000, а не "1000 кг"; дробные через точку: 2.5.',
      '3. stats — БАЗОВЫЕ значения персонажа, без бонусов. Если в анкете есть только значения уже с бонусами, запиши их и предупреди в notes.',
      '4. Бонусы к статам самого персонажа (от атрибута, трейтов, стиля, артефактов) клади в buffs, каждый бонус один раз. Сам ничего не умножай: сайт посчитает.',
      '5. Описания переноси ДОСЛОВНО и целиком: все предложения, формулы, примеры, списки, траты. Не пересказывай, не сокращай и не улучшай текст. Меняй только отдельные числа на метки (см. ниже). Если вынес что-то в отдельное поле (например, трату стамины), в описании это тоже оставь. Убирай только служебные значки Discord вроде :16arrow:.',
      '6. JSON должен быть правильным: ключи как в образце, двойные кавычки, без комментариев и лишних запятых. Внутри текста используй кавычки «ёлочки», перенос строки пиши как \\n.',
      '',
      '## Образец',
      '```json',
      JSON.stringify(TEMPLATE, null, 2),
      '```',
      'Значения в образце — только пример формата, в ответ их не копируй.',
      '',
      '## Поля',
      '- stats: punch — сила удара, кг; lift — сила на подъём, кг; speed — скорость, км/ч; reaction — реакция, мс (меньше — лучше); stamina — стамина, % (обычно 100).',
      '- gift — одарённость, только если она прямо названа в анкете: ' + listOf(rules.gifts, function (g) { return g.short; }) + '. Её эффект сайт добавит сам, в buffs не пиши.',
      '- attribute.classification: ' + listOf(A.classifications, function (c) { return c.label; }) + '. Если не указана — "universal".',
      '- stats.stamina — базовая, обычно 100. «Общий объём 300%» или «выносливость +200%» — это бонус: в stats 100, а в buffs stamina 200.',
      '- attribute.description — общее описание атрибута, если оно дано отдельно от способностей, иначе null.',
      '- ap — ОБЩЕЕ число AP персонажа, вместе с вложенными в приёмы (если даны «без приёмов» и «с ними», бери с ними). sp — очки боевого искусства. awakenings — число физических пробуждений. weightKg — вес, кг.',
      '- styles — боевые искусства. strikeType — чем в основном бьёт: ' + listOf(rules.strike.types, function (t) { return t.label; }) + '; не ясно — null.',
      '- abilities — способности и приёмы атрибута, не больше ' + A.max + '. Одна способность анкеты — одна запись, сам её на части не дели. ap — очки AP, вложенные именно в эту способность.',
      '- pros и cons заполняй, ТОЛЬКО пунктами, которые анкета сама помечает как плюс или минус: словом («Плюсы», «Минус», «Недостатки»…), знаком «+ …» или значком Discord вроде :37plus:, :38minus:. Бери их дословно. Плюсы и минусы всего атрибута запиши к его основной способности, даже если их бонус уже есть в buffs. Плюсы и минусы трейтов остаются в описании трейта. Где пометок нет, оставь [] и []. Не выводи плюсы и минусы из описания сам, даже если они кажутся очевидными: ограничения и выгоды из текста остаются в description.',
      '- entryCost — трата стамины на применение, %; upkeepCost — на поддержание, %; upkeepNote — как часто («за пост»). Есть два случая. Обычная трата: пиши ИЗНАЧАЛЬНОЕ значение и fixedCost: false — сайт сам снизит её от AP; сниженные значения и «предел» из анкеты не бери. Трата с пометкой «фиксировано»: пиши значение, до которого она снижается, и fixedCost: true. Пример: «20% / 5%, после прокачки 20% / 2%, фиксировано» → 20, 2, true; «45%, снижается максимум до 25% (фиксировано)» → 25, true; «30%, поддержание 5%» и ниже «5% и 0.5% (предел)» → 30, 5, false. Разные траты в бою и вне боя — бери боевую. Несколько действий с разными тратами — бери основное (первое), остальные оставь в описании. Не указана — null.',
      '- Подспособность (часть другой способности): отдельная запись, в parentId — id основной.',
      '- persona: true — только для олицетворения атрибута, оно одно.',
      '',
      '## buffs',
      'Только бонусы, которые действуют на самого персонажа постоянно или всё время, пока включён режим. Бонус приёма или режима, который включают в бою, — mode "active". Разовый эффект (например, на 1 пост), эффект с условием (ночью, в тумане) или по формуле в buffs не клади: оставь в описании и упомяни в notes. Если у бонуса есть обычное значение и усиленное по условию, запиши только обычное.',
      'Одна запись — один стат. Эффект меняет несколько статов — сделай несколько записей с одинаковым label.',
      '- stat: "punch", "lift", "speed", "reaction", "stamina", "all" (удар, подъём, скорость и реакция сразу), "durability" (прочность), "attrPower" (сила атрибута), "artPower" (сила боевого искусства).',
      '- percent — всегда положительное число процентов: +40% → 40; ×2.5 → 150; «в 2 раза» → 100. Ослабление: type "debuff", сила та же: ÷1.5 → 50.',
      '- mode: "passive" — действует всегда; "active" — включается в бою; "gradual" — растёт каждый пост: percent — сколько за пост, max — потолок в %.',
      '- source: ' + listOf(rules.buffSources, function (s) { return s.label; }) + '. "external" — только от других людей.',
      '- scope — только для attrPower и artPower: "all", "radius", "power", "speed".',
      '',
      '## Метки в описаниях, плюсах и минусах способностей',
      'Когда сила, скорость и т. п. у способности зависят от статов персонажа, вместо числа поставь метку, сайт покажет готовое значение:',
      '- {сила 50%}, {подъём 50%}, {скорость 50%}, {реакция 50%}, {прочность 50%}, {все 50%}. Процент — это прибавка к стату: {сила 50%} = сила персонажа ×1.5. Процент из анкеты переписывай как есть.',
      '- Если дан множитель: «в 2,5 раза сильнее» → {сила x2.5}; «равна силе персонажа» → {сила x1}; «половина силы» → {сила x0.5}.',
      '- В подспособности число — доля от основной способности: {сила 0.5} — половина её силы.',
      '- Эффект на других: {бафф 20%}, {дебафф 20%}, на все статы цели {бафф все 20%}, {дебафф все 20%}, на силу атрибута {дебафф атрибута 20%}, боевого искусства {дебафф би 20%}.',
      '- Примеры: «снижает все физические характеристики врагов на 30%» → «снижает все физические характеристики врагов на {дебафф все 30%}»; «скорость облака x1.5 от её скорости» → «скорость облака {скорость x1.5} от её скорости».',
      '- Числа с единицами внутри формул и примеров расчёта оберни так: {= 360 кг}, {= 20 км/ч} — тогда сайт их не изменит. Остальные числа в формулах не трогай.',
      '- Шанс на кубике: {d6 2} — успех на 2 гранях из 6; {d100 30} — 30 из 100.',
      '- Если в анкете видно «было → стало» от прокачки: {сила 50% → 80%}.',
      '- Расстояния, температуру, массу и время пиши обычным текстом: 15 м, 300 °C, 20 кг, 3 поста.',
      '- Других меток не придумывай. Бонус к статам самого персонажа — в buffs, а в описании оставь обычным текстом.',
      '',
      '## Анкета',
      anketa ? '<анкета>\n' + anketa + '\n</анкета>' : 'Анкета приложена к этому сообщению файлом или придёт следующим сообщением. Если её нет, попроси прислать и пока ничего не заполняй.',
      '',
      '## Перед ответом проверь',
      '- в pros и cons только пункты, помеченные в анкете как плюс или минус, и ни один такой пункт атрибута не потерян;',
      '- описания дословные, ничего не выпало: траты, формулы, примеры на месте;',
      '- траты: обычные — изначальные, с пометкой «фиксировано» — конечные и fixedCost: true;',
      '- ответ — один блок JSON.'
    ].join('\n');
  }

  /* ================= разбор ответа ================= */

  /** Достаёт из текста первый объект JSON. tolerant — чинит частые огрехи чатов. null — объект не закрыт. */
  function extract(s, start, tolerant) {
    var out = '', depth = 0, inStr = false;
    for (var i = start; i < s.length; i++) {
      var c = s[i];
      if (inStr) {
        if (c === '\\') { out += c + (s[++i] || ''); continue; }
        if (c === '"' || (tolerant && c === '”' && inStr === '“')) {
          if (tolerant && !/^\s*([,:}\]]|$)/.test(s.slice(i + 1, i + 40))) { out += c === '"' ? '\\"' : c; continue; }   // кавычка внутри текста, а не конец строки
          inStr = false; out += '"'; continue;
        }
        if (tolerant && c < ' ') { out += c === '\n' ? '\\n' : c === '\t' ? '\\t' : ''; continue; }   // настоящий перенос строки внутри текста
        out += c; continue;
      }
      if (c === '"' || (tolerant && (c === '“' || c === '”'))) { inStr = c === '"' ? '"' : '“'; out += '"'; continue; }
      if (tolerant && c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
      if (tolerant && c === ',' && /^\s*[}\]]/.test(s.slice(i + 1))) continue;   // лишняя запятая
      if (tolerant && c === ' ') { out += ' '; continue; }
      if (c === '{' || c === '[') depth++;
      if (c === '}' || c === ']') depth--;
      out += c;
      if (depth === 0) return out;
    }
    return null;
  }

  function parse(text) {
    var s = String(text || '').replace(/^﻿/, '');
    if (!s.trim()) throw new Error('Вставь сюда ответ ИИ.');
    // метки вида {сила 50%} в обычном тексте не путаем с началом JSON: после скобки должен идти ключ в кавычках
    var m = /\{\s*["“”]\s*[^"“”\n]{1,40}["“”]\s*:/.exec(s);
    if (!m) throw new Error('В ответе нет данных для сайта. Напиши ИИ: «Ответь одним блоком JSON по образцу» — и вставь новый ответ целиком.');
    var strict = extract(s, m.index, false), obj = null;
    if (strict) { try { obj = JSON.parse(strict); } catch (e) { obj = null; } }
    if (!obj) {
      var soft = extract(s, m.index, true);
      if (soft) { try { obj = JSON.parse(soft); } catch (e) { obj = null; } }
      if (!obj && !strict && !soft) throw new Error('Ответ обрывается на середине. Напиши ИИ: «Пришли JSON ещё раз целиком, одним блоком» — и вставь его полностью.');
    }
    if (!obj) throw new Error('В ответе ошибка записи. Напиши ИИ: «Исправь JSON, он не читается, и пришли целиком» — и вставь новый ответ.');
    if (obj.character && typeof obj.character === 'object') obj = Object.assign({ notes: obj.notes }, obj.character);
    if (!obj.stats && !obj.abilities && !obj.name && !obj.attribute) throw new Error('Это не карточка персонажа: нет ни имени, ни статов, ни способностей. Проверь, что скопирован ответ на запрос с сайта.');
    return obj;
  }

  /* ================= приведение к формату сайта ================= */

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function str(v, max) { return (typeof v === 'string' || typeof v === 'number' ? String(v) : '').trim().slice(0, max || 300); }
  /** Число из ответа: 1000, "1 000 кг", "2,5", "1,000". Нет числа — null. */
  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    var s = v.replace(/(\d)[\s  ](?=\d{3}(?!\d))/g, '$1').replace(/−/g, '-'), m = /-?\d+(?:[.,]\d+)*/.exec(s);
    if (!m) return null;
    var t = /^-?[1-9]\d{0,2}(,\d{3})+$/.test(m[0]) ? m[0].replace(/,/g, '') : m[0].replace(',', '.');
    var x = parseFloat(t); return isFinite(x) ? x : null;
  }
  function pos(v) { var x = num(v); return x === null ? null : Math.max(0, x); }
  function low(v) { return str(v).toLowerCase().replace(/ё/g, 'е'); }
  /** Ключ справочника по ключу или русскому названию. undefined — не узнали. */
  function pick(v, map, words) {
    var s = low(v); if (!s) return null;
    var found = Object.keys(map).filter(function (k) { return k && (low(k) === s || [map[k].label, map[k].short].some(function (x) { return x && low(x) === s; })); })[0];
    return found || (words && words[s]) || undefined;
  }
  var STAT_WORDS = { 'удар': 'punch', 'сила': 'punch', 'сила удара': 'punch', 'подъем': 'lift', 'сила на подъем': 'lift', 'скорость': 'speed', 'реакция': 'reaction', 'стамина': 'stamina', 'выносливость': 'stamina', 'все': 'all', 'все статы': 'all', 'прочность': 'durability', 'сила атрибута': 'attrPower', 'сила боевого искусства': 'artPower', 'сила би': 'artPower' };
  var MODE_WORDS = { 'пассивный': 'passive', 'пассив': 'passive', 'активный': 'active', 'актив': 'active', 'постепенный': 'gradual' };
  var SOURCE_WORDS = { 'трейт': 'trait', 'артефакт': 'artifact', 'боевое искусство': 'style', 'саппорт': 'external' };

  var ROLL = /^\{\s*(?:(?:ролл|roll|бросок)\s*)?[dдк]\d+[\s:]+\d+(?:\s*(?:→|->|=>|>)\s*\d+)?\s*\}$/i;
  /** Метки, которые сайт не поймёт (останутся на экране как текст). */
  function badTags(text, rules) {
    var A = rules.abilities;
    return (String(text || '').match(/\{[^{}]*\}/g) || []).filter(function (t) {
      if (/^\{\s*[=~]/.test(t) || ROLL.test(t)) return false;
      return !E.parseAbilityText(t, A.stats, A.effects, A.allStats).some(function (s) { return s.token; });
    });
  }

  var STAT_LIST = [['punch', 'сила удара'], ['lift', 'сила на подъём'], ['speed', 'скорость'], ['reaction', 'реакция'], ['stamina', 'стамина']];

  /* ---------- сверка с анкетой ---------- */

  function low2(t) { return String(t || '').toLowerCase().replace(/ё/g, 'е'); }
  function stems(t) { return (low2(t).match(/[a-zа-я]{4,}/g) || []).map(function (w) { return w.slice(0, 5); }); }
  function dictOf(t) { var d = {}; stems(t).forEach(function (x) { d[x] = 1; }); return d; }
  /** Какая доля слов текста встречается в словаре (0…1). */
  function overlap(text, dict) { var w = stems(text); return w.length ? w.filter(function (x) { return dict[x]; }).length / w.length : 0; }

  /* плюс или минус в начале строки: «Плюсы:», «Минус», Plus, «+ …», «[-]», ➕ и значки Discord :37plus: / :lowminus: */
  var MARK = /^[\sㅤ​>*_`•·—–-]*(?::[^\s:]*(?:plus|minus)[^\s:]*:|<a?:\w*(?:plus|minus)\w*:\d+>|(?:plus|minus|pros|cons)(?![a-z])|(?:плюс|минус)[а-я]*(?![а-я])|➕|➖|\[\s*[+\-−–]\s*\]|\+\s+(?=[^\d\s]))/i;
  /* заголовок с двоеточием в любом месте строки или отдельной строкой */
  var WORDS = '(?:плюсы?|минусы?|преимущества|достоинства|недостатки|слабости|сильные стороны|слабые стороны)';
  var INLINE = new RegExp('(?:^|[^а-я])' + WORDS + '\\s*:', 'i'), HEAD = new RegExp('^[^а-яa-z]*' + WORDS + '[^а-яa-z]*$', 'i');
  /** Куски анкеты, которые она сама называет плюсами или минусами. */
  function markedParts(anketa) {
    // low2 не меняет длину строк, поэтому куски режем из исходного текста: его увидит игрок
    var raw = String(anketa || '').split(/\r?\n/), lines = raw.map(low2), out = [];
    lines.forEach(function (ln, i) {
      var head = HEAD.test(ln), m = MARK.exec(ln) || INLINE.exec(ln);
      if (!head && !m) return;
      var rest = head ? '' : raw[i].slice(m.index + m[0].length);
      if (stems(rest).length) { out.push(rest); return; }
      for (var j = i + 1, got = false; j < lines.length && j <= i + 20; j++) {   // заголовок: пункты идут строками ниже
        if (!lines[j].trim()) { if (got) break; continue; }
        if (HEAD.test(lines[j]) || MARK.test(lines[j])) break;
        out.push(raw[j]); got = true;
      }
    });
    return out;
  }
  /**
   * Нейросети любят выводить плюсы и минусы из описания. Оставляем только пункты, которые анкета сама так называет,
   * и показываем, если настоящий плюс или минус потерялся. Анкеты в поле нет (приложена файлом) или она от другого
   * персонажа — проверить нельзя, только предупреждаем.
   */
  function checkProsCons(c, anketa, warnings) {
    var list = c.abilities, withPc = list.filter(function (a) { return a.pros.length || a.cons.length; });
    var dict = dictOf(anketa), known = list.filter(function (a) { return overlap(a.description || a.name, dict) >= 0.6; }).length;
    if (!list.length || known * 2 < list.length) {
      if (withPc.length) warnings.push('Плюсы и минусы: проверь, что они есть в анкете, лишние удали: «' + withPc.map(function (a) { return a.name; }).join('», «') + '».');
      return;
    }
    var parts = markedParts(anketa), dicts = parts.map(dictOf), gone = 0;
    var real = function (x) { var ok = dicts.some(function (d) { return overlap(x, d) >= 0.6; }); if (!ok) gone++; return ok; };
    list.forEach(function (a) { a.pros = a.pros.filter(real); a.cons = a.cons.filter(real); });
    if (gone) warnings.push('ИИ сам придумал плюсы и минусы, в анкете они так не названы. Убрал: ' + gone + '.');
    var all = dictOf([c.attribute.description].concat(c.traits.map(function (t) { return t.description; }), list.map(function (a) { return [a.description].concat(a.pros, a.cons).join(' '); })).join(' '));
    var lost = parts.filter(function (t) { return stems(t).length > 2 && overlap(t, all) < 0.6; });
    if (lost.length) warnings.push('ИИ пропустил плюсы или минусы из анкеты, добавь их сам: «' + lost.slice(0, 6).map(function (t) { t = t.trim().replace(/\s+/g, ' '); return t.length > 70 ? t.slice(0, 70) + '…' : t; }).join('», «') + '».');
  }

  /** anketa — текст анкеты, если игрок вставил его на сайте (для сверки). */
  function convert(raw, rules, anketa) {
    var missing = [], warnings = [], seq = 0, stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    function uid() { return 'ai' + stamp + (seq++).toString(36); }
    function choose(v, map, words, def, what) {
      var k = pick(v, map, words);
      if (k === undefined) warnings.push(what + ': не понял значение «' + str(v, 60) + '», оставил по умолчанию.');
      return k || def;
    }
    var at = isObj(raw.attribute) ? raw.attribute : { name: raw.attribute }, st = isObj(raw.stats) ? raw.stats : {};
    var c = {
      name: str(raw.name, 120),
      gift: choose(raw.gift, rules.gifts, null, '', 'Одарённость'),
      attribute: { name: str(at.name, 120), description: str(at.description, 8000), classification: choose(at.classification, rules.abilities.classifications, null, '', 'Классификация атрибута'), entryCost: null, upkeepCost: null, upkeepIntervalMin: null },
      stats: {}, styles: [], traits: [], abilities: [], buffs: [], art: null
    };
    if (!c.name) missing.push('имя');
    if (!c.attribute.name) missing.push('название атрибута');
    // чего нет в анкете, в stats не кладём: форма оставит своё значение
    STAT_LIST.forEach(function (s) { var v = pos(st[s[0]]); if (v === null) missing.push(s[1]); else c.stats[s[0]] = v; });
    [['weightKg', 'вес'], ['ap', 'AP'], ['sp', 'SP'], ['awakenings', '']].forEach(function (f) {
      var v = pos(raw[f[0]]); if (v === null) { if (f[1]) missing.push(f[1]); } else c[f[0]] = f[0] === 'awakenings' ? Math.floor(v) : v;
    });

    c.styles = arr(raw.styles).map(function (s) { return isObj(s) ? s : { name: s }; }).filter(function (s) { return str(s.name); }).slice(0, 12)
      .map(function (s) { return { name: str(s.name, 160), strikeType: choose(s.strikeType, rules.strike.types, null, '', 'Тип удара у стиля «' + str(s.name, 60) + '»') }; });
    c.traits = arr(raw.traits).map(function (t) { return isObj(t) ? t : { name: t }; }).filter(function (t) { return str(t.name); }).slice(0, rules.maxTraits || 60)
      .map(function (t) { return { name: str(t.name, 160), description: str(t.description, 4000) }; });

    /* способности: id выдаём свои, связи «подспособность → основная» переносим по id или названию */
    var src = arr(raw.abilities).filter(function (a) { return isObj(a) && str(a.name); }), max = rules.abilities.max;
    if (src.length > max) { warnings.push('Способностей ' + src.length + ', а сайт вмещает ' + max + ': не вошли «' + src.slice(max).map(function (a) { return str(a.name, 40); }).join('», «') + '».'); src = src.slice(0, max); }
    var ids = src.map(uid);
    function findParent(a, i) {
      var p = low(a.parentId); if (!p) return -1;
      var ix = -1; src.forEach(function (x, j) { if (ix === -1 && j !== i && (low(x.id) === p || low(x.name) === p)) ix = j; });
      if (ix === -1) warnings.push('«' + str(a.name, 60) + '»: не нашёл основную способность, записал отдельной.');
      return ix;
    }
    var parent = src.map(findParent);
    parent.forEach(function (p, i) {   // кольцо «A внутри B внутри A» разрываем
      var seen = {}, j = i; while (j !== -1 && !seen[j]) { seen[j] = 1; j = parent[j]; }
      if (j !== -1) parent[i] = -1;
    });
    c.abilities = src.map(function (a, i) {
      var list = function (v) { return (typeof v === 'string' ? [v] : arr(v)).map(function (x) { return str(x, 4000); }).filter(Boolean).slice(0, 30); };
      var o = { id: ids[i], parentId: parent[i] === -1 ? '' : ids[parent[i]], name: str(a.name, 160), description: str(a.description, 20000), pros: list(a.pros), cons: list(a.cons),
        entryCost: pos(a.entryCost), upkeepCost: pos(a.upkeepCost), upkeepNote: str(a.upkeepNote, 120), fixedCost: a.fixedCost === true, persona: a.persona === true && parent[i] === -1, ap: pos(a.ap) || 0, images: [] };
      var bad = badTags([o.description].concat(o.pros, o.cons).join('\n'), rules);
      if (bad.length) warnings.push('«' + o.name + '»: сайт не знает ' + (bad.length > 1 ? 'метки ' : 'метку ') + bad.slice(0, 5).join(', ') + ' — исправь в описании.');
      return o;
    });
    checkProsCons(c, anketa, warnings);
    if (c.stats.stamina > 100) warnings.push('Стамина ' + c.stats.stamina + '% записана как базовая. Если это итог с бонусами, впиши 100, а прибавку добавь в бафы.');

    /* бафы: одинаковые название, источник и режим — один эффект в форме */
    var statMap = Object.assign({ all: { label: 'Все физические' } }, rules.stats, rules.modifiers), groups = {}, lost = 0;
    arr(raw.buffs).filter(isObj).slice(0, 120).forEach(function (b) {
      var label = str(b.label, 160), stat = pick(b.stat, statMap, STAT_WORDS), p = num(b.percent);
      if (!stat || !p) { lost++; warnings.push('Бафф «' + (label || 'без названия') + '»: ' + (!stat ? 'не понял, какой стат он меняет' : 'нет процента') + ' — добавь вручную.'); return; }
      var mode = choose(b.mode, { passive: {}, active: {}, gradual: {} }, MODE_WORDS, 'passive', 'Режим баффа «' + label + '»');
      var source = choose(b.source, rules.buffSources, SOURCE_WORDS, 'attribute', 'Источник баффа «' + label + '»');
      var gk = [label.toLowerCase(), source, mode].join('|'), id = uid();
      var scoped = rules.modifiers[stat] && rules.modifiers[stat].scoped;
      var o = { id: id, group: label ? (groups[gk] = groups[gk] || id) : id, label: label, mode: mode, stat: stat, percent: Math.abs(p), type: p < 0 || /debuff|деба/.test(low(b.type)) ? 'debuff' : 'buff',
        source: source, layer: E.layerOf({ source: source }), scope: scoped ? (pick(b.scope, rules.scopes) || 'all') : 'all', enabled: true };
      if (mode === 'gradual') o.max = pos(b.max) || 0;
      c.buffs.push(o);
    });
    var notes = (typeof raw.notes === 'string' ? [raw.notes] : arr(raw.notes)).map(function (x) { return str(x, 500); }).filter(Boolean).slice(0, 20);
    return { character: c, missing: missing, warnings: warnings, notes: notes };
  }

  /**
   * Накладывает данные из анкеты на base (пустой шаблон или уже готового персонажа): меняется только то, что нашлось.
   * Арт остаётся; картинки способностей переходят по совпавшему названию.
   */
  function merge(base, c) {
    var o = JSON.parse(JSON.stringify(base)), old = o.abilities || [];
    ['name', 'gift', 'ap', 'sp', 'weightKg', 'awakenings'].forEach(function (k) { if (c[k] !== undefined && c[k] !== '') o[k] = c[k]; });
    o.attribute = o.attribute || {}; o.stats = Object.assign({}, o.stats, c.stats);
    ['name', 'description', 'classification'].forEach(function (k) { if (c.attribute[k]) o.attribute[k] = c.attribute[k]; });
    ['styles', 'traits', 'buffs', 'abilities'].forEach(function (k) { if (c[k].length) o[k] = c[k]; });
    if (c.abilities.length) o.abilities = c.abilities.map(function (a) {
      var was = old.filter(function (x) { return low(x.name) === low(a.name); })[0];
      return was && was.images && was.images.length ? Object.assign({}, a, { images: was.images }) : a;
    });
    return o;
  }

  var api = { prompt: prompt, parse: parse, convert: convert, merge: merge, badTags: badTags, num: num };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RPAiImport = api;
})(typeof window !== 'undefined' ? window : this);
