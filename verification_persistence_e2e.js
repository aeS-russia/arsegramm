'use strict';
/* Arsegramm 4.3.0: Owner/DEV/Verified/Organization verification system,
   logout semantics, persistence, restart and corruption recovery tests. */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const WS = require(path.join(ROOT, 'server/node_modules/ws'));
const PORT = Number(process.env.VERIFY_TEST_PORT || 8141);
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_ROOT = path.join(os.tmpdir(), 'arsegramm_v42_verify_' + process.pid);
const MIG_DATA_ROOT = path.join(os.tmpdir(), 'arsegramm_v42_migrate_' + process.pid);
const MIG_PORT = PORT + 1;
const MIG_BASE = 'http://127.0.0.1:' + MIG_PORT;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra)); }
}

function startServer(dataRoot, port) {
  const srv = spawn(process.execPath, [path.join(ROOT, 'server/server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), HOST: '127.0.0.1', ARSEGRAMM_DATA_ROOT: dataRoot, ARSEGRAMM_NO_OPEN: '1' }),
    cwd: path.join(ROOT, 'server'), stdio: ['ignore', 'pipe', 'pipe']
  });
  srv.log = '';
  srv.stdout.on('data', d => { srv.log += d; });
  srv.stderr.on('data', d => { srv.log += d; });
  return srv;
}
async function waitUp(base, srv) {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(base + '/api/info'); if (r.ok) return; } catch (e) {}
    await sleep(100);
  }
  throw new Error('server did not start: ' + (srv && srv.log || ''));
}
async function stopServer(srv) {
  if (!srv || srv.exitCode !== null || srv.signalCode !== null) return;
  const exited = new Promise(res => srv.once('exit', res));
  try { srv.kill('SIGTERM'); } catch (e) {}
  const timer = setTimeout(() => { try { srv.kill('SIGKILL'); } catch (e) {} }, 3000);
  await exited;
  clearTimeout(timer);
  await sleep(250);
}
async function req(base, method, p, body, token) {
  const res = await fetch(base + p, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: body !== undefined && body !== null ? JSON.stringify(body) : undefined
  });
  let j = null; try { j = await res.json(); } catch (e) {}
  return { status: res.status, body: j };
}
function api(method, p, body, token) { return req(BASE, method, p, body, token); }
async function register(username, fullName, password, extra) {
  const r = await api('POST', '/api/register', Object.assign({ username, fullName, password, passwordRepeat: password }, extra || {}));
  if (r.status !== 200) throw new Error('register ' + username + ' failed: ' + JSON.stringify(r));
  return r.body;
}
async function login(username, password) {
  const r = await api('POST', '/api/login', { username, password });
  if (r.status !== 200) throw new Error('login ' + username + ' failed: ' + JSON.stringify(r));
  return r.body;
}
function wsClient(base, token) {
  const ws = new WS(base.replace('http', 'ws') + '/ws');
  const msgs = [], waiters = [];
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString());
    msgs.push(m);
    for (const w of waiters.slice()) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  ws.wait = (pred, ms = 3500) => new Promise((resolve, reject) => {
    const found = msgs.find(pred); if (found) return resolve(found);
    const w = { pred, resolve }; waiters.push(w);
    setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reject(new Error('ws timeout')); } }, ms);
  });
  ws.sendObj = o => ws.send(JSON.stringify(o));
  ws.on('open', () => ws.sendObj({ type: 'auth', token }));
  ws.msgs = msgs;
  return ws;
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(password, salt, 64).toString('hex');
}
function listBackups(root) {
  const dir = path.join(root, 'data', 'backups');
  try { return fs.readdirSync(dir).filter(n => n.startsWith('backup-')).sort(); } catch (e) { return []; }
}

