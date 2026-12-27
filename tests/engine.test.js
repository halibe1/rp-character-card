/*
 * Тесты engine.js. Запуск: node tests/engine.test.js
 * Без зависимостей: только встроенные assert и require.
 */
'use strict';
const assert = require('assert');
global.window = {};
require('../data/rules.js');
require('../data/characters.js');
const RULES = global.window.RP_DATA.rules;
const KENOS = global.window.RP_DATA.characters[0];
const E = require('../js/engine.js');

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= (eps === undefined ? 0.05 : eps), `${a} ≉ ${b}`);
const clone = o => JSON.parse(JSON.stringify(o));
const opt = { stacking: RULES.bonusStacking };
const B = (percent, extra) => Object.assign({ stat: 'x', mode: 'passive', percent: percent }, extra);

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + e.message); }
}
function section(t) { console.log('\n' + t); }

/** Персонаж Кенос + добавленные бонусы. */
function kenos(extra) { const c = clone(KENOS); c.buffs = c.buffs.concat(extra || []); return c; }
const run = (c, mode, o) => E.compute(c, RULES, Object.assign({ mode }, o || {}));

section('Формула: база × трейты × боевое искусство × артефакты × атрибут × внешний');
const step = (r, src, layer) => r.steps.filter(s => s.source === src && (!layer || s.layer === layer))[0];

test('один источник: баф 100% и дебафф 50% → +50% (×1.5), а не ×2 ÷ 1.5', () => {
  ['attribute', 'trait', 'style', 'artifact', 'external'].forEach(source => {
    const r = E.chain(100, [B(100, { source }), B(50, { source, type: 'debuff' })], opt);
    near(r.value, 150, 1e-9); near(r.factor, 1.5, 1e-9);
    assert.strictEqual(r.steps.length, 1); assert.ok(r.steps[0].mixed); near(r.steps[0].percent, 50, 1e-9);
  });
});
test('один источник: порядок записи не важен, несколько строк складываются (60 + 40 − 30 − 20 = +50%)', () => {
  near(E.chain(100, [B(30, { source: 'trait', type: 'debuff' }), B(60, { source: 'trait' }), B(20, { source: 'trait', type: 'debuff' }), B(40, { source: 'trait' })], opt).value, 150, 1e-9);
});
test('один источник: поровну → ровно ×1; дебафф больше → звено делит (50 − 150 = −100% → ÷2)', () => {
  assert.strictEqual(E.chain(100, [B(70, { source: 'trait' }), B(70, { source: 'trait', type: 'debuff' })], opt).value, 100);
  const r = E.chain(100, [B(50, { source: 'trait' }), B(150, { source: 'trait', type: 'debuff' })], opt);
  near(r.value, 50, 1e-9); assert.strictEqual(r.steps[0].kind, 'debuff'); assert.strictEqual(r.steps[0].op, '÷');
});
test('разные источники: баф атрибута 100% и дебафф трейта 50% → ×2 ÷ 1.5 = 133.3', () => {
  near(E.chain(100, [B(100, { source: 'attribute' }), B(50, { source: 'trait', type: 'debuff' })], opt).value, 133.333, 0.001);
});
test('свой атрибут и чужой атрибут (внешний слой) — разные источники', () => {
  near(E.chain(100, [B(100, { source: 'attribute' }), B(50, { source: 'attribute', layer: 'external', type: 'debuff' })], opt).value, 133.333, 0.001);
});
test('реакция: один источник +100% и −50% → 300 ÷ 1.5 = 200 мс; −100% → 600 мс', () => {
  near(E.chain(300, [B(100, { source: 'trait' }), B(50, { source: 'trait', type: 'debuff' })], { stacking: 'additive', lowerBetter: true }).value, 200, 1e-9);
  near(E.chain(300, [B(50, { source: 'trait' }), B(150, { source: 'trait', type: 'debuff' })], { stacking: 'additive', lowerBetter: true }).value, 600, 1e-9);
});
test('порядок звеньев как в формуле: трейты, стиль, артефакты, атрибут, внешний', () => {
  const r = E.chain(100, ['external', 'attribute', 'artifact', 'style', 'trait'].map(source => B(100, { source })), opt);
  assert.deepStrictEqual(r.steps.map(s => s.source), ['trait', 'style', 'artifact', 'attribute', 'external']);
  near(r.value, 3200, 1e-9);
});
test('в расчёте персонажа: дебафф атрибута вычитается, трейта — делит; «все статы» и стат одного источника складываются', () => {
  const T = (percent, source, type, stat) => ({ stat: stat || 'punch', mode: 'passive', percent, source, type });
  near(run(kenos([T(100, 'attribute', 'buff'), T(50, 'attribute', 'debuff')]), 'passive').stats.punch.value, 1500);
  near(run(kenos([T(100, 'attribute', 'buff'), T(50, 'trait', 'debuff')]), 'passive').stats.punch.value, 1333.33);
  near(run(kenos([T(100, 'trait', 'buff', 'all'), T(50, 'trait', 'debuff')]), 'passive').stats.punch.value, 1500);
  near(run(kenos([T(100, 'trait', 'buff', 'durability'), T(50, 'trait', 'debuff', 'durability')]), 'passive').derived.durability.value, 4500);
});
test('сила атрибута: +100% и −50% от одного источника → 150% и лимит считается уже от разницы (400 − 100 = 300% → ×4 → ×3)', () => {
  const P = (percent, type) => ({ stat: 'attrPower', mode: 'passive', percent, source: 'attribute', type });
  near(run(kenos([P(100, 'buff'), P(50, 'debuff')]), 'passive').derived.mods.attrPower.value, 150);
  near(run(kenos([P(400, 'buff'), P(100, 'debuff')]), 'passive').derived.mods.attrPower.value, 300);
  near(run(kenos([P(200, 'buff'), P(100, 'debuff')]), 'passive').derived.mods.attrPower.value, 200);
});

test('пример: (100 × 2) / 1.5 = 133.3', () => {
  const r = E.chain(100, [B(100, { layer: 'internal', type: 'buff' }), B(50, { layer: 'internal', type: 'debuff' })], opt);
  near(r.value, 133.33, 0.01);
  assert.strictEqual(Math.round(r.value * 10) / 10, 133.3);
});

test('дебафф без баффа делит значение, а не вычитает процент (÷1.5, не −50%)', () => {
  const r = E.chain(100, [B(50, { layer: 'internal', type: 'debuff' })], opt);
  near(r.value, 66.667, 0.001);        // 100 / 1.5
  assert.notStrictEqual(Math.round(r.value), 50);
});

test('внутренний и внешний слои считаются независимо (×2 · ×1.5 = ×3, а не 1 + 1 + 0.5 = ×2.5)', () => {
  const r = E.chain(100, [B(100, { layer: 'internal' }), B(50, { layer: 'external' })], opt);
  near(r.value, 300, 1e-9);
  near(r.layers.internal, 2, 1e-9); near(r.layers.external, 1.5, 1e-9);
});

test('все четыре звена: 100 × 2 ÷ 1.5 × 1.5 ÷ 2 = 100', () => {
  const r = E.chain(100, [
    B(100, { layer: 'internal', type: 'buff' }), B(50, { layer: 'internal', type: 'debuff' }),
    B(50, { layer: 'external', type: 'buff' }),  B(100, { layer: 'external', type: 'debuff' })], opt);
  near(r.value, 100, 1e-9);
  assert.strictEqual(r.steps.length, 4);          // без источника — каждый бонус отдельно, по старой формуле
});

test('внешний дебафф не гасит внутренний баф «внутри слоя»: суммы слоёв раздельны', () => {
  const r = E.chain(100, [B(100, { layer: 'internal' }), B(100, { layer: 'external', type: 'debuff' })], opt);
  near(r.value, 100, 1e-9);                       // ×2 ÷2
  near(r.layers.internal, 2, 1e-9); near(r.layers.external, 0.5, 1e-9);
});

test('бафы одного источника складываются: +40% и +60% = ×2', () => {
  near(E.chain(100, [B(40, { source: 'trait' }), B(60, { source: 'trait' })], opt).value, 200, 1e-9);
});

test('разные источники перемножаются: атрибут +40% и трейты +60% = ×1.4 · ×1.6 = ×2.24; без источника — отдельные множители', () => {
  near(E.chain(100, [B(40, { source: 'attribute' }), B(60, { source: 'trait' })], opt).value, 224, 1e-9);
  near(E.chain(100, [B(40), B(60)], opt).value, 224, 1e-9);
});

test('режим multiplicative меняет только сложение внутри слоя: ×1.4 · ×1.6 = ×2.24', () => {
  near(E.chain(100, [B(40), B(60)], { stacking: 'multiplicative' }).value, 224, 1e-9);
});

test('реакция (меньше = лучше): баф делит мс, дебафф умножает', () => {
  near(E.chain(230, [B(40)], { stacking: 'additive', lowerBetter: true }).value, 164.29, 0.01);
  near(E.chain(230, [B(50, { type: 'debuff' })], { stacking: 'additive', lowerBetter: true }).value, 345, 1e-9);
});

test('отключённый бонус (enabled:false) не учитывается', () => {
  near(E.chain(100, [B(100, { enabled: false })], opt).value, 100, 1e-9);
});

section('Обратная совместимость данных');

test('нет layer → внутренний; нет type → знак процента', () => {
  const a = E.normBuff({ stat: 'punch', percent: 40, mode: 'passive' });
  assert.strictEqual(a.layer, 'internal'); assert.strictEqual(a.type, 'buff'); assert.strictEqual(a.scope, 'all');
  const b = E.normBuff({ stat: 'punch', percent: -40, mode: 'active' });
  assert.strictEqual(b.type, 'debuff'); assert.strictEqual(b.magnitude, 40);
});

test('старый формат Кеноса (без layer/type/enabled) даёт те же 164.3 мс', () => {
  const old = clone(KENOS);
  old.buffs = [{ mode: 'passive', stat: 'reaction', percent: 40, source: 'attribute', label: 'Стеклоподобные зрачки' }];
  near(run(old, 'passive').stats.reaction.value, 164.29, 0.01);
});

section('Кенос: эталонные значения (раздел 7 ТЗ)');

const REF = {
  base:    { punch: 1000, lift: 200, speed: 10, reaction: 230,    stamina: 100, durability: 3000, pierce: 1400, kick: 1200, explosive: 400, attack: 15 },
  passive: { punch: 1000, lift: 200, speed: 10, reaction: 164.29, stamina: 100, durability: 3000, pierce: 1400, kick: 1200, explosive: 400, attack: 15 },
  active:  { punch: 1000, lift: 200, speed: 10, reaction: 164.29, stamina: 100, durability: 3000, pierce: 1400, kick: 1200, explosive: 400, attack: 15 }
};
['base', 'passive', 'active'].forEach(mode => test('режим «' + mode + '»', () => {
  const r = run(KENOS, mode), s = r.stats, d = r.derived, e = REF[mode];
  near(s.punch.value, e.punch); near(s.lift.value, e.lift); near(s.speed.value, e.speed);
  near(s.reaction.value, e.reaction); near(s.stamina.value, e.stamina);
  near(d.durability.value, e.durability);
  near(d.strikes.filter(x => x.key === 'pierce')[0].value, e.pierce);
  near(d.strikes.filter(x => x.key === 'kick')[0].value, e.kick);
  near(d.explosive.value, e.explosive); near(d.attackSpeed.kmh, e.attack);
  // новые параметры у Кеноса без бонусов = база
  near(d.mods.attrPower.value, 100); near(d.mods.artPower.value, 100);
}));

section('Предел: внутренние бафы не влияют, внешние считаются');

test('внутренний баф +100% силы удара: нагрузка на предел ×1', () => {
  const r = run(kenos([{ stat: 'punch', mode: 'active', percent: 100, layer: 'internal', source: 'attribute' }]), 'active');
  near(r.stats.punch.value, 2000); near(r.stats.punch.limitRatio, 1, 1e-9);
});
test('внешний баф +100% (саппорт): значение ×2 и нагрузка ×2 → уровень 1', () => {
  const r = run(kenos([{ stat: 'punch', mode: 'active', percent: 100, layer: 'external' }]), 'active');
  near(r.stats.punch.value, 2000); near(r.stats.punch.limitRatio, 2, 1e-9);
  assert.strictEqual(r.derived.limit.worst.zone.level, 1);
});
test('артефакт (и записанный по-старому как internal) — внешний слой, может превысить предел', () => {
  const r = run(kenos([{ stat: 'punch', mode: 'active', percent: 200, layer: 'internal', source: 'artifact' }]), 'active');
  near(r.stats.punch.limitRatio, 3, 1e-9); near(r.stats.punch.value, 3000);
  assert.strictEqual(step(r.stats.punch.chain, 'artifact').layer, 'external');
});
test('внутренний + внешний: 1000 × 2 × 1.5 = 3000, естественный максимум 2000, нагрузка ×1.5', () => {
  const r = run(kenos([
    { stat: 'punch', mode: 'passive', percent: 100, layer: 'internal', source: 'trait' },
    { stat: 'punch', mode: 'active',  percent: 50,  layer: 'external' }]), 'active');
  near(r.stats.punch.value, 3000); near(r.stats.punch.natural, 2000); near(r.stats.punch.limitRatio, 1.5, 1e-9);
});

section('Новые множители: сила атрибута, прочность, сила боевого искусства');

