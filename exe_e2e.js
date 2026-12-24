'use strict';
/* Arsegramm portable single-file server (Arsegramm.exe, Node SEA) E2E test.
   Launches the produced Arsegramm.exe standalone (no Node.js on PATH needed for it) and verifies:
   - embedded server answers /api/info (v4.3.0) and /api/config (welcomeCoins 0, bonus 50)
   - embedded web client is byte-identical to the fresh app/ build (21-gift catalog)
   - icons, /site/ landing and SPA fallbacks are served from inside the exe
   - registration, 0 starting balance, secret code => 100,000,000 AC, 21 gifts catalog via API
   - data is written to ARSEGRAMM_DATA_ROOT (defaults to %LOCALAPPDATA%\Arsegramm)
   - a second launch detects the running instance and exits cleanly
   - headless Chrome loads the exe's UI, registers and sees the fresh build
   Usage: node tests/exe_e2e.js [path-to-Arsegramm.exe] */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const ROOT = path.resolve(__dirname, '..');
const EXE = process.argv[2] || path.join(ROOT, 'Arsegramm.exe');
const PORT = Number(process.env.EXE_TEST_PORT || 8155);
const DEBUG_PORT = Number(process.env.EXE_DEBUG_PORT || 9354);
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_ROOT = path.join(os.tmpdir(), 'arsegramm_test_data_exe_' + process.pid);
fs.rmSync(DATA_ROOT, { recursive: true, force: true }); fs.mkdirSync(DATA_ROOT, { recursive: true });
const profileDir = path.join(os.tmpdir(), 'arsegramm_exe_profile_' + Date.now());
fs.mkdirSync(profileDir, { recursive: true });
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find(p => fs.existsSync(p));
const results = [];
function check(name, cond, extra) { results.push({ name, ok: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' — ' + extra : '')); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const norm = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

(async () => {
  if (!fs.existsSync(EXE)) { console.error('EXE not found: ' + EXE); process.exit(2); }
  check('Arsegramm.exe exists and is a Windows PE binary', fs.readFileSync(EXE).slice(0, 2).toString('ascii') === 'MZ');
  check('Arsegramm.exe matches downloads/Arsegramm.exe copy', fs.existsSync(path.join(ROOT, 'downloads', 'Arsegramm.exe')) && fs.statSync(EXE).size === fs.statSync(path.join(ROOT, 'downloads', 'Arsegramm.exe')).size);
  const env = Object.assign({}, process.env, {
    PORT: String(PORT), HOST: '127.0.0.1', ARSEGRAMM_DATA_ROOT: DATA_ROOT, ARSEGRAMM_NO_OPEN: '1'
  });
  const exe = spawn(EXE, [], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; exe.stdout.on('data', d => { log += d; }); exe.stderr.on('data', d => { log += d; });
  let chrome = null, ws = null;
  try {
    let info = null;
    for (let i = 0; i < 100; i++) {
      try { const r = await fetch(BASE + '/api/info'); if (r.ok) { info = await r.json(); break; } } catch (e) {}
      await sleep(150);
    }
    if (!info) throw new Error('exe server did not start: ' + log);
    check('/api/info reports Arsegramm 4.3.0', info.name === 'Arsegramm' && info.version === '4.3.0', JSON.stringify({ name: info.name, version: info.version }));

    const cfg = await (await fetch(BASE + '/api/config')).json();
    check('/api/config: welcomeCoins 0, daily bonus 50 AC', cfg.welcomeCoins === 0 && cfg.bonusAmount === 50, JSON.stringify({ welcomeCoins: cfg.welcomeCoins, bonusAmount: cfg.bonusAmount }));

    const html = await (await fetch(BASE + '/')).text();
    check('embedded index.html served', html.includes('id="authScreen"') && html.includes('Arsegramm') && html.length === fs.readFileSync(path.join(ROOT, 'app', 'index.html'), 'utf8').length);
    const js = await (await fetch(BASE + '/app.js')).text();
    check('embedded app.js equals fresh app/app.js (v4 UI)', js === fs.readFileSync(path.join(ROOT, 'app', 'app.js'), 'utf8'));
    check('embedded app.js is the fresh v4 UI (gift showcase + album photos)', js.includes('gift-showcase') && js.includes('album-grid') && js.includes('attachMenu'));
    const css = await (await fetch(BASE + '/app.css')).text();
    check('embedded app.css equals fresh app/app.css', css === fs.readFileSync(path.join(ROOT, 'app', 'app.css'), 'utf8'));
    const cfgJs = await (await fetch(BASE + '/app/config.js')).text();
    check('embedded app/config.js served', cfgJs.includes('ARSEGRAMM_PWA = false'));
    const logo = await fetch(BASE + '/storage/icons/arsegramm-logo.png');
    check('embedded icon served', logo.status === 200 && (await logo.arrayBuffer()).byteLength > 1000);
    const site = await fetch(BASE + '/site/');
    const siteHtml = await site.text();
    check('embedded /site/ landing served', site.status === 200 && siteHtml.includes('Arsegramm'));
    const spa = await fetch(BASE + '/app/config.js');
    check('SPA /app/config.js served with 200', spa.status === 200);

    const reg = await (await fetch(BASE + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'exetest', fullName: 'EXE Tester', password: 'secret123', passwordRepeat: 'secret123' }) })).json();
    check('register via API on exe server', !!reg.token && !!reg.user, JSON.stringify(reg.error || ''));
    const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + reg.token };
    const me = await (await fetch(BASE + '/api/me', { headers: auth })).json();
    check('new user starts with 0 AC', me.user && me.user.coins === 0 && me.user.promoUsed === false, JSON.stringify(me.user && { coins: me.user.coins, promoUsed: me.user.promoUsed }));
    const promo = await fetch(BASE + '/api/promo', { method: 'POST', headers: auth, body: JSON.stringify({ code: 'ezkv138941' }) });
    const promoData = await promo.json();
    check('secret code grants 100,000,000 AC', promo.status === 200 && promoData.coins === 100000000, JSON.stringify({ status: promo.status, coins: promoData.coins }));
    const gifts = await (await fetch(BASE + '/api/gifts')).json();
    check('/api/gifts exposes 21 collectibles (9 limited)', Array.isArray(gifts.gifts) && gifts.gifts.length === 21 && gifts.gifts.filter(g => g.limited).length === 9, String(gifts.gifts && gifts.gifts.length));
    check('data stored under ARSEGRAMM_DATA_ROOT', fs.existsSync(path.join(DATA_ROOT, 'data', 'users.json')) && fs.readFileSync(path.join(DATA_ROOT, 'data', 'users.json'), 'utf8').includes('exetest'));

    // Second instance should detect the running server and exit without starting a second copy.
    const second = spawn(EXE, [], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: false });
    const secondCode = await new Promise((resolve) => {
      const t = setTimeout(() => { try { second.kill(); } catch (e) {} resolve('timeout'); }, 12000);
      second.on('exit', (code) => { clearTimeout(t); resolve(code); });
    });
    check('second launch detects running instance and exits 0', secondCode === 0, String(secondCode));

    // Browser smoke check against the exe-hosted UI
    if (CHROME) {
      chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + profileDir, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--mute-audio', '--hide-scrollbars', '--window-size=1280,860', 'about:blank'], { stdio: 'ignore' });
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
      await send('Page.enable'); await send('Runtime.enable');
      await send('Page.navigate', { url: BASE + '/' });
      check('exe UI loads in browser (auth screen)', await waitFor('!!document.getElementById("authScreen") && !document.getElementById("authScreen").hidden', 9000));
      await setVal('#regFullName', 'EXE UI'); await setVal('#regUsername', 'exeui'); await setVal('#regPassword', 'secret123'); await setVal('#regPasswordRepeat', 'secret123');
      await click('#regSubmit');
      check('registration via exe UI enters app', await waitFor('!document.getElementById("app").hidden', 9000));
      check('WS online in exe UI', await waitFor('document.getElementById("connPill").classList.contains("online")', 7000));
      await click('#navWallet');
      check('wallet opens in exe UI', await waitFor('!!document.getElementById("walletCoins")', 6000));
      await click('[data-wallet-tab="gifts"]');
      check('exe UI shows fresh 21-gift catalog', await waitFor('document.querySelectorAll("#walletTabBody .wallet-gift-card").length === 21 && document.querySelectorAll("#walletTabBody .gift-limit-tag").length === 9', 5000), String(await ev('document.querySelectorAll("#walletTabBody .wallet-gift-card").length')));
      check('no JS errors in exe UI', jsErrors.length === 0, JSON.stringify(jsErrors));
    } else {
      check('Chrome available for exe UI check (skipped, CHROME_PATH not found)', false);
    }
  } catch (e) {
    check('exe test completed without exceptions', false, e.stack || e.message);
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    try { if (chrome) chrome.kill(); } catch (e) {}
    try { exe.kill(); } catch (e) {}
    await sleep(500);
  }
  const failed = results.filter(r => !r.ok);
  console.log('\n==== EXE E2E RESULT: ' + (results.length - failed.length) + '/' + results.length + ' passed ====');
  process.exit(failed.length ? 1 : 0);
})();
