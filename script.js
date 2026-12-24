/* =========================================================
   Arsegramm — официальный сайт (интерактив)
   ========================================================= */
(function () {
  'use strict';

  var STORAGE_KEY = 'arsegramm_site_server';

  /* ---------- Header scroll state ---------- */
  var header = document.querySelector('.site-header');
  function onScroll() {
    if (header) header.classList.toggle('scrolled', window.scrollY > 8);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ---------- Mobile navigation ---------- */
  var navToggle = document.getElementById('navToggle');
  var mainNav = document.getElementById('mainNav');
  function closeNav() {
    if (!mainNav || !navToggle) return;
    mainNav.classList.remove('open');
    navToggle.setAttribute('aria-expanded', 'false');
    navToggle.setAttribute('aria-label', 'Открыть меню');
  }
  function openNav() {
    if (!mainNav || !navToggle) return;
    mainNav.classList.add('open');
    navToggle.setAttribute('aria-expanded', 'true');
    navToggle.setAttribute('aria-label', 'Закрыть меню');
  }
  if (navToggle && mainNav) {
    navToggle.addEventListener('click', function () {
      if (mainNav.classList.contains('open')) closeNav(); else openNav();
    });
    mainNav.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', closeNav);
    });
    document.addEventListener('click', function (e) {
      if (!mainNav.classList.contains('open')) return;
      if (mainNav.contains(e.target) || navToggle.contains(e.target)) return;
      closeNav();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeNav();
    });
    window.addEventListener('resize', function () {
      if (window.innerWidth > 960) closeNav();
    });
  }

  /* ---------- Reveal on scroll ---------- */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll('.reveal'));
  if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    var revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -36px 0px' });
    revealEls.forEach(function (el) { revealObserver.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add('in'); });
  }

  /* ---------- Animated counters ---------- */
  var counters = Array.prototype.slice.call(document.querySelectorAll('[data-count]'));
  var countersDone = false;
  function runCounters() {
    if (countersDone) return;
    countersDone = true;
    counters.forEach(function (el) {
      var target = parseInt(el.getAttribute('data-count'), 10) || 0;
      var start = null;
      var dur = 900;
      function step(ts) {
        if (!start) start = ts;
        var p = Math.min(1, (ts - start) / dur);
        var eased = 1 - Math.pow(1 - p, 3);
        el.textContent = String(Math.round(target * eased));
        if (p < 1) requestAnimationFrame(step); else el.textContent = String(target);
      }
      if (window.requestAnimationFrame && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        requestAnimationFrame(step);
      } else {
        el.textContent = String(target);
      }
    });
  }
  if (counters.length) {
    if ('IntersectionObserver' in window) {
      var cObs = new IntersectionObserver(function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; })) {
          runCounters();
          cObs.disconnect();
        }
      }, { threshold: 0.3 });
      var statsEl = document.querySelector('.hero-stats');
      if (statsEl) cObs.observe(statsEl); else runCounters();
    } else {
      runCounters();
    }
  }

  /* ---------- Active section in navigation ---------- */
  var navLinks = Array.prototype.slice.call(document.querySelectorAll('.main-nav a[href^="#"]'));
  if ('IntersectionObserver' in window && navLinks.length) {
    var linkMap = {};
    navLinks.forEach(function (a) { linkMap[a.getAttribute('href').slice(1)] = a; });
    var secObs = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        var link = linkMap[entry.target.id];
        if (!link) return;
        if (entry.isIntersecting) {
          navLinks.forEach(function (a) { a.classList.remove('active'); });
          link.classList.add('active');
        }
      });
    }, { rootMargin: '-45% 0px -50% 0px', threshold: 0 });
    Object.keys(linkMap).forEach(function (id) {
      var sec = document.getElementById(id);
      if (sec) secObs.observe(sec);
    });
  }

  /* ---------- FAQ: only one item open at a time ---------- */
  var faqItems = Array.prototype.slice.call(document.querySelectorAll('.faq-item'));
  faqItems.forEach(function (item) {
    item.addEventListener('toggle', function () {
      if (!item.open) return;
      faqItems.forEach(function (other) {
        if (other !== item && other.open) other.open = false;
      });
    });
  });

  /* ---------- Server address resolution ---------- */
  var serverBar = document.getElementById('serverBar');
  var serverLabel = document.getElementById('siteServerLabel');
  var serverHint = document.getElementById('serverHint');
  var serverInput = document.getElementById('siteServerInput');
  var serverForm = document.getElementById('serverForm');
  var serverDot = document.getElementById('serverStatusDot');

  var serverState = { base: null, connected: false, source: 'none' };

  function normalizeServer(raw) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s || /\s/.test(s)) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      if (!/^https?:\/\//i.test(s)) return null;
    } else {
      s = 'http://' + s;
    }
    try {
      var u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (!u.hostname) return null;
      var path = u.pathname.replace(/\/+$/, '');
      return u.protocol + '//' + u.host + path;
    } catch (e) {
      return null;
    }
  }

  function sameOriginInfo() {
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return Promise.resolve(null);
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; resolve(null); } }, 2600);
      try {
        fetch(location.origin + '/api/info', { headers: { Accept: 'application/json' } })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (j) {
            if (done) return;
            done = true; clearTimeout(timer);
            resolve(j && j.name === 'Arsegramm' ? j : null);
          })
          .catch(function () {
            if (done) return;
            done = true; clearTimeout(timer);
            resolve(null);
          });
      } catch (e) {
        if (!done) { done = true; clearTimeout(timer); resolve(null); }
      }
    });
  }

  function pingServer(base) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; resolve({ ok: false, reason: 'timeout' }); } }, 3200);
      try {
        fetch(base + '/api/info', { headers: { Accept: 'application/json' } })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, json: j }; }); })
          .then(function (res) {
            if (done) return;
            done = true; clearTimeout(timer);
            var isArse = !!(res.ok && res.json && res.json.name === 'Arsegramm');
            resolve({ ok: isArse, status: res.status });
          })
          .catch(function () {
            if (done) return;
            done = true; clearTimeout(timer);
            resolve({ ok: false, reason: 'network' });
          });
      } catch (e) {
        if (!done) { done = true; clearTimeout(timer); resolve({ ok: false, reason: 'network' }); }
      }
    });
  }

  function linkFor(base, suffix) {
    if (!serverState.connected) return '#download';
    return (base || '') + suffix;
  }

  function updateLinks() {
    var appHref = serverState.connected ? (serverState.base ? serverState.base + '/' : '/') : '#download';
    var exeHref = linkFor(serverState.base, '/downloads/Arsegramm.exe');
    var setupHref = linkFor(serverState.base, '/downloads/Arsegramm-Setup.exe');
    var apkHref = linkFor(serverState.base, '/downloads/Arsegramm.apk');
    document.querySelectorAll('[data-app-link]').forEach(function (a) {
      a.setAttribute('href', appHref);
      if (serverState.connected) a.removeAttribute('title'); else a.setAttribute('title', 'Сначала укажите адрес сервера Arsegramm');
    });
    document.querySelectorAll('[data-exe-link]').forEach(function (a) {
      a.setAttribute('href', exeHref);
      if (serverState.connected) a.removeAttribute('title'); else a.setAttribute('title', 'Сначала укажите адрес сервера Arsegramm');
    });
    document.querySelectorAll('[data-setup-link]').forEach(function (a) {
      a.setAttribute('href', setupHref);
      if (serverState.connected) a.removeAttribute('title'); else a.setAttribute('title', 'Сначала укажите адрес сервера Arsegramm');
    });
    document.querySelectorAll('[data-apk-link]').forEach(function (a) {
      a.setAttribute('href', apkHref);
      if (serverState.connected) a.removeAttribute('title'); else a.setAttribute('title', 'Сначала укажите адрес сервера Arsegramm');
    });
  }

  function renderServerUI(extra) {
    if (!serverBar) return;
    serverBar.classList.toggle('connected', !!serverState.connected);
    serverBar.classList.toggle('disconnected', !serverState.connected);
    if (serverState.connected) {
      var label = serverState.base || (location.protocol + '//' + location.host);
      serverLabel.textContent = label;
      if (serverInput && document.activeElement !== serverInput) {
        serverInput.value = serverState.base || '';
        serverInput.placeholder = location.origin;
      }
      var hint;
      if (extra) hint = extra;
      else if (serverState.source === 'auto') hint = 'Сайт обслуживается сервером Arsegramm — кнопки ведут прямо к приложению и загрузкам.';
      else hint = 'Кнопки «Открыть в браузере», «Скачать Arsegramm для Windows», «Скачать Arsegramm.exe» и «Скачать Arsegramm.apk» ведут на указанный сервер.';
      serverHint.textContent = hint;
    } else {
      serverLabel.textContent = 'не подключён';
      if (serverInput) serverInput.value = '';
      serverHint.textContent = extra || 'Сайт открыт отдельно от сервера. Укажите адрес сервера Arsegramm (например, https://ваш-сервер.onrender.com), чтобы включить кнопки запуска и загрузок.';
    }
    updateLinks();
  }

  function setServer(base, source, extraHint) {
    serverState = { base: base || '', connected: true, source: source || 'stored' };
    renderServerUI(extraHint);
  }

  function setDisconnected(extraHint) {
    serverState = { base: null, connected: false, source: 'none' };
    renderServerUI(extraHint);
  }

  function resolveServer() {
    var params = new URLSearchParams(location.search);
    var q = normalizeServer(params.get('server'));
    if (q) {
      try { localStorage.setItem(STORAGE_KEY, q); } catch (e) {}
      setServer(q, 'query');
      pingServer(q).then(function (r) {
        if (!r.ok) renderServerUI('Адрес из параметра ссылки сохранён, но сервер Arsegramm не ответил. Проверьте, что он запущен и доступен.');
      });
      return;
    }

    var stored = null;
    try { stored = normalizeServer(localStorage.getItem(STORAGE_KEY) || ''); } catch (e) {}
    if (stored) {
      setServer(stored, 'stored');
      pingServer(stored).then(function (r) {
        if (!r.ok) renderServerUI('Адрес сохранён, но сервер Arsegramm сейчас не отвечает. Проверьте, что он запущен и доступен.');
        else renderServerUI();
      });
      return;
    }

    var configured = normalizeServer(window.ARSEGRAMM_SERVER_URL || '');
    if (configured) {
      setServer(configured, 'config');
      pingServer(configured).then(function (r) {
        if (!r.ok) renderServerUI('Адрес из config.js указан, но сервер Arsegramm сейчас не отвечает. Проверьте, что он запущен и доступен.');
      });
      return;
    }

    // Auto-detect: the site is served by an Arsegramm server itself.
    sameOriginInfo().then(function (info) {
      if (info) {
        setServer('', 'auto');
      } else {
        var hint = (location.protocol === 'file:')
          ? 'Файл открыт локально. Укажите адрес сервера Arsegramm в поле выше или в config.js — кнопки запуска и загрузок станут активными.'
          : 'Сервер Arsegramm не обнаружен. Укажите его адрес в поле выше или в файле config.js — кнопки запуска и загрузок станут активными.';
        setDisconnected(hint);
      }
    });
  }

  if (serverForm) {
    serverForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var raw = serverInput ? serverInput.value : '';
      var base = normalizeServer(raw);
      if (!base) {
        if (serverInput) {
          serverInput.focus();
          serverInput.classList.add('input-error');
          setTimeout(function () { serverInput.classList.remove('input-error'); }, 1400);
        }
        serverHint.textContent = 'Некорректный адрес. Пример: https://arsegramm.example.com или http://192.168.1.10:8080';
        return;
      }
      try { localStorage.setItem(STORAGE_KEY, base); } catch (e) {}
      setServer(base, 'stored', 'Проверяем соединение с сервером…');
      pingServer(base).then(function (r) {
        if (r.ok) renderServerUI('Сервер сохранён и отвечает. Кнопки запуска и загрузок настроены на ' + (base) + '.');
        else renderServerUI('Адрес сохранён, но сервер Arsegramm не ответил. Проверьте, что он запущен и доступен по этому адресу.');
      });
    });
  }

  resolveServer();

  /* ---------- Support form ---------- */
  var supportForm = document.getElementById('supportForm');
  var supportStatus = document.getElementById('supportStatus');
  var supportSubmit = document.getElementById('supportSubmit');

  function setSupportStatus(text, cls) {
    if (!supportStatus) return;
    supportStatus.textContent = text;
    supportStatus.className = 'form-status' + (cls ? ' ' + cls : '');
  }

  if (supportForm) {
    supportForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = (document.getElementById('supName') || {}).value || '';
      var contact = (document.getElementById('supContact') || {}).value || '';
      var message = (document.getElementById('supMessage') || {}).value || '';
      if (message.trim().length < 5) {
        setSupportStatus('Опишите вопрос подробнее — минимум 5 символов.', 'err');
        var msgEl = document.getElementById('supMessage');
        if (msgEl) msgEl.focus();
        return;
      }
      if (!serverState.connected) {
        setSupportStatus('Сервер Arsegramm не подключён. Укажите адрес сервера в блоке «Скачать» выше — после этого форма заработает.', 'err');
        return;
      }
      var base = serverState.base || '';
      if (supportSubmit) { supportSubmit.disabled = true; supportSubmit.textContent = 'Отправляем…'; }
      setSupportStatus('');
      fetch(base + '/api/support', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), contact: contact.trim(), message: message.trim() })
      })
        .then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, json: j }; });
        })
        .then(function (res) {
          if (res.ok && res.json && res.json.ok) {
            setSupportStatus('Спасибо! Обращение отправлено — мы ответим по указанному контакту.', 'ok');
            supportForm.reset();
          } else {
            setSupportStatus((res.json && res.json.error) || 'Не удалось отправить обращение. Попробуйте ещё раз чуть позже.', 'err');
          }
        })
        .catch(function () {
          setSupportStatus('Сервер недоступен. Проверьте соединение и адрес сервера Arsegramm.', 'err');
        })
        .finally(function () {
          if (supportSubmit) { supportSubmit.disabled = false; supportSubmit.textContent = 'Отправить обращение'; }
        });
    });
  }
})();