test('сила атрибута: +25% только скорости → скорость 125%, радиус и мощность 100%', () => {
  const m = run(kenos([{ stat: 'attrPower', scope: 'speed', percent: 25, mode: 'passive', layer: 'internal' }]), 'passive').derived.mods.attrPower;
  near(m.scopes.speed.value, 125); near(m.scopes.radius.value, 100); near(m.scopes.power.value, 100); near(m.scopes.all.value, 100);
});
test('сила атрибута: scope=all действует на все аспекты и складывается с точечным', () => {
  const m = run(kenos([
    { stat: 'attrPower', scope: 'all',   percent: 50, mode: 'passive', layer: 'internal', source: 'attribute' },
    { stat: 'attrPower', scope: 'speed', percent: 25, mode: 'passive', layer: 'internal', source: 'attribute' }]), 'passive').derived.mods.attrPower;
  near(m.scopes.all.value, 150); near(m.scopes.radius.value, 150); near(m.scopes.speed.value, 175);
});
test('сила атрибута: внешний дебафф ÷2 и внутренний баф ×2 → 100 × 2 ÷ 2 = 100', () => {
  const m = run(kenos([
    { stat: 'attrPower', percent: 100, mode: 'passive', layer: 'internal' },
    { stat: 'attrPower', percent: 100, mode: 'passive', layer: 'external', type: 'debuff' }]), 'passive').derived.mods.attrPower;
  near(m.value, 100, 1e-9);
});
test('сила боевого искусства: пример (100 × 2) / 1.5 = 133.3', () => {
  const m = run(kenos([
    { stat: 'artPower', percent: 100, mode: 'passive', layer: 'internal' },
    { stat: 'artPower', percent: 50,  mode: 'passive', layer: 'internal', type: 'debuff' }]), 'passive').derived.mods.artPower;
  near(m.value, 133.33, 0.01);
});
test('прочность: множитель ×2 → 6000 кг; внешний дебафф 50% → 3000 ÷ 1.5 = 2000 кг', () => {
  near(run(kenos([{ stat: 'durability', percent: 100, mode: 'passive', layer: 'internal' }]), 'passive').derived.durability.value, 6000);
  near(run(kenos([{ stat: 'durability', percent: 50, type: 'debuff', mode: 'active', layer: 'external' }]), 'active').derived.durability.value, 2000);
});
test('прочность: минимум 1500 кг применяется до множителя, дебафф может опустить ниже', () => {
  const weak = clone(KENOS); weak.stats.punch = 100;
  near(run(weak, 'base').derived.durability.value, 1500);
  weak.buffs = [{ stat: 'durability', percent: 50, type: 'debuff', mode: 'passive', layer: 'internal' }];
  near(run(weak, 'passive').derived.durability.value, 1000);
});
test('новые параметры учитывают режимы: пассивный баф есть в passive/active, нет в base; активный только в active', () => {
  const c = kenos([
    { stat: 'attrPower', percent: 20, mode: 'passive', layer: 'internal' },
    { stat: 'artPower',  percent: 30, mode: 'active',  layer: 'internal' }]);
  near(run(c, 'base').derived.mods.attrPower.value, 100);   near(run(c, 'passive').derived.mods.attrPower.value, 120);
  near(run(c, 'active').derived.mods.attrPower.value, 120); near(run(c, 'passive').derived.mods.artPower.value, 100);
  near(run(c, 'active').derived.mods.artPower.value, 130);
});
test('stat:"all" не затрагивает новые параметры и стамину', () => {
  const r = run(kenos([{ stat: 'all', percent: 100, mode: 'passive', layer: 'internal' }]), 'passive');
  near(r.stats.punch.value, 2000); near(r.stats.stamina.value, 100); near(r.derived.mods.attrPower.value, 100);
});
test('ранения применяются после слоёв: 1000 × 2 ÷ 1.3 (тяжёлое)', () => {
  const r = run(kenos([{ stat: 'punch', percent: 100, mode: 'passive', layer: 'internal' }]), 'passive', { wounds: [{ degree: 'heavy', stat: 'punch', enabled: true }] });
  near(r.stats.punch.value, 2000 / 1.3, 0.01);
});

section('Механика: сила атрибута / боевого искусства усиливает бафы своего источника');

const atk = { stat: 'punch', mode: 'passive', percent: 100, layer: 'internal', source: 'attribute' };
const pw = (percent, extra) => Object.assign({ stat: 'attrPower', mode: 'passive', percent: percent, layer: 'internal' }, extra);

test('баф атрибута +100%, сила атрибута +200% (×3) → баф 300% → удар ×4 = 4000', () => {
  const r = run(kenos([atk, pw(200)]), 'passive');
  near(r.derived.powerFactors.attrPower, 3, 1e-9);
  near(r.stats.punch.value, 4000);
  near(step(r.stats.punch.chain, 'attribute').percent, 300, 1e-9);
});
test('сила атрибута +0.4 (140%): баф 100% → 140% → удар ×2.4 = 2400', () => {
  near(run(kenos([atk, pw(40)]), 'passive').stats.punch.value, 2400);
});
test('дебафф силы атрибута ×1.5: баф 100% ÷ 1.5 = 66.7% → удар 1666.7', () => {
  const r = run(kenos([atk, pw(50, { type: 'debuff' })]), 'passive');
  near(step(r.stats.punch.chain, 'attribute').percent, 66.667, 0.001);
  near(r.stats.punch.value, 1666.67, 0.01);
});
test('усиливаются только бафы источника «атрибут»; трейты и внешние не трогает', () => {
  const r = run(kenos([{ stat: 'punch', mode: 'passive', percent: 100, layer: 'internal', source: 'trait' }, pw(200)]), 'passive');
  near(r.stats.punch.value, 2000);
  near(run(kenos([{ stat: 'punch', mode: 'passive', percent: 100, layer: 'external' }, pw(200)]), 'passive').stats.punch.value, 2000);
});
test('аспект: «скорость» и «радиус» не усиливают бафы, «мощность» и «все» усиливают', () => {
  near(run(kenos([atk, pw(200, { scope: 'speed' })]), 'passive').stats.punch.value, 2000);
  near(run(kenos([atk, pw(200, { scope: 'radius' })]), 'passive').stats.punch.value, 2000);
  near(run(kenos([atk, pw(200, { scope: 'power' })]), 'passive').stats.punch.value, 4000);
});
test('сила боевого искусства усиливает бафы источника «стиль», а не «атрибут»', () => {
  const style = { stat: 'punch', mode: 'passive', percent: 50, layer: 'internal', source: 'style' };
  near(run(kenos([style, { stat: 'artPower', mode: 'passive', percent: 100, layer: 'internal' }]), 'passive').stats.punch.value, 2000);
  near(run(kenos([style, pw(100)]), 'passive').stats.punch.value, 1500);
});
test('Кенос: зрачки +40% реакции при силе атрибута ×2 → 80% → 230 ÷ 1.8 = 127.8 мс', () => {
  near(run(kenos([pw(100)]), 'passive').stats.reaction.value, 127.78, 0.01);
});
test('в базовом режиме сила не действует (бафов нет)', () => {
  near(run(kenos([atk, pw(200)]), 'base').stats.punch.value, 1000);
});
test('усиленный внутренний баф не двигает предел', () => {
  const r = run(kenos([atk, pw(200)]), 'active');
  near(r.stats.punch.limitRatio, 1, 1e-9);
});
section('Числа в тексте: разряды тысяч и диапазоны');
{
  const power = f => { const s = {}; Object.keys(RULES.scopes).forEach(k => { s[k] = { value: 100 * f }; }); return { base: 100, scopes: s }; };
  const U = { punch: 1000, speed: 10, durability: 3000, lift: 200, reaction: 230 };
  const show = (t, f) => E.abilityStats([{ id: 'a', name: 'n', description: t }], U, power(f), 0, RULES, 'universal')[0].segments
    .map(s => s.text !== undefined ? s.text : s.scaled ? s.scaled.value + s.scaled.suffix : s.temp ? s.temp.value + s.temp.suffix : '?').join('');
  const cases = [
    ['поднимает 1 000 кг', 1, 'поднимает 1000 кг'], ['на 1 500 м', 1.5, 'на 2250 м'], ['1\u00a0000 кг', 1.5, '1500 кг'], ['1.000 кг', 1.5, '1500 кг'],
    ['1 234 567 кг', 1, '1234567 кг'], ['1 000 → 1 500 кг', 2, '3000 кг'], ['+1 000 °C', 1.5, '1500 °C'], ['2026 100 м', 1.5, '2026 150 м'],
    ['11.025 м', 2, '22.05 м'], ['0,5 м', 2, '1 м'], ['10–20 м', 1.5, '15–30 м'], ['10-20 км/ч', 1.5, '15-30 км/ч'], ['от 10 до 20 м', 1.5, 'от 15 до 30 м'],
    ['с 1 000 до 2 000 м', 1.5, 'с 1500 до 3000 м'], ['уровень 2 — 10 м', 1.5, 'уровень 2 — 15 м'], ['10–20 °C', 1.5, '10–20 °C']];
  cases.forEach(c => test('«' + c[0] + '» при силе ×' + c[1] + ' → «' + c[2] + '»', () => assert.strictEqual(show(c[0], c[1]), c[2])));
  test('метки понимают «{сила 1 000%}» и «{~ 1 000 лучей}»', () => {
    assert.strictEqual(E.parseAbilityText('{сила 1 000%}', RULES.abilities.stats)[0].token.num, 1000);
    assert.strictEqual(show('{~ 1 000 лучей}', 2), '2000 лучей');
  });
  test('форма: у диапазона прокачивается верхнее число, «1 500 кг» читается целиком, текст переписывается верно', () => {
    const d = 'от 1 000 до 2 000 м и 1 500 кг', it = E.scanUpgradable({ description: d }, RULES);
    assert.deepStrictEqual(it.map(x => x.from), [2000, 1500]);
    assert.strictEqual(E.rewriteUpgradable(d, it[0], 2000, 2300), 'от 1 000 до 2000 → 2300 м и 1 500 кг');
  });
  test('старые вложения AP: «1 000 кг» → «1 000 → 1150 кг», уже прокачанное число второй раз не меняется', () => {
    const m = t => E.migrateAlloc({ description: t, alloc: { other: 100 } }, RULES).description;
    assert.strictEqual(m('1 000 кг'), '1 000 → 1150 кг'); assert.strictEqual(m('10 → 20 кг'), '10 → 20 кг');
  });
}

section('Способности атрибута: текст с метками, статы от статов персонажа и силы атрибута');

const abil = (c, mode) => run(c, mode).derived.abilities;
const line = (a, k) => a.lines.filter(l => l.key === k)[0];
const withAb = (c, list) => { c.abilities = list; return c; };

test('Зеркало Кеноса: ×10.1 (910%) от силы удара 1000 = 10100 кг; скорость 10 → 101 км/ч; прочность 3000 × 3.8 = 11400', () => {
  const m = abil(KENOS, 'base').find(x => x.id === 'mirror');
  near(line(m, 'punch').value, 10100, 1e-6); near(line(m, 'speed').value, 101, 1e-6); near(line(m, 'durability').value, 11400, 1e-6);
  near(line(m, 'punch').factor, 10.1, 1e-9);
});
test('текст остаётся текстом: сегменты чередуются «текст / число»', () => {
  const m = abil(KENOS, 'base').find(x => x.id === 'mirror');
  assert.ok(m.segments[0].text.indexOf('Кенос призывает') === 0);
  assert.strictEqual(m.segments.filter(s => s.line).length, 3);
  assert.ok(m.segments.filter(s => s.text).every(s => s.text.indexOf('{') === -1));
});
test('форматы метки: 910%, 910, x10.1, ×10.1, русская «х10.1», русские названия', () => {
  const segs = s => E.parseAbilityText(s, RULES.abilities.stats).filter(x => x.token).map(x => x.token);
  assert.strictEqual(segs('{speed 910%}')[0].num, 910);
  assert.strictEqual(segs('{speed x10.1}')[0].mark, 'x');
  assert.strictEqual(segs('{speed ×10.1}')[0].mark, 'x');
  assert.strictEqual(segs('{speed х10,1}')[0].num, 10.1);
  assert.strictEqual(segs('{сила удара 910}')[0].key, 'punch');
  assert.strictEqual(segs('{прочность: 280%}')[0].key, 'durability');
  assert.strictEqual(segs('{нет такого 5}').length, 0);
});
test('×10.1 и 910% дают одно и то же значение', () => {
  const a = abil(withAb(clone(KENOS), [{ id: 'a', name: 'A', description: '{punch x10.1}' }]), 'base')[0];
  const b = abil(withAb(clone(KENOS), [{ id: 'b', name: 'B', description: '{punch 910%}' }]), 'base')[0];
  near(line(a, 'punch').value, line(b, 'punch').value, 1e-9);
});
test('Reflection Light: половина силы и скорости зеркала (от родителя)', () => {
  const l = abil(KENOS, 'base').find(x => x.id === 'reflection-light');
  near(line(l, 'punch').value, 5050, 1e-6); near(line(l, 'speed').value, 50.5, 1e-6);
  assert.strictEqual(l.parentName, 'Зеркало'); assert.strictEqual(line(l, 'durability'), undefined);
});
test('подспособность: метка в процентах (50%) = ×0.5', () => {
  const c = withAb(clone(KENOS), [{ id: 'p', name: 'P', description: '{punch 100%}' }, { id: 'c', name: 'C', parentId: 'p', description: '{punch 50%}' }]);
  near(line(abil(c, 'base')[1], 'punch').value, 0.5 * line(abil(c, 'base')[0], 'punch').value, 1e-9);
});
test('атрибут и способность складываются: +100% и +100% → ×3; при силе атрибута ×3 оба по 300% → ×7', () => {
  const ab = [{ id: 'x', name: 'X', description: '{punch x2}' }];
  const c = withAb(kenos([{ stat: 'punch', mode: 'passive', percent: 100, layer: 'internal', source: 'attribute' }]), ab);
  near(line(abil(c, 'passive')[0], 'punch').value, 3000, 1e-6);
  const c2 = withAb(kenos([{ stat: 'punch', mode: 'passive', percent: 100, layer: 'internal', source: 'attribute' }, { stat: 'attrPower', mode: 'passive', percent: 200, layer: 'internal' }]), ab);
  const l = line(abil(c2, 'passive')[0], 'punch');
  near(run(c2, 'passive').stats.punch.value, 4000);
  near(l.effFactor, 4, 1e-9); near(l.sumFactor, 7, 1e-9); near(l.value, 7000, 1e-6);
});
test('сила атрибута усиливает и подспособность через родителя (×7 → ×0.5 = ×3.5)', () => {
  const c = withAb(kenos([{ stat: 'punch', mode: 'passive', percent: 100, layer: 'internal', source: 'attribute' }, { stat: 'attrPower', mode: 'passive', percent: 200, layer: 'internal' }]),
    [{ id: 'p', name: 'P', description: '{punch x2}' }, { id: 'c', name: 'C', parentId: 'p', description: '{punch 0.5}' }]);
  near(line(abil(c, 'passive')[1], 'punch').value, 3500, 1e-6);
});
test('аспекты: скорость способности берёт аспект «скорость», удар и прочность — «мощность»', () => {
  const c = withAb(kenos([{ stat: 'attrPower', scope: 'speed', percent: 100, mode: 'passive', layer: 'internal' }]), [{ id: 'x', name: 'X', description: '{speed 100%} {punch 100%}' }]);
  const a = abil(c, 'passive')[0];
  near(line(a, 'speed').power, 2, 1e-9); near(line(a, 'punch').power, 1, 1e-9);
});
test('статы берутся из выбранного режима', () => {
  const c = withAb(kenos([{ stat: 'punch', mode: 'active', percent: 100, source: 'trait' }]), [{ id: 'x', name: 'X', description: '{punch 100%}' }]);
  near(line(abil(c, 'base')[0], 'punch').value, 2000, 1e-6);
  near(line(abil(c, 'active')[0], 'punch').value, 4000, 1e-6);
});

