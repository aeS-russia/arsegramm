/**
 * Arsegramm - Server (v4.3.0)
 * Node.js + ws WebSocket server. Uses only built-in modules + "ws".
 *
 * v4: multi-session WebSocket, privacy & appearance settings, contacts/blocks sync,
 * ArseCoin transfers (starting balance 0; secret promo code gives 100,000,000 AC),
 * rich gifts catalog, sessions management, reports, roles (owner/admin/moderator/user),
 * moderation & audit log, admin API, rate limiting, upload validation and access-controlled downloads.
 */
'use strict';

if (process.env.ARSEGRAMM_ENABLE_LEGACY_LOCAL_SERVER !== '1') {
  console.error('Локальный сервер Arsegramm отключён. Используйте Arsegramm Cloud: https://aeS-russia.github.io/arsegramm/');
  process.exit(1);
}


const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { WebSocketServer } = require('ws');

// Portable EXE (Node Single Executable Application) support.
let IS_SEA = false;
try { IS_SEA = require('node:sea').isSea(); } catch (e) {}

const CODE_ROOT = typeof __dirname !== 'undefined' ? path.resolve(__dirname, '..') : process.cwd();

// Minimal .env loader (no external dependencies). Existing env vars win.
function loadDotEnv(file) {
  try {
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const m = s.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    }
  } catch (e) {}
}
loadDotEnv(path.join(CODE_ROOT, '.env'));
if (IS_SEA) loadDotEnv(path.join(path.dirname(process.execPath), '.env'));

const ROOT = IS_SEA
  ? path.resolve(process.env.ARSEGRAMM_DATA_ROOT || path.join(process.env.LOCALAPPDATA || process.env.APPDATA || os.homedir(), 'Arsegramm'))
  : (process.env.ARSEGRAMM_DATA_ROOT ? path.resolve(process.env.ARSEGRAMM_DATA_ROOT) : CODE_ROOT);
const DEPLOY_DIR = IS_SEA ? path.dirname(process.execPath) : CODE_ROOT;
const EMBEDDED = (typeof global.__ARSEGRAMM_EMBEDDED_FILES__ === 'object' && global.__ARSEGRAMM_EMBEDDED_FILES__) || null;
const APP_DIR = IS_SEA ? path.join(ROOT, 'app') : path.join(CODE_ROOT, 'WEB');
const SITE_DIR = path.join(DEPLOY_DIR, 'site');
const DOWNLOADS_DIR = path.join(DEPLOY_DIR, 'downloads');
const STORAGE_DIR = path.join(ROOT, 'storage');
const ICONS_DIR = path.join(STORAGE_DIR, 'icons');
const UPLOAD_DIR = path.join(STORAGE_DIR, 'uploads');
const DATA_DIR = path.join(ROOT, 'data');
const CONFIG_DIR = path.join(ROOT, 'config');
const CONFIG_FILE = path.join(CONFIG_DIR, 'server.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const COINS_FILE = path.join(DATA_DIR, 'coins.json');
const REPORTS_FILE = path.join(DATA_DIR, 'reports.json');
const AUDIT_FILE = path.join(DATA_DIR, 'audit.json');
const FILES_FILE = path.join(DATA_DIR, 'files.json');
const GIFTS_FILE = path.join(DATA_DIR, 'gifts.json');
const GIFT_SALES_FILE = path.join(DATA_DIR, 'gift_sales.json');
const SUPPORT_FILE = path.join(DATA_DIR, 'support.json');
const DATA_DB_FILE = path.join(DATA_DIR, 'arsegramm.sqlite');
const DATA_BACKUP_DIR = path.join(DATA_DIR, 'backups');

const APP_NAME = 'Arsegramm';
const VERSION = '4.3.0';
const SCHEMA_VERSION = 6;
const OWNER_USERNAME = (process.env.ARSEGRAMM_OWNER || 'ezovsk1y').toLowerCase();
// Server-pinned owner accounts: the configured owner and the dedicated "owner" account.
// Both receive the full Owner bootstrap and protections; no client input can grant owner.
const OWNER_USERNAMES = Array.from(new Set([OWNER_USERNAME, 'owner'].filter(Boolean)));
function isPinnedOwnerUsername(value) {
  return OWNER_USERNAMES.includes(String(value || '').toLowerCase());
}
const VERIFICATION_TYPES = ['dev', 'verified', 'organization'];
const VERIFICATION_LABELS = { owner: 'Owner', dev: 'DEV', verified: 'Verified', organization: 'Organization' };

// Profile tags: user-editable, server-normalized labels used for user discovery.
const MAX_USER_TAGS = 20;
const TAG_MAX_LEN = 24;
const TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} _+.#-]*$/u;
const ROLE_SEARCH_LABELS = {
  user: 'пользователь user',
  moderator: 'модератор moderator',
  admin: 'администратор admin',
  owner: 'владелец owner'
};

// ---------------------------------------------------------------------------
// ArseCoin & gifts
// ---------------------------------------------------------------------------

const HISTORY_LIMIT = 500;
const WELCOME_COINS = 0;
const BONUS_AMOUNT = 50;
const BONUS_INTERVAL = 24 * 60 * 60 * 1000;
const RECENTLY_WINDOW = 15 * 60 * 1000;
// Secret promo code. Never sent to the client; validated only on the server.
const PROMO_CODE = process.env.ARSEGRAMM_PROMO_CODE || 'ezkv138941';
const PROMO_AMOUNT = 100000000;

// Arse Premium: server-authoritative subscription plans. Prices are in ArseCoin and are
// never trusted from the client. Owner receives lifetime Premium + verified dev org free.
const PREMIUM_PLANS = [
  { id: 'month',    label: '1 месяц',   months: 1,  days: 30,  price: 3000 },
  { id: 'half',     label: '6 месяцев', months: 6,  days: 183, price: 10000 },
  { id: 'year',     label: '1 год',     months: 12, days: 365, price: 20000 },
  { id: 'two_years',label: '2 года',    months: 24, days: 730, price: 35000 },
  { id: 'forever',  label: 'Навсегда',  months: 0,  days: 0,   price: 50000, forever: true }
];
const PREMIUM_FOREVER = -1;
const VERIFIED_ORG_OWNER = 'dev';

// Collectible catalog inspired by Telegram Star Gifts / OpenGram stargift-admin:
// every gift has a visual backdrop, pattern, model and optional limited supply ("тираж").
// upgradeTo creates real paid upgrade chains; convertValue is what the recipient receives if
// they convert a received gift back into ArseCoin (70% of the current price).
// animation is a CSS class key on the client. supply: null = unlimited, number = limited series.
const DEFAULT_GIFTS = [
  { id: 'rose',         name: 'Роза',            emoji: '🌹', price: 10,   rarity: 'common',    category: 'romance', animation: 'float',   description: 'Классический знак внимания', backdrop: 'rose',     pattern: 'floral',   symbol: '❀', model: 'flower', supply: null, upgradeTo: 'peony' },
  { id: 'coffee',       name: 'Кофе',            emoji: '☕', price: 25,   rarity: 'common',    category: 'care',    animation: 'steam',   description: 'Тёплый привет и забота', backdrop: 'mocha',    pattern: 'bubbles',  symbol: '◦', model: 'cup', supply: null, upgradeTo: 'cake' },
  { id: 'sunflower',    name: 'Подсолнух',       emoji: '🌻', price: 35,   rarity: 'common',    category: 'care',    animation: 'float',   description: 'Солнечное настроение в чате', backdrop: 'sun',      pattern: 'petals',   symbol: '✺', model: 'flower', supply: null, upgradeTo: 'bouquet' },
  { id: 'heart',        name: 'Сердце',          emoji: '💖', price: 50,   rarity: 'common',    category: 'romance', animation: 'pulse',   description: 'Искренний комплимент', backdrop: 'candy',    pattern: 'hearts',   symbol: '♥', model: 'heart', supply: null, upgradeTo: 'teddy' },
  { id: 'love_letter',  name: 'Письмо любви',    emoji: '💌', price: 75,   rarity: 'rare',      category: 'romance', animation: 'float',   description: 'Признание в конверте с печатью', backdrop: 'letter',   pattern: 'hearts',   symbol: '♡', model: 'letter', supply: null, upgradeTo: 'bouquet' },
  { id: 'peony',        name: 'Пион',            emoji: '🌸', price: 90,   rarity: 'rare',      category: 'romance', animation: 'bloom',   description: 'Нежный цветок для особенных', backdrop: 'blossom',  pattern: 'floral',   symbol: '❀', model: 'flower', supply: 500, upgradeTo: 'bouquet' },
  { id: 'fire',         name: 'Огонь',           emoji: '🔥', price: 100,  rarity: 'rare',      category: 'fun',     animation: 'flicker', description: 'Когда слова уже лишние', backdrop: 'ember',    pattern: 'sparks',   symbol: '✦', model: 'flame', supply: null, upgradeTo: 'rocket' },
  { id: 'star',         name: 'Звезда',          emoji: '⭐', price: 150,  rarity: 'rare',      category: 'romance', animation: 'twinkle', description: 'Яркий момент в переписке', backdrop: 'midnight', pattern: 'stars',    symbol: '★', model: 'star', supply: null, upgradeTo: 'planet' },
  { id: 'lucky_cat',    name: 'Кот удачи',       emoji: '🐱', price: 180,  rarity: 'rare',      category: 'care',    animation: 'bounce',  description: 'Манэки-нэко на удачу и достаток', backdrop: 'mint',     pattern: 'coins',    symbol: '●', model: 'plush', supply: 300, upgradeTo: 'crown' },
  { id: 'cake',         name: 'Торт',            emoji: '🎂', price: 200,  rarity: 'rare',      category: 'holiday', animation: 'pop',     description: 'Повод поздравить близкого', backdrop: 'vanilla',  pattern: 'confetti', symbol: '✧', model: 'cake', supply: null, upgradeTo: 'champagne' },
  { id: 'champagne',    name: 'Шампанское',      emoji: '🍾', price: 220,  rarity: 'rare',      category: 'holiday', animation: 'pop',     description: 'Отпраздновать важный момент', backdrop: 'gold',     pattern: 'bubbles',  symbol: '◦', model: 'bottle', supply: null, upgradeTo: 'crown' },
  { id: 'teddy',        name: 'Мишка',           emoji: '🧸', price: 250,  rarity: 'rare',      category: 'care',    animation: 'bounce',  description: 'Мягкий и приятный сюрприз', backdrop: 'honey',    pattern: 'dots',     symbol: '♡', model: 'plush', supply: null, upgradeTo: 'crown' },
  { id: 'comet',        name: 'Комета',          emoji: '☄️', price: 280,  rarity: 'rare',      category: 'fantasy', animation: 'fly',     description: 'Промчаться по чату с ярким следом', backdrop: 'deep',     pattern: 'streaks',  symbol: '✧', model: 'comet', supply: 400, upgradeTo: 'planet' },
  { id: 'crystal',      name: 'Лунный кристалл', emoji: '🔮', price: 350,  rarity: 'epic',      category: 'fantasy', animation: 'twinkle', description: 'Предсказывает только хорошее', backdrop: 'twilight', pattern: 'moons',    symbol: '☾', model: 'orb', supply: 200, upgradeTo: 'planet' },
  { id: 'rocket',       name: 'Ракета',          emoji: '🚀', price: 400,  rarity: 'epic',      category: 'fun',     animation: 'fly',     description: 'Взрывной заряд эмоций', backdrop: 'cosmo',    pattern: 'streaks',  symbol: '➤', model: 'rocket', supply: null, upgradeTo: 'phoenix' },
  { id: 'bouquet',      name: 'Букет',           emoji: '💐', price: 500,  rarity: 'epic',      category: 'romance', animation: 'bloom',   description: 'Щедрый букет для особенных', backdrop: 'garden',   pattern: 'floral',   symbol: '✿', model: 'bouquet', supply: null, upgradeTo: null },
  { id: 'planet',       name: 'Планета',         emoji: '🪐', price: 600,  rarity: 'epic',      category: 'fantasy', animation: 'cosmic',  description: 'Целый мир на орбите вашего чата', backdrop: 'orbit',    pattern: 'orbits',   symbol: '◯', model: 'planet', supply: 100, upgradeTo: 'galaxy' },
  { id: 'crown',        name: 'Корона',          emoji: '👑', price: 800,  rarity: 'legendary', category: 'status',  animation: 'shine',   description: 'Признание королевского уровня', backdrop: 'royal',    pattern: 'crowns',   symbol: '♛', model: 'crown', supply: 50, upgradeTo: 'diamond' },
  { id: 'diamond',      name: 'Алмаз',           emoji: '💎', price: 1500, rarity: 'legendary', category: 'status',  animation: 'sparkle', description: 'Дорогой знак уважения', backdrop: 'ice',      pattern: 'crystal',  symbol: '◆', model: 'gem', supply: 25, upgradeTo: 'galaxy' },
  { id: 'phoenix',      name: 'Жар-птица',       emoji: '🪶', price: 2200, rarity: 'legendary', category: 'fantasy', animation: 'fly',     description: 'Возрождается из пепла ради вас', backdrop: 'inferno',  pattern: 'flames',   symbol: '✹', model: 'bird', supply: 25, upgradeTo: 'galaxy' },
  { id: 'galaxy',       name: 'Галактика',       emoji: '🌌', price: 3000, rarity: 'legendary', category: 'fantasy', animation: 'cosmic',  description: 'Целая вселенная в подарок', backdrop: 'nebula',   pattern: 'stars',    symbol: '✷', model: 'cosmos', supply: 10, upgradeTo: null }
];
const RARITY_LABELS = { common: 'Обычный', rare: 'Редкий', epic: 'Эпический', legendary: 'Легендарный' };
const GIFT_CONVERT_RATE = 0.7;

const DEFAULT_CONFIG = {
  host: IS_SEA ? '0.0.0.0' : '127.0.0.1',
  port: 8080,
  maxMessageLength: 4000,
  maxFileSize: 50 * 1024 * 1024,
  maxLogMessages: 5000
};

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/* ---------------------------------------------------------------------------
   Durable storage
   SQLite is the primary transactional store (Node 24 built-in node:sqlite).
   JSON files are kept as an atomic, human-readable mirror/export so existing
   installations, scripts and backups remain compatible. If node:sqlite is not
   available (for example in a stripped-down runtime), the server transparently
   falls back to atomic JSON files.
   --------------------------------------------------------------------------- */
const DATA_STORE_KEYS = new Set(['users', 'sessions', 'messages', 'coins', 'reports', 'audit', 'files', 'gifts', 'gift_sales', 'support']);
const DATA_MIRROR_BACKUP_KEYS = new Set(['users', 'sessions']);
let dataDb = null;
let sqliteApi = null;
let dataStoreMode = 'json';
let dataStoreReady = false;

function dataKeyFor(file) {
  const base = path.basename(String(file || ''));
  if (!base.endsWith('.json')) return '';
  const key = base.slice(0, -5);
  return DATA_STORE_KEYS.has(key) ? key : '';
}
function sqliteGetRow(key) {
  if (!dataDb) return null;
  try {
    const row = dataDb.prepare('SELECT value, updated_at FROM kv WHERE key = ?').get(key);
    return row || null;
  } catch (e) { return null; }
}
function sqliteGet(key) {
  const row = sqliteGetRow(key);
  return row ? row.value : undefined;
}
function sqliteSet(key, value) {
  if (!dataDb) return false;
  try {
    dataDb.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(key, value, Date.now());
    return true;
  } catch (e) {
    console.warn('SQLite write failed for ' + key + ': ' + e.message);
    return false;
  }
}
function sqliteDelete(key) {
  if (!dataDb) return;
  try { dataDb.prepare('DELETE FROM kv WHERE key = ?').run(key); } catch (e) {}
}
function closeDataDb() {
  if (!dataDb) return;
  try { dataDb.close(); } catch (e) {}
  dataDb = null;
}
function quarantineBrokenDb() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const suffix of ['', '-wal', '-shm']) {
    const src = DATA_DB_FILE + suffix;
    if (!fs.existsSync(src)) continue;
    try { fs.renameSync(src, src + '.corrupt-' + stamp); } catch (e) {
      try { fs.unlinkSync(src); } catch (x) {}
    }
  }
}
function newestBackupFile(name) {
  try {
    if (!fs.existsSync(DATA_BACKUP_DIR)) return '';
    const dirs = fs.readdirSync(DATA_BACKUP_DIR).filter(n => n.startsWith('backup-')).sort().reverse();
    for (const d of dirs) {
      const p = path.join(DATA_BACKUP_DIR, d, name);
      if (fs.existsSync(p) && fs.statSync(p).size > 0) return p;
    }
  } catch (e) {}
  return '';
}
function mirrorIsNewerThanLatestBackup() {
  try {
    const bak = newestBackupFile('arsegramm.sqlite');
    if (!bak) return false;
    const mirrorTime = fs.statSync(USERS_FILE).mtimeMs;
    return mirrorTime > fs.statSync(bak).mtimeMs;
  } catch (e) { return false; }
}
function openDataDb() {
  dataDb = new sqliteApi.DatabaseSync(DATA_DB_FILE);
  dataDb.exec('PRAGMA journal_mode = WAL');
  dataDb.exec('PRAGMA synchronous = FULL');
  dataDb.exec('PRAGMA busy_timeout = 5000');
  dataDb.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  dataDb.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const q = dataDb.prepare('PRAGMA quick_check').get();
  const value = q && Object.values(q)[0];
  if (!value || String(value).toLowerCase() !== 'ok') throw new Error('integrity check failed: ' + value);
  try { fs.chmodSync(DATA_DB_FILE, 0o600); } catch (e) {}
}
function initDataStore() {
  ensureDir(DATA_DIR);
  try { sqliteApi = require('node:sqlite'); }
  catch (e) {
    dataDb = null; dataStoreMode = 'json'; dataStoreReady = false;
    console.warn('node:sqlite unavailable; using atomic JSON storage: ' + e.message);
    return;
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      openDataDb();
      dataStoreMode = 'sqlite'; dataStoreReady = true;
      return;
    } catch (e) {
      closeDataDb();
      if (attempt === 1) {
        // Corrupted or unreadable DB: keep the broken copy, restore the newest backup
        // (or start empty and import the JSON mirrors on the next step).
        console.warn('SQLite open failed (' + e.message + '); attempting backup restore');
        try { quarantineBrokenDb(); } catch (x) {}
        try {
          if (mirrorIsNewerThanLatestBackup()) {
            console.warn('JSON mirrors are newer than the latest backup; rebuilding SQLite from JSON mirrors');
          } else {
            const bak = newestBackupFile('arsegramm.sqlite');
            if (bak) { fs.copyFileSync(bak, DATA_DB_FILE); console.warn('SQLite restored from backup: ' + path.basename(path.dirname(bak))); }
            else if (fs.existsSync(path.join(DATA_DIR, 'users.json'))) console.warn('SQLite will be rebuilt from JSON mirrors');
          }
        } catch (x) { console.warn('Backup restore failed: ' + x.message); }
        continue;
      }
      dataDb = null; dataStoreMode = 'json'; dataStoreReady = false;
      console.warn('SQLite unavailable; using atomic JSON storage: ' + e.message);
    }
  }
}
function readJSONFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return fallback; }
}
function readJSON(file, fallback) {
  const key = dataKeyFor(file);
  if (key && dataDb) {
    const row = sqliteGetRow(key);
    // If the atomic JSON mirror is newer than SQLite (e.g. SQLite write failed once),
    // trust the mirror and re-import it. Otherwise SQLite is authoritative.
    let mirrorNewer = false;
    try { mirrorNewer = fs.statSync(file).mtimeMs > Number(row && row.updated_at || 0) + 2; } catch (e) {}
    if (row && mirrorNewer) {
      const mirror = readJSONFile(file, undefined);
      if (mirror !== undefined) {
        if (!sqliteSet(key, JSON.stringify(mirror))) sqliteDelete(key);
        return mirror;
      }
    }
    if (row) {
      try { return JSON.parse(row.value); } catch (e) { console.warn('Corrupt SQLite JSON for ' + key + ', falling back to mirror'); }
    }
  }
  let value = readJSONFile(file, undefined);
  if (value === undefined && key) value = readJSONFile(file + '.bak', undefined);
  if (value === undefined) return fallback;
  // First launch after upgrade: import the legacy JSON mirror into SQLite.
  if (key && dataDb) sqliteSet(key, JSON.stringify(value));
  return value;
}
function writeJSONFileAtomic(file, data) {
  ensureDir(path.dirname(file));
  const key = dataKeyFor(file);
  if (key && DATA_MIRROR_BACKUP_KEYS.has(key) && fs.existsSync(file)) {
    try { fs.copyFileSync(file, file + '.bak'); } catch (e) {}
  }
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp';
  const json = JSON.stringify(data, null, 2);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, json, 'utf8');
    try { fs.fsyncSync(fd); } catch (e) {}
    fs.closeSync(fd); fd = null;
    fs.renameSync(tmp, file);
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (x) {} }
    try { fs.unlinkSync(tmp); } catch (x) {}
    throw e;
  }
}
// Transactional SQLite write + atomic JSON mirror/export.
function writeJSON(file, data) {
  const key = dataKeyFor(file);
  let sqliteOk = false;
  if (key && dataDb) {
    sqliteOk = sqliteSet(key, JSON.stringify(data));
    if (!sqliteOk) sqliteDelete(key);
  }
  try { writeJSONFileAtomic(file, data); }
  catch (e) {
    if (!sqliteOk) throw e;
    console.warn('JSON mirror write failed for ' + file + ': ' + e.message);
  }
}
function sqliteMetaGet(key) {
  if (!dataDb) return '';
  try { const row = dataDb.prepare('SELECT value FROM meta WHERE key = ?').get(key); return row ? String(row.value) : ''; }
  catch (e) { return ''; }
}
function sqliteMetaSet(key, value) {
  if (!dataDb) return;
  try {
    dataDb.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
  } catch (e) {}
}
function backupDataStore(reason) {
  try {
    ensureDir(DATA_BACKUP_DIR);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
    const dir = path.join(DATA_BACKUP_DIR, 'backup-' + stamp);
    fs.mkdirSync(dir, { recursive: true });
    if (dataDb) {
      try { dataDb.exec('PRAGMA wal_checkpoint(FULL)'); } catch (e) {}
      if (fs.existsSync(DATA_DB_FILE)) fs.copyFileSync(DATA_DB_FILE, path.join(dir, 'arsegramm.sqlite'));
    }
    for (const file of [USERS_FILE, SESSIONS_FILE, MESSAGES_FILE, COINS_FILE, REPORTS_FILE, AUDIT_FILE, FILES_FILE, GIFTS_FILE, GIFT_SALES_FILE, SUPPORT_FILE]) {
      if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, path.basename(file)));
    }
    fs.writeFileSync(path.join(dir, 'BACKUP.txt'), 'Arsegramm ' + VERSION + '\n' + new Date().toISOString() + '\n' + (reason || 'scheduled') + '\n', 'utf8');
    const dirs = fs.readdirSync(DATA_BACKUP_DIR).filter(n => n.startsWith('backup-')).sort();
    while (dirs.length > 10) {
      const old = dirs.shift();
      try { fs.rmSync(path.join(DATA_BACKUP_DIR, old), { recursive: true, force: true }); } catch (e) {}
    }
  } catch (e) { console.warn('Backup failed: ' + e.message); }
}
function maybeBackupDataStore() {
  try {
    ensureDir(DATA_BACKUP_DIR);
    const today = new Date().toISOString().slice(0, 10);
    const marker = path.join(DATA_BACKUP_DIR, 'last-' + today);
    const previous = Number(sqliteMetaGet('schema_version') || 0);
    if (!fs.existsSync(marker) || previous < SCHEMA_VERSION) {
      backupDataStore(previous < SCHEMA_VERSION ? 'schema upgrade ' + previous + ' -> ' + SCHEMA_VERSION : 'daily');
      try { fs.writeFileSync(marker, new Date().toISOString() + '\n'); } catch (e) {}
    }
    sqliteMetaSet('schema_version', SCHEMA_VERSION);
  } catch (e) { console.warn('Backup check failed: ' + e.message); }
}

