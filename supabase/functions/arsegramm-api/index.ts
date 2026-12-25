import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PROJECT_URL = Deno.env.get("SUPABASE_URL")!;
const SECRET_MAP = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
const DB_KEY = SECRET_MAP.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const PUBLIC_MAP = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
const PUBLIC_KEY = PUBLIC_MAP.default || Deno.env.get("SUPABASE_ANON_KEY") || "";
const APP_NAME = "Arsegramm";
const VERSION = "5.0.0";
const MAX_MESSAGE = 4000;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Content-Type": "application/json",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: cors });
}
function clean(v: unknown, max = 200) {
  return String(v ?? "").trim().slice(0, max);
}
function lower(v: unknown) { return clean(v, 32).toLowerCase(); }
function bytesToHex(b: ArrayBufferLike) {
  return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, "0")).join("");
}
async function sha256(v: string) {
  return bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
}
function randomToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
async function passwordHash(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 310000, hash: "SHA-256" }, key, 256);
  return "pbkdf2$310000$" + bytesToHex(salt.buffer) + "$" + bytesToHex(bits);
}
async function verifyPassword(password: string, stored: string) {
  try {
    const [kind, rounds, saltHex, expected] = stored.split("$");
    if (kind !== "pbkdf2" || !saltHex || !expected) return false;
    const salt = new Uint8Array(saltHex.match(/.{2}/g)!.map(x => parseInt(x, 16)));
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: Math.max(100000, Math.min(600000, Number(rounds))), hash: "SHA-256" }, key, 256);
    const actual = bytesToHex(bits);
    return actual.length === expected.length && actual === expected;
  } catch { return false; }
}
async function db(table: string, query = "", method = "GET", body?: unknown, prefer = "") {
  const url = PROJECT_URL + "/rest/v1/" + table + (query ? "?" + query : "");
  const headers: Record<string, string> = { apikey: DB_KEY, Authorization: "Bearer " + DB_KEY };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (prefer) headers["Prefer"] = prefer;
  const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await response.text();
  let data: any = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) throw new Error(typeof data === "object" ? (data.message || data.details || data.error || "Database error") : "Database error");
  return data;
}
async function getUser(username: string) {
  const rows = await db("arsegramm_users", "select=username_lower,username,password_hash,user_data,created_at&username_lower=eq." + encodeURIComponent(lower(username)) + "&limit=1");
  return rows?.[0] || null;
}
function publicUser(row: any) {
  if (!row) return null;
  const d = row.user_data || {};
  const { passwordHash: _a, password_hash: _b, ...safe } = d;
  return { ...safe, username: row.username, usernameLower: row.username_lower, role: d.role || "user", coins: Number(d.coins || 0), settings: d.settings || {} };
}
async function saveUser(row: any, patch: Record<string, unknown>) {
  const data = { ...(row.user_data || {}), ...patch };
  await db("arsegramm_users", "username_lower=eq." + encodeURIComponent(row.username_lower), "PATCH", { user_data: data, updated_at: Date.now() }, "return=minimal");
  row.user_data = data;
  return row;
}
async function createSession(username: string, req: Request) {
  const token = randomToken(), now = Date.now();
  await db("arsegramm_sessions", "", "POST", {
    token_hash: await sha256(token), username_lower: lower(username), created_at: now, last_seen: now,
    ip: req.headers.get("x-forwarded-for") || null, user_agent: req.headers.get("user-agent") || null,
  }, "return=minimal");
  return token;
}
async function auth(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const rows = await db("arsegramm_sessions", "select=token_hash,username_lower,revoked_at&token_hash=eq." + await sha256(token) + "&revoked_at=is.null&limit=1");
  const session = rows?.[0];
  if (!session) return null;
  const user = await getUser(session.username_lower);
  if (!user) return null;
  await db("arsegramm_sessions", "token_hash=eq." + await sha256(token), "PATCH", { last_seen: Date.now() }, "return=minimal");
  return { user, token };
}
function userDefaults(fullName: string) {
  return {
    fullName, avatar: "", description: "", role: "user", coins: 0, settings: {
      theme: "light", accent: "#3390ec", font: "system", fontSize: 15, wallpaper: "default",
      bubbleStyle: "rounded", compact: false, animations: true, sounds: true, notifications: true,
      notify: { messages: true, gifts: true, coins: true, bonus: true, system: true, account: true },
      privacy: { lastSeen: "everyone", profile: "everyone", wallet: "nobody", readReceipts: true, whoCanMessage: "everyone" },
      dnd: false,
    }, lastBonusAt: 0, pinnedMessages: [], tags: [], createdAt: Date.now(),
  };
}
async function getMessagesFor(me: string, peer: string, limit = 300) {
  const m = lower(me), p = lower(peer);
  const filter = peer === "favorites"
    ? "from_username_lower=eq." + encodeURIComponent(m) + "&to_username_lower=eq." + encodeURIComponent(m)
    : "or=(and(from_username_lower.eq." + encodeURIComponent(m) + ",to_username_lower.eq." + encodeURIComponent(p) + "),and(from_username_lower.eq." + encodeURIComponent(p) + ",to_username_lower.eq." + encodeURIComponent(m) + "))";
  const rows = await db("arsegramm_messages", "select=payload,created_at&" + filter + "&order=created_at.asc&limit=" + Math.max(1, Math.min(500, limit)));
  return (rows || []).map((r: any) => r.payload).filter(Boolean);
}
async function getRecentMessagesFor(me: string, limit = 300) {
  const name = lower(me);
  const rows = await db("arsegramm_messages", "select=payload,created_at&or=(from_username_lower.eq." + encodeURIComponent(name) + ",to_username_lower.eq." + encodeURIComponent(name) + ")&order=created_at.desc&limit=" + Math.max(1, Math.min(500, limit)));
  return (rows || []).reverse().map((r: any) => r.payload).filter(Boolean);
}
async function insertMessage(from: any, data: any) {
  const to = clean(data.to, 32);
  const targetName = to.toLowerCase() === "favorites" ? from.username : to;
  if (!targetName) throw new Error("Укажите получателя");
  const target = await getUser(targetName);
  if (!target) throw new Error("Получатель не найден");
  const content = clean(data.content, MAX_MESSAGE);
  if (!content) throw new Error("Сообщение пустое");
  const id = clean(data.id, 80) || crypto.randomUUID();
  const msg = {
    id, type: "text", from: from.username, fromName: from.user_data?.fullName || from.username,
    to: to.toLowerCase() === "favorites" ? "favorites" : target.username, content,
    replyTo: data.replyTo || null, forwardedFrom: clean(data.forwardedFrom, 50) || null,
    edited: false, time: Date.now(), delivered: false, read: false,
  };
  await db("arsegramm_messages", "", "POST", {
    id, from_username: from.username, from_username_lower: lower(from.username),
    to_username: msg.to, to_username_lower: lower(target.username), payload: msg, created_at: msg.time,
  }, "return=minimal");
  return msg;
}
async function handleApi(req: Request, path: string, url: URL) {
  const method = req.method;
  if (path === "/api/info" && method === "GET") return json({ name: APP_NAME, version: VERSION });
  if (path === "/api/config" && method === "GET") return json({ maxMessageLength: MAX_MESSAGE, maxFileSize: 50 * 1024 * 1024, maxUploadMb: 50, welcomeCoins: 0, bonusAmount: 50, bonusIntervalMs: 86400000 });
  if (path === "/api/register" && method === "POST") {
    const b = await req.json();
    const username = clean(b.username, 20), key = lower(username), fullName = clean(b.fullName, 50), password = String(b.password || "");
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return json({ error: "Username: 3–20 символов, латиница, цифры и _" }, 400);
    if (password.length < 8 || password.length > 100) return json({ error: "Пароль должен содержать не менее 8 символов" }, 400);
    const count = await db("arsegramm_users", "select=username_lower&limit=2");
    if (!count?.length && key !== "ezovsk1y") return json({ error: "Первый аккаунт Arsegramm должен иметь username ezovsk1y" }, 403);
    if (await getUser(key)) return json({ error: "Этот username уже занят" }, 409);
    const userData = userDefaults(fullName || username);
    userData.avatar = clean(b.avatar, 500);
    userData.description = clean(b.description, 300);
    const hash = await passwordHash(password);
    await db("arsegramm_users", "", "POST", { username_lower: key, username, password_hash: hash, user_data: userData }, "return=minimal");
    const token = await createSession(username, req);
    return json({ user: publicUser({ username, username_lower: key, user_data: userData }), token });
  }
  if (path === "/api/login" && method === "POST") {
    const b = await req.json(), username = clean(b.username, 32), user = await getUser(username);
    if (!user || !(await verifyPassword(String(b.password || ""), user.password_hash))) return json({ error: "Неверный username или пароль" }, 401);
    const token = await createSession(user.username, req);
    return json({ user: publicUser(user), token });
  }
  const session = await auth(req);
  if (!session) return json({ error: "Сессия недействительна. Войдите снова." }, 401);
  const me = session.user, meName = me.username, meLower = lower(meName);
  if (path === "/api/me" && method === "GET") return json({ user: publicUser(me), server: { name: APP_NAME, version: VERSION } });
  if (path === "/api/logout" && method === "POST") {
    await db("arsegramm_sessions", "token_hash=eq." + await sha256(session.token), "PATCH", { revoked_at: Date.now() }, "return=minimal");
    return json({ ok: true });
  }
  if (path === "/api/profile" && method === "PATCH") {
    const b = await req.json(), patch: Record<string, unknown> = {};
    if (typeof b.fullName === "string") patch.fullName = clean(b.fullName, 50);
    if (typeof b.description === "string") patch.description = clean(b.description, 300);
    if (typeof b.avatar === "string") patch.avatar = clean(b.avatar, 500);
    await saveUser(me, patch);
    return json({ user: publicUser(me) });
  }
  if (path === "/api/settings" && (method === "PATCH" || method === "GET")) {
    if (method === "GET") return json({ settings: me.user_data?.settings || {} });
    const b = await req.json(), settings = { ...(me.user_data?.settings || {}), ...b };
    await saveUser(me, { settings });
    return json({ settings, user: publicUser(me) });
  }
  if (path === "/api/users" && method === "GET") {
    const q = lower(url.searchParams.get("q") || "");
    const rows = await db("arsegramm_users", "select=username,username_lower,user_data&order=created_at.asc&limit=100");
    return json({ users: (rows || []).filter((r: any) => r.username_lower !== meLower && (!q || r.username_lower.includes(q) || String(r.user_data?.fullName || "").toLowerCase().includes(q))).map(publicUser) });
  }
  if (path.startsWith("/api/users/") && method === "GET") {
    const target = await getUser(decodeURIComponent(path.slice("/api/users/".length)));
    return target ? json({ user: publicUser(target) }) : json({ error: "Пользователь не найден" }, 404);
  }
  if (path === "/api/messages" && method === "GET") {
    const peer = clean(url.searchParams.get("with") || "favorites", 32).toLowerCase();
    const messages = await getMessagesFor(meName, peer, Number(url.searchParams.get("limit") || 300));
    return json({ messages });
  }
  if (path === "/api/messages/search" && method === "GET") {
    const q = clean(url.searchParams.get("q"), 100).toLowerCase();
    const peer = clean(url.searchParams.get("with") || "favorites", 32).toLowerCase();
    const messages = await getMessagesFor(meName, peer, 500);
    return json({ messages: messages.filter((m: any) => String(m.content || "").toLowerCase().includes(q)) });
  }
  if (path === "/api/gifts" && method === "GET") return json({ gifts: [], rarities: { common: "Обычный", rare: "Редкий", epic: "Эпический", legendary: "Легендарный" } });
  if (path === "/api/wallet" && method === "GET") return json({ coins: Number(me.user_data?.coins || 0), lastBonusAt: Number(me.user_data?.lastBonusAt || 0), history: [] });
  if (path === "/api/bonus" && method === "POST") {
    const last = Number(me.user_data?.lastBonusAt || 0), now = Date.now();
    if (now - last < 86400000) return json({ error: "Бонус ещё не доступен" }, 429);
    const coins = Number(me.user_data?.coins || 0) + 50;
    await saveUser(me, { coins, lastBonusAt: now });
    return json({ ok: true, coins, amount: 50, lastBonusAt: now });
  }
  if (path === "/api/messages" && method === "POST") {
    const b = await req.json(), msg = await insertMessage(me, b);
    return json({ message: msg });
  }
  return json({ error: "Этот раздел ещё переносится в Arsegramm Cloud" }, 501);
}
async function handleSocket(req: Request) {
  const { socket, response } = Deno.upgradeWebSocket(req, { idleTimeout: 60 });
  let user: any = null, lastPoll = Date.now() - 30000, poll: number | null = null, closed = false;
  const seen = new Set<string>();
  let resolveClosed!: () => void;
  const closedPromise = new Promise<void>((resolve) => { resolveClosed = resolve; });
  // @ts-ignore Edge Runtime keeps the upgraded connection alive until it closes.
  EdgeRuntime.waitUntil(closedPromise);
  const send = (payload: unknown) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload)); };
  const stop = () => { closed = true; if (poll) clearInterval(poll); resolveClosed(); };
  socket.onclose = stop;
  socket.onerror = stop;
  const timeout = setTimeout(() => { if (!user && socket.readyState === WebSocket.OPEN) socket.close(4001, "auth timeout"); }, 10000);
  socket.onmessage = async (event) => {
    try {
      const data = JSON.parse(String(event.data || "{}"));
      if (!user) {
        if (data.type !== "auth" || !data.token) { socket.close(4001, "auth required"); return; }
        const fake = new Request(req.url, { headers: { authorization: "Bearer " + String(data.token) } });
        const session = await auth(fake);
        if (!session) { send({ type: "auth_error", error: "Сессия недействительна" }); socket.close(4001, "invalid token"); return; }
        user = session.user; clearTimeout(timeout);
        send({ type: "ready", user: publicUser(user), online: [], server: { name: APP_NAME, version: VERSION }, welcomeCoins: 0, bonusAmount: 50 });
        const history = await getRecentMessagesFor(user.username, 300);
        if (history.length) send({ type: "history", messages: history });
        poll = setInterval(async () => {
          if (closed || !user) return;
          try {
            const rows = await db("arsegramm_messages", "select=payload,created_at&or=(from_username_lower.eq." + encodeURIComponent(lower(user.username)) + ",to_username_lower.eq." + encodeURIComponent(lower(user.username)) + ")&created_at=gte." + lastPoll + "&order=created_at.asc&limit=100");
            for (const row of rows || []) {
              const msg = row.payload;
              if (msg && !seen.has(String(msg.id))) {
                seen.add(String(msg.id));
                if (lower(msg.from) !== lower(user.username)) send({ type: "message", message: msg });
              }
              lastPoll = Math.max(lastPoll, Number(row.created_at || 0));
            }
          } catch (e) { console.error("poll", e); }
        }, 1800);
        return;
      }
      if (data.type === "ping") { send({ type: "pong" }); return; }
      if (data.type === "message") {
        const msg = await insertMessage(user, data);
        send({ type: "message", message: msg });
        send({ type: "ack", id: msg.id, chat: msg.to === "favorites" ? "favorites" : lower(msg.to) === lower(user.username) ? "favorites" : lower(msg.to), status: "sent" });
        return;
      }
      if (data.type === "edit" || data.type === "delete") {
        const rows = await db("arsegramm_messages", "select=id,payload&id=eq." + encodeURIComponent(clean(data.id, 80)) + "&limit=1");
        const row = rows?.[0];
        if (!row || lower(row.payload?.from) !== lower(user.username)) return;
        if (data.type === "edit") {
          const content = clean(data.content, MAX_MESSAGE);
          const next = { ...row.payload, content, edited: true, editedAt: Date.now() };
          await db("arsegramm_messages", "id=eq." + encodeURIComponent(row.id), "PATCH", { payload: next }, "return=minimal");
          send({ type: "message_edited", id: row.id, content, edited: true, editedAt: next.editedAt });
        } else {
          await db("arsegramm_messages", "id=eq." + encodeURIComponent(row.id), "DELETE");
          send({ type: "message_deleted", id: row.id });
        }
      }
    } catch (e) { send({ type: "error", error: e instanceof Error ? e.message : "Ошибка запроса" }); }
  };
  return response;
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (!PROJECT_URL || !DB_KEY) return json({ error: "Arsegramm Cloud не настроен" }, 503);
  if (PUBLIC_KEY && (req.headers.get("apikey") || new URL(req.url).searchParams.get("apikey")) !== PUBLIC_KEY) return json({ error: "Invalid API key" }, 401);
  const url = new URL(req.url);
  const marker = "/arsegramm-api";
  const at = url.pathname.indexOf(marker);
  const path = at >= 0 ? (url.pathname.slice(at + marker.length) || "/") : url.pathname;
  try {
    if (path === "/ws") return handleSocket(req);
    return await handleApi(req, path, url);
  } catch (e) {
    console.error("Arsegramm API", e);
    return json({ error: e instanceof Error ? e.message : "Internal error" }, 500);
  }
});
