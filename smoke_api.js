'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const WS = require(path.join(ROOT, 'server/node_modules/ws'));
const PORT = 8123, BASE = 'http://127.0.0.1:' + PORT;
const DATA = path.join(require('os').tmpdir(), 'arsegramm_smoke_data_' + process.pid);
fs.rmSync(DATA, { recursive: true, force: true });

const srv = spawn(process.execPath, [path.join(ROOT, 'server/server.js')], {
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ARSEGRAMM_DATA_ROOT: DATA, ARSEGRAMM_NO_OPEN: '1' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let srvOut = '';
srv.stdout.on('data', d => srvOut += d);
srv.stderr.on('data', d => { srvOut += d; process.stderr.write('[srv] ' + d); });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function req(method, p, body, token) {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await res.json(); } catch (e) {}
  return { status: res.status, body: j };
}
let pass = 0, fail = 0;
function check(name, cond, extra) { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra)); } }

function wsClient(token) {
  const ws = new WS(BASE.replace('http', 'ws') + '/ws');
  const msgs = [];
  const waiters = [];
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString());
    msgs.push(m);
    for (const w of waiters.slice()) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  ws.wait = (pred, ms = 3000) => new Promise((resolve, reject) => {
    const found = msgs.find(pred); if (found) return resolve(found);
    const w = { pred, resolve }; waiters.push(w);
    setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reject(new Error('ws timeout')); } }, ms);
  });
  ws.sendObj = o => ws.send(JSON.stringify(o));
  ws.on('open', () => ws.sendObj({ type: 'auth', token }));
  ws.msgs = msgs;
  return ws;
}

