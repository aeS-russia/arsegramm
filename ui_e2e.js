'use strict';
/* Arsegramm v4 UI end-to-end test: headless Chrome + CDP, starts its own server. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const ROOT = path.resolve(__dirname, '..');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find(p => fs.existsSync(p));
if (!CHROME) { console.error('Chrome/Edge not found. Set CHROME_PATH env variable.'); process.exit(2); }
const PORT = Number(process.env.UI_TEST_PORT || 8132);
const DEBUG_PORT = Number(process.env.UI_DEBUG_PORT || 9352);
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_ROOT = path.join(os.tmpdir(), 'arsegramm_test_data_ui_v4_' + process.pid);
const SHOTS = process.env.UI_SHOTS_DIR || path.join(os.tmpdir(), 'arsegramm_ui_v4_shots');
fs.rmSync(DATA_ROOT, { recursive: true, force: true }); fs.mkdirSync(DATA_ROOT, { recursive: true });
fs.rmSync(SHOTS, { recursive: true, force: true }); fs.mkdirSync(SHOTS, { recursive: true });
const profileDir = path.join(os.tmpdir(), 'arsegramm_ui_v4_profile_' + Date.now());
fs.mkdirSync(profileDir, { recursive: true });
const results = [];
function check(name, cond, extra) { results.push({ name, ok: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' — ' + extra : '')); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const norm = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
async function waitNode(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < (ms || 6000)) { try { if (fn()) return true; } catch (e) {} await sleep(120); } return false; }

/* Real PNG fixtures for upload tests (minimal encoder, no external deps). */
const FIXTURES = path.join(os.tmpdir(), 'arsegramm_ui_v4_fixtures_' + process.pid);
fs.mkdirSync(FIXTURES, { recursive: true });
const CRC_TABLE = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function makePng(name, w, h, rgb) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2];
    }
  }
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
  const file = path.join(FIXTURES, name);
  fs.writeFileSync(file, png);
  return file;
}
const FX1 = makePng('photo_one.png', 320, 240, [230, 90, 110]);
const FX2 = makePng('photo_two.png', 400, 300, [70, 140, 230]);
const FX3 = makePng('photo_three.png', 360, 360, [90, 190, 130]);
const FX_DOC = path.join(FIXTURES, 'note.txt');
fs.writeFileSync(FX_DOC, 'Привет, это текстовый документ для проверки вложений.', 'utf8');
const FX1_B64 = fs.readFileSync(FX1).toString('base64');
const FX2_B64 = fs.readFileSync(FX2).toString('base64');
async function apiJson(p, opts) { const res = await fetch(BASE + p, opts); let data = null; try { data = await res.json(); } catch (e) {} return { status: res.status, data }; }
async function apiRegister(username, fullName, password, extra) {
  const r = await apiJson('/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ username, fullName, password, passwordRepeat: password }, extra || {})) });
  if (r.status !== 200) throw new Error('register ' + username + ' failed: ' + JSON.stringify(r));
  return r.data;
}
(async () => {
  const server = spawn(process.execPath, [path.join(ROOT, 'server/server.js')], { env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1', ARSEGRAMM_DATA_ROOT: DATA_ROOT }), cwd: path.join(ROOT, 'server'), stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = ''; server.stdout.on('data', d => { serverLog += d; }); server.stderr.on('data', d => { serverLog += d; });
  let chrome = null, ws = null, friendWs = null;
  try {
    let up = false;
    for (let i = 0; i < 80; i++) { try { const r = await fetch(BASE + '/api/info'); if (r.ok) { up = true; break; } } catch (e) {} await sleep(150); }
    if (!up) throw new Error('server did not start: ' + serverLog);
    const friend = await apiRegister('friend1', 'Friend One', 'secret456', { description: 'Тестовый друг', tags: ['#Друзья', 'Кофе'] });
    const owner = await apiRegister('ezovsk1y', 'Owner', 'ownerpass123');
    const friendToken = friend.token;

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
    const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); };
    // Sets real files on an <input type=file> through CDP and fires `change` if Chrome did not already dispatch it.
    const setFiles = async (selector, files) => {
      const doc = await send('DOM.getDocument', { depth: 1 });
      const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
      if (!q || !q.nodeId) throw new Error('file input not found: ' + selector);
      await send('DOM.setFileInputFiles', { files, nodeId: q.nodeId });
      await sleep(180);
      await ev('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); if (el && el.files && el.files.length) el.dispatchEvent(new Event("change", { bubbles: true })); })()');
    };
    const click = async (sel) => ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "noel"; el.click(); return "ok"; })()');
    const setVal = async (sel, val) => ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "noel"; el.focus(); el.value = ' + JSON.stringify(val) + '; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return "ok"; })()');
    const text = async (sel) => norm(await ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); return el ? el.textContent : ""; })()'));
    const toastText = async () => text('#toastBox');
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.navigate', { url: BASE + '/' });
    await waitFor('!!document.getElementById("authScreen") && !document.getElementById("authScreen").hidden', 8000);
    check('auth screen visible on load', true);

    /* ---- Register via UI ---- */
    await setVal('#regFullName', 'UI Tester'); await setVal('#regUsername', 'uitest'); await setVal('#regPassword', 'secret123'); await setVal('#regPasswordRepeat', 'secret123'); await setVal('#regDescription', 'Привет из UI-теста'); await setVal('#regTags', 'Музыка, Кофе');
    await click('#regSubmit');
    check('register enters app', await waitFor('!document.getElementById("app").hidden', 8000));
    check('WS connected', await waitFor('document.getElementById("connPill").classList.contains("online")', 6000));
    check('new user starts with 0 AC', (await text('#navCoins')) === '0', await text('#navCoins'));
    check('profile name shown', (await text('#meName')) === 'UI Tester', await text('#meName'));
    check('admin button hidden for user', await ev('document.getElementById("navAdmin").hidden'));
    const token = await ev('localStorage.getItem("arsegramm_token")');
    check('token saved', !!token);
    const meWithTags = await apiJson('/api/me', { headers: { Authorization: 'Bearer ' + token } });
    check('registration tags saved normalized', meWithTags.status === 200 && (meWithTags.data.user.tags || []).join(',') === 'музыка,кофе', meWithTags.data && meWithTags.data.user && meWithTags.data.user.tags);

    /* ---- Wallet + promo ---- */
    await click('#navWallet');
    check('wallet sheet opens', await waitFor('!!document.getElementById("walletCoins")', 6000));
    check('wallet balance 0', norm(await text('#walletCoins')).startsWith('0'), await text('#walletCoins'));
    await setVal('#promoInput', 'wrong-code'); await click('#promoBtn');
    check('wrong promo code rejected', await waitFor('document.getElementById("toastBox").textContent.includes("Неверный спецкод")', 4000));
    await setVal('#promoInput', 'ezkv138941'); await click('#promoBtn');
    check('correct promo credits 100,000,000', await waitFor('!!document.getElementById("walletCoins") && document.getElementById("navCoins").textContent.includes("100")', 6000) && norm(await text('#walletCoins')).includes('100 000 000'), norm(await text('#walletCoins')));
    check('promo input hidden after use', await ev('!document.getElementById("promoInput")'));
    check('navCoins updated', norm(await text('#navCoins')) === '100 000 000', await text('#navCoins'));
    check('wallet shows Arse Premium plans 3000 / 10000 / 20000', await waitFor('Array.from(document.querySelectorAll("[data-premium-plan]")).map(b => b.dataset.premiumPlan).join(",") === "month,half,year,two_years,forever"', 5000) &&
      norm(await text('.premium-card')).includes('3 000') && norm(await text('.premium-card')).includes('10 000') && norm(await text('.premium-card')).includes('20 000'), await text('.premium-card'));
    await shot('wallet');
    // second activation attempt via API
    const promoAgain = await apiJson('/api/promo', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ code: 'ezkv138941' }) });
    check('promo cannot be reused', promoAgain.status === 409);
    await click('#sheetCloseBtn');

    /* ---- Settings ---- */
    await click('#navSettings');
    check('settings sheet opens', await waitFor('!!document.querySelector(".wp-grid")', 5000));
    check('settings has 7 fonts', (await ev('document.querySelectorAll(\'select[data-setting="font"] option\').length')) === 7);
    check('settings has 8 wallpapers', (await ev('document.querySelectorAll(".wp-tile").length')) === 8);
    check('settings has profile visibility select', await ev('!!document.querySelector(\'select[data-setting="privacy.profile"]\')'));
    await click('[data-theme-pick="dark"]');
    await setVal('select[data-setting="font"]', 'georgia');
    await setVal('select[data-setting="bubbleStyle"]', 'bubbles');
    await ev('(() => { const r = document.querySelector(\'[data-setting-range="fontSize"]\'); r.value = "18"; r.dispatchEvent(new Event("input", { bubbles: true })); })()');
    await click('[data-wallpaper-pick="sunset"]');
    check('dark theme applied', (await ev('document.documentElement.dataset.theme')) === 'dark');
    check('wallpaper applied', (await ev('document.getElementById("chatArea").dataset.wallpaper')) === 'sunset');
    await setVal('select[data-setting="privacy.profile"]', 'contacts');
    await sleep(700);
    const meAfterSettings = await apiJson('/api/me', { headers: { Authorization: 'Bearer ' + token } });
    check('settings persisted on server', meAfterSettings.data.user.settings.theme === 'dark' && meAfterSettings.data.user.settings.font === 'georgia' && meAfterSettings.data.user.settings.fontSize === 18 && meAfterSettings.data.user.settings.wallpaper === 'sunset' && meAfterSettings.data.user.settings.privacy.profile === 'contacts' && meAfterSettings.data.user.settings.bubbleStyle === 'bubbles', JSON.stringify({ theme: meAfterSettings.data.user.settings.theme, font: meAfterSettings.data.user.settings.font, size: meAfterSettings.data.user.settings.fontSize, wp: meAfterSettings.data.user.settings.wallpaper, prof: meAfterSettings.data.user.settings.privacy.profile }));
    await click('#sheetCloseBtn');
    await send('Page.reload');
    check('session restored after reload', await waitFor('!document.getElementById("app").hidden', 8000));
    check('settings survive reload', (await ev('document.documentElement.dataset.theme')) === 'dark' && (await ev('document.getElementById("chatArea").dataset.wallpaper')) === 'sunset' && (await ev('document.documentElement.dataset.font')) === 'georgia');
    await waitFor('document.getElementById("connPill").classList.contains("online")', 6000);

    /* ---- Profile edit ---- */
    await click('#navProfile');
    check('profile sheet opens', await waitFor('!!document.getElementById("profFullName")', 4000));
    check('profile sheet shows saved tag chips and suggestion catalog', await waitFor('document.querySelectorAll("#profTagsSelected .tag-chip").length === 2 && document.getElementById("profTagsSelected").textContent.includes("музыка") && document.getElementById("profTagsSelected").textContent.includes("кофе") && document.querySelectorAll("#profTagCatalog [data-tag-suggest]").length >= 60', 4000), await ev('document.getElementById("profTagsSelected") ? document.getElementById("profTagsSelected").textContent : "none"'));
    await setVal('#profFullName', 'UI Tester Updated'); await setVal('#profDescription', 'Обновлённое описание');
    await setVal('#profTagInput', 'Разработка'); await click('#profTagAdd');
    await click('#profTagCatalog [data-tag-suggest="frontend"]');
    await click('#profTagsSelected [data-tag-remove="кофе"]');
    check('tag editor adds and removes chips', await waitFor('document.querySelectorAll("#profTagsSelected .tag-chip").length === 3 && document.getElementById("profTagsSelected").textContent.includes("разработка") && document.getElementById("profTagsSelected").textContent.includes("frontend") && !document.getElementById("profTagsSelected").textContent.includes("кофе")', 3000), await ev('document.getElementById("profTagsSelected") && document.getElementById("profTagsSelected").textContent'));
    await click('#profSave');
    check('profile saved and name updated', await waitFor('document.getElementById("meName").textContent === "UI Tester Updated"', 5000));
    await sleep(300);
    const meAfterProfileTags = await apiJson('/api/me', { headers: { Authorization: 'Bearer ' + token } });
    check('profile tags persisted from editor', meAfterProfileTags.status === 200 && (meAfterProfileTags.data.user.tags || []).join(',') === 'музыка,разработка,frontend', meAfterProfileTags.data && meAfterProfileTags.data.user && meAfterProfileTags.data.user.tags);
    await click('#sheetCloseBtn');

    /* ---- Privacy: profile hidden from non-contact ---- */
    const friendLook1 = await apiJson('/api/users/uitest', { headers: { Authorization: 'Bearer ' + friendToken } });
    check('profile hidden from non-contact', friendLook1.status === 200 && friendLook1.data.user.hidden === true && Array.isArray(friendLook1.data.user.tags) && friendLook1.data.user.tags.length === 0, JSON.stringify(friendLook1.data && friendLook1.data.user));

    /* ---- Incoming message from friend via WS ---- */
    const NodeWS = require(path.join(ROOT, 'server/node_modules/ws'));
    friendWs = new NodeWS('ws://127.0.0.1:' + PORT + '/ws');
    const friendEvents = [];
    await new Promise((res, rej) => { friendWs.on('open', () => friendWs.send(JSON.stringify({ type: 'auth', token: friendToken }))); friendWs.on('message', d => { const m = JSON.parse(d.toString()); friendEvents.push(m); if (m.type === 'ready') res(); }); friendWs.on('error', rej); setTimeout(() => rej(new Error('friend ws ready timeout')), 5000); });
    friendWs.send(JSON.stringify({ type: 'message', id: 'm_friend_ui_1', to: 'uitest', content: 'Привет от друга!' }));
    check('unread counter appears for incoming message', await waitFor('document.getElementById("totalUnread").textContent === "1" && !document.getElementById("totalUnread").hidden', 6000), await text('#totalUnread'));
    check('notification badge shows', await waitFor('!document.getElementById("notifBadge").hidden', 4000), await text('#notifBadge'));
    check('chat with friend appears in list', await waitFor('!!document.querySelector(\'.chat-item[data-chat="friend1"]\')', 5000));
    await click('.chat-item[data-chat="friend1"]');
    check('incoming message rendered', await waitFor('document.querySelector("#messagesArea .msg.in .msg-text") && document.querySelector("#messagesArea .msg.in .msg-text").textContent.includes("Привет от друга!")', 6000));
    check('unread cleared after opening chat', await waitFor('document.getElementById("totalUnread").hidden', 3000));

    /* ---- View profile from chat header + add contact ---- */
    await click('#chatHeaderInfo');
    check('user profile modal shows', await waitFor('!!document.getElementById("upContact") && document.getElementById("modalTitle").textContent === "Профиль"', 6000));
    check('profile modal shows friend name', (await text('#modalBody .profile-name-big')) === 'Friend One', await text('#modalBody .profile-name-big'));
    check('profile modal shows clickable friend tags', await waitFor('!!document.querySelector(\'#modalBody .profile-tags .tag-chip[data-tag-search="друзья"]\') && !!document.querySelector(\'#modalBody .profile-tags .tag-chip[data-tag-search="кофе"]\')', 2500), await ev('document.querySelector("#modalBody .profile-tags") ? document.querySelector("#modalBody .profile-tags").textContent : "none"'));
    await shot('profile_modal');
    await click('#modalBody .profile-tags [data-tag-search="друзья"]');
    check('clicking tag chip runs #tag search and finds friend', await waitFor('document.getElementById("modalOverlay").hidden && !document.getElementById("searchResults").hidden && document.getElementById("userSearch").value === "#друзья" && document.getElementById("searchResults").textContent.includes("Friend One")', 6000), await ev('document.getElementById("searchResults").textContent'));
    check('tag search result renders clickable tag chips', await waitFor('!!document.querySelector(\'#searchResults .su-tags .tag-chip[data-tag-search="друзья"]\')', 2500));
    await click('#searchResults [data-open-profile="friend1"] .su-name');
    check('profile modal reopens from tag search result', await waitFor('!!document.getElementById("upContact") && document.getElementById("modalTitle").textContent === "Профиль"', 6000));
    await click('#upContact');
    check('contact added from profile', await waitFor('document.getElementById("upContact") && document.getElementById("upContact").textContent.includes("Убрать")', 5000));
    const friendLook2 = await apiJson('/api/users/uitest', { headers: { Authorization: 'Bearer ' + friendToken } });
    check('profile visible to contact with description and tags', friendLook2.status === 200 && !friendLook2.data.user.hidden && friendLook2.data.user.description === 'Обновлённое описание' && (friendLook2.data.user.tags || []).join(',') === 'музыка,разработка,frontend', JSON.stringify(friendLook2.data && friendLook2.data.user));
    check('hidden profile did not leak description or tags before contact', friendLook1.data.user.description === '' && friendLook1.data.user.tags.length === 0);
    await click('#modalCloseBtn');

    /* ---- Reply from UI ---- */
    await setVal('#messageInput', 'Ответ из UI');
    await click('#sendBtn');
    check('outgoing message rendered', await waitFor('Array.from(document.querySelectorAll("#messagesArea .msg.out .msg-text")).some(e => e.textContent.includes("Ответ из UI"))', 5000));
    await waitNode(() => friendEvents.some(m => m.type === 'message' && m.message && m.message.content === 'Ответ из UI'), 5000);
    check('friend receives outgoing message over WS', friendEvents.some(m => m.type === 'message' && m.message && m.message.content === 'Ответ из UI'));
    check('outgoing message gets delivered/read tick', await waitFor('!!document.querySelector("#messagesArea .msg.out .ticks.read, #messagesArea .msg.out .ticks:not(.dim)")', 6000));
    await shot('chat_dark');

    /* ---- In-chat search ---- */
    await click('#chatSearchBtn');
    await setVal('#chatSearchInput', 'Ответ');
    check('in-chat search finds message', await waitFor('document.getElementById("chatSearchCount").textContent.includes("1 из 1")', 5000), await text('#chatSearchCount'));
    await click('#chatSearchClose');

    /* ---- Gift: collectible catalog, showcase, limited stock, filters ---- */
    await click('#chatGiftBtn');
    check('gift modal opens with 21 collectible cards', await waitFor('document.querySelectorAll("#modalBody .gift-card").length === 21', 6000), String(await ev('document.querySelectorAll("#modalBody .gift-card").length')));
    check('gift showcase, 6 filters, 21 arts, 9 limited tags', await ev('!!document.querySelector("#modalBody .gift-showcase") && document.querySelectorAll("#modalBody [data-gift-filter]").length === 6 && document.querySelectorAll("#modalBody .gift-card .gift-art").length === 21 && document.querySelectorAll("#modalBody .gift-card .gift-limit-tag").length === 9'));
    await click('#modalBody [data-gift-filter="limited"]');
    check('limited filter shows only 9 limited series', await waitFor('document.querySelectorAll("#modalBody .gift-card").length === 9 && document.querySelectorAll("#modalBody .gift-card .gift-limit-tag").length === 9', 3000), String(await ev('document.querySelectorAll("#modalBody .gift-card").length')));
    await click('#modalBody [data-gift-pick="galaxy"]');
    check('picking galaxy fills showcase, supply bar, stock & max-level hint', await waitFor('(() => { const s = document.querySelector("#modalBody .gift-showcase"); return !!(s && s.textContent.includes("Галактика") && s.querySelector(".gift-showcase-kicker").textContent.includes("Выбранный") && s.querySelector(".gift-chip.limited") && s.querySelector(".gift-chip.limited").textContent.includes("Осталось 10 из 10") && s.querySelector(".gift-supply-bar") && document.querySelector("#modalBody .gift-upgrade-hint").textContent.includes("Максимальный уровень")); })()', 3000));
    await shot('gift_collectibles');
    await click('#modalBody [data-gift-filter="all"]');
    check('all filter restores 21 cards', await waitFor('document.querySelectorAll("#modalBody .gift-card").length === 21', 3000));
    await click('#modalBody [data-gift-pick="rose"]');
    check('rose shows upgrade hint to peony (+80 AC)', await waitFor('document.querySelector("#modalBody .gift-upgrade-hint").textContent.includes("Пион") && document.querySelector("#modalBody .gift-upgrade-hint").textContent.includes("80 AC") && document.querySelector("#giftSendBtn").textContent.includes("10 AC")', 3000), await text('#modalBody .gift-upgrade-hint'));
    await setVal('#giftCongrats', 'С праздником!');
    await click('#giftSendBtn');
    check('gift message appears in chat', await waitFor('!!document.querySelector("#messagesArea .msg-gift.out")', 7000));
    check('gift card shows congrats', (await text('#messagesArea .msg-gift.out .gift-congrats')).includes('С праздником'), await text('#messagesArea .msg-gift.out .gift-congrats'));
    check('gift card has collectible art (backdrop + pattern + emoji)', await ev('(() => { const c = document.querySelector("#messagesArea .msg-gift.out .gift-msg-art"); return !!(c && c.classList.contains("bd-rose") && c.classList.contains("pat-floral") && c.querySelector(".gift-pattern") && c.querySelector(".gift-msg-emoji").textContent.includes("🌹")); })()'));
    check('own sent gift has no recipient actions', await ev('!document.querySelector("#messagesArea .msg-gift.out .gift-msg-actions")'));
    const balanceAfterGift = norm(await text('#navCoins'));
    check('gift price deducted (100,000,000 - 10)', balanceAfterGift === '99 999 990', balanceAfterGift);
    check('friend received gift WS event', friendEvents.some(m => m.type === 'message' && m.message && m.message.type === 'gift' && m.message.gift && m.message.gift.id === 'rose'));

    /* ---- Incoming collectible gift: serial, upgrade, convert (chat + wallet + profile) ---- */
    const friendPromo = await apiJson('/api/promo', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + friendToken }, body: JSON.stringify({ code: 'ezkv138941' }) });
    check('friend activates promo for gifting', friendPromo.status === 200 && friendPromo.data.coins === 100000000, JSON.stringify({ status: friendPromo.status, coins: friendPromo.data && friendPromo.data.coins }));
    const sendCat = await apiJson('/api/gifts/send', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + friendToken }, body: JSON.stringify({ to: 'uitest', giftId: 'lucky_cat', congrats: 'На удачу!', id: 'gift_ui_cat' }) });
    check('friend sends limited lucky_cat serial 1', sendCat.status === 200 && sendCat.data.message.gift.serial === 1 && sendCat.data.message.gift.supply === 300, JSON.stringify({ status: sendCat.status, err: sendCat.data && sendCat.data.error }));
    check('incoming gift card appears with serial badge № 1 / 300', await waitFor('(() => { const m = document.querySelector(\'#messagesArea .msg-gift.in[data-id="gift_ui_cat"]\'); const s = m && m.querySelector(".gift-serial"); return !!(s && s.textContent.includes("№ 1 / 300") && m.querySelector(".gift-msg-art").classList.contains("bd-mint")); })()', 6000), await text('#messagesArea .msg-gift.in[data-id="gift_ui_cat"] .gift-serial'));
    check('recipient sees upgrade (crown +620) and convert (126 AC) buttons', await ev('(() => { const m = document.querySelector(\'#messagesArea .msg-gift.in[data-id="gift_ui_cat"]\'); if (!m) return false; const up = m.querySelector("[data-gift-upgrade]"); const cv = m.querySelector("[data-gift-convert]"); return !!(up && /Корона/.test(up.textContent) && /620/.test(up.textContent) && cv && /126/.test(cv.textContent)); })()'));
    await ev('window.confirm = () => true');
    await click('#messagesArea .msg-gift.in[data-id="gift_ui_cat"] [data-gift-upgrade]');
    check('upgrade lucky_cat -> crown updates card & deducts 620', await waitFor('(() => { const m = document.querySelector(\'#messagesArea .msg-gift.in[data-id="gift_ui_cat"]\'); return !!(m && m.querySelector(".gift-msg-emoji").textContent.includes("👑") && m.querySelector(".gift-msg-upgraded") && m.querySelector(".gift-msg-upgraded").textContent.includes("Кот удачи") && m.querySelector("[data-gift-convert]") && m.querySelector("[data-gift-convert]").textContent.includes("560") && document.getElementById("navCoins").textContent.replace(/\\s+/g, " ").trim() === "99 999 370"); })()', 7000), await text('#navCoins'));
    await shot('chat_collectible_actions');
    await click('#messagesArea .msg-gift.in[data-id="gift_ui_cat"] [data-gift-convert]');
    check('convert crown credits 560 AC and removes actions', await waitFor('(() => { const m = document.querySelector(\'#messagesArea .msg-gift.in[data-id="gift_ui_cat"]\'); return !!(m && m.querySelector(".gift-msg-converted") && m.querySelector(".gift-msg-converted").textContent.includes("560") && !m.querySelector("[data-gift-upgrade]") && !m.querySelector("[data-gift-convert]") && document.getElementById("navCoins").textContent.replace(/\\s+/g, " ").trim() === "99 999 930"); })()', 7000), await text('#navCoins'));
    check('friend got gift_updated upgrade + convert events', await waitNode(() => { const evs = friendEvents.filter(m => m.type === 'gift_updated' && m.message && m.message.id === 'gift_ui_cat'); return evs.some(m => m.reason === 'upgrade') && evs.some(m => m.reason === 'convert'); }, 5000));
    const sendStarUi = await apiJson('/api/gifts/send', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + friendToken }, body: JSON.stringify({ to: 'uitest', giftId: 'star', congrats: 'Сияй!', id: 'gift_ui_star' }) });
    check('friend sends star gift', sendStarUi.status === 200 && sendStarUi.data.message.gift.serial === 1, JSON.stringify({ status: sendStarUi.status, err: sendStarUi.data && sendStarUi.data.error }));
    check('incoming star card appears with actions', await waitFor('!!document.querySelector(\'#messagesArea .msg-gift.in[data-id="gift_ui_star"] [data-gift-convert]\')', 6000));
    await click('#navWallet');
    check('wallet opens with updated balance 99 999 930', await waitFor('!!document.getElementById("walletCoins") && document.getElementById("walletCoins").textContent.replace(/\\s+/g, " ").trim().startsWith("99 999 930")', 5000), await text('#walletCoins'));
    await click('[data-wallet-tab="gifts"]');
    check('wallet catalog shows 21 cards, 9 limited, stock labels', await waitFor('document.querySelectorAll("#walletTabBody .wallet-gift-card").length === 21 && document.querySelectorAll("#walletTabBody .gift-limit-tag").length === 9 && document.querySelectorAll("#walletTabBody .gift-stock").length === 9', 4000));
    await click('[data-wallet-tab="received"]');
    check('wallet received tab lists converted crown + active star with actions', await waitFor('(() => { const rows = document.querySelectorAll("#walletTabBody .gift-history-row"); const cat = document.querySelector(\'#walletTabBody [data-gift-row-msg="gift_ui_cat"]\'); const star = document.querySelector(\'#walletTabBody [data-gift-row-msg="gift_ui_star"]\'); return !!(rows.length === 2 && cat && cat.textContent.includes("обменян на 560 AC") && star && star.querySelector("[data-gift-upgrade]") && star.querySelector("[data-gift-convert]")); })()', 5000));
    await shot('wallet_received');
    await click('#walletTabBody [data-gift-row-msg="gift_ui_star"] [data-gift-convert]');
    check('convert star from wallet credits 105 AC', await waitFor('(() => { const star = document.querySelector(\'#walletTabBody [data-gift-row-msg="gift_ui_star"]\'); return !!(star && star.textContent.includes("обменян на 105 AC") && !star.querySelector("[data-gift-convert]") && document.getElementById("navCoins").textContent.replace(/\\s+/g, " ").trim() === "100 000 035"); })()', 6000), await text('#navCoins') + ' / ' + await text('#walletTabBody [data-gift-row-msg="gift_ui_star"]'));
    await click('#sheetCloseBtn');
    check('wallet sheet closed after conversions', await waitFor('document.getElementById("sheetOverlay").hidden', 2500));
    // Profile modal shows gifts received by the friend from this account (with collectible art)
    await click('#chatHeaderInfo');
    check('friend profile lists received gift with art', await waitFor('!!document.querySelector("#modalBody .gift-history-row .gh-art.bd-rose") && document.querySelector("#modalBody .gift-history-row").textContent.includes("Роза") && document.querySelector("#modalBody .gift-history-row").textContent.includes("@uitest")', 6000), await text('#modalBody .gift-history-row'));
    await shot('profile_gifts');
    await click('#modalCloseBtn');
    check('profile modal closed', await waitFor('document.getElementById("modalOverlay").hidden', 2500));

    /* ---- Archive ---- */
    await click('#chatArchiveBtn');
    check('chat archived (removed from main list)', await waitFor('!document.querySelector(\'.chat-item[data-chat="friend1"]\')', 3000));
    await click('#navArchive');
    check('archive sheet lists chat', await waitFor('!!document.querySelector(\'#sheetBody [data-arch-open="friend1"]\')', 4000));
    await click('#sheetBody [data-arch-open="friend1"]');
    check('chat opens from archive', await waitFor('!document.getElementById("chatView").hidden && document.getElementById("chatName").textContent.includes("Friend One")', 4000));
    await waitFor('document.getElementById("connPill").classList.contains("online")', 5000);

    /* ---- Attachments: menu, single photo, album grid, documents ---- */
    check('android back handler exposed', await ev('typeof window.__arsegrammBack === "function"'));
    await click('#attachBtn');
    check('attach menu opens with photo & file options', await waitFor('!document.getElementById("attachMenu").hidden && !!document.querySelector(\'#attachMenu [data-attach="photo"]\') && !!document.querySelector(\'#attachMenu [data-attach="file"]\') && document.getElementById("attachBtn").classList.contains("active")', 3000));
    check('android back closes attach menu', await ev('window.__arsegrammBack() === true && document.getElementById("attachMenu").hidden && !document.getElementById("attachBtn").classList.contains("active")'));
    await click('#attachBtn');
    await waitFor('!document.getElementById("attachMenu").hidden', 2000);
    await ev('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    check('Escape closes attach menu', await waitFor('document.getElementById("attachMenu").hidden', 2000));

    const friendFileMsgs = () => friendEvents.filter(m => m.type === 'message' && m.message && m.message.type === 'file');
    await setVal('#messageInput', 'Подпись к фото');
    await setFiles('#photoInput', [FX1]);
    check('single photo uploads with caption and renders from server', await waitFor('(() => { const imgs = Array.from(document.querySelectorAll("#messagesArea .msg.out .msg-file img")); const img = imgs.find(i => i.getAttribute("alt") === "photo_one.png"); if (!img) return false; const m = img.closest(".msg"); return !!(img.src.includes("/api/files/") && img.complete && img.naturalWidth === 320 && m.querySelector(".msg-text") && m.querySelector(".msg-text").textContent.includes("Подпись к фото")); })()', 9000));
    check('composer cleared after photo send', (await ev('document.getElementById("messageInput").value')) === '');
    check('single photo not grouped into album', await ev('!document.querySelector("#messagesArea .msg-album")'));
    check('friend received single photo WS message (caption + dims)', await waitNode(() => friendFileMsgs().some(m => m.message.name === 'photo_one.png' && m.message.content === 'Подпись к фото' && m.message.mime === 'image/png' && m.message.width === 320 && m.message.height === 240 && m.message.url && m.message.url.startsWith('/api/files/') && !m.message.albumId), 6000));

    await setFiles('#photoInput', [FX1, FX2, FX3]);
    check('3 photos sent as one grouped album grid (2 cols)', await waitFor('(() => { const g = document.querySelector("#messagesArea .msg-album.out .album-grid"); return !!(g && g.classList.contains("cols-2") && g.querySelectorAll(".album-cell").length === 3 && g.querySelectorAll(".album-cell img").length === 3); })()', 9000));
    check('album photos load from server & clear pending state', await waitFor('(() => { const album = document.querySelector("#messagesArea .msg-album.out"); if (!album) return false; const imgs = Array.from(album.querySelectorAll(".album-cell img")); return imgs.length === 3 && imgs.every(i => i.src.includes("/api/files/") && i.complete && i.naturalWidth > 0) && album.querySelectorAll(".img-state, .album-sending").length === 0; })()', 9000));
    check('album cells show 1 / 3, 2 / 3, 3 / 3 badges', await ev('(() => { const c = Array.from(document.querySelectorAll("#messagesArea .msg-album.out .album-cell .img-count")).map(e => e.textContent.trim()); return c.length === 3 && c[0] === "1 / 3" && c[1] === "2 / 3" && c[2] === "3 / 3"; })()'), await ev('JSON.stringify(Array.from(document.querySelectorAll("#messagesArea .msg-album.out .album-cell .img-count")).map(e => e.textContent.trim()))'));
    check('friend received 3 album items sharing albumId with dims', await waitNode(() => { const items = friendFileMsgs().filter(m => m.message.albumSize === 3 && m.message.albumId); if (items.length !== 3) return false; const ids = new Set(items.map(m => m.message.albumId)); return ids.size === 1 && new Set(items.map(m => m.message.albumIndex)).size === 3 && items.every(m => m.message.width > 0 && m.message.height > 0 && m.message.url && m.message.url.startsWith('/api/files/') && m.message.mime === 'image/png'); }, 7000));
    await shot('chat_album');

    /* ---- Document attachment through file input ---- */
    await setFiles('#fileInput', [FX_DOC]);
    check('text document sends & renders as file card', await waitFor('(() => { const a = Array.from(document.querySelectorAll("#messagesArea .msg.out .file-card")).find(x => x.getAttribute("download") === "note.txt"); return !!(a && a.getAttribute("href").includes("/api/files/") && !a.classList.contains("failed") && /скачать/.test(a.textContent)); })()', 9000), await ev('document.querySelector("#messagesArea .msg.out .file-card") ? document.querySelector("#messagesArea .msg.out .file-card").textContent : ""'));
    check('friend received document WS message', await waitNode(() => friendFileMsgs().some(m => m.message.name === 'note.txt' && m.message.mime === 'text/plain' && m.message.size > 10 && m.message.url && m.message.url.startsWith('/api/files/')), 6000));

    /* ---- Lightbox gallery: open from album, next/prev, keyboard, download ---- */
    check('4 openable images in chat (single + 3 album)', (await ev('document.querySelectorAll("#messagesArea [data-open-img]").length')) === 4, String(await ev('document.querySelectorAll("#messagesArea [data-open-img]").length')));
    await click('#messagesArea .msg-album .album-cell:nth-child(2)');
    check('lightbox opens on clicked album photo (3 / 4)', await waitFor('!!document.getElementById("lightboxImg") && document.getElementById("lightboxCounter").textContent === "3 / 4" && document.getElementById("modalTitle").textContent === "Изображение"', 4000), await text('#lightboxCounter'));
    const lbSrc1 = await ev('document.getElementById("lightboxImg").src');
    await click('#lightboxNext');
    check('lightbox next -> 4 / 4 with new image', await waitFor('document.getElementById("lightboxCounter").textContent === "4 / 4" && document.getElementById("lightboxImg").src !== ' + JSON.stringify(lbSrc1) + ' && document.getElementById("lightboxImg").src.includes("/api/files/")', 3000));
    await ev('document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))');
    check('keyboard ArrowRight wraps to 1 / 4', await waitFor('document.getElementById("lightboxCounter").textContent === "1 / 4"', 2000));
    await click('#lightboxPrev');
    check('lightbox prev wraps back to 4 / 4', await waitFor('document.getElementById("lightboxCounter").textContent === "4 / 4"', 2000));
    check('lightbox download link points at protected image', await ev('(() => { const a = document.getElementById("lightboxDownload"); return !!(a && a.getAttribute("href").includes("/api/files/") && a.hasAttribute("download")); })()'));
    await shot('lightbox');
    await click('#modalCloseBtn');
    check('lightbox closes', await waitFor('document.getElementById("modalOverlay").hidden', 2500));

    /* ---- Drag&drop + clipboard paste photo pipelines ---- */
    const dropInfo = await ev('(() => { const bin = atob(' + JSON.stringify(FX1_B64) + '); const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i); const file = new File([arr], "drop_photo.png", { type: "image/png" }); const dt = new DataTransfer(); dt.items.add(file); const area = document.getElementById("chatArea"); area.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt })); const hintShown = !document.getElementById("dropHint").hidden && area.classList.contains("drag-over"); area.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt })); return hintShown; })()');
    check('drag over shows drop hint overlay', dropInfo === true, String(dropInfo));
    check('drop hint hidden after drop', await ev('document.getElementById("dropHint").hidden && !document.getElementById("chatArea").classList.contains("drag-over")'));
    check('dropped photo sends & renders from server', await waitFor('Array.from(document.querySelectorAll("#messagesArea .msg.out .msg-file img")).some(i => i.getAttribute("alt") === "drop_photo.png" && i.src.includes("/api/files/") && i.complete && i.naturalWidth === 320)', 9000));
    check('friend received dropped photo', await waitNode(() => friendFileMsgs().some(m => m.message.name === 'drop_photo.png' && m.message.mime === 'image/png' && m.message.url && m.message.url.startsWith('/api/files/')), 6000));
    const pasteInfo = await ev('(() => { const bin = atob(' + JSON.stringify(FX2_B64) + '); const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i); const file = new File([arr], "pasted_photo.png", { type: "image/png" }); const dt = new DataTransfer(); dt.items.add(file); const e = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }); document.getElementById("messageInput").dispatchEvent(e); return e.defaultPrevented; })()');
    check('pasted image prevents default and starts upload', pasteInfo === true, String(pasteInfo));
    check('pasted photo renders from server with dims', await waitFor('Array.from(document.querySelectorAll("#messagesArea .msg.out .msg-file img")).some(i => i.getAttribute("alt") === "pasted_photo.png" && i.src.includes("/api/files/") && i.complete && i.naturalWidth === 400)', 9000));
    check('friend received pasted photo', await waitNode(() => friendFileMsgs().some(m => m.message.name === 'pasted_photo.png' && m.message.width === 400 && m.message.height === 300 && m.message.url && m.message.url.startsWith('/api/files/')), 6000));
    await shot('chat_media_final');

    /* ---- Owner + admin panel ---- */
    await ev('localStorage.setItem("arsegramm_token", ' + JSON.stringify(owner.token) + '); location.reload();');
    check('owner session loads', await waitFor('!document.getElementById("app").hidden && !document.getElementById("navAdmin").hidden', 8000));
    check('owner shows animated crown, dev badge, Verified, Organization and lifetime premium', await waitFor('(() => { const u = document.getElementById("meUsername"); return !!(u.querySelector(".owner-crown") && u.querySelector(".verified-badge.dev-badge") && u.querySelector(".verified-badge.verified-blue") && u.querySelector(".org-badge") && u.querySelector(".arse-premium-badge")) && u.textContent.includes("dev") && u.textContent.includes("Verified") && getComputedStyle(u.querySelector(".owner-crown")).animationName.includes("ownerCrownFloat"); })()', 6000), await text('#meUsername'));
    await waitFor('document.getElementById("connPill").classList.contains("online")', 6000);
    await click('#navAdmin');
    check('admin panel opens with 9 sections including Owner-only Verification', await waitFor('!document.getElementById("adminOverlay").hidden && document.querySelectorAll("#adminNav [data-admin-section]").length === 9 && !!document.querySelector("#adminNav [data-admin-section=\\"verification\\"]")', 5000));
    check('admin overview stats load', await waitFor('document.querySelectorAll("#adminMain .admin-stat").length >= 6', 5000));
    check('admin owner status card shows crown/dev/verified/org/premium', await waitFor('(() => { const c = Array.from(document.querySelectorAll("#adminMain .admin-card")).find(x => x.textContent.includes("Статус владельца")); return !!(c && c.querySelector(".owner-crown") && c.querySelector(".dev-badge") && c.querySelector(".verified-blue") && c.querySelector(".org-badge") && c.querySelector(".arse-premium-badge")); })()', 5000));
    await shot('admin_overview');
    await click('#adminNav [data-admin-section="users"]');
    check('admin users list loads', await waitFor('document.querySelectorAll("#adminMain [data-admin-user]").length >= 3', 5000));
    check('owner bulk-create button visible', await ev('!!document.getElementById("adminCreateUsersBtn")'));
    await click('#adminCreateUsersBtn');
    check('bulk-create modal opens with list field', await waitFor('!!document.getElementById("bulkUsersText") && !!document.getElementById("bulkUsersCreate")', 4000));
    await click('#modalCloseBtn');
    await click('#adminMain [data-admin-user="uitest"]');
    check('admin user modal opens', await waitFor('!!document.getElementById("admRole") && !!document.getElementById("admCoinApply")', 4000));
    await shot('admin_user_modal');
    await click('#modalCloseBtn');
    await click('#adminNav [data-admin-section="verification"]');
    check('verification section loads for owner with locked owner row', await waitFor('(() => { const o = document.querySelector(\'#adminVerificationList [data-verification-row="ezovsk1y"]\'); const u = document.querySelector(\'#adminVerificationList [data-verification-row="uitest"]\'); return !!(o && u && o.querySelector(".owner-crown") && o.querySelector(".dev-badge") && o.querySelector(".verified-blue") && o.querySelector(".org-badge") && o.querySelector(".arse-premium-badge") && o.querySelectorAll("[data-verification-user]").length === 0 && u.querySelector("[data-verification-user][data-verification-type=\\"verified\\"]")); })()', 6000));
    await shot('admin_verification_panel');
    await click('#adminMain [data-verification-user="uitest"][data-verification-type="verified"][data-verification-action="grant"]');
    check('verification grant modal opens', await waitFor('!!document.getElementById("verifReason") && !!document.getElementById("verifSubmit") && document.getElementById("modalTitle").textContent.includes("Verified")', 4000));
    await setVal('#verifReason', 'Подтверждённая личность');
    await click('#verifSubmit');
    check('grant Verified via UI updates row and history', await waitFor('(() => { const row = document.querySelector(\'#adminVerificationList [data-verification-row="uitest"]\'); const hist = document.getElementById("adminVerificationHistory"); return !!(row && row.querySelector(".verified-blue") && row.querySelector(\'[data-verification-type="verified"][data-verification-action="revoke"]\') && hist && hist.textContent.includes("Подтверждённая личность") && hist.textContent.includes("Verified")); })()', 7000), await text('#adminVerificationHistory'));
    await click('#adminMain [data-verification-user="uitest"][data-verification-type="organization"][data-verification-action="grant"]');
    check('organization modal shows name/description/website fields', await waitFor('!!document.getElementById("verifOrgName") && !!document.getElementById("verifOrgDescription") && !!document.getElementById("verifOrgWebsite") && !!document.getElementById("verifReason")', 4000));
    await setVal('#verifOrgName', 'Arsegramm Studio');
    await setVal('#verifOrgDescription', 'Официальная тестовая организация');
    await setVal('#verifOrgWebsite', 'https://studio.example');
    await setVal('#verifReason', 'Партнёрская программа');
    await click('#verifSubmit');
    check('grant Organization with details via UI', await waitFor('(() => { const row = document.querySelector(\'#adminVerificationList [data-verification-row="uitest"]\'); const hist = document.getElementById("adminVerificationHistory"); return !!(row && row.querySelector(".org-badge") && row.querySelector(".org-badge").textContent.includes("Arsegramm Studio") && hist && hist.textContent.includes("Партнёрская программа") && hist.textContent.includes("https://studio.example")); })()', 7000), await text('#adminVerificationHistory'));
    await shot('admin_verification_org');
    await click('#adminMain [data-verification-user="uitest"][data-verification-type="organization"][data-verification-action="revoke"]');
    check('revoke modal opens without organization fields', await waitFor('!!document.getElementById("verifReason") && !document.getElementById("verifOrgName") && document.getElementById("modalTitle").textContent.includes("Отозвать")', 4000));
    await setVal('#verifReason', 'Партнёрство завершено');
    await click('#verifSubmit');
    check('revoke Organization via UI removes badge and records history', await waitFor('(() => { const row = document.querySelector(\'#adminVerificationList [data-verification-row="uitest"]\'); const hist = document.getElementById("adminVerificationHistory"); return !!(row && !row.querySelector(".org-badge") && row.querySelector(".verified-blue") && row.querySelector(".dev-badge") === null && hist.textContent.includes("Партнёрство завершено") && hist.textContent.includes("Отозван статус Organization")); })()', 7000));
    await click('#adminNav [data-admin-section="reports"]');
    check('admin reports section loads', await waitFor('document.getElementById("adminMain").textContent.includes("Жалобы")', 5000));
    await click('#adminNav [data-admin-section="gifts"]');
    check('admin gifts section loads 21 rows with price & supply inputs', await waitFor('document.querySelectorAll("#adminMain .gift-admin-row").length === 21 && document.querySelectorAll("#adminMain [data-gift-supply]").length === 21 && document.querySelectorAll("#adminMain [data-gift-price]").length === 21', 5000));
    await setVal('#adminMain [data-gift-row="galaxy"] [data-gift-supply]', '7');
    await click('#adminMain [data-gift-save="galaxy"]');
    check('admin edits galaxy supply to 7 via UI', await waitFor('(() => { const row = document.querySelector(\'#adminMain [data-gift-row="galaxy"]\'); return !!(row && row.textContent.includes("тираж 0/7") && row.querySelector("[data-gift-supply]").value === "7"); })()', 6000), await text('#adminMain [data-gift-row="galaxy"]'));
    const galAfterAdmin = await apiJson('/api/gifts');
    const galAfterAdminGift = galAfterAdmin.data.gifts.find(g => g.id === 'galaxy');
    check('galaxy supply persisted on server (7)', galAfterAdminGift && galAfterAdminGift.supply === 7 && galAfterAdminGift.remaining === 7, JSON.stringify(galAfterAdminGift && { supply: galAfterAdminGift.supply, remaining: galAfterAdminGift.remaining }));
    await shot('admin_gifts_collectibles');
    await click('#adminNav [data-admin-section="audit"]');
    check('admin audit section lists gift actions', await waitFor('document.querySelectorAll("#adminMain .audit-row").length >= 2 && document.getElementById("adminMain").textContent.includes("Улучшение подарка") && document.getElementById("adminMain").textContent.includes("Обмен подарка на AC") && document.getElementById("adminMain").textContent.includes("Отправка подарка")', 5000));
    await shot('admin_audit');
    await click('#adminCloseBtn');
    check('admin panel closes', await ev('document.getElementById("adminOverlay").hidden'));
    await click('#navProfile');
    check('own profile shows granted Verified badge from server', await waitFor('!!document.querySelector("#sheetBody .profile-badges .verified-blue") && document.querySelector("#sheetBody .profile-badges").textContent.includes("Verified")', 5000), await text('#sheetBody .profile-badges'));
    await click('#sheetCloseBtn');
    await click('#navWallet');
    check('owner wallet shows lifetime premium', await waitFor('(() => { const c = document.querySelector(".premium-card"); return !!(c && c.textContent.includes("Активно навсегда") && Array.from(document.querySelectorAll("[data-premium-plan]")).every(b => b.disabled)); })()', 6000), await text('.premium-card'));
    await click('#sheetCloseBtn');
    check('no JS errors during UI test', jsErrors.length === 0, JSON.stringify(jsErrors));
  } catch (e) {
    console.error('UI TEST ERROR:', e && e.stack || e);
    results.push({ name: 'unexpected error', ok: false });
  } finally {
    try { if (friendWs) friendWs.close(); } catch (e) {}
    try { if (ws) ws.close(); } catch (e) {}
    try { if (chrome) chrome.kill(); } catch (e) {}
    try { server.kill(); } catch (e) {}
  }
  const failed = results.filter(r => !r.ok);
  console.log('\n==== UI v4 RESULT: ' + (results.length - failed.length) + '/' + results.length + ' passed, ' + failed.length + ' failed ====');
  if (failed.length) { console.log('FAILED: ' + failed.map(f => f.name).join(' | ')); process.exit(1); }
  process.exit(0);
})();