function loadConfig() {
  ensureDir(CONFIG_DIR);
  let cfg = readJSON(CONFIG_FILE, null);
  let changed = false;
  if (!cfg || typeof cfg !== 'object') {
    cfg = { ...DEFAULT_CONFIG };
    changed = true;
  } else {
    for (const k of Object.keys(DEFAULT_CONFIG)) {
      if (cfg[k] === undefined) { cfg[k] = DEFAULT_CONFIG[k]; changed = true; }
    }
  }
  cfg.host = typeof cfg.host === 'string' && cfg.host ? cfg.host : DEFAULT_CONFIG.host;
  cfg.port = Number.isInteger(Number(cfg.port)) ? Number(cfg.port) : DEFAULT_CONFIG.port;
  cfg.maxMessageLength = Number(cfg.maxMessageLength) > 0 ? Number(cfg.maxMessageLength) : DEFAULT_CONFIG.maxMessageLength;
  cfg.maxFileSize = Number(cfg.maxFileSize) > 0 ? Number(cfg.maxFileSize) : DEFAULT_CONFIG.maxFileSize;
  cfg.maxLogMessages = Number(cfg.maxLogMessages) > 0 ? Number(cfg.maxLogMessages) : DEFAULT_CONFIG.maxLogMessages;
  if (changed) writeJSON(CONFIG_FILE, cfg);
  return cfg;
}

const config = loadConfig();
// Environment overrides (hosting platforms, LAN mode, tests).
if (process.env.PORT && Number(process.env.PORT) > 0) config.port = Number(process.env.PORT);
if (process.env.HOST) config.host = process.env.HOST;
if (process.env.ARSEGRAMM_MAX_FILE_MB && Number(process.env.ARSEGRAMM_MAX_FILE_MB) > 0) {
  config.maxFileSize = Math.floor(Number(process.env.ARSEGRAMM_MAX_FILE_MB) * 1024 * 1024);
}
if (process.env.ARSEGRAMM_MAX_MESSAGE_LENGTH && Number(process.env.ARSEGRAMM_MAX_MESSAGE_LENGTH) > 0) {
  config.maxMessageLength = Math.floor(Number(process.env.ARSEGRAMM_MAX_MESSAGE_LENGTH));
}
if (process.env.CORS_ORIGINS) config.corsOrigins = process.env.CORS_ORIGINS;
else if (config.corsOrigins === undefined) config.corsOrigins = '*';

ensureDir(DATA_DIR);
ensureDir(STORAGE_DIR);
ensureDir(ICONS_DIR);
ensureDir(UPLOAD_DIR);
ensureDir(CONFIG_DIR);
initDataStore();

// ---------------------------------------------------------------------------
// Persistent data
// ---------------------------------------------------------------------------

let users = readJSON(USERS_FILE, []);
if (!Array.isArray(users)) users = [];
let sessions = readJSON(SESSIONS_FILE, {});
if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) sessions = {};
let messageLog = readJSON(MESSAGES_FILE, []);
if (!Array.isArray(messageLog)) messageLog = [];
let coinLog = readJSON(COINS_FILE, []);
if (!Array.isArray(coinLog)) coinLog = [];
let reports = readJSON(REPORTS_FILE, []);
if (!Array.isArray(reports)) reports = [];
let auditLog = readJSON(AUDIT_FILE, []);
if (!Array.isArray(auditLog)) auditLog = [];
let filesIndex = readJSON(FILES_FILE, {});
if (!filesIndex || typeof filesIndex !== 'object' || Array.isArray(filesIndex)) filesIndex = {};
let giftOverrides = readJSON(GIFTS_FILE, {});
if (!giftOverrides || typeof giftOverrides !== 'object' || Array.isArray(giftOverrides)) giftOverrides = {};
let giftSales = readJSON(GIFT_SALES_FILE, null);
if (!giftSales || typeof giftSales !== 'object' || Array.isArray(giftSales)) {
  giftSales = {};
  for (const m of messageLog) {
    if (m && m.type === 'gift' && m.gift && m.gift.id) giftSales[m.gift.id] = (giftSales[m.gift.id] || 0) + 1;
  }
  try { writeJSON(GIFT_SALES_FILE, giftSales); } catch (e) {}
}
maybeBackupDataStore();

function defaultSettings() {
  return {
    theme: 'light',
    accent: '#3390ec',
    font: 'system',
    fontSize: 15,
    wallpaper: 'default',
    customWallpaper: '',
    bubbleStyle: 'rounded',
    compact: false,
    animations: true,
    sounds: true,
    notifications: true,
    notify: { messages: true, gifts: true, coins: true, bonus: true, system: true, account: true },
    privacy: { lastSeen: 'everyone', profile: 'everyone', wallet: 'nobody', readReceipts: true, whoCanMessage: 'everyone' },
    dnd: false
  };
}

function mergeSettings(base, patch) {
  const out = Object.assign({}, base);
  if (!patch || typeof patch !== 'object') return out;
  for (const k of Object.keys(patch)) {
    if (k === 'notify' || k === 'privacy') {
      out[k] = Object.assign({}, base[k] || {}, (patch[k] && typeof patch[k] === 'object') ? patch[k] : {});
    } else if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      continue;
    } else {
      out[k] = patch[k];
    }
  }
  return out;
}

const ACCENT_RE = /^#[0-9a-fA-F]{6}$/;
const FONTS = ['system', 'inter', 'roboto', 'montserrat', 'georgia', 'courier', 'comic'];
const WALLPAPERS = ['default', 'gradient', 'night', 'sunset', 'forest', 'ocean', 'paper', 'custom'];
const BUBBLE_STYLES = ['rounded', 'minimal', 'bubbles'];

// Validates and returns a sanitized copy of a settings patch, or throws with a message.
function sanitizeSettingsPatch(user, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Некорректные настройки');
  const cur = user.settings;
  const next = mergeSettings(cur, {});
  const bool = (v) => typeof v === 'boolean';
  if (patch.theme !== undefined) {
    if (patch.theme !== 'light' && patch.theme !== 'dark') throw new Error('Некорректная тема');
    next.theme = patch.theme;
  }
  if (patch.accent !== undefined) {
    if (typeof patch.accent !== 'string' || !ACCENT_RE.test(patch.accent)) throw new Error('Некорректный цвет акцента');
    next.accent = patch.accent.toLowerCase();
  }
  if (patch.font !== undefined) {
    if (!FONTS.includes(patch.font)) throw new Error('Некорректный шрифт');
    next.font = patch.font;
  }
  if (patch.fontSize !== undefined) {
    const n = Number(patch.fontSize);
    if (!Number.isFinite(n) || n < 12 || n > 22) throw new Error('Размер шрифта: 12–22');
    next.fontSize = Math.round(n);
  }
  if (patch.wallpaper !== undefined) {
    if (!WALLPAPERS.includes(patch.wallpaper)) throw new Error('Некорректные обои');
    next.wallpaper = patch.wallpaper;
  }
  if (patch.customWallpaper !== undefined) {
    const v = patch.customWallpaper;
    if (v === '') next.customWallpaper = '';
    else if (typeof v === 'string' && v.length <= 900000 &&
      (v.startsWith('data:image/') || v.startsWith('https://') || v.startsWith('http://'))) next.customWallpaper = v;
    else throw new Error('Некорректные свои обои');
  }
  if (patch.bubbleStyle !== undefined) {
    if (!BUBBLE_STYLES.includes(patch.bubbleStyle)) throw new Error('Некорректный стиль сообщений');
    next.bubbleStyle = patch.bubbleStyle;
  }
  if (patch.compact !== undefined) { if (!bool(patch.compact)) throw new Error('Некорректные настройки'); next.compact = patch.compact; }
  if (patch.animations !== undefined) { if (!bool(patch.animations)) throw new Error('Некорректные настройки'); next.animations = patch.animations; }
  if (patch.sounds !== undefined) { if (!bool(patch.sounds)) throw new Error('Некорректные настройки'); next.sounds = patch.sounds; }
  if (patch.notifications !== undefined) { if (!bool(patch.notifications)) throw new Error('Некорректные настройки'); next.notifications = patch.notifications; }
  if (patch.dnd !== undefined) { if (!bool(patch.dnd)) throw new Error('Некорректные настройки'); next.dnd = patch.dnd; }
  if (patch.notify !== undefined) {
    if (!patch.notify || typeof patch.notify !== 'object') throw new Error('Некорректные настройки уведомлений');
    for (const k of ['messages', 'gifts', 'coins', 'bonus', 'system', 'account']) {
      if (patch.notify[k] !== undefined) {
        if (!bool(patch.notify[k])) throw new Error('Некорректные настройки уведомлений');
        next.notify[k] = patch.notify[k];
      }
    }
  }
  if (patch.privacy !== undefined) {
    if (!patch.privacy || typeof patch.privacy !== 'object') throw new Error('Некорректные настройки приватности');
    const p = patch.privacy;
    const tri = (v) => v === 'everyone' || v === 'contacts' || v === 'nobody';
    if (p.lastSeen !== undefined) { if (!tri(p.lastSeen)) throw new Error('Некорректная приватность'); next.privacy.lastSeen = p.lastSeen; }
    if (p.profile !== undefined) { if (p.profile !== 'everyone' && p.profile !== 'contacts') throw new Error('Некорректная приватность'); next.privacy.profile = p.profile; }
    if (p.wallet !== undefined) { if (p.wallet !== 'everyone' && p.wallet !== 'nobody') throw new Error('Некорректная приватность'); next.privacy.wallet = p.wallet; }
    if (p.readReceipts !== undefined) { if (!bool(p.readReceipts)) throw new Error('Некорректная приватность'); next.privacy.readReceipts = p.readReceipts; }
    if (p.whoCanMessage !== undefined) { if (p.whoCanMessage !== 'everyone' && p.whoCanMessage !== 'contacts') throw new Error('Некорректная приватность'); next.privacy.whoCanMessage = p.whoCanMessage; }
  }
  return next;
}

// Keep records created by older versions (v3) valid.
let usersMigrated = false;
for (const u of users) {
  if (!Number.isFinite(u.coins)) { u.coins = WELCOME_COINS; usersMigrated = true; }
  if (!Number.isFinite(u.lastBonusAt)) { u.lastBonusAt = 0; usersMigrated = true; }
  if (!Number.isFinite(u.lastSeen)) { u.lastSeen = u.createdAt || 0; usersMigrated = true; }
  if (typeof u.role !== 'string') { u.role = 'user'; usersMigrated = true; }
  if (typeof u.usernameLower !== 'string') { u.usernameLower = String(u.username || '').toLowerCase(); usersMigrated = true; }
  if (!Array.isArray(u.contacts)) { u.contacts = []; usersMigrated = true; }
  if (!Array.isArray(u.blocked)) { u.blocked = []; usersMigrated = true; }
  if (!Array.isArray(u.pinnedMessages)) { u.pinnedMessages = []; usersMigrated = true; }
  if (!Array.isArray(u.warnings)) { u.warnings = []; usersMigrated = true; }
  if (!Array.isArray(u.promoUsed)) { u.promoUsed = []; usersMigrated = true; }
  if (!Number.isFinite(u.premiumUntil)) { u.premiumUntil = 0; usersMigrated = true; }
  if (typeof u.premiumPlan !== 'string') { u.premiumPlan = ''; usersMigrated = true; }
  if (typeof u.verifiedOrg !== 'string') { u.verifiedOrg = ''; usersMigrated = true; }
  const normalizedVerification = normalizeVerification(u.verification);
  // Migrate the old single verifiedOrg field into the organization badge.
  if (u.verifiedOrg && !normalizedVerification.organization.active) {
    normalizedVerification.organization = {
      active: true, name: u.verifiedOrg.slice(0, 80), description: 'Официальная организация',
      website: '', since: u.createdAt || Date.now(), by: 'system', reason: 'Миграция со старой версии'
    };
  }
  if (JSON.stringify(normalizedVerification) !== JSON.stringify(u.verification)) {
    u.verification = normalizedVerification;
    usersMigrated = true;
  }
  if (typeof u.banned !== 'boolean') { u.banned = false; usersMigrated = true; }
  if (!Array.isArray(u.tags)) { u.tags = []; usersMigrated = true; }
  else {
    let normalizedTags = [];
    try { normalizedTags = normalizeTags(u.tags); } catch (e) { normalizedTags = []; }
    if (JSON.stringify(normalizedTags) !== JSON.stringify(u.tags)) { u.tags = normalizedTags; usersMigrated = true; }
  }
  if (!u.settings || typeof u.settings !== 'object') { u.settings = defaultSettings(); usersMigrated = true; }
  else {
    const merged = mergeSettings(defaultSettings(), u.settings);
    if (JSON.stringify(merged) !== JSON.stringify(u.settings)) { u.settings = merged; usersMigrated = true; }
  }
}
// Server-side owner bootstrap: the configured owner (@ezovsk1y by default) and the dedicated
// @owner account are server-pinned Owners. They receive lifetime Arse Premium and the verified
// "dev" organization badge plus DEV/Verified statuses on the server, never trusted from the
// client, so reconnects and data migrations cannot silently drop the statuses.
for (const u of users) {
  if (isPinnedOwnerUsername(u.usernameLower)) {
    if (u.role !== 'owner') { u.role = 'owner'; usersMigrated = true; }
    if (u.premiumUntil !== PREMIUM_FOREVER) { u.premiumUntil = PREMIUM_FOREVER; usersMigrated = true; }
    if (u.premiumPlan !== 'owner') { u.premiumPlan = 'owner'; usersMigrated = true; }
    if (u.verifiedOrg !== VERIFIED_ORG_OWNER) { u.verifiedOrg = VERIFIED_ORG_OWNER; usersMigrated = true; }
    const v = normalizeVerification(u.verification);
    if (!v.dev.active) { v.dev = { active: true, since: Date.now(), by: 'system', reason: 'Владелец проекта Arsegramm' }; usersMigrated = true; }
    if (!v.verified.active) { v.verified = { active: true, since: Date.now(), by: 'system', reason: 'Владелец проекта Arsegramm' }; usersMigrated = true; }
    if (!v.organization.active) {
      v.organization = { active: true, name: 'dev', description: 'Официальная организация проекта Arsegramm', website: '', since: Date.now(), by: 'system', reason: 'Владелец проекта Arsegramm' };
      usersMigrated = true;
    }
    if (u.banned) { u.banned = false; u.banReason = ''; u.banUntil = 0; usersMigrated = true; }
    u.verification = v;
  } else if (u.role === 'owner') { u.role = 'admin'; usersMigrated = true; }
}
if (usersMigrated) writeJSON(USERS_FILE, users);

// v4 currency rule: everybody starts with 0 ArseCoin; the only large balance source is the
// server-validated secret promo code. One-time migration zeroes balances from older versions.
const ZERO_BALANCE_MARKER = path.join(DATA_DIR, 'v4_zero_balance.done');
if (WELCOME_COINS === 0 && !fs.existsSync(ZERO_BALANCE_MARKER)) {
  let resetCount = 0;
  for (const u of users) {
    const oldCoins = Number.isFinite(u.coins) ? u.coins : 0;
    if (oldCoins !== 0) {
      u.coins = 0;
      resetCount++;
      coinLog.push({
        id: 'c_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
        time: Date.now(), from: 'system', to: u.username, amount: -oldCoins,
        type: 'admin_adjust', note: 'Сброс баланса v4: валюта начинается с нуля'
      });
    }
  }
  if (resetCount > 0) {
    writeJSON(USERS_FILE, users);
    writeJSON(COINS_FILE, coinLog);
    console.log('v4 migration: zeroed ArseCoin balance for ' + resetCount + ' existing user(s)');
  }
  try { fs.writeFileSync(ZERO_BALANCE_MARKER, 'v4 zero-balance migration ' + new Date().toISOString()); } catch (e) {}
}

function saveUsers() { writeJSON(USERS_FILE, users); }
function saveSessions() { writeJSON(SESSIONS_FILE, sessions); }
function saveReports() { writeJSON(REPORTS_FILE, reports); }
function saveCoinLog() {
  if (coinLog.length > 8000) coinLog = coinLog.slice(coinLog.length - 8000);
  writeJSON(COINS_FILE, coinLog);
}
function addCoinTx(tx) {
  coinLog.push(Object.assign({ id: 'c_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex'), time: Date.now() }, tx));
  saveCoinLog();
}
function saveMessageLog() {
  if (messageLog.length > config.maxLogMessages) {
    messageLog = messageLog.slice(messageLog.length - config.maxLogMessages);
  }
  writeJSON(MESSAGES_FILE, messageLog);
}
function saveFilesIndex() { writeJSON(FILES_FILE, filesIndex); }
function saveGifts() { writeJSON(GIFTS_FILE, giftOverrides); }
function saveGiftSales() { writeJSON(GIFT_SALES_FILE, giftSales); }
function logAudit(actor, action, target, details) {
  auditLog.push({
    id: 'a_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
    time: Date.now(),
    actor: actor || 'system',
    action,
    target: target || '',
    details: details || ''
  });
  if (auditLog.length > 5000) auditLog = auditLog.slice(auditLog.length - 5000);
  writeJSON(AUDIT_FILE, auditLog);
}