section('Стат способности: чистый стат × трейты × БИ × артефакты × (атрибут + способность)');
{
  const b = (source, percent, stat, extra) => Object.assign({ source, percent, stat: stat || 'punch', mode: 'passive' }, extra);
  const val = (buffs, text, o) => run(withAb(kenos(buffs), [{ id: 'x', name: 'X', description: text }]), 'passive', o).derived.abilities[0].lines[0];
  const four = [b('trait', 50), b('style', 100), b('artifact', 20), b('attribute', 100)];
  test('удар 1000 × 1,5 × 2 × 1,2 × (1 + 100% + 910%) = 39 960, формула показывает каждый множитель', () => {
    const l = val(four, '{сила 910%}'); near(l.value, 39960, 1e-6); near(l.sumFactor, 11.1, 1e-9);
    assert.strictEqual(l.formula, '1000 × 1.5 (Трейты) × 2 (Стиль) × 1.2 (Артефакты) × (1 + 100% (атрибут) + 910% (способность)) = 1000 × 1.5 × 2 × 1.2 × 11.1 = 39960 кг');
  });
  test('внешние бафы, дебаффы и ранения меняют персонажа, но не способность', () => {
    const ext = four.concat([b('external', 100), b('attribute', 50, 'punch', { layer: 'external', type: 'debuff' })]), w = { wounds: [{ degree: 'heavy', stat: 'punch', enabled: true }] };
    near(val(ext, '{сила 910%}', w).value, 39960, 1e-6);
    assert.ok(Math.abs(run(kenos(ext), 'passive', w).stats.punch.value - run(kenos(four), 'passive').stats.punch.value) > 1);
  });
  test('{x1} = сам персонаж без внешних бафов: удар, подъём, скорость, реакция, прочность', () => {
    const list = four.concat([b('trait', 50, 'durability'), b('attribute', 40, 'durability'), b('attribute', 60, 'all'), b('style', 30, 'reaction', { type: 'debuff' })]);
    const r = run(kenos(list), 'passive');
    [['сила', r.stats.punch.value], ['подъём', r.stats.lift.value], ['скорость', r.stats.speed.value], ['реакция', r.stats.reaction.value], ['прочность', r.derived.durability.value]]
      .forEach(x => near(val(list, '{' + x[0] + ' x1}').value, x[1], 1e-6));
  });
  test('реакция делится: 230 ÷ (1 + 40% + 100%)', () => near(val([], '{реакция x2}').value, 230 / 2.4, 1e-9));
  test('прочность: лимит статусов режет бафы персонажа, но не множитель способности', () => {
    const list = [b('trait', 400, 'durability')], self = run(kenos(list), 'passive').derived.durability.value;
    near(self, 9000); near(val(list, '{прочность x1}').value, self, 1e-6); near(val(list, '{прочность x3}').value, self * 3, 1e-6);
  });
  test('дебафф атрибута вычитается: −50% и +100% → ×1,5; −150% и +100% → ÷1,5; «x0.5» — половина', () => {
    const deb = p => [b('attribute', p, 'punch', { type: 'debuff' })];
    near(val(deb(50), '{сила 100%}').value, 1500, 1e-6); near(val(deb(150), '{сила 100%}').value, 1000 / 1.5, 1e-6); near(val([], '{сила x0.5}').value, 500, 1e-6);
  });
}

section('Двойные скобки: показатель от стата этой же способности по его номеру');
const own = (text, buffs, extra) => abil(withAb(kenos(buffs || []), [Object.assign({ id: 'a', name: 'Зеркало', description: text }, extra)]), 'active')[0];
const vals = a => a.lines.map(l => Math.round(l.value * 1000) / 1000), shown = a => a.segments.map(s => s.line ? '#' : s.text !== undefined ? s.text : '~').join('');
const why = (text, extra) => E.abilityNotes(withAb(kenos([]), [Object.assign({ id: 'a', name: 'Зеркало', description: text }, extra)]), RULES).a.issues.map(x => x.src + '|' + x.why).join();
test('пример автора: сила 1000 × 1,5 = 1500, прочность {1{прочность x1.5}} от силы зеркала = 2250', () => {
  const a = own('Сила удара зеркала: {сила x1.5}.\nСкорость зеркала: {скорость x1.5}.\nПрочность зеркала: {1{прочность x1.5}} от силы зеркала.');
  assert.deepStrictEqual(vals(a), [1500, 15, 2250]); assert.strictEqual(shown(a), 'Сила удара зеркала: #.\nСкорость зеркала: #.\nПрочность зеркала: # от силы зеркала.');
  assert.strictEqual(a.lines[2].refNo, 1); assert.ok(/1500 × 1.5/.test(a.lines[2].formula), a.lines[2].formula);
});
test('текст автора («Зеркальный дух»): {6{сила 50%}} — шестой стат, сила осколка; {= …} и слова после метки не влияют', () => {
  const a = own('Сила {сила 0%}. Скорость {скорость 0%}. Прочность {сила 0%}. Подъём {подъём x1}. Реакция {реакция x1}. Размер больше {= 3 на 3 метра}. Осколок: сила {сила 50% → 1550%}, скорость {скорость 50% → 1550%}, прочность {6{сила  50%}} от вашей силы удара. До {= 2×2×2 см}, радиус до 30 метров.');
  assert.deepStrictEqual(a.stats.map(s => s.no + ' ' + s.label), ['1 Сила удара', '2 Скорость', '3 Сила удара', '4 Сила на подъём', '5 Реакция', '6 Сила удара', '7 Скорость', '8 Сила удара']);
  near(a.lines[5].value, 16500); near(a.lines[7].value, 24750); assert.strictEqual(a.lines[7].refNo, 6);
});
test('номера: эффекты и роллы не считаются, {все} — один номер, плюсы и минусы продолжают счёт, номер может быть ниже', () => {
  assert.deepStrictEqual(own('{дебафф 20%} {d6 2} {~ 15 лучей} {сила x2} {1{прочность x1}}').lines.filter(l => l.value !== undefined && l.unit === 'кг').map(l => l.value), [2000, 2000]);
  const all = own('{все x2} {1{прочность x1}} {1{подъём x1}} {1{скорость x1}}'); assert.deepStrictEqual(vals(all).slice(-3), [2000, 400, 20]); assert.strictEqual(all.stats.length, 4);
  assert.deepStrictEqual(vals(own('{сила x2}', [], { pros: ['Щит {1{прочность x2}}', '{сила x5}'], cons: ['{3{прочность x1}}'] })), [2000, 4000, 5000, 5000]);
  assert.deepStrictEqual(vals(own('{2{прочность x2}}, {сила x3}')), [6000, 3000]);
});
test('ссылка на ссылку, процент — прибавка, без знака — множитель, реакция делится', () => {
  assert.deepStrictEqual(vals(own('{сила x2} {1{сила x0.5}} {2{прочность 50%}} { 3 { прочность 2 } }')), [2000, 1000, 1500, 3000]);
  const rr = own('{реакция x2} {1{реакция x2}}').lines; near(rr[1].value, rr[0].value / 2);
});
test('сила атрибута действует один раз — через исходный стат', () => {
  assert.deepStrictEqual(vals(own('{сила 50%} {1{прочность x1.5}} {1{прочность x0.5}}', [{ stat: 'attrPower', mode: 'passive', percent: 200, layer: 'internal' }])), [2500, 3750, 1250]);
});
test('не посчиталась — остаётся текстом с причиной: нет номера, сама себя, разные единицы, круг, эффект, без номера', () => {
  [['{сила x2} {6{сила 50%}}', /^\{6\{сила 50%\}\}\|стата №6 нет: в этой способности их 2$/], ['{сила x2} {2{сила 50%}}', /№2 — это сама эта метка/], ['{скорость x2} {1{прочность x2}}', /от стата №1 «Скорость» \(км\/ч\): единицы разные/],
    ['{2{сила x2}} {1{сила x2}}', /по кругу.*по кругу/], ['{сила x2} {1{дебафф 20%}}', /только со статами/], ['{сила x2} {{прочность x1}}', /нужен номер стата/], ['{сила x2} {{прочность x1}} {2{сила x1}}', /стат №2 \{\{прочность x1\}\} сам не посчитался/]
  ].forEach(x => assert.ok(x[1].test(why(x[0])), x[0] + ' → ' + why(x[0])));
  const a = own('{сила x2} Щит {6{прочность x2}} от силы.'); assert.strictEqual(shown(a), '# Щит {6{прочность x2}} от силы.'); assert.strictEqual(a.lines.length, 1); assert.strictEqual(why('{сила x2} {1{прочность x1}}'), '');
});
test('подспособность: номер внутри неё самой, процент — доля', () => {
  const r = abil(withAb(kenos([]), [{ id: 'p', name: 'P', description: '{скорость x3} {сила x2} {2{прочность x1}}' }, { id: 'c', name: 'C', parentId: 'p', description: '{сила 0.5} {1{прочность 50%}} {прочность 0.5}' }]), 'active');
  assert.deepStrictEqual(r.map(vals), [[30, 2000, 2000], [1000, 500, 1000]]);
});
test('прокачка внутри двойных скобок: цена по своему стату, форма меняет только внутреннюю метку, методичка не ругается', () => {
  const a = own('{сила x1.5} {1{прочность x1.5 → x1.7}}', [], { ap: 100 }); near(a.lines[1].value, 1500 * 1.7); near(a.lines[1].valueNoUpgrade, 2250); near(a.allocTotal, 100);
  const t = 'Щит {1{прочность x1.5}} от силы', it = E.scanUpgradable({ description: t }, RULES); assert.strictEqual(it.length, 1); assert.strictEqual(it[0].pool, 'durability'); assert.strictEqual(it[0].unit, '×');
  assert.strictEqual(E.rewriteUpgradable(t, it[0], 1.5, 1.9), 'Щит {1{прочность x1.5 → x1.9}} от силы'); assert.deepStrictEqual(E.methodCheck({}, E.scanUpgradable({ description: '{1{прочность x5}}' }, RULES), RULES), []);
});

section('Другие числа в тексте и картинки');
const withPower = pct => { const c = withAb(clone(KENOS), []); c.buffs = (c.buffs || []).concat([pw(pct, { scope: 'radius' }), pw(pct, { scope: 'speed' })]); return c; };
const textOf = (desc, pct) => { const c = withPower(pct); c.abilities = [{ id: 'a', name: 'A', description: desc }]; return run(c, 'passive').derived.abilities[0].segments; };
test('число с единицей (радиус 1 метр) растёт от силы атрибута: ×3 → 3', () => {
  const s = textOf('Радиус в 1 метр, дальность 10 м.', 200).filter(x => x.scaled);
  assert.strictEqual(s.length, 2); near(s[0].scaled.value, 3); near(s[1].scaled.value, 30); assert.strictEqual(s[0].scaled.scope, 'radius');
});
test('склонения: «1 метра», «10 метров», «5 метрах» тоже ловятся', () => {
  const s = textOf('1 метра, 10 метров, 5 метрах', 200).filter(x => x.scaled);
  assert.strictEqual(s.length, 3); near(s[1].scaled.value, 30);
});
test('аспект зависит от единицы: км/ч — «скорость», кг — «мощность» (радиусу сила скорости не помогает)', () => {
  const s = textOf('50 км/ч и 20 кг и 5 м', 200).filter(x => x.scaled);
  assert.deepStrictEqual(s.map(x => x.scaled.scope), ['speed', 'power', 'radius']);
  near(s[0].scaled.value, 150); near(s[1].scaled.value, 20); near(s[2].scaled.value, 15);
});
test('исключение {= 15 м}: число не меняется и помечено', () => {
  const s = textOf('Лучи до {= 15 м} длиной', 200);
  assert.strictEqual(s.filter(x => x.scaled).length, 0); assert.strictEqual(s.filter(x => x.fixed)[0].fixed, '15 м');
});
test('{~ 15 лучей}: число без единицы всё же масштабируется; можно указать аспект {~радиус 4}', () => {
  const s = textOf('{~ 15 лучей} и {~радиус 4} шага; всего 3 поста', 200).filter(x => x.scaled);
  near(s[0].scaled.value, 15 * (s[0].scaled.F)); assert.strictEqual(s[1].scaled.scope, 'radius'); near(s[1].scaled.value, 12);
  assert.strictEqual(s.length, 2);
});
test('без силы атрибута (F=1) числа остаются как есть; слова вроде «минут/метаться» не ловятся', () => {
  const s = textOf('5 минут, 1 метр', 0).filter(x => x.scaled);
  assert.strictEqual(s.length, 1); near(s[0].scaled.value, 1);
});
test('картинки способности: только data:image/https, не больше maxImages', () => {
  const c = clone(KENOS); c.abilities = [{ id: 'a', name: 'A', description: '', images: ['data:image/png;base64,AAA', 'javascript:alert(1)', 'https://x/y.png', 5].concat(new Array(10).fill('https://x/z.png')) }];
  const a = run(c, 'base').derived.abilities[0];
  assert.ok(a.images.every(u => /^(data:image\/|https:\/\/)/.test(u))); assert.strictEqual(a.images.length, RULES.abilities.maxImages);
});

section('Прокачка способности: AP, вложенные в показатели');
const upg = (desc, alloc, ap, extra) => { const c = clone(KENOS); c.abilities = [Object.assign({ id: 'a', name: 'A', ap: ap, alloc: alloc, description: desc }, extra || {})]; return abil(c, 'base')[0]; };
test('100 AP поровну на 4 показателя = 25 AP каждому → +7.5% к стату, прочность +5% (20% за 100 AP)', () => {
  const m = upg('{punch 100%} {speed 100%} {durability 100%}', { punch: 25, speed: 25, durability: 25, radius: 25 }, 100);
  m.lines.forEach(l => { const g = l.key === 'durability' ? 5 : 7.5; near(l.bonusPp, g, 1e-9); near(l.percentNow, 100 + g, 1e-9); near(l.percent, 100); });
  near(line(m, 'punch').value, 1000 * 2.075, 1e-6);
});
test('все 100 AP в один показатель = +30%; 300 AP = +90%; изначальный множитель сохраняется', () => {
  const m = upg('{punch 910%}', { punch: 300 }, 1000);
  near(line(m, 'punch').bonusPp, 90); near(line(m, 'punch').factor, 10.1); near(line(m, 'punch').factorNow, 11, 1e-9);
  near(line(m, 'punch').value, 11000, 1e-6); near(line(m, 'punch').valueNoUpgrade, 10100, 1e-6);
});
test('пример: 100 AP в радиус, 300 в силу, 300 в скорость, 300 в прочность — свободно 0', () => {
  const m = upg('{speed 910%} {durability 280%} {punch 910%} радиус 100 см', { radius: 100, punch: 300, speed: 300, durability: 300 }, 1000);
  near(m.allocTotal, 1000); near(m.allocFree, 0); near(line(m, 'speed').bonusPp, 90);
});
test('радиус (старые вложения): 100 см — ближняя дистанция, +5% от нынешнего: 100 AP → 105, 200 AP → 110,25; кг не затронуты', () => {
  const sc = (al) => upg('радиус 100 см и 20 кг', al, 300).segments.filter(x => x.scaled);
  near(sc({ radius: 100 })[0].scaled.value, 105, 1e-9); near(sc({ radius: 200 })[0].scaled.value, 110.25, 1e-9);
  near(sc({ radius: 100 })[1].scaled.value, 20, 1e-9);
});
test('прокачка складывается с силой атрибута: (910% + 30%) × F', () => {
  const c = withPower(200); c.abilities = [{ id: 'a', name: 'A', ap: 100, alloc: { speed: 100 }, description: '{speed 100%}' }];
  const l = line(run(c, 'passive').derived.abilities[0], 'speed');
  near(l.effPercent, 130 * 3, 1e-9);
});
test('подспособность: прокачка добавляет к множителю родителя (0.5 + 30% = 0.8)', () => {
  const c = clone(KENOS);
  c.abilities = [{ id: 'p', name: 'P', description: '{punch 910%}' }, { id: 'c', name: 'C', parentId: 'p', ap: 100, alloc: { punch: 100 }, description: '{punch 0.5}' }];
  const [p, k] = abil(c, 'base'); near(line(k, 'punch').k, 0.8, 1e-9); near(line(k, 'punch').value, line(p, 'punch').value * 0.8, 1e-6);
});

