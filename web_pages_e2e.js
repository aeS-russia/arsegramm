'use strict';
/* Arsegramm static website (github-pages/ PWA build) end-to-end test.
   Verifies the separate site build works when hosted in a repository subfolder
   (like https://USERNAME.github.io/arsegramm/):
   // - serves github-pages/ under /arsegramm/ on a static-only server (no backend logic)
   - opened as http://arsegramm.test/arsegramm/ (Chrome host mapping to 127.0.0.1:80) with no port,
     PWA flag and empty config => needsServer()=true (same branch as GitHub Pages)
   - config.js is empty, so the "Укажите адрес сервера" modal appears on first launch
   - "Проверить" probes the separately running backend (/api/info) across origins
   - saving the address, registering, wallet promo, fresh 21-gift catalog, session survives reload
   - relative manifest/icons/config/sw paths all resolve under /arsegramm/, no 404 static assets, no JS errors */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const ROOT = path.resolve(__dirname, '..');
const SITE_DIR = path.join(ROOT, 'github-pages');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find(p => fs.existsSync(p));
if (!CHROME) { console.error('Chrome/Edge not found. Set CHROME_PATH env variable.'); process.exit(2); }
/* Served on port 80 under a PWA-style domain mapped to 127.0.0.1 (Chrome host-resolver-rules).
   With ARSEGRAMM_PWA=true, empty config and no explicit port, the app must ask for the backend
   address exactly like it does on GitHub Pages, and every asset must resolve under /arsegramm/. */
const API_PORT = Number(process.env.WEB_TEST_API_PORT || 8141);
const STATIC_PORT = Number(process.env.WEB_TEST_STATIC_PORT || 80);
const DEBUG_PORT = Number(process.env.WEB_TEST_DEBUG_PORT || 9353);
const API_BASE = 'http://127.0.0.1:' + API_PORT;
const STATIC_HOST = 'arsegramm.test';
const SITE_URL = 'http://' + STATIC_HOST + (STATIC_PORT === 80 ? '' : ':' + STATIC_PORT) + '/arsegramm/';
const SITE_LOCAL = 'http://127.0.0.1:' + STATIC_PORT + '/arsegramm/';
const DATA_ROOT = path.join(os.tmpdir(), 'arsegramm_test_data_web_' + process.pid);
fs.rmSync(DATA_ROOT, { recursive: true, force: true }); fs.mkdirSync(DATA_ROOT, { recursive: true });
const profileDir = path.join(os.tmpdir(), 'arsegramm_web_profile_' + Date.now());
fs.mkdirSync(profileDir, { recursive: true });
const results = [];
function check(name, cond, extra) { results.push({ name, ok: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' — ' + extra : '')); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const norm = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};
const staticLog = [];
const staticServer = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch (e) { res.writeHead(400); res.end(); return; }
  staticLog.push({ method: req.method, pathname });
  if (!pathname.startsWith('/arsegramm/')) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not under /arsegramm/'); return; }
  let rel = pathname.slice('/arsegramm/'.length);
  if (rel === '' || rel.endsWith('/')) rel += 'index.html';
  const full = path.resolve(SITE_DIR, rel);
  if (!full.startsWith(path.resolve(SITE_DIR) + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('404'); return;
  }
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(full).pipe(res);
});