function effectiveGift(base) {
  const o = giftOverrides[base.id] || {};
  if (o.enabled === false) return null;
  const price = Number.isInteger(o.price) && o.price > 0 ? o.price : base.price;
  let supply = base.supply === undefined ? null : base.supply;
  if (Object.prototype.hasOwnProperty.call(o, 'supply')) supply = o.supply;
  supply = (Number.isInteger(supply) && supply > 0) ? supply : null;
  return Object.assign({}, base, { price, supply });
}
function giftSalesUsed(id) { return Number.isInteger(giftSales[id]) && giftSales[id] > 0 ? giftSales[id] : 0; }
// Convert value is 70% of the price (integer math avoids float drift like 90 * 0.7 = 62.999...).
function giftConvertValue(price) { return Math.max(1, Math.floor(Math.floor(Number(price) || 0) * 7 / 10)); }
function upgradeInfoFor(g) {
  if (!g || !g.upgradeTo) return null;
  const base = DEFAULT_GIFTS.find(x => x.id === g.upgradeTo);
  if (!base) return null;
  const eff = effectiveGift(base);
  if (!eff) return null;
  const used = giftSalesUsed(eff.id);
  const limited = eff.supply !== null;
  const remaining = limited ? Math.max(0, eff.supply - used) : null;
  const cost = Math.max(0, eff.price - g.price);
  return {
    id: eff.id, name: eff.name, emoji: eff.emoji, price: eff.price, rarity: eff.rarity,
    rarityLabel: RARITY_LABELS[eff.rarity] || eff.rarity, limited, supply: eff.supply,
    remaining, soldOut: limited && remaining <= 0, cost, backdrop: eff.backdrop, animation: eff.animation
  };
}
function enrichGift(g) {
  if (!g) return null;
  const used = giftSalesUsed(g.id);
  const limited = Number.isInteger(g.supply) && g.supply > 0;
  const remaining = limited ? Math.max(0, g.supply - used) : null;
  return Object.assign({}, g, {
    rarityLabel: RARITY_LABELS[g.rarity] || g.rarity,
    enabled: true,
    limited,
    sold: used,
    remaining,
    soldOut: limited && remaining <= 0,
    convertValue: giftConvertValue(g.price),
    upgrade: upgradeInfoFor(g)
  });
}
function currentGifts() {
  const list = [];
  for (const g of DEFAULT_GIFTS) {
    const eff = effectiveGift(g);
    if (eff) list.push(enrichGift(eff));
  }
  return list;
}
function findGift(id) {
  if (typeof id !== 'string') return null;
  const base = DEFAULT_GIFTS.find(g => g.id === id);
  if (!base) return null;
  const eff = effectiveGift(base);
  return eff ? enrichGift(eff) : null;
}

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return salt.toString('hex') + ':' + hash.toString('hex');
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split(':');
    if (parts.length !== 2) return false;
    const salt = Buffer.from(parts[0], 'hex');
    const expected = Buffer.from(parts[1], 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (e) {
    return false;
  }
}

function tokenId(token) { return crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 16); }

function createSession(user, req) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions[token] = {
    username: user.username,
    createdAt: Date.now(),
    lastSeen: Date.now(),
    ip: clientIp(req),
    userAgent: String((req && req.headers && req.headers['user-agent']) || '').slice(0, 200)
  };
  saveSessions();
  return token;
}

function clientIp(req) {
  const fwd = req && req.headers && req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  return (req && req.socket && req.socket.remoteAddress) || 'unknown';
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;

function cleanString(value, maxLen) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length > maxLen) return null;
  return s;
}

// Normalizes profile tags: arrays or comma/semicolon/newline-separated strings accepted,
// entries lowercased, leading # stripped, whitespace collapsed, validated and deduplicated.
function normalizeTags(value) {
  if (value === undefined || value === null) return [];
  let list;
  if (Array.isArray(value)) list = value;
  else if (typeof value === 'string') list = value.split(/[,;\n]+/);
  else throw new Error('Теги должны быть списком строк');
  if (list.length > 500) throw new Error('Слишком много тегов в запросе');
  const out = [], seen = new Set();
  for (const raw of list) {
    if (typeof raw !== 'string') throw new Error('Каждый тег должен быть строкой');
    let tag = raw.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^#+/, '').trim();
    if (!tag) continue;
    if (tag.length < 2) throw new Error('Тег слишком короткий (минимум 2 символа)');
    if (tag.length > TAG_MAX_LEN) throw new Error('Тег слишком длинный (максимум ' + TAG_MAX_LEN + ' символов)');
    if (!TAG_RE.test(tag)) throw new Error('Тег «' + tag.slice(0, 40) + '» содержит недопустимые символы');
    if (seen.has(tag)) continue;
    if (out.length >= MAX_USER_TAGS) throw new Error('Можно указать не больше ' + MAX_USER_TAGS + ' тегов');
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function userTags(u) {
  return Array.isArray(u && u.tags) ? u.tags.slice(0, MAX_USER_TAGS) : [];
}

function findUser(username) {
  if (typeof username !== 'string') return null;
  const key = username.toLowerCase();
  return users.find(u => String(u.username).toLowerCase() === key) || null;
}

function findUserByToken(token) {
  if (typeof token !== 'string' || !token) return null;
  const s = sessions[token];
  if (!s) return null;
  const u = findUser(s.username);
  if (!u) return null;
  return u;
}

const ROLE_RANK = { user: 1, moderator: 2, admin: 3, owner: 4 };
function roleOf(u) { return (u && ROLE_RANK[u.role]) ? u.role : 'user'; }
function isOwner(u) { return !!u && u.role === 'owner'; }
function isPinnedOwner(u) { return !!u && (isPinnedOwnerUsername(u.usernameLower || u.username) || u.role === 'owner'); }
function isAdmin(u) { return !!u && (u.role === 'owner' || u.role === 'admin'); }
function isStaff(u) { return !!u && (ROLE_RANK[u.role] || 1) >= 2; }
function rank(u) { return ROLE_RANK[roleOf(u)] || 1; }

function isProfileHiddenFrom(u, viewer) {
  if (!u || !viewer) {
    if (!u) return false;
    return !!(u.settings && u.settings.privacy && u.settings.privacy.profile === 'contacts');
  }
  const selfOrStaff = rank(viewer) >= 2 || viewer.usernameLower === u.usernameLower;
  return !selfOrStaff && !!(u.settings && u.settings.privacy && u.settings.privacy.profile === 'contacts') &&
    !isContactOf(u, viewer.usernameLower);
}

// Returns lowercased search tokens; a leading "#" lets users search tags directly.
function userQueryTokens(q) {
  return String(q || '').trim().toLowerCase().split(/\s+/)
    .map(t => t.replace(/^#+/, '')).filter(Boolean);
}
function userMatchesQuery(u, q, viewer) {
  const tokens = userQueryTokens(q);
  if (!tokens.length) return true;
  const hidden = isProfileHiddenFrom(u, viewer);
  const role = roleOf(u);
  const parts = [
    String(u.username || '').toLowerCase(),
    String(u.usernameLower || '').toLowerCase(),
    String(u.fullName || '').toLowerCase(),
    role,
    ROLE_SEARCH_LABELS[role] || ''
  ];
  if (!hidden) {
    parts.push(String(u.description || '').toLowerCase());
    for (const tag of userTags(u)) parts.push(tag);
  }
  const hay = parts.join('\n');
  return tokens.every(t => hay.includes(t));
}
function userSearchScore(u, q, viewer) {
  const tokens = userQueryTokens(q);
  if (!tokens.length) return 1;
  if (!userMatchesQuery(u, q, viewer)) return 0;
  const hidden = isProfileHiddenFrom(u, viewer);
  const username = String(u.username || '').toLowerCase();
  const fullName = String(u.fullName || '').toLowerCase();
  const tags = hidden ? [] : userTags(u);
  let score = 1;
  for (const t of tokens) {
    if (username === t) score += 120;
    else if (username.startsWith(t)) score += 70;
    else if (username.includes(t)) score += 35;
    if (tags.includes(t)) score += 100;
    else if (tags.some(tag => tag.startsWith(t))) score += 55;
    else if (tags.some(tag => tag.includes(t))) score += 25;
    if (fullName === t) score += 60;
    else if (fullName.startsWith(t)) score += 30;
    else if (fullName.includes(t)) score += 15;
  }
  return score;
}

function premiumIsActive(u) {
  if (!u) return false;
  const until = Number(u.premiumUntil);
  return until === PREMIUM_FOREVER || (Number.isFinite(until) && until > Date.now());
}
function premiumInfo(u) {
  const until = Number(u.premiumUntil);
  return {
    active: premiumIsActive(u),
    forever: until === PREMIUM_FOREVER,
    until: until > 0 && until !== PREMIUM_FOREVER ? until : 0,
    plan: String((u && u.premiumPlan) || '')
  };
}
function emptyVerification() {
  return {
    dev: { active: false, since: 0, by: '', reason: '' },
    verified: { active: false, since: 0, by: '', reason: '' },
    organization: { active: false, name: '', description: '', website: '', since: 0, by: '', reason: '' }
  };
}
function ownerVerification(now) {
  const ts = now || Date.now();
  const v = emptyVerification();
  v.dev = { active: true, since: ts, by: 'system', reason: 'Владелец проекта Arsegramm' };
  v.verified = { active: true, since: ts, by: 'system', reason: 'Владелец проекта Arsegramm' };
  v.organization = {
    active: true, name: 'dev', description: 'Официальная организация проекта Arsegramm',
    website: '', since: ts, by: 'system', reason: 'Владелец проекта Arsegramm'
  };
  return v;
}
function normalizeVerification(value) {
  const out = emptyVerification();
  if (!value || typeof value !== 'object') return out;
  for (const type of ['dev', 'verified']) {
    const src = value[type];
    if (src && typeof src === 'object') {
      out[type].active = !!src.active;
      out[type].since = Number.isFinite(Number(src.since)) ? Number(src.since) : 0;
      out[type].by = String(src.by || '');
      out[type].reason = String(src.reason || '').slice(0, 300);
    }
  }
  const org = value.organization;
  if (org && typeof org === 'object') {
    out.organization.active = !!org.active;
    out.organization.name = String(org.name || '').slice(0, 80);
    out.organization.description = String(org.description || '').slice(0, 300);
    out.organization.website = String(org.website || '').slice(0, 200);
    out.organization.since = Number.isFinite(Number(org.since)) ? Number(org.since) : 0;
    out.organization.by = String(org.by || '');
    out.organization.reason = String(org.reason || '').slice(0, 300);
  }
  return out;
}
function verificationInfo(u) {
  const v = normalizeVerification(u && u.verification);
  const owner = roleOf(u) === 'owner';
  return {
    owner,
    dev: !!v.dev.active,
    verified: !!v.verified.active,
    organization: v.organization.active ? {
      name: v.organization.name || 'Организация',
      description: v.organization.description || '',
      website: v.organization.website || '',
      since: v.organization.since || 0
    } : null,
    devSince: v.dev.since || 0,
    verifiedSince: v.verified.since || 0
  };
}
function verifiedInfo(u) {
  // Legacy shape kept for older clients/tests. New clients use verificationInfo().
  const v = verificationInfo(u);
  const org = v.organization ? v.organization.name : '';
  return { verified: !!(v.owner || v.dev || v.verified || org), org: org || (v.owner ? 'dev' : '') };
}

function isContactOf(target, viewerLower) {
  return !!target && Array.isArray(target.contacts) && target.contacts.includes(viewerLower);
}

function canSeeLastSeen(viewer, target, online) {
  if (viewer && (isStaff(viewer) || viewer.usernameLower === target.usernameLower)) return true;
  const mode = (target.settings && target.settings.privacy && target.settings.privacy.lastSeen) || 'everyone';
  if (mode === 'everyone') return true;
  if (mode === 'contacts') return !!viewer && isContactOf(target, viewer.usernameLower);
  return false;
}

function publicUser(u, viewer) {
  const online = isOnline(u.usernameLower);
  const selfOrStaff = !!viewer && (rank(viewer) >= 2 || viewer.usernameLower === u.usernameLower);
  const showSeen = canSeeLastSeen(viewer, u, online);
  const hideProfile = isProfileHiddenFrom(u, viewer);
  const p = {
    username: u.username,
    fullName: u.fullName || u.username,
    avatar: u.avatar || '',
    description: hideProfile ? '' : (u.description || ''),
    tags: hideProfile ? [] : userTags(u),
    createdAt: u.createdAt || 0,
    role: roleOf(u),
    premium: premiumInfo(u),
    verified: verifiedInfo(u),
    verification: verificationInfo(u)
  };
  if (!hideProfile) {
    p.online = showSeen ? online : false;
    p.lastSeen = showSeen ? (u.lastSeen || 0) : null;
    const dnd = !!(u.settings && u.settings.dnd);
    p.status = online ? (dnd ? 'dnd' : 'online') : ((showSeen && u.lastSeen && Date.now() - u.lastSeen < RECENTLY_WINDOW) ? 'recently' : 'offline');
    p.lastSeenHidden = !showSeen;
    if (!selfOrStaff) {
      const walletMode = (u.settings && u.settings.privacy && u.settings.privacy.wallet) || 'nobody';
      const showWallet = walletMode === 'everyone' || (viewer && isContactOf(u, viewer.usernameLower) && walletMode !== 'nobody');
      if (showWallet) p.walletPublic = true;
    }
  } else {
    p.hidden = true;
  }
  return p;
}

// Private representation for the account owner.
function selfUser(u) {
  return Object.assign(publicUser(u, u), {
    coins: Number.isFinite(u.coins) ? u.coins : WELCOME_COINS,
    lastBonusAt: Number.isFinite(u.lastBonusAt) ? u.lastBonusAt : 0,
    settings: u.settings,
    contacts: u.contacts.slice(),
    blocked: u.blocked.slice(),
    pinnedMessages: (u.pinnedMessages || []).slice(),
    promoUsed: !!(u.promoUsed && u.promoUsed.length),
    premiumUntil: Number.isFinite(u.premiumUntil) ? u.premiumUntil : 0,
    premiumPlan: String(u.premiumPlan || ''),
    verifiedOrg: String(u.verifiedOrg || ''),
    verification: verificationInfo(u),
    verificationRaw: normalizeVerification(u.verification),
    warnings: (u.warnings || []).slice(-20),
    banned: !!u.banned,
    banReason: u.banReason || ''
  });
}

function isValidAvatar(v) {
  if (v === '') return true;
  if (typeof v !== 'string' || v.length > 400000) return false;
  return v.startsWith('http://') || v.startsWith('https://') || v.startsWith('data:image/') || v.startsWith('/storage/');
}

// ---------------------------------------------------------------------------
// Simple in-memory rate limiting / login protection
// ---------------------------------------------------------------------------

const rateBuckets = new Map();
function rateLimit(req, bucket, max, windowMs) {
  const key = bucket + '|' + clientIp(req);
  const now = Date.now();
  let b = rateBuckets.get(key);
  if (!b || b.resetAt <= now) { b = { count: 0, resetAt: now + windowMs }; rateBuckets.set(key, b); }
  b.count++;
  return b.count <= max;
}
const loginFails = new Map(); // key -> { count, first, until }
function loginLocked(username, ip) {
  const rec = loginFails.get('u|' + String(username).toLowerCase());
  if (rec && rec.until && rec.until > Date.now()) return rec.until;
  const ipRec = loginFails.get('ip|' + ip);
  if (ipRec && ipRec.until && ipRec.until > Date.now()) return ipRec.until;
  return 0;
}
function noteLoginFail(username, ip) {
  const now = Date.now();
  for (const [key, limit] of [['u|' + String(username).toLowerCase(), 8], ['ip|' + ip, 20]]) {
    let rec = loginFails.get(key);
    if (!rec || now - rec.first > 15 * 60 * 1000) rec = { count: 0, first: now, until: 0 };
    rec.count++;
    if (rec.count >= limit) rec.until = now + 15 * 60 * 1000;
    loginFails.set(key, rec);
  }
}
function clearLoginFails(username, ip) {
  loginFails.delete('u|' + String(username).toLowerCase());
  loginFails.delete('ip|' + ip);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of rateBuckets) if (b.resetAt <= now) rateBuckets.delete(k);
  for (const [k, r] of loginFails) if ((r.until && r.until <= now) || now - r.first > 15 * 60 * 1000) loginFails.delete(k);
}, 60 * 1000).unref();

// ---------------------------------------------------------------------------
// Business rules shared by HTTP & WebSocket
// ---------------------------------------------------------------------------

function canUsersMessage(fromUser, target) {
  if (!fromUser || !target) return 'Получатель не найден';
  const fromKey = fromUser.usernameLower;
  const toKey = target.usernameLower;
  if (Array.isArray(target.blocked) && target.blocked.includes(fromKey)) return 'Получатель ограничил переписку с вами';
  if (Array.isArray(fromUser.blocked) && fromUser.blocked.includes(toKey)) return 'Разблокируйте пользователя, чтобы писать ему';
  const who = (target.settings && target.settings.privacy && target.settings.privacy.whoCanMessage) || 'everyone';
  if (who === 'contacts' && !(Array.isArray(target.contacts) && target.contacts.includes(fromKey))) {
    return 'Пользователь принимает сообщения только от контактов';
  }
  return null;
}

function messageVisibleTo(m, user) {
  if (!m || !user) return false;
  const key = user.usernameLower;
  const f = String(m.from || '').toLowerCase();
  const t = String(m.to || '').toLowerCase();
  return f === key || t === key;
}

function publicMessage(m) { return m; }

function selfTx(tx, u) {
  const key = u.usernameLower;
  if (!tx) return null;
  const out = Object.assign({}, tx);
  if (String(tx.from || '').toLowerCase() === key && String(tx.to || '').toLowerCase() === key) out.direction = 'self';
  else if (String(tx.from || '').toLowerCase() === key) out.direction = 'out';
  else out.direction = 'in';
  return out;
}


// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4',
  '.zip': 'application/zip', '.webmanifest': 'application/manifest+json'
};

function corsOrigin(req) {
  const cfg = String(config.corsOrigins || '*').trim();
  if (cfg === '*') return '*';
  const list = cfg.split(',').map(s => s.trim()).filter(Boolean);
  const origin = req && req.headers && req.headers.origin;
  if (origin && list.includes(origin)) return origin;
  return list[0] || '*';
}

function setCORS(req, res) {
  res.setHeader('Access-Control-Allow-Origin', corsOrigin(req));
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function sendJSON(req, res, status, obj) {
  if (res.headersSent) return;
  setCORS(req, res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new Error('too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = text ? JSON.parse(text) : {};
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch (e) { reject(new Error('bad_json')); }
    });
    req.on('error', () => { if (!done) { done = true; reject(new Error('bad_request')); } });
  });
}

function serveFile(req, res, root, relPath) {
  let decoded;
  try { decoded = decodeURIComponent(relPath); } catch (e) { return false; }
  const rootAbs = path.resolve(root);
  const full = path.resolve(rootAbs, '.' + path.sep + decoded);
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) return false;
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return false;
  const ext = path.extname(full).toLowerCase();
  setCORS(req, res);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600'
  });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(full).pipe(res);
  return true;
}

function serveEmbedded(req, res, urlPath) {
  if (!EMBEDDED) return false;
  const item = EMBEDDED[urlPath];
  if (!item || typeof item.data !== 'string') return false;
  const buf = Buffer.from(item.data, 'base64');
  const ext = path.extname(urlPath).toLowerCase();
  setCORS(req, res);
  res.writeHead(200, {
    'Content-Type': item.mime || MIME[ext] || 'application/octet-stream',
    'Content-Length': buf.length,
    'Cache-Control': (ext === '.html' || ext === '.js' || ext === '.css') ? 'no-cache' : 'public, max-age=3600'
  });
  res.end(req.method === 'HEAD' ? undefined : buf);
  return true;
}

// ---------------------------------------------------------------------------
// Uploads: validation + protected downloads
// ---------------------------------------------------------------------------