test('AP можно вложить только в то, что есть в тексте: нет метки скорости → вложения в скорость не считаются', () => {
  const m = upg('{punch 910%} и число 5 м', { punch: 100, speed: 200, durability: 100, radius: 100, other: 100 }, 600);
  assert.deepStrictEqual(m.targets, ['punch', 'radius']);
  near(m.allocTotal, 200); near(m.allocFree, 400); near(m.alloc.speed, 0);
});
test('число с замочком {= 5 м} не даёт цели «радиус»; кг и {~ 3 луча} дают «прочие числа»', () => {
  assert.deepStrictEqual(upg('{= 5 м} и {speed 100%}', {}, 0).targets, ['speed']);
  assert.deepStrictEqual(upg('20 кг и {~ 3 луча}', {}, 0).targets, ['other']);
  const s = upg('20 кг', { other: 100 }, 100).segments.filter(x => x.scaled)[0].scaled; near(s.value, 23, 1e-9);
});

test('плюсы и минусы: отдельные списки, метки в них считаются как в описании', () => {
  const c = clone(KENOS); c.abilities = [{ id: 'a', name: 'A', description: 'x', pros: ['Скорость {speed 100%}', '  ', 'радиус 2 м'], cons: ['Минус {punch 50%}'] }];
  const a = abil(c, 'base')[0];
  assert.strictEqual(a.pros.length, 2); assert.strictEqual(a.cons.length, 1);
  near(a.pros[0].filter(s => s.line)[0].line.value, 20, 1e-9); near(a.cons[0].filter(s => s.line)[0].line.value, 1500, 1e-9);
  assert.ok(a.targets.indexOf('radius') !== -1 && a.targets.indexOf('speed') !== -1);
});

section('Траты способностей и AP');
const costOf = (cost, ap, fixed) => { const c = clone(KENOS); c.ap = ap; return abil(withAb(c, [{ id: 'a', name: 'A', entryCost: cost, upkeepCost: cost, fixedCost: fixed, description: '' }]), 'base')[0]; };
test('нефиксированные: каждые 100 AP −5% от изначальной траты (30% при 200 AP → 27%)', () => {
  near(costOf(30, 200, false).entryEff, 27, 1e-9); near(costOf(30, 99, false).entryEff, 30, 1e-9);
});
test('пол трат: изначально ≥10% → не ниже 5%; ≤5% → не ниже 0.5%', () => {
  near(costOf(50, 100000, false).entryEff, 5, 1e-9); near(costOf(10, 100000, false).entryEff, 5, 1e-9);
  near(costOf(30, 100000, false).entryEff, 5, 1e-9); near(costOf(5, 100000, false).entryEff, 0.5, 1e-9);
  near(costOf(3, 100000, false).entryEff, 0.5, 1e-9); near(costOf(2, 100000, false).entryEff, 0.5, 1e-9);
  near(costOf(0.4, 100000, false).entryEff, 0.4, 1e-9);
});
test('снижение идёт от общего AP персонажа: способность с 0 вложенных AP тоже дешевеет, 2000 AP → пол у всех', () => {
  const c = clone(KENOS); c.ap = 2000;
  const r = abil(withAb(c, [{ id: 'a', name: 'A', ap: 0, entryCost: 30, upkeepCost: 10, description: '' }, { id: 'b', name: 'B', ap: 0, entryCost: 5, upkeepCost: 5, description: '' }]), 'base');
  near(r[0].entryEff, 5, 1e-9); near(r[0].upkeepEff, 5, 1e-9); near(r[1].entryEff, 0.5, 1e-9);
});
test('фиксированные траты от AP не зависят', () => {
  near(costOf(30, 1000, true).entryEff, 30, 1e-9); near(costOf(30, 1000, true).upkeepEff, 30, 1e-9);
});
test('цикл родителей не зависает', () => {
  const c = withAb(clone(KENOS), [{ id: 'a', name: 'A', parentId: 'b', description: '{punch 1}' }, { id: 'b', name: 'B', parentId: 'a', description: '{punch 1}' }]);
  assert.ok(abil(c, 'base').length >= 1);
});
section('Эффекты на цель и температура');
test('дебафф врага: 40% + 100 AP = 55% (+15% за 100 AP), множитель ÷1.55', () => {
  const m = upg('Цель получает {дебафф 40%}.', { status: 100 }, 100);
  const l = m.lines[0]; assert.strictEqual(l.effect, 'debuff'); near(l.percentNow, 55, 1e-9); near(l.factorNow, 1.55, 1e-9);
  assert.ok(m.targets.includes('status'));
});
test('бафф союзника тоже +15% за 100 AP; сила атрибута на него не влияет', () => {
  const m = upg('{бафф 30%}', { status: 200 }, 200); near(m.lines[0].percentNow, 60, 1e-9);
});
test('бафф / дебафф силы атрибута или БИ: +10% за 100 AP, отдельный пункт', () => {
  const m = upg('{дебафф атрибута 20% → 40%} и {бафф би 10%}', {}, 200);
  near(m.allocTotal, 200, 1e-9); assert.strictEqual(m.lines[0].effect, 'attrDebuff'); assert.strictEqual(m.lines[1].effect, 'attrBuff'); near(m.lines[0].percentNow, 40, 1e-9);
});
test('нагрев: 500 °C + 100 AP = 580 °C; холод: -100 °C + 100 AP = -105 °C', () => {
  const m = upg('До 500 °C, холод -100 °C.', { heat: 100, cold: 100 }, 200);
  assert.strictEqual(m.temps.length, 2); near(m.temps[0].value, 580, 1e-9); near(m.temps[1].value, -105, 1e-9);
  assert.deepStrictEqual(m.targets.filter(k => k === 'heat' || k === 'cold'), ['heat', 'cold']);
});
test('диапазон «10–20 °C» не считается одной температурой', () => {
  const m = upg('Температура 10–20 °C.', {}, 0); assert.strictEqual(m.temps.length, 0);
});
test('замочек {= 500 °C} оставляет температуру нетронутой', () => {
  const m = upg('{= 500 °C}', { heat: 100 }, 100); assert.strictEqual(m.temps.length, 0);
});
test('AP нельзя вложить в температуру, которой нет в тексте', () => {
  const m = upg('Просто текст', { heat: 100 }, 100); assert.strictEqual(m.alloc.heat, 0);
});
section('Метка «все статы»');
test('{все 40%} = сила удара, подъём, скорость и реакция; прочность не входит', () => {
  const m = upg('Повышает {все 40%}.', {}, 0);
  assert.deepStrictEqual(m.lines.map(l => l.key).sort(), ['lift', 'punch', 'reaction', 'speed']);
  near(m.lines.find(l => l.key === 'punch').value, 1400, 1e-6); near(m.lines.find(l => l.key === 'lift').value, 280, 1e-6);
  near(m.lines.find(l => l.key === 'speed').value, 14, 1e-6); near(m.lines.find(l => l.key === 'reaction').value, 230 / 1.4, 1e-6);
  assert.deepStrictEqual(m.targets, ['all']);
});
test('100 AP в «все статы» дают +7.5% каждому из четырёх показателей (30% ÷ 4)', () => {
  const m = upg('{все статы 100%}', { all: 100 }, 100);
  m.lines.forEach(l => near(l.percentNow, 107.5, 1e-9));
  near(m.alloc.all, 100, 1e-9);
});
test('реакция в способности: баф делит мс (+100% → 230 ÷ 2 = 115)', () => {
  const m = upg('{реакция 100%}', {}, 0); near(m.lines[0].value, 115, 1e-6);
});
test('подъём отдельной меткой: {подъём 50%} = 200 × 1.5', () => {
  const m = upg('{подъём 50%}', {}, 0); near(m.lines[0].value, 300, 1e-6);
});