(async () => {
  for (let i = 0; i < 50; i++) { try { const r = await fetch(BASE + '/api/info'); if (r.ok) break; } catch (e) {} await sleep(100); }
  let r = await req('GET', '/api/info');
  check('info v4', r.status === 200 && r.body.version === '4.3.0' && r.body.name === 'Arsegramm', r.body);
  r = await req('GET', '/api/config');
  check('config welcome 0 + bonus 50', r.body.welcomeCoins === 0 && r.body.bonusAmount === 50, r.body);
  r = await req('GET', '/api/gifts');
  const giftCatalog = r.body.gifts || [];
  check('gifts collectible catalog 21', giftCatalog.length === 21 && giftCatalog.every(g => g.rarity && g.rarityLabel && g.backdrop && g.pattern && g.symbol && g.model && g.id && g.name && Number.isInteger(g.price) && Number.isInteger(g.convertValue) && g.convertValue === Math.max(1, Math.floor(g.price * 7 / 10))), giftCatalog.length);
  check('gift catalog original 12 ids kept + limited series + upgrade chain', ['rose', 'coffee', 'sunflower', 'heart', 'love_letter', 'peony', 'fire', 'star', 'lucky_cat', 'cake', 'champagne', 'teddy', 'comet', 'crystal', 'rocket', 'bouquet', 'planet', 'crown', 'diamond', 'phoenix', 'galaxy'].every((id, i) => giftCatalog[i] && giftCatalog[i].id === id) && giftCatalog.find(g => g.id === 'rose').limited === false && giftCatalog.find(g => g.id === 'rose').upgradeTo === 'peony' && giftCatalog.find(g => g.id === 'rose').upgrade && giftCatalog.find(g => g.id === 'rose').upgrade.cost === 80 && giftCatalog.find(g => g.id === 'galaxy').limited === true && giftCatalog.find(g => g.id === 'galaxy').supply === 10 && giftCatalog.find(g => g.id === 'galaxy').remaining === 10 && giftCatalog.find(g => g.id === 'galaxy').soldOut === false && giftCatalog.find(g => g.id === 'galaxy').upgrade === null, giftCatalog.map(g => g.id));

  // Register owner + two users
  r = await req('POST', '/api/register', { username: 'ezovsk1y', fullName: 'Owner', password: 'secret1', passwordRepeat: 'secret1' });
  console.log('registered:', r.status, r.body && r.body.user && r.body.user.username);
  check('owner register starts with 0 AC', r.status === 200 && r.body.user.coins === 0 && r.body.user.role === 'owner' && r.body.user.settings && r.body.user.settings.privacy, r.body);
  const ownerTok = r.body.token;
  // Dedicated @owner account is pinned on the server with the same full owner capabilities as @ezovsk1y.
  r = await req('POST', '/api/register', { username: 'owner', fullName: 'Pinned Owner', password: 'secret1', passwordRepeat: 'secret1', tags: ['#Owner', ' Arsegramm ', 'owner'] });
  check('owner account registers as pinned owner with all owner perks and normalized tags', r.status === 200 && r.body.user && r.body.user.role === 'owner' && r.body.user.premium && r.body.user.premium.forever === true && r.body.user.premium.plan === 'owner' && r.body.user.verification && r.body.user.verification.owner === true && r.body.user.verification.dev === true && r.body.user.verification.verified === true && r.body.user.verification.organization && r.body.user.verification.organization.name === 'dev' && r.body.user.verifiedOrg === 'dev' && r.body.user.verified.org === 'dev' && Array.isArray(r.body.user.tags) && r.body.user.tags.join(',') === 'owner,arsegramm', r.body.user || r.body);
  const owner2Tok = r.body.token, owner2 = r.body.user;
  r = await req('POST', '/api/register', { username: 'alice', fullName: 'Alice', password: 'secret1', passwordRepeat: 'secret2' });
  check('password repeat mismatch 400', r.status === 400, r.body);
  r = await req('POST', '/api/register', { username: 'alice', fullName: 'Alice', password: 'secret1', passwordRepeat: 'secret1', description: 'hi', tags: ['#Музыка', 'Кофе', ' музыка ', 'frontend', 'C++'] });
  console.log('registered alice:', r.status, r.body && r.body.user && r.body.user.username);
  check('alice register 0 AC user role with normalized tags', r.status === 200 && r.body.user.role === 'user' && r.body.user.coins === 0 && r.body.user.tags.join(',') === 'музыка,кофе,frontend,c++', r.body);
  const aliceTok = r.body.token, alice = r.body.user;
  r = await req('POST', '/api/register', { username: 'tagbad', fullName: 'Bad Tags', password: 'secret1', passwordRepeat: 'secret1', tags: ['ok', 'a'] });
  check('register rejects too short tag 400', r.status === 400 && /короткий/i.test(r.body.error), r.body);
  r = await req('POST', '/api/register', { username: 'tagbad2', fullName: 'Bad Tags', password: 'secret1', passwordRepeat: 'secret1', tags: ['<script>'] });
  check('register rejects invalid tag chars 400', r.status === 400, r.body);
  r = await req('POST', '/api/register', { username: 'tagbad3', fullName: 'Bad Tags', password: 'secret1', passwordRepeat: 'secret1', tags: Array.from({ length: 21 }, (_, i) => 'tag' + i) });
  check('register rejects more than 20 tags 400', r.status === 400 && /20/.test(r.body.error), r.body);
  r = await req('POST', '/api/register', { username: 'ALICE', fullName: 'Dup', password: 'secret1', passwordRepeat: 'secret1' });
  check('dup username 409 case-insens', r.status === 409, r.body);
  r = await req('POST', '/api/register', { username: 'bob', fullName: 'Bob', password: 'secret1', passwordRepeat: 'secret1' });
  const bobTok = r.body.token, bob = r.body.user;
  r = await req('GET', '/api/wallet', null, aliceTok);
  check('wallet 0 + 21 gifts + no welcome bonus tx', r.status === 200 && r.body.coins === 0 && r.body.gifts.length === 21 && !r.body.history.some(t => t.type === 'welcome') && r.body.promoUsed === false && r.body.promoAmount === 100000000, { coins: r.body.coins, h: r.body.history && r.body.history.length, gifts: r.body.gifts && r.body.gifts.length });
  r = await req('POST', '/api/bonus', {}, aliceTok);
  check('bonus +50 => 50', r.status === 200 && r.body.coins === 50, r.body);
  r = await req('POST', '/api/bonus', {}, aliceTok);
  check('bonus cooldown 429', r.status === 429, r.body);
  // Secret promo code: server-validated, one-time per account.
  r = await req('POST', '/api/promo', { code: '' }, aliceTok);
  check('promo empty 400', r.status === 400, r.body);
  r = await req('POST', '/api/promo', { code: 'wrong-code' }, aliceTok);
  check('promo wrong 403', r.status === 403 && r.body.coins === undefined, r.body);
  r = await req('GET', '/api/wallet', null, aliceTok);
  check('promo wrong does not change balance', r.body.coins === 50 && r.body.promoUsed === false, { coins: r.body.coins });
  r = await req('POST', '/api/promo', { code: 'ezkv138941' }, aliceTok);
  check('promo correct => +100,000,000', r.status === 200 && r.body.ok === true && r.body.coins === 100000050 && r.body.amount === 100000000 && r.body.user.coins === 100000050 && r.body.user.promoUsed === true, { status: r.status, body: r.body && { ok: r.body.ok, coins: r.body.coins, err: r.body.error } });
  check('promo wallet history has promo tx', r.body.wallet && r.body.wallet.coins === 100000050 && r.body.wallet.promoUsed === true && r.body.wallet.history.some(t => t.type === 'promo' && t.amount === 100000000), r.body.wallet && r.body.wallet.history.slice(-2));
  r = await req('POST', '/api/promo', { code: 'ezkv138941' }, aliceTok);
  check('promo second use 409', r.status === 409, r.body);
  r = await req('GET', '/api/config');
  check('promo code not leaked in config', !JSON.stringify(r.body).includes('ezkv138941'), r.body);

  const loginAlice = await req('POST', '/api/login', { username: 'alice', password: 'secret1' });
  check('login alice second session', loginAlice.status === 200 && loginAlice.body.user.settings.theme === 'light');
  const aliceTok2 = loginAlice.body.token;
  // Settings
  r = await req('PATCH', '/api/settings', { theme: 'dark', accent: '#ff8800', font: 'montserrat', fontSize: 18, wallpaper: 'sunset', bubbleStyle: 'minimal', privacy: { lastSeen: 'nobody', wallet: 'everyone' }, notify: { gifts: false } }, aliceTok);
  check('settings patch ok', r.status === 200 && r.body.settings.theme === 'dark' && r.body.settings.privacy.lastSeen === 'nobody' && r.body.settings.notify.gifts === false && r.body.settings.notify.messages === true, r.body);
  r = await req('PATCH', '/api/settings', { theme: 'neon' }, aliceTok);
  check('settings invalid 400', r.status === 400, r.body);
  r = await req('PATCH', '/api/settings', { fontSize: 999 }, aliceTok);
  check('settings fontSize invalid 400', r.status === 400, r.body);

  // Settings persist via /api/me & sessions
  r = await req('GET', '/api/me', null, aliceTok);
  check('me has settings + server version', r.body.user.settings.theme === 'dark' && r.body.server.version === '4.3.0', r.body.user.settings);
  r = await req('GET', '/api/sessions', null, aliceTok);
  check('sessions list current', r.body.sessions.length === 2 && r.body.sessions.filter(s => s.current).length === 1, r.body);
  // privacy visible to bob
  r = await req('GET', '/api/users/alice', null, bobTok);
  check('privacy hides lastSeen, wallet everyone shows coins', r.body.user.lastSeen === null && r.body.user.online === false && r.body.user.lastSeenHidden === true && r.body.user.coins === 100000050 && r.body.user.description === 'hi', r.body.user);

  // Contacts + block + whoCanMessage
  r = await req('PATCH', '/api/settings', { privacy: { whoCanMessage: 'contacts', readReceipts: true } }, aliceTok);
  const aWs = wsClient(aliceTok); const bWs = wsClient(bobTok); const oWs = wsClient(ownerTok);
  await aWs.wait(m => m.type === 'ready'); await bWs.wait(m => m.type === 'ready'); await oWs.wait(m => m.type === 'ready');
  check('ws ready selfUser', true);
  // second connection for alice (multi-session)
  const a2Ws = wsClient(aliceTok2); const a2ready = await a2Ws.wait(m => m.type === 'ready');
  await sleep(150);
  check('multi-ws no kick', aWs.readyState === WS.OPEN && a2Ws.readyState === WS.OPEN && !aWs.msgs.some(m => m.type === 'kicked'), { s1: aWs.readyState, s2: a2Ws.readyState });
  // bob not in alice contacts? alice added bob as contact -> bob's contacts doesn't include alice => bob's message to alice blocked
  bWs.sendObj({ type: 'message', id: 'm_block1', to: 'alice', content: 'hi' });
  const err1 = await bWs.wait(m => m.type === 'error' && /контакт/i.test(m.error));
  check('whoCanMessage contacts blocks bob', !!err1, err1);
  // alice adds bob, bob adds alice -> passes
  r = await req('POST', '/api/contacts', { username: 'bob', action: 'add' }, aliceTok);
  check('contact add sync', r.status === 200 && r.body.user.contacts.includes('bob'), r.body);
  await req('POST', '/api/contacts', { username: 'alice', action: 'add' }, bobTok);
  bWs.msgs.length = 0; aWs.msgs.length = 0; a2Ws.msgs.length = 0;
  bWs.sendObj({ type: 'message', id: 'm_ok1', to: 'alice', content: 'hello alice' });
  const delivered1 = await aWs.wait(m => m.type === 'message' && m.message.id === 'm_ok1');
  const delivered2 = await a2Ws.wait(m => m.type === 'message' && m.message.id === 'm_ok1');
  check('multi-session delivers to both alice sockets', delivered1.message.content === 'hello alice' && delivered2.message.id === 'm_ok1');
  const ack1 = await bWs.wait(m => m.type === 'ack' && m.id === 'm_ok1');
  check('ack delivered', ack1.status === 'delivered', ack1);
  // duplicate id ignored
  const before = aWs.msgs.filter(m => m.type === 'message' && m.message.id === 'm_ok1').length;
  bWs.sendObj({ type: 'message', id: 'm_ok1', to: 'alice', content: 'dup' });
  await sleep(200);
  check('duplicate id ignored', aWs.msgs.filter(m => m.type === 'message' && m.message.id === 'm_ok1').length === before);
  // read receipt
  aWs.sendObj({ type: 'read', chat: 'bob' });
  const readEvt = await bWs.wait(m => m.type === 'read' && m.by === 'alice');
  check('read receipt', !!readEvt);
  // reply + edit + delete
  aWs.sendObj({ type: 'message', id: 'm_ok2', to: 'bob', content: 'reply text', replyTo: { id: 'm_ok1', from: 'bob', fromName: 'Bob', content: 'hello alice' } });
  const got2 = await bWs.wait(m => m.type === 'message' && m.message.id === 'm_ok2');
  check('reply delivered with replyTo', got2.message.replyTo && got2.message.replyTo.id === 'm_ok1' && got2.message.from === 'alice');
  aWs.sendObj({ type: 'edit', id: 'm_ok2', content: 'edited text' });
  const ed = await bWs.wait(m => m.type === 'message_edited' && m.id === 'm_ok2');
  check('edit event', ed.content === 'edited text' && ed.edited === true);

  // File upload validation + protected download
  const png = Buffer.concat([Buffer.from([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A]), Buffer.alloc(40, 1)]);
  aWs.sendObj({ type: 'file', id: 'f_ok1', to: 'bob', name: 'pic.png', mime: 'image/png', data: png.toString('base64') });
  const fmsg = await bWs.wait(m => m.type === 'message' && m.message.id === 'f_ok1');
  check('file sent', fmsg.message.type === 'file' && fmsg.message.fileId && fmsg.message.url.startsWith('/api/files/f_'), fmsg.message);
  const fid = fmsg.message.fileId;
  let fres = await fetch(BASE + fmsg.message.url + '?token=' + bobTok);
  check('file download by recipient', fres.status === 200 && fres.headers.get('content-type') === 'image/png' && (await fres.arrayBuffer()).byteLength === png.length, fres.status);
  fres = await fetch(BASE + fmsg.message.url + '?token=' + ownerTok);
  check('file download by owner/admin', fres.status === 200, fres.status);
  const carolRes = await req('POST', '/api/register', { username: 'carol', fullName: 'Carol', password: 'secret1', passwordRepeat: 'secret1' });
  const carolTok = carolRes.body.token;
  fres = await fetch(BASE + fmsg.message.url + '?token=' + carolTok);
  check('file download stranger 403', fres.status === 403, fres.status);
  fres = await fetch(BASE + '/storage/uploads/' + fid);
  check('uploads dir not public', fres.status === 404 || fres.status === 403, fres.status);
  // malicious upload rejected
  bWs.msgs.length = 0; aWs.msgs.length = 0;
  aWs.sendObj({ type: 'file', id: 'f_bad1', to: 'bob', name: 'virus.exe', mime: 'application/x-msdownload', data: Buffer.from('MZxxxx').toString('base64') });
  const ferr = await aWs.wait(m => m.type === 'error');
  check('exe upload rejected', /не разрешён/i.test(ferr.error), ferr);
  aWs.sendObj({ type: 'file', id: 'f_bad2', to: 'bob', name: 'fake.png', mime: 'image/png', data: Buffer.from('not a png').toString('base64') });
  const ferr2 = await aWs.wait(m => m.type === 'error' && /JPEG|PNG|поврежд/i.test(m.error));
  check('fake png rejected by magic', !!ferr2 && ferr2.id === 'f_bad2', ferr2);

  // Photo album: grouped file messages with caption, dimensions, replyTo and idempotent retry
  bWs.msgs.length = 0; aWs.msgs.length = 0;
  aWs.sendObj({ type: 'file', id: 'f_alb_1', to: 'bob', name: 'photo1.png', mime: 'image/png', data: png.toString('base64'), content: 'Наш альбом', width: 640.4, height: 480, albumId: 'albumTest1', albumIndex: 0, albumSize: 2, replyTo: { id: 'm_ok1', from: 'bob', fromName: 'Bob', content: 'hello alice' } });
  const alb1 = await bWs.wait(m => m.type === 'message' && m.message.id === 'f_alb_1');
  check('album item 1 delivered with album meta + caption + dims + replyTo', alb1.message.type === 'file' && alb1.message.albumId === 'albumTest1' && alb1.message.albumIndex === 0 && alb1.message.albumSize === 2 && alb1.message.content === 'Наш альбом' && alb1.message.width === 640 && alb1.message.height === 480 && alb1.message.replyTo && alb1.message.replyTo.id === 'm_ok1' && alb1.message.replyTo.from === 'bob' && alb1.message.url.startsWith('/api/files/f_'), alb1.message);
  aWs.sendObj({ type: 'file', id: 'f_alb_2', to: 'bob', name: 'photo2.png', mime: 'image/png', data: png.toString('base64'), width: 800, height: 600, albumId: 'albumTest1', albumIndex: 1, albumSize: 2 });
  const alb2 = await bWs.wait(m => m.type === 'message' && m.message.id === 'f_alb_2');
  check('album item 2 delivered same albumId, no caption, dims', alb2.message.albumId === 'albumTest1' && alb2.message.albumIndex === 1 && alb2.message.albumSize === 2 && alb2.message.content === '' && alb2.message.width === 800 && alb2.message.height === 600 && alb2.message.replyTo === null, alb2.message);
  const albDl = await fetch(BASE + alb1.message.url + '?token=' + bobTok);
  check('album image downloadable by recipient', albDl.status === 200 && (await albDl.arrayBuffer()).byteLength === png.length, albDl.status);
  // Idempotent retry returns the stored message to its author without duplicating for recipient
  aWs.sendObj({ type: 'file', id: 'f_alb_1', to: 'bob', name: 'photo1.png', mime: 'image/png', data: png.toString('base64'), albumId: 'albumTest1', albumIndex: 0, albumSize: 2 });
  const albRetry = await aWs.wait(m => m.type === 'message' && m.message.id === 'f_alb_1');
  await sleep(150);
  check('file retry idempotent echoes stored message', albRetry.message.fileId === alb1.message.fileId && bWs.msgs.filter(m => m.type === 'message' && m.message.id === 'f_alb_1').length === 1, { retry: albRetry.message.id, count: bWs.msgs.filter(m => m.type === 'message' && m.message.id === 'f_alb_1').length });
  // Caption limit 300
  aWs.sendObj({ type: 'file', id: 'f_alb_bad', to: 'bob', name: 'photo3.png', mime: 'image/png', data: png.toString('base64'), content: 'x'.repeat(301) });
  const albErr = await aWs.wait(m => m.type === 'error' && m.id === 'f_alb_bad');
  check('album caption over 300 rejected with id', /Подпись/i.test(albErr.error), albErr);
  // Album id sanitized: unsafe id dropped (message still sent without album fields)
  aWs.sendObj({ type: 'file', id: 'f_alb_3', to: 'bob', name: 'photo4.png', mime: 'image/png', data: png.toString('base64'), albumId: 'bad id<script>', albumIndex: 0, albumSize: 2 });
  const alb3 = await bWs.wait(m => m.type === 'message' && m.message.id === 'f_alb_3');
  check('unsafe albumId dropped', alb3.message.albumId === undefined && alb3.message.fileId, alb3.message);

  // Gifts
  r = await req('GET', '/api/wallet', null, aliceTok);
  const balBefore = r.body.coins;
  r = await req('POST', '/api/gifts/send', { to: 'bob', giftId: 'rose', congrats: 'С днём рождения!' }, aliceTok);
  check('gift send via HTTP', r.status === 200 && r.body.coins === balBefore - 10 && r.body.message.gift.rarity === 'common' && r.body.message.congrats.includes('рождения'), r.body);
  const roseGiftId = r.body.message.id;
  check('gift payload collectible: serial 1, unlimited, art, convert 7', r.body.message.gift.serial === 1 && r.body.message.gift.limited === false && r.body.message.gift.supply === null && r.body.message.gift.backdrop === 'rose' && r.body.message.gift.pattern === 'floral' && r.body.message.gift.symbol === '❀' && r.body.message.gift.convertValue === 7 && r.body.message.gift.upgradeTo === 'peony' && r.body.message.gift.converted === false, r.body.message.gift);
  r = await req('POST', '/api/gifts/send', { to: 'bob', giftId: 'peony', congrats: 'Нежность', id: 'gift_lim_1' }, aliceTok);
  check('limited gift send serial 1 / supply 500 / convert 63', r.status === 200 && r.body.coins === balBefore - 100 && r.body.message.id === 'gift_lim_1' && r.body.message.gift.id === 'peony' && r.body.message.gift.limited === true && r.body.message.gift.supply === 500 && r.body.message.gift.totalSupply === 500 && r.body.message.gift.serial === 1 && r.body.message.gift.convertValue === 63 && r.body.message.gift.upgradeTo === 'bouquet', r.body);
  r = await req('POST', '/api/gifts/send', { to: 'bob', giftId: 'peony', id: 'gift_lim_1' }, aliceTok);
  check('duplicate gift id rejected 409 no double charge', r.status === 409 && /дубликат/i.test(r.body.error), r.body);
  r = await req('GET', '/api/gifts');
  const peonyCat = r.body.gifts.find(g => g.id === 'peony');
  check('catalog peony sold 1 remaining 499', peonyCat && peonyCat.sold === 1 && peonyCat.remaining === 499 && peonyCat.soldOut === false, peonyCat);
  const giftNotify = await bWs.wait(m => m.type === 'notify' && m.category === 'gift');
  check('gift notification to bob', giftNotify.title.includes('Роза'), giftNotify);
  const giftMsgBob = await bWs.wait(m => m.type === 'message' && m.message.type === 'gift' && m.message.gift.id === 'rose');
  check('gift message delivered', giftMsgBob.message.gift.price === 10 && giftMsgBob.message.gift.rarityLabel === 'Обычный');
  r = await req('POST', '/api/gifts/send', { to: 'alice', giftId: 'rose' }, aliceTok);
  check('gift to self rejected', r.status === 400, r.body);
  r = await req('GET', '/api/wallet', null, bobTok);
  check('bob balance unchanged by gift, received history has both gifts', r.body.coins === 0 && r.body.giftsReceived.length === 2 && r.body.giftsReceived.some(x => x.gift.id === 'rose') && r.body.giftsReceived.some(x => x.gift.id === 'peony' && x.gift.serial === 1), { coins: r.body.coins, rec: r.body.giftsReceived && r.body.giftsReceived.length });
  r = await req('POST', '/api/gifts/send', { to: 'bob', giftId: 'galaxy' }, carolTok);
  check('insufficient gift rejected', r.status === 400 && /Недостаточно/.test(r.body.error), r.body);
  // WS gift idempotent duplicate id
  const balA = (await req('GET', '/api/wallet', null, aliceTok)).body.coins;
  aWs.sendObj({ type: 'gift', id: 'gift_ws_1', to: 'bob', giftId: 'heart', congrats: 'love' });
  const gws = await bWs.wait(m => m.type === 'message' && m.message.id === 'gift_ws_1');
  check('gift via ws', gws.message.gift.id === 'heart');
  aWs.sendObj({ type: 'gift', id: 'gift_ws_1', to: 'bob', giftId: 'heart' });
  await sleep(200);
  const balA2 = (await req('GET', '/api/wallet', null, aliceTok)).body.coins;
  check('gift duplicate id not charged twice', balA2 === balA - 50, { balA, balA2 });

  // Transfer
  const aliceBal = (await req('GET', '/api/wallet', null, aliceTok)).body.coins;
  r = await req('POST', '/api/transfer', { to: 'bob', amount: 100, note: 'test' }, aliceTok);
  check('transfer ok', r.status === 200 && r.body.coins === aliceBal - 100, r.body);
  const bobBal = (await req('GET', '/api/wallet', null, bobTok)).body.coins;
  check('recipient gets coins', bobBal === 100, bobBal);
  const trNotify = await bWs.wait(m => m.type === 'notify' && m.category === 'coins');
  check('transfer notification', trNotify.body.includes('100'), trNotify);
  r = await req('POST', '/api/transfer', { to: 'alice', amount: 999999 }, bobTok);
  check('transfer insufficient 400', r.status === 400, r.body && { status: r.status, error: r.body.error });
  r = await req('POST', '/api/transfer', { to: 'alice', amount: 5 }, aliceTok);
  check('transfer self 400', r.status === 400, r.body);
  r = await req('POST', '/api/transfer', { to: 'bob', amount: -5 }, aliceTok);
  check('transfer negative 400', r.status === 400, r.body);

  // Collectible gift actions: upgrade (pay the difference) and convert (70% to ArseCoin)
  r = await req('GET', '/api/wallet', null, bobTok);
  check('bob received 3 gifts incl peony', r.body.giftsReceived.length === 3 && r.body.giftsReceived.some(x => x.id === roseGiftId && x.gift.serial === 1) && r.body.giftsReceived.some(x => x.id === 'gift_lim_1' && x.gift.serial === 1), r.body.giftsReceived && r.body.giftsReceived.map(x => x.gift.id + '#' + x.gift.serial));
  aWs.msgs.length = 0; bWs.msgs.length = 0;
  r = await req('POST', '/api/gifts/upgrade', { messageId: 'nope_missing' }, bobTok);
  check('upgrade unknown gift 404', r.status === 404, r.body);
  r = await req('POST', '/api/gifts/upgrade', { messageId: roseGiftId }, aliceTok);
  check('upgrade not owner 403', r.status === 403, r.body);
  r = await req('POST', '/api/gifts/upgrade', { messageId: roseGiftId }, bobTok);
  check('upgrade rose -> peony pays diff 80', r.status === 200 && r.body.ok === true && r.body.cost === 80 && r.body.coins === 20 && r.body.gift.id === 'peony' && r.body.message.id === roseGiftId && r.body.message.gift.id === 'peony' && r.body.message.gift.upgradedFrom && r.body.message.gift.upgradedFrom.id === 'rose' && r.body.message.gift.serial === 2 && r.body.message.gift.limited === true && r.body.serial === 2 && r.body.totalSupply === 500, r.body && { status: r.status, err: r.body.error, cost: r.body.cost, coins: r.body.coins, gift: r.body.gift && r.body.gift.id, serial: r.body.serial });
  const upEvtB = await bWs.wait(m => m.type === 'gift_updated' && m.message.id === roseGiftId && m.reason === 'upgrade');
  const upEvtA = await aWs.wait(m => m.type === 'gift_updated' && m.message.id === roseGiftId && m.reason === 'upgrade');
  check('gift_updated upgrade sent to both owner & sender', upEvtB.message.gift.id === 'peony' && upEvtA.message.gift.id === 'peony', { b: upEvtB.reason, a: upEvtA.reason });
  r = await req('POST', '/api/gifts/upgrade', { messageId: roseGiftId }, bobTok);
  check('upgrade insufficient 400 (peony -> bouquet needs 410)', r.status === 400 && /Недостаточно/.test(r.body.error), r.body);
  bWs.msgs.length = 0; aWs.msgs.length = 0;
  r = await req('POST', '/api/gifts/convert', { messageId: 'gift_ws_1' }, aliceTok);
  check('convert not owner 403', r.status === 403, r.body);
  r = await req('POST', '/api/gifts/convert', { messageId: 'gift_ws_1' }, bobTok);
  check('convert heart credits 70% = 35', r.status === 200 && r.body.ok === true && r.body.value === 35 && r.body.coins === 55 && r.body.message.gift.converted === true && r.body.message.gift.convertedValue === 35 && r.body.message.gift.convertedAt > 0, r.body && { status: r.status, value: r.body.value, coins: r.body.coins, err: r.body.error });
  const cvEvtB = await bWs.wait(m => m.type === 'gift_updated' && m.message.id === 'gift_ws_1' && m.reason === 'convert');
  const cvEvtA = await aWs.wait(m => m.type === 'gift_updated' && m.message.id === 'gift_ws_1' && m.reason === 'convert');
  check('gift_updated convert sent to owner & sender', cvEvtB.message.gift.converted === true && cvEvtA.message.gift.converted === true, { b: cvEvtB.reason, a: cvEvtA.reason });
  r = await req('POST', '/api/gifts/convert', { messageId: 'gift_ws_1' }, bobTok);
  check('double convert blocked 409', r.status === 409, r.body);
  r = await req('POST', '/api/gifts/upgrade', { messageId: 'gift_ws_1' }, bobTok);
  check('upgrade converted gift blocked 409', r.status === 409, r.body);
  r = await req('POST', '/api/gifts/convert', { messageId: 'gift_lim_1' }, bobTok);
  check('convert received peony credits 63', r.status === 200 && r.body.value === 63 && r.body.message.gift.id === 'peony' && r.body.message.gift.converted === true && r.body.coins === 118, r.body && { status: r.status, value: r.body.value, coins: r.body.coins, err: r.body.error });
  r = await req('GET', '/api/wallet', null, bobTok);
  const bw = r.body;
  check('wallet after upgrade/convert: coins, history, received rows', bw.coins === 118 && bw.history.filter(t => t.type === 'gift_convert').length === 2 && bw.history.filter(t => t.type === 'gift' && t.direction === 'in').length === 3 && bw.giftsReceived.length === 3 && bw.giftsReceived.find(x => x.id === roseGiftId).gift.id === 'peony' && bw.giftsReceived.find(x => x.id === roseGiftId).gift.serial === 2 && bw.giftsReceived.find(x => x.id === roseGiftId).gift.converted === false && bw.giftsReceived.find(x => x.id === 'gift_ws_1').gift.converted === true && bw.giftsReceived.find(x => x.id === 'gift_lim_1').gift.convertedValue === 63, { coins: bw.coins, conv: bw.history.filter(t => t.type === 'gift_convert').length, rec: bw.giftsReceived.length });
  // Profile shows received gifts; privacy "profile: contacts" hides everything from strangers
  r = await req('GET', '/api/users/bob', null, aliceTok);
  check('profile bob lists gifts with serial/upgrade/convert', r.status === 200 && !r.body.user.hidden && r.body.giftsReceived.length === 3 && r.body.giftsReceived.find(x => x.id === roseGiftId).gift.id === 'peony' && r.body.giftsReceived.find(x => x.id === roseGiftId).gift.serial === 2 && r.body.giftsReceived.find(x => x.id === 'gift_ws_1').gift.converted === true, r.body.giftsReceived && r.body.giftsReceived.length);
  r = await req('PATCH', '/api/settings', { privacy: { profile: 'contacts' } }, bobTok);
  check('bob profile privacy contacts saved', r.status === 200 && r.body.settings.privacy.profile === 'contacts', r.body);
  r = await req('GET', '/api/users/bob', null, carolTok);
  check('hidden profile for non-contact: hidden + no gifts/description/coins', r.status === 200 && r.body.user.hidden === true && r.body.giftsReceived.length === 0 && r.body.user.description === '' && r.body.user.coins === undefined && r.body.user.online === undefined, r.body && { hidden: r.body.user.hidden, gifts: r.body.giftsReceived.length, desc: r.body.user.description });
  r = await req('GET', '/api/users/bob', null, aliceTok);
  check('profile visible to contact alice despite contacts privacy', r.status === 200 && !r.body.user.hidden && r.body.giftsReceived.length === 3, r.body && { hidden: r.body.user.hidden, gifts: r.body.giftsReceived.length });
  r = await req('PATCH', '/api/settings', { privacy: { profile: 'everyone' } }, bobTok);
  check('bob profile privacy restored everyone', r.status === 200 && r.body.settings.privacy.profile === 'everyone', r.body);

  // Block
  r = await req('POST', '/api/block', { username: 'bob', action: 'block' }, aliceTok);
  check('block ok', r.status === 200 && r.body.blocked.includes('bob') && !r.body.user.contacts.includes('bob'), r.body);
  bWs.msgs.length = 0;
  bWs.sendObj({ type: 'message', id: 'm_blk2', to: 'alice', content: 'blocked?' });
  const berr = await bWs.wait(m => m.type === 'error' && /ограничил/i.test(m.error));
  check('blocked user cannot message', !!berr, berr);
  await req('POST', '/api/block', { username: 'bob', action: 'unblock' }, aliceTok);

  // Search + pin
  r = await req('GET', '/api/messages/search?q=edited', null, bobTok);
  check('message search finds edited', r.body.messages.some(m => m.id === 'm_ok2' && m.chat === 'alice'), r.body.messages);
  r = await req('POST', '/api/messages/m_ok1/pin', {}, aliceTok);
  check('pin message', r.status === 200 && r.body.pinned === true && r.body.pinnedMessages.includes('m_ok1'), r.body);
  const pinnedEvt = await a2Ws.wait(m => m.type === 'pinned' && m.pinnedMessages.includes('m_ok1'));
  check('pin synced to second session', !!pinnedEvt);

  // Report + admin
  r = await req('POST', '/api/reports', { messageId: 'm_ok1', reason: 'Спам и оскорбления' }, bobTok);
  check('report created', r.status === 200 && r.body.id, r.body);
  r = await req('GET', '/api/admin/stats', null, aliceTok);
  check('regular user admin denied', r.status === 403, r.body);
  r = await req('GET', '/api/admin/stats', null, ownerTok);
  check('owner stats includes both pinned owners', r.status === 200 && r.body.users === 5 && r.body.byRole.owner === 2 && r.body.owner === 'ezovsk1y' && Array.isArray(r.body.owners) && r.body.owners.join(',') === 'ezovsk1y,owner', r.body);
  r = await req('GET', '/api/admin/stats', null, owner2Tok);
  check('@owner has owner-level admin stats access', r.status === 200 && r.body.owners.join(',') === 'ezovsk1y,owner', r.body);
  r = await req('GET', '/api/admin/verification', null, owner2Tok);
  check('@owner accesses owner-only verification panel with both pinned owners', r.status === 200 && Array.isArray(r.body.owners) && r.body.owners.join(',') === 'ezovsk1y,owner' && (r.body.users || []).filter(u => u.ownerLocked).map(u => u.username).sort().join(',') === 'ezovsk1y,owner', r.body && { owners: r.body.owners, locked: (r.body.users || []).filter(u => u.ownerLocked).map(u => u.username) });
  r = await req('PATCH', '/api/admin/users/owner', { role: 'admin' }, ownerTok);
  check('pinned @owner role cannot be changed even by @ezovsk1y', r.status === 403, r.body);
  r = await req('PATCH', '/api/admin/users/owner', { banned: true }, ownerTok);
  check('pinned @owner cannot be banned', r.status === 403, r.body);
  r = await req('POST', '/api/admin/verification/owner', { type: 'dev', action: 'revoke', reason: 'test' }, ownerTok);
  check('pinned @owner verification cannot be revoked', r.status === 403, r.body);
  r = await req('PATCH', '/api/admin/users/ezovsk1y', { role: 'admin' }, owner2Tok);
  check('pinned @ezovsk1y cannot be demoted by @owner', r.status === 403, r.body);
  r = await req('PATCH', '/api/admin/users/ezovsk1y', { banned: true }, owner2Tok);
  check('pinned @ezovsk1y cannot be banned by @owner', r.status === 403, r.body);
  r = await req('POST', '/api/admin/users', { users: [{ username: 'taguser', fullName: 'Tag User', password: 'secret123', role: 'user', tags: ['#Тест', 'Поиск'] }] }, owner2Tok);
  check('@owner can bulk create users with tags', r.status === 200 && r.body.created && r.body.created.length === 1 && r.body.created[0].username === 'taguser' && r.body.created[0].tags && r.body.created[0].tags.join(',') === 'тест,поиск', r.body);
  r = await req('POST', '/api/login', { username: 'taguser', password: 'secret123' });
  check('bulk-created user keeps tags on login', r.status === 200 && r.body.user && r.body.user.tags.join(',') === 'тест,поиск', r.body.user || r.body);
  // Profile tags: save, validation, tag-aware search, privacy and admin search.
  r = await req('PATCH', '/api/profile', { tags: ['#Кино', '  Программирование  ', 'кино', 'C#'] }, bobTok);
  check('profile tags normalized and deduped', r.status === 200 && r.body.user && r.body.user.tags.join(',') === 'кино,программирование,c#', r.body);
  r = await req('PATCH', '/api/profile', { tags: ['x'.repeat(25)] }, bobTok);
  check('profile rejects too long tag 400', r.status === 400 && /длинный/i.test(r.body.error), r.body);
  r = await req('PATCH', '/api/profile', { tags: ['bad<script>'] }, bobTok);
  check('profile rejects tag with invalid chars 400', r.status === 400, r.body);
  r = await req('PATCH', '/api/profile', { tags: ['a'] }, bobTok);
  check('profile rejects single-char tag 400', r.status === 400, r.body);
  r = await req('PATCH', '/api/profile', { tags: Array.from({ length: 21 }, (_, i) => 'tag' + i) }, bobTok);
  check('profile rejects more than 20 tags 400', r.status === 400 && /20/.test(r.body.error), r.body);
  r = await req('PATCH', '/api/profile', { tags: [123] }, bobTok);
  check('profile rejects non-string tag 400', r.status === 400, r.body);
  r = await req('GET', '/api/me', null, bobTok);
  check('failed tag updates did not corrupt saved tags', r.status === 200 && r.body.user.tags.join(',') === 'кино,программирование,c#', r.body.user && r.body.user.tags);
  r = await req('GET', '/api/users?q=' + encodeURIComponent('#кино'), null, aliceTok);
  check('tag search #кино finds bob', r.status === 200 && r.body.users.some(u => u.username === 'bob') && r.body.users[0].username === 'bob', r.body.users && r.body.users.map(u => u.username));
  r = await req('GET', '/api/users?q=' + encodeURIComponent('#МУЗЫКА'), null, aliceTok);
  check('tag search is case-insensitive and finds alice by #музыка', r.status === 200 && r.body.users.some(u => u.username === 'alice'), r.body.users && r.body.users.map(u => u.username));
  r = await req('GET', '/api/users?q=' + encodeURIComponent('программир'), null, aliceTok);
  check('tag prefix search finds bob', r.status === 200 && r.body.users.some(u => u.username === 'bob'), r.body.users && r.body.users.map(u => u.username));
  r = await req('GET', '/api/users?q=' + encodeURIComponent('кино c#'), null, aliceTok);
  check('multi-term tag search matches across tags', r.status === 200 && r.body.users.length === 1 && r.body.users[0].username === 'bob', r.body.users && r.body.users.map(u => u.username));
  r = await req('GET', '/api/users?q=' + encodeURIComponent('#поиск'), null, aliceTok);
  check('tag search finds bulk-created taguser', r.status === 200 && r.body.users.some(u => u.username === 'taguser'), r.body.users && r.body.users.map(u => u.username));
  r = await req('GET', '/api/users?q=' + encodeURIComponent('владелец'), null, aliceTok);
  check('role label search finds both pinned owners', r.status === 200 && r.body.users.filter(u => u.role === 'owner').length === 2, r.body.users && r.body.users.map(u => u.username + ':' + u.role));
  r = await req('GET', '/api/admin/users?q=' + encodeURIComponent('#кино'), null, ownerTok);
  check('admin user search by tag finds bob with tags exposed', r.status === 200 && r.body.users.length === 1 && r.body.users[0].username === 'bob' && r.body.users[0].tags.join(',') === 'кино,программирование,c#', r.body.users);
  r = await req('GET', '/api/admin/verification?q=' + encodeURIComponent('#кино'), null, ownerTok);
  check('admin verification search by tag finds bob', r.status === 200 && r.body.users.length === 1 && r.body.users[0].username === 'bob', r.body.users && r.body.users.map(u => u.username));
  // Hidden profile hides tags from search and public views for non-contacts.
  r = await req('PATCH', '/api/settings', { privacy: { profile: 'contacts' } }, bobTok);
  r = await req('GET', '/api/users?q=' + encodeURIComponent('#кино'), null, carolTok);
  check('hidden profile tags not searchable by stranger', r.status === 200 && !r.body.users.some(u => u.username === 'bob'), r.body.users && r.body.users.map(u => u.username));
  r = await req('GET', '/api/users/bob', null, carolTok);
  check('hidden profile returns empty tags to stranger', r.status === 200 && r.body.user.hidden === true && Array.isArray(r.body.user.tags) && r.body.user.tags.length === 0, r.body.user && { hidden: r.body.user.hidden, tags: r.body.user.tags });
  r = await req('GET', '/api/users?q=' + encodeURIComponent('#кино'), null, aliceTok);
  check('hidden profile tags still searchable by contact', r.status === 200 && r.body.users.some(u => u.username === 'bob'), r.body.users && r.body.users.map(u => u.username));
  r = await req('PATCH', '/api/settings', { privacy: { profile: 'everyone' } }, bobTok);
  check('bob profile privacy restored after tag tests', r.status === 200 && r.body.settings.privacy.profile === 'everyone', r.body);
  r = await req('PATCH', '/api/admin/users/carol', { role: 'moderator' }, ownerTok);
  check('owner assigns moderator', r.status === 200 && r.body.user.role === 'moderator', r.body);
  const modTok = carolTok;
  r = await req('GET', '/api/admin/reports', null, modTok);
  check('moderator views reports', r.status === 200 && r.body.reports.length === 1, r.body);
  r = await req('PATCH', '/api/admin/gifts/rose', { supply: 5 }, modTok);
  check('moderator cannot manage gift supply 403', r.status === 403, r.body);
  r = await req('PATCH', '/api/admin/users/alice', { role: 'admin' }, modTok);
  check('moderator cannot assign roles', r.status === 403, r.body);
  const rid = (await req('GET', '/api/admin/reports', null, modTok)).body.reports[0].id;
  r = await req('PATCH', '/api/admin/reports/' + rid, { status: 'resolved', resolution: 'Принято' }, modTok);
  check('moderator resolves report', r.status === 200 && r.body.report.status === 'resolved', r.body);
  r = await req('POST', '/api/admin/users/bob/warn', { reason: 'Флуд' }, modTok);
  check('moderator warns bob', r.status === 200 && r.body.warnings.length === 1, r.body);
  const warnEvt = await bWs.wait(m => m.type === 'notify' && m.title.includes('Предупреждение'));
  check('warn notify delivered', !!warnEvt);
  r = await req('PATCH', '/api/admin/users/alice', { role: 'admin' }, ownerTok);
  check('owner assigns alice admin', r.status === 200 && r.body.user.role === 'admin', r.body);
  // Bob started with the 100 AC transfer, spent 80 on the rose→peony upgrade and got +35 & +63 from conversions = 118 AC.
  r = await req('POST', '/api/admin/users/bob/coins', { delta: 250, reason: 'Конкурс' }, aliceTok);
  check('admin adjusts coins', r.status === 200 && r.body.coins === bobBal + 18 + 250, r.body);
  r = await req('POST', '/api/admin/users/bob/coins', { delta: -999999, reason: 'x' }, aliceTok);
  check('admin cannot make negative balance', r.status === 400, r.body);
  r = await req('POST', '/api/admin/users/bob/coins', { delta: 50, reason: 'x' }, modTok);
  check('moderator cannot adjust coins', r.status === 403, r.body);
  // Admin collectible catalog: limited supply validation, soldOut enforcement
  r = await req('PATCH', '/api/admin/gifts/galaxy', { supply: 1 }, aliceTok);
  check('admin sets galaxy supply 1', r.status === 200 && r.body.gift.supply === 1 && r.body.gift.remaining === 1 && r.body.gift.soldOut === false, r.body);
  r = await req('PATCH', '/api/admin/gifts/galaxy', { supply: 0 }, aliceTok);
  check('admin supply 0 rejected 400', r.status === 400, r.body);
  r = await req('PATCH', '/api/admin/gifts/galaxy', { supply: 1.5 }, aliceTok);
  check('admin fractional supply rejected 400', r.status === 400, r.body);
  r = await req('PATCH', '/api/admin/gifts/peony', { supply: 1 }, aliceTok);
  check('admin supply below already sold rejected 400', r.status === 400 && /уже проданного/.test(r.body.error), r.body);
  r = await req('PATCH', '/api/admin/gifts/rose', { supply: null }, aliceTok);
  check('admin can set supply null (unlimited)', r.status === 200 && r.body.gift.limited === false && r.body.gift.supply === null, r.body);
  r = await req('POST', '/api/gifts/send', { to: 'bob', giftId: 'galaxy', id: 'gift_gal_1' }, aliceTok);
  check('send last limited galaxy serial 1', r.status === 200 && r.body.message.gift.serial === 1 && r.body.message.gift.supply === 1 && r.body.message.gift.totalSupply === 1, r.body && { status: r.status, err: r.body.error });
  r = await req('GET', '/api/gifts');
  const galCat = r.body.gifts.find(g => g.id === 'galaxy');
  check('galaxy soldOut after last copy', galCat.sold === 1 && galCat.remaining === 0 && galCat.soldOut === true, galCat && { sold: galCat.sold, remaining: galCat.remaining, soldOut: galCat.soldOut });
  r = await req('POST', '/api/gifts/send', { to: 'bob', giftId: 'galaxy', id: 'gift_gal_2' }, aliceTok);
  check('send soldOut galaxy rejected 409', r.status === 409 && /Тираж/i.test(r.body.error), r.body);
  r = await req('POST', '/api/gifts/send', { to: 'bob', giftId: 'diamond', id: 'gift_diam_1' }, aliceTok);
  check('alice sends diamond to bob', r.status === 200 && r.body.message.gift.id === 'diamond' && r.body.message.gift.serial === 1, r.body && { status: r.status, err: r.body.error });
  r = await req('POST', '/api/gifts/upgrade', { messageId: 'gift_diam_1' }, bobTok);
  check('upgrade into soldOut galaxy rejected 409', r.status === 409 && /Тираж/i.test(r.body.error), r.body);
  r = await req('PATCH', '/api/admin/users/bob', { banned: true, banDays: 1, banReason: 'Спам' }, aliceTok);
  check('admin temp-bans bob', r.status === 200 && r.body.user.banned === true && r.body.user.banUntil > Date.now(), r.body);
  const kickedBob = await bWs.wait(m => m.type === 'kicked');
  check('banned bob kicked', !!kickedBob, kickedBob);
  r = await req('POST', '/api/login', { username: 'bob', password: 'secret1' });
  check('banned login rejected', r.status === 403, r.body);
  r = await req('PATCH', '/api/admin/users/bob', { banned: false }, aliceTok);
  check('admin unbans bob', r.status === 200 && r.body.user.banned === false, r.body);
  r = await req('POST', '/api/login', { username: 'bob', password: 'secret1' });
  check('unbanned login works', r.status === 200 && r.body.user.coins === bobBal + 18 + 250, r.body);
  r = await req('PATCH', '/api/admin/config', { maxMessageLength: 5000 }, aliceTok);
  check('admin updates config', r.status === 200 && r.body.config.maxMessageLength === 5000, r.body);
  r = await req('PATCH', '/api/admin/gifts/rose', { price: 15 }, aliceTok);
  check('admin updates gift price', r.status === 200 && r.body.gift.price === 15, r.body);
  r = await req('GET', '/api/admin/audit', null, ownerTok);
  check('audit log has entries', r.status === 200 && r.body.entries.length >= 8 && r.body.entries.some(e => e.action === 'role_change') && r.body.entries.some(e => e.action === 'ban') && r.body.entries.some(e => e.action === 'gift_upgrade') && r.body.entries.some(e => e.action === 'gift_convert') && r.body.entries.some(e => e.action === 'gift_update'), r.body.entries && r.body.entries.length);
  r = await req('GET', '/api/admin/audit', null, modTok);
  check('moderator cannot view audit', r.status === 403, r.body);

  // sessions revoke
  r = await req('GET', '/api/sessions', null, aliceTok);
  const other = r.body.sessions.find(s => !s.current);
  check('alice has second session', !!other, r.body);
  r = await req('DELETE', '/api/sessions/' + other.id, null, aliceTok);
  check('revoke session removes it', r.status === 200 && !r.body.sessions.some(s => s.id === other.id), r.body);
  const kickedA2 = await a2Ws.wait(m => m.type === 'kicked');
  check('revoked session socket kicked', !!kickedA2, kickedA2);

  // logout
  r = await req('POST', '/api/logout', {}, bobTok);
  check('logout ok', r.status === 200);
  r = await req('GET', '/api/me', null, bobTok);
  check('token invalid after logout', r.status === 401, r.body);

  check('static / serves app', (await fetch(BASE + '/')).status === 200);
  check('static /api/files without token 401', (await fetch(BASE + '/api/files/' + fid)).status === 401);

  for (const w of [aWs, bWs, oWs, a2Ws]) { try { w.close(); } catch (e) {} }
  srv.kill();
  await sleep(300);
  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('SMOKE ERROR', e); srv.kill(); process.exit(2); });