// Extension -> allowed MIME types. Executable/script types are never accepted.
const UPLOAD_TYPES = {
  '.jpg': ['image/jpeg'], '.jpeg': ['image/jpeg'], '.png': ['image/png'], '.gif': ['image/gif'],
  '.webp': ['image/webp'], '.bmp': ['image/bmp'],
  '.pdf': ['application/pdf'], '.txt': ['text/plain'], '.md': ['text/markdown', 'text/plain'],
  '.csv': ['text/csv', 'text/plain', 'application/vnd.ms-excel'],
  '.doc': ['application/msword'], '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.xls': ['application/vnd.ms-excel'], '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  '.ppt': ['application/vnd.ms-powerpoint'], '.pptx': ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  '.odt': ['application/vnd.oasis.opendocument.text'], '.ods': ['application/vnd.oasis.opendocument.spreadsheet'],
  '.rtf': ['application/rtf', 'text/rtf'],
  '.zip': ['application/zip', 'application/x-zip-compressed'],
  '.rar': ['application/vnd.rar', 'application/x-rar-compressed'],
  '.7z': ['application/x-7z-compressed'],
  '.tar': ['application/x-tar'], '.gz': ['application/gzip', 'application/x-gzip'],
  '.mp3': ['audio/mpeg'], '.ogg': ['audio/ogg'], '.wav': ['audio/wav', 'audio/x-wav'], '.m4a': ['audio/mp4', 'audio/x-m4a'],
  '.mp4': ['video/mp4'], '.webm': ['video/webm'], '.mov': ['video/quicktime']
};
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'];

function sanitizeFileName(name) {
  let s = String(name || 'file');
  s = s.replace(/[\x00-\x1f\x7f]/g, '').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').trim();
  if (!s) s = 'file';
  if (s.length > 150) {
    const ext = path.extname(s).slice(0, 12);
    s = s.slice(0, 150 - ext.length) + ext;
  }
  return s;
}