section('Эффект на все статы цели');
test('{дебафф все 40%}: 100 AP дают 15% ÷ 4 = +3,75% (40% → 43,75%)', () => {
  const m = upg('Цель получает {дебафф все 40%}.', { statusAll: 100 }, 100);
  near(m.lines[0].percentNow, 43.75, 1e-9); assert.strictEqual(m.lines[0].effAll, true); assert.deepStrictEqual(m.targets, ['statusAll']);
});
test('бафф на все статы тоже делится на 4; обычный {бафф 30%} остаётся отдельным пунктом (+15%)', () => {
  const m = upg('{бафф на все статы 30%} и {бафф 30%}', { statusAll: 100, status: 100 }, 200);
  near(m.lines[0].percentNow, 33.75, 1e-9); near(m.lines[1].percentNow, 45, 1e-9); assert.deepStrictEqual(m.targets, ['status', 'statusAll']);
});
section('Уникальный счётчик');
test('{счётчик 100%}: 100 AP дают +30% (100% → 130%, ×2.3), статы не участвуют', () => {
  const m = upg('Вход в отражения меньше тела в {счётчик 100%} раза.', { unique: 100 }, 100);
  const l = m.lines[0]; assert.strictEqual(l.effect, 'unique'); near(l.percentNow, 130, 1e-9); near(l.factorNow, 2.3, 1e-9);
  assert.deepStrictEqual(m.targets, ['unique']);
});
test('счётчик усиливается силой атрибута: +200% силы (×3) → 100% становится 300%', () => {
  const c = clone(KENOS); c.buffs = (c.buffs || []).concat([{ id: 'pw', source: 'attribute', mode: 'passive', stat: 'attrPower', percent: 200, scope: 'all', label: 'сила' }]);
  c.abilities = [{ id: 'a', name: 'A', description: '{уник 100%}', ap: 0, alloc: {} }];
  const l = run(c, 'passive').derived.abilities[0].lines[0];
  near(l.percentNow, 300, 1e-9); near(l.percentUp, 100, 1e-9);
});
test('дебафф силы атрибута ÷1,5: {счётчик 150%} показывает 100% (×2)', () => {
  const c = clone(KENOS); c.buffs = (c.buffs || []).concat([{ id: 'pw', source: 'attribute', mode: 'passive', stat: 'attrPower', type: 'debuff', percent: 50, scope: 'all', label: 'слабость' }]);
  c.abilities = [{ id: 'a', name: 'A', description: '{счётчик 150%}', ap: 0, alloc: {} }];
  const l = run(c, 'passive').derived.abilities[0].lines[0];
  near(l.percentNow, 100, 1e-9); near(l.factorNow, 2, 1e-9);
});
section('Счётчик подспособностей от прокачки');
test('счётчик 0: подспособности не отнимают AP родителя, их собственные AP не в счёт', () => {
  const c = clone(KENOS);
  c.abilities = [
    { id: 'p', name: 'P', description: '{реакция 100%}', ap: 1800, alloc: { reaction: 900 } },
    { id: 'k', parentId: 'p', name: 'K', description: '{реакция 0.5}', ap: 900, alloc: {} }
  ];
  const p = run(c, 'base').derived.abilities.find(a => a.id === 'p');
  near(p.childAp, 0, 1e-9); near(p.allocFree, 900, 1e-9);
});
test('счётчик 2 у способности: −200 AP (по 100 за подспособность)', () => {
  const c = clone(KENOS);
  c.abilities = [{ id: 'p', name: 'P', description: '{реакция 100%}', ap: 1000, alloc: { reaction: 900 }, subCount: 2 }];
  const p = run(c, 'base').derived.abilities[0];
  near(p.childAp, 200, 1e-9); near(p.allocFree, -100, 1e-9);
});
section('Олицетворение');
const persona = (total, at, extra) => { const c = clone(KENOS); c.ap = total; c.abilities = [{ id: 'n', name: 'N', description: '{дебафф 10%}', ap: 300 }, Object.assign({ id: 'o', name: 'O', persona: true, personaAp: at, description: '{сила 150%}, {дебафф 100%}, 500 °C и -50 °C' }, extra || {})]; return run(c, 'base').derived.abilities; };
test('получено на 2000 AP, всего 5000 → доступно 3000 AP (3 усиления), олицетворение первым в списке', () => {
  const r = persona(5000, 2000); assert.strictEqual(r[0].id, 'o'); assert.strictEqual(r[0].persona, true);
  near(r[0].ap, 3000, 1e-9); assert.strictEqual(r[0].upgradeSteps, 3);
});
test('неполная тысяча не считается: 2000 → 3999 даёт 1000 AP', () => { near(persona(3999, 2000)[0].ap, 1000, 1e-9); });
test('за 1000 AP (×5 от 100 AP): стат +150%, бафф/дебафф +75%, нагрев +400 °C, охлаждение −25 °C', () => {
  const o = persona(5000, 2000, { alloc: { punch: 1000, status: 1000, heat: 1000, cold: 1000 } })[0];
  near(o.lines.find(l => l.key === 'punch').percentNow, 300, 1e-9);
  near(o.lines.find(l => l.kind === 'effect').percentNow, 175, 1e-9);
  near(o.temps.find(t => t.key === 'heat').value, 900, 1e-9);
  near(o.temps.find(t => t.key === 'cold').value, -75, 1e-9);
  near(o.allocFree, -1000, 1e-9);
});
test('каждый {счётчик} — свой пункт: 4 метки, 1000 AP разложены 1/3 на три → +50% у трёх, четвёртый без изменений', () => {
  const c = clone(KENOS); c.ap = 3000;
  c.abilities = [{ id: 'o', name: 'O', persona: true, personaAp: 2000, description: '{счётчик 100%} к силе удара. {счётчик 100%} к подъёму. {счётчик 100%} к скорости. {счётчик 100%} к прочности.', alloc: { unique: 1000 / 3, unique2: 1000 / 3, unique3: 1000 / 3 } }];
  const o = run(c, 'base').derived.abilities[0], v = o.lines.map(l => l.percentNow);
  near(v[0], 150, 1e-6); near(v[1], 150, 1e-6); near(v[2], 150, 1e-6); near(v[3], 100, 1e-9);
  assert.deepStrictEqual(o.targets, ['unique', 'unique2', 'unique3', 'unique4']); near(o.allocFree, 0, 1e-6);
  assert.strictEqual(o.counterLabels.unique, 'к силе удара'); assert.strictEqual(o.counterLabels.unique4, 'к прочности');
});
test('подспособности олицетворения: счётчик 2 = −2000 AP', () => {
  const o = persona(5000, 2000, { subCount: 2 })[0]; near(o.childAp, 2000, 1e-9); near(o.allocFree, 1000, 1e-9);
});
test('обычная способность рядом прокачивается по-старому (100 AP = +20% дебаффа)', () => {
  const n0 = persona(5000, 2000)[1]; assert.strictEqual(n0.persona, false); near(n0.upgrade.stepAp, 100, 1e-9);
});
section('Прокачка «было → стало»: AP считаются сами');
test('пример с лучами: две метки 50% → 100% в подспособности = 2 × 166,7 AP; из 400 AP свободно 66,7 (= 20%)', () => {
  const c = clone(KENOS);
  c.abilities = [
    { id: 'p', name: 'Зеркало', description: '{сила 1000%} и {скорость 1000%}', ap: 0 },
    { id: 'k', parentId: 'p', name: 'Лучи', description: 'Сила {сила 50% → 100%} зеркала, скорость {скорость 50% → 100%} зеркала.', ap: 400 }
  ];
  const k = run(c, 'base').derived.abilities.find(x => x.id === 'k');
  near(k.allocTotal, 1000 / 3, 1e-6); near(k.allocFree, 400 - 1000 / 3, 1e-6);
  near(k.lines[0].k, 1, 1e-9); near(k.lines[0].k0, 0.5, 1e-9);
  assert.strictEqual(k.upgrades.length, 2);
});
test('основная способность: {сила 100% → 160%} = +60% = 200 AP; стрелка «->» тоже работает', () => {
  const a = upg('{сила 100% -> 160%}', {}, 300);
  near(a.lines[0].percentNow, 160, 1e-9); near(a.allocTotal, 200, 1e-9); near(a.allocFree, 100, 1e-9);
});
test('множитель: {скорость x2 → x2.3} = +30% = 100 AP', () => { near(upg('{скорость x2 → x2.3}', {}, 100).allocTotal, 100, 1e-9); });
test('бафф/дебафф: {дебафф 40% → 70%} = +30% = 200 AP; эффект на все статы: {дебафф все 20% → 27,5%} = 200 AP', () => {
  near(upg('{дебафф 40% → 70%}', {}, 0).allocTotal, 200, 1e-9);
  near(upg('{дебафф все 20% → 27,5%}', {}, 0).allocTotal, 200, 1e-9);
});
test('все статы: {все 40% → 47,5%} = 100 AP (одна метка, хоть и 4 показателя)', () => {
  const a = upg('{все 40% → 47,5%}', {}, 100); near(a.allocTotal, 100, 1e-9); near(a.lines[0].percentNow, 47.5, 1e-9);
});
test('температура: 500 → 660 °C = 200 AP; холод -50 → -60 °C = 200 AP', () => {
  const a = upg('Пламя 500 → 660 °C, лёд -50 → -60 °C', {}, 400);
  near(a.temps[0].value, 660); near(a.temps[1].value, -60); near(a.allocTotal, 400, 1e-9);
});
test('дальность по ярусам: 10 м (5–20 м) +10% от нынешнего: 10 → 12,1 м = 200 AP; 30 м (>20) +15%: 30 → 34,5 = 100 AP; 2 м (<5) +5%: 2 → 2,1 = 100 AP', () => {
  const a = upg('Радиус 10 → 12.1 м', {}, 200); near(a.allocTotal, 200, 1e-6); near(a.segments.find(s => s.scaled).scaled.value, 12.1, 1e-9);
  near(upg('Дальность 30 → 34.5 м', {}, 0).allocTotal, 100, 1e-6); near(upg('Рывок 2 → 2.1 м', {}, 0).allocTotal, 100, 1e-6);
  near(upg('Дальность 1 → 1.15 км', {}, 0).allocTotal, 100, 1e-6);
});
test('олицетворение: 1000 AP = 5 шагов дальности (30 м → 30 × 1,15⁵)', () => {
  const c = clone(KENOS); c.ap = 3000;
  c.abilities = [{ id: 'o', name: 'O', persona: true, personaAp: 2000, description: 'Радиус 30 → ' + (30 * Math.pow(1.15, 5)).toFixed(4) + ' м' }];
  near(run(c, 'base').derived.abilities[0].allocTotal, 1000, 0.01);
});
test('олицетворение: {сила 100% → 250%} = 1000 AP', () => {
  const c = clone(KENOS); c.ap = 3000;
  c.abilities = [{ id: 'o', name: 'O', persona: true, personaAp: 1000, description: '{сила 100% → 250%}' }];
  const o = run(c, 'base').derived.abilities[0]; near(o.allocTotal, 1000, 1e-9); near(o.allocFree, 1000, 1e-9);
});
test('старые вложения AP переводятся в текст: 100 AP в силу → {сила 50% → 80%}', () => {
  const b = E.migrateAlloc({ id: 'a', description: 'Удар {сила 50%}, жар 500 °C', alloc: { punch: 100, heat: 200 } }, RULES);
  assert.strictEqual(b.description, 'Удар {сила 50% → 80%}, жар 500 → 660 °C');
});
test('форма: находит все прокачиваемые числа и переписывает текст «было → стало»', () => {
  const a = { id: 'k', parentId: 'p', description: 'Сила {сила 0.5} зеркала, жар 500 °C, радиус 10 м.', pros: ['Враг получает {дебафф 20%}'] };
  const it = E.scanUpgradable(a, RULES);
  assert.deepStrictEqual(it.map(x => x.kind + ':' + x.pool), ['tag:punch', 'temp:heat', 'scaled:radius', 'tag:status']);
  let d = E.rewriteUpgradable(a.description, it[0], 0.5, 1);
  assert.strictEqual(d, 'Сила {сила 0.5 → 1} зеркала, жар 500 °C, радиус 10 м.');
  const it2 = E.scanUpgradable(Object.assign({}, a, { description: d }), RULES);
  near(it2[0].cost, 1000 / 6, 1e-6);
  d = E.rewriteUpgradable(d, it2[1], 500, 600); assert.ok(d.indexOf('500 → 600 °C') !== -1);
  const it3 = E.scanUpgradable(Object.assign({}, a, { description: d }), RULES);
  d = E.rewriteUpgradable(d, it3[2], 10, 13); assert.ok(d.indexOf('10 → 13 м') !== -1);
  assert.strictEqual(E.rewriteUpgradable('{сила 0.5 → 1}', E.scanUpgradable({ parentId: 'p', description: '{сила 0.5 → 1}' }, RULES)[0], 0.5, 0.5), '{сила 0.5}');
});
test('сила атрибута влияет на температуру: бафф ×1,5 → 500 °C = 750 °C; дебафф ÷1,5 → 333,3 °C; холод тоже', () => {
  const mk = (b) => { const c = kenos([b]); c.abilities = [{ id: 'a', name: 'A', description: 'Жар 500 °C, холод -60 °C', ap: 0 }]; return run(c, 'passive').derived.abilities[0].temps; };
  const up = mk({ stat: 'attrPower', percent: 50, mode: 'passive', layer: 'internal', source: 'attribute' });
  near(up[0].value, 750); near(up[1].value, -90);
  const dn = mk({ stat: 'attrPower', percent: 50, type: 'debuff', mode: 'passive', layer: 'internal' });
  near(dn[0].value, 500 / 1.5, 1e-6); near(dn[1].value, -40, 1e-6);
});
test('температура с силой атрибута всё равно не выше 15 000 °C (8000 × 3 → 15 000)', () => {
  const c = kenos([{ stat: 'attrPower', percent: 200, mode: 'passive', layer: 'internal', source: 'attribute' }]); c.abilities = [{ id: 'a', name: 'A', description: '8000 °C', ap: 0 }];
  const t0 = run(c, 'passive').derived.abilities[0].temps[0]; near(t0.value, 15000); assert.ok(t0.capped);
});
section('Постепенные бафы (за пост боя)');
const practice = () => kenos([{ stat: 'attrPower', percent: 20, max: 120, mode: 'gradual', layer: 'internal', source: 'attribute', label: 'Практика' }]);
test('«Бой — место практики»: +20% силы атрибута за пост, до 120%: пост 3 → 160%', () => {
  const r = run(practice(), 'active', { posts: 3 }).derived; near(r.mods.attrPower.value, 160); near(r.gradual.list[0].now, 60);
});
test('после 6 постов упирается в максимум: пост 10 → 220%, а не 300%', () => {
  const r = run(practice(), 'active', { posts: 10 }).derived; near(r.mods.attrPower.value, 220); assert.ok(r.gradual.list[0].full);
});
test('постепенный бафф действует и в «Пассивных», но не в «Базовых» и не на посту 0', () => {
  near(run(practice(), 'active', { posts: 0 }).derived.mods.attrPower.value, 100);
  near(run(practice(), 'passive', { posts: 5 }).derived.mods.attrPower.value, 200);
  near(run(practice(), 'base', { posts: 5 }).derived.mods.attrPower.value, 100);
});
test('постепенный бафф стата: сила удара +10% за пост до 30% → пост 5: 1000 × 1,3', () => {
  near(run(kenos([{ stat: 'punch', percent: 10, max: 30, mode: 'gradual', layer: 'internal', source: 'trait' }]), 'active', { posts: 5 }).stats.punch.value, 1300);
});
section('Лимиты системы статусов');
test('прочность: множитель прочности внутренними бафами не дальше ×3 (3000 × 5 → 9000)', () => {
  const r = run(kenos([{ stat: 'durability', percent: 100, mode: 'passive', layer: 'internal', source: 'attribute' }, { stat: 'durability', percent: 150, mode: 'passive', layer: 'internal', source: 'trait' }]), 'passive').derived.durability;
  near(r.value, 9000); assert.ok(r.capped); near(r.capped.before, 15000);
});
test('прочность: лимит считается от удара с бафами × 3 (удар ×2 → база 6000, ×5 → ×3 = 18 000)', () => {
  const r = run(kenos([{ stat: 'punch', percent: 100, mode: 'passive', layer: 'internal', source: 'trait' }, { stat: 'durability', percent: 400, mode: 'passive', layer: 'internal', source: 'attribute' }]), 'passive').derived.durability;
  near(r.base, 6000); near(r.value, 18000);
});
test('прочность: с внешним бафом всего не больше ×4 (3000 × 4 = 12 000)', () => {
  const r = run(kenos([{ stat: 'durability', percent: 400, mode: 'passive', layer: 'internal', source: 'attribute' }, { stat: 'durability', percent: 200, mode: 'passive', layer: 'external', source: 'external' }]), 'passive').derived.durability;
  near(r.value, 12000);
});
test('прочность: в пределах лимита ничего не меняется (+100% → 6000)', () => {
  const r = run(kenos([{ stat: 'durability', percent: 100, mode: 'passive', layer: 'internal' }]), 'passive').derived.durability;
  near(r.value, 6000); assert.strictEqual(r.capped, null);
});
test('прочность: дебафф не глубже ÷4,5 всего (3000 → не ниже 666,7)', () => {
  const r = run(kenos([{ stat: 'durability', percent: 900, type: 'debuff', mode: 'passive', layer: 'internal' }, { stat: 'durability', percent: 100, type: 'debuff', mode: 'passive', layer: 'external' }]), 'passive').derived.durability;
  near(r.value, 3000 / 4.5, 1e-6);
});
test('сила атрибута: внутренние не дальше ×3, с внешним — ×3,5', () => {
  const m1 = run(kenos([{ stat: 'attrPower', percent: 400, mode: 'passive', layer: 'internal', source: 'attribute' }]), 'passive').derived.mods.attrPower;
  near(m1.value, 300); assert.ok(m1.scopes.all.capped);
  const m2 = run(kenos([{ stat: 'attrPower', percent: 400, mode: 'passive', layer: 'internal', source: 'attribute' }, { stat: 'attrPower', percent: 100, mode: 'passive', layer: 'external' }]), 'passive').derived.mods.attrPower;
  near(m2.value, 350);
});
test('артефакт — внешний бафф: сила атрибута свои ×3 → с артефактом ×3,5; без внешнего выше ×3 нельзя', () => {
  const ap = (percent, source, layer) => ({ stat: 'attrPower', percent, mode: 'passive', layer, source });
  const val = list => run(kenos(list), 'passive').derived.mods.attrPower.value;
  near(val([ap(400, 'attribute', 'internal'), ap(100, 'artifact', 'internal')]), 350);
  near(val([ap(400, 'attribute', 'internal'), ap(10, 'artifact')]), 330);
  near(val([ap(200, 'attribute', 'internal'), ap(200, 'trait', 'internal'), ap(200, 'style', 'internal')]), 300);
  near(val([ap(400, 'attribute', 'internal'), ap(100, 'external', 'internal')]), 350);
});
test('артефакт и саппорт — разные источники: перемножаются, прочность с ними до ×4', () => {
  const dur = (percent, source) => ({ stat: 'durability', percent, mode: 'passive', layer: 'internal', source });
  near(run(kenos([dur(50, 'artifact'), dur(50, 'external')]), 'passive').derived.durability.value, 3000 * 2.25);
  near(run(kenos([dur(400, 'attribute'), dur(100, 'artifact')]), 'passive').derived.durability.value, 12000);
});
test('сила атрибута: дебафф не глубже ÷4 (100% → 25%)', () => {
  const m = run(kenos([{ stat: 'attrPower', percent: 500, type: 'debuff', mode: 'passive', layer: 'internal' }, { stat: 'attrPower', percent: 500, type: 'debuff', mode: 'passive', layer: 'external' }]), 'passive').derived.mods.attrPower;
  near(m.value, 25, 1e-6);
});
test('сила боевого искусства — как у атрибута: не дальше ×3, с внешним ×3,5', () => {
  const m = run(kenos([{ stat: 'artPower', percent: 300, mode: 'passive', layer: 'internal', source: 'style' }, { stat: 'artPower', percent: 300, mode: 'passive', layer: 'external' }]), 'passive').derived.mods.artPower;
  near(m.value, 350);
});
test('лимит силы атрибута действует и на её усиление способностей: +400% силы → метка {сила 100%} даёт ×4, а не ×6', () => {
  const c = kenos([{ stat: 'attrPower', percent: 400, mode: 'passive', layer: 'internal', source: 'attribute' }]);
  c.abilities = [{ id: 'a', name: 'A', description: '{сила 100%}', ap: 0, alloc: {} }];
  near(run(c, 'passive').derived.abilities[0].lines[0].effFactor, 4, 1e-9);
});
test('температура: не выше 15 000 °C и не ниже −273 °C', () => {
  const c = clone(KENOS); c.abilities = [{ id: 'a', name: 'A', description: 'Пламя 14800 °C и холод -270 °C', ap: 2000, alloc: { heat: 1000, cold: 1000 } }];
  const t = run(c, 'base').derived.abilities[0].temps;
  near(t.find(x => x.key === 'heat').value, 15000); near(t.find(x => x.key === 'cold').value, -273);
  assert.ok(t[0].capped && t[1].capped);
});
section('Одарённость');
const gifted = g => { const c = clone(KENOS); c.gift = g; return run(c, 'base'); };
test('без одарённости эталон Кеноса не меняется', () => { const r = gifted(''); near(r.stats.punch.value, 1000); near(r.derived.durability.value, 3000); near(r.derived.attackSpeed.kmh, 15); });
test('Силы: удар +150 кг, скорость атаки ×1.3, взрывная сила за реакцию × 1/1.5', () => {
  const r = gifted('strength'); near(r.stats.punch.value, 1150); near(r.derived.attackSpeed.kmh, 13); near(r.derived.explosive.timeMs, Math.min(230 * 0.6667, 100), 0.1);
});
test('Чувств: базовая реакция ÷1.5 (230 → 153.3)', () => { near(gifted('senses').stats.reaction.base, 230 / 1.5, 0.01); });
test('Стойкости: скорость ÷1.4, прочность от силы ×1.2 (1000×1.2×3 = 3600), минимум 2000', () => {
  const r = gifted('endurance'); near(r.stats.speed.value, 10 / 1.4, 0.01); near(r.derived.durability.value, 3600);
  const c = clone(KENOS); c.gift = 'endurance'; c.stats.punch = 500; near(run(c, 'base').derived.durability.value, 2000);
});
test('Стойкости: дебафф ранения меньше на 0.1 (÷1.2 → ÷1.1)', () => {
  const c = clone(KENOS); c.gift = 'endurance';
  near(run(c, 'base', { wounds: [{ degree: 'medium', stat: 'punch' }] }).stats.punch.value, 1000 / 1.1, 0.5);
});
test('Тактики: все базовые −20% (÷1.2), реакция ×1.2', () => {
  const r = gifted('tactics'); near(r.stats.punch.value, 1000 / 1.2, 0.01); near(r.stats.reaction.value, 230 * 1.2, 0.01); near(r.stats.stamina.value, 100);
});
test('реакцию можно опустить до 0 без ошибок', () => {
  const c = clone(KENOS); c.stats.reaction = 0; c.buffs = []; const r = run(c, 'base');
  near(r.stats.reaction.value, 0); assert.ok(isFinite(r.derived.explosive.timeMs));
});

