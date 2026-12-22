/*
 * store.js — хранилище персонажей в браузере (IndexedDB, запасной вариант — localStorage).
 *
 * IndexedDB может отвечать медленно (тяжёлые арты, слабый телефон, другая вкладка). «Не ответил» — это НЕ «пусто»:
 * сайт временно работает с запасным хранилищем, state() сообщает об этом, а когда IndexedDB отвечает,
 * сохранённое в запасном переносится в основное, и вызывается onRecover.
 */
(function () {
  'use strict';

  var LocalStore = (function () {
    var LS = 'rp-card-characters', READ_MS = 4000, WRITE_MS = 10000;
    var mem = null, mode = 'idb', problem = '', dbp = null, listeners = [], mine = {};   // mine — id, которые сохраняли в этой вкладке, пока IndexedDB молчал

    function open() {
      if (dbp) return dbp;
      var p = dbp = new Promise(function (res, rej) {
        var rq = indexedDB.open('rp-card', 1);
        rq.onupgradeneeded = function () { rq.result.createObjectStore('characters', { keyPath: 'id' }); };
        rq.onsuccess = function () {
          var db = rq.result, drop = function () { if (dbp === p) dbp = null; };
          db.onclose = drop;                                            // браузер сам закрыл базу — откроем заново
          db.onversionchange = function () { db.close(); drop(); };
          res(db);
        };
        rq.onerror = function () { rej(rq.error); };
      });
      p.catch(function () { if (dbp === p) dbp = null; });
      return p;
    }
    /** Одна транзакция без ограничения времени. fn(store) может вернуть запрос — его результат и будет ответом. */
    function tx(kind, fn, again) {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          var t = db.transaction('characters', kind), rq = fn(t.objectStore('characters'));
          t.oncomplete = function () { res(rq ? rq.result : undefined); };
          t.onerror = t.onabort = function () { rej(t.error || new Error('IndexedDB: запись прервана')); };
        });
      }).catch(function (e) {
        if (again || !e || e.name !== 'InvalidStateError') throw e;     // соединение закрылось между делом: одна повторная попытка
        dbp = null; return tx(kind, fn, true);
      });
    }
    /** Ждём не дольше ms; по истечении — ошибка с пометкой slow, сама операция продолжается. */
    function within(p, ms) {
      return new Promise(function (res, rej) {
        var h = setTimeout(function () { var e = new Error('IndexedDB не отвечает'); e.slow = true; rej(e); }, ms);
        p.then(function (v) { clearTimeout(h); res(v); }, function (e) { clearTimeout(h); rej(e); });
      });
    }

    function lsRead() { try { var l = JSON.parse(localStorage.getItem(LS) || '[]'); return Array.isArray(l) ? l.filter(function (c) { return c && c.id; }) : []; } catch (e) { return mem || []; } }
    function lsWrite(list) {
      try { if (list.length) localStorage.setItem(LS, JSON.stringify(list)); else localStorage.removeItem(LS); mem = list; }
      catch (e) { throw new Error('в браузере закончилось место (арты занимают много). Сделай экспорт и удали лишних персонажей'); }
    }
    function lsPut(ch) { lsWrite(lsRead().filter(function (c) { return c.id !== ch.id; }).concat([ch])); }

    /** Убрать из запасного (персонаж уже сохранён или удалён в основном). */
    function lsDrop(id) { var l = lsRead(); if (l.some(function (c) { return c.id === id; })) try { lsWrite(l.filter(function (c) { return c.id !== id; })); } catch (e) { /* список только уменьшается */ } }

    /** Содержимое персонажа для сравнения: порядок ключей и служебные даты не важны. */
    function same(a, b) {
      function canon(v) {
        if (Array.isArray(v)) return v.map(canon);
        if (!v || typeof v !== 'object') return v;
        var o = {}; Object.keys(v).sort().forEach(function (k) { if (v[k] !== undefined) o[k] = canon(v[k]); }); return o;
      }
      var strip = function (c) { return JSON.stringify(canon(Object.assign({}, c, { updatedAt: 0, createdAt: 0 }))); };
      return strip(a) === strip(b);
    }
    /**
     * Перенос из запасного хранилища в основное. Ничего не затираем: если персонаж есть в обоих и отличается,
     * более новый остаётся под своим id, второй сохраняется рядом как «… (копия)».
     */
    function merge(list) {
      var extra = lsRead();
      if (!extra.length) return Promise.resolve(list);
      var byId = {}, puts = [];
      list.forEach(function (c) { byId[c.id] = c; });
      function copy(c) { return Object.assign({}, c, { id: c.id + '-copy-' + Math.random().toString(36).slice(2, 6), name: (c.name || 'Без имени') + ' (копия)' }); }
      extra.forEach(function (c) {
        var old = byId[c.id];
        if (!old || mine[c.id]) { puts.push(c); return; }
        if (same(old, c)) return;
        if ((c.updatedAt || 0) > (old.updatedAt || 0)) puts.push(c, copy(old)); else puts.push(copy(c));
      });
      var done = puts.length ? tx('readwrite', function (s) { puts.forEach(function (c) { s.put(c); }); }) : Promise.resolve();
      return done.then(function () {
        var moved = extra.map(function (c) { return JSON.stringify(c); });
        try { lsWrite(lsRead().filter(function (c) { return moved.indexOf(JSON.stringify(c)) === -1; })); } catch (e) { /* список только уменьшается */ }
        mine = {};
        puts.forEach(function (c) { byId[c.id] = c; });
        return Object.keys(byId).map(function (k) { return byId[k]; });
      }).catch(function (e) {
        // перенести не вышло (например, нет места): показываем оба набора, запасное не трогаем
        console.warn('Не удалось перенести персонажей из запасного хранилища', e);
        puts.forEach(function (c) { byId[c.id] = c; });
        return Object.keys(byId).map(function (k) { return byId[k]; });
      });
    }
    function readAll() { return tx('readonly', function (s) { return s.getAll(); }).then(merge); }

    /** Переход на запасное хранилище. pending — незаконченная операция: когда она завершится, возвращаемся. */
    function fallback(e, pending) {
      console.warn('IndexedDB недоступен, пока используем localStorage', e);
      mode = 'ls'; problem = e && e.slow ? 'slow' : 'error';
      if (!pending || !e || !e.slow) return;
      pending.then(readAll).then(function (list) {
        mode = 'idb'; problem = '';
        listeners.forEach(function (f) { f(list); });
      }).catch(function (er) { problem = 'error'; console.warn('IndexedDB так и не ответил', er); });
    }
    return {
      /** '' — всё в порядке; 'slow' — основное хранилище ещё не ответило; 'error' — не открылось. */
      state: function () { return problem; },
      /** f(list) — основное хранилище ответило после задержки, list — полный список персонажей. */
      onRecover: function (f) { listeners.push(f); },
      all: function () {
        if (mode === 'ls') return Promise.resolve(lsRead());
        var p = readAll();
        return within(p, READ_MS).catch(function (e) { fallback(e, p); return lsRead(); });
      },
      put: function (ch) {
        if (mode === 'ls') {
          try { lsPut(ch); mine[ch.id] = true; } catch (e) { return Promise.reject(e); }
          return Promise.resolve();
        }
        var p = tx('readwrite', function (s) { s.put(ch); });
        return within(p, WRITE_MS).then(function () { lsDrop(ch.id); }, function (e) {
          try { lsPut(ch); } catch (e2) { if (e.slow) return p; throw e2; }   // в запасное не влезло: ждём основное, пока оно не ответит
          mine[ch.id] = true;
          fallback(e, p);
        });
      },
      remove: function (id) {
        if (mode === 'ls') {
          delete mine[id]; lsDrop(id);
          return Promise.resolve();
        }
        return within(tx('readwrite', function (s) { s.delete(id); }), WRITE_MS).then(function () { lsDrop(id); });
      }
    };
  })();


  window.RPLocalStore = LocalStore;
})();
