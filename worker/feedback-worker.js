/*
 * feedback-worker.js — Cloudflare Worker: принимает отзыв с сайта и создаёт Issue в GitHub.
 * Токен GitHub живёт только здесь (секрет воркера), в браузер он не попадает.
 * Лимит: 1 отзыв в сутки с одного IP (в KV хранится только хэш IP с солью, сам IP нигде не сохраняется).
 * Настройка по шагам — NOTES.md, раздел «Отзывы игроков».
 *
 * Переменные воркера (Settings → Variables and Secrets):
 *   GITHUB_TOKEN     (секрет) fine-grained токен: только этот репозиторий, Issues: Read and write
 *   GITHUB_REPO      "halibe1/rp-character-card"
 *   ALLOWED_ORIGINS  адреса сайта через запятую, например "https://halibe1.github.io"
 *   IP_SALT          (секрет) любая длинная случайная строка
 *   DAILY_CAP        необязательно: сколько отзывов всего в сутки (по умолчанию 50), защита от флуда через VPN
 * Привязка KV (Settings → Bindings → KV namespace): имя переменной FEEDBACK_KV.
 */

const DAY = 24 * 60 * 60;
const KINDS = { bug: 'Недочёт', idea: 'Идея', other: 'Другое' };
const LIMITS = { textMin: 10, textMax: 2000, name: 60, character: 80, page: 300 };

function corsHeaders(origin, env) {
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const ok = origin && allowed.includes(origin);
  return {
    ok,
    headers: ok ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    } : { 'Vary': 'Origin' }
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, headers) });
}

async function ipKey(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const data = new TextEncoder().encode((env.IP_SALT || '') + '|' + ip);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return 'ip:' + Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Сколько секунд осталось до следующего отзыва (0 — можно отправлять). */
async function waitLeft(key, env) {
  const v = await env.FEEDBACK_KV.get(key);
  if (!v) return 0;
  const left = Math.ceil((Number(v) + DAY * 1000 - Date.now()) / 1000);
  return left > 0 ? left : 0;
}

/** Текст игрока: без управляющих символов, упоминания @ник не пингуют людей. */
function clean(s, max) {
  return String(s == null ? '' : s)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/@(?=[A-Za-z0-9_-])/g, '@​')
    .trim()
    .slice(0, max);
}
function oneLine(s) { return s.replace(/\s+/g, ' ').trim(); }

function issueFrom(fb) {
  const first = oneLine(fb.text).slice(0, 70);
  const title = '[' + KINDS[fb.kind] + '] ' + first + (oneLine(fb.text).length > 70 ? '…' : '');
  const meta = ['**Тип:** ' + KINDS[fb.kind]];
  if (fb.character) meta.push('**Персонаж на экране:** ' + oneLine(fb.character));
  if (fb.name) meta.push('**Подпись:** ' + oneLine(fb.name));
  if (fb.page) meta.push('**Страница:** ' + oneLine(fb.page));
  const quote = fb.text.split('\n').map(l => '> ' + l).join('\n');
  const when = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const body = meta.join('  \n') + '\n\n' + quote + '\n\n<sub>Отправлено с сайта через форму отзывов · ' + when + '</sub>';
  return { title, body, labels: ['отзыв', KINDS[fb.kind].toLowerCase()] };
}

async function createIssue(issue, env) {
  const r = await fetch('https://api.github.com/repos/' + env.GITHUB_REPO + '/issues', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'rp-feedback-worker',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(issue)
  });
  if (!r.ok) throw new Error('GitHub ' + r.status + ': ' + (await r.text()).slice(0, 300));
  return r.json();
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env);

    if (request.method === 'OPTIONS') return new Response(null, { status: cors.ok ? 204 : 403, headers: cors.headers });
    if (!cors.ok) return json({ error: 'Этот адрес сайта не разрешён в ALLOWED_ORIGINS воркера.' }, 403, cors.headers);
    if (!env.FEEDBACK_KV || !env.GITHUB_TOKEN || !env.GITHUB_REPO) return json({ error: 'Воркер не настроен: нет FEEDBACK_KV, GITHUB_TOKEN или GITHUB_REPO.' }, 500, cors.headers);

    const key = await ipKey(request, env);

    // GET — можно ли сейчас отправить (сайт спрашивает при открытии формы)
    if (request.method === 'GET') return json({ retryAfter: await waitLeft(key, env) }, 200, cors.headers);
    if (request.method !== 'POST') return json({ error: 'Метод не поддерживается.' }, 405, cors.headers);

    let raw;
    try { raw = await request.json(); } catch (e) { return json({ error: 'Неверный формат запроса.' }, 400, cors.headers); }
    raw = raw && typeof raw === 'object' ? raw : {};

    // ловушка для ботов: скрытое поле, человек его не видит и не заполняет
    if (raw.website) return json({ ok: true }, 200, cors.headers);

    const fb = {
      kind: KINDS[raw.kind] ? raw.kind : 'other',
      text: clean(raw.text, LIMITS.textMax),
      name: clean(raw.name, LIMITS.name),
      character: clean(raw.character, LIMITS.character),
      page: /^https?:\/\//.test(String(raw.page || '')) ? clean(raw.page, LIMITS.page) : ''
    };
    if (fb.text.length < LIMITS.textMin) return json({ error: 'Слишком короткий отзыв: напиши хотя бы ' + LIMITS.textMin + ' символов.' }, 400, cors.headers);

    const left = await waitLeft(key, env);
    if (left > 0) return json({ error: 'Ты уже отправлял отзыв за последние сутки.', retryAfter: left }, 429, cors.headers);

    const dayKey = 'day:' + new Date().toISOString().slice(0, 10);
    const cap = Number(env.DAILY_CAP) || 50;
    const sentToday = Number(await env.FEEDBACK_KV.get(dayKey)) || 0;
    if (sentToday >= cap) return json({ error: 'Сегодня отзывов уже очень много, попробуй завтра.', retryAfter: DAY }, 429, cors.headers);

    // метку ставим до запроса в GitHub, чтобы двойной клик не создал два Issue; при ошибке снимаем
    await env.FEEDBACK_KV.put(key, String(Date.now()), { expirationTtl: DAY });
    try {
      const issue = await createIssue(issueFrom(fb), env);
      await env.FEEDBACK_KV.put(dayKey, String(sentToday + 1), { expirationTtl: 2 * DAY });
      return json({ ok: true, number: issue.number, retryAfter: DAY }, 200, cors.headers);
    } catch (e) {
      await env.FEEDBACK_KV.delete(key);
      console.error(e);
      return json({ error: 'Не получилось передать отзыв в GitHub. Попробуй позже.' }, 502, cors.headers);
    }
  }
};