section('Сектора бафов');
test('Атрибут: Режим зверя +50% все (пассив) + Рывок зверя +50% удар/подъём/реакция (актив) → 3 стата +100%, скорость +50%', () => {
  const c = clone(KENOS); c.buffs = [
    { id: 'a', group: 'g1', label: 'Режим зверя', source: 'attribute', mode: 'passive', stat: 'all', percent: 50 },
    { id: 'b', group: 'g2', label: 'Рывок зверя', source: 'attribute', mode: 'active', stat: 'punch', percent: 50 },
    { id: 'c', group: 'g2', label: 'Рывок зверя', source: 'attribute', mode: 'active', stat: 'lift', percent: 50 },
    { id: 'd', group: 'g2', label: 'Рывок зверя', source: 'attribute', mode: 'active', stat: 'reaction', percent: 50 }];
  const r = run(c, 'active'); near(r.stats.punch.value, 2000); near(r.stats.lift.value, 400); near(r.stats.speed.value, 15); near(r.stats.reaction.value, 115);
});
test('сектора перемножаются: атрибут +100% × трейты +50% = ×3', () => {
  const c = clone(KENOS); c.buffs = [{ id: 'a', source: 'attribute', mode: 'passive', stat: 'punch', percent: 100 }, { id: 'b', source: 'trait', mode: 'passive', stat: 'punch', percent: 50 }];
  near(run(c, 'passive').stats.punch.value, 3000);
});
section('Методичка (лимиты исходных чисел)');
test('обычная способность: стат больше ×2, дебафф больше 20%, 600 °C, 60 м — четыре предупреждения', () => {
  const a = { id: 'a', description: '{сила 150%} {дебафф 30%} жар 600 °C, радиус 60 м' };
  assert.strictEqual(E.methodCheck(a, E.scanUpgradable(a, RULES), RULES).length, 4);
});
test('в рамках старта — тишина; прокачка («стало») лимит не проверяет', () => {
  const a = { id: 'a', description: '{сила 100% → 190%} {дебафф 20%} жар 550 °C, холод -30 °C, радиус 50 м' };
  assert.deepStrictEqual(E.methodCheck(a, E.scanUpgradable(a, RULES), RULES), []);
});
test('олицетворение: два стата по +200% можно, три по +200% — нельзя (лимит +150%)', () => {
  const two = { id: 'o', persona: true, description: '{сила 200%} {скорость 200%}' }, three = { id: 'o', persona: true, description: '{сила 200%} {скорость 200%} {подъём 200%}' };
  const PR = E.personaRules(RULES);
  assert.strictEqual(E.methodCheck(two, E.scanUpgradable(two, PR), RULES).length, 0);
  assert.strictEqual(E.methodCheck(three, E.scanUpgradable(three, PR), RULES).length, 3);
});

section('Роллы');
test('{d6 2 → 3}: +1 = 100 AP, шанс 50%; d6 до 4 — предупреждение (больше половины и больше +1)', () => {
  const a = upg('Шанс {d6 2 → 3}', {}, 100), r = a.segments.find(s => s.roll).roll;
  near(a.allocTotal, 100, 1e-9); near(r.chance, 0.5, 1e-9); assert.strictEqual(r.warn.length, 0);
  assert.strictEqual(upg('{d6 2 → 4}', {}, 0).segments.find(s => s.roll).roll.warn.length, 2);
});
test('{d100 30 → 36}: +20% порога = 150 AP; {d100 20 → 22} = половина от 100 AP; выше 70 и больше +20% — предупреждения', () => {
  near(upg('{d100 30 → 36}', {}, 0).allocTotal, 150, 1e-9); near(upg('{ролл d100 20 → 22}', {}, 0).allocTotal, 50, 1e-9);
  assert.strictEqual(upg('{d100 60 → 75}', {}, 0).segments.find(s => s.roll).roll.warn.length, 2);
});
test('d2 не качается; форма находит ролл и переписывает «было → стало»', () => {
  assert.strictEqual(upg('{d2 1 → 2}', {}, 0).segments.find(s => s.roll).roll.warn.length, 1);
  const a = { id: 'r', description: 'Удача {d6 2}.' }, it = E.scanUpgradable(a, RULES);
  assert.strictEqual(it[0].kind, 'roll'); assert.strictEqual(E.rewriteUpgradable(a.description, it[0], 2, 3), 'Удача {d6 2 → 3}.');
});
section('Каст и выносливость');
test('каст не меньше 1 мс: реакция 0 → каст 1 мс; структура 1 м³ при реакции 0 → 1,33 мс', () => {
  near(E.castTime(0, RULES), 1); near(E.castTime(164.3, RULES), 164.3);
  near(E.structureCast(0, 1, RULES).value, 4 / 3, 1e-9); assert.strictEqual(E.reactionCheck(60, 0, RULES).castMs, 1);
});
test('выносливость: 100%, вход 20%, 5% за пост → 16 постов до 0% при AP 0 (потери сознания нет)', () => {
  const r = E.staminaEndurance({ entry: 20, upkeep: 5, every: 1, unit: 'post', start: 100, ap: 0 }, RULES);
  assert.strictEqual(r.timeToCritical, 16); assert.strictEqual(r.timeTo0, 16); assert.strictEqual(r.unit, 'пост.');
});
test('выносливость: AP снижают траты, фиксированные — нет; минуты × интервал', () => {
  const a = E.staminaEndurance({ entry: 20, upkeep: 5, every: 3, unit: 'min', start: 100, ap: 1000 }, RULES);
  const f = E.staminaEndurance({ entry: 20, upkeep: 5, every: 3, unit: 'min', start: 100, ap: 1000, fixed: true }, RULES);
  assert.ok(a.entry < 20 && a.timeTo0 > f.timeTo0); near(f.entry, 20); assert.strictEqual(f.timeTo0, 48);
});
section('Механики атрибутов (обновление)');
test('снижение трат: 35% при 200 AP = 31,5%, при 2000 AP = 5%; 3% → не ниже 0,5%', () => {
  near(E.reduceCost(35, 200, RULES), 31.5, 1e-9); near(E.reduceCost(35, 2000, RULES), 5); near(E.reduceCost(3, 5000, RULES), 0.5);
});
test('классификация «Влияющий»: дебафф +22,5% за 100 AP (15 × 1,5), стат +15% (30 ÷ 2); счётчик не меняется', () => {
  const R2 = E.classRules(RULES, 'influence');
  near(E.upgradeGain('status', 100, R2), 22.5); near(E.upgradeGain('punch', 100, R2), 15); near(E.upgradeGain('unique', 100, R2), 30);
});
test('классификация берётся из атрибута; у олицетворения может быть своя', () => {
  const c = clone(KENOS); c.ap = 3000; c.attribute = Object.assign({}, c.attribute, { classification: 'self' });
  c.abilities = [{ id: 'a', name: 'A', description: '{сила 50% → 95%}', ap: 100 }, { id: 'o', name: 'O', persona: true, classification: 'influence', personaAp: 1000, description: '{сила 100% → 175%}' }];
  const ab = run(c, 'base').derived.abilities, o = ab.find(x => x.id === 'o'), a = ab.find(x => x.id === 'a');
  near(a.allocTotal, 100, 1e-9); near(o.allocTotal, 1000, 1e-9);
});
test('сравнение умений: 4000 против 8000 с резистом ×4 — подавлено; 7000 — 8 постов; без резиста — 2 поста', () => {
  const r1 = E.statusSuppress({ attacker: 4000, target: 8000, resist: 4, posts: 2 }, RULES), r2 = E.statusSuppress({ attacker: 4000, target: 7000, resist: 4, posts: 2 }, RULES), r3 = E.statusSuppress({ attacker: 4000, target: 8000, resist: 1, posts: 2 }, RULES);
  assert.ok(r1.blocked); assert.ok(!r2.blocked); near(r2.posts, 8); assert.ok(!r3.blocked); near(r3.posts, 2);
});
test('классификация меняет бафы от атрибута на себя: Влияющий +50% скорости → +25%, Самостоятельный → +75%; дебаффы и чужие бафы — нет', () => {
  const mk = (cls) => { const c = kenos([{ stat: 'speed', percent: 50, mode: 'passive', layer: 'internal', source: 'attribute' }, { stat: 'punch', percent: 50, mode: 'passive', layer: 'internal', source: 'trait' }, { stat: 'lift', percent: 50, type: 'debuff', mode: 'passive', layer: 'internal', source: 'attribute' }]); c.attribute = Object.assign({}, c.attribute, { classification: cls }); return run(c, 'passive').stats; };
  const inf = mk('influence'), self = mk('self'), uni = mk('universal');
  near(inf.speed.value, 12.5); near(self.speed.value, 17.5); near(uni.speed.value, 15);
  near(inf.punch.value, 1500); near(self.punch.value, 1500); near(inf.lift.value, 200 / 1.5, 1e-6); near(self.lift.value, 200 / 1.5, 1e-6);
});
section('Заполнить с ИИ: запрос и разбор ответа');
const AI = require('../js/ai-import.js');
const GOOD = {
  name: 'Рин', gift: 'senses', attribute: { name: 'Лёд', description: 'Холод', classification: 'influence' },
  stats: { punch: 1200, lift: 250, speed: 40, reaction: 180, stamina: null }, weightKg: 60, awakening: true, ap: 300, sp: null,
  styles: [{ name: 'Кендо', strikeType: 'slashBlade' }], traits: [{ name: 'Гений', description: '' }],
  abilities: [{ id: 'a1', parentId: null, name: 'Копьё', description: 'Сила копья {сила 50%}, дальность 15 м', pros: ['плюс'], cons: [], entryCost: 10, upkeepCost: null, ap: 100 },
    { id: 'a2', parentId: 'a1', name: 'Осколок', description: '{сила 0.5}', persona: true }],
  buffs: [{ label: 'Режим', source: 'attribute', mode: 'active', stat: 'punch', type: 'buff', percent: 50 }, { label: 'Режим', source: 'attribute', mode: 'active', stat: 'speed', type: 'buff', percent: 20 },
    { label: 'Кольцо', source: 'artifact', mode: 'passive', stat: 'attrPower', type: 'buff', percent: 30, scope: 'power' }],
  notes: ['SP не указаны']
};
const conv = x => AI.convert(AI.parse(typeof x === 'string' ? x : JSON.stringify(x)), RULES);
test('запрос содержит анкету, а все метки из него сайт понимает', () => {
  const p = AI.prompt('Меня зовут Рин', RULES);
  assert.ok(p.includes('Меня зовут Рин')); assert.deepStrictEqual(AI.badTags(p.split('# TAGS')[1].split('# CHARACTER SHEET')[0].replace(/<example_answer>[^]*<\/example_answer>/, m => JSON.parse(m.slice(16, -17)).abilities.map(a => a.description).join('\n')), RULES), []);
  assert.ok(/attached to this message/.test(AI.prompt('', RULES)));
});
test('запрос перечисляет все одарённости, классификации и типы удара из rules.js', () => {
  const p = AI.prompt('', RULES);
  [RULES.gifts, RULES.abilities.classifications, RULES.strike.types, RULES.buffSources].forEach(m => Object.keys(m).filter(Boolean).forEach(k => assert.ok(p.includes('"' + k + '"'), k)));
});
test('множители из запроса считаются так, как там написано: x2.5, x1, x0.5, 50% = ×1.5', () => {
  const c = clone(KENOS); c.abilities = [{ id: 'a', name: 'A', ap: 0, description: '{сила x2.5} {сила x1} {сила x0.5} {сила 50%}' }];
  assert.deepStrictEqual(run(c, 'base').derived.abilities[0].lines.map(l => Math.round(l.value)), [2500, 1000, 500, 1500]);
});
test('хороший ответ: поля, связи способностей, группы бафов, слой артефакта', () => {
  const r = AI.convert(AI.parse(JSON.stringify(GOOD)), RULES, 'Рин, 60 кг. Удар 1200, подъём 250, скорость 40, реакция 180. AP 300. Копьё. Сила копья +50%, дальность 15 м. Трата 10%. AP в копье 100. Плюсы: плюс. Осколок 0.5. Режим: удар +50%, скорость +20%. Кольцо: +30%'), c = r.character;
  assert.strictEqual(c.name, 'Рин'); assert.strictEqual(c.gift, 'senses'); near(c.stats.punch, 1200); assert.ok(!('stamina' in c.stats));
  assert.deepStrictEqual(r.missing, ['стамина', 'SP']); assert.deepStrictEqual(r.warnings, []); assert.deepStrictEqual(r.notes, ['SP не указаны']);
  assert.strictEqual(c.abilities[1].parentId, c.abilities[0].id); assert.notStrictEqual(c.abilities[0].id, 'a1'); assert.strictEqual(c.abilities[1].persona, false);
  assert.strictEqual(c.buffs[0].group, c.buffs[1].group); assert.notStrictEqual(c.buffs[0].group, c.buffs[2].group); assert.strictEqual(c.buffs[2].layer, 'external'); assert.strictEqual(c.buffs[2].scope, 'power');
});
test('ответ с текстом вокруг, ```json и меткой {сила 50%} до данных', () => {
  assert.strictEqual(conv('Вот, метки вида {сила 50%} расставил:\n```json\n' + JSON.stringify(GOOD, null, 2) + '\n```\nГотово!').character.name, 'Рин');
});
test('огрехи чатов: лишняя запятая, комментарий, «умные» кавычки, перенос строки и кавычки внутри текста', () => {
  const c = conv('{\n “name”: “Рин”, // имя\n "attribute": { "name": "Лёд", "description": "Первая строка\nвторая: он сказал "привет" всем" },\n "stats": { "punch": 1000, },\n "traits": [],\n}').character;
  assert.strictEqual(c.name, 'Рин'); assert.strictEqual(c.attribute.description, 'Первая строка\nвторая: он сказал "привет" всем'); near(c.stats.punch, 1000);
});
const FOX = 'Лисички. Она может создавать лисичек, они отвлекают противников и мешают им. Количество ограничено девятью штуками. Создание: 20% стамины, поддержание 2%, фиксировано.';
const foxAnswer = () => ({ name: 'Аяна', abilities: [{ name: 'Лисички', description: FOX, pros: ['Отвлекают противников'], cons: ['Не больше девяти лисичек'], entryCost: 20, upkeepCost: 2, fixedCost: true }] });
test('плюсы и минусы, которых анкета не называет, убираются с предупреждением; описание цело', () => {
  const r = AI.convert(foxAnswer(), RULES, FOX), a = r.character.abilities[0];
  assert.deepStrictEqual([a.pros, a.cons], [[], []]); assert.strictEqual(a.description, FOX); assert.ok(a.fixedCost); assert.ok(/сам придумал/.test(r.warnings.join()));
});
test('названные в анкете плюсы и минусы остаются без предупреждений', () => {
  ['Плюсы: отвлекают противников. Минусы: не больше девяти лисичек.', '\n+ Отвлекают противников\n[-] Не больше девяти лисичек', '\nПреимущества\nОтвлекают противников\nНедостатки\nНе больше девяти лисичек'].forEach(t => {
    const r = AI.convert(foxAnswer(), RULES, FOX + ' ' + t); assert.strictEqual(r.character.abilities[0].pros.length, 1, t); assert.strictEqual(r.character.abilities[0].cons.length, 1); assert.deepStrictEqual(r.warnings, []);
  });
});
test('сверка по каждому пункту: значки Discord :37plus: / :38minus:, выдуманное убрано, пропущенное названо', () => {
  const sheet = FOX + '\n:37plus: Ваши звериные чувства обострены, реакция повышена.\n:38minus:  Характер невероятно коварен, персонаж патологический лжец.\n:16arrow: Прочее';
  const g = foxAnswer(); g.abilities[0].cons.push('Характер коварен, персонаж патологический лжец');
  const r = AI.convert(g, RULES, sheet), a = r.character.abilities[0], w = r.warnings.join('\n');
  assert.deepStrictEqual([a.pros, a.cons], [[], ['Характер коварен, персонаж патологический лжец']]); assert.ok(/Убрал: 2/.test(w)); assert.ok(/пропустил.*Ваши звериные чувства/.test(w)); assert.ok(!/патологический/.test(w));
});
test('«плюс» посреди фразы, дефис списка и «+40%» пометкой не считаются', () => {
  const r = AI.convert(foxAnswer(), RULES, FOX + '\n- Отвлекают противников\n+40% отвлекают противников\nОна, плюс ко всему, не больше девяти лисичек'); assert.deepStrictEqual([r.character.abilities[0].pros, r.character.abilities[0].cons], [[], []]);
});
test('траты по правилу из запроса сходятся с «пределами» анкеты при 2000 AP: 45/5 → 5/0,5; фиксированные 25 и 20/2 не меняются', () => {
  const c = clone(KENOS); c.ap = 2000; c.abilities = [{ id: 'a', name: 'A', entryCost: 45, upkeepCost: 5 }, { id: 'b', name: 'B', entryCost: 25, fixedCost: true }, { id: 'c', name: 'C', entryCost: 20, upkeepCost: 2, fixedCost: true, persona: true, personaAp: 1000 }].map(a => Object.assign({ ap: 0, description: '' }, a));
  const eff = {}; run(c, 'base').derived.abilities.forEach(a => { eff[a.id] = a.fixedCost ? [a.entry, a.upkeep] : [a.entryEff, a.upkeepEff]; });
  near(eff.a[0], 5); near(eff.a[1], 0.5); near(eff.b[0], 25); near(eff.c[0], 20); near(eff.c[1], 2);
});
test('стамина больше 100 в базе — просим проверить', () => { assert.ok(/Стамина 300%/.test(conv({ name: 'X', stats: { stamina: 300 } }).warnings.join())); });
test('анкеты нет или она от другого персонажа: плюсы не трогаем, просим проверить', () => {
  ['', 'Борис, боксёр. Бьёт кулаком очень больно, живёт в Осаке вместе с собакой.'].forEach(t => { const r = AI.convert(foxAnswer(), RULES, t); assert.strictEqual(r.character.abilities[0].pros.length, 1); assert.ok(/проверь/.test(r.warnings.join())); });
});
test('образец в запросе не подсказывает плюсы и минусы', () => {
  const t = JSON.parse(AI.prompt('', RULES).split('```json\n')[1].split('```')[0]); assert.deepStrictEqual([t.abilities[0].pros, t.abilities[0].cons], [[], []]);
});
test('числа текстом: «1 000 кг», «2,5», «1,000», «−40»', () => {
  near(AI.num('1 000 кг'), 1000); near(AI.num('2,5'), 2.5); near(AI.num('1,000'), 1000); near(AI.num('−40%'), -40); near(AI.num('0,250'), 0.25); assert.strictEqual(AI.num('нет'), null); assert.strictEqual(AI.num(null), null);
});
/* разобранный пример из запроса: сам по себе он — проверка формата, правил и сверки */
const example = () => { const p = AI.prompt('', RULES), cut = t => p.split('<' + t + '>\n').pop().split('\n</' + t + '>')[0]; return { sheet: cut('example_sheet'), answer: JSON.parse(cut('example_answer')) }; };
test('разобранный пример из запроса проходит разбор и сверку без единого замечания', () => {
  const x = example(); x.answer.name = 'Другое Имя'; const r = AI.convert(AI.parse(JSON.stringify(x.answer)), RULES, x.sheet), c = r.character;
  assert.deepStrictEqual(r.warnings, []); near(c.stats.speed, 36); near(c.stats.reaction, 210); assert.strictEqual(c.abilities[2].parentId, c.abilities[1].id);
  assert.deepStrictEqual([c.abilities[0].pros.length, c.abilities[0].cons.length], [1, 1]);
  c.awakenings = 0; c.stats.stamina = 100; const d = run(c, 'active').derived.abilities; near(d[1].lines[0].value, 1100 * 1.75); near(d[2].lines[0].value, 1100 * 1.75 * 0.5);   // Влияющий: свои бафы вдвое слабее, +50% → +25%
});
test('запрос на английском, просит не переводить анкету; в образце те же ключи, что в примере', () => {
  const p = AI.prompt('', RULES), x = example(), t = JSON.parse(p.split('```json\n')[1].split('```')[0]); assert.ok(/DO NOT TRANSLATE/.test(p)); assert.ok(p.length < 20000);
  ['abilities', 'buffs', 'traits', 'styles'].forEach(k => x.answer[k].forEach(o => assert.deepStrictEqual(Object.keys(o), Object.keys(t[k][0])))); assert.deepStrictEqual(Object.keys(x.answer), Object.keys(t));
  ['Напряжение', 'Приложение'].forEach(s => assert.ok(AI.prompt(s, RULES).includes('<character_sheet>\n' + s + '\n</character_sheet>')));
});
test('вставлен запрос вместо ответа — понятная подсказка; весь чат целиком — берётся ответ', () => {
  const p = AI.prompt('Рин', RULES); assert.throws(() => AI.parse(p), /запрос или пустой образец/); assert.strictEqual(AI.parse(p + '\n\nОтвет:\n' + JSON.stringify(GOOD)).name, 'Рин');
  assert.throws(() => AI.parse('Пришли анкету'), /не увидел анкету/); assert.ok(/complete character JSON/.test((() => { try { AI.parse('привет'); } catch (e) { return e.ask; } })()));
});
test('огрехи записи: 1 000 без кавычек, 2,5, единицы, True/None, /* */, пропущенная запятая, экранированная разметка', () => {
  const c = conv('{"name": "Рин", /* имя */ "stats": {"punch": 1 000, "lift": 250 кг, "speed": 2,5, "reaction": None}\n "abilities": [{"name": "А", "description": "он сказал "да", и ушёл: \\*всё\\*", "fixedCost": True, "entryCost": -20}], "ap": +300}').character;
  near(c.stats.punch, 1000); near(c.stats.lift, 250); near(c.stats.speed, 2.5); assert.ok(!('reaction' in c.stats)); near(c.ap, 300);
  assert.strictEqual(c.abilities[0].description, 'он сказал "да", и ушёл: *всё*'); assert.strictEqual(c.abilities[0].fixedCost, true); near(c.abilities[0].entryCost, 20);
});
test('единицы и множители строкой переводятся: 10 м/с, 0,2 с, 1,5 т, x1.5, ÷1.5; несколько статов в одном бафе', () => {
  const r = conv({ name: 'X', stats: { punch: '1,5 т', lift: '1.000 кг', speed: '10 м/с', reaction: '0,2 с' }, buffs: [{ label: 'А', stat: ['punch', 'speed'], percent: 'x1.5' }, { label: 'Б', stat: 'reaction', percent: '÷1.5' }, { label: 'А', stat: 'punch', percent: 50 }] }), c = r.character;
  near(c.stats.punch, 1500); near(c.stats.lift, 1000); near(c.stats.speed, 36); near(c.stats.reaction, 200);
  assert.deepStrictEqual(c.buffs.map(b => [b.stat, b.type, b.percent]), [['punch', 'buff', 50], ['speed', 'buff', 50], ['reaction', 'debuff', 50]]); assert.ok(/дважды/.test(r.warnings.join()));
});
test('метка без знака: {сила 0.7} у основной способности — ×0,7, а не +0,7%; у подспособности — доля; кубик и бафы не трогаем', () => {
  const a = conv({ name: 'X', abilities: [{ id: '1', name: 'А', description: '{сила 0.7} {скорость 50} {d6 2} {дебафф 20} {сила x2}' }, { id: '2', parentId: '1', name: 'Б', description: '{сила 0.5}' }] }).character.abilities;
  assert.strictEqual(a[0].description, '{сила x0.7} {скорость 50%} {d6 2} {дебафф 20} {сила x2}'); assert.strictEqual(a[1].description, '{сила 0.5}');
});
const SHEET = 'Имя: Ада\nСила удара: 1 000 кг\nСкорость: 10 м/с\nРеакция: четверть секунды\nОбщий объём стамины: 200%\nАтрибут: Туман. Туман пахнет морской солью круглый год.\nПолучай. Густой туман окутывает площадь вокруг владельца. Союзники рядом получают +20% к скорости. Ночью сила удара выше на 40%.\nКапли летят со скоростью x2 от скорости владельца.\nТуман рассеивается от сильного порывистого ветра.\nТрата 15% стамины и потом холодный пот на лбу.';
const ada = () => ({ name: 'Ада', stats: { punch: 1000, speed: 36, reaction: 250, stamina: 100 }, attribute: { name: 'Туман', description: 'Туман пахнет морской солью круглый год.' }, abilities: [{ name: 'Получай', entryCost: 15,
  description: 'Густой туман окутывает площадь вокруг владельца. Союзники рядом получают {бафф 20%} к скорости. Ночью сила удара выше на 40%.\nКапли летят со скоростью {скорость x2} от скорости владельца.\nТуман рассеивается от сильного порывистого ветра.\nТрата 15% стамины и потом холодный пот на лбу.' }],
  buffs: [{ label: 'Стамина', stat: 'stamina', percent: 100 }] });