// Returns { ok:true, ext, mime } or { ok:false, error }.
function validateUpload(name, mimeRaw, buf) {
  const clean = sanitizeFileName(name);
  const ext = path.extname(clean).toLowerCase();
  const allowed = UPLOAD_TYPES[ext];
  if (!allowed) return { ok: false, error: 'Тип файла не разрешён (можно: изображения, документы, архивы, аудио и видео)' };
  if (!buf || !buf.length) return { ok: false, error: 'Пустой файл' };
  if (buf.length > config.maxFileSize) return { ok: false, error: 'Файл слишком большой (максимум ' + Math.floor(config.maxFileSize / 1048576) + ' МБ)' };
  const mime = String(mimeRaw || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  if (mime && mime !== 'application/octet-stream' && !allowed.includes(mime)) {
    return { ok: false, error: 'Содержимое файла не соответствует расширению' };
  }
  const b = buf;
  const starts = (arr) => arr.every((v, i) => b[i] === v);
  // Basic magic-byte sanity checks against disguised files.
  if (ext === '.jpg' || ext === '.jpeg') { if (!starts([0xFF, 0xD8, 0xFF])) return { ok: false, error: 'Повреждённое изображение JPEG' }; }
  else if (ext === '.png') { if (!starts([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) return { ok: false, error: 'Повреждённое изображение PNG' }; }
  else if (ext === '.gif') { const h = b.slice(0, 6).toString('ascii'); if (h !== 'GIF87a' && h !== 'GIF89a') return { ok: false, error: 'Повреждённое изображение GIF' }; }
  else if (ext === '.webp') { if (!(b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP')) return { ok: false, error: 'Повреждённое изображение WebP' }; }
  else if (ext === '.bmp') { if (!starts([0x42, 0x4D])) return { ok: false, error: 'Повреждённое изображение BMP' }; }
  else if (ext === '.pdf') { if (b.slice(0, 5).toString('ascii') !== '%PDF-') return { ok: false, error: 'Повреждённый PDF' }; }
  else if (ext === '.zip' || ext === '.docx' || ext === '.xlsx' || ext === '.pptx' || ext === '.odt' || ext === '.ods') {
    if (!starts([0x50, 0x4B])) return { ok: false, error: 'Повреждённый архив/документ' };
  } else if (ext === '.rar') { if (!starts([0x52, 0x61, 0x72, 0x21])) return { ok: false, error: 'Повреждённый архив RAR' }; }
  else if (ext === '.7z') { if (!starts([0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C])) return { ok: false, error: 'Повреждённый архив 7z' }; }
  else if (ext === '.gz') { if (!starts([0x1F, 0x8B])) return { ok: false, error: 'Повреждённый архив GZ' }; }
  return { ok: true, ext, mime: allowed[0], name: clean };
}

function serveProtectedFile(req, res, fid, url) {
  const f = filesIndex[fid];
  if (!f) { sendJSON(req, res, 404, { error: 'Файл не найден' }); return; }
  let token = '';
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) token = authHeader.slice(7);
  if (!token) token = url.searchParams.get('token') || '';
  const viewer = findUserByToken(token);
  if (!viewer) { sendJSON(req, res, 401, { error: 'Требуется авторизация' }); return; }
  const key = viewer.usernameLower;
  let allowed = f.owner === key || rank(viewer) >= 2;
  if (!allowed) {
    allowed = messageLog.some(m => m && m.type === 'file' && m.fileId === fid &&
      String(m.from || '').toLowerCase() === key && String(m.to || '').toLowerCase() === key) ||
      messageLog.some(m => m && m.type === 'file' && m.fileId === fid &&
        (String(m.from || '').toLowerCase() === key || String(m.to || '').toLowerCase() === key));
  }
  if (!allowed) { sendJSON(req, res, 403, { error: 'Нет доступа к файлу' }); return; }
  const full = path.join(UPLOAD_DIR, path.basename(f.stored));
  if (!fs.existsSync(full)) { sendJSON(req, res, 404, { error: 'Файл отсутствует на диске' }); return; }
  const stat = fs.statSync(full);
  const inline = IMAGE_EXTS.includes(String(f.ext || '').toLowerCase());
  setCORS(req, res);
  res.writeHead(200, {
    'Content-Type': inline ? f.mime : 'application/octet-stream',
    'Content-Length': stat.size,
    'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(f.name || 'file'),
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=3600'
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(full).pipe(res);
}

// ---------------------------------------------------------------------------
// Static hosting
// ---------------------------------------------------------------------------

function handleStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (pathname === '/' || pathname === '/index.html') {
    if (serveEmbedded(req, res, '/index.html')) return true;
    if (serveFile(req, res, APP_DIR, 'index.html')) return true;
  }
  if (pathname === '/app.css' || pathname === '/app.js') {
    if (serveEmbedded(req, res, pathname)) return true;
    if (serveFile(req, res, APP_DIR, pathname.slice(1))) return true;
  }
  if (pathname.startsWith('/app/')) {
    if (serveEmbedded(req, res, pathname)) return true;
    if (serveFile(req, res, APP_DIR, pathname.slice(5))) return true;
  }
  // Only icons are public; uploaded files are served through /api/files/:id with access checks.
  if (pathname.startsWith('/storage/icons/')) {
    if (serveEmbedded(req, res, pathname)) return true;
    const rel = pathname.slice('/storage/icons/'.length);
    if (serveFile(req, res, ICONS_DIR, rel)) return true;
    if (path.resolve(ICONS_DIR) !== path.resolve(path.join(CODE_ROOT, 'storage', 'icons'))) {
      if (serveFile(req, res, path.join(CODE_ROOT, 'storage', 'icons'), rel)) return true;
    }
    if (serveFile(req, res, path.join(CODE_ROOT, 'WEB', 'storage', 'icons'), rel)) return true;
    return true;
  }
  if (pathname.startsWith('/storage/')) {
    sendJSON(req, res, 404, { error: 'Не найдено' });
    return true;
  }
  if (pathname === '/site' || pathname === '/site/' || pathname === '/site/index.html') {
    if (serveEmbedded(req, res, '/site/index.html')) return true;
    if (serveFile(req, res, SITE_DIR, 'index.html')) return true;
  }
  if (pathname.startsWith('/site/')) {
    if (serveEmbedded(req, res, pathname)) return true;
    if (serveFile(req, res, SITE_DIR, pathname.slice(6))) return true;
  }
  if (pathname.startsWith('/downloads/')) {
    const name = pathname.slice(11);
    if (/^[A-Za-z0-9._ -]+$/.test(name) && !name.includes('..')) {
      const full = path.join(DOWNLOADS_DIR, name);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const ext = path.extname(full).toLowerCase();
        setCORS(req, res);
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Content-Length': fs.statSync(full).size,
          'Content-Disposition': 'attachment; filename="' + name.replace(/[^A-Za-z0-9._-]/g, '_') + '"',
          'Cache-Control': 'public, max-age=3600'
        });
        if (req.method === 'HEAD') { res.end(); return true; }
        fs.createReadStream(full).pipe(res);
        return true;
      }
    }
    sendJSON(req, res, 404, { error: 'Файл не найден' });
    return true;
  }
  if (pathname === '/favicon.ico') {
    if (serveEmbedded(req, res, '/favicon.ico')) return true;
    if (serveFile(req, res, ICONS_DIR, 'arsegramm.ico')) return true;
    if (serveFile(req, res, path.join(CODE_ROOT, 'storage', 'icons'), 'arsegramm.ico')) return true;
    res.writeHead(204); res.end(); return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Public API (no auth): config, info, gifts, register, login, support
// ---------------------------------------------------------------------------

async function handlePublicApi(req, res, url, pathname, method) {
  if (pathname === '/api/config' && method === 'GET') {
    if (!rateLimit(req, 'config', 600, 60 * 1000)) { sendJSON(req, res, 429, { error: 'Слишком много запросов' }); return true; }
    sendJSON(req, res, 200, {
      maxMessageLength: config.maxMessageLength,
      maxFileSize: config.maxFileSize,
      maxUploadMb: Math.floor(config.maxFileSize / 1048576),
      welcomeCoins: WELCOME_COINS,
      bonusAmount: BONUS_AMOUNT,
      bonusIntervalMs: BONUS_INTERVAL,
      version: VERSION,
      options: { fonts: FONTS, wallpapers: WALLPAPERS, bubbleStyles: BUBBLE_STYLES, accentDefault: defaultSettings().accent }
    });
    return true;
  }

  if (pathname === '/api/info' && method === 'GET') {
    sendJSON(req, res, 200, {
      name: APP_NAME,
      version: VERSION,
      host: config.host,
      port: config.port,
      online: onlineUserKeys().length,
      onlineUsers: visibleOnlineFor(null),
      registered: users.length,
      uptime: Math.floor(process.uptime()),
      maxFileSize: config.maxFileSize,
      maxMessageLength: config.maxMessageLength
    });
    return true;
  }

  if (pathname === '/api/gifts' && method === 'GET') {
    sendJSON(req, res, 200, { gifts: currentGifts(), rarities: RARITY_LABELS });
    return true;
  }

  if (pathname === '/api/register' && method === 'POST') {
    if (!rateLimit(req, 'register', 20, 60 * 60 * 1000)) {
      sendJSON(req, res, 429, { error: 'Слишком много попыток регистрации. Попробуйте позже' }); return true;
    }
    const body = await readBody(req, 1024 * 1024);
    const usernameRaw = typeof body.username === 'string' ? body.username.trim() : '';
    const fullName = cleanString(body.fullName || usernameRaw, 50);
    const password = typeof body.password === 'string' ? body.password : '';
    const description = cleanString(body.description || '', 300);
    const avatar = body.avatar === undefined || body.avatar === null ? '' : body.avatar;
    let tags;
    try { tags = normalizeTags(body.tags); }
    catch (e) { sendJSON(req, res, 400, { error: e.message }); return true; }

    if (!USERNAME_RE.test(usernameRaw)) { sendJSON(req, res, 400, { error: 'Username: 3–20 символов, только латиница, цифры и _' }); return true; }
    if (!fullName) { sendJSON(req, res, 400, { error: 'Укажите имя' }); return true; }
    if (password.length < 6 || password.length > 100) { sendJSON(req, res, 400, { error: 'Пароль должен быть от 6 до 100 символов' }); return true; }
    if (body.passwordRepeat !== undefined && body.passwordRepeat !== password) {
      sendJSON(req, res, 400, { error: 'Пароли не совпадают' }); return true;
    }
    if (description === null) { sendJSON(req, res, 400, { error: 'Описание слишком длинное' }); return true; }
    if (!isValidAvatar(avatar)) { sendJSON(req, res, 400, { error: 'Некорректный аватар' }); return true; }
    if (findUser(usernameRaw)) { sendJSON(req, res, 409, { error: 'Пользователь с таким username уже существует' }); return true; }

    const usernameLower = usernameRaw.toLowerCase();
    const pinnedOwner = isPinnedOwnerUsername(usernameLower);
    const user = {
      username: usernameRaw,
      usernameLower,
      fullName,
      passwordHash: hashPassword(password),
      avatar: avatar || '',
      description: description || '',
      tags,
      coins: WELCOME_COINS,
      lastBonusAt: 0,
      role: pinnedOwner ? 'owner' : 'user',
      settings: defaultSettings(),
      contacts: [],
      blocked: [],
      pinnedMessages: [],
      promoUsed: [],
      premiumUntil: pinnedOwner ? PREMIUM_FOREVER : 0,
      premiumPlan: pinnedOwner ? 'owner' : '',
      verifiedOrg: pinnedOwner ? VERIFIED_ORG_OWNER : '',
      verification: pinnedOwner ? ownerVerification() : emptyVerification(),
      warnings: [],
      banned: false,
      banReason: '',
      createdAt: Date.now(),
      lastSeen: Date.now()
    };
    users.push(user);
    saveUsers();
    if (WELCOME_COINS > 0) addCoinTx({ from: 'system', to: user.username, amount: WELCOME_COINS, type: 'welcome', note: 'Приветственный бонус' });
    const token = createSession(user, req);
    logAudit('system', 'register', user.username, 'role=' + user.role);
    sendJSON(req, res, 200, { user: selfUser(user), token });
    return true;
  }

  if (pathname === '/api/login' && method === 'POST') {
    if (!rateLimit(req, 'login', 60, 15 * 60 * 1000)) {
      sendJSON(req, res, 429, { error: 'Слишком много попыток входа. Попробуйте позже' }); return true;
    }
    const body = await readBody(req, 1024 * 1024);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const ip = clientIp(req);
    const lockedUntil = loginLocked(username, ip);
    if (lockedUntil) {
      const mins = Math.max(1, Math.ceil((lockedUntil - Date.now()) / 60000));
      sendJSON(req, res, 429, { error: 'Слишком много неудачных попыток входа. Повторите через ' + mins + ' мин' });
      return true;
    }
    const user = findUser(username);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      noteLoginFail(username, ip);
      sendJSON(req, res, 401, { error: 'Неверный username или пароль' });
      return true;
    }
    if (checkBan(user)) {
      sendJSON(req, res, 403, { error: 'Аккаунт заблокирован' + (user.banReason ? ': ' + user.banReason : '') });
      return true;
    }
    clearLoginFails(username, ip);
    user.lastSeen = Date.now();
    saveUsers();
    const token = createSession(user, req);
    sendJSON(req, res, 200, { user: selfUser(user), token });
    return true;
  }

  if (pathname === '/api/support' && method === 'POST') {
    if (!rateLimit(req, 'support', 10, 60 * 60 * 1000)) {
      sendJSON(req, res, 429, { error: 'Слишком много обращений. Попробуйте позже' }); return true;
    }
    const body = await readBody(req, 64 * 1024);
    const name = cleanString(body.name || '', 80) || 'Гость';
    const contact = cleanString(body.contact || '', 120) || '';
    const message = cleanString(body.message || '', 2000);
    if (!message || message.length < 5) {
      sendJSON(req, res, 400, { error: 'Опишите вопрос подробнее (минимум 5 символов)' }); return true;
    }
    let list = readJSON(SUPPORT_FILE, []);
    if (!Array.isArray(list)) list = [];
    list.push({
      id: 'sup_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex'),
      name, contact, message, status: 'open', time: Date.now()
    });
    if (list.length > 1000) list = list.slice(-1000);
    writeJSON(SUPPORT_FILE, list);
    sendJSON(req, res, 200, { ok: true });
    return true;
  }

  return false;
}


// ---------------------------------------------------------------------------
// Shared account helpers
// ---------------------------------------------------------------------------

function checkBan(u) {
  if (!u) return false;
  if (u.banned && u.banUntil && u.banUntil <= Date.now()) {
    u.banned = false;
    u.banReason = '';
    u.banUntil = 0;
    saveUsers();
  }
  return !!u.banned;
}

function pushNotify(username, category, title, body, data) {
  sendTo(username, { type: 'notify', category, title, body, data: data || null });
}

function syncSelf(u) {
  sendTo(u.username, { type: 'user_sync', user: selfUser(u) });
}

function walletSnapshot(me) {
  const now = Date.now();
  const nextBonusAt = (me.lastBonusAt || 0) + BONUS_INTERVAL;
  const key = me.usernameLower;
  const history = coinLog
    .filter(t => t && (String(t.from || '').toLowerCase() === key || String(t.to || '').toLowerCase() === key))
    .slice(-60).reverse().map(t => selfTx(t, me));
  const giftFrom = (m) => Object.assign({
    id: m.id, from: m.from, fromName: m.fromName || m.from, to: m.to,
    gift: m.gift, congrats: m.congrats || '', time: m.time
  }, {});
  const giftsReceived = messageLog
    .filter(m => m && m.type === 'gift' && String(m.to || '').toLowerCase() === key)
    .slice(-60).reverse().map(giftFrom);
  const giftsSent = messageLog
    .filter(m => m && m.type === 'gift' && String(m.from || '').toLowerCase() === key && m.to !== 'favorites')
    .slice(-60).reverse().map(giftFrom);
  return {
    coins: Number.isFinite(me.coins) ? me.coins : WELCOME_COINS,
    bonusAmount: BONUS_AMOUNT,
    lastBonusAt: me.lastBonusAt || 0,
    nextBonusAt,
    canBonus: now >= nextBonusAt,
    promoUsed: !!(me.promoUsed && me.promoUsed.length),
    promoAmount: PROMO_AMOUNT,
    gifts: currentGifts(),
    history,
    giftsReceived,
    giftsSent
  };
}

function buildGiftPayload(g, serial) {
  const limited = Number.isInteger(g.supply) && g.supply > 0;
  return {
    id: g.id, name: g.name, emoji: g.emoji, price: g.price, rarity: g.rarity,
    rarityLabel: g.rarityLabel || RARITY_LABELS[g.rarity] || g.rarity, category: g.category,
    animation: g.animation, description: g.description,
    backdrop: g.backdrop || 'nebula', pattern: g.pattern || 'stars',
    symbol: g.symbol || '✦', model: g.model || 'orb',
    limited, supply: limited ? g.supply : null, totalSupply: limited ? g.supply : null,
    serial: serial || 0,
    convertValue: g.convertValue || giftConvertValue(g.price),
    upgradeTo: g.upgradeTo || null,
    converted: false, convertedAt: 0, convertedValue: 0, upgradedFrom: null
  };
}

// Server-authoritative gift purchase. Returns { ok, msg, coins } or { ok:false, error, status }.
function sendGiftCore(sender, toUsername, giftId, congratsRaw, id, requireId) {
  const to = typeof toUsername === 'string' ? toUsername.trim() : '';
  const gift = findGift(String(giftId || ''));
  if (!gift) return { ok: false, error: 'Некорректный подарок', status: 400 };
  if (!to || to === 'favorites' || to.toLowerCase() === sender.usernameLower) {
    return { ok: false, error: 'Подарок можно отправить только другому пользователю', status: 400 };
  }
  const target = findUser(to);
  if (!target || checkBan(target)) return { ok: false, error: 'Получатель не найден', status: 404 };
  const congrats = cleanString(congratsRaw === undefined || congratsRaw === null ? '' : String(congratsRaw), 200);
  if (congrats === null) return { ok: false, error: 'Поздравление слишком длинное (до 200 символов)', status: 400 };
  let mid = cleanString(id, 64);
  if (!mid) {
    if (requireId) return { ok: false, error: 'Некорректный идентификатор сообщения', status: 400 };
    mid = 'g_' + Date.now().toString(36) + '_' + crypto.randomBytes(5).toString('hex');
  }
  if (messageLog.some(m => m && m.id === mid)) {
    return { ok: false, error: 'Подарок уже отправлен (дубликат)', status: 409 };
  }
  if (gift.soldOut) {
    return { ok: false, error: 'Тираж подарка «' + gift.name + '» закончился', status: 409 };
  }
  const balance = Number.isFinite(sender.coins) ? sender.coins : 0;
  if (balance < gift.price) {
    return { ok: false, error: 'Недостаточно ArseCoin: не хватает ' + (gift.price - balance), status: 400 };
  }
  sender.coins = balance - gift.price;
  giftSales[gift.id] = giftSalesUsed(gift.id) + 1;
  const serial = giftSales[gift.id];
  saveGiftSales();
  addCoinTx({
    from: sender.username, to: target.username, amount: gift.price, type: 'gift',
    giftId: gift.id, giftName: gift.name, rarity: gift.rarity,
    note: congrats || '', ref: mid
  });
  saveUsers();
  const msg = {
    id: mid, type: 'gift', from: sender.username, fromName: sender.fullName || sender.username, to: target.username,
    content: '', congrats,
    gift: buildGiftPayload(gift, serial),
    replyTo: null, forwardedFrom: null, edited: false, time: Date.now(), delivered: false
  };
  storeAndSend(msg);
  sendTo(sender.username, { type: 'wallet', coins: sender.coins, lastBonusAt: sender.lastBonusAt || 0 });
  pushNotify(target.username, 'gift', 'Вам подарок: ' + gift.name + ' ' + gift.emoji,
    'От ' + (sender.fullName || sender.username) + (congrats ? ' — «' + congrats + '»' : ''),
    { from: sender.username, giftId: gift.id, price: gift.price, messageId: msg.id });
  logAudit(sender.username, 'gift_send', gift.id, 'to=' + target.username + '; price=' + gift.price + '; serial=' + serial + '; msg=' + mid);
  return { ok: true, msg, coins: sender.coins, gift };
}

// Finds a received gift owned by `me` that can still be upgraded/converted.
function ownedGiftMessage(me, messageId) {
  const mid = cleanString(messageId, 64);
  if (!mid) return { error: 'Некорректный идентификатор подарка', status: 400 };
  const m = messageLog.find(x => x && x.id === mid);
  if (!m || m.type !== 'gift' || !m.gift) return { error: 'Подарок не найден', status: 404 };
  if (String(m.to || '').toLowerCase() !== me.usernameLower) {
    return { error: 'Этот подарок вам не принадлежит', status: 403 };
  }
  if (m.gift.converted) return { error: 'Подарок уже обменян на ArseCoin', status: 409 };
  return { msg: m };
}

function notifyGiftUpdated(msg, reason, actorName) {
  const evt = { type: 'gift_updated', message: msg, reason, by: actorName };
  sendTo(msg.from, evt);
  sendTo(msg.to, evt);
}

// Upgrade a received collectible gift to the next gift in its chain by paying the price difference.
function upgradeGiftCore(me, messageId) {
  const own = ownedGiftMessage(me, messageId);
  if (own.error) return { ok: false, error: own.error, status: own.status };
  const m = own.msg;
  const base = DEFAULT_GIFTS.find(g => g.id === m.gift.id);
  const nextId = m.gift.upgradeTo !== undefined ? m.gift.upgradeTo : (base && base.upgradeTo);
  const targetBase = nextId ? DEFAULT_GIFTS.find(g => g.id === nextId) : null;
  const target = targetBase ? findGift(targetBase.id) : null;
  if (!target) return { ok: false, error: 'У этого подарка нет доступного улучшения', status: 400 };
  if (target.soldOut) return { ok: false, error: 'Тираж подарка «' + target.name + '» закончился', status: 409 };
  const paid = Number.isFinite(m.gift.price) ? m.gift.price : 0;
  const cost = Math.max(0, target.price - paid);
  const balance = Number.isFinite(me.coins) ? me.coins : 0;
  if (balance < cost) {
    return { ok: false, error: 'Недостаточно ArseCoin для улучшения: нужно ещё ' + (cost - balance) + ' AC', status: 400 };
  }
  const old = { id: m.gift.id, name: m.gift.name, emoji: m.gift.emoji, price: paid, rarity: m.gift.rarity };
  me.coins = balance - cost;
  giftSales[target.id] = giftSalesUsed(target.id) + 1;
  const serial = giftSales[target.id];
  saveGiftSales();
  const nextGift = buildGiftPayload(target, serial);
  nextGift.upgradedFrom = old;
  m.gift = nextGift;
  m.upgradedAt = Date.now();
  saveMessageLog();
  saveUsers();
  if (cost > 0) {
    addCoinTx({
      from: me.username, to: 'system', amount: cost, type: 'gift_upgrade',
      giftId: target.id, giftName: target.name, rarity: target.rarity,
      note: 'Улучшение подарка «' + old.name + '» → «' + target.name + '»', ref: m.id
    });
  }
  sendTo(me.username, { type: 'wallet', coins: me.coins, lastBonusAt: me.lastBonusAt || 0 });
  notifyGiftUpdated(m, 'upgrade', me.username);
  return { ok: true, msg: m, gift: target, coins: me.coins, cost, serial, totalSupply: target.supply || null };
}

// Convert a received gift back into ArseCoin (70% of its price, fixed at send time).
function convertGiftCore(me, messageId) {
  const own = ownedGiftMessage(me, messageId);
  if (own.error) return { ok: false, error: own.error, status: own.status };
  const m = own.msg;
  const value = (Number.isInteger(m.gift.convertValue) && m.gift.convertValue > 0)
    ? m.gift.convertValue : giftConvertValue(m.gift.price);
  me.coins = (Number.isFinite(me.coins) ? me.coins : 0) + value;
  m.gift.converted = true;
  m.gift.convertedAt = Date.now();
  m.gift.convertedValue = value;
  saveMessageLog();
  saveUsers();
  addCoinTx({
    from: 'system', to: me.username, amount: value, type: 'gift_convert',
    giftId: m.gift.id, giftName: m.gift.name, rarity: m.gift.rarity,
    note: 'Обмен подарка «' + m.gift.name + '» на ArseCoin', ref: m.id
  });
  sendTo(me.username, { type: 'wallet', coins: me.coins, lastBonusAt: me.lastBonusAt || 0 });
  notifyGiftUpdated(m, 'convert', me.username);
  return { ok: true, msg: m, gift: m.gift, coins: me.coins, value };
}

function messagesBetween(me, withName) {
  const key = me.usernameLower;
  if (withName === 'favorites') {
    return messageLog.filter(m => m && String(m.from || '').toLowerCase() === key && String(m.to || '').toLowerCase() === 'favorites');
  }
  const peer = String(withName || '').toLowerCase();
  return messageLog.filter(m => m && (
    (String(m.from || '').toLowerCase() === key && String(m.to || '').toLowerCase() === peer) ||
    (String(m.from || '').toLowerCase() === peer && String(m.to || '').toLowerCase() === key)
  ));
}

function sessionsList(me, currentToken) {
  const key = me.usernameLower;
  return Object.keys(sessions)
    .filter(t => sessions[t] && String(sessions[t].username || '').toLowerCase() === key)
    .map(t => ({
      id: tokenId(t),
      current: t === currentToken,
      createdAt: sessions[t].createdAt || 0,
      lastSeen: sessions[t].lastSeen || sessions[t].createdAt || 0,
      ip: sessions[t].ip || '',
      userAgent: sessions[t].userAgent || ''
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

// ---------------------------------------------------------------------------
// Authenticated user API
// ---------------------------------------------------------------------------

async function handleUserApi(req, res, url, pathname, method, me, token) {
  // ---- logout ----
  if (pathname === '/api/logout' && method === 'POST') {
    if (token && sessions[token]) {
      delete sessions[token];
      saveSessions();
      closeSessionSockets(token, 'Вы вышли из аккаунта на этом устройстве');
    }
    sendJSON(req, res, 200, { ok: true });
    return true;
  }

  if (me.banned || checkBan(me)) {
    sendJSON(req, res, 403, { error: 'Аккаунт заблокирован' + (me.banReason ? ': ' + me.banReason : ''), banned: true });
    return true;
  }

  // ---- account ----
  if (pathname === '/api/me' && method === 'GET') {
    sendJSON(req, res, 200, { user: selfUser(me), server: { name: APP_NAME, version: VERSION } });
    return true;
  }

  if (pathname === '/api/settings') {
    if (method === 'GET') { sendJSON(req, res, 200, { settings: me.settings }); return true; }
    if (method === 'PATCH') {
      const body = await readBody(req, 2 * 1024 * 1024);
      let next;
      try { next = sanitizeSettingsPatch(me, body); }
      catch (e) { sendJSON(req, res, 400, { error: e.message }); return true; }
      me.settings = next;
      saveUsers();
      sendTo(me.username, { type: 'settings', settings: me.settings });
      sendTo(me.username, { type: 'user_sync', user: selfUser(me) });
      sendJSON(req, res, 200, { settings: me.settings, user: selfUser(me) });
      return true;
    }
  }

  if (pathname === '/api/profile' && method === 'PATCH') {
    const body = await readBody(req, 1024 * 1024);
    let nextFullName, nextDescription, nextAvatar, nextTags;
    if (body.fullName !== undefined) {
      const fullName = cleanString(body.fullName, 50);
      if (!fullName) { sendJSON(req, res, 400, { error: 'Некорректное имя' }); return true; }
      nextFullName = fullName;
    }
    if (body.description !== undefined) {
      const description = cleanString(body.description, 300);
      if (description === null) { sendJSON(req, res, 400, { error: 'Описание слишком длинное' }); return true; }
      nextDescription = description;
    }
    if (body.avatar !== undefined) {
      if (!isValidAvatar(body.avatar)) { sendJSON(req, res, 400, { error: 'Некорректный аватар' }); return true; }
      nextAvatar = body.avatar;
    }
    if (body.tags !== undefined) {
      try { nextTags = normalizeTags(body.tags); }
      catch (e) { sendJSON(req, res, 400, { error: e.message }); return true; }
    }
    if (nextFullName !== undefined) me.fullName = nextFullName;
    if (nextDescription !== undefined) me.description = nextDescription;
    if (nextAvatar !== undefined) me.avatar = nextAvatar;
    if (nextTags !== undefined) me.tags = nextTags;
    saveUsers();
    broadcast({ type: 'user_updated', user: publicUser(me, null) });
    syncSelf(me);
    sendJSON(req, res, 200, { user: selfUser(me) });
    return true;
  }

  // ---- sessions ----
  if (pathname === '/api/sessions' && method === 'GET') {
    sendJSON(req, res, 200, { sessions: sessionsList(me, token) });
    return true;
  }
  if (pathname === '/api/sessions/revoke-others' && method === 'POST') {
    let revoked = 0;
    for (const t of Object.keys(sessions)) {
      const s = sessions[t];
      if (s && String(s.username || '').toLowerCase() === me.usernameLower && t !== token) {
        delete sessions[t]; closeSessionSockets(t, 'Сессия завершена владельцем аккаунта'); revoked++;
      }
    }
    if (revoked) { saveSessions(); logAudit(me.username, 'sessions_revoke_others', me.username, 'revoked=' + revoked); }
    sendJSON(req, res, 200, { ok: true, revoked, sessions: sessionsList(me, token) });
    return true;
  }
  if (pathname.startsWith('/api/sessions/') && method === 'DELETE') {
    const sid = decodeURIComponent(pathname.slice('/api/sessions/'.length));
    let found = null;
    for (const t of Object.keys(sessions)) {
      if (sessions[t] && String(sessions[t].username || '').toLowerCase() === me.usernameLower && tokenId(t) === sid) { found = t; break; }
    }
    if (!found) { sendJSON(req, res, 404, { error: 'Сессия не найдена' }); return true; }
    delete sessions[found];
    saveSessions();
    closeSessionSockets(found, 'Сессия завершена');
    logAudit(me.username, 'session_revoke', me.username, 'session=' + sid);
    sendJSON(req, res, 200, { ok: true, sessions: sessionsList(me, token) });
    return true;
  }

  // ---- wallet / ArseCoin ----
  if (pathname === '/api/wallet' && method === 'GET') {
    sendJSON(req, res, 200, walletSnapshot(me));
    return true;
  }

  if (pathname === '/api/bonus' && method === 'POST') {
    const now = Date.now();
    const nextBonusAt = (me.lastBonusAt || 0) + BONUS_INTERVAL;
    if (now < nextBonusAt) {
      const left = nextBonusAt - now;
      const h = Math.floor(left / 3600000);
      const m = Math.floor((left % 3600000) / 60000);
      sendJSON(req, res, 429, { error: 'Бонус уже получен. Следующий через ' + h + ' ч ' + m + ' мин', coins: me.coins, nextBonusAt });
      return true;
    }
    me.coins = (Number.isFinite(me.coins) ? me.coins : WELCOME_COINS) + BONUS_AMOUNT;
    me.lastBonusAt = now;
    saveUsers();
    addCoinTx({ from: 'system', to: me.username, amount: BONUS_AMOUNT, type: 'bonus', note: 'Ежедневный бонус' });
    sendTo(me.username, { type: 'wallet', coins: me.coins, lastBonusAt: me.lastBonusAt });
    pushNotify(me.username, 'bonus', 'Ежедневный бонус получен', '+' + BONUS_AMOUNT + ' ArseCoin', { amount: BONUS_AMOUNT });
    syncSelf(me);
    sendJSON(req, res, 200, {
      coins: me.coins, bonusAmount: BONUS_AMOUNT, lastBonusAt: me.lastBonusAt,
      nextBonusAt: now + BONUS_INTERVAL, user: selfUser(me)
    });
    return true;
  }

  // ---- Arse Premium (server-authoritative plans & purchase) ----
  if (pathname === '/api/premium/plans' && method === 'GET') {
    sendJSON(req, res, 200, {
      plans: PREMIUM_PLANS.map(p => Object.assign({}, p)),
      premium: premiumInfo(me),
      verified: verifiedInfo(me),
      owner: OWNER_USERNAME,
      owners: OWNER_USERNAMES.slice(),
      ownerPerks: { premiumForever: true, verifiedOrg: VERIFIED_ORG_OWNER }
    });
    return true;
  }

  if (pathname === '/api/premium/buy' && method === 'POST') {
    if (!rateLimit(req, 'premium', 20, 10 * 60 * 1000)) { sendJSON(req, res, 429, { error: 'Слишком много попыток. Подождите немного' }); return true; }
    const body = await readBody(req, 16 * 1024);
    const id = typeof body.plan === 'string' ? body.plan.trim() : '';
    const plan = PREMIUM_PLANS.find(p => p.id === id);
    if (!plan) { sendJSON(req, res, 400, { error: 'Неизвестный тариф Arse Premium' }); return true; }
    if (premiumInfo(me).forever) {
      sendJSON(req, res, 409, { error: 'У вас Arse Premium навсегда — продление не требуется', premium: premiumInfo(me), user: selfUser(me) });
      return true;
    }
    const balance = Number.isFinite(me.coins) ? me.coins : 0;
    if (balance < plan.price) {
      sendJSON(req, res, 400, { error: 'Недостаточно ArseCoin. Нужно ' + plan.price.toLocaleString('ru-RU') + ' AC', balance, price: plan.price });
      return true;
    }
    const now = Date.now();
    const current = Number(me.premiumUntil);
    const start = Number.isFinite(current) && current > now ? current : now;
    me.coins = balance - plan.price;
    me.premiumUntil = plan.forever ? PREMIUM_FOREVER : start + plan.days * 24 * 60 * 60 * 1000;
    me.premiumPlan = plan.id;
    saveUsers();
    addCoinTx({ from: me.username, to: 'system', amount: -plan.price, delta: -plan.price, type: 'premium', note: 'Arse Premium · ' + plan.label, by: me.username });
    logAudit(me.username, 'premium_buy', me.username, 'plan=' + plan.id + '; price=' + plan.price);
    pushNotify(me.username, 'account', 'Arse Premium активирован', 'Тариф: ' + plan.label + '. Спасибо за поддержку Arsegramm!', { plan: plan.id });
    syncSelf(me);
    sendTo(me.username, { type: 'wallet', coins: me.coins, lastBonusAt: me.lastBonusAt || 0, premium: premiumInfo(me) });
    sendJSON(req, res, 200, { ok: true, plan: Object.assign({}, plan), coins: me.coins, premium: premiumInfo(me), user: selfUser(me), wallet: walletSnapshot(me) });
    return true;
  }

  if (pathname === '/api/promo' && method === 'POST') {
    if (!rateLimit(req, 'promo', 10, 10 * 60 * 1000)) { sendJSON(req, res, 429, { error: 'Слишком много попыток. Подождите немного' }); return true; }
    const body = await readBody(req, 16 * 1024);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!code) { sendJSON(req, res, 400, { error: 'Введите спецкод' }); return true; }
    if (me.promoUsed && me.promoUsed.includes('special')) {
      sendJSON(req, res, 409, { error: 'Этот спецкод уже активирован на вашем аккаунте', promoUsed: true }); return true;
    }
    if (code !== PROMO_CODE) {
      logAudit(me.username, 'promo_fail', me.username, 'invalid code');
      sendJSON(req, res, 403, { error: 'Неверный спецкод' }); return true;
    }
    me.coins = (Number.isFinite(me.coins) ? me.coins : 0) + PROMO_AMOUNT;
    me.promoUsed = (Array.isArray(me.promoUsed) ? me.promoUsed : []).concat('special');
    saveUsers();
    addCoinTx({ from: 'system', to: me.username, amount: PROMO_AMOUNT, type: 'promo', note: 'Активация спецкода' });
    sendTo(me.username, { type: 'wallet', coins: me.coins, lastBonusAt: me.lastBonusAt || 0, promoUsed: true });
    pushNotify(me.username, 'bonus', 'Спецкод активирован', '+' + PROMO_AMOUNT.toLocaleString('ru-RU') + ' ArseCoin', { amount: PROMO_AMOUNT });
    syncSelf(me);
    logAudit(me.username, 'promo_activate', me.username, 'amount=' + PROMO_AMOUNT);
    sendJSON(req, res, 200, { ok: true, coins: me.coins, amount: PROMO_AMOUNT, wallet: walletSnapshot(me), user: selfUser(me) });
    return true;
  }

  if (pathname === '/api/transfer' && method === 'POST') {
    if (!rateLimit(req, 'transfer', 40, 60 * 1000)) { sendJSON(req, res, 429, { error: 'Слишком много переводов. Подождите минуту' }); return true; }
    const body = await readBody(req, 64 * 1024);
    const amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1000000) {
      sendJSON(req, res, 400, { error: 'Сумма перевода должна быть целым числом от 1 до 1 000 000 AC' }); return true;
    }
    const target = findUser(typeof body.to === 'string' ? body.to.trim() : '');
    if (!target || checkBan(target)) { sendJSON(req, res, 404, { error: 'Получатель не найден' }); return true; }
    if (target.usernameLower === me.usernameLower) { sendJSON(req, res, 400, { error: 'Нельзя перевести ArseCoin самому себе' }); return true; }
    const note = cleanString(body.note === undefined || body.note === null ? '' : String(body.note), 140);
    if (note === null) { sendJSON(req, res, 400, { error: 'Комментарий слишком длинный (до 140 символов)' }); return true; }
    const balance = Number.isFinite(me.coins) ? me.coins : 0;
    if (amount > balance) { sendJSON(req, res, 400, { error: 'Недостаточно ArseCoin на балансе' }); return true; }
    const ref = 't_' + Date.now().toString(36) + '_' + crypto.randomBytes(5).toString('hex');
    me.coins = balance - amount;
    target.coins = (Number.isFinite(target.coins) ? target.coins : 0) + amount;
    saveUsers();
    addCoinTx({ from: me.username, to: target.username, amount, type: 'transfer', note: note || '', ref });
    addCoinTx({ from: me.username, to: target.username, amount, type: 'transfer_in', note: note || '', ref });
    sendTo(me.username, { type: 'wallet', coins: me.coins, lastBonusAt: me.lastBonusAt || 0 });
    sendTo(target.username, { type: 'wallet', coins: target.coins, lastBonusAt: target.lastBonusAt || 0 });
    sendTo(target.username, { type: 'transfer', from: me.username, fromName: me.fullName || me.username, amount, note: note || '', coins: target.coins });
    pushNotify(target.username, 'coins', 'Перевод ArseCoin',
      (me.fullName || me.username) + ' перевёл(а) вам ' + amount + ' AC' + (note ? ' — «' + note + '»' : ''),
      { from: me.username, amount });
    sendJSON(req, res, 200, {
      ok: true, coins: me.coins, to: target.username, toName: target.fullName || target.username,
      amount, note: note || '', ref, wallet: walletSnapshot(me)
    });
    return true;
  }

  if (pathname === '/api/gifts/send' && method === 'POST') {
    if (!rateLimit(req, 'gift', 40, 60 * 1000)) { sendJSON(req, res, 429, { error: 'Слишком много подарков. Подождите минуту' }); return true; }
    const body = await readBody(req, 64 * 1024);
    const r = sendGiftCore(me, body.to, body.giftId, body.congrats, body.id, false);
    if (!r.ok) { sendJSON(req, res, r.status || 400, { error: r.error }); return true; }
    sendJSON(req, res, 200, { ok: true, message: r.msg, coins: r.coins, gift: r.gift });
    return true;
  }

  // Collectible gift actions: upgrade to the next gift in the chain / convert back to ArseCoin.
  if (pathname === '/api/gifts/upgrade' && method === 'POST') {
    if (!rateLimit(req, 'gift_action', 80, 60 * 1000)) { sendJSON(req, res, 429, { error: 'Слишком много операций с подарками. Подождите минуту' }); return true; }
    const body = await readBody(req, 16 * 1024);
    const r = upgradeGiftCore(me, body.messageId);
    if (!r.ok) { sendJSON(req, res, r.status || 400, { error: r.error }); return true; }
    logAudit(me.username, 'gift_upgrade', r.msg.gift.id, 'gift=' + r.msg.id + '; cost=' + r.cost);
    sendJSON(req, res, 200, { ok: true, message: r.msg, gift: r.gift, coins: r.coins, cost: r.cost, serial: r.serial, totalSupply: r.totalSupply, wallet: walletSnapshot(me) });
    return true;
  }
  if (pathname === '/api/gifts/convert' && method === 'POST') {
    if (!rateLimit(req, 'gift_action', 80, 60 * 1000)) { sendJSON(req, res, 429, { error: 'Слишком много операций с подарками. Подождите минуту' }); return true; }
    const body = await readBody(req, 16 * 1024);
    const r = convertGiftCore(me, body.messageId);
    if (!r.ok) { sendJSON(req, res, r.status || 400, { error: r.error }); return true; }
    logAudit(me.username, 'gift_convert', r.gift.id, 'gift=' + r.msg.id + '; value=' + r.value);
    sendJSON(req, res, 200, { ok: true, message: r.msg, gift: r.gift, coins: r.coins, value: r.value, wallet: walletSnapshot(me) });
    return true;
  }

  // ---- users / profiles / contacts / blocks ----
  if (pathname === '/api/users' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    const result = users
      .filter(u => !u.banned || isStaff(me))
      .map(u => ({ u, score: userSearchScore(u, q, me) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score || String(a.u.username).localeCompare(String(b.u.username)))
      .slice(0, 100)
      .map(({ u }) => {
        const p = publicUser(u, me);
        p.isContact = me.contacts.includes(u.usernameLower);
        p.isBlocked = me.blocked.includes(u.usernameLower);
        return p;
      });
    sendJSON(req, res, 200, { users: result });
    return true;
  }

  if (pathname.startsWith('/api/users/') && method === 'GET') {
    const uname = decodeURIComponent(pathname.slice('/api/users/'.length));
    const target = findUser(uname);
    if (!target || (checkBan(target) && !isStaff(me))) { sendJSON(req, res, 404, { error: 'Пользователь не найден' }); return true; }
    const p = publicUser(target, me);
    if (p.walletPublic) {
      const w = (target.settings && target.settings.privacy && target.settings.privacy.wallet) || 'nobody';
      if (w === 'everyone' || (w !== 'nobody' && isContactOf(target, me.usernameLower))) p.coins = target.coins;
    }
    const key = target.usernameLower;
    // Hidden profiles (privacy.profile = contacts) must not leak gifts or other details.
    const giftsReceived = p.hidden ? [] : messageLog
      .filter(m => m && m.type === 'gift' && String(m.to || '').toLowerCase() === key)
      .slice(-30).reverse().map(m => ({ id: m.id, from: m.from, fromName: m.fromName || m.from, gift: m.gift, congrats: m.congrats || '', time: m.time }));
    sendJSON(req, res, 200, {
      user: p,
      relation: {
        isSelf: key === me.usernameLower,
        isContact: me.contacts.includes(key),
        blocked: me.blocked.includes(key),
        blockedMe: Array.isArray(target.blocked) && target.blocked.includes(me.usernameLower)
      },
      giftsReceived
    });
    return true;
  }

  if (pathname === '/api/contacts' && method === 'GET') {
    const list = me.contacts.map(k => findUser(k)).filter(Boolean).map(u => {
      const p = publicUser(u, me);
      return p;
    });
    sendJSON(req, res, 200, { contacts: list, usernames: me.contacts.slice() });
    return true;
  }

  if ((pathname === '/api/contacts' && method === 'POST') || (pathname.startsWith('/api/contacts/') && method === 'DELETE')) {
    let uname, action;
    if (method === 'POST') {
      const body = await readBody(req, 16 * 1024);
      uname = typeof body.username === 'string' ? body.username.trim() : '';
      action = body.action === 'remove' ? 'remove' : 'add';
    } else {
      uname = decodeURIComponent(pathname.slice('/api/contacts/'.length));
      action = 'remove';
    }
    const target = findUser(uname);
    if (!target) { sendJSON(req, res, 404, { error: 'Пользователь не найден' }); return true; }
    const key = target.usernameLower;
    if (key === me.usernameLower) { sendJSON(req, res, 400, { error: 'Нельзя добавить себя в контакты' }); return true; }
    if (action === 'add') {
      if (checkBan(target)) { sendJSON(req, res, 404, { error: 'Пользователь не найден' }); return true; }
      if (!me.contacts.includes(key)) me.contacts.push(key);
    } else {
      me.contacts = me.contacts.filter(k => k !== key);
    }
    saveUsers();
    syncSelf(me);
    sendJSON(req, res, 200, {
      ok: true, usernames: me.contacts.slice(), user: selfUser(me),
      contact: publicUser(target, me)
    });
    return true;
  }

  if (pathname === '/api/block' && method === 'GET') {
    const list = me.blocked.map(k => findUser(k)).filter(Boolean).map(u => publicUser(u, me));
    sendJSON(req, res, 200, { blocked: list, usernames: me.blocked.slice() });
    return true;
  }

  if (pathname === '/api/block' && method === 'POST') {
    const body = await readBody(req, 16 * 1024);
    const target = findUser(typeof body.username === 'string' ? body.username.trim() : '');
    if (!target) { sendJSON(req, res, 404, { error: 'Пользователь не найден' }); return true; }
    const key = target.usernameLower;
    if (key === me.usernameLower) { sendJSON(req, res, 400, { error: 'Нельзя заблокировать себя' }); return true; }
    const action = body.action === 'unblock' ? 'unblock' : 'block';
    if (action === 'block') {
      if (!me.blocked.includes(key)) me.blocked.push(key);
      me.contacts = me.contacts.filter(k => k !== key);
    } else {
      me.blocked = me.blocked.filter(k => k !== key);
    }
    saveUsers();
    syncSelf(me);
    sendJSON(req, res, 200, { ok: true, action, blocked: me.blocked.slice(), user: selfUser(me) });
    return true;
  }

  // ---- messages: history, search, pin ----
  if (pathname === '/api/messages/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const withName = (url.searchParams.get('with') || '').trim();
    if (q.length < 1) { sendJSON(req, res, 200, { messages: [] }); return true; }
    let pool = messageLog.filter(m => m && messageVisibleTo(m, me));
    if (withName) {
      if (withName === 'favorites') pool = pool.filter(m => String(m.from || '').toLowerCase() === me.usernameLower && String(m.to || '').toLowerCase() === 'favorites');
      else {
        const peer = withName.toLowerCase();
        pool = pool.filter(m =>
          (String(m.from || '').toLowerCase() === me.usernameLower && String(m.to || '').toLowerCase() === peer) ||
          (String(m.from || '').toLowerCase() === peer && String(m.to || '').toLowerCase() === me.usernameLower));
      }
    }
    const found = pool.filter(m => {
      if (m.deleted) return false;
      if (String(m.content || '').toLowerCase().includes(q)) return true;
      if (m.gift && (String(m.gift.name || '').toLowerCase().includes(q) || String(m.congrats || '').toLowerCase().includes(q))) return true;
      if (String(m.name || '').toLowerCase().includes(q)) return true;
      if (String(m.fromName || '').toLowerCase().includes(q)) return true;
      return false;
    }).slice(-100).reverse().map(m => {
      const fromKey = String(m.from || '').toLowerCase();
      const chat = fromKey === me.usernameLower ? (m.to === 'favorites' ? 'favorites' : m.to) : m.from;
      return Object.assign({}, m, { chat });
    });
    sendJSON(req, res, 200, { messages: found });
    return true;
  }

  if (pathname.startsWith('/api/messages/') && pathname.endsWith('/pin') && method === 'POST') {
    const id = decodeURIComponent(pathname.slice('/api/messages/'.length, -'/pin'.length));
    const msg = messageLog.find(m => m && m.id === id);
    if (!msg || !messageVisibleTo(msg, me)) { sendJSON(req, res, 404, { error: 'Сообщение не найдено' }); return true; }
    const idx = me.pinnedMessages.indexOf(id);
    if (idx === -1) { if (me.pinnedMessages.length >= 100) me.pinnedMessages.shift(); me.pinnedMessages.push(id); }
    else me.pinnedMessages.splice(idx, 1);
    saveUsers();
    sendTo(me.username, { type: 'pinned', pinnedMessages: me.pinnedMessages.slice() });
    sendJSON(req, res, 200, { ok: true, pinned: idx === -1, pinnedMessages: me.pinnedMessages.slice() });
    return true;
  }

  if (pathname === '/api/messages' && method === 'GET') {
    const withName = (url.searchParams.get('with') || '').trim();
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 300));
    let list;
    if (withName) list = messagesBetween(me, withName);
    else list = messageLog.filter(m => m && messageVisibleTo(m, me));
    sendJSON(req, res, 200, { messages: list.slice(-limit) });
    return true;
  }

  // ---- reports ----
  if (pathname === '/api/reports' && method === 'POST') {
    if (!rateLimit(req, 'reports', 20, 60 * 60 * 1000)) { sendJSON(req, res, 429, { error: 'Слишком много жалоб. Попробуйте позже' }); return true; }
    const body = await readBody(req, 32 * 1024);
    const reason = cleanString(body.reason || '', 500);
    if (!reason || reason.length < 3) { sendJSON(req, res, 400, { error: 'Опишите причину жалобы (минимум 3 символа)' }); return true; }
    let targetUsername = cleanString(body.targetUsername || '', 20);
    let messageId = cleanString(body.messageId || '', 64);
    if (messageId) {
      const msg = messageLog.find(m => m && m.id === messageId);
      if (!msg || !messageVisibleTo(msg, me)) { sendJSON(req, res, 404, { error: 'Сообщение не найдено' }); return true; }
      if (!targetUsername) targetUsername = String(msg.from || '');
    }
    if (!targetUsername || !findUser(targetUsername)) { sendJSON(req, res, 400, { error: 'Укажите пользователя или сообщение' }); return true; }
    const report = {
      id: 'r_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
      reporter: me.username, reporterName: me.fullName || me.username,
      targetUsername, messageId: messageId || '', reason, status: 'open', resolution: '',
      createdAt: Date.now(), resolvedBy: ''
    };
    reports.push(report);
    if (reports.length > 2000) reports = reports.slice(-2000);
    saveReports();
    sendJSON(req, res, 200, { ok: true, id: report.id });
    return true;
  }

  return false;
}


// ---------------------------------------------------------------------------
// Administration API (roles: owner > admin > moderator > user)
// ---------------------------------------------------------------------------

function adminUserView(u) {
  return {
    username: u.username,
    fullName: u.fullName || u.username,
    avatar: u.avatar || '',
    description: u.description || '',
    tags: userTags(u),
    role: roleOf(u),
    coins: Number.isFinite(u.coins) ? u.coins : 0,
    premium: premiumInfo(u),
    verified: verifiedInfo(u),
    verification: verificationInfo(u),
    verificationRaw: normalizeVerification(u.verification),
    ownerLocked: isPinnedOwner(u),
    banned: !!u.banned,
    banReason: u.banReason || '',
    banUntil: u.banUntil || 0,
    createdAt: u.createdAt || 0,
    lastSeen: u.lastSeen || 0,
    online: isOnline(u.usernameLower),
    warnings: (u.warnings || []).slice(-20),
    contactsCount: (u.contacts || []).length,
    blockedCount: (u.blocked || []).length
  };
}

function verificationAuditEntry(e) {
  let d = {};
  try { d = JSON.parse(e.details || '{}') || {}; } catch (x) {}
  return {
    id: e.id, time: e.time, actor: e.actor || 'system', target: e.target || '',
    action: e.action || '', type: d.type || '', reason: d.reason || '',
    orgName: d.orgName || '', orgDescription: d.orgDescription || '', orgWebsite: d.orgWebsite || ''
  };
}
function verificationHistory(username, limit) {
  const target = String(username || '').toLowerCase();
  return auditLog
    .filter(e => e && (e.action === 'verification_grant' || e.action === 'verification_revoke') &&
      (!target || String(e.target || '').toLowerCase() === target))
    .slice(-Math.max(1, Math.min(500, Number(limit) || 200)))
    .reverse().map(verificationAuditEntry);
}
function verificationUserView(u) {
  return Object.assign(adminUserView(u), {
    verification: verificationInfo(u),
    verificationRaw: normalizeVerification(u.verification),
    ownerLocked: isPinnedOwner(u)
  });
}

async function handleAdminApi(req, res, url, pathname, method, me) {
  // ---- stats ----
  if (pathname === '/api/admin/stats' && method === 'GET') {
    if (!isAdmin(me)) { sendJSON(req, res, 403, { error: 'Доступно только администраторам' }); return true; }
    const byRole = { user: 0, moderator: 0, admin: 0, owner: 0 };
    let totalCoins = 0, bannedCount = 0;
    for (const u of users) {
      byRole[roleOf(u)] = (byRole[roleOf(u)] || 0) + 1;
      totalCoins += Number.isFinite(u.coins) ? u.coins : 0;
      if (u.banned) bannedCount++;
    }
    sendJSON(req, res, 200, {
      users: users.length,
      online: onlineUserKeys().length,
      banned: bannedCount,
      byRole,
      coinsInCirculation: totalCoins,
      messages: messageLog.length,
      giftsSent: messageLog.filter(m => m && m.type === 'gift').length,
      files: Object.keys(filesIndex).length,
      reportsOpen: reports.filter(r => r.status === 'open').length,
      reportsTotal: reports.length,
      supportOpen: (readJSON(SUPPORT_FILE, []) || []).filter(s => s && s.status !== 'closed').length,
      owner: OWNER_USERNAME,
      owners: OWNER_USERNAMES.slice(),
      version: VERSION,
      uptime: Math.floor(process.uptime()),
      storage: { dataDir: DATA_DIR, uploadsDir: UPLOAD_DIR, mode: dataStoreMode, schemaVersion: SCHEMA_VERSION, backupDir: DATA_BACKUP_DIR }
    });
    return true;
  }

  // ---- users ----
  if (pathname === '/api/admin/users' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    const list = users
      .map(u => ({ u, score: userSearchScore(u, q, me) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score || String(a.u.username).localeCompare(String(b.u.username)))
      .slice(0, 300).map(x => adminUserView(x.u));
    sendJSON(req, res, 200, { users: list, canCreateUsers: isOwner(me) });
    return true;
  }

  // Owner-only bulk account provisioning: "@owner can put many users" in one action.
  // Passwords are hashed on the server; the owner role itself can never be assigned here.
  if (pathname === '/api/admin/users' && method === 'POST') {
    if (!isOwner(me)) { sendJSON(req, res, 403, { error: 'Создавать пользователей может только владелец' }); return true; }
    const body = await readBody(req, 2 * 1024 * 1024);
    const rows = Array.isArray(body.users) ? body.users : (body.username ? [body] : []);
    if (!rows.length || rows.length > 200) { sendJSON(req, res, 400, { error: 'Укажите от 1 до 200 пользователей' }); return true; }
    const created = [], errors = [];
    const seen = new Set();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] && typeof rows[i] === 'object' ? rows[i] : {};
      const usernameRaw = typeof row.username === 'string' ? row.username.trim() : '';
      const lower = usernameRaw.toLowerCase();
      const fullName = cleanString(row.fullName || usernameRaw, 50);
      const password = typeof row.password === 'string' ? row.password : '';
      const role = String(row.role || 'user');
      let tags;
      try { tags = normalizeTags(row.tags); } catch (e) { errors.push('Строка ' + (i + 1) + ': ' + e.message); continue; }
      if (!USERNAME_RE.test(usernameRaw)) { errors.push('Строка ' + (i + 1) + ': некорректный username'); continue; }
      if (isPinnedOwnerUsername(lower)) { errors.push('Строка ' + (i + 1) + ': @' + usernameRaw + ' закреплён на сервере как владелец'); continue; }
      if (!fullName) { errors.push('Строка ' + (i + 1) + ': пустое имя'); continue; }
      if (password.length < 6 || password.length > 100) { errors.push('Строка ' + (i + 1) + ': пароль от 6 до 100 символов'); continue; }
      if (!['user', 'moderator', 'admin'].includes(role)) { errors.push('Строка ' + (i + 1) + ': роль может быть user, moderator или admin'); continue; }
      if (seen.has(lower) || findUser(usernameRaw)) { errors.push('Строка ' + (i + 1) + ': @' + usernameRaw + ' уже существует'); continue; }
      seen.add(lower);
      const u = {
        username: usernameRaw, usernameLower: lower, fullName,
        passwordHash: hashPassword(password), avatar: '', description: '', tags,
        coins: 0, lastBonusAt: 0, role, settings: defaultSettings(),
        contacts: [], blocked: [], pinnedMessages: [], promoUsed: [],
        premiumUntil: 0, premiumPlan: '', verifiedOrg: '', verification: emptyVerification(), warnings: [],
        banned: false, banReason: '', createdAt: Date.now(), lastSeen: Date.now()
      };
      users.push(u);
      created.push(u);
    }
    if (created.length) {
      saveUsers();
      for (const u of created) {
        logAudit(me.username, 'user_create', u.username, 'role=' + u.role + '; by owner');
        pushNotify(u.username, 'account', 'Аккаунт создан владельцем', 'Ваш аккаунт Arsegramm готов. Роль: ' + u.role, { role: u.role });
        syncSelf(u);
      }
    }
    sendJSON(req, res, errors.length && !created.length ? 400 : 200, {
      ok: created.length > 0,
      created: created.map(u => ({ username: u.username, fullName: u.fullName, role: u.role, tags: userTags(u) })),
      errors
    });
    return true;
  }

  if (pathname.startsWith('/api/admin/users/') && pathname.endsWith('/coins') && method === 'POST') {
    if (!isAdmin(me)) { sendJSON(req, res, 403, { error: 'Доступно только администраторам' }); return true; }
    const uname = decodeURIComponent(pathname.slice('/api/admin/users/'.length, -'/coins'.length));
    const target = findUser(uname);
    if (!target) { sendJSON(req, res, 404, { error: 'Пользователь не найден' }); return true; }
    if (rank(target) >= rank(me)) { sendJSON(req, res, 403, { error: 'Нельзя изменять баланс этого пользователя' }); return true; }
    const body = await readBody(req, 32 * 1024);
    const delta = Number(body.delta);
    const reason = cleanString(body.reason || '', 200);
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 10000000) {
      sendJSON(req, res, 400, { error: 'Сумма должна быть целым ненулевым числом (до ±10 000 000)' }); return true;
    }
    if (!reason || reason.length < 2) { sendJSON(req, res, 400, { error: 'Укажите причину изменения баланса' }); return true; }
    const cur = Number.isFinite(target.coins) ? target.coins : 0;
    const next = cur + delta;
    if (next < 0) { sendJSON(req, res, 400, { error: 'Баланс не может стать отрицательным (сейчас ' + cur + ' AC)' }); return true; }
    target.coins = next;
    saveUsers();
    addCoinTx({ from: 'admin:' + me.username, to: target.username, amount: Math.abs(delta), delta, type: 'admin_adjust', note: reason, by: me.username });
    logAudit(me.username, 'coins_adjust', target.username, 'delta=' + delta + '; reason=' + reason + '; balance=' + next);
    sendTo(target.username, { type: 'wallet', coins: next, lastBonusAt: target.lastBonusAt || 0 });
    pushNotify(target.username, 'coins', 'Баланс ArseCoin изменён',
      (delta > 0 ? '+' : '') + delta + ' AC. Причина: ' + reason, { delta, balance: next });
    syncSelf(target);
    sendJSON(req, res, 200, { ok: true, coins: next, user: adminUserView(target) });
    return true;
  }

  if (pathname.startsWith('/api/admin/users/') && pathname.endsWith('/warn') && method === 'POST') {
    const uname = decodeURIComponent(pathname.slice('/api/admin/users/'.length, -'/warn'.length));
    const target = findUser(uname);
    if (!target) { sendJSON(req, res, 404, { error: 'Пользователь не найден' }); return true; }
    if (target.usernameLower === me.usernameLower || rank(target) >= rank(me)) {
      sendJSON(req, res, 403, { error: 'Нельзя выдать предупреждение этому пользователю' }); return true;
    }
    const body = await readBody(req, 16 * 1024);
    const reason = cleanString(body.reason || '', 300);
    if (!reason || reason.length < 2) { sendJSON(req, res, 400, { error: 'Укажите причину предупреждения' }); return true; }
    const warning = { id: 'w_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex'), by: me.username, reason, time: Date.now() };
    target.warnings = (target.warnings || []).slice(-49);
    target.warnings.push(warning);
    saveUsers();
    logAudit(me.username, 'warn', target.username, reason);
    pushNotify(target.username, 'system', 'Предупреждение от администрации', reason, { by: me.username });
    syncSelf(target);
    sendJSON(req, res, 200, { ok: true, warning, warnings: target.warnings });
    return true;
  }

  if (pathname.startsWith('/api/admin/users/') && method === 'PATCH') {
    if (!isAdmin(me)) { sendJSON(req, res, 403, { error: 'Доступно только администраторам' }); return true; }
    const uname = decodeURIComponent(pathname.slice('/api/admin/users/'.length));
    const target = findUser(uname);
    if (!target) { sendJSON(req, res, 404, { error: 'Пользователь не найден' }); return true; }
    const body = await readBody(req, 32 * 1024);
    let changed = false;
    const actions = [];
    const now = Date.now();

    if (body.role !== undefined) {
      if (!isOwner(me)) { sendJSON(req, res, 403, { error: 'Назначать роли может только владелец' }); return true; }
      if (isPinnedOwner(target)) { sendJSON(req, res, 403, { error: 'Роль владельца изменить нельзя' }); return true; }
      if (target.usernameLower === me.usernameLower) { sendJSON(req, res, 400, { error: 'Нельзя изменить собственную роль' }); return true; }
      if (!['user', 'moderator', 'admin'].includes(body.role)) { sendJSON(req, res, 400, { error: 'Некорректная роль' }); return true; }
      if (target.role !== body.role) {
        const oldRole = target.role;
        target.role = body.role;
        actions.push('role:' + oldRole + '->' + body.role);
        pushNotify(target.username, 'account', 'Ваша роль изменена', 'Новая роль: ' + body.role, { role: body.role });
        changed = true;
      }
    }

    if (body.banned !== undefined) {
      if (typeof body.banned !== 'boolean') { sendJSON(req, res, 400, { error: 'Некорректное значение блокировки' }); return true; }
      if (target.usernameLower === me.usernameLower) { sendJSON(req, res, 400, { error: 'Нельзя заблокировать себя' }); return true; }
      if (isPinnedOwner(target)) { sendJSON(req, res, 403, { error: 'Владельца нельзя заблокировать' }); return true; }
      if (rank(target) >= rank(me)) { sendJSON(req, res, 403, { error: 'Недостаточно прав для блокировки этого пользователя' }); return true; }
      if (body.banned) {
        const reason = cleanString(body.banReason || '', 200) || 'Нарушение правил';
        let banUntil = 0;
        if (body.banUntil !== undefined && body.banUntil !== null && body.banUntil !== 0) {
          const t = Number(body.banUntil);
          if (!Number.isFinite(t) || t <= now - 1000) { sendJSON(req, res, 400, { error: 'Некорректное время окончания блокировки' }); return true; }
          banUntil = Math.min(t, now + 365 * 24 * 3600 * 1000);
        } else if (body.banDays !== undefined && body.banDays !== null && body.banDays !== 0) {
          const d = Number(body.banDays);
          if (!Number.isFinite(d) || d < 0 || d > 365) { sendJSON(req, res, 400, { error: 'Срок блокировки: от 1 до 365 дней' }); return true; }
          if (d > 0) banUntil = now + Math.round(d * 24 * 3600 * 1000);
        }
        target.banned = true;
        target.banReason = reason;
        target.banUntil = banUntil;
        actions.push('ban(' + (banUntil ? new Date(banUntil).toISOString() : 'permanent') + '):' + reason);
        sendTo(target.username, { type: 'notify', category: 'account', title: 'Аккаунт заблокирован', body: reason });
        closeUserSockets(target.username, 'Аккаунт заблокирован: ' + reason);
        changed = true;
      } else if (target.banned) {
        target.banned = false;
        target.banReason = '';
        target.banUntil = 0;
        actions.push('unban');
        pushNotify(target.username, 'account', 'Аккаунт разблокирован', 'Доступ к Arsegramm восстановлен');
        changed = true;
      }
    }

    if (!changed) { sendJSON(req, res, 200, { ok: true, user: adminUserView(target) }); return true; }
    saveUsers();
    for (const act of actions) logAudit(me.username, act.startsWith('role:') ? 'role_change' : act.startsWith('unban') ? 'unban' : 'ban', target.username, act);
    syncSelf(target);
    sendJSON(req, res, 200, { ok: true, user: adminUserView(target) });
    return true;
  }

  // ---- verification (Owner only) ----
  if (pathname === '/api/admin/verification' && method === 'GET') {
    if (!isOwner(me)) { sendJSON(req, res, 403, { error: 'Управление верификацией доступно только владельцу' }); return true; }
    const q = (url.searchParams.get('q') || '').trim();
    const list = users
      .map(u => ({ u, score: userSearchScore(u, q, me) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score || String(a.u.username).localeCompare(String(b.u.username)))
      .slice(0, 300).map(x => verificationUserView(x.u));
    sendJSON(req, res, 200, {
      users: list,
      history: verificationHistory('', 200),
      types: VERIFICATION_TYPES,
      labels: VERIFICATION_LABELS,
      owner: OWNER_USERNAME,
      owners: OWNER_USERNAMES.slice()
    });
    return true;
  }
  if (pathname === '/api/admin/verification/history' && method === 'GET') {
    if (!isOwner(me)) { sendJSON(req, res, 403, { error: 'История верификации доступна только владельцу' }); return true; }
    sendJSON(req, res, 200, { entries: verificationHistory(url.searchParams.get('username') || '', url.searchParams.get('limit') || 200) });
    return true;
  }
  if (pathname.startsWith('/api/admin/verification/') && method === 'POST') {
    if (!isOwner(me)) { sendJSON(req, res, 403, { error: 'Управление верификацией доступно только владельцу' }); return true; }
    if (!rateLimit(req, 'verification', 80, 10 * 60 * 1000)) { sendJSON(req, res, 429, { error: 'Слишком много операций. Подождите немного' }); return true; }
    let uname = '';
    try { uname = decodeURIComponent(pathname.slice('/api/admin/verification/'.length)); } catch (e) {}
    const target = findUser(uname);
    if (!target) { sendJSON(req, res, 404, { error: 'Пользователь не найден' }); return true; }
    if (isPinnedOwner(target)) {
      sendJSON(req, res, 403, { error: 'Статус Owner закреплён за ' + OWNER_USERNAMES.map(n => '@' + n).join(' и ') + ' и не может быть изменён через API' });
      return true;
    }
    const body = await readBody(req, 32 * 1024);
    const type = String(body.type || '').toLowerCase();
    const action = String(body.action || '').toLowerCase();
    if (type === 'owner') { sendJSON(req, res, 400, { error: 'Owner нельзя выдать через API. Владелец задан на сервере' }); return true; }
    if (!VERIFICATION_TYPES.includes(type)) { sendJSON(req, res, 400, { error: 'Неизвестный тип верификации' }); return true; }
    if (action !== 'grant' && action !== 'revoke') { sendJSON(req, res, 400, { error: 'Действие должно быть grant или revoke' }); return true; }
    const reason = cleanString(body.reason || '', 300);
    if (!reason || reason.length < 2) { sendJSON(req, res, 400, { error: 'Укажите причину выдачи или отзыва' }); return true; }
    const v = normalizeVerification(target.verification);
    const now = Date.now();
    let org = null;
    if (type === 'organization' && action === 'grant') {
      const orgName = cleanString(body.orgName || body.name || '', 80);
      const orgDescription = cleanString(body.orgDescription || body.description || '', 300);
      const orgWebsite = cleanString(body.orgWebsite || body.website || '', 200);
      if (!orgName || orgName.length < 2) { sendJSON(req, res, 400, { error: 'Укажите официальное название организации' }); return true; }
      if (orgDescription === null || orgWebsite === null) { sendJSON(req, res, 400, { error: 'Слишком длинное описание или ссылка' }); return true; }
      if (orgWebsite && !/^https?:\/\/[^\s]+$/i.test(orgWebsite)) { sendJSON(req, res, 400, { error: 'Ссылка на сайт должна начинаться с http:// или https://' }); return true; }
      org = { name: orgName, description: orgDescription || '', website: orgWebsite || '' };
    }
    if (action === 'grant') {
      if (type === 'organization') {
        v.organization = Object.assign({}, org, { active: true, since: now, by: me.username, reason });
      } else {
        v[type] = { active: true, since: now, by: me.username, reason };
      }
    } else {
      if (type === 'organization') {
        v.organization = Object.assign({}, v.organization, { active: false, revokedAt: now, revokedBy: me.username, revokeReason: reason });
      } else {
        v[type] = Object.assign({}, v[type], { active: false, revokedAt: now, revokedBy: me.username, revokeReason: reason });
      }
    }
    target.verification = v;
    if (type === 'organization') target.verifiedOrg = action === 'grant' ? org.name : '';
    saveUsers();
    const details = JSON.stringify({ type, reason, orgName: org ? org.name : (v.organization && v.organization.name) || '', orgDescription: org ? org.description : (v.organization && v.organization.description) || '', orgWebsite: org ? org.website : (v.organization && v.organization.website) || '' });
    logAudit(me.username, action === 'grant' ? 'verification_grant' : 'verification_revoke', target.username, details);
    const label = VERIFICATION_LABELS[type] || type;
    pushNotify(target.username, 'account', 'Верификация обновлена', action === 'grant' ? 'Вам выдан статус ' + label + '. Причина: ' + reason : 'Статус ' + label + ' отозван. Причина: ' + reason, { verification: type, action });
    syncSelf(target);
    broadcast({ type: 'user_updated', user: publicUser(target, null) });
    sendJSON(req, res, 200, { ok: true, user: verificationUserView(target), verification: verificationInfo(target) });
    return true;
  }

  // ---- reports ----
  if (pathname === '/api/admin/reports' && method === 'GET') {
    const status = (url.searchParams.get('status') || '').trim();
    let list = reports.slice();
    if (status) list = list.filter(r => r.status === status);
    sendJSON(req, res, 200, { reports: list.slice(-300).reverse() });
    return true;
  }

  if (pathname.startsWith('/api/admin/reports/') && method === 'PATCH') {
    const rid = decodeURIComponent(pathname.slice('/api/admin/reports/'.length));
    const rep = reports.find(r => r.id === rid);
    if (!rep) { sendJSON(req, res, 404, { error: 'Жалоба не найдена' }); return true; }
    const body = await readBody(req, 16 * 1024);
    if (!['open', 'resolved', 'dismissed'].includes(body.status)) { sendJSON(req, res, 400, { error: 'Некорректный статус' }); return true; }
    const resolution = cleanString(body.resolution || '', 300);
    if (resolution === null) { sendJSON(req, res, 400, { error: 'Решение слишком длинное' }); return true; }
    rep.status = body.status;
    rep.resolution = resolution || '';
    rep.resolvedBy = body.status === 'open' ? '' : me.username;
    rep.resolvedAt = body.status === 'open' ? 0 : Date.now();
    saveReports();
    logAudit(me.username, 'report_' + body.status, rep.targetUsername || '', rep.id + (resolution ? '; ' + resolution : ''));
    sendJSON(req, res, 200, { ok: true, report: rep });
    return true;
  }

  // ---- content: delete message ----
  if (pathname.startsWith('/api/admin/messages/') && method === 'DELETE') {
    const id = decodeURIComponent(pathname.slice('/api/admin/messages/'.length));
    const idx = messageLog.findIndex(m => m && m.id === id);
    if (idx === -1) { sendJSON(req, res, 404, { error: 'Сообщение не найдено' }); return true; }
    const msg = messageLog[idx];
    messageLog.splice(idx, 1);
    saveMessageLog();
    let usersChanged = false;
    for (const u of users) {
      if (Array.isArray(u.pinnedMessages) && u.pinnedMessages.includes(id)) {
        u.pinnedMessages = u.pinnedMessages.filter(x => x !== id); usersChanged = true;
      }
    }
    if (usersChanged) saveUsers();
    const evt = { type: 'message_deleted', id, byAdmin: true };
    sendTo(msg.from, evt);
    if (msg.to !== 'favorites' && String(msg.to).toLowerCase() !== String(msg.from).toLowerCase()) sendTo(msg.to, evt);
    logAudit(me.username, 'message_delete', msg.from + '->' + msg.to, id + ': ' + String(msg.content || msg.type || '').slice(0, 80));
    sendJSON(req, res, 200, { ok: true });
    return true;
  }

  // ---- audit ----
  if (pathname === '/api/admin/audit' && method === 'GET') {
    if (!isAdmin(me)) { sendJSON(req, res, 403, { error: 'Доступно только администраторам' }); return true; }
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 200));
    sendJSON(req, res, 200, { entries: auditLog.slice(-limit).reverse() });
    return true;
  }

  // ---- server config ----
  if (pathname === '/api/admin/config') {
    if (!isAdmin(me)) { sendJSON(req, res, 403, { error: 'Доступно только администраторам' }); return true; }
    if (method === 'GET') {
      sendJSON(req, res, 200, { config: {
        maxMessageLength: config.maxMessageLength, maxFileSize: config.maxFileSize,
        maxUploadMb: Math.floor(config.maxFileSize / 1048576), port: config.port, host: config.host
      } });
      return true;
    }
    if (method === 'PATCH') {
      const body = await readBody(req, 16 * 1024);
      let msgLen = config.maxMessageLength, fileSize = config.maxFileSize;
      if (body.maxMessageLength !== undefined) {
        const n = Number(body.maxMessageLength);
        if (!Number.isInteger(n) || n < 100 || n > 20000) { sendJSON(req, res, 400, { error: 'Длина сообщения: 100–20000 символов' }); return true; }
        msgLen = n;
      }
      if (body.maxFileSize !== undefined) {
        const n = Number(body.maxFileSize);
        if (!Number.isInteger(n) || n < 1024 || n > 200 * 1024 * 1024) { sendJSON(req, res, 400, { error: 'Размер файла: от 1 КБ до 200 МБ' }); return true; }
        fileSize = n;
      }
      config.maxMessageLength = msgLen;
      config.maxFileSize = fileSize;
      const toSave = {};
      for (const k of Object.keys(DEFAULT_CONFIG)) toSave[k] = config[k];
      writeJSON(CONFIG_FILE, toSave);
      logAudit(me.username, 'config_update', 'server', 'maxMessageLength=' + msgLen + '; maxFileSize=' + fileSize);
      sendJSON(req, res, 200, { ok: true, config: { ...toSave, maxUploadMb: Math.floor(fileSize / 1048576) } });
      return true;
    }
  }

  // ---- gifts catalog management ----
  if (pathname === '/api/admin/gifts' && method === 'GET') {
    sendJSON(req, res, 200, { gifts: currentGifts(), all: DEFAULT_GIFTS, overrides: giftOverrides, rarities: RARITY_LABELS });
    return true;
  }
  if (pathname.startsWith('/api/admin/gifts/') && method === 'PATCH') {
    if (!isAdmin(me)) { sendJSON(req, res, 403, { error: 'Доступно только администраторам' }); return true; }
    const gid = decodeURIComponent(pathname.slice('/api/admin/gifts/'.length));
    const base = DEFAULT_GIFTS.find(g => g.id === gid);
    if (!base) { sendJSON(req, res, 404, { error: 'Подарок не найден' }); return true; }
    const body = await readBody(req, 16 * 1024);
    const o = Object.assign({}, giftOverrides[gid] || {});
    if (body.price !== undefined) {
      const p = Number(body.price);
      if (!Number.isInteger(p) || p < 1 || p > 10000000) { sendJSON(req, res, 400, { error: 'Цена: целое число от 1 до 10 000 000 AC' }); return true; }
      o.price = p;
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') { sendJSON(req, res, 400, { error: 'Некорректное значение enabled' }); return true; }
      o.enabled = body.enabled;
    }
    if (body.supply !== undefined) {
      if (body.supply === null || body.supply === '') o.supply = null;
      else {
        const s = Number(body.supply);
        if (!Number.isInteger(s) || s < 1 || s > 1000000) { sendJSON(req, res, 400, { error: 'Тираж: целое число от 1 до 1 000 000 или null (без лимита)' }); return true; }
        const sold = giftSalesUsed(gid);
        if (s < sold) { sendJSON(req, res, 400, { error: 'Тираж не может быть меньше уже проданного количества (' + sold + ')' }); return true; }
        o.supply = s;
      }
    }
    giftOverrides[gid] = o;
    saveGifts();
    logAudit(me.username, 'gift_update', gid, JSON.stringify(o));
    sendJSON(req, res, 200, { ok: true, gift: currentGifts().find(g => g.id === gid) || null, overrides: giftOverrides });
    return true;
  }

  // ---- support inbox ----
  if (pathname === '/api/admin/support' && method === 'GET') {
    if (!isAdmin(me)) { sendJSON(req, res, 403, { error: 'Доступно только администраторам' }); return true; }
    let list = readJSON(SUPPORT_FILE, []);
    if (!Array.isArray(list)) list = [];
    sendJSON(req, res, 200, { items: list.slice(-300).reverse() });
    return true;
  }
  if (pathname.startsWith('/api/admin/support/') && method === 'PATCH') {
    if (!isAdmin(me)) { sendJSON(req, res, 403, { error: 'Доступно только администраторам' }); return true; }
    const sid = decodeURIComponent(pathname.slice('/api/admin/support/'.length));
    const body = await readBody(req, 8 * 1024);
    if (!['open', 'closed'].includes(body.status)) { sendJSON(req, res, 400, { error: 'Некорректный статус' }); return true; }
    let list = readJSON(SUPPORT_FILE, []);
    if (!Array.isArray(list)) list = [];
    const item = list.find(s => s && s.id === sid);
    if (!item) { sendJSON(req, res, 404, { error: 'Обращение не найдено' }); return true; }
    item.status = body.status;
    writeJSON(SUPPORT_FILE, list);
    logAudit(me.username, 'support_' + body.status, sid, '');
    sendJSON(req, res, 200, { ok: true, item });
    return true;
  }

  return false;
}


// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    if (method === 'OPTIONS') {
      setCORS(req, res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (handleStatic(req, res, pathname)) return;

    // Protected file downloads (session token may be passed via ?token= for <img>/<a>).
    if (pathname.startsWith('/api/files/') && (method === 'GET' || method === 'HEAD')) {
      let fid = '';
      try { fid = decodeURIComponent(pathname.slice('/api/files/'.length)); } catch (e) {}
      if (!/^f_[a-f0-9]{16}$/.test(fid)) { sendJSON(req, res, 404, { error: 'Файл не найден' }); return; }
      serveProtectedFile(req, res, fid, url);
      return;
    }

    if (await handlePublicApi(req, res, url, pathname, method)) return;

    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const me = findUserByToken(token);
    if (!me) { sendJSON(req, res, 401, { error: 'Не авторизован' }); return; }
    if (sessions[token]) sessions[token].lastSeen = Date.now();

    if (pathname.startsWith('/api/admin')) {
      if (me.banned || checkBan(me)) { sendJSON(req, res, 403, { error: 'Аккаунт заблокирован' }); return; }
      if (!isStaff(me)) { sendJSON(req, res, 403, { error: 'Недостаточно прав' }); return; }
      if (await handleAdminApi(req, res, url, pathname, method, me)) return;
      sendJSON(req, res, 404, { error: 'Не найдено' });
      return;
    }

    if (await handleUserApi(req, res, url, pathname, method, me, token)) return;
    sendJSON(req, res, 404, { error: 'Не найдено' });
  } catch (err) {
    if (err && err.message === 'too_large') sendJSON(req, res, 413, { error: 'Слишком большой запрос' });
    else if (err && err.message === 'bad_json') sendJSON(req, res, 400, { error: 'Некорректный JSON' });
    else {
      console.error('HTTP error:', err && err.stack ? err.stack : err);
      sendJSON(req, res, 500, { error: 'Внутренняя ошибка сервера' });
    }
  }
});


// ---------------------------------------------------------------------------
// Online presence & multi-session WebSocket plumbing
// ---------------------------------------------------------------------------

const onlineMap = new Map(); // username(lower) -> Set<ws>

function onlineUserKeys() {
  const keys = [];
  for (const [k, set] of onlineMap) if (set && set.size > 0) keys.push(k);
  return keys;
}
function isOnline(key) {
  const set = onlineMap.get(String(key || '').toLowerCase());
  return !!(set && set.size > 0);
}
function visibleOnlineFor(viewer) {
  const list = [];
  for (const k of onlineUserKeys()) {
    const u = findUser(k);
    if (!u) continue;
    if (!canSeeLastSeen(viewer, u, true)) continue;
    list.push(publicUser(u, viewer));
  }
  return list;
}
function broadcast(obj, excludeWs) {
  const data = JSON.stringify(obj);
  for (const set of onlineMap.values()) {
    for (const ws of set) {
      if (ws !== excludeWs && ws.readyState === 1) {
        try { ws.send(data); } catch (e) {}
      }
    }
  }
}
function broadcastPresence() {
  for (const set of onlineMap.values()) {
    for (const ws of set) {
      if (ws.readyState !== 1) continue;
      const viewer = findUser(ws.username);
      if (!viewer) continue;
      try { ws.send(JSON.stringify({ type: 'presence', users: visibleOnlineFor(viewer) })); } catch (e) {}
    }
  }
}
function sendTo(username, obj) {
  const set = onlineMap.get(String(username || '').toLowerCase());
  if (!set || !set.size) return false;
  const data = JSON.stringify(obj);
  let sent = false;
  for (const ws of set) {
    if (ws.readyState === 1) {
      try { ws.send(data); sent = true; } catch (e) {}
    }
  }
  return sent;
}
function closeSessionSockets(token, reason) {
  for (const ws of wss.clients) {
    if (ws.token === token) {
      try { ws.send(JSON.stringify({ type: 'kicked', reason: reason || 'Сессия завершена' })); } catch (e) {}
      try { ws.close(4002, 'session ended'); } catch (e) {}
    }
  }
}
function closeUserSockets(username, reason) {
  const key = String(username || '').toLowerCase();
  const set = onlineMap.get(key);
  if (!set) return;
  for (const ws of Array.from(set)) {
    try { ws.send(JSON.stringify({ type: 'kicked', reason: reason || 'Сессия завершена' })); } catch (e) {}
    try { ws.close(4002, 'session ended'); } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// WebSocket server
// ---------------------------------------------------------------------------

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: Math.ceil(config.maxFileSize * 1.4) + 1024 * 1024
});

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (e) {}
  if (pathname !== '/ws') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => { wss.emit('connection', ws, req); });
});

