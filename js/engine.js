/*
 * engine.js — вся математика правил сервера. Чистые функции, без DOM.
 * Работает в браузере (window.RPEngine) и в Node (module.exports).
 *
 * Итог по каждому показателю (характеристики, прочность, сила атрибута, сила боевого искусства):
 *   результат = база × трейты × боевое искусство × артефакты × атрибут × внешний
 *   Внутри одного источника проценты складываются, дебаффы вычитаются: +100% и −50% = +50% (×1,5).
 *   Если дебаффов у источника больше, он делит: +50% и −150% = −100% (÷2). Разные источники перемножаются.
 *   Реакция («меньше = лучше») — зеркально: баф делит мс, дебафф умножает.
 *   Бонус: { stat, percent, type?, layer?, scope?, mode, enabled?, source?, label? } — см. normBuff().
 *
 *   RPEngine.compute(character, rules, options) -> полный объект расчётов
 *   options = {
 *     mode: 'base' | 'passive' | 'active',
 *     wounds: [{ degree: 'heavy', stat: 'punch', enabled: true }],
 *     testBuff: { percent: 0, source: 'external' }   // тестовый внешний бафф (только режим active)
 *   }
 */
(function (root) {
  'use strict';

  var PHYS = ['punch', 'lift', 'speed', 'reaction'];
  var ALL = ['punch', 'lift', 'speed', 'reaction', 'stamina'];

  function r(x, d) { var p = Math.pow(10, d === undefined ? 1 : d); return Math.round(x * p) / p; }
  function n(x, d) { return x === null || x === undefined || !isFinite(x) ? '—' : String(r(x, d === undefined ? 2 : d)); }
  function kmhToMs(v) { return v / 3.6; }
  function msToKmh(v) { return v * 3.6; }
  function num(v, def) { v = parseFloat(v); return isFinite(v) ? v : def; }
  /** Физическое пробуждение: есть или нет. В данных 1 / 0; у старых персонажей могло быть и 2, 3. */
  function awakened(v) { return v === true || num(v, 0) > 0; }

  /* ---------- бонусы → множители ---------- */

  var FORMULA_ORDER = ['trait', 'style', 'artifact', 'attribute', '', 'external'];   // порядок множителей в формуле сервера ('' — бонусы без источника)

  /**
   * Слой бонуса. Артефакты и источник «Внешний» — всегда внешний слой, что бы ни было записано в layer
   * (у старых персонажей артефакты сохранены как internal).
   */
  function layerOf(b) { return b.layer === 'external' || b.source === 'artifact' || b.source === 'external' ? 'external' : 'internal'; }

  /**
   * Приводит запись бонуса из данных к единому виду.
   * Старые данные поддерживаются:
   *   нет layer  -> 'internal' (кроме артефактов и внешних, см. layerOf);
   *   нет type   -> знак процента (отрицательный = дебафф);
   *   нет scope  -> 'all'; нет enabled -> включён.
   */
  function normBuff(b) {
    var p = num(b.percent, 0);
    return {
      id: b.id, label: b.label || '', source: b.source || '', mode: b.mode, stat: b.stat,
      scope: b.scope || 'all',
      layer: layerOf(b),
      type: b.type === 'debuff' || b.type === 'buff' ? b.type : (p < 0 ? 'debuff' : 'buff'),
      magnitude: Math.abs(p),
      max: b.mode === 'gradual' ? Math.abs(num(b.max, 0)) : 0,
      enabled: b.enabled !== false,
      affectsLimit: b.affectsLimit === true
    };
  }
  function normalizeBuffs(list) {
    return (list || []).filter(function (b) { return b && b.stat; }).map(normBuff).filter(function (b) { return b.magnitude > 0; });
  }

  /**
   * Бонусы одного вида из одного источника: проценты -> множитель.
   *   'additive'       — 1 + сумма долей: +40% и +60% = ×2  (по умолчанию)
   *   'multiplicative' — ×1.4 × ×1.6 = ×2.24
   */
  function stackFactor(percents, stacking) {
    if (!percents.length) return 1;
    if (stacking === 'multiplicative') return percents.reduce(function (m, p) { return m * (1 + p / 100); }, 1);
    return 1 + percents.reduce(function (s, p) { return s + p; }, 0) / 100;
  }

  /** Какая сила усиливает проценты источника. */
  var POWER_OF_SOURCE = { attribute: 'attrPower', style: 'artPower' };

  /**
   * Цепочка одного показателя: база × множитель каждого источника (по одному звену на источник).
   *   Один источник — бафы минус дебаффы: +100% и −50% → +50% → ×1,5; если в минусе, звено делит (−50% → ÷1,5).
   *   Разные источники независимы: баф атрибута +100% и дебафф трейта 50% → ×2 ÷ 1,5.
   *   Бонус без источника — всегда отдельное звено. Один и тот же источник в разных слоях (свой и чужой) — два источника.
   * Для показателей «меньше = лучше» (реакция) направление зеркальное: баф делит, дебафф умножает.
   * items — записи бонусов в любом формате (см. normBuff); отключённые (enabled:false) пропускаются.
   */
  function chain(base, items, o) {
    o = o || {};
    var lower = !!o.lowerBetter, running = base, factor = 1, layers = { internal: 1, external: 1 };
    var norm = (items || []).map(function (b) { return b.magnitude !== undefined ? b : normBuff(b); }).filter(function (b) { return b.enabled && b.magnitude > 0; });
    var steps = [], byKey = {};
    norm.forEach(function (b, i) {
      var key = b.source ? b.layer + ':' + b.source : '_' + i;
      if (!byKey[key]) { byKey[key] = { key: key, source: b.source, layer: b.layer, items: [], order: steps.length }; steps.push(byKey[key]); }
      byKey[key].items.push(b);
    });
    function rank(g) {
      var k = FORMULA_ORDER.indexOf(g.layer === 'external' && g.source !== 'artifact' ? 'external' : g.source);
      return k === -1 ? FORMULA_ORDER.length : k;
    }
    steps.sort(function (a, b) { return rank(a) - rank(b) || a.order - b.order; });
    function pct(list, type) { return (stackFactor(list.filter(function (b) { return b.type === type; }).map(function (b) { return b.magnitude; }), o.stacking) - 1) * 100; }
    steps.forEach(function (g) {
      g.buffPercent = pct(g.items, 'buff'); g.debuffPercent = pct(g.items, 'debuff');
      var net = g.buffPercent - g.debuffPercent;
      if (Math.abs(net) < 1e-9) net = 0;
      g.percent = net; g.kind = net < 0 ? 'debuff' : 'buff'; g.mixed = g.buffPercent > 0 && g.debuffPercent > 0;
      g.factor = 1 + Math.abs(net) / 100;
      var divides = (g.kind === 'buff') === lower;           // дебафф делит, баф умножает (для реакции наоборот)
      g.op = divides ? '÷' : '×';
      running = divides ? running / g.factor : running * g.factor;
      g.after = running;
      var k = g.kind === 'buff' ? g.factor : 1 / g.factor;
      factor *= k; layers[g.layer] *= k;
    });
    var f = n(base);
    steps.forEach(function (g) { if (g.factor !== 1) f += ' ' + g.op + ' ' + n(g.factor, 3); });
    return { base: base, steps: steps, layers: layers, factor: factor, value: running, lowerBetter: lower, formula: f + ' = ' + n(running, 1) };
  }

  /**
   * Лимиты системы статусов: внутренние бафы не дальше ×buff (дебафы не глубже ÷debuff),
   * внешний множитель не больше ×extBuff (если задан), итог не дальше ×buffTotal / ÷debuffTotal.
   * fi, fe — множители слоёв относительно базы. Возвращает итоговый множитель и что сработало.
   */
  function statusCap(fi, fe, cap) {
    if (!cap) return { factor: fi * fe, hit: [] };
    var hit = [], ci = fi, ce = fe;
    if (cap.buff && ci > cap.buff) { ci = cap.buff; hit.push('внутренние бафы ≤ ×' + cap.buff); }
    if (cap.debuff && ci < 1 / cap.debuff) { ci = 1 / cap.debuff; hit.push('внутренние дебафы ≤ ÷' + cap.debuff); }
    if (cap.extBuff && ce > cap.extBuff) { ce = cap.extBuff; hit.push('внешний бафф ≤ ×' + cap.extBuff); }
    var f = ci * ce;
    if (cap.buffTotal && f > cap.buffTotal) { f = cap.buffTotal; hit.push('всего ≤ ×' + cap.buffTotal); }
    if (cap.debuffTotal && f < 1 / cap.debuffTotal) { f = 1 / cap.debuffTotal; hit.push('всего ≤ ÷' + cap.debuffTotal); }
    return { factor: f, hit: hit };
  }
  /** Цепочка множителя (сила атрибута и т. п.) с лимитом статусов: value и formula пересчитываются. */
  function capChain(cn, cap) {
    var lf = cn.layers, r = statusCap(lf.internal, lf.external, cap);
    cn.capped = r.hit.length ? { hit: r.hit, before: cn.value, factorBefore: lf.internal * lf.external } : null;
    if (r.hit.length) {
      cn.value = cn.base * r.factor; cn.factor = r.factor;
      cn.formula += ' → лимит статусов (' + r.hit.join(', ') + '): ' + n(cn.base) + ' × ' + n(r.factor, 3) + ' = ' + n(cn.value, 1);
    }
    return cn;
  }
  function appliesTo(b, stat) {
    if (b.stat === stat) return true;
    if (b.stat === 'all' && stat !== 'stamina') return true;
    return false;
  }
  function inMode(b, mode, rules) { return rules.modes[mode].includes.indexOf(b.mode) !== -1; }
  /** Может ли бонус вывести тело за предел: внешние (саппорты) и артефакты. Внутренние бонусы предел не двигают. */
  function limitBuff(b, rules) {
    var src = rules.buffSources[b.source];
    return b.affectsLimit || b.layer === 'external' || !!(src && src.affectsLimit);
  }

  /* ---------- ранения ---------- */

  function woundDivisors(wounds, rules) {
    var degrees = {};
    rules.wounds.degrees.forEach(function (d) { degrees[d.id] = d; });
    var out = {};
    ALL.forEach(function (s) { out[s] = { divisor: 1, parts: [], light: 0 }; });
    var lethal = 1;
    (wounds || []).forEach(function (w) {
      if (w.enabled === false) return;
      var d = degrees[w.degree];
      if (!d) return;
      if (d.all) { lethal *= d.divisor; return; }
      var t = out[w.stat];
      if (!t) return;
      if (d.id === 'light') { t.light++; return; }
      t.parts.push(d);
    });
    ALL.forEach(function (s) {
      var t = out[s];
      if (t.parts.length) {
        // накопление: (делитель − 1) складываются, но не выше потолка самой тяжёлой степени
        var sum = t.parts.reduce(function (a, d) { return a + (d.divisor - 1); }, 0);
        var cap = Math.max.apply(null, t.parts.map(function (d) { return d.accumulationCap; }));
        var single = Math.max.apply(null, t.parts.map(function (d) { return d.divisor; }));
        t.divisor = Math.max(single, Math.min(cap, 1 + sum));
      }
      if (s !== 'stamina') t.divisor *= lethal;
    });
    return out;
  }

  /* ---------- предел ---------- */

  function limitZone(ratio, limitBonus, rules) {
    var zone = { level: 0, label: ratio > 1 ? 'Сверх нормы' : 'Безопасно', effect: ratio > 1 ? 'Выше естественного максимума, но ниже порога травм' : 'В пределах тела' };
    rules.limit.levels.forEach(function (l) {
      if (ratio >= l.multiplier + limitBonus) zone = { level: l.level, label: l.label, effect: l.effect };
    });
    return zone;
  }

  /* ---------- главный расчёт ---------- */

  function compute(ch, rules, opts) {
    opts = opts || {};
    var mode = opts.mode || 'base';
    var stacking = rules.bonusStacking;
    var buffs = normalizeBuffs(ch.buffs);
    if (opts.testBuff && opts.testBuff.percent) {
      var tsrc = opts.testBuff.source || 'external';
      buffs.push(normBuff({ mode: 'active', stat: 'all', percent: opts.testBuff.percent, source: tsrc, layer: 'external', label: 'Тестовый бафф' }));
    }
    buffs = buffs.filter(function (b) { return b.enabled; });
    /* постепенные бафы: +N% за каждый пост боя, но не больше максимума (в «Пассивных» и «Активных», базу не трогают) */
    var posts = Math.max(0, Math.floor(num(opts.posts, 0)));
    var gradual = [];
    buffs = buffs.map(function (b) {
      if (b.mode !== 'gradual') return b;
      var now = Math.min(b.magnitude * posts, b.max > 0 ? b.max : Infinity);
      gradual.push({ label: b.label, stat: b.stat, type: b.type, per: b.magnitude, max: b.max, now: now, posts: posts, full: b.max > 0 && now >= b.max });
      return Object.assign({}, b, { perPost: b.magnitude, magnitude: now, label: (b.label || 'Постепенный') + ' (пост ' + posts + ': ' + n(b.magnitude, 1) + '% × ' + posts + (b.max > 0 ? ', до ' + n(b.max, 1) + '%' : '') + ')' });
    }).filter(function (b) { return b.magnitude > 0; });

    /* сила атрибута / боевого искусства усиливает величину бафов своего источника:
       бафф атрибута +100% при силе атрибута +200% (множитель ×3) станет +300%;
       +40% силы → 140%; дебафф ×1.5 силы → 100% ÷ 1.5 = 66.7%. Работает аспект «мощность» (и «все»). */
    var pf = {};
    Object.keys(POWER_OF_SOURCE).forEach(function (src) {
      var k = POWER_OF_SOURCE[src], def = rules.modifiers[k];
      var pb = buffs.filter(function (b) { return b.stat === k && inMode(b, mode, rules) && (b.scope === 'all' || b.scope === 'power'); });
      pf[k] = capChain(chain(def.base, pb, { stacking: stacking }), (rules.statusCaps || {})[k]).value / def.base;
    });
    buffs = buffs.map(function (b) {
      var k = POWER_OF_SOURCE[b.source];
      if (!k || pf[k] === 1 || rules.modifiers[b.stat]) return b;
      return Object.assign({}, b, { baseMagnitude: b.magnitude, powerFactor: pf[k], magnitude: b.magnitude * pf[k] });
    });
    /* классификация атрибута: бафы от атрибута на самого персонажа — отдельный множитель к их проценту
       (не через силу атрибута). Физ. статы — по phys, прочность — по durability; стамина, сила атрибута / БИ не меняются, дебаффы тоже. */
    var CLS = ((rules.abilities.classifications || {})[(ch.attribute && ch.attribute.classification) || 'universal']) || null;
    if (CLS) buffs = buffs.map(function (b) {
      if (b.source !== 'attribute' || b.type !== 'buff') return b;
      var cf = b.stat === 'durability' ? CLS.durability : (b.stat === 'all' || PHYS.indexOf(b.stat) !== -1) ? CLS.phys : 1;
      if (cf === 1) return b;
      return Object.assign({}, b, { preClassMagnitude: b.magnitude, classFactor: cf, classLabel: CLS.label, magnitude: b.magnitude * cf });
    });
    var wd = woundDivisors(opts.wounds, rules);
    /* одарённость: меняет саму базу (до бафов) */
    var gift = (rules.gifts || {})[ch.gift || ''] || { label: '', effects: {} }, GE = gift.effects || {};
    function giftBase(s, raw, lb) {
      var v = raw, parts = [];
      if (GE.baseFlat && GE.baseFlat[s]) { v += GE.baseFlat[s]; parts.push('+ ' + GE.baseFlat[s]); }
      if (GE.baseImprove && GE.baseImprove[s]) { var k1 = GE.baseImprove[s]; v = lb ? v / k1 : v * k1; parts.push((lb ? '÷ ' : '× ') + k1); }
      if (GE.baseDebuff && GE.baseDebuff[s]) { var k2 = 1 + GE.baseDebuff[s] / 100; v = lb ? v * k2 : v / k2; parts.push((lb ? '× ' : '÷ ') + n(k2, 3)); }
      return { value: v, formula: parts.length ? n(raw, 1) + ' ' + parts.join(' ') + ' (' + gift.label.toLowerCase() + ') = ' + n(v, 1) : '' };
    }
    if (GE.woundDivisorReduce) Object.keys(wd).forEach(function (s) { if (wd[s].divisor > 1) wd[s].divisor = Math.max(1, wd[s].divisor - GE.woundDivisorReduce); });

    var stats = {};
    ALL.forEach(function (s) {
      var def = rules.stats[s], lb = def.betterLower;
      var rawBase = num(ch.stats && ch.stats[s], 0), gb = s === 'stamina' ? { value: rawBase, formula: '' } : giftBase(s, rawBase, lb);
      var base = gb.value;
      var forStat = buffs.filter(function (b) { return appliesTo(b, s); });
      var modeBuffs = forStat.filter(function (b) { return inMode(b, mode, rules); });
      var cn = chain(base, modeBuffs, { stacking: stacking, lowerBetter: lb });
      // естественный максимум: всё активное, кроме бонусов, которые умеют превышать предел
      var natBuffs = forStat.filter(function (b) { return inMode(b, 'active', rules) && !limitBuff(b, rules); });
      var natural = chain(base, natBuffs, { stacking: stacking, lowerBetter: lb }).value;
      var wound = wd[s];
      var value = lb ? cn.value * wound.divisor : cn.value / wound.divisor;
      if (s === 'reaction') value = Math.max(rules.reaction.absoluteMs, value);

      var formula = (gb.formula ? gb.formula + ' → ' : '') + cn.formula + ' ' + def.unit;
      if (wound.divisor !== 1) formula += ' ' + (lb ? '×' : '÷') + ' ' + n(wound.divisor, 3) + ' (ранения) = ' + n(value, 1) + ' ' + def.unit;

      stats[s] = {
        key: s, label: def.label, unit: def.unit,
        base: base, rawBase: rawBase, giftFormula: gb.formula, value: value, delta: value - base,
        multiplier: cn.factor, chain: cn, buffs: modeBuffs,
        woundDivisor: wound.divisor, lightWounds: wound.light,
        natural: natural,
        limitRatio: base ? (lb ? natural / cn.value : cn.value / natural) : 1,
        formula: formula
      };
    });

    var S = function (k) { return stats[k].value; };
    var d = {};

    /* множители: сила атрибута, сила боевого искусства (по аспектам), прочность */
    function modBuffs(stat, scope) {
      return buffs.filter(function (b) {
        return b.stat === stat && inMode(b, mode, rules) && (scope === 'all' ? b.scope === 'all' : (b.scope === 'all' || b.scope === scope));
      });
    }
    var mods = {};
    ['attrPower', 'artPower'].forEach(function (k) {
      var def = rules.modifiers[k], m = { key: k, label: def.label, unit: def.unit, base: def.base, scopes: {} };
      Object.keys(rules.scopes).forEach(function (sc) { m.scopes[sc] = capChain(chain(def.base, modBuffs(k, sc), { stacking: stacking }), (rules.statusCaps || {})[k]); });
      m.value = m.scopes.all.value;
      mods[k] = m;
    });

    /* прочность */
    var dur = rules.durability;
    var durMin = GE.durabilityMin || dur.minimum, durPM = 1;
    if (GE.durabilityPunchMultiplier && S('punch') * dur.punchMultiplier > durMin) durPM = GE.durabilityPunchMultiplier;
    var durRaw = S('punch') * durPM * dur.punchMultiplier, durBase = Math.max(durMin, durRaw);
    var durChain = chain(durBase, modBuffs('durability', 'all'), { stacking: stacking });
    /* лимит статусов прочности: от прочности по силе удара (удар с бафами × 3) — множитель прочности
       внутренними бафами не больше ×4, внешний — ещё не больше ×1,5 */
    var durBefore = durChain.value;
    capChain(durChain, (rules.statusCaps || {}).durability);
    var durCap = durChain.capped ? { hit: durChain.capped.hit, before: durBefore, base0: durBase, factor: durChain.factor } : null;
    d.durability = { value: durChain.value, base: durBase, min: durMin, chain: durChain, capped: durCap,
      formula: n(S('punch'), 1) + (durPM !== 1 ? ' × ' + durPM + ' (' + gift.label.toLowerCase() + ')' : '') + ' × ' + dur.punchMultiplier + ' = ' + n(durRaw, 1) + ' кг' + (durRaw < durMin ? ' → минимум ' + durMin + ' кг' + (GE.durabilityMin ? ' (' + gift.label.toLowerCase() + ')' : '') : '') + (durChain.steps.some(function (s) { return s.factor !== 1; }) ? '; множитель: ' + durChain.formula + ' кг' : '') };
    mods.durability = { key: 'durability', label: rules.modifiers.durability.label, unit: 'кг', base: durBase, scopes: { all: durChain }, value: durChain.value };
    d.mods = mods;
    d.powerFactors = pf;

    /* удары */
    var primaryStyle = (ch.styles || []).filter(function (st) { return st && st.strikeType; })[0];
    var primary = primaryStyle ? primaryStyle.strikeType : 'hand';
    d.strikes = Object.keys(rules.strike.types).map(function (k) {
      var t = rules.strike.types[k], v = S('punch') * t.multiplier;
      return { key: k, label: t.label, multiplier: t.multiplier, value: v, primary: k === primary, style: k === primary && primaryStyle ? primaryStyle.name : null, note: t.note,
        formula: n(S('punch'), 1) + ' × ' + t.multiplier + ' = ' + n(v, 1) + ' кг, ' + t.note.toLowerCase() };
    });

    /* подъём */
    var L = rules.lift, lift = S('lift');
    var explosive = lift * L.explosiveMultiplier;
    var expF = GE.explosiveTimeReactionFactor || L.explosiveTimeReactionFactor;
    var expT = Math.min(S('reaction') * expF, L.explosiveTimeMaxMs);
    d.explosive = { value: explosive, timeMs: expT, formula: n(lift, 1) + ' × ' + L.explosiveMultiplier + ' = ' + n(explosive, 1) + ' кг', timeFormula: 'min(' + n(S('reaction'), 1) + ' × ' + n(expF, 3) + ', ' + L.explosiveTimeMaxMs + ') = ' + n(expT, 1) + ' мс' };
    d.liftLegs = { value: lift * L.legsMultiplier, formula: n(lift, 1) + ' × ' + L.legsMultiplier + ' = ' + n(lift * L.legsMultiplier, 1) + ' кг (ногами)' };
    d.liftOneLimb = { value: lift / L.missingLimbDivisor, formula: n(lift, 1) + ' ÷ ' + L.missingLimbDivisor + ' = ' + n(lift / L.missingLimbDivisor, 1) + ' кг (без одной конечности)' };
    d.pressure = pressure(lift, L.palmAreaCm2, rules);

    /* скорость */
    var SP = rules.speed, speed = S('speed');
    var accel = lift / SP.accelStartDivisor;
    d.speed = { kmh: speed, ms: kmhToMs(speed), formula: n(speed, 1) + ' км/ч ÷ 3.6 = ' + n(kmhToMs(speed), 2) + ' м/с' };
    d.accel = { start: accel, effectiveStart: Math.min(accel, speed), instantMax: accel >= speed, distanceM: SP.accelDistanceM,
      formula: n(lift, 1) + ' ÷ ' + SP.accelStartDivisor + ' = ' + n(accel, 1) + ' км/ч' + (accel >= speed ? ' ≥ максимума ' + n(speed, 1) + ' → сразу максимум' : '') + '; на максимум минимум ' + SP.accelDistanceM + ' м' };
    var atkM = GE.attackMultiplier || SP.attackMultiplier, atk = speed * atkM;
    d.attackSpeed = { kmh: atk, multiplier: atkM, ms: kmhToMs(atk), formula: n(speed, 1) + ' × ' + atkM + (GE.attackMultiplier ? ' (' + gift.label.toLowerCase() + ')' : '') + ' = ' + n(atk, 1) + ' км/ч (' + n(kmhToMs(atk), 2) + ' м/с)' };
    d.water = waterRun(num(ch.weightKg, 0), kmhToMs(speed), rules);

    /* реакция */
    d.meleeTiming = reactionCheck(atk, S('reaction'), rules);

    /* стамина / траты атрибута */
    d.stamina = attributeEndurance(ch, rules, { max: S('stamina'), ap: num(ch.ap, 0) });

    /* предел */
    var limitBonus = awakened(ch.awakenings) ? rules.limit.awakeningBonus : 0;   // физическое пробуждение: пределы тела +1x
    var perStat = {}, worst = null;
    PHYS.forEach(function (s) {
      var st = stats[s], z = limitZone(st.limitRatio, limitBonus, rules);
      perStat[s] = { ratio: st.limitRatio, zone: z, natural: st.natural, current: st.value, harmless: s === 'reaction' };
      if (s !== 'reaction' && (!worst || st.limitRatio > worst.ratio)) worst = { stat: s, ratio: st.limitRatio, zone: z };
    });
    var thresholds = rules.limit.levels.map(function (l) { return { level: l.level, at: l.multiplier + limitBonus, label: l.label, effect: l.effect }; });
    d.limit = {
      perStat: perStat, worst: worst, thresholds: thresholds, limitBonus: limitBonus,
      reactionWarning: perStat.reaction.ratio > 1 ? rules.limit.reactionWarning : null,
      formula: 'нагрузка = текущее ÷ естественный максимум (все бафы, кроме артефактов и внешних). Пороги: ' + thresholds.map(function (t) { return '×' + t.at; }).join(' / ') + (limitBonus ? ' (+' + limitBonus + 'x за физическое пробуждение)' : '')
    };

    /* прогресс */
    d.progress = { martial: martialProgress(num(ch.sp, 0), rules), ap: apProgress(num(ch.ap, 0), rules) };

    /* способности атрибута: чистый стат × трейты × БИ × артефакты × (атрибут + способность); без внешних бафов и ранений */
    var own = {};
    PHYS.forEach(function (s) { own[s] = abilityBase(stats[s].chain, rules); });
    own.durability = (function () {
      var p = own.punch, dc = abilityBase(durChain, rules), mult = dur.punchMultiplier, tag = function (list, t) { return list.map(function (x) { return Object.assign({}, x, { label: x.label + t }); }); };
      var full = p.base * p.rest * attrFactor(p.attr) * mult;   // прочность от удара без внешних бафов и ранений
      if (GE.durabilityPunchMultiplier && full > durMin) { mult *= GE.durabilityPunchMultiplier; full *= GE.durabilityPunchMultiplier; }
      var low = full < durMin, kA = (low ? 1 : attrFactor(p.attr)) * attrFactor(dc.attr);
      var parts = (low ? [] : tag(p.parts, ' к удару')).concat(tag(dc.parts, ' к прочности'));
      // лимит статусов прочности — на бафы персонажа; множитель самой способности он не режет
      var fi = dc.internal * attrFactor(dc.attr), k = statusCap(fi, dc.artifact, (rules.statusCaps || {}).durability).factor / (fi * dc.artifact);
      if (Math.abs(k - 1) > 1e-9) parts.push({ op: k < 1 ? '÷' : '×', factor: k < 1 ? 1 / k : k, label: 'лимит статусов' });
      return { base: low ? durMin : p.base * mult, rest: (low ? 1 : p.rest) * dc.rest * k, parts: parts, attr: kA >= 1 ? (kA - 1) * 100 : -(1 / kA - 1) * 100 };
    })();
    d.abilities = abilityStats(ch.abilities, own, mods.attrPower, ch.ap, rules, (ch.attribute && ch.attribute.classification) || 'universal');

    d.gradual = { posts: posts, list: gradual, active: mode !== 'base' };
    d.gift = { key: ch.gift || '', label: gift.label, short: gift.short, desc: gift.desc, pros: gift.pros || [], cons: gift.cons || [] };
    return { mode: mode, modeLabel: rules.modes[mode].label, stats: stats, derived: d };
  }

  /* ---------- способности атрибута ---------- */

  /** Процент атрибута со знаком → множитель: +100 → ×2, −50 → ÷1,5 (как в chain). */
  function attrFactor(p) { return p >= 0 ? 1 + p / 100 : 1 / (1 - p / 100); }
  /**
   * Атрибут и способность — один источник, поэтому проценты складываются: +100% и +910% → ×11,1.
   * Если дебафф атрибута больше прибавки способности — делит. Способность со своим «x0.5» (−50%) — это ×0,5.
   */
  function sumFactor(attr, abil) {
    if (attr < 0 && abil < 0) return attrFactor(attr) * Math.max(0, 1 + abil / 100);
    return attr < 0 ? attrFactor(attr + abil) : Math.max(0, 1 + (attr + abil) / 100);
  }
  /**
   * Стат персонажа глазами его способности: { base — чистая характеристика, rest — трейты × БИ × артефакты, parts — они же по одному, attr — процент атрибута }.
   * Внешний множитель (чужие бафы и дебаффы) достаётся только самому персонажу и сюда не входит.
   */
  function abilityBase(cn, rules) {
    var o = { base: cn.base, rest: 1, internal: 1, artifact: 1, parts: [], attr: 0 };
    cn.steps.forEach(function (g) {
      if (g.source === 'artifact') o.artifact *= g.kind === 'buff' ? g.factor : 1 / g.factor;
      else if (g.layer === 'external') return;
      else if (g.source === 'attribute') { o.attr = g.percent; return; }
      else o.internal *= g.kind === 'buff' ? g.factor : 1 / g.factor;
      if (g.factor !== 1) o.parts.push({ op: g.op, factor: g.factor, label: (rules.buffSources[g.source] || rules.buffSources['']).label });
    });
    o.rest = o.internal * o.artifact;
    return o;
  }

  /**
   * Описание способности — обычный текст; число статов вставляется меткой, например
   *   «Скорость зеркала — {speed 910%} от максимальной скорости»   (также x10.1, ×10.1, 910 — это процент)
   *   «Сила луча — {punch 0.5} зеркала»                              (у подспособности: множитель от стата родителя)
   * Метки: speed|скорость, durability|прочность, punch|сила (удара). Всё остальное — просто текст.
   *
   * Значение метки в основной способности = чистый стат × трейты × БИ × артефакты × (1 + % атрибута + % способности × сила атрибута).
   *   Проценты атрибута и способности складываются: +100% и +100% → ×3. Внешние бафы и ранения персонажа не считаются.
   *   Сила атрибута (аспект «скорость» или «мощность») увеличивает именно процент: 100% при силе ×3 → 300%; вместе с бафом атрибута (тоже 300%) → ×7.
   * В подспособности: значение = такой же стат родителя × k (сила атрибута уже учтена в родителе).
   */
  /**
   * Метка: {слово число} или с прокачкой {слово было → стало}: {сила 50% → 100%}, {сила 0.5 -> 1}, {скорость x2 → x2.5}.
   * Группы: 1 слово, 2 «x», 3 было, 4 «%», 5 «x», 6 стало, 7 «%».
   */
  var ARROW = '(?:→|->|=>|>)';
  /**
   * Число в тексте анкеты — одно правило на все места, где сайт ищет числа: 10, 1.5, 1,5, 1 000, 12 500,5, 1.000.
   * Пробел (в том числе неразрывный) делит тысячи; точка — только перед «000», иначе это дробь (11.025 м бывает после прокачки).
   */
  var NUM = '(?:[1-9]\\d{0,2}(?:[ \\u00a0\\u202f]\\d{3})+|[1-9]\\d{0,2}(?:\\.000)+|\\d+)(?!\\d)(?:[.,]\\d+)?';
  var TEMP_UNIT = '°\\s?[CС]?|градус[а-яё]*(?:\\s+Цельсия)?';
  function TAG_RE() { return new RegExp('\\{\\s*([^{}\\d]+?)[\\s:=]+([xх×])?\\s*(' + NUM + ')\\s*(%)?\\s*(?:' + ARROW + '\\s*([xх×])?\\s*(' + NUM + ')\\s*(%)?\\s*)?\\}', 'gi'); }
  /**
   * Двойные скобки: {1{прочность x1.5}} — показатель считается не от персонажа, а от стата №1 этой же способности.
   * Номер — порядковый номер метки со статом в способности: описание, потом плюсы, потом минусы. {= …}, {~ …}, роллы и эффекты не считаются.
   * undefined — обычная метка; { start, end, no }; bad — почему метка не считается (останется текстом).
   */
  function tagRef(text, start, end, key) {
    var open = /\{\s*(\d{0,2})\s*$/.exec(text.slice(0, start)), close = /^\s*\}/.exec(text.slice(end));
    if (!open || !close) return undefined;
    var ref = { start: open.index, end: end + close[0].length, no: parseInt(open[1], 10) };
    if (!key) ref.bad = 'двойные скобки работают только со статами: сила, подъём, скорость, реакция, прочность';
    else if (open[1] === '') ref.bad = 'перед внутренней скобкой нужен номер стата, например {1{прочность x1.5}}';
    return ref;
  }
  function tagMark(m) { return (m[2] || m[5]) ? 'x' : ((m[4] || m[7]) ? '%' : ''); }
  function pnum(s) {
    s = String(s).replace(/[\s\u00a0\u202f]/g, '');
    if (/^[1-9]\d{0,2}(\.000)+(,\d+)?$/.test(s)) s = s.replace(/\./g, '');
    return parseFloat(s.replace(',', '.'));
  }
  /** Совпадение началось с середины числа («1234 567 кг» → «234 567»): продолжаем поиск после пробела. */
  function midNumber(text, re, m, numStr) {
    if (!/\d[.,]?$/.test(text.slice(0, m.index)) || !/[ \u00a0\u202f]/.test(numStr)) return false;
    re.lastIndex = m.index + m[0].indexOf(numStr) + numStr.search(/[ \u00a0\u202f]/) + 1;
    return true;
  }
  function isMinus(s) { return s === '-' || s === '−' || s === '–'; }
  /** Температуры в тексте: { start, end, sign, num, sign2, num2 (после стрелки), gap, suffix }. Диапазон «10–20 °C» не температура, пропускаем. */
  function findTemps(text) {
    var out = [], re = new RegExp('([+\\-−–]?)(' + NUM + ')(?:\\s*(?:→|->|=>)\\s*([+\\-−–]?)(' + NUM + '))?(\\s*)(' + TEMP_UNIT + ')', 'gi'), m;
    while ((m = re.exec(text)) !== null) {
      if (midNumber(text, re, m, m[2])) continue;
      if (m[1] && /\d\s*$/.test(text.slice(0, m.index))) continue;
      out.push({ start: m.index, end: re.lastIndex, sign: m[1], num: m[2], sign2: m[3], num2: m[4], gap: m[5], suffix: m[6] });
    }
    return out;
  }
  /**
   * Числа с единицами: { start, end, num, num2 (после стрелки), gap, unit, scope, low }.
   * low — начало диапазона «10–20 м» (без пробелов) или «от 10 до 20 м»: { start, end, num }; start — позиция основного (верхнего) числа.
   */
  function findUnits(text, rules) {
    var units = rules.abilities.scaleUnits || [], out = [], m;
    if (!units.length) return out;
    var re = new RegExp('(?:(' + NUM + ')([-–—]|\\s+до\\s+))?(' + NUM + ')(?:\\s*(?:→|->|=>)\\s*(' + NUM + '))?(\\s*)(' + units.map(function (u) { return u.pattern; }).join('|') + ')(?![а-яёa-z0-9/])', 'gi');
    while ((m = re.exec(text)) !== null) {
      if (midNumber(text, re, m, m[1] || m[3])) continue;
      var scope = 'all', from = m.index + (m[1] ? m[1].length + m[2].length : 0), low = null;
      units.some(function (u) { if (new RegExp('^(?:' + u.pattern + ')$', 'i').test(m[6])) { scope = u.scope; return true; } return false; });
      if (m[1] && (!/до/i.test(m[2]) || /(^|[^а-яёa-z])(от|с|со)\s+$/i.test(text.slice(0, m.index)))) low = { start: m.index, end: m.index + m[1].length, num: m[1] };
      out.push({ start: from, end: re.lastIndex, num: m[3], num2: m[4], gap: m[5], unit: m[6], scope: scope, low: low });
    }
    return out;
  }
  /** Слова-метки «на все показатели»: {все 40%}, {all 40%}, {все статы 40%}. */
  var ALL_AFTER = ['все', 'всё', 'all', 'все статы', 'статы', 'на все статы', 'на все', 'всех', 'все показатели'];
  var ALL_WORDS = ['all', 'все', 'всё', 'все статы', 'статы', 'все показатели', 'физа'];
  function parseAbilityText(text, defs, effects, allStats) {
    var map = {}, eff = {};
    Object.keys(defs).forEach(function (k) { [k].concat(defs[k].aliases || []).forEach(function (al) { map[al.toLowerCase()] = k; }); });
    Object.keys(effects || {}).forEach(function (k) { [k].concat(effects[k].aliases || []).forEach(function (al) { eff[al.toLowerCase()] = k; }); });
    var re = TAG_RE(), segs = [], last = 0, m;
    text = String(text || '');
    while ((m = re.exec(text)) !== null) {
      var nm0 = m[1].trim().toLowerCase(), key = map[nm0], effKind = key ? null : eff[nm0];
      var effAll = false;
      if (!key && !effKind) {   // «дебафф все 40%», «бафф на все статы 30%»
        var pw0 = nm0.split(/\s+/), tail = pw0.slice(1).join(' ');
        if (pw0.length > 1 && eff[pw0[0]] && ALL_AFTER.indexOf(tail) !== -1) { effKind = eff[pw0[0]]; effAll = true; }
      }
      var isAll = !key && !effKind && ALL_WORDS.indexOf(nm0) !== -1;
      if (!key && !effKind && !isAll) continue;
      var ref = tagRef(text, m.index, re.lastIndex, key), from = ref ? ref.start : m.index;
      if (ref) re.lastIndex = ref.end;
      if (from > last) segs.push({ text: text.slice(last, from) });
      if (ref && ref.bad) { segs.push({ text: text.slice(from, ref.end), missing: true, why: ref.bad, stat: key ? defs[key].label : '' }); last = ref.end; continue; }
      if (isAll) {
        // «все статы»: метка раскрывается в бафф на сила удара, подъём, скорость и реакцию (прочность не входит)
        var mk = tagMark(m), nv0 = pnum(m[3]), nv = m[6] ? pnum(m[6]) : nv0;
        (allStats || Object.keys(defs).filter(function (k) { return k !== 'durability'; })).filter(function (k) { return defs[k]; }).forEach(function (k, ix) {
          segs.push({ text: (ix ? ', ' : '') + String(defs[k].label || k).toLowerCase() + ' ' });
          segs.push({ token: { key: k, effect: '', num: nv, num0: nv0, mark: mk, src: m[0], viaAll: true, allFirst: ix === 0 } });
        });
        last = re.lastIndex;
        continue;
      }
      segs.push({ token: { key: effKind ? ((effects[effKind] && effects[effKind].pool) || 'status') : key, effect: effKind || '', effAll: effAll, num: m[6] ? pnum(m[6]) : pnum(m[3]), num0: pnum(m[3]), mark: tagMark(m), ref: ref, src: text.slice(from, re.lastIndex) } });
      last = re.lastIndex;
    }
    if (last < text.length) segs.push({ text: text.slice(last) });
    return segs;
  }

  /**
   * Остальные числа в тексте способности (радиус, дальность, скорость…) тоже растут от силы атрибута:
   *  - числа с единицами (м, км, см, кг, км/ч, м/с…) масштабируются сами, по аспекту единицы (расстояние → «радиус», кг → «мощность», скорость → «скорость»);
   *  - {= 10 м} — исключение: число НЕ меняется;
   *  - {~ 15 лучей} или {~радиус 15 лучей} — число без единицы всё же масштабируется (аспект по умолчанию «все»).
   */
  var SCOPE_ALIAS = { radius: 'radius', 'радиус': 'radius', power: 'power', 'мощность': 'power', speed: 'speed', 'скорость': 'speed', all: 'all', 'все': 'all' };
  /** Прокачка дальности: каждые 100 AP, вложенные в «радиус», дают +15% от НАЧАЛЬНОГО значения (100 см → 115). */
  function distFactor(alloc, rules, key) {
    var u = rules.abilities.upgrade, v = alloc ? alloc[key || 'radius'] : 0;
    return 1 + (v > 0 ? v / u.stepAp * u.distancePercentPerStep / 100 : 0);
  }
  /**
   * Куда можно вложить AP в способности: показатели из меток ({speed …}, {punch …}), «радиус» — если в тексте есть
   * масштабируемые числа-расстояния, «other» — прочие масштабируемые числа (кг, км/ч, {~ …}). Числа с замочком {= …} не считаются.
   */
  /** Каждая метка {счётчик …} — свой пункт прокачки: первая unique, дальше unique2…unique8. */
  var UNIQUE_KEYS = ['unique', 'unique2', 'unique3', 'unique4', 'unique5', 'unique6', 'unique7', 'unique8'];
  function uniqueKey(i) { return UNIQUE_KEYS[Math.min(i, UNIQUE_KEYS.length - 1)]; }
  function isUnique(k) { return /^unique\d*$/.test(k || ''); }
  var ALLOC_ORDER = ['punch', 'lift', 'speed', 'reaction', 'durability', 'all', 'status', 'statusAll', 'statusAttr', 'unique', 'unique2', 'unique3', 'unique4', 'unique5', 'unique6', 'unique7', 'unique8', 'radius', 'other', 'roll', 'heat', 'cold'];
  /** Что даёт вложение AP в показатель: число (процентные пункты, множитель или градусы). */
  function upgradeGain(key, ap, rules) {
    var u = rules.abilities.upgrade, s = (ap || 0) / u.stepAp;
    if (key === 'status') return s * u.statusPercentPerStep;
    if (key === 'statusAttr') return s * (u.attrStatusPercentPerStep != null ? u.attrStatusPercentPerStep : u.statusPercentPerStep);
    if (key === 'durability') return s * (u.durabilityPercentPerStep != null ? u.durabilityPercentPerStep : u.physPercentPerStep);
    if (isUnique(key)) return s * (u.uniquePercentPerStep != null ? u.uniquePercentPerStep : u.physPercentPerStep);
    if (key === 'statusAll') return s * u.statusPercentPerStep / ((rules.abilities.allStats || [1, 2, 3, 4]).length);
    if (key === 'all') return s * u.physPercentPerStep / ((rules.abilities.allStats || [1, 2, 3, 4]).length);
    if (key === 'heat') return s * u.heatPerStep;
    if (key === 'cold') return s * u.coldPerStep;
    if (key === 'radius' || key === 'other') return s * u.distancePercentPerStep;
    return s * u.physPercentPerStep;
  }
  function upgradeText(key, ap, rules) {
    var g = upgradeGain(key, ap, rules);
    if (key === 'heat') return '+' + n(g, 1) + ' °C';
    if (key === 'cold') return '−' + n(g, 1) + ' °C';
    if (key === 'radius' || key === 'other') return '×' + n(1 + g / 100, 3) + ' от начального';
    return '+' + n(g, 2) + '%';
  }
  function abilityTargets(text, rules) {
    if (text && typeof text === 'object') text = [text.description].concat(text.pros || [], text.cons || []).join('\n');
    var defs = rules.abilities.stats, keys = [], dummy = { base: 100, scopes: {} };
    Object.keys(rules.scopes).forEach(function (sc) { dummy.scopes[sc] = { value: 100 }; });
    function add(k) { if (keys.indexOf(k) === -1) keys.push(k); }
    var ui = 0;
    parseAbilityText(text, defs, rules.abilities.effects, rules.abilities.allStats).forEach(function (s) {
      if (s.token) { add(s.token.viaAll ? 'all' : s.token.effAll ? 'statusAll' : s.token.key === 'unique' ? uniqueKey(ui++) : s.token.key); return; }
      expandPlain(s.text, dummy, rules).forEach(function (x) { if (x.scaled) add(x.scaled.scope === 'radius' ? 'radius' : 'other'); if (x.temp) add(x.temp.key); });
    });
    var order = ALLOC_ORDER;
    return order.filter(function (k) { return keys.indexOf(k) !== -1; });
  }
  /** Подписи счётчиков для формы: «к силе удара» — текст сразу после метки (или перед ней). */
  function counterLabels(a, rules) {
    var texts = [a.description].concat(a.pros || [], a.cons || []).map(function (x) { return String(x == null ? '' : x); }), out = {}, ui = 0;
    texts.forEach(function (t) {
      var segs = parseAbilityText(t, rules.abilities.stats, rules.abilities.effects, rules.abilities.allStats);
      segs.forEach(function (s, i) {
        if (!s.token || s.token.key !== 'unique') return;
        var after = segs[i + 1] && segs[i + 1].text ? segs[i + 1].text : '', before = segs[i - 1] && segs[i - 1].text ? segs[i - 1].text : '';
        var lab = after.replace(/^[\s,.:;—-]+/, '').split(/[.\n;]/)[0].trim();
        if (!lab) lab = before.split(/[.\n;]/).pop().trim();
        out[uniqueKey(ui++)] = lab.length > 40 ? lab.slice(0, 39) + '…' : lab;
      });
    });
    return out;
  }
  /**
   * Дальность по методичке: шаг зависит от ИСХОДНОГО расстояния — больше 20 м +15%, от 5 до 20 м +10%, меньше 5 м +5%,
   * каждый раз от нынешнего значения (сложный процент). Цена = число шагов × 100 AP (у олицетворения 1000 AP = 5 шагов).
   */
  function unitToM(u) { u = String(u || '').trim().toLowerCase(); return /^км/.test(u) ? 1000 : /^см/.test(u) ? 0.01 : /^мм/.test(u) ? 0.001 : /^м/.test(u) ? 1 : 1; }
  function distTier(from, unit, rules) {
    var D = rules.abilities.distance || { farOverM: 20, far: 15, midFromM: 5, mid: 10, near: 5 }, m = from * unitToM(unit);
    return m > D.farOverM ? D.far : m >= D.midFromM ? D.mid : D.near;
  }
  function distCost(from, to, unit, rules) {
    if (!(from > 0) || !(to > from + 1e-12)) return 0;
    var U = rules.abilities.upgrade, p = distTier(from, unit, rules) / 100;
    return Math.log(to / from) / Math.log(1 + p) / (U.distanceStepsPerStep || 1) * U.stepAp;
  }
  /**
   * Ролл: {d6 2} — успех на 2 гранях из 6; {d100 30} — 30 из 100. Прокачка «было → стало»:
   * d3–d6 (и прочие dN): +1 = 100 AP; d100: +20% от исходного порога стоит 100–250 AP по исходному порогу (пропорционально).
   */
  function rollCost(N, from, to, rules) {
    var gain = to - from; if (!(gain > 1e-9)) return 0;
    var U = rules.abilities.upgrade, k = U.stepAp / 100, R = rules.abilities.roll || {};
    if (N === 100) {
      var tier = (R.d100Cost || []).filter(function (t) { return from <= t.upTo; })[0] || { ap: 250 };
      return gain / (Math.max(from, 1) * (R.d100MaxGainPct || 20) / 100) * tier.ap * k;
    }
    return gain * U.stepAp;
  }
  function rollWarn(N, from, to, rules) {
    var R = rules.abilities.roll || {}, out = [], cap = (R.smallCaps || {})[N];
    if (N <= 2) { if (to > from) out.push('d2 прокачать нельзя (гарантированный эффект)'); return out; }
    if (N === 100) {
      if (to > from * (1 + (R.d100MaxGainPct || 20) / 100) + 1e-9) out.push('d100: порог можно поднять не больше чем на ' + (R.d100MaxGainPct || 20) + '% от исходного (' + n(from, 0) + ' → ' + n(from * (1 + (R.d100MaxGainPct || 20) / 100), 1) + ')');
      if (to > (R.d100Max || 70)) out.push('d100: порог не выше ' + (R.d100Max || 70) + ' (шанс провала не меньше 30%)');
      return out;
    }
    if (cap && to > cap) out.push('d' + N + ': порог не больше ' + cap + ' (половина кубика)');
    if (to - from > (R.smallMaxGain || 1)) out.push('d' + N + ': при прокачке порог растёт не больше чем на ' + (R.smallMaxGain || 1));
    return out;
  }
  function rollSeg(Nstr, fromStr, toStr, rules) {
    var N = parseInt(Nstr, 10), from = pnum(fromStr), to = toStr ? pnum(toStr) : from, cost = rollCost(N, from, to, rules), ch = N ? Math.min(1, to / N) : 0;
    return { roll: { N: N, from: from, to: to, chance: ch, cost: cost, warn: rollWarn(N, from, to, rules),
      formula: 'd' + N + ': успех на ' + n(to, 0) + ' из ' + N + ' = ' + n(ch * 100, 1) + '%' + (to !== from ? ' (было ' + n(from, 0) + ', прокачка ' + n(cost, 0) + ' AP)' : '') } };
  }
  /** Стоимость прокачки в AP: прирост (п. п. или °C) ÷ прирост за шаг × шаг. */
  function upgradeCost(pool, gain, rules) {
    var U = rules.abilities.upgrade, per = upgradeGain(pool, U.stepAp, rules);
    return gain > 1e-9 && per ? gain / per * U.stepAp : 0;
  }
  function scaledSeg(numStr, suffix, scope, power, rules, forced, num2Str) {
    var num = pnum(numStr), cur = num2Str ? pnum(num2Str) : num, sc = power.scopes[scope] ? scope : 'all';
    var F = power.scopes[sc].value / power.base, D = num ? cur / num : 1, value = cur * F, pool = sc === 'radius' ? 'radius' : 'other';
    var pp = (D - 1) * 100, cost = pool === 'radius' ? distCost(num, cur, suffix, rules) : upgradeCost(pool, pp, rules), tierP = pool === 'radius' ? distTier(num, suffix, rules) : 0;
    return { scaled: { num: num, cur: cur, suffix: suffix, scope: sc, scopeLabel: rules.scopes[sc].label, F: F, D: D, pool: pool, gainPp: pp, allocAp: cost, cost: cost,
      valueNoUpgrade: num * F, value: value, forced: !!forced,
      formula: n(num, 2) + (D !== 1 ? ' → ' + n(cur, 2) + (tierP ? ' (прокачка ×' + n(D, 3) + ': шаги по +' + tierP + '% от нынешнего, ' + n(cost, 0) + ' AP)' : ' (прокачка +' + n(pp, 1) + '% от начального, ' + n(cost, 0) + ' AP)') : '') + ' × ' + n(F, 3) + ' (сила атрибута, ' + rules.scopes[sc].label.toLowerCase() + ') = ' + n(value, 2) } };
  }
  function expandPlain(text, power, rules) {
    var out = [];
    function tempSeg(sign, numStr, sign2, num2Str, gap, suffix) {
      var num = pnum(numStr), cold = sign === '-', U = rules.abilities.upgrade;
      var cur = num2Str ? (cold ? pnum(num2Str) : (sign2 === '-' ? -pnum(num2Str) : pnum(num2Str))) : num;   // у холода «-50 → -90» и «-50 → 90» — одно и то же
      var key = cold ? 'cold' : 'heat', gain = cur - num, ap = upgradeCost(key, gain, rules);
      // сила атрибута (аспект «мощность») усиливает и температуру: бафф ×1,5 → 500 °C становится 750 °C, дебафф ÷1,5 → 333 °C
      var raw = cold ? -num - gain : num + gain, PF = power && power.scopes && power.scopes.power ? power.scopes.power.value / power.base : 1;
      var value = raw * PF, TC = (rules.statusCaps || {}).temperature, tcap = '';
      if (TC && value > TC.max) { value = TC.max; tcap = ' → предел ' + TC.max + ' °C'; } else if (TC && value < TC.min) { value = TC.min; tcap = ' → предел ' + TC.min + ' °C'; }
      return { temp: { key: key, num: cold ? -num : num, plus: sign === '+', suffix: gap + suffix, value: value, raw: raw, power: PF, allocAp: ap, cost: ap, gain: gain,
        formula: (cold ? '−' + n(num, 2) : n(num, 2)) + (gain ? (cold ? ' − ' : ' + ') + n(gain, 2) + ' (прокачка: ' + n(gain, 2) + ' °C ÷ ' + (cold ? U.coldPerStep : U.heatPerStep) + ' °C × ' + U.stepAp + ' AP = ' + n(ap, 0) + ' AP)' : '') + (PF !== 1 ? (gain ? ' = ' + n(raw, 2) : '') + ' × ' + n(PF, 3) + ' (сила атрибута, мощность)' : '') + ' = ' + n(raw * PF, 2) + ' °C' + tcap, capped: !!tcap } };
    }
    function plain(chunk) {
      var last = 0;
      findTemps(chunk).forEach(function (t) {
        plainUnits(chunk.slice(last, t.start));
        out.push(tempSeg(isMinus(t.sign) ? '-' : t.sign, t.num, isMinus(t.sign2) ? '-' : t.sign2, t.num2, t.gap, t.suffix));
        last = t.end;
      });
      plainUnits(chunk.slice(last));
    }
    function plainUnits(chunk) {
      var last = 0;
      findUnits(chunk, rules).forEach(function (u) {
        if (u.low) {   // начало диапазона растёт вместе с концом, отдельно не прокачивается
          if (u.low.start > last) out.push({ text: chunk.slice(last, u.low.start) });
          out.push(scaledSeg(u.low.num, '', u.scope, power, rules, false));
          last = u.low.end;
        }
        if (u.start > last) out.push({ text: chunk.slice(last, u.start) });
        out.push(scaledSeg(u.num, u.gap + u.unit, u.scope, power, rules, false, u.num2));
        last = u.end;
      });
      if (last < chunk.length) out.push({ text: chunk.slice(last) });
    }
    var re = /\{([=~])\s*(?:(radius|power|speed|all|радиус|мощность|скорость|все)\s+)?([^{}]*?)\s*\}|\{\s*(?:(?:ролл|roll|бросок)\s*)?[dдк](\d+)[\s:]+(\d+)(?:\s*(?:→|->|=>|>)\s*(\d+))?\s*\}/gi, last = 0, m;
    text = String(text || '');
    while ((m = re.exec(text)) !== null) {
      plain(text.slice(last, m.index));
      if (m[4]) out.push(rollSeg(m[4], m[5], m[6], rules));
      else if (m[1] === '=') out.push({ fixed: m[3] });
      else {
        var nm = new RegExp('^(' + NUM + ')(?:\\s*(?:→|->|=>)\\s*(' + NUM + '))?([\\s\\S]*)$').exec(m[3]);
        if (nm) { out.push(scaledSeg(nm[1], '', m[2] ? SCOPE_ALIAS[m[2].toLowerCase()] : 'all', power, rules, true, nm[2])); if (nm[3]) out.push({ text: nm[3] }); }
        else out.push({ text: m[3] });
      }
      last = re.lastIndex;
    }
    plain(text.slice(last));
    return out;
  }
  /**
   * Лимиты методички анкетолога: проверяем ИСХОДНЫЕ числа способности («было»), прокачка их может превышать.
   * items — результат scanUpgradable. Возвращает список строк-предупреждений (пусто — всё в рамках).
   */
  var PHYS_POOLS = ['punch', 'lift', 'speed', 'reaction'];
  function methodCheck(a, items, rules) {
    var M = rules.abilities.methodology; if (!M || !items) return [];
    var pers = a.persona === true && !a.parentId, L = pers ? M.persona : M.start, out = [], who = pers ? 'олицетворения' : 'на старте';
    var pct = function (it) { return it.unit === '×' ? (it.from - 1) * 100 : it.from; };
    var stats = {}, n0 = function (x) { return n(x, 1); };
    items.forEach(function (it) {
      if (it.kind !== 'tag' || it.childMul) return;
      var p = pct(it);
      if (it.pool === 'all') PHYS_POOLS.forEach(function (k) { stats[k] = Math.max(stats[k] || 0, p); });
      else if (PHYS_POOLS.indexOf(it.pool) !== -1) stats[it.pool] = Math.max(stats[it.pool] || 0, p);
    });
    var keys = Object.keys(stats).filter(function (k) { return stats[k] > 0; });
    if (keys.length) {
      var cap = pers ? (keys.length >= PHYS_POOLS.length ? L.physAll : L.physOne - L.physStepDown * (keys.length - 1)) : L.physMax;
      keys.forEach(function (k) {
        if (stats[k] > cap + 1e-9) out.push((rules.abilities.stats[k] || {}).label + ': +' + n0(stats[k]) + '% — больше лимита ' + who + ' (+' + n0(cap) + '%' + (pers ? ' при ' + keys.length + ' стат.' : ', то есть ×' + n(1 + cap / 100, 2)) + ')');
      });
    }
    items.forEach(function (it) {
      if (it.kind === 'tag' && it.pool === 'durability' && !it.childMul) {
        var dc = pers ? L.durabilityMax : L.physMax; if (pct(it) > dc + 1e-9) out.push('Прочность: +' + n0(pct(it)) + '% — больше лимита ' + who + ' (+' + n0(dc) + '%)');
      }
      if (it.kind === 'tag' && (it.pool === 'status' || it.pool === 'statusAll' || it.pool === 'statusAttr')) {
        var sm = it.pool === 'statusAttr' ? L.attrStatusMax : L.statusMax;
        if (pct(it) > sm + 1e-9) out.push(it.label + ': ' + n0(pct(it)) + '% — больше лимита ' + who + ' (' + n0(sm) + '%)');
      }
      if (it.kind === 'temp') {
        if (it.pool === 'heat' && it.from > L.heatMax) out.push('Нагрев ' + n0(it.from) + ' °C — больше лимита ' + who + ' (' + L.heatMax + ' °C)');
        if (it.pool === 'cold' && it.from < L.coldMin) out.push('Охлаждение ' + n0(it.from) + ' °C — ниже лимита ' + who + ' (' + L.coldMin + ' °C)');
      }
      if (it.kind === 'roll') rollWarn(it.N, it.from, it.to, rules).forEach(function (w) { out.push(w); });
      if (it.kind === 'scaled' && it.pool === 'radius') {
        var u = String(it.unit || '').toLowerCase(), k = /^км/.test(u) ? 1000 : /^см/.test(u) ? 0.01 : /^мм/.test(u) ? 0.001 : /^м/.test(u) ? 1 : 0;
        if (k && it.from * k > L.distanceMaxM) out.push('Расстояние ' + n0(it.from) + ' ' + it.unit + ' — больше лимита ' + who + ' (' + L.distanceMaxM + ' м)');
      }
    });
    return out;
  }
  /** Правила, в которых прокачка способностей заменена на прокачку олицетворения (шаг 1000 AP общего счётчика). */
  function personaRules(rules) {
    var pu = rules.abilities.personaUpgrade; if (!pu) return rules;
    return Object.assign({}, rules, { abilities: Object.assign({}, rules.abilities, { upgrade: pu }) });
  }
  /**
   * Классификация атрибута меняет прирост за шаг прокачки: физ. статы, прочность (тело / выживание),
   * эффекты на других (бафы, дебаффы, температура). Стамина, счётчики, дальность и роллы не меняются.
   */
  function classRules(rules, cls) {
    var C = ((rules.abilities.classifications || {})[cls]) || null;
    if (!C || (C.phys === 1 && C.durability === 1 && C.status === 1 && C.temp === 1)) return rules;
    var u = Object.assign({}, rules.abilities.upgrade);
    u.uniquePercentPerStep = u.uniquePercentPerStep != null ? u.uniquePercentPerStep : u.physPercentPerStep;
    u.physPercentPerStep *= C.phys;
    u.durabilityPercentPerStep = (u.durabilityPercentPerStep != null ? u.durabilityPercentPerStep : u.uniquePercentPerStep) * C.durability;
    u.statusPercentPerStep *= C.status;
    if (u.attrStatusPercentPerStep != null) u.attrStatusPercentPerStep *= C.status;
    u.heatPerStep *= C.temp; u.coldPerStep *= C.temp;
    u.classification = cls;
    return Object.assign({}, rules, { abilities: Object.assign({}, rules.abilities, { upgrade: u }) });
  }
  /** Правила прокачки конкретной способности: олицетворение (шаг 1000 AP) и классификация (у олицетворения — своя, если задана). */
  function abilityRules(rules, a, attrCls) {
    var pers = a && a.persona === true && !a.parentId;
    return classRules(pers ? personaRules(rules) : rules, (pers && a.classification) || attrCls || 'universal');
  }
  /** Олицетворение: AP для прокачки = полные тысячи общего AP, набранные после получения. */
  function personaPool(totalAp, gotAt, rules) {
    var pu = rules.abilities.personaUpgrade || rules.abilities.upgrade, d = (num(totalAp, 0) || 0) - (num(gotAt, 0) || 0);
    return d > 0 ? Math.floor(d / pu.stepAp) * pu.stepAp : 0;
  }
  /**
   * Старый формат: AP вкладывались в пункты (alloc), прибавка шла каждой метке пункта.
   * Переводим в текст: {сила 50%} при 100 AP в силу → {сила 50% → 80%}; температура, расстояния — так же.
   */
  function fmtNum(x) { return String(Math.round(x * 1000) / 1000); }
  function migrateAlloc(a, rules) {
    var al = a && a.alloc, any = al && Object.keys(al).some(function (k) { return parseFloat(al[k]) > 0; });
    if (!any) return a;
    var defs = rules.abilities.stats, effects = rules.abilities.effects, child = !!a.parentId, ui = 0;
    var map = {}, eff = {};
    Object.keys(defs).forEach(function (k) { [k].concat(defs[k].aliases || []).forEach(function (x) { map[x.toLowerCase()] = k; }); });
    Object.keys(effects).forEach(function (k) { [k].concat(effects[k].aliases || []).forEach(function (x) { eff[x.toLowerCase()] = k; }); });
    function g(pool) { var v = parseFloat(al[pool]); return v > 0 ? upgradeGain(pool, v, rules) : 0; }
    /** Вставляет «→ стало» после чисел, у которых его ещё нет. */
    function put(t, found, fn) {
      var res = '', last = 0;
      found.forEach(function (x) { if (x.num2) return; var v = fn(x); if (v === null) return; var at = t.indexOf(x.num, x.start) + x.num.length; res += t.slice(last, at) + ' → ' + v; last = at; });
      return res + t.slice(last);
    }
    function plain(t) {
      t = put(t, findTemps(t), function (x) {
        var cold = isMinus(x.sign), gn = g(cold ? 'cold' : 'heat');
        return gn ? (cold ? '-' : '') + fmtNum(pnum(x.num) + gn) : null;
      });
      return put(t, findUnits(t, rules), function (x) {
        var pool = x.scope === 'radius' ? 'radius' : 'other', gn = g(pool), v = pnum(x.num); if (!gn) return null;
        if (pool === 'other') return fmtNum(v * (1 + gn / 100));
        var U0 = rules.abilities.upgrade, st = parseFloat(al.radius) / U0.stepAp * (U0.distanceStepsPerStep || 1);
        return fmtNum(v * Math.pow(1 + distTier(v, x.unit, rules) / 100, st));
      });
    }
    function one(text) {
      text = String(text == null ? '' : text);
      var out = '', last = 0, re = /\{[^{}]*\}/g, m;
      while ((m = re.exec(text)) !== null) {
        out += plain(text.slice(last, m.index));
        var tag = m[0], tm = TAG_RE().exec(tag), fm = new RegExp('^\\{~\\s*((?:radius|power|speed|all|радиус|мощность|скорость|все)\\s+)?(' + NUM + ')([\\s\\S]*)\\}$', 'i').exec(tag);
        if (tm && !tm[6]) {
          var nm0 = tm[1].trim().toLowerCase(), key = map[nm0], ek = key ? null : eff[nm0], effAll = false, pw = nm0.split(/\s+/);
          if (!key && !ek && pw.length > 1 && eff[pw[0]] && ALL_AFTER.indexOf(pw.slice(1).join(' ')) !== -1) { ek = eff[pw[0]]; effAll = true; }
          var isAll = !key && !ek && ALL_WORDS.indexOf(nm0) !== -1, pool = null;
          if (ek) { pool = effAll ? 'statusAll' : (effects[ek].pool || 'status'); if (pool === 'unique') pool = uniqueKey(ui++); }
          else if (isAll) pool = 'all'; else if (key) pool = key;
          var gn = pool ? g(pool) : 0, mk = tagMark(tm), nv = pnum(tm[3]);
          if (gn) {
            var cur = mk === 'x' ? nv + gn / 100 : (child && !ek && mk !== '%') ? nv + gn / 100 : nv + gn;
            var sfx = mk === '%' ? '%' : '', pre = mk === 'x' ? 'x' : '';
            tag = '{' + tm[1].trim() + ' ' + pre + tm[3] + sfx + ' → ' + pre + fmtNum(cur) + sfx + '}';
          }
        } else if (fm && !/→|->|=>/.test(fm[3])) {
          var gf = g('other'); if (gf) tag = '{~ ' + (fm[1] || '') + fm[2] + ' → ' + fmtNum(pnum(fm[2]) * (1 + gf / 100)) + fm[3].replace(/\s+$/, '') + '}';
        }
        out += tag; last = re.lastIndex;
      }
      return out + plain(text.slice(last));
    }
    var b = Object.assign({}, a, { alloc: {} });
    b.description = one(a.description);
    b.pros = (a.pros || []).map(one); b.cons = (a.cons || []).map(one);
    return b;
  }
  /**
   * Для формы: все прокачиваемые числа способности по порядку (описание, плюсы, минусы) с позициями в тексте,
   * чтобы поля «было / стало» могли переписать текст. Чистая функция, без DOM.
   *   item: { field, start, end, kind: tag|temp|scaled|forced, label, context, pool, unit, from, to, gain, cost, ... }
   */
  function scanUpgradable(a, rules) {
    var defs = rules.abilities.stats, effects = rules.abilities.effects, child = !!a.parentId, out = [];
    var map = {}, eff = {};
    Object.keys(defs).forEach(function (k) { [k].concat(defs[k].aliases || []).forEach(function (x) { map[x.toLowerCase()] = k; }); });
    Object.keys(effects).forEach(function (k) { [k].concat(effects[k].aliases || []).forEach(function (x) { eff[x.toLowerCase()] = k; }); });
    function ctx(text, s, e) {
      var after = text.slice(e).replace(/^[\s,.:;—-]+/, '').split(/[.\n;{]/)[0].trim(), before = text.slice(0, s).split(/[.\n;}]/).pop().trim();
      var c = after || before; return c.length > 40 ? c.slice(0, 39) + '…' : c;
    }
    function fin(it, text) {
      it.context = ctx(text, it.start, it.end);
      var gp;
      if (it.kind === 'tag') gp = it.mark === 'x' || (it.mark === '' && it.childMul) ? (it.to - it.from) * 100 : it.to - it.from;
      else if (it.kind === 'temp') gp = it.pool === 'cold' ? Math.abs(it.to) - Math.abs(it.from) : it.to - it.from;
      else gp = it.from ? (it.to / it.from - 1) * 100 : 0;
      if (it.kind === 'roll') gp = it.to - it.from;
      it.gain = gp; it.cost = it.kind === 'roll' ? rollCost(it.N, it.from, it.to, rules) : it.pool === 'radius' ? distCost(it.from, it.to, it.unit, rules) : upgradeCost(it.pool, gp, rules);
      out.push(it);
    }
    function plain(field, text, s0, e0) {
      var seg = text.slice(s0, e0), temps = findTemps(seg);
      temps.forEach(function (t) {
        var cold = isMinus(t.sign), f0 = pnum(t.num), t0 = t.num2 ? pnum(t.num2) : f0;
        fin({ field: field, start: s0 + t.start, end: s0 + t.end, kind: 'temp', pool: cold ? 'cold' : 'heat', label: cold ? 'Охлаждение' : 'Нагрев', unit: '°C',
          from: cold ? -f0 : f0, to: cold ? -Math.abs(t0) : (isMinus(t.sign2) ? -t0 : t0), sign: t.sign, gap: t.gap, suffix: t.suffix }, text);
      });
      findUnits(seg, rules).forEach(function (u) {
        if (temps.some(function (t) { return u.start < t.end && u.end > t.start; })) return;
        var f1 = pnum(u.num);
        fin({ field: field, start: s0 + u.start, end: s0 + u.end, kind: 'scaled', pool: u.scope === 'radius' ? 'radius' : 'other', label: u.scope === 'radius' ? 'Радиус / дальность' : u.scope === 'speed' ? 'Скорость (число)' : u.scope === 'power' ? 'Масса / сила (число)' : 'Число',
          unit: u.unit, from: f1, to: u.num2 ? pnum(u.num2) : f1, gap: u.gap }, text);
      });
    }
    function scan(field, text) {
      text = String(text == null ? '' : text);
      var re = /\{[^{}]*\}/g, last = 0, m;
      while ((m = re.exec(text)) !== null) {
        plain(field, text, last, m.index);
        last = re.lastIndex;
        var tag = m[0], tm = TAG_RE().exec(tag);
        if (tm && tm.index === 0 && tm[0].length === tag.length) {
          var nm0 = tm[1].trim().toLowerCase(), key = map[nm0], ek = key ? null : eff[nm0], effAll = false, pw = nm0.split(/\s+/);
          if (!key && !ek && pw.length > 1 && eff[pw[0]] && ALL_AFTER.indexOf(pw.slice(1).join(' ')) !== -1) { ek = eff[pw[0]]; effAll = true; }
          var isAll = !key && !ek && ALL_WORDS.indexOf(nm0) !== -1;
          if (!key && !ek && !isAll) continue;
          var ref = tagRef(text, m.index, re.lastIndex, key); if (ref && ref.bad) continue;
          var pool = ek ? (effAll ? 'statusAll' : (effects[ek].pool || 'status')) : isAll ? 'all' : key;
          var label = ek ? effects[ek].label + (effAll ? ' (все статы)' : '') : isAll ? 'Все статы' : defs[key].label + (ref ? ' (от стата №' + ref.no + ')' : '');
          var mk = tagMark(tm), f2 = pnum(tm[3]);
          fin({ field: field, start: m.index, end: re.lastIndex, kind: 'tag', pool: pool, label: label, name: tm[1].trim(), mark: mk, childMul: (child || !!ref) && !ek,
            unit: mk === 'x' || (mk === '' && (child || ref) && !ek) ? '×' : '%', from: f2, to: tm[6] ? pnum(tm[6]) : f2 }, text);
          continue;
        }
        var rm = /^\{\s*((?:(?:ролл|roll|бросок)\s*)?[dдк])(\d+)[\s:]+(\d+)(?:\s*(?:→|->|=>|>)\s*(\d+))?\s*\}$/i.exec(tag);
        if (rm) { var rf = pnum(rm[3]); fin({ field: field, start: m.index, end: re.lastIndex, kind: 'roll', pool: 'roll', label: 'Ролл d' + rm[2], unit: 'из ' + rm[2], N: parseInt(rm[2], 10), prefix: rm[1], from: rf, to: rm[4] ? pnum(rm[4]) : rf }, text); continue; }
        var fm = new RegExp('^\\{~\\s*((?:radius|power|speed|all|радиус|мощность|скорость|все)\\s+)?(' + NUM + ')(?:\\s*(?:→|->|=>)\\s*(' + NUM + '))?([\\s\\S]*)\\}$', 'i').exec(tag);
        if (fm) { var f3 = pnum(fm[2]); fin({ field: field, start: m.index, end: re.lastIndex, kind: 'forced', pool: 'other', label: 'Число', unit: fm[4].trim(), scopeWord: fm[1] || '', rest: fm[4], from: f3, to: fm[3] ? pnum(fm[3]) : f3 }, text); }
      }
      plain(field, text, last, text.length);
    }
    scan('description', a.description);
    (a.pros || []).forEach(function (t, i) { scan('pros.' + i, t); });
    (a.cons || []).forEach(function (t, i) { scan('cons.' + i, t); });
    return out;
  }
  /** Текст с новыми «было / стало» для одного найденного числа. */
  function rewriteUpgradable(text, it, from, to) {
    var f = fmtNum(from), t = fmtNum(to), same = Math.abs(from - to) < 1e-9, s;
    if (it.kind === 'tag') {
      var pre = it.mark === 'x' ? 'x' : '', sfx = it.mark === '%' ? '%' : '';
      s = '{' + it.name + ' ' + pre + f + sfx + (same ? '' : ' → ' + pre + t + sfx) + '}';
    } else if (it.kind === 'temp') {
      var cold = it.pool === 'cold', fa = fmtNum(Math.abs(from)), ta = fmtNum(Math.abs(to));
      s = (cold ? '-' : (it.sign === '+' ? '+' : (from < 0 ? '-' : ''))) + fa + (same ? '' : ' → ' + (cold || to < 0 ? '-' : '') + ta) + it.gap + it.suffix;
    } else if (it.kind === 'scaled') s = f + (same ? '' : ' → ' + t) + it.gap + it.unit;
    else if (it.kind === 'roll') s = '{' + it.prefix + it.N + ' ' + f + (same ? '' : ' → ' + t) + '}';
    else s = '{~ ' + it.scopeWord + f + (same ? '' : ' → ' + t) + it.rest + '}';
    return text.slice(0, it.start) + s + text.slice(it.end);
  }
  /** Для формы, до сохранения: { id способности: { stats: [{ no, label, src }] — номера статов для {1{…}}, issues: [{ src, why }] — что не посчиталось и почему } }. */
  function abilityNotes(ch, rules) {
    var out = {};
    compute(ch, rules, { mode: 'base' }).derived.abilities.forEach(function (a) {
      var o = out[a.id] = { stats: a.stats, issues: [] };
      [a.segments].concat(a.pros, a.cons).forEach(function (sg) { sg.forEach(function (s) { if (s.missing && s.why) o.issues.push({ src: s.text, why: s.why }); }); });
    });
    return out;
  }
  /** user — по каждому стату результат abilityBase() или просто число (стат без бафов). */
  function abilityStats(list, user, power, ap, rules, attrCls) {
    var rootRules = rules;
    var defs = rules.abilities.stats, items = (list || []).filter(function (a) { return a && a.id; });
    var byId = {}, done = {}, busy = {}, pending = [];
    items.forEach(function (a) { byId[a.id] = a; });

    /** Значение показателя от чужого стата: base × k (реакция: ÷ k). */
    function fromBase(line, base, note) {
      var low = line.betterLower, dv = function (x) { return low ? base / x : base * x; };
      line.base = base; line.value = dv(line.k); line.valueNoUpgrade = dv(line.k0);
      line.formula = n(base, 1) + (low ? ' ÷ ' : ' × ') + n(line.k, 3) + (line.bonusPp ? ' (было ×' + n(line.k0, 3) + ', прокачка +' + n(line.bonusPp, 2) + '%)' : '') + note + ' = ' + n(line.value, 1) + ' ' + line.unit;
      if (line.key === 'speed') line.ms = kmhToMs(line.value);
    }
    /** Откуда берёт число {1{…}}: { line } — стат с этим номером, либо { why } — объяснение для карточки и формы. */
    function refSource(line, no, lines, stats) {
      if (line.no === no) return { why: 'стат №' + no + ' — это сама эта метка' };
      if (!stats[no - 1]) return { why: 'стата №' + no + ' нет: в этой способности их ' + stats.length };
      var list = lines.filter(function (l) { return l.no === no; }), same = list.filter(function (l) { return l.unit === line.unit; });   // {все …} — один номер на четыре стата
      function by(key) { return same.filter(function (l) { return l.key === key; })[0]; }
      if (!list.length) return { why: 'стат №' + no + ' ' + stats[no - 1].src + ' сам не посчитался' };
      if (!same.length) return { why: '«' + line.label + '» (' + line.unit + ') нельзя посчитать от стата №' + no + ' «' + list[0].label + '» (' + list[0].unit + '): единицы разные' };
      return { line: by(line.key) || by('punch') || same[0] };
    }

    function build(a) {
      if (done[a.id]) return done[a.id];
      if (busy[a.id]) return null;               // цикл родителей: считаем как основную
      busy[a.id] = true;
      var persona = a.persona === true && !a.parentId, rules = abilityRules(rootRules, a, attrCls);
      var parent = a.parentId && a.parentId !== a.id && byId[a.parentId] ? build(byId[a.parentId]) : null;
      var lines = [], U = rules.abilities.upgrade;
      a = migrateAlloc(a, rules);   // старые данные: вложенные AP → «было → стало» в тексте
      var targets = abilityTargets(a, rules), alloc = {};
      ALLOC_ORDER.forEach(function (k) { alloc[k] = 0; });
      var temps = [], uix = 0, upgrades = [], stats = [];   // stats — все метки со статами по порядку, их номера и пишут в {1{…}}
      function spend(pool, cost, item) { if (cost > 0) { alloc[pool] = (alloc[pool] || 0) + cost; item.cost = cost; upgrades.push(item); } }
      function setK(line, k0, k, label, free) {
        line.k0 = k0; line.k = k; line.bonusPp = (k - k0) * 100; line.allocAp = free ? 0 : upgradeCost(line.pool, line.bonusPp, rules);
        spend(line.pool, line.allocAp, { label: label, pool: line.pool, from: '×' + n(k0, 3), to: '×' + n(k, 3), gain: '+' + n(line.bonusPp, 1) + '%' });
      }
      function segsFor(text) { var raw = parseAbilityText(text, defs, rules.abilities.effects, rules.abilities.allStats).map(function (s) {
        if (!s.token) { if (s.stat) stats.push({ no: stats.length + 1, label: s.stat, src: s.text }); return s; }
        var tk = s.token;
        if (tk.effect) {
          var ef = rules.abilities.effects[tk.effect], pc = function (v) { return tk.mark === 'x' ? (v - 1) * 100 : v; }, pe = pc(tk.num0), ep = tk.effAll ? 'statusAll' : (ef.pool || 'status'); if (ep === 'unique') ep = uniqueKey(uix++);
          var bp = pc(tk.num) - pe, ecost = upgradeCost(ep, bp, rules), pu = pe + bp, uF = isUnique(ep) ? power.scopes.all.value / power.base : 1, pn = pu * uF;
          var el = { key: isUnique(ep) ? ep : 'status', pool: ep, effAll: !!tk.effAll, kind: 'effect', effect: tk.effect, label: ef.label + (tk.effAll ? ' (все статы)' : ''), unit: '%', src: tk.src, percent: pe, bonusPp: bp, allocAp: ecost, cost: ecost, percentUp: pu, factorUp: 1 + pu / 100, power: uF, percentNow: pn, factorNow: 1 + pn / 100, factor: 1 + pe / 100, value: pn,
            formula: n(pe, 1) + '%' + (bp ? ' + ' + n(bp, 2) + '% (прокачка: ' + n(ecost, 0) + ' AP)' : '') + (uF !== 1 ? (bp ? ' = ' + n(pu, 1) + '%' : '') + ' × ' + n(uF, 3) + ' (сила атрибута)' : '') + ' = ' + n(pn, 1) + '% (' + (/debuff/i.test(tk.effect) ? '÷' : '×') + n(1 + pn / 100, 2) + ')' };
          spend(ep, ecost, { label: el.label, pool: ep, from: n(pe, 1) + '%', to: n(pu, 1) + '%', gain: '+' + n(bp, 1) + '%' });
          lines.push(el);
          return { line: el };
        }
        if (!tk.viaAll || tk.allFirst) stats.push({ no: stats.length + 1, label: tk.viaAll ? 'Все статы' : defs[tk.key].label, src: tk.src });
        var def = defs[tk.key], pool = tk.viaAll ? 'all' : tk.key, low = !!def.betterLower, line = { key: tk.key, pool: pool, label: def.label, unit: def.unit, src: tk.src, viaAll: !!tk.viaAll, betterLower: low, no: stats.length };
        if (tk.ref) {
          // процент у основной способности — прибавка (50% = ×1,5), у подспособности — доля; без знака — множитель
          var rk = function (v) { return tk.mark === '%' ? (parent ? 0 : 1) + v / 100 : v; };
          setK(line, rk(tk.num0), rk(tk.num), def.label);
          pending.push({ id: a.id, line: line, src: tk.src, why: function () { return refSource(line, tk.ref.no, lines, stats).why || 'метки ссылаются друг на друга по кругу'; }, fill: function () {
            var s = refSource(line, tk.ref.no, lines, stats); if (!s.line || s.line.value === undefined) return false;
            line.own = true; line.refLabel = s.line.label; line.refNo = tk.ref.no;
            fromBase(line, s.line.value, ' (от стата №' + tk.ref.no + ' «' + s.line.label + '» этой способности)'); return true;
          } });
          lines.push(line);
          return { line: line };
        }
        if (parent) {
          var pl = parent.lines.filter(function (l) { return l.key === tk.key; })[0];
          var noStat = 'у способности «' + parent.name + '», к которой относится эта подспособность, нет метки «' + def.label + '»: доля считается от неё';
          if (!pl) return { text: tk.src, missing: true, why: noStat };
          var kOf = function (v) { return tk.mark === '%' ? v / 100 : v; };
          setK(line, kOf(tk.num0), kOf(tk.num), tk.viaAll ? 'Все статы' : def.label, tk.viaAll && !tk.allFirst);
          line.child = true; line.parentName = parent.name;
          var note = ' (от «' + parent.name + '»)';
          if (pl.value !== undefined) fromBase(line, pl.value, note);
          else pending.push({ id: a.id, line: line, src: tk.src, why: function () { return noStat; }, fill: function () { if (pl.value === undefined) return false; fromBase(line, pl.value, note); return true; } });
        } else {
          var pcOf = function (v) { return tk.mark === 'x' ? (v - 1) * 100 : v; }, pct = pcOf(tk.num0);
          var F = power.scopes[def.scope].value / power.base;
          var bonusPp = pcOf(tk.num) - pct, pctNow = pct + bonusPp, scost = tk.viaAll && !tk.allFirst ? 0 : upgradeCost(pool, bonusPp, rules);
          line.percent = pct; line.factor = 1 + pct / 100; line.power = F;
          line.bonusPp = bonusPp; line.allocAp = scost;
          spend(pool, scost, { label: tk.viaAll ? 'Все статы' : def.label, pool: pool, from: n(pct, 1) + '%', to: n(pctNow, 1) + '%', gain: '+' + n(bonusPp, 1) + '%' }); line.percentNow = pctNow; line.factorNow = 1 + pctNow / 100;
          line.effPercent = pctNow * F; line.effFactor = 1 + line.effPercent / 100;
          var ub = typeof user[tk.key] === 'number' ? { base: user[tk.key], rest: 1, parts: [], attr: 0 } : user[tk.key];
          var dv = function (p) { var x = ub.rest * sumFactor(ub.attr, p); return low ? ub.base / x : ub.base * x; };
          line.base = ub.base; line.parts = ub.parts; line.attrPercent = ub.attr; line.sumFactor = sumFactor(ub.attr, line.effPercent);
          line.value = dv(line.effPercent); line.valueNoUpgrade = dv(pct * F);
          var others = ub.parts.map(function (x) { return ' ' + x.op + ' ' + n(x.factor, 3) + ' (' + x.label + ')'; }).join('');
          line.formula = n(ub.base, 1) + others + (low ? ' ÷ ' : ' × ') + '(1' + (ub.attr ? (ub.attr < 0 ? ' − ' : ' + ') + n(Math.abs(ub.attr), 1) + '% (атрибут)' : '') +
            ' + ' + (bonusPp ? '(' + n(pct, 1) + ' + ' + n(bonusPp, 2) + ' прокачка)' : n(pct, 1)) + '%' + (F !== 1 ? ' × ' + n(F, 3) + ' (сила атрибута)' : '') + (ub.attr ? ' (способность)' : '') + ') = ' +
            n(ub.base, 1) + others.replace(/ \([^()]*\)/g, '') + (low ? ' ÷ ' : ' × ') + n(line.sumFactor, 3) + ' = ' + n(line.value, 1) + ' ' + def.unit;
        }
        if (tk.key === 'speed' && line.value !== undefined) line.ms = kmhToMs(line.value);
        lines.push(line);
        return { line: line };
      });
      return [].concat.apply([], raw.map(function (s) { return s.text !== undefined && !s.missing ? expandPlain(s.text, power, rules) : [s]; })).map(function (x) {
        if (x.temp) { temps.push(x.temp); spend(x.temp.key, x.temp.cost, { label: x.temp.key === 'cold' ? 'Охлаждение' : 'Нагрев', pool: x.temp.key, from: n(x.temp.num, 1) + ' °C', to: n(x.temp.num + (x.temp.key === 'cold' ? -x.temp.gain : x.temp.gain), 1) + ' °C', gain: (x.temp.key === 'cold' ? '−' : '+') + n(Math.abs(x.temp.gain), 1) + ' °C' }); }
        if (x.roll) spend('roll', x.roll.cost, { label: 'Ролл d' + x.roll.N, pool: 'roll', from: n(x.roll.from, 0) + '/' + x.roll.N, to: n(x.roll.to, 0) + '/' + x.roll.N, gain: '+' + n(x.roll.to - x.roll.from, 0) });
        if (x.scaled) spend(x.scaled.pool, x.scaled.cost, { label: x.scaled.pool === 'radius' ? 'Радиус / дальность' : 'Число', pool: x.scaled.pool, from: n(x.scaled.num, 2) + x.scaled.suffix, to: n(x.scaled.cur, 2) + x.scaled.suffix, gain: '+' + n(x.scaled.gainPp, 1) + '%' });
        return x;
      }); }
      var segments = segsFor(a.description);
      var strs = function (v) { return (Array.isArray(v) ? v : []).map(function (x) { return String(x == null ? '' : x).trim(); }).filter(Boolean); };
      var prosSegs = strs(a.pros).map(segsFor), consSegs = strs(a.cons).map(segsFor);
      var fixed = !!a.fixedCost;
      var res = { id: a.id, name: a.name || '', description: a.description || '', ap: persona ? personaPool(ap, a.personaAp, rules) : num(a.ap, 0), persona: persona, personaAp: persona ? num(a.personaAp, 0) : null, upgrade: U, subCount: Math.max(0, Math.floor(num(a.subCount, 0) || 0)), parentId: parent ? a.parentId : '', parentName: parent ? parent.name : '',
        entry: num(a.entryCost, null), upkeep: num(a.upkeepCost, null), upkeepNote: a.upkeepNote || '', fixedCost: fixed, segments: segments, pros: prosSegs, cons: consSegs, lines: lines, stats: stats, temps: temps,
        images: (Array.isArray(a.images) ? a.images : []).filter(function (u) { return typeof u === 'string' && /^(data:image\/|https:\/\/)/.test(u); }).slice(0, rules.abilities.maxImages || 6) };
      var total = 0; Object.keys(alloc).forEach(function (k) { total += alloc[k]; });
      res.counterLabels = counterLabels(a, rules);
      res.alloc = alloc; res.targets = targets; res.allocTotal = total; res.upgrades = upgrades; res.allocFree = res.ap - total; res.upgradeSteps = Math.floor(res.ap / U.stepAp);
      res.entryEff = res.entry === null ? null : fixed ? res.entry : reduceCost(res.entry, ap, rules);
      res.upkeepEff = res.upkeep === null ? null : fixed ? res.upkeep : reduceCost(res.upkeep, ap, rules);
      busy[a.id] = false; done[a.id] = res;
      return res;
    }
    var out = items.map(build).filter(Boolean);
    // показатели, которые считаются от других статов способности: досчитываем, когда готовы все
    while (pending.length) {
      var left = pending.filter(function (p) { return !p.fill(); });
      if (left.length === pending.length) break;
      pending = left;
    }
    pending.forEach(function (p) { p.reason = p.why(); });
    pending.forEach(function (p) {   // нет такой способности или стата, либо ссылки по кругу: метка остаётся текстом
      var r = done[p.id]; r.lines.splice(r.lines.indexOf(p.line), 1);
      [r.segments].concat(r.pros, r.cons).forEach(function (sg) { sg.forEach(function (s, i) { if (s.line === p.line) sg[i] = { text: p.src, missing: true, why: p.reason }; }); });
    });
    // подспособности, добавленные прокачкой (счётчик subCount), стоят по шагу прокачки каждая: 100 AP, у олицетворения 1000
    out.forEach(function (r) {
      r.childAp = r.subCount * r.upgrade.stepAp; r.allocFree = r.ap - r.allocTotal - r.childAp;
      r.upgradeSteps = Math.floor(r.ap / r.upgrade.stepAp);
    });
    // олицетворение всегда первым
    out.sort(function (x, y) { return (y.persona ? 1 : 0) - (x.persona ? 1 : 0); });
    return out;
  }
  /* ---------- калькуляторы ---------- */

  function pressure(lift, areaCm2, rules) {
    var L = rules.lift, raw = lift / areaCm2, cap = lift * L.pressureMaxMultiplier, v = Math.min(raw, cap);
    return { value: v, raw: raw, cap: cap, capped: raw > cap, area: areaCm2,
      formula: n(lift, 1) + ' ÷ ' + n(areaCm2, 2) + ' см² = ' + n(raw, 2) + ' кг/см²' + (raw > cap ? ' → потолок ×' + L.pressureMaxMultiplier + ' = ' + n(cap, 1) : '') };
  }

  function waterRun(massKg, speedMs, rules) {
    var W = rules.speed.water, need;
    if (massKg <= W.heavyThresholdKg) need = W.baseMs;
    else need = W.heavyMs + W.stepMs * Math.max(0, Math.ceil((massKg - W.heavyThresholdKg) / W.stepKg) - 1);
    return { requiredMs: need, currentMs: speedMs, available: speedMs >= need,
      deficitMs: Math.max(0, need - speedMs), deficitKmh: Math.max(0, msToKmh(need - speedMs)),
      formula: 'масса ' + (massKg || '?') + ' кг → нужно ' + need + ' м/с; есть ' + n(speedMs, 2) + ' м/с' + (speedMs >= need ? '' : ', не хватает ' + n(need - speedMs, 2) + ' м/с') };
  }

  function reactionCheck(attackKmh, reactionMs, rules, distanceM) {
    var R = rules.reaction;
    var dist = distanceM === undefined || distanceM <= R.meleeMaxM ? R.meleeDistanceM : distanceM;
    var v = kmhToMs(attackKmh), t = v > 0 ? dist / v * 1000 : Infinity, free = t - reactionMs, cast = castTime(reactionMs, rules);
    return { distance: dist, attackTimeMs: t, reactionMs: reactionMs, castMs: cast, freeMs: free, aware: free >= 0, canCast: free >= cast,
      formula: n(dist) + ' м ÷ ' + n(v, 2) + ' м/с = ' + n(t, 1) + ' мс; ' + n(t, 1) + ' − ' + n(reactionMs, 1) + ' = ' + n(free, 1) + ' мс свободного времени' };
  }

  /** Время каста = реакция, но не меньше 1 мс (даже при реакции 0 мс). */
  function castTime(reactionMs, rules) { var mn = (rules.reaction && rules.reaction.minCastMs) || 1; return Math.max(mn, reactionMs || 0); }
  function structureCast(reactionMs, volumeM3, rules) {
    var c = castTime(reactionMs, rules), add = c * rules.reaction.structurePerM3 * volumeM3;
    return { value: c + add, formula: n(c, 1) + (c > reactionMs ? ' (минимум ' + n(c, 0) + ' мс)' : '') + ' + ' + n(c, 1) + ' × ⅓ × ' + n(volumeM3) + ' м³ = ' + n(c + add, 1) + ' мс' };
  }

  function apReduction(ap, rules) {
    var st = rules.stamina;
    return Math.max(0, 1 - Math.floor((ap || 0) / st.apStep) * st.apReductionPercent / 100);
  }

  /** Трата после снижения от AP. ap — ОБЩЕЕ число AP персонажа. Изначально больше 5% → не ниже 5%; 5% и меньше → не ниже 0,5%. */
  function reduceCost(orig, ap, rules) {
    var f = rules.stamina.costFloor, floor = orig > (f.above != null ? f.above : f.high) ? f.high : f.low;
    floor = Math.min(floor, orig);
    return Math.max(floor, orig * apReduction(ap, rules));
  }
  /** Сколько персонаж продержит способность атрибута (вход + поддержание каждые N мин). */
  function attributeEndurance(ch, rules, o) {
    var at = ch.attribute || {};
    var entryBase = num(at.entryCost, 0), upBase = num(at.upkeepCost, 0), interval = num(at.upkeepIntervalMin, 0);
    if (!entryBase && !upBase) return null;
    var st = rules.stamina, people = 1 + (o.passengers || 0);
    var start = o.start !== undefined ? o.start : o.max;
    var entry = reduceCost(entryBase, o.ap, rules) * people, up = reduceCost(upBase, o.ap, rules) * people;
    var k = entryBase ? entry / people / entryBase : 1;   // фактический множитель трат (с учётом пола)
    var after = start - entry;
    var hasUp = up > 0 && interval > 0;
    var t0 = hasUp ? (after > 0 ? Math.floor(after / up + 1e-9) : 0) * interval : null;
    var tC = hasUp ? (after > st.critical ? Math.floor((after - st.critical) / up + 1e-9) : 0) * interval : null;
    return {
      max: o.max, start: start, apFactor: k, people: people, entry: entry, upkeep: up, interval: interval, hasUpkeep: hasUp,
      afterEntry: after, minutesTo0: t0, minutesToCritical: tC, critical: st.critical, canEnter: after > 0,
      formulaEntry: entryBase + '%' + (k !== 1 ? ' × ' + n(k, 2) + ' (AP)' : '') + (people > 1 ? ' × ' + people + ' чел.' : '') + ' = ' + n(entry, 2) + '%',
      formula0: hasUp ? '(' + n(start, 1) + ' − ' + n(entry, 2) + ') ÷ ' + n(up, 2) + '% × ' + interval + ' мин = ' + t0 + ' мин (до 0%)' : '',
      formulaC: hasUp ? '(' + n(start, 1) + ' − ' + n(entry, 2) + ' − ' + st.critical + ') ÷ ' + n(up, 2) + '% × ' + interval + ' мин = ' + tC + ' мин (до ' + st.critical + '%)' : ''
    };
  }

  /**
   * Общий калькулятор: сколько продержится любая способность.
   * o: { entry, upkeep (% стамины), every (каждые N), unit ('post' | 'min'), start (% на старте), ap, fixed (траты не снижаются от AP) }
   */
  function staminaEndurance(o, rules) {
    var st = rules.stamina, eB = num(o.entry, 0) || 0, uB = num(o.upkeep, 0) || 0, every = num(o.every, 0) || 0, start = num(o.start, 0) || 0;
    var u = o.unit === 'min' ? 'мин' : 'пост.';
    var entry = o.fixed || !eB ? eB : reduceCost(eB, o.ap, rules), up = o.fixed || !uB ? uB : reduceCost(uB, o.ap, rules);
    var after = start - entry, hasUp = up > 0 && every > 0;
    var n0 = hasUp && after > 0 ? Math.floor(after / up + 1e-9) : 0, nC = hasUp && after > st.critical ? Math.floor((after - st.critical) / up + 1e-9) : 0;
    var red = function (b, v) { return b && Math.abs(v - b) > 1e-9 ? n(b, 2) + '% → ' + n(v, 2) + '% (AP)' : n(v, 2) + '%'; };
    return { start: start, entry: entry, upkeep: up, every: every, unit: u, hasUpkeep: hasUp, afterEntry: after, canEnter: after > 0, critical: st.critical,
      timesTo0: n0, timesToCritical: nC, timeTo0: n0 * every, timeToCritical: nC * every,
      formulaEntry: 'вход ' + red(eB, entry) + (hasUp ? ', поддержание ' + red(uB, up) + ' каждые ' + n(every, 2) + ' ' + u : ''),
      formula0: hasUp ? '(' + n(start, 1) + ' − ' + n(entry, 2) + ') ÷ ' + n(up, 2) + ' = ' + n0 + ' раз × ' + n(every, 2) + ' = ' + n(n0 * every, 2) + ' ' + u + ' (до 0%)' : '',
      formulaC: hasUp ? '(' + n(start, 1) + ' − ' + n(entry, 2) + ' − ' + st.critical + ') ÷ ' + n(up, 2) + ' = ' + nC + ' раз × ' + n(every, 2) + ' = ' + n(nC * every, 2) + ' ' + u + ' (до ' + st.critical + '%)' : '' };
  }
  /**
   * Сравнение умений: статус (не бафф/дебафф) полностью подавлен, если у цели AP/SP больше в ×(5 − (резист − 1)) раз (включительно).
   * Иначе резист делит силу (температуру) и умножает число постов.
   */
  function statusSuppress(o, rules) {
    var S = (rules.statusCaps && rules.statusCaps.suppress) || { dominance: 5, minPostsLethal: 2 };
    var a = num(o.attacker, 0) || 0, t = num(o.target, 0) || 0, r = Math.max(1, num(o.resist, 1) || 1), posts = Math.max(0, num(o.posts, 0) || 0), temp = num(o.temp, 0) || 0;
    var need = Math.max(1, S.dominance - (r - 1)), ratio = a > 0 ? t / a : (t > 0 ? Infinity : 1), blocked = ratio >= need - 1e-9;
    return { need: need, ratio: ratio, blocked: blocked, resist: r, posts: posts * r, temp: temp / r,
      formula: n(t, 0) + ' ÷ ' + n(a, 0) + ' = ×' + (isFinite(ratio) ? n(ratio, 2) : '∞') + (blocked ? ' ≥ ' : ' < ') + 'нужно ×' + n(need, 2) + ' (×' + S.dominance + (r > 1 ? ' − (' + n(r, 2) + ' − 1)' : '') + ')' +
        (blocked ? ' → статус полностью подавлен' : (posts ? '; посты: ' + n(posts, 0) + ' × ' + n(r, 2) + ' = ' + n(posts * r, 1) : '') + (temp ? '; температура: ' + n(temp, 0) + ' ÷ ' + n(r, 2) + ' = ' + n(temp / r, 1) + ' °C' : '')) };
  }
  function staminaRecovery(current, max, rules) {
    var st = rules.stamina, miss = Math.max(0, max - current);
    return { missing: miss, sleepHours: miss / st.sleepPerHour, restHours: miss / st.restPerHour,
      formula: 'сон: ' + n(miss, 1) + ' ÷ ' + st.sleepPerHour + ' = ' + n(miss / st.sleepPerHour, 2) + ' ч; отдых: ' + n(miss, 1) + ' ÷ ' + st.restPerHour + ' = ' + n(miss / st.restPerHour, 2) + ' ч' };
  }

  function woundsAgainst(force, P, zone, rules) {
    var D = rules.durability, z = D.zones[zone || 'normal'];
    var rows = D.wounds.map(function (w, i) {
      var div = z.divisor === 'byDegree' ? D.weakZone.start + D.weakZone.step * i : z.divisor;
      var need = P * w.factor / div;
      return { id: w.id, label: w.label, required: need, reached: force >= need, formula: n(P) + ' × ' + n(w.factor, 3) + (div !== 1 ? ' ÷ ' + n(div, 2) : '') + ' = ' + n(need, 1) + ' кг' };
    });
    var best = null;
    rows.forEach(function (rw) { if (rw.reached) best = rw; });
    return { rows: rows, best: best };
  }

  function erosion(force, P, speedRatio, rules) {
    var E = rules.durability.erosion, p = E.percentOfForce;
    if (speedRatio > 1 && Math.abs(force - P) > 1e-9) p = Math.max(E.minPercent, p - E.speedPenaltyPerX * Math.floor(speedRatio - 1 + 1e-9));
    var perHit = force * p / 100, hits = 0, cur = P;
    while (force < cur && hits < 200) { hits++; cur = Math.max(0, cur - perHit); }
    return { percent: p, perHit: perHit, hitsToHeavy: force >= P ? 0 : hits, capped: hits >= 200,
      formula: n(force, 1) + ' × ' + p + '% = −' + n(perHit, 1) + ' кг прочности зоны за удар (восстановление через ' + E.recoveryPosts + ' поста без ударов)' };
  }

  function martialProgress(sp, rules) {
    var lv = rules.martialArts.levels, cur = lv[0], next = null;
    lv.forEach(function (l, i) { if (sp >= l.sp) { cur = l; next = lv[i + 1] || null; } });
    return { sp: sp, level: cur, next: next, progress: next ? (sp - cur.sp) / (next.sp - cur.sp) : 1, toNext: next ? next.sp - sp : 0 };
  }

  function apProgress(ap, rules) {
    var A = rules.ap;
    return { ap: ap, upgrades: Math.floor(ap / A.upgradeStep), toNextUpgrade: A.upgradeStep - (ap % A.upgradeStep),
      stepProgress: (ap % A.upgradeStep) / A.upgradeStep, personification: A.personification,
      personificationProgress: Math.min(1, ap / A.personification), staminaFactor: apReduction(ap, rules) };
  }

  /* ---------- быстрый калькулятор ---------- */

  var QUICK_SOURCES = ['trait', 'style', 'artifact', 'attribute', 'external'];   // порядок множителей в формуле
  /** Число из поля калькулятора: "150", "+40%", "2,5", "1 000", сумма "40+60−10". Пусто — 0, непонятное — null. */
  function sumPercents(text) {
    var s = String(text === null || text === undefined ? '' : text).replace(/[\s\u00a0\u202f%]/g, '').replace(/[−–—]/g, '-');
    if (!s) return 0;
    if (!/^[+-]?\d+(?:[.,]\d+)?(?:[+-]\d+(?:[.,]\d+)?)*$/.test(s)) return null;
    return s.match(/[+-]?\d+(?:[.,]\d+)?/g).reduce(function (a, x) { return a + pnum(x); }, 0);
  }
  /**
   * Статы по голой базе и процентам, без персонажа. Считает compute(), поэтому правила те же, что у карточки:
   * внутри источника баф − дебафф, между источниками множители; сила атрибута и сила БИ усиливают проценты своего источника, а не его множитель.
   *   input = { base: { punch … }, boost: { attribute: { buff, debuff }, style: { … } }, percents: { punch: { trait: { buff, debuff } … } } }
   */
  function quickStats(input, rules) {
    var buffs = [];
    function add(stat, source, p) {
      // минус в поле «бафф» — это дебафф; в поле «дебафф» знак не важен
      var b = num(p && p.buff, 0), d = Math.abs(num(p && p.debuff, 0)) + (b < 0 ? -b : 0);
      if (b > 0) buffs.push({ stat: stat, source: source, mode: 'active', type: 'buff', percent: b });
      if (d > 0) buffs.push({ stat: stat, source: source, mode: 'active', type: 'debuff', percent: d });
    }
    Object.keys(POWER_OF_SOURCE).forEach(function (src) { add(POWER_OF_SOURCE[src], 'external', (input.boost || {})[src]); });
    PHYS.forEach(function (s) { QUICK_SOURCES.forEach(function (src) { add(s, src, ((input.percents || {})[s] || {})[src]); }); });
    var r = compute({ stats: input.base || {}, buffs: buffs }, rules, { mode: 'active' }), out = {}, boost = {};
    PHYS.forEach(function (s) { var cn = r.stats[s].chain; out[s] = { base: cn.base, value: cn.value, steps: cn.steps }; });
    Object.keys(POWER_OF_SOURCE).forEach(function (src) {
      var k = POWER_OF_SOURCE[src], pw = r.derived.mods[k].scopes.power;
      boost[src] = { factor: pw.value / rules.modifiers[k].base, capped: pw.capped ? pw.capped.hit : null };
    });
    return { stats: out, boost: boost };
  }

  var api = {
    abilityNotes: abilityNotes,
    quickStats: quickStats, sumPercents: sumPercents, QUICK_SOURCES: QUICK_SOURCES,
    compute: compute, awakened: awakened, abilityStats: abilityStats, abilityTargets: abilityTargets, chain: chain, normBuff: normBuff, layerOf: layerOf, normalizeBuffs: normalizeBuffs, stackFactor: stackFactor,
    pressure: pressure, waterRun: waterRun, reactionCheck: reactionCheck, structureCast: structureCast,
    attributeEndurance: attributeEndurance, staminaEndurance: staminaEndurance, castTime: castTime, staminaRecovery: staminaRecovery, woundsAgainst: woundsAgainst,
    erosion: erosion, martialProgress: martialProgress, apProgress: apProgress,
    parseAbilityText: parseAbilityText, scanUpgradable: scanUpgradable, rewriteUpgradable: rewriteUpgradable, migrateAlloc: migrateAlloc, upgradeCost: upgradeCost, TAG_RE: TAG_RE, statusCap: statusCap, counterLabels: counterLabels, isUnique: isUnique, UNIQUE_KEYS: UNIQUE_KEYS, personaRules: personaRules, personaPool: personaPool, methodCheck: methodCheck, reduceCost: reduceCost, classRules: classRules, abilityRules: abilityRules, statusSuppress: statusSuppress, distCost: distCost, rollCost: rollCost, upgradeGain: upgradeGain, upgradeText: upgradeText, ALLOC_ORDER: ALLOC_ORDER, kmhToMs: kmhToMs, msToKmh: msToKmh, PHYS: PHYS, ALL: ALL
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RPEngine = api;
})(typeof window !== 'undefined' ? window : this);