test('верный ответ: сверка с анкетой молчит', () => { assert.deepStrictEqual(AI.convert(ada(), RULES, SHEET).warnings, []); });
test('сверка с анкетой ловит ошибки нейросети', () => {
  const w = f => { const x = ada(); f(x); return AI.convert(x, RULES, SHEET).warnings.join('\n'); }, ab = x => x.abilities[0];
  assert.ok(/нет в анкете.*сила удара 1300/.test(w(x => { x.stats.punch = 1300; }))); assert.ok(/нет в анкете.*трата 12/.test(w(x => { ab(x).entryCost = 12; })));
  assert.ok(/бафа на стамину нет.*\+100%/.test(w(x => { x.buffs = []; }))); assert.ok(/только прибавка 100%/.test(w(x => { x.buffs[0].percent = 200; })));
  assert.ok(/не всегда.*«Получай»/.test(w(x => { x.buffs.push({ label: 'Получай', stat: 'punch', percent: 40 }); }))); assert.ok(/не на самого.*«Получай»/.test(w(x => { x.buffs.push({ label: 'Получай', stat: 'speed', percent: 20 }); })));
  assert.ok(/не поставил метку.*Капли/.test(w(x => { ab(x).description = ab(x).description.replace('{скорость x2}', 'x2'); })));
  assert.ok(/пропустил часть анкеты.*рассеивается/.test(w(x => { ab(x).description = ab(x).description.replace(/Туман рассеивается.*\n/, ''); }))); assert.ok(/пропустил часть анкеты.*морской солью/.test(w(x => { x.attribute.description = null; })));
  assert.ok(/пропустил часть анкеты.*Густой туман/.test(w(x => { ab(x).description = ab(x).description.replace(/^Густой[^.]*\. /, ''); })));
  assert.ok(/перевёл/.test(w(x => { x.traits = [{ name: 'Т', description: 'The fog covers everything around the owner and hides allies' }]; }))); assert.ok(/пересказал/.test(w(x => { x.traits = [{ name: 'Т', description: 'Владелец прекрасно ориентируется среди городских улиц благодаря тренировкам' }]; })));
  const pct = t => { const x = ada(); x.abilities[0].description += ' Сила ' + t + ' от силы владельца.'; return AI.convert(x, RULES, SHEET + ' Сила 80% от силы владельца.').warnings.join(); };
  assert.strictEqual(pct('{сила 80%}'), ''); assert.ok(/×1,8\), замени \{сила x0\.8\} на \{сила 80%\}/.test(pct('{сила x0.8}')));
});
test('сверка: вместо базового взято значение с бафами', () => {
  const x = example(); x.answer.name = 'Другое Имя'; x.answer.stats.punch = 1650; assert.ok(/с бафами, а нужно базовое: сила удара 1650/.test(AI.convert(x.answer, RULES, x.sheet).warnings.join()));
});
test('замечания для ИИ: всё перечислено, просит прислать JSON целиком', () => { const f = AI.fixPrompt(['раз', 'два']); assert.ok(/1\. раз\n2\. два/.test(f) && /COMPLETE corrected JSON/.test(f)); });
test('понятные ошибки: пусто, обычный текст, обрыв, чужой JSON', () => {
  assert.throws(() => AI.parse(' '), /Вставь/); assert.throws(() => AI.parse('Сила {сила 50%}'), /нет данных/);
  assert.throws(() => AI.parse(JSON.stringify(GOOD).slice(0, 300)), /обрывается/); assert.throws(() => AI.parse('{"a": 1}'), /не карточка/);
});
test('непонятное не теряется молча: стат, процент, метка, лишние способности', () => {
  const r = conv({ name: 'X', stats: {}, abilities: Array.from({ length: 14 }, (_, i) => ({ name: 'Сп' + i, description: i ? '' : '{крутость 50%}' })), buffs: [{ label: 'А', stat: 'ум', percent: 10 }, { label: 'Б', stat: 'удар', percent: null }, { label: 'В', stat: 'Скорость', percent: -20 }] });
  assert.strictEqual(r.character.abilities.length, RULES.abilities.max); assert.strictEqual(r.character.buffs.length, 1); assert.strictEqual(r.character.buffs[0].type, 'debuff'); near(r.character.buffs[0].percent, 20);
  ['крутость', 'Сп13', '«А»', '«Б»'].forEach(x => assert.ok(r.warnings.join(' ').includes(x), x));
});
test('кольцо подспособностей разрывается; картинки и ссылки от ИИ не принимаются', () => {
  const c = conv({ name: 'X', art: 'https://x/y.png', abilities: [{ id: '1', parentId: '2', name: 'А', images: ['https://x/z.png'] }, { id: '2', parentId: '1', name: 'Б' }] }).character;
  assert.ok(c.abilities.some(a => !a.parentId)); assert.strictEqual(c.art, null); assert.deepStrictEqual(c.abilities[0].images, []);
});
test('обновление готового персонажа: меняется найденное, арт, картинки и прочее остаются', () => {
  const base = Object.assign(clone(KENOS), { art: 'data:image/png;base64,AA', sp: 77 }); base.abilities[0].name = 'Копьё'; base.abilities[0].images = ['data:image/png;base64,BB'];
  const m = AI.merge(base, conv(GOOD).character);
  assert.strictEqual(m.id, 'kenos'); assert.strictEqual(m.name, 'Рин'); assert.strictEqual(m.art, base.art); near(m.sp, 77); near(m.stats.stamina, 100); near(m.stats.punch, 1200);
  assert.deepStrictEqual(m.abilities[0].images, ['data:image/png;base64,BB']); assert.strictEqual(m.abilities.length, 2);
});
test('итог считается движком: удар 1200 × 1.5 в «Активных», сила атрибута с кольцом 130% (мощность)', () => {
  const c = Object.assign({ weightKg: 70, awakenings: 0, ap: 0, sp: 0 }, conv(GOOD).character); c.stats.stamina = 100; c.attribute.classification = 'universal';
  const r = run(c, 'active'); near(r.stats.punch.value, 1200 * (1 + 0.5 * 1.3)); near(r.derived.mods.attrPower.scopes.power.value, 130);
});

