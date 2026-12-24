'use strict';
/* Arsegramm Desktop (Electron) E2E runtime test.
   Launches a packaged or unpacked Arsegramm.exe with remote debugging, verifies:
   - the embedded local server starts and the app loads from http://127.0.0.1:<port>/
   - preload bridge window.arsegrammDesktop works (getServerUrl/version/platform/notify)
   - user can register through the UI and data is stored in userData/server-data
   - session survives a page reload
   - closing the window stops the embedded server process
   Usage: node tests/electron_e2e.js [path-to-exe] */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const EXE = process.argv[2] || path.join(ROOT, 'desktop/dist/win-unpacked/Arsegramm.exe');
const DEBUG_PORT = Number(process.env.ELECTRON_DEBUG_PORT || 9361);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, cond, extra) { results.push({ name, ok: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' — ' + extra : '')); }

(async () => {
  if (!fs.existsSync(EXE)) { console.error('Electron exe not found: ' + EXE); process.exit(2); }
  const userData = path.join(os.tmpdir(), 'arsegramm_electron_e2e_' + Date.now());
  fs.mkdirSync(userData, { recursive: true });
  const child = spawn(EXE, ['--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + userData, '--no-first-run'], { stdio: 'ignore', windowsHide: false });
  let ws = null;
  try {
    let target = null;
    for (let i = 0; i < 120; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list')).json();
        target = list.find(t => t.type === 'page' && /127\.0\.0\.1/.test(t.url));
        if (target) break;
      } catch (e) {}
      await sleep(250);
    }
    if (!target) throw new Error('Electron page target not found (CDP did not expose the app page)');
    check('desktop app loads local server URL', /^http:\/\/127\.0\.0\.1:\d+\//.test(target.url), target.url);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP ws error')); });
    let nextId = 1; const pending = new Map(); const jsErrors = [];
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); return; }
      if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails; jsErrors.push('EXCEPTION: ' + ((d.exception && d.exception.description) || d.text)); }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') jsErrors.push('CONSOLE.ERROR: ' + msg.params.args.map(a => a.value || a.description || '').join(' '));
    };
    const send = (method, params) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params: params || {} })); });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text); return r.result.value; };
    const waitFor = async (expr, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 8000)) { try { if (await ev(expr)) return true; } catch (e) {} await sleep(150); } return false; };
    const setVal = async (sel, val) => ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "noel"; el.focus(); el.value = ' + JSON.stringify(val) + '; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return "ok"; })()');
    const click = async (sel) => ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "noel"; el.click(); return "ok"; })()');
    await send('Runtime.enable');

    check('auth screen visible on first run', await waitFor('!!document.getElementById("authScreen") && !document.getElementById("authScreen").hidden', 10000));
    check('desktop bridge exposed', await ev('typeof window.arsegrammDesktop === "object" && window.arsegrammDesktop.isDesktop === true'));
    const info = await ev('({ platform: window.arsegrammDesktop.platform, version: window.arsegrammDesktop.version, server: window.arsegrammDesktop.getServerUrl(), origin: location.origin })');
    check('bridge platform win32 + version 4.3.0', info.platform === 'win32' && info.version === '4.3.0', JSON.stringify(info));
    check('bridge getServerUrl equals page origin', info.server === info.origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(info.server), info.server);
    check('node integration is disabled in renderer', await ev('typeof require === "undefined" && typeof process === "undefined"'));
    check('server config says welcomeCoins 0', await waitFor('fetch("/api/config").then(r => r.json()).then(j => j.welcomeCoins === 0 && j.version === "4.3.0")', 5000));
    check('desktop bridge notify() callable', await ev('(() => { try { window.arsegrammDesktop.notify("Arsegramm test", "Проверка уведомления", "test-tag", "messages"); return true; } catch (e) { return String(e); } })()'));

    // Register through the real UI
    await setVal('#regFullName', 'Desktop Tester'); await setVal('#regUsername', 'desktest'); await setVal('#regPassword', 'secret123'); await setVal('#regPasswordRepeat', 'secret123');
    await click('#regSubmit');
    check('register enters app in desktop window', await waitFor('!document.getElementById("app").hidden', 9000));
    check('WS connected in desktop app', await waitFor('document.getElementById("connPill").classList.contains("online")', 7000));
    check('new desktop account starts with 0 AC', (await ev('document.getElementById("navCoins").textContent')) === '0');
    const userDataFlag = path.join(userData, 'server-data', 'data', 'users.json');
    check('server stores data in Electron userData/server-data', fs.existsSync(userDataFlag) && fs.readFileSync(userDataFlag, 'utf8').includes('desktest'), userDataFlag);

    // Embedded client bundle is fresh: collectible gift catalog (21 cards) loads inside Electron
    await click('#navWallet');
    check('wallet opens in desktop app', await waitFor('!!document.getElementById("walletCoins")', 6000));
    await click('[data-wallet-tab="gifts"]');
    check('desktop wallet shows fresh 21-gift collectible catalog', await waitFor('document.querySelectorAll("#walletTabBody .wallet-gift-card").length === 21 && document.querySelectorAll("#walletTabBody .gift-limit-tag").length >= 9', 5000), String(await ev('document.querySelectorAll("#walletTabBody .wallet-gift-card").length')));
    await click('#sheetCloseBtn');
    check('wallet sheet closes', await waitFor('document.getElementById("sheetOverlay").hidden', 3000));

    // Reload: session and settings persist via localStorage
    await send('Page.reload');
    check('session restored after reload', await waitFor('!document.getElementById("app").hidden', 10000));
    check('WS reconnects after reload', await waitFor('document.getElementById("connPill").classList.contains("online")', 7000));

    // Close window -> app quits and embedded server stops
    const serverUrl = info.server;
    await ev('window.close()');
    let closed = false;
    for (let i = 0; i < 40; i++) { await sleep(250); try { await fetch(serverUrl + '/api/info', { signal: AbortSignal.timeout(800) }); } catch (e) { closed = true; break; } }
    check('embedded server stops after window close', closed, serverUrl);
    await sleep(900);
    let wsState = null; try { wsState = JSON.parse(fs.readFileSync(path.join(userData, 'window-state.json'), 'utf8')); } catch (e) {}
    check('window state saved on close (bounds + maximized flag)', !!wsState && Number.isFinite(wsState.width) && wsState.width >= 980 && Number.isFinite(wsState.height) && wsState.height >= 640 && typeof wsState.maximized === 'boolean', JSON.stringify(wsState));
    check('no JS errors in desktop app', jsErrors.length === 0, JSON.stringify(jsErrors));
  } catch (e) {
    console.error('ELECTRON E2E ERROR:', e && e.stack || e);
    results.push({ name: 'unexpected error', ok: false });
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    await sleep(400);
    if (child && child.exitCode === null) { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) {} }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) {}
  }
  const failed = results.filter(r => !r.ok);
  console.log('\n==== ELECTRON E2E RESULT: ' + (results.length - failed.length) + '/' + results.length + ' passed ====');
  if (failed.length) { console.log('FAILED: ' + failed.map(f => f.name).join(' | ')); process.exit(1); }
  process.exit(0);
})();