function ackChatFor(msg) {
  if (msg.to === 'favorites' || String(msg.to).toLowerCase() === String(msg.from).toLowerCase()) return 'favorites';
  return msg.to;
}

function deliverOrQueue(msg) {
  const recipient = msg.to === 'favorites' ? msg.from : msg.to;
  if (String(recipient).toLowerCase() === String(msg.from).toLowerCase()) {
    msg.delivered = true;
    const sent = sendTo(msg.from, { type: 'message', message: msg });
    return sent ? 'delivered' : 'sent';
  }
  const sent = sendTo(recipient, { type: 'message', message: msg });
  if (sent) { msg.delivered = true; return 'delivered'; }
  msg.delivered = false;
  return 'sent';
}

function storeAndSend(msg) {
  messageLog.push(msg);
  const status = deliverOrQueue(msg);
  saveMessageLog();
  const isSelfOrFav = msg.to === 'favorites' || String(msg.to).toLowerCase() === String(msg.from).toLowerCase();
  if (!isSelfOrFav) sendTo(msg.from, { type: 'message', message: msg });
  sendTo(msg.from, { type: 'ack', id: msg.id, chat: ackChatFor(msg), status });
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.authed = false;
  ws.username = null;
  ws.usernameLower = null;
  ws.token = null;
  ws.msgTimes = [];
  ws.on('pong', () => { ws.isAlive = true; });

  const authTimer = setTimeout(() => {
    if (!ws.authed) { try { ws.close(4001, 'auth timeout'); } catch (e) {} }
  }, 10000);

  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw.toString('utf8')); } catch (e) { return; }
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;

    // -------- Auth --------
    if (!ws.authed) {
      if (data.type !== 'auth') return;
      const user = findUserByToken(data.token);
      if (!user) {
        try { ws.send(JSON.stringify({ type: 'auth_error', error: 'Сессия недействительна' })); } catch (e) {}
        try { ws.close(4001, 'invalid token'); } catch (e) {}
        return;
      }
      if (checkBan(user)) {
        try { ws.send(JSON.stringify({ type: 'auth_error', error: 'Аккаунт заблокирован' + (user.banReason ? ': ' + user.banReason : ''), banned: true })); } catch (e) {}
        try { ws.close(4003, 'banned'); } catch (e) {}
        return;
      }
      clearTimeout(authTimer);
      ws.authed = true;
      ws.username = user.username;
      ws.usernameLower = user.usernameLower;
      ws.token = String(data.token);
      ws.userFullName = user.fullName || user.username;
      const key = user.usernameLower;
      if (!onlineMap.has(key)) onlineMap.set(key, new Set());
      onlineMap.get(key).add(ws);
      user.lastSeen = Date.now();

      try {
        ws.send(JSON.stringify({
          type: 'ready',
          user: selfUser(user),
          online: visibleOnlineFor(user),
          server: { name: APP_NAME, version: VERSION },
          welcomeCoins: WELCOME_COINS,
          bonusAmount: BONUS_AMOUNT
        }));
      } catch (e) {}

      // Sync recent conversation history on every device of this account.
      const history = messageLog
        .filter(m => m && (
          String(m.from || '').toLowerCase() === key ||
          (m.delivered !== false && String(m.to || '').toLowerCase() === key)
        ))
        .slice(-HISTORY_LIMIT);
      if (history.length) {
        try { ws.send(JSON.stringify({ type: 'history', messages: history })); } catch (e) {}
      }

      // Deliver pending (offline) messages to the newly connected device.
      let pendingChanged = false;
      for (const msg of messageLog) {
        if (msg && msg.delivered === false && String(msg.to || '').toLowerCase() === key) {
          try { ws.send(JSON.stringify({ type: 'message', message: msg })); } catch (e) {}
          msg.delivered = true;
          pendingChanged = true;
          if (String(msg.from || '').toLowerCase() !== key) {
            sendTo(msg.from, { type: 'ack', id: msg.id, chat: ackChatFor(msg), status: 'delivered' });
          }
        }
      }
      if (pendingChanged) saveMessageLog();

      broadcastPresence();
      return;
    }

    if (data.type !== 'ping') {
      const now = Date.now();
      ws.msgTimes = ws.msgTimes.filter(t => now - t < 10000);
      if (ws.msgTimes.length >= 80) return;
      ws.msgTimes.push(now);
    }

    const me = ws.username;
    const meLower = ws.usernameLower;
    const meUser = findUser(me);
    if (!meUser || checkBan(meUser)) { closeUserSockets(me, 'Аккаунт заблокирован'); return; }

    switch (data.type) {
      case 'ping':
        try { ws.send(JSON.stringify({ type: 'pong' })); } catch (e) {}
        break;

      case 'message': {
        const id = cleanString(data.id, 64);
        const to = cleanString(data.to, 64);
        const content = typeof data.content === 'string' ? data.content.trim() : '';
        if (!id || !to || !content) return;
        if (messageLog.some(m => m && m.id === id)) return; // replay / duplicate protection
        if (content.length > config.maxMessageLength) { sendTo(me, { type: 'error', error: 'Сообщение слишком длинное' }); return; }
        let toName = to;
        if (to.toLowerCase() !== 'favorites') {
          const target = findUser(to);
          if (!target) { sendTo(me, { type: 'error', error: 'Получатель не найден' }); return; }
          const deny = canUsersMessage(meUser, target);
          if (deny) { sendTo(me, { type: 'error', error: deny }); return; }
          toName = target.username;
        } else toName = 'favorites';
        let replyTo = null;
        if (data.replyTo && typeof data.replyTo === 'object') {
          const rid = cleanString(data.replyTo.id, 64);
          const rfrom = cleanString(data.replyTo.from, 20);
          const rname = cleanString(data.replyTo.fromName || '', 50) || rfrom;
          const rcontent = typeof data.replyTo.content === 'string' ? data.replyTo.content.slice(0, 160) : '';
          if (rid && rfrom) replyTo = { id: rid, from: rfrom, fromName: rname, content: rcontent };
        }
        const msg = {
          id, type: 'text', from: meUser.username, fromName: meUser.fullName || me, to: toName, content,
          replyTo, forwardedFrom: cleanString(data.forwardedFrom || '', 50) || null,
          edited: false, time: Date.now(), delivered: false, read: false
        };
        storeAndSend(msg);
        break;
      }

      case 'edit': {
        const id = cleanString(data.id, 64);
        const content = typeof data.content === 'string' ? data.content.trim() : '';
        if (!id || !content || content.length > config.maxMessageLength) return;
        const msg = messageLog.find(m => m && m.id === id);
        if (!msg || String(msg.from).toLowerCase() !== meLower || msg.type !== 'text') return;
        msg.content = content;
        msg.edited = true;
        msg.editedAt = Date.now();
        saveMessageLog();
        const evt = { type: 'message_edited', id, content, edited: true, editedAt: msg.editedAt };
        sendTo(msg.from, evt);
        if (msg.to !== 'favorites' && String(msg.to).toLowerCase() !== meLower) sendTo(msg.to, evt);
        break;
      }

      case 'delete': {
        const id = cleanString(data.id, 64);
        if (!id) return;
        const idx = messageLog.findIndex(m => m && m.id === id);
        if (idx === -1) return;
        const msg = messageLog[idx];
        if (String(msg.from).toLowerCase() !== meLower) return;
        messageLog.splice(idx, 1);
        saveMessageLog();
        let uc = false;
        for (const u of users) {
          if (Array.isArray(u.pinnedMessages) && u.pinnedMessages.includes(id)) { u.pinnedMessages = u.pinnedMessages.filter(x => x !== id); uc = true; }
        }
        if (uc) saveUsers();
        const evt = { type: 'message_deleted', id };
        sendTo(msg.from, evt);
        if (msg.to !== 'favorites' && String(msg.to).toLowerCase() !== meLower) sendTo(msg.to, evt);
        break;
      }

      case 'file': {
        const id = cleanString(data.id, 64);
        const to = cleanString(data.to, 64);
        const dataB64 = typeof data.data === 'string' ? data.data : '';
        if (!id || !to || !dataB64) return;
        const existingFileMsg = messageLog.find(m => m && m.id === id);
        if (existingFileMsg) {
          // Idempotent retry: re-send the stored message to its author instead of silently dropping it.
          if (String(existingFileMsg.from || '').toLowerCase() === meLower) sendTo(me, { type: 'message', message: existingFileMsg });
          return;
        }
        const fileFail = (error) => sendTo(me, { type: 'error', error, id });
        let toName = to;
        if (to.toLowerCase() === 'favorites') toName = 'favorites';
        else {
          const target = findUser(to);
          if (!target) { fileFail('Получатель не найден'); return; }
          const deny = canUsersMessage(meUser, target);
          if (deny) { fileFail(deny); return; }
          toName = target.username;
        }
        if (dataB64.length > Math.ceil(config.maxFileSize * 1.4) + 1024) {
          fileFail('Файл слишком большой'); return;
        }
        let buf;
        try { buf = Buffer.from(dataB64, 'base64'); } catch (e) { fileFail('Не удалось прочитать файл'); return; }
        const check = validateUpload(data.name || 'file', data.mime, buf);
        if (!check.ok) { fileFail(check.error); return; }
        const albumRaw = cleanString(data.albumId, 64);
        const albumId = albumRaw && /^[A-Za-z0-9_-]{3,64}$/.test(albumRaw) ? albumRaw : null;
        const albumIndex = Number.isInteger(Number(data.albumIndex)) ? Math.max(0, Math.min(9, Number(data.albumIndex) | 0)) : 0;
        const albumSize = Number.isInteger(Number(data.albumSize)) ? Math.max(1, Math.min(10, Number(data.albumSize) | 0)) : 1;
        const caption = data.content === undefined || data.content === null ? '' : cleanString(String(data.content), 300);
        if (caption === null) { fileFail('Подпись слишком длинная (до 300 символов)'); return; }
        const stored = Date.now().toString(36) + '_' + crypto.randomBytes(8).toString('hex') + check.ext;
        fs.writeFileSync(path.join(UPLOAD_DIR, stored), buf);
        const fid = 'f_' + crypto.randomBytes(8).toString('hex');
        filesIndex[fid] = {
          id: fid, owner: meLower, name: check.name, stored, ext: check.ext, mime: check.mime,
          size: buf.length, createdAt: Date.now(), messageId: id
        };
        saveFilesIndex();
        let replyTo = null;
        if (data.replyTo && typeof data.replyTo === 'object') {
          const rid = cleanString(data.replyTo.id, 64);
          const rfrom = cleanString(data.replyTo.from, 20);
          const rname = cleanString(data.replyTo.fromName || '', 50) || rfrom;
          const rcontent = typeof data.replyTo.content === 'string' ? data.replyTo.content.slice(0, 160) : '';
          if (rid && rfrom) replyTo = { id: rid, from: rfrom, fromName: rname, content: rcontent };
        }
        const msg = {
          id, type: 'file', from: meUser.username, fromName: meUser.fullName || me, to: toName, content: caption || '',
          name: check.name, size: buf.length, mime: check.mime, fileId: fid, url: '/api/files/' + fid,
          replyTo, forwardedFrom: cleanString(data.forwardedFrom || '', 50) || null, edited: false, time: Date.now(), delivered: false, read: false
        };
        if (albumId) { msg.albumId = albumId; msg.albumIndex = albumIndex; msg.albumSize = albumSize; }
        const w = Number(data.width), h = Number(data.height);
        if (Number.isFinite(w) && w > 0 && w <= 20000) msg.width = Math.round(w);
        if (Number.isFinite(h) && h > 0 && h <= 20000) msg.height = Math.round(h);
        storeAndSend(msg);
        break;
      }

      case 'gift': {
        const id = cleanString(data.id, 64);
        const r = sendGiftCore(meUser, data.to, data.giftId, data.congrats, id, true);
        if (!r.ok) { sendTo(me, { type: 'error', error: r.error }); }
        break;
      }

      case 'typing': {
        const to = cleanString(data.to, 64);
        if (!to || to.toLowerCase() === 'favorites') return;
        const target = findUser(to);
        if (!target || checkBan(target)) return;
        if (canUsersMessage(meUser, target)) return;
        sendTo(target.username, { type: 'typing', from: meUser.username, isTyping: !!data.isTyping });
        break;
      }

      case 'read': {
        const chatRaw = cleanString(data.chat, 64);
        if (!chatRaw || chatRaw.toLowerCase() === 'favorites') return;
        const chatUser = findUser(chatRaw);
        const chatName = chatUser ? chatUser.username : chatRaw;
        const chatKey = chatName.toLowerCase();
        if (chatKey === meLower) return;
        // Respect the reader's "read receipts" privacy setting.
        if (!(meUser.settings && meUser.settings.privacy && meUser.settings.privacy.readReceipts !== false)) return;
        let changed = false;
        for (const msg of messageLog) {
          if (msg && String(msg.from || '').toLowerCase() === chatKey &&
              String(msg.to || '').toLowerCase() === meLower && !msg.read) {
            msg.read = true;
            msg.readAt = Date.now();
            changed = true;
          }
        }
        if (changed) saveMessageLog();
        sendTo(chatName, { type: 'read', by: meUser.username, at: Date.now() });
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    if (ws.usernameLower) {
      const key = ws.usernameLower;
      const set = onlineMap.get(key);
      if (set) {
        set.delete(ws);
        if (set.size === 0) {
          onlineMap.delete(key);
          const u = findUser(key);
          if (u) { u.lastSeen = Date.now(); saveUsers(); }
          broadcastPresence();
        }
      }
    }
  });

  ws.on('error', () => {});
});

