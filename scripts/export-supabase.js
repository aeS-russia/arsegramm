#!/usr/bin/env node
'use strict';

// Run from the Arsegramm project root:
//   node scripts/export-supabase.js
// The generated export contains password hashes, session hashes and private messages.
// Keep it local and never commit or share it publicly.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const dataDir = path.join(root, 'data');
const output = path.resolve(process.argv[2] || path.join(root, 'arsegramm-supabase-export.json'));
const keys = ['users', 'sessions', 'messages', 'coins', 'reports', 'audit', 'files', 'gifts', 'gift_sales', 'support'];
const dbFile = path.join(dataDir, 'arsegramm.sqlite');
let db = null;

try {
  if (fs.existsSync(dbFile)) {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(dbFile, { readOnly: true });
  }
} catch (error) {
  console.warn('SQLite export unavailable; using JSON mirrors:', error.message);
}

function parseFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}
function readStore(key) {
  const file = path.join(dataDir, key + '.json');
  const mirror = parseFile(file);
  if (db) {
    try {
      const row = db.prepare('SELECT value, updated_at FROM kv WHERE key = ?').get(key);
      if (row) {
        let mirrorNewer = false;
        try { mirrorNewer = fs.statSync(file).mtimeMs > Number(row.updated_at || 0) + 2; } catch {}
        if (!mirrorNewer) return JSON.parse(row.value);
      }
    } catch {}
  }
  if (mirror !== undefined) return mirror;
  return parseFile(file + '.bak');
}
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

if (!fs.existsSync(dataDir)) {
  console.error('Не найдена папка data/. Запусти скрипт на компьютере, где находится сервер Arsegramm.');
  process.exit(1);
}

const data = {};
for (const key of keys) {
  const fallback = key === 'users' || key === 'messages' || key === 'coins' ||
    key === 'reports' || key === 'audit' || key === 'support' ? [] : {};
  data[key] = readStore(key);
  if (data[key] === undefined || data[key] === null) data[key] = fallback;
}

if (!Array.isArray(data.users) || !Array.isArray(data.messages)) {
  console.error('Файлы users/messages имеют неожиданный формат. Экспорт остановлен.');
  process.exit(1);
}

const sessions = [];
for (const [token, session] of Object.entries(data.sessions || {})) {
  if (!token || !session || typeof session !== 'object' || !session.username) continue;
  sessions.push({
    token_hash: hashToken(token),
    username_lower: String(session.username).toLowerCase(),
    created_at: Number(session.createdAt || Date.now()),
    last_seen: Number(session.lastSeen || session.createdAt || Date.now()),
    ip: String(session.ip || ''),
    user_agent: String(session.userAgent || '').slice(0, 200),
    revoked_at: null
  });
}

const exportData = {
  format: 'arsegramm-supabase-export-v1',
  exportedAt: new Date().toISOString(),
  sourceVersion: '4.3.0',
  counts: {
    users: data.users.length,
    sessions: sessions.length,
    messages: data.messages.length
  },
  users: data.users,
  sessions,
  messages: data.messages,
  coins: data.coins,
  reports: data.reports,
  audit: data.audit,
  files: data.files,
  gifts: data.gifts,
  gift_sales: data.gift_sales,
  support: data.support
};

fs.writeFileSync(output, JSON.stringify(exportData), { encoding: 'utf8', mode: 0o600 });
if (db) { try { db.close(); } catch {} }
console.log('Экспорт создан:', output);
console.log('Аккаунтов:', exportData.counts.users);
console.log('Сессий:', exportData.counts.sessions);
console.log('Сообщений:', exportData.counts.messages);
console.log('Файл содержит личные данные и хеши паролей. Не публикуй его и не добавляй в Git.');