(async () => {
  const buildConfig = fs.readFileSync(path.join(SITE_DIR, 'app', 'config.js'), 'utf8');
  check('Pages build config.js has empty server URL + PWA flag (no localhost)', /window\.ARSEGRAMM_SERVER_URL\s*=\s*""/.test(buildConfig) && /window\.ARSEGRAMM_PWA\s*=\s*true/.test(buildConfig) && !/localhost|127\.0\.0\.1/.test(buildConfig.replace(/\/\*[\s\S]*?\*\//g, '')));
  check('Pages build app.js matches current app/app.js', fs.readFileSync(path.join(SITE_DIR, 'app.js')).equals(fs.readFileSync(path.join(ROOT, 'app', 'app.js'))));
  check('Pages build app.css matches current app/app.css', fs.readFileSync(path.join(SITE_DIR, 'app.css')).equals(fs.readFileSync(path.join(ROOT, 'app', 'app.css'))));
  const manifest = JSON.parse(fs.readFileSync(path.join(SITE_DIR, 'manifest.json'), 'utf8'));
  check('manifest uses relative scope ./ and relative start_url', manifest.scope === './' && manifest.start_url === './index.html' && manifest.icons.every(i => !i.src.startsWith('/')));
  check('index.html uses relative asset paths only', (() => { const h = fs.readFileSync(path.join(SITE_DIR, 'index.html'), 'utf8'); return /href="app\.css"/.test(h) && /src="app\.js"/.test(h) && /href="manifest\.json"/.test(h) && !/(?:href|src)="\/(?!\/)/.test(h); })());
  const swSrc = fs.readFileSync(path.join(SITE_DIR, 'sw.js'), 'utf8');
  const precacheMatch = swSrc.match(/const PRECACHE = (\[[\s\S]*?\]);/);
  let precache = [];
  try { precache = precacheMatch ? JSON.parse(precacheMatch[1]) : []; } catch (e) {}
  check('service worker precache entries are relative and scope-aware (subfolder safe)', swSrc.includes('self.registration.scope') && precache.length >= 10 && precache.every(p => p.startsWith('./')) && precache.includes('./app/config.js') && swSrc.includes("caches.match('./index.html')"));

  await new Promise((res) => staticServer.listen(STATIC_PORT, '127.0.0.1', res));
  const server = spawn(process.execPath, [path.join(ROOT, 'server/server.js')], { env: Object.assign({}, process.env, { PORT: String(API_PORT), HOST: '127.0.0.1', ARSEGRAMM_DATA_ROOT: DATA_ROOT }), cwd: path.join(ROOT, 'server'), stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = ''; server.stdout.on('data', d => { serverLog += d; }); server.stderr.on('data', d => { serverLog += d; });
  let chrome = null, ws = null;
  try {
    let up = false;
    for (let i = 0; i < 80; i++) { try { const r = await fetch(API_BASE + '/api/info'); if (r.ok) { up = true; break; } } catch (e) {} await sleep(150); }
    if (!up) throw new Error('backend did not start: ' + serverLog);

    // Static files under the repository subfolder
    for (const rel of ['', 'index.html', '404.html', 'app.js', 'app.css', 'app/config.js', 'manifest.json', 'sw.js', 'favicon.ico', 'icons/icon-192.png', 'icons/icon-512.png', 'storage/icons/arsegramm-logo.png']) {
      const r = await fetch(SITE_LOCAL + rel);
      check('static ' + (rel || '(root)') + ' serves 200 under /arsegramm/', r.status === 200, String(r.status));
    }
    const escaped = await fetch('http://127.0.0.1:' + STATIC_PORT + '/app.js');
    check('static server does not expose site at domain root', escaped.status === 404, String(escaped.status));

    chrome = spawn(CHROME, [
      '--headless=new', '--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + profileDir,
      '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
      '--disable-component-update', '--mute-audio', '--hide-scrollbars', '--window-size=1280,860',
      '--no-proxy-server',
      '--host-resolver-rules=MAP ' + STATIC_HOST + ' 127.0.0.1',
      'about:blank'
    ], { stdio: 'ignore' });
    let target = null;
    for (let i = 0; i < 70; i++) { try { const list = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list')).json(); target = list.find(t => t.type === 'page'); if (target) break; } catch (e) {} await sleep(200); }
    if (!target) throw new Error('no Chrome page target');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP WS error')); });
    let nextId = 1; const pending = new Map(); const jsErrors = [];
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); return; }
      if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails; jsErrors.push('EXCEPTION: ' + ((d.exception && d.exception.description) || d.text)); }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') jsErrors.push('CONSOLE.ERROR: ' + msg.params.args.map(a => a.value || a.description || '').join(' '));
    };
    const send = (method, params) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params: params || {} })); });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text); return r.result.value; };
    const waitFor = async (expr, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 7000)) { try { if (await ev(expr)) return true; } catch (e) {} await sleep(120); } return false; };
    const click = async (sel) => ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "noel"; el.click(); return "ok"; })()');
    const setVal = async (sel, val) => ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "noel"; el.focus(); el.value = ' + JSON.stringify(val) + '; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return "ok"; })()');
    const text = async (sel) => norm(await ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); return el ? el.textContent : ""; })()'));

    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.navigate', { url: SITE_URL });
    check('Pages site loads from /arsegramm/ subfolder (no explicit port)', await waitFor('location.pathname === "/arsegramm/" && location.port === "" && !!document.getElementById("authScreen") && !document.getElementById("authScreen").hidden', 9000), await ev('location.href'));
    check('manifest link resolves under /arsegramm/', await ev('(() => { const l = document.querySelector("link[rel=manifest]"); return !!(l && l.href === "' + SITE_URL + 'manifest.json"); })()'), await ev('document.querySelector("link[rel=manifest]") && document.querySelector("link[rel=manifest]").href'));
    check('server address modal opens on first launch (empty config, PWA static host)', await waitFor('!!document.getElementById("serverUrlInput") && !!document.getElementById("serverSaveBtn") && document.getElementById("modalOverlay") && !document.getElementById("modalOverlay").hidden', 6000));
    check('auth screen hints that server address is required', (await text('#authServerLabel')).includes('не указан') || (await ev('document.getElementById("authNotice") ? document.getElementById("authNotice").textContent : ""')).includes('сервер'), await text('#authServerLabel'));

    // Probe backend through the modal button (cross-origin fetch github.io -> 127.0.0.1 backend)
    await setVal('#serverUrlInput', API_BASE);
    await click('#serverProbeBtn');
    check('"Проверить" finds Arsegramm backend (v4.3.0)', await waitFor('document.getElementById("serverProbeResult").textContent.includes("Сервер Arsegramm найден") && document.getElementById("serverProbeResult").textContent.includes("4.3.0")', 6000), await text('#serverProbeResult'));
    await click('#serverSaveBtn');
    check('server address saved & modal closed', await waitFor('document.getElementById("modalOverlay").hidden && localStorage.getItem("arsegramm_server") === "' + API_BASE + '"', 4000), await ev('localStorage.getItem("arsegramm_server")'));
    check('auth screen shows saved server address', await waitFor('document.getElementById("authServerLabel").textContent.includes("127.0.0.1:' + API_PORT + '")', 3000), await text('#authServerLabel'));

    // Register through UI
    await setVal('#regFullName', 'Pages Tester'); await setVal('#regUsername', 'pagestest'); await setVal('#regPassword', 'secret123'); await setVal('#regPasswordRepeat', 'secret123');
    await click('#regSubmit');
    check('registration on Pages site enters app', await waitFor('!document.getElementById("app").hidden', 9000));
    check('WS connects to saved backend', await waitFor('document.getElementById("connPill").classList.contains("online")', 7000));
    check('new account starts with 0 AC', (await text('#navCoins')) === '0', await text('#navCoins'));

    // Wallet + promo + fresh v4 UI content inside the Pages build
    await click('#navWallet');
    check('wallet opens in Pages build', await waitFor('!!document.getElementById("walletCoins")', 6000));
    await setVal('#promoInput', 'ezkv138941'); await click('#promoBtn');
    check('special code grants 100,000,000 AC', await waitFor('document.getElementById("navCoins").textContent.replace(/\\s+/g, " ").trim() === "100 000 000"', 7000), await text('#navCoins'));
    await click('[data-wallet-tab="gifts"]');
    check('collectible catalog shows 21 gifts (fresh v4 client)', await waitFor('document.querySelectorAll("#walletTabBody .wallet-gift-card").length === 21', 4000), String(await ev('document.querySelectorAll("#walletTabBody .wallet-gift-card").length')));
    await click('#sheetCloseBtn');
    check('wallet sheet closes', await waitFor('document.getElementById("sheetOverlay").hidden', 3000));

    // Reload: server address + session persist in localStorage on the static origin
    await send('Page.reload', { ignoreCache: false });
    check('after reload app restores session without asking for server', await waitFor('!document.getElementById("app").hidden && document.getElementById("authScreen").hidden && !document.getElementById("serverUrlInput")', 9000));
    check('WS reconnects after reload', await waitFor('document.getElementById("connPill").classList.contains("online")', 7000));
    check('balance persists after reload', (await text('#navCoins')) === '100 000 000', await text('#navCoins'));

    check('no JS errors on Pages site', jsErrors.length === 0, JSON.stringify(jsErrors));
    const missing = staticLog.filter(r => r.method === 'GET').filter(r => r.pathname.startsWith('/arsegramm/'));
    const bad = [];
    for (const r of new Set(missing.map(x => x.pathname))) {
      const resp = await fetch('http://127.0.0.1:' + STATIC_PORT + r).catch(() => null);
      if (!resp || resp.status !== 200) bad.push(r + ' -> ' + (resp ? resp.status : 'ERR'));
    }
    check('every /arsegramm/ resource requested by browser exists (no 404)', bad.length === 0, JSON.stringify(bad));
    check('backend received cross-origin API use from Pages origin', fs.existsSync(path.join(DATA_ROOT, 'data', 'users.json')) && fs.readFileSync(path.join(DATA_ROOT, 'data', 'users.json'), 'utf8').includes('pagestest'));
  } catch (e) {
    check('web test completed without exceptions', false, e.stack || e.message);
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    try { if (chrome) chrome.kill(); } catch (e) {}
    try { server.kill(); } catch (e) {}
    try { staticServer.close(); } catch (e) {}
    await sleep(400);
  }
  const failed = results.filter(r => !r.ok);
  console.log('\n==== WEB PAGES E2E RESULT: ' + (results.length - failed.length) + '/' + results.length + ' passed ====');
  process.exit(failed.length ? 1 : 0);
})();