// Heartbeat: drop dead sockets.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { try { ws.terminate(); } catch (e) {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  }
}, 30000);
heartbeat.unref();

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

function lanAddresses() {
  const result = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const info of ifaces[name] || []) {
        if (info && info.family === 'IPv4' && !info.internal) {
          if (!result.includes(info.address)) result.push(info.address);
        }
      }
    }
  } catch (e) {}
  return result;
}

function openBrowser(url) {
  if (process.platform !== 'win32') return false;
  try {
    const { spawn } = require('child_process');
    const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch (e) { return false; }
}

function localUrlForConfig() {
  const h = (config.host === '0.0.0.0' || config.host === '::' || config.host === '127.0.0.1') ? '127.0.0.1' : config.host;
  return 'http://' + h + ':' + config.port + '/';
}

function checkExistingServer(cb) {
  const h = (config.host === '0.0.0.0' || config.host === '::') ? '127.0.0.1' : config.host;
  let done = false;
  const finish = (info) => { if (!done) { done = true; cb(info); } };
  let req;
  try {
    req = http.get({ host: h, port: config.port, path: '/api/info', timeout: 900 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => { if (body.length < 8192) body += d; });
      res.on('end', () => {
        try {
          const info = JSON.parse(body);
          finish(info && info.name === APP_NAME ? info : null);
        } catch (e) { finish(null); }
      });
    });
  } catch (e) { finish(null); return; }
  req.on('timeout', () => { try { req.destroy(); } catch (e) {} finish(null); });
  req.on('error', () => finish(null));
}