(async () => {
  fs.rmSync(DATA_ROOT, { recursive: true, force: true });
  fs.rmSync(MIG_DATA_ROOT, { recursive: true, force: true });
  let srv = startServer(DATA_ROOT, PORT);
  let wsList = [];
  try {
    await waitUp(BASE, srv);
    let r = await api('GET', '/api/info');
    check('server reports version 4.3.0', r.status === 200 && r.body.version === '4.3.0' && r.body.name === 'Arsegramm', r.body);

    /* ---- Fresh accounts + locked Owner statuses ---- */
    const owner = await register('ezovsk1y', 'Owner', 'ownerpass');
    const ownerTok = owner.token;
    const ownerTwo = await register('owner', 'Pinned Owner Account', 'ownerpass2', { tags: ['#Владелец', 'Arsegramm'] });
    const owner2Tok = ownerTwo.token;
    const o2v = ownerTwo.user.verification || {};
    check('@owner account gets same locked Owner/DEV/Verified/Organization + lifetime premium + tags',
      ownerTwo.user.role === 'owner' && o2v.owner === true && o2v.dev === true && o2v.verified === true &&
      o2v.organization && o2v.organization.name === 'dev' && ownerTwo.user.premium.forever === true && ownerTwo.user.premium.active === true && ownerTwo.user.premiumPlan === 'owner' && ownerTwo.user.verifiedOrg === 'dev' &&
      Array.isArray(ownerTwo.user.tags) && ownerTwo.user.tags.join(',') === 'владелец,arsegramm', ownerTwo.user);
    const alice = await register('alice', 'Alice', 'secret123');
    const aliceTok = alice.token;
    const bob = await register('bob', 'Bob', 'secret123');
    let bobTok = bob.token;
    const ov = owner.user.verification || {};
    check('owner gets locked Owner + DEV + Verified + Organization badges',
      owner.user.role === 'owner' && ov.owner === true && ov.dev === true && ov.verified === true &&
      ov.organization && ov.organization.name === 'dev' && owner.user.premium.forever === true && owner.user.premium.active === true && owner.user.premiumPlan === 'owner', owner.user);
    check('fresh users have no verification statuses',
      bob.user.verification && !bob.user.verification.owner && !bob.user.verification.dev && !bob.user.verification.verified && bob.user.verification.organization === null, bob.user.verification);

    const sneaky = await register('sneaky', 'Sneaky', 'secret123', { role: 'owner', verification: { dev: true, verified: true, organization: { name: 'Fake' } }, verifiedOrg: 'Fake', premiumUntil: -1, premiumPlan: 'owner' });
    check('registration ignores client role/verification/premium fields',
      sneaky.user.role === 'user' && !sneaky.user.verification.dev && !sneaky.user.verification.verified && !sneaky.user.verification.owner &&
      sneaky.user.verification.organization === null && sneaky.user.premium.active === false && sneaky.user.premium.forever === false, sneaky.user);

    r = await api('POST', '/api/admin/users', { users: [{ username: 'evilowner', fullName: 'Evil', password: 'secret123', role: 'owner' }] }, ownerTok);
    check('bulk create rejects owner role', r.status === 400 && r.body.created.length === 0 && /роль/i.test(r.body.errors[0]), r.body);
    r = await api('POST', '/api/login', { username: 'evilowner', password: 'secret123' });
    check('no second owner account was created', r.status === 401, r.body);
    r = await api('POST', '/api/admin/users', { users: [{ username: 'admin1', fullName: 'Admin One', password: 'secret123', role: 'admin' }] }, ownerTok);
    check('owner bulk creates admin1', r.status === 200 && r.body.created.length === 1 && r.body.created[0].role === 'admin', r.body);
    const adminTok = (await login('admin1', 'secret123')).token;

    r = await api('PATCH', '/api/admin/users/bob', { role: 'owner' }, ownerTok);
    check('PATCH role owner rejected', r.status === 400, r.body);
    r = await api('PATCH', '/api/admin/users/ezovsk1y', { role: 'admin' }, ownerTok);
    check('owner cannot demote self', r.status === 403, r.body);
    r = await api('PATCH', '/api/admin/users/ezovsk1y', { banned: true }, ownerTok);
    check('owner cannot be banned', (r.status === 403 || r.status === 400) && /заблокировать/i.test(r.body.error), r.body);
    r = await api('PATCH', '/api/profile', { verification: { dev: true, verified: true, owner: true, organization: { name: 'Fake' } }, verifiedOrg: 'Fake', premiumUntil: -1 }, bobTok);
    check('profile PATCH cannot forge verification', r.status === 200 && !r.body.user.verification.dev && !r.body.user.verification.verified && !r.body.user.verification.owner && r.body.user.verification.organization === null, r.body.user.verification);

    /* ---- Owner-only access ---- */
    r = await api('GET', '/api/admin/verification', null, bobTok);
    check('regular user denied verification panel', r.status === 403, r.body);
    r = await api('POST', '/api/admin/verification/bob', { type: 'dev', action: 'grant', reason: 'self' }, bobTok);
    check('regular user denied granting verification', r.status === 403, r.body);
    r = await api('GET', '/api/admin/verification', null, adminTok);
    check('admin denied verification panel (owner only)', r.status === 403, r.body);
    r = await api('POST', '/api/admin/verification/bob', { type: 'dev', action: 'grant', reason: 'admin try' }, adminTok);
    check('admin denied granting verification', r.status === 403, r.body);
    r = await api('GET', '/api/admin/verification/history', null, adminTok);
    check('admin denied verification history', r.status === 403, r.body);

    /* ---- Validation ---- */
    r = await api('POST', '/api/admin/verification/bob', { type: 'dev', action: 'grant' }, ownerTok);
    check('missing reason rejected 400', r.status === 400, r.body);
    r = await api('POST', '/api/admin/verification/bob', { type: 'gold', action: 'grant', reason: 'x1' }, ownerTok);
    check('unknown verification type rejected 400', r.status === 400, r.body);
    r = await api('POST', '/api/admin/verification/bob', { type: 'owner', action: 'grant', reason: 'x1' }, ownerTok);
    check('owner type cannot be granted via API', r.status === 400, r.body);
    r = await api('POST', '/api/admin/verification/ezovsk1y', { type: 'dev', action: 'revoke', reason: 'x1' }, ownerTok);
    check('owner statuses protected from API changes', r.status === 403, r.body);
    r = await api('POST', '/api/admin/verification/owner', { type: 'dev', action: 'revoke', reason: 'x1' }, ownerTok);
    check('@owner statuses protected from API changes by @ezovsk1y', r.status === 403, r.body);
    r = await api('POST', '/api/admin/verification/ezovsk1y', { type: 'verified', action: 'revoke', reason: 'x1' }, owner2Tok);
    check('@ezovsk1y statuses protected from API changes by @owner', r.status === 403, r.body);
    r = await api('PATCH', '/api/admin/users/ezovsk1y', { role: 'moderator' }, owner2Tok);
    check('@owner cannot demote pinned @ezovsk1y', r.status === 403, r.body);
    r = await api('PATCH', '/api/admin/users/ezovsk1y', { banned: true }, owner2Tok);
    check('pinned owner cannot be banned via API', r.status === 403 && /заблокировать/i.test(r.body.error), r.body);
    r = await api('PATCH', '/api/admin/users/owner', { role: 'admin' }, ownerTok);
    check('@ezovsk1y cannot demote pinned @owner', r.status === 403, r.body);
    r = await api('PATCH', '/api/admin/users/owner', { banned: true }, ownerTok);
    check('pinned @owner cannot be banned via API', r.status === 403 && /заблокировать/i.test(r.body.error), r.body);
    r = await api('GET', '/api/admin/verification', null, owner2Tok);
    check('@owner opens owner-only verification panel with both owners listed and locked',
      r.status === 200 && r.body.owners && r.body.owners.join(',') === 'ezovsk1y,owner' &&
      (r.body.users || []).filter(u => u.ownerLocked).map(u => u.username).sort().join(',') === 'ezovsk1y,owner', r.body && { owners: r.body.owners, locked: (r.body.users || []).filter(u => u.ownerLocked).map(u => u.username) });
    r = await api('GET', '/api/admin/stats', null, owner2Tok);
    check('@owner has full admin stats access', r.status === 200 && r.body.owner === 'ezovsk1y' && r.body.owners.join(',') === 'ezovsk1y,owner', r.body && { owner: r.body.owner, owners: r.body.owners });
    r = await api('POST', '/api/admin/verification/alice', { type: 'verified', action: 'grant', reason: 'Owner account grant' }, owner2Tok);
    check('@owner can grant verification statuses', r.status === 200 && r.body.user.verification.verified === true && r.body.user.verificationRaw.verified.by === 'owner', r.body && r.body.user && r.body.user.verification);
    r = await api('POST', '/api/admin/verification/alice', { type: 'verified', action: 'revoke', reason: 'Owner account revoke' }, owner2Tok);
    check('@owner can revoke verification statuses', r.status === 200 && r.body.user.verification.verified === false, r.body && r.body.user && r.body.user.verification);
    r = await api('PATCH', '/api/admin/users/bob', { role: 'moderator' }, owner2Tok);
    check('@owner can assign roles', r.status === 200 && r.body.user.role === 'moderator', r.body && r.body.user && { role: r.body.user.role });
    r = await api('PATCH', '/api/admin/users/bob', { role: 'user' }, owner2Tok);
    check('@owner can revert roles', r.status === 200 && r.body.user.role === 'user', r.body && r.body.user && { role: r.body.user.role });
    r = await api('POST', '/api/admin/verification/bob', { type: 'dev', action: 'grant', reason: 'Core developer' }, ownerTok);
    check('grant DEV to bob', r.status === 200 && r.body.user.verification.dev === true && r.body.user.verification.verified === false && r.body.user.verificationRaw.dev.reason === 'Core developer' && r.body.user.verificationRaw.dev.by === 'ezovsk1y', r.body);
    r = await api('POST', '/api/admin/verification/bob', { type: 'verified', action: 'grant', reason: 'Identity confirmed' }, ownerTok);
    check('grant Verified to bob', r.status === 200 && r.body.user.verification.verified === true && r.body.user.verification.dev === true, r.body);
    r = await api('POST', '/api/admin/verification/bob', { type: 'organization', action: 'grant', reason: 'Partner', orgName: 'X' }, ownerTok);
    check('organization short name rejected 400', r.status === 400, r.body);
    r = await api('POST', '/api/admin/verification/bob', { type: 'organization', action: 'grant', reason: 'Partner', orgName: 'Acme Labs', orgWebsite: 'acme.example' }, ownerTok);
    check('organization invalid website rejected 400', r.status === 400, r.body);
    r = await api('POST', '/api/admin/verification/bob', { type: 'organization', action: 'grant', reason: 'Partner', orgName: 'Acme Labs', orgDescription: 'Verified partner team', orgWebsite: 'https://acme.example', orgLogo: 'x' }, ownerTok);
    check('grant Organization with name/description/website', r.status === 200 && r.body.user.verification.organization && r.body.user.verification.organization.name === 'Acme Labs' && r.body.user.verification.organization.description === 'Verified partner team' && r.body.user.verification.organization.website === 'https://acme.example' && r.body.user.verificationRaw.organization.active === true, r.body);
    r = await api('POST', '/api/admin/verification/nobody', { type: 'dev', action: 'grant', reason: 'Nope' }, ownerTok);
    check('nonexistent user returns 404', r.status === 404, r.body);

    /* ---- Public profile + realtime sync + history ---- */
    r = await api('GET', '/api/users/bob', null, aliceTok);
    const bv = (r.body.user && r.body.user.verification) || {};
    check('public profile exposes distinct DEV, Verified and Organization statuses',
      r.status === 200 && bv.dev === true && bv.verified === true && bv.organization && bv.organization.name === 'Acme Labs' && bv.organization.description === 'Verified partner team' && bv.organization.website === 'https://acme.example' && bv.owner === false &&
      r.body.user.verified && r.body.user.verified.verified === true && r.body.user.verified.org === 'Acme Labs', r.body.user);

    const bobWs = wsClient(BASE, bobTok); wsList.push(bobWs);
    await bobWs.wait(m => m.type === 'ready');
    r = await api('POST', '/api/admin/verification/bob', { type: 'verified', action: 'revoke', reason: 'Review expired' }, ownerTok);
    check('revoke Verified leaves DEV and Organization intact', r.status === 200 && r.body.user.verification.verified === false && r.body.user.verification.dev === true && r.body.user.verification.organization.name === 'Acme Labs' && r.body.user.verificationRaw.verified.active === false, r.body);
    const upd = await bobWs.wait(m => m.type === 'user_updated' && m.user && m.user.username === 'bob' && m.user.verification && m.user.verification.verified === false);
    check('revocation broadcast updates live sockets', !!upd && upd.user.verification.dev === true);
    const notif = await bobWs.wait(m => m.type === 'notify' && m.category === 'account' && /Verified/.test(String(m.body)) && /отозван/i.test(String(m.body)));
    check('target receives verification notification with reason', !!notif && /Review expired/.test(notif.body), notif);

    r = await api('GET', '/api/admin/verification/history?username=bob&limit=20', null, ownerTok);
    const hist = (r.body && r.body.entries) || [];
    check('history lists all verification actions newest first with actor/reason',
      r.status === 200 && hist.length === 4 &&
      hist[0].action === 'verification_revoke' && hist[0].type === 'verified' && hist[0].reason === 'Review expired' && hist[0].actor === 'ezovsk1y' && hist[0].target === 'bob' &&
      hist[1].action === 'verification_grant' && hist[1].type === 'organization' && hist[1].reason === 'Partner' && hist[1].orgName === 'Acme Labs' && hist[1].orgWebsite === 'https://acme.example' &&
      hist[2].type === 'verified' && hist[3].type === 'dev', hist);
    r = await api('GET', '/api/admin/verification?q=bob', null, ownerTok);
    check('owner verification panel returns user, statuses and history',
      r.status === 200 && r.body.users.length === 1 && r.body.users[0].username === 'bob' && r.body.users[0].ownerLocked === false && r.body.users.length === 1 && r.body.history.length === 6 && r.body.history.some(h => h.target === 'alice' && h.actor === 'owner') && r.body.owner === 'ezovsk1y' && r.body.owners.join(',') === 'ezovsk1y,owner', r.body && { users: r.body.users && r.body.users.length, hist: r.body.history && r.body.history.length });
    r = await api('GET', '/api/admin/verification', null, ownerTok);
    const ownerRow = (r.body.users || []).find(u => u.username === 'ezovsk1y');
    check('owner row is marked locked in panel', !!ownerRow && ownerRow.ownerLocked === true && ownerRow.verification.dev === true && ownerRow.verification.verified === true && ownerRow.verification.organization.name === 'dev', ownerRow);
    r = await api('GET', '/api/admin/audit?limit=100', null, ownerTok);
    check('audit log contains verification actions', r.status === 200 && r.body.entries.some(e => e.action === 'verification_grant') && r.body.entries.some(e => e.action === 'verification_revoke'), r.body.entries && r.body.entries.slice(0, 8));

    /* ---- Data that must survive logout: coins/premium, gifts, messages, settings, contacts, verification ---- */
    r = await api('POST', '/api/promo', { code: 'ezkv138941' }, ownerTok);
    check('owner activates promo for test funds', r.status === 200 && r.body.coins === 100000000, r.body);
    r = await api('POST', '/api/transfer', { to: 'bob', amount: 20100, note: 'test funds' }, ownerTok);
    check('owner transfers 20100 AC to bob', r.status === 200, r.body);
    r = await api('POST', '/api/premium/buy', { plan: 'year' }, bobTok);
    check('bob buys 1-year Arse Premium', r.status === 200 && r.body.coins === 100 && r.body.premium.active === true && r.body.premium.plan === 'year' && r.body.premium.until > Date.now(), r.body && { coins: r.body.coins, premium: r.body.premium });
    const premiumUntil = r.body.premium.until;
    r = await api('POST', '/api/gifts/send', { to: 'alice', giftId: 'rose', congrats: 'From Bob' }, bobTok);
    check('bob sends rose gift to alice', r.status === 200 && r.body.coins === 90 && r.body.message.gift.id === 'rose', r.body && { coins: r.body.coins, err: r.body.error });
    r = await api('PATCH', '/api/settings', { theme: 'dark', accent: '#ff8800', notifications: false, privacy: { wallet: 'everyone' } }, bobTok);
    check('bob updates settings', r.status === 200 && r.body.settings.theme === 'dark' && r.body.settings.accent === '#ff8800' && r.body.settings.privacy.wallet === 'everyone', r.body && r.body.settings);
    r = await api('POST', '/api/contacts', { username: 'alice', action: 'add' }, bobTok);
    check('bob adds alice to contacts', r.status === 200 && r.body.user.contacts.includes('alice'), r.body && r.body.user && r.body.user.contacts);
    bobWs.sendObj({ type: 'message', id: 'm_persist_1', to: 'alice', content: 'persist me after logout' });
    await bobWs.wait(m => m.type === 'ack' && m.id === 'm_persist_1');
    r = await api('PATCH', '/api/profile', { description: 'Bob persisted bio', tags: ['#Кино', 'Тест'] }, bobTok);
    check('bob updates profile description and tags', r.status === 200 && r.body.user.description === 'Bob persisted bio' && r.body.user.tags.join(',') === 'кино,тест', r.body && r.body.user && { description: r.body.user.description, tags: r.body.user.tags });

    r = await api('GET', '/api/me', null, bobTok);
    const before = r.body && r.body.user;
    check('bob /api/me snapshot before logout',
      r.status === 200 && before.coins === 90 && before.premium.plan === 'year' && before.premium.until === premiumUntil && before.verification.dev === true && before.verification.verified === false && before.verification.organization.name === 'Acme Labs' &&
      before.settings.theme === 'dark' && before.contacts.includes('alice') && before.description === 'Bob persisted bio' && before.tags.join(',') === 'кино,тест', before);

    r = await api('POST', '/api/logout', {}, bobTok);
    check('logout succeeds', r.status === 200, r.body);
    const loggedOutBobTok = bobTok;
    r = await api('GET', '/api/me', null, bobTok);
    check('logged-out token is rejected', r.status === 401, r.body);
    await sleep(150);
    r = await api('POST', '/api/login', { username: 'bob', password: 'secret123' });
    check('bob can log in again after logout', r.status === 200 && r.body.token && r.body.token !== loggedOutBobTok, r.body && { status: r.status });
    bobTok = r.body.token;
    r = await api('GET', '/api/me', null, bobTok);
    const after = r.body && r.body.user;
    check('logout kept account, verification, premium, coins, contacts, settings and profile',
      r.status === 200 && after.coins === 90 && after.premium.plan === 'year' && after.premium.until === premiumUntil && after.verification.dev === true && after.verification.verified === false && after.verification.organization.name === 'Acme Labs' &&
      after.settings.theme === 'dark' && after.settings.accent === '#ff8800' && after.settings.notifications === false && after.settings.privacy.wallet === 'everyone' &&
      after.contacts.includes('alice') && after.description === 'Bob persisted bio' && after.tags.join(',') === 'кино,тест', after);
    r = await api('GET', '/api/messages?with=alice&limit=100', null, bobTok);
    check('messages kept after logout/relogin', r.status === 200 && r.body.messages.some(m => m.id === 'm_persist_1' && m.content === 'persist me after logout'), r.body && r.body.messages);
    r = await api('GET', '/api/wallet', null, bobTok);
    check('wallet kept after logout/relogin: 90 AC, premium + gift coin history, sent gift',
      r.status === 200 && r.body.coins === 90 && r.body.history.some(t => t.type === 'premium') && r.body.history.some(t => t.type === 'gift') && r.body.giftsSent && r.body.giftsSent.some(g => g.gift && g.gift.id === 'rose' && String(g.to).toLowerCase() === 'alice'), r.body && { coins: r.body.coins, hist: (r.body.history || []).map(t => t.type), sent: r.body.giftsSent });
    r = await api('GET', '/api/users/alice', null, bobTok);
    check('gift received by alice kept', r.status === 200 && (r.body.giftsReceived || []).some(g => g.gift && g.gift.id === 'rose' && String(g.from || '').toLowerCase() === 'bob'), r.body && r.body.giftsReceived);
    check('logged-out token stays invalid after new login', (await api('GET', '/api/me', null, loggedOutBobTok)).status === 401);

    /* ---- Storage layout + backup ---- */
    const dbFile = path.join(DATA_ROOT, 'data', 'arsegramm.sqlite');
    const usersFile = path.join(DATA_ROOT, 'data', 'users.json');
    check('SQLite database and JSON mirror exist', fs.existsSync(dbFile) && fs.statSync(dbFile).size > 0 && fs.existsSync(usersFile), { db: fs.existsSync(dbFile), json: fs.existsSync(usersFile) });
    const mirrorUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
    const mirrorBob = mirrorUsers.find(u => u.username === 'bob');
    check('JSON mirror contains latest verification, premium and tags data', !!mirrorBob && mirrorBob.verification.dev.active === true && mirrorBob.verification.organization.name === 'Acme Labs' && mirrorBob.premiumPlan === 'year' && mirrorBob.coins === 90 && mirrorBob.tags.join(',') === 'кино,тест', mirrorBob);
    r = await api('GET', '/api/admin/stats', null, ownerTok);
    check('admin stats reports SQLite + schema version + backup dir', r.status === 200 && r.body.storage.mode === 'sqlite' && r.body.storage.schemaVersion === 6 && fs.existsSync(r.body.storage.backupDir), r.body && r.body.storage);
    const backups = listBackups(DATA_ROOT);
    check('automatic backup created', backups.length >= 1, backups);

    /* ---- Restart: all data and sessions survive ---- */
    for (const w of wsList) { try { w.close(); } catch (e) {} }
    wsList = [];
    await stopServer(srv);
    srv = startServer(DATA_ROOT, PORT);
    await waitUp(BASE, srv);
    r = await api('GET', '/api/me', null, bobTok);
    check('session + data survive server restart', r.status === 200 && r.body.user.coins === 90 && r.body.user.premium.until === premiumUntil && r.body.user.verification.dev === true && r.body.user.verification.organization.name === 'Acme Labs' && r.body.user.settings.theme === 'dark' && r.body.user.contacts.includes('alice') && r.body.user.description === 'Bob persisted bio' && r.body.user.tags.join(',') === 'кино,тест', r.body && r.body.user);
    r = await api('GET', '/api/me', null, owner2Tok);
    check('@owner session + pinned statuses survive server restart', r.status === 200 && r.body.user.username === 'owner' && r.body.user.role === 'owner' && r.body.user.premium.forever === true && r.body.user.verification.dev === true && r.body.user.verification.verified === true && r.body.user.verification.organization.name === 'dev' && r.body.user.tags.join(',') === 'владелец,arsegramm', r.body && r.body.user);
    r = await api('GET', '/api/messages?with=alice&limit=100', null, bobTok);
    check('messages survive server restart', r.status === 200 && r.body.messages.some(m => m.id === 'm_persist_1'), r.body && r.body.messages);
    r = await api('POST', '/api/login', { username: 'bob', password: 'secret123' });
    check('login works after restart with persisted verification', r.status === 200 && r.body.user.verification.dev === true && r.body.user.verification.organization && r.body.user.verification.organization.name === 'Acme Labs' && r.body.user.premium.active === true && r.body.user.coins === 90, r.body && r.body.user);
    r = await api('GET', '/api/admin/verification/history?username=bob&limit=50', null, ownerTok);
    check('verification history survives restart', r.status === 200 && r.body.entries.length === 4 && r.body.entries[0].reason === 'Review expired', r.body);

    /* ---- Corruption recovery: SQLite destroyed, mirrors remain ---- */
    await stopServer(srv);
    for (const suffix of ['', '-wal', '-shm']) { try { fs.rmSync(dbFile + suffix, { force: true }); } catch (e) {} }
    fs.writeFileSync(dbFile, 'this is definitely not a valid sqlite database file', 'utf8');
    srv = startServer(DATA_ROOT, PORT);
    await waitUp(BASE, srv);
    const quarantined = fs.readdirSync(path.join(DATA_ROOT, 'data')).filter(n => n.includes('arsegramm.sqlite.corrupt-'));
    check('corrupted SQLite file was quarantined', quarantined.length >= 1, fs.readdirSync(path.join(DATA_ROOT, 'data')));
    r = await api('GET', '/api/me', null, bobTok);
    check('data fully recovered after SQLite corruption',
      r.status === 200 && r.body.user.coins === 90 && r.body.user.premium.until === premiumUntil && r.body.user.verification.dev === true && r.body.user.verification.verified === false && r.body.user.verification.organization.name === 'Acme Labs' &&
      r.body.user.settings.theme === 'dark' && r.body.user.contacts.includes('alice') && r.body.user.description === 'Bob persisted bio' && r.body.user.tags.join(',') === 'кино,тест', r.body && r.body.user);
    r = await api('GET', '/api/messages?with=alice&limit=100', null, bobTok);
    check('messages recovered after SQLite corruption', r.status === 200 && r.body.messages.some(m => m.id === 'm_persist_1'), r.body);
    r = await api('GET', '/api/admin/verification/history?username=bob&limit=50', null, ownerTok);
    check('verification history recovered after SQLite corruption', r.status === 200 && r.body.entries.length === 4 && r.body.entries[0].reason === 'Review expired', r.body);
    r = await api('GET', '/api/admin/stats', null, ownerTok);
    check('server is back on SQLite after recovery', r.status === 200 && r.body.storage.mode === 'sqlite', r.body && r.body.storage);

    /* ---- Corruption recovery: JSON mirror destroyed, SQLite remains authoritative ---- */
    await stopServer(srv);
    fs.writeFileSync(usersFile, '{broken json', 'utf8');
    srv = startServer(DATA_ROOT, PORT);
    await waitUp(BASE, srv);
    r = await api('GET', '/api/me', null, bobTok);
    check('corrupted JSON mirror does not break accounts (SQLite authoritative)',
      r.status === 200 && r.body.user.username === 'bob' && r.body.user.verification.organization.name === 'Acme Labs' && r.body.user.coins === 90, r.body && r.body.user);
    r = await api('GET', '/api/admin/verification/history?username=bob&limit=50', null, ownerTok);
    check('verification history intact when mirror is corrupt', r.status === 200 && r.body.entries.length === 4, r.body);
    await stopServer(srv);

    /* ---- Legacy v4 migration: owner bootstrap + verifiedOrg -> Organization ---- */
    fs.mkdirSync(path.join(MIG_DATA_ROOT, 'data'), { recursive: true });
    const legacyUsers = [
      { username: 'ezovsk1y', usernameLower: 'ezovsk1y', fullName: 'Owner', passwordHash: hashPassword('ownerpass'), role: 'user', coins: 500, verifiedOrg: '', createdAt: 1700000000000, lastSeen: 1700000000000 },
      { username: 'owner', usernameLower: 'owner', fullName: 'Legacy Owner Account', passwordHash: hashPassword('ownerpass2'), role: 'user', coins: 0, verifiedOrg: '', createdAt: 1700000000000, lastSeen: 1700000000000 },
      { username: 'legacybob', usernameLower: 'legacybob', fullName: 'Legacy Bob', passwordHash: hashPassword('secret123'), role: 'user', coins: 777, verifiedOrg: 'Legacy Org', createdAt: 1700000000000, lastSeen: 1700000000000 }
    ];
    fs.writeFileSync(path.join(MIG_DATA_ROOT, 'data', 'users.json'), JSON.stringify(legacyUsers, null, 2), 'utf8');
    let migSrv = startServer(MIG_DATA_ROOT, MIG_PORT);
    try {
      await waitUp(MIG_BASE, migSrv);
      let mr = await req(MIG_BASE, 'POST', '/api/login', { username: 'ezovsk1y', password: 'ownerpass' });
      const mOwner = mr.body && mr.body.user;
      check('legacy owner bootstrapped with locked owner/dev/verified/org + lifetime premium',
        mr.status === 200 && mOwner.role === 'owner' && mOwner.premium.forever === true && mOwner.premium.plan === 'owner' && mOwner.verification.owner === true && mOwner.verification.dev === true && mOwner.verification.verified === true && mOwner.verification.organization && mOwner.verification.organization.name === 'dev' && Array.isArray(mOwner.tags) && mOwner.tags.length === 0, mOwner);
      mr = await req(MIG_BASE, 'POST', '/api/login', { username: 'owner', password: 'ownerpass2' });
      const mLegacyOwner2 = mr.body && mr.body.user;
      check('legacy @owner account upgraded in place with full owner statuses + lifetime premium + default tags',
        mr.status === 200 && mLegacyOwner2.role === 'owner' && mLegacyOwner2.premium.forever === true && mLegacyOwner2.premium.plan === 'owner' && mLegacyOwner2.verification.owner === true && mLegacyOwner2.verification.dev === true && mLegacyOwner2.verification.verified === true && mLegacyOwner2.verification.organization && mLegacyOwner2.verification.organization.name === 'dev' && Array.isArray(mLegacyOwner2.tags) && mLegacyOwner2.tags.length === 0, mLegacyOwner2);
      mr = await req(MIG_BASE, 'POST', '/api/login', { username: 'legacybob', password: 'secret123' });
      const mBob = mr.body && mr.body.user;
      check('legacy verifiedOrg migrates to Organization badge, v4 zero-balance rule keeps working and tags default to []',
        mr.status === 200 && mBob.verification.organization && mBob.verification.organization.name === 'Legacy Org' && mBob.verification.dev === false && mBob.verification.verified === false && mBob.coins === 0 && Array.isArray(mBob.tags) && mBob.tags.length === 0, mBob);
      check('migration backup created before schema upgrade', listBackups(MIG_DATA_ROOT).length >= 1, listBackups(MIG_DATA_ROOT));
      mr = await req(MIG_BASE, 'GET', '/api/info');
      check('migration test server version 4.3.0', mr.status === 200 && mr.body.version === '4.3.0', mr.body);
    } finally {
      await stopServer(migSrv);
    }
  } catch (e) {
    fail++;
    console.error('TEST ERROR', e && e.stack || e);
    if (srv && srv.log) console.error('--- server log ---\n' + srv.log.slice(-2500));
  } finally {
    for (const w of wsList) { try { w.close(); } catch (e) {} }
    try { await stopServer(srv); } catch (e) {}
    try { fs.rmSync(DATA_ROOT, { recursive: true, force: true }); } catch (e) {}
    try { fs.rmSync(MIG_DATA_ROOT, { recursive: true, force: true }); } catch (e) {}
  }
  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  process.exitCode = fail ? 1 : 0;
})();