test('двойные скобки из ответа ИИ сохраняются и не считаются неизвестной меткой', () => {
  const d = 'Сила {сила x1.5}, прочность {1{прочность x1.5}} от силы.', r = conv({ name: 'X', abilities: [{ id: 'a1', name: 'Зеркало', description: d }] });
  assert.strictEqual(r.character.abilities[0].description, d); assert.ok(!r.warnings.some(w => /не знает/.test(w)), r.warnings.join('|'));
});

section('Быстрый калькулятор');
const quick = (percents, boost, base) => E.quickStats({ base: base || { punch: 1000, lift: 200, speed: 20, reaction: 200 }, boost, percents }, RULES);
test('без процентов — база; проценты, а не множители: +150% = ×2,5, −50% = ÷1,5', () => {
  assert.deepStrictEqual(E.PHYS.map(s => quick({}).stats[s].value), [1000, 200, 20, 200]);
  near(quick({ punch: { trait: { buff: 150 } } }).stats.punch.value, 2500); near(quick({ punch: { trait: { debuff: 50 } } }).stats.punch.value, 1000 / 1.5);
});
test('один источник: 100 − 50 = 50%; разные источники — множители', () => {
  near(quick({ punch: { style: { buff: 100, debuff: 50 } } }).stats.punch.value, 1500); near(quick({ punch: { style: { buff: 100 }, trait: { debuff: 50 } } }).stats.punch.value, 1000 * 2 / 1.5);
  near(quick({ punch: { attribute: { buff: 100 }, trait: { buff: 50 }, style: { buff: 10 }, artifact: { buff: 20 }, external: { buff: 30 } } }).stats.punch.value, 1000 * 2 * 1.5 * 1.1 * 1.2 * 1.3);
});
test('реакция: баф делит мс, дебафф умножает', () => { near(quick({ reaction: { attribute: { buff: 100 } } }).stats.reaction.value, 100); near(quick({ reaction: { external: { debuff: 50 } } }).stats.reaction.value, 300); });
test('сила атрибута усиливает процент атрибута, а не множитель: +100% × 2 = +200% (×3, не ×4); без процентов атрибута ничего не меняет', () => {
  near(quick({ punch: { attribute: { buff: 100 } } }, { attribute: { buff: 100 } }).stats.punch.value, 3000); near(quick({}, { attribute: { buff: 100 }, style: { buff: 100 } }).stats.punch.value, 1000);
  near(quick({ punch: { trait: { buff: 100 } } }, { attribute: { buff: 100 } }).stats.punch.value, 2000); near(quick({ punch: { attribute: { buff: 100 } } }, { attribute: { debuff: 100 } }).stats.punch.value, 1500);
  const c = quick({ punch: { attribute: { buff: 100 } } }, { attribute: { buff: 900 } }); near(c.boost.attribute.factor, 3.5); assert.ok(c.boost.attribute.capped); near(c.boost.style.factor, 1); near(c.stats.punch.value, 4500);
});
test('сила боевого искусства усиливает проценты стиля так же и не трогает атрибут', () => {
  const p = { punch: { style: { buff: 100 }, attribute: { buff: 100 } }, reaction: { style: { buff: 50 } } };
  near(quick(p, { style: { buff: 100 } }).stats.punch.value, 1000 * 3 * 2); near(quick(p, { style: { buff: 100 } }).stats.reaction.value, 100);
  near(quick(p, { style: { buff: 50 }, attribute: { buff: 100 } }).stats.punch.value, 1000 * 2.5 * 3); near(quick(p, { style: { debuff: 100 } }).stats.punch.value, 1000 * 1.5 * 2);
  const c = quick(p, { style: { buff: 900 } }); near(c.boost.style.factor, 3.5); assert.ok(c.boost.style.capped); near(c.stats.punch.value, 1000 * 4.5 * 2);
});
test('считает так же, как карточка персонажа', () => {
  const c = { stats: { punch: 1200, lift: 300, speed: 45, reaction: 180, stamina: 100 }, attribute: {}, buffs: [['punch', 'attribute', 'buff', 80], ['punch', 'attribute', 'debuff', 20], ['punch', 'artifact', 'buff', 60], ['reaction', 'trait', 'buff', 30], ['speed', 'external', 'debuff', 25], ['punch', 'style', 'buff', 70], ['attrPower', 'artifact', 'buff', 40], ['artPower', 'artifact', 'buff', 60]].map(b => ({ stat: b[0], source: b[1], type: b[2], percent: b[3], mode: 'active' })) };
  const q = quick({ punch: { attribute: { buff: 80, debuff: 20 }, artifact: { buff: 60 }, style: { buff: 70 } }, reaction: { trait: { buff: 30 } }, speed: { external: { debuff: 25 } } }, { attribute: { buff: 40 }, style: { buff: 60 } }, c.stats), r = run(c, 'active');
  E.PHYS.forEach(s => near(q.stats[s].value, r.stats[s].value));
});
test('поле процентов: сумма, запятая, знак %, минус; непонятное — null', () => {
  [['', 0], ['150', 150], ['+40%', 40], ['2,5', 2.5], ['40 + 60', 100], ['100−50', 50], ['1 000', 1000], ['-50', -50], ['абв', null], ['40+', null], ['1,2,3', null], [null, 0]].forEach(x => assert.strictEqual(E.sumPercents(x[0]), x[1], String(x[0])));
  near(quick({ punch: { trait: { buff: -50 } } }).stats.punch.value, 1000 / 1.5); near(quick({ punch: { trait: { debuff: -50 } } }).stats.punch.value, 1000 / 1.5);
});

section('Модель: файлы от других игроков и битые данные');
global.window.RPEngine = E;
require('../js/model.js');
const M = global.window.RPModel;
test('текст вместо числа не проходит: траты, статы и AP становятся числами', () => {
  const X = '<img src=x onerror=alert(1)>';
  const c = M.normalize({ stats: { punch: '1000 кг', speed: X }, ap: X, attribute: { entryCost: X }, abilities: [{ id: 'a', entryCost: X, upkeepCost: '5', ap: X, personaAp: X, subCount: X }], buffs: [{ stat: 'punch', percent: X, source: X, scope: X }] });
  assert.strictEqual(c.stats.punch, 1000); assert.strictEqual(c.stats.speed, 0); assert.strictEqual(c.ap, 0); assert.strictEqual(c.attribute.entryCost, null);
  assert.strictEqual(c.abilities[0].entryCost, null); assert.strictEqual(c.abilities[0].upkeepCost, 5);
  assert.strictEqual(JSON.stringify(c).indexOf('<img'), -1);
});
test('начальные статы: 1000 кг, 200 кг, 20 км/ч, 200 мс; старая нетронутая заготовка обновляется, заполненный персонаж — нет', () => {
  const S = { punch: 1000, lift: 200, speed: 20, reaction: 200, stamina: 100 }, old = { punch: 1000, lift: 200, speed: 10, reaction: 250, stamina: 100 };
  assert.deepStrictEqual(clone(M.normalize({}).stats), S); assert.deepStrictEqual(clone(M.normalize({ id: 'hero-1', name: 'Новый герой', stats: old }).stats), S);
  [{ id: 'hero-1', name: 'Рин' }, { id: 'hero-1', name: 'Новый герой', updatedAt: 5 }].forEach(x => assert.deepStrictEqual(clone(M.normalize(Object.assign({ stats: old }, x)).stats), old));
});
test('физическое пробуждение — есть или нет: пределы +1x, старые 2 и 3 читаются как «есть»', () => {
  const at = v => { const c = clone(KENOS); c.awakenings = v; return run(c, 'base').derived.limit.thresholds.map(t => t.at); };
  assert.deepStrictEqual(at(0), [2, 3, 5]); assert.deepStrictEqual(at(false), [2, 3, 5]); [1, true, 3, '2'].forEach(v => assert.deepStrictEqual(at(v), [3, 4, 6]));
  const zone = (v, p) => { const c = clone(KENOS); c.awakenings = v; c.buffs = [{ id: 'x', source: 'artifact', mode: 'passive', stat: 'punch', type: 'buff', percent: p, enabled: true }]; const w = run(c, 'passive').derived.limit.worst; return [w.ratio, w.zone ? w.zone.level : 0]; };
  assert.deepStrictEqual([zone(0, 100), zone(1, 100), zone(0, 200), zone(1, 200), zone(1, 300), zone(0, 400), zone(1, 400), zone(1, 500)].map(x => x[1]), [1, 0, 2, 1, 2, 3, 2, 3]);
  [[0, 0], [undefined, 0], [false, 0], ['x', 0], [1, 1], [true, 1], [3, 1], ['2', 1]].forEach(x => assert.strictEqual(M.normalize({ awakenings: x[0] }).awakenings, x[1]));
  [[true, 1], [false, 0], [2, 1], [0, 0], ['есть', 1], ['нет', 0]].forEach(x => assert.strictEqual(conv({ name: 'X', awakening: x[0] }).character.awakenings, x[1])); assert.strictEqual(conv({ name: 'X', awakenings: 2 }).character.awakenings, 1); assert.ok(!('awakenings' in conv({ name: 'X', awakening: null }).character));
});
test('пустые и битые записи отбрасываются: buffs:[null], traits:[7], attribute: "x"', () => {
  const c = M.normalize({ stats: null, buffs: [null, 7, { stat: 'punch', percent: 10, mode: 'passive' }], traits: [7], styles: null, abilities: [null], attribute: 'x' });
  assert.strictEqual(c.buffs.length, 1); assert.strictEqual(c.traits.length, 0); assert.strictEqual(c.abilities.length, 0);
  ['base', 'passive', 'active'].forEach(m => assert.ok(isFinite(run(c, m).stats.punch.value)));
});
test('Кенос после приведения считается так же', () => {
  ['base', 'passive', 'active'].forEach(m => assert.strictEqual(JSON.stringify(run(M.normalize(clone(KENOS)), m)), JSON.stringify(run(KENOS, m))));
});

/** Хранилище с поддельным IndexedDB: delay — задержка открытия, мс (таймеры ускорены в 20 раз); fail — не открывается. */
function storage(db, ls, o) {
  const quick = (f, ms) => setTimeout(f, (ms || 0) / 20), copy = x => x === undefined ? x : clone(x);
  const conn = { transaction: () => {
    const t = {}; quick(() => t.oncomplete && t.oncomplete(), 1);
    t.objectStore = () => ({ getAll: () => ({ result: Object.keys(db).map(k => copy(db[k])) }), put: c => { db[c.id] = copy(c); }, delete: id => { delete db[id]; } });
    return t;
  } };
  const win = {};
  require('vm').runInNewContext(require('fs').readFileSync(require('path').join(__dirname, '../js/store.js'), 'utf8'), {
    window: win, console: { warn: () => {} }, setTimeout: quick, clearTimeout,
    localStorage: { getItem: k => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = v; }, removeItem: k => { delete ls[k]; } },
    indexedDB: { open: () => { const rq = {}; quick(() => { if (o.fail) { rq.error = new Error('сломано'); rq.onerror(); } else { rq.result = conn; rq.onsuccess(); } }, o.delay || 1); return rq; } }
  });
  return win.RPLocalStore;
}
const LSK = 'rp-card-characters', pause = ms => new Promise(r => setTimeout(r, ms)), ids = l => l.map(c => c.id).sort().join(',');
async function atest(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + e.message); }
}
(async () => {
  section('Хранилище: «не ответило» — не «пусто»');
  await atest('обычная работа: сохранить, прочитать, удалить', async () => {
    const db = {}, ls = {}, s = storage(db, ls, {});
    await s.put({ id: 'a', name: 'A' }); assert.strictEqual(ids(await s.all()), 'a'); assert.strictEqual(s.state(), '');
    await s.remove('a'); assert.strictEqual((await s.all()).length, 0); assert.deepStrictEqual(ls, {});
  });
  await atest('медленный ответ: сайт знает о задержке, созданное за это время переносится, старые персонажи возвращаются', async () => {
    const db = { old: { id: 'old', name: 'Старый' } }, ls = {}, s = storage(db, ls, { delay: 9000 });
    const back = new Promise(r => s.onRecover(r));
    assert.strictEqual((await s.all()).length, 0); assert.strictEqual(s.state(), 'slow');
    await s.put({ id: 'new', name: 'Новый' });
    assert.strictEqual(ids(await back), 'new,old'); assert.strictEqual(s.state(), ''); assert.strictEqual(ids(Object.values(db)), 'new,old'); assert.strictEqual(ls[LSK], undefined);
  });
  await atest('хранилище сломано в одном сеансе: сохранённое появляется при следующем открытии', async () => {
    const db = { old: { id: 'old' } }, ls = {}, s = storage(db, ls, { fail: true });
    assert.strictEqual((await s.all()).length, 0); assert.strictEqual(s.state(), 'error'); await s.put({ id: 'new' });
    assert.strictEqual(ids(await storage(db, ls, {}).all()), 'new,old'); assert.strictEqual(ls[LSK], undefined);
  });
  await atest('один персонаж в обоих хранилищах: новее — под своим id, второй рядом как копия; одинаковые не двоятся', async () => {
    const db = { a: { id: 'a', name: 'Из базы', updatedAt: 5 }, b: { id: 'b', name: 'B', ap: 1 } };
    const ls = { [LSK]: JSON.stringify([{ id: 'a', name: 'Из запасного', updatedAt: 9 }, { ap: 1, name: 'B', id: 'b' }]) };
    const l = await storage(db, ls, {}).all();
    assert.strictEqual(l.length, 3); assert.strictEqual(db.a.name, 'Из запасного');
    assert.ok(l.some(c => c.name === 'Из базы (копия)' && c.id !== 'a'));
  });
  await pause(20);

  console.log('\n' + (failed ? '✗ ПРОВАЛЕНО: ' + failed + ', ' : '') + 'пройдено: ' + passed + ' из ' + (passed + failed));
  process.exit(failed ? 1 : 0);
})();