function waitForEnterAndExit(code) {
  if (process.stdin.isTTY) {
    console.error('');
    console.error('Нажмите Enter, чтобы закрыть окно...');
    try {
      process.stdin.resume();
      process.stdin.once('data', () => process.exit(code));
    } catch (e) { process.exit(code); }
  } else {
    process.exit(code);
  }
}

server.on('error', (err) => {
  console.error('');
  if (err && err.code === 'EADDRINUSE') {
    console.error('ОШИБКА: порт ' + config.port + ' уже занят другой программой.');
    console.error('Закройте программу, которая использует этот порт, или измените "port" в файле:');
    console.error('  ' + CONFIG_FILE);
  } else if (err && err.code === 'EACCES') {
    console.error('ОШИБКА: нет прав на открытие порта ' + config.port + ' (попробуйте другой порт в ' + CONFIG_FILE + ').');
  } else {
    console.error('ОШИБКА запуска сервера: ' + (err && err.message ? err.message : err));
  }
  waitForEnterAndExit(1);
});

function startServer() {
  server.listen(config.port, config.host, () => {
    const localUrl = localUrlForConfig();
    console.log('==============================================');
    console.log('  ' + APP_NAME + ' Server ' + VERSION);
    console.log('  Адрес для этого компьютера: ' + localUrl);
    if (config.host === '0.0.0.0' || config.host === '::') {
      const ips = lanAddresses();
      if (ips.length) {
        console.log('  Для других устройств в локальной сети:');
        for (const ip of ips) console.log('    http://' + ip + ':' + config.port + '/');
      }
      console.log('  (при первом запуске разрешите доступ в брандмауэре Windows для частных сетей)');
    }
    if (IS_SEA) {
      console.log('  Папка данных: ' + ROOT);
      console.log('  НЕ ЗАКРЫВАЙТЕ ЭТО ОКНО, пока пользуетесь мессенджером.');
      console.log('  Чтобы остановить сервер, просто закройте это окно.');
    } else {
      console.log('  WebSocket: ws://' + config.host + ':' + config.port + '/ws');
      console.log('  Data dir: ' + DATA_DIR);
    }
    console.log('==============================================');
    if (IS_SEA && !process.env.ARSEGRAMM_NO_OPEN) openBrowser(localUrl);
  });
}

if (IS_SEA) {
  const localUrl = localUrlForConfig();
  checkExistingServer((info) => {
    if (info) {
      console.log(APP_NAME + ' уже запущен (версия ' + info.version + '). Открываю браузер: ' + localUrl);
      if (!process.env.ARSEGRAMM_NO_OPEN) openBrowser(localUrl);
      setTimeout(() => process.exit(0), 500);
      return;
    }
    startServer();
  });
} else {
  startServer();
}

function shutdown() {
  console.log('\nStopping server...');
  try { wss.close(); } catch (e) {}
  try { clearInterval(heartbeat); } catch (e) {}
  try {
    backupDataStore('shutdown');
    closeDataDb();
  } catch (e) {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 700).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
