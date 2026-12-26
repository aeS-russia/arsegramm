import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PROJECT_URL = Deno.env.get("SUPABASE_URL")!;
const SECRET_MAP = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
const DB_KEY = SECRET_MAP.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const PUBLIC_MAP = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
const PUBLIC_KEY = PUBLIC_MAP.default || Deno.env.get("SUPABASE_ANON_KEY") || "";
const APP_NAME = "Arsegramm";
const VERSION = "8.10.0";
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
function detectImage(bytes: Uint8Array) {
  const starts=(a:number[])=>a.every((v,i)=>bytes[i]===v);
  if(starts([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))return {mime:"image/png",ext:"png"};
  if(starts([0xff,0xd8,0xff]))return {mime:"image/jpeg",ext:"jpg"};
  if(starts([0x47,0x49,0x46,0x38,0x37,0x61])||starts([0x47,0x49,0x46,0x38,0x39,0x61]))return {mime:"image/gif",ext:"gif"};
  if(starts([0x42,0x4d]))return {mime:"image/bmp",ext:"bmp"};
  if(starts([0x00,0x00,0x01,0x00]))return {mime:"image/x-icon",ext:"ico"};
  if(bytes.length>12&&String.fromCharCode(...bytes.slice(0,4))==="RIFF"&&String.fromCharCode(...bytes.slice(8,12))==="WEBP")return {mime:"image/webp",ext:"webp"};
  if(bytes.length>12&&String.fromCharCode(...bytes.slice(4,8))==="ftyp"){
    const brand=String.fromCharCode(...bytes.slice(8,12));
    if(["avif","avis"].includes(brand))return {mime:"image/avif",ext:"avif"};
    if(["heic","heix","hevc","hevx","mif1","msf1"].includes(brand))return {mime:"image/heic",ext:"heic"};
  }
  return null;
}
async function storageDelete(path:string) {
  if(!path)return;
  const rows=await db("arsegramm_uploads","select=bucket_id&object_path=eq."+encodeURIComponent(path)+"&limit=1");
  const bucket=clean(rows?.[0]?.bucket_id,80)||"arsegramm-files";
  await fetch(PROJECT_URL+"/storage/v1/object/"+encodeURIComponent(bucket)+"/"+path.split("/").map(encodeURIComponent).join("/"),{method:"DELETE",headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY}});
  await db("arsegramm_uploads","object_path=eq."+encodeURIComponent(path),"DELETE");
}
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
  const rows = await db("arsegramm_users", "select=user_id,username_lower,username,password_hash,user_data,created_at&username_lower=eq." + encodeURIComponent(lower(username)) + "&limit=1");
  return rows?.[0] || null;
}
async function getUserById(id: string) {
  if (!/^\d{8}$/.test(id)) return null;
  const rows = await db("arsegramm_users", "select=user_id,username_lower,username,user_data,created_at&user_id=eq." + String(Number(id)) + "&limit=1");
  return rows?.[0] || null;
}
function publicProfile(row: any) {
  if (!row) return null;
  const d = row.user_data || {};
  return {
    userId: String(row.user_id || "").padStart(8, "0"), username: row.username,
    avatar: clean(d.avatar, 500), banner: clean(d.banner, 500), profileLayout: d.profileLayout || {},
    description: clean(d.description, 300), fullName:d.banned?"Замороженный Аккаунт":clean(d.fullName||row.username,50), displayName:d.banned?"Замороженный Аккаунт":clean(d.fullName||row.username,50), accountStatus:d.banned?"frozen":"active", role: d.role || "user", premium: d.premium || null,
    verification: d.verification || {}, createdAt: Number(d.createdAt || row.created_at || 0),
  };
}
function publicUser(row: any) {
  if (!row) return null;
  const d = row.user_data || {};
  const { passwordHash: _a, password_hash: _b, avatarStoragePath: _c, bannerStoragePath: _d, ...safe } = d;
  const frozen=!!d.banned;
  return { ...safe, fullName:frozen?"Замороженный Аккаунт":clean(d.fullName||row.username,50), displayName:frozen?"Замороженный Аккаунт":clean(d.fullName||row.username,50), accountStatus:frozen?"frozen":"active", userId: String(row.user_id || "").padStart(8, "0"), username: row.username, usernameLower: row.username_lower, role: d.role || "user", coins: Number(d.coins || 0), settings: d.settings || {} };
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
  const token = (req.headers.get("authorization") || new URL(req.url).searchParams.get("token") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const rows = await db("arsegramm_sessions", "select=token_hash,username_lower,revoked_at&token_hash=eq." + await sha256(token) + "&revoked_at=is.null&limit=1");
  const session = rows?.[0];
  if (!session) return null;
  const user = await getUser(session.username_lower);
  if (!user) return null;
  if(user.user_data?.banned){
    const until=Number(user.user_data?.banUntil)||0;
    if(until>0&&until<=Date.now())await saveUser(user,{banned:false,banReason:"",banUntil:0,unbannedAt:Date.now(),unbannedBy:"system"});
    else return null;
  }
  await db("arsegramm_sessions", "token_hash=eq." + await sha256(token), "PATCH", { last_seen: Date.now() }, "return=minimal");
  return { user, token };
}
function userDefaults(fullName: string) {
  return {
    fullName, avatar: "", banner: "", profileLayout:{avatarPosition:"left",avatarX:50,avatarY:50,bannerX:50,bannerY:50,bannerHeight:170}, description: "", role: "user", coins: 0, settings: {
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
  if (path === "/api/info" && method === "GET") return json({ name: APP_NAME, server: "FUNSERVER", company: "FUN", group: "aeS Russia", version: VERSION });
  if(path==="/api/funserver/health"&&method==="GET"){
    try{
      await db("arsegramm_users","select=username_lower&limit=1");
      const storage=await fetch(PROJECT_URL+"/storage/v1/bucket/FUN",{headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY},cache:"no-store"});
      const storageOk=storage.ok;
      if(!storageOk)return json({server:"FUNSERVER",status:"degraded",database:"online",storage:"offline"},503);
      return json({server:"FUNSERVER",company:"FUN",group:"aeS Russia",status:"online",database:"online",storage:"online",bucket:"FUN",version:VERSION,checkedAt:Date.now()});
    }catch(error){console.error("FUNSERVER_HEALTH_FAILED",String(error));return json({server:"FUNSERVER",status:"offline",database:"unknown",storage:"unknown"},503)}
  }
  if (path.startsWith("/api/profile-media/") && method === "GET") {
    const parts=path.slice("/api/profile-media/".length).split("/"),username=decodeURIComponent(parts[0]||""),kind=parts[1];
    if(!/^[a-zA-Z0-9_]{3,20}$/.test(username)||!["avatar","banner"].includes(kind))return json({error:"Изображение не найдено"},404);
    const target=await getUser(username);
    if(!target)return json({error:"Изображение не найдено"},404);
    let objectPath=String(target.user_data?.[kind+"StoragePath"]||"");
    let mediaRows:any[]=[];
    if(!objectPath.startsWith(lower(username)+"/profile/"+kind+"/")){
      mediaRows=await db("arsegramm_uploads","select=bucket_id,object_path,content_type,byte_size,created_at&owner_username_lower=eq."+encodeURIComponent(lower(username))+"&metadata->>scope=eq.profile&metadata->>kind=eq."+kind+"&order=created_at.desc&limit=1");
      objectPath=String(mediaRows?.[0]?.object_path||"");
    }else{
      mediaRows=await db("arsegramm_uploads","select=bucket_id,object_path,content_type,byte_size,created_at&object_path=eq."+encodeURIComponent(objectPath)+"&limit=1");
    }
    if(!objectPath.startsWith(lower(username)+"/profile/"+kind+"/"))return json({error:"Изображение не найдено"},404);
    let bucket=clean(mediaRows?.[0]?.bucket_id,80)||"arsegramm-files";
    if(bucket!=="FUN"){
      const legacy=await fetch(PROJECT_URL+"/storage/v1/object/"+encodeURIComponent(bucket)+"/"+objectPath.split("/").map(encodeURIComponent).join("/"),{headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY},cache:"no-store"});
      if(legacy.ok){
        const moved=await fetch(PROJECT_URL+"/storage/v1/object/FUN/"+objectPath.split("/").map(encodeURIComponent).join("/"),{method:"POST",headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY,"Content-Type":legacy.headers.get("Content-Type")||"application/octet-stream","x-upsert":"true"},body:new Uint8Array(await legacy.arrayBuffer())});
        if(moved.ok){
          await db("arsegramm_uploads","object_path=eq."+encodeURIComponent(objectPath),"PATCH",{bucket_id:"FUN"},"return=minimal");
          await fetch(PROJECT_URL+"/storage/v1/object/"+encodeURIComponent(bucket)+"/"+objectPath.split("/").map(encodeURIComponent).join("/"),{method:"DELETE",headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY}});
          bucket="FUN";
        }
      }
    }
    const stored=await fetch(PROJECT_URL+"/storage/v1/object/"+encodeURIComponent(bucket)+"/"+objectPath.split("/").map(encodeURIComponent).join("/"),{headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY},cache:"no-store"});
    if(!stored.ok)return json({error:"Изображение недоступно",storageStatus:stored.status},404);
    const headers=new Headers(cors);headers.set("Content-Type",stored.headers.get("Content-Type")||"application/octet-stream");headers.set("Cache-Control","private, no-store, max-age=0, must-revalidate");headers.set("X-Content-Type-Options","nosniff");
    return new Response(stored.body,{status:200,headers});
  }
  if (path.startsWith("/api/public-profiles/") && method === "GET") {
    const id = decodeURIComponent(path.slice("/api/public-profiles/".length));
    if (!/^\d{8}$/.test(id)) return json({ error: "ID профиля должен содержать 8 цифр" }, 400);
    const target = await getUserById(id);
    return target ? json({ profile: publicProfile(target) }) : json({ error: "Профиль не найден" }, 404);
  }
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
    if (key === "ezovsk1y") {
      userData.role = "owner";
      userData.premium = { active: true, forever: true, plan: "owner", since: Date.now() };
      userData.verification = { owner: true };
    }
    userData.avatar = clean(b.avatar, 500);
    userData.description = clean(b.description, 300);
    const hash = await passwordHash(password);
    await db("arsegramm_users", "", "POST", { username_lower: key, username, password_hash: hash, user_data: userData }, "return=minimal");
    const token = await createSession(username, req);
    const created = await getUser(key);
    return json({ user: publicUser(created), token });
  }
  if (path === "/api/login" && method === "POST") {
    const b = await req.json(), username = clean(b.username, 32), user = await getUser(username);
    if (!user || !(await verifyPassword(String(b.password || ""), user.password_hash))) return json({ error: "Неверный username или пароль" }, 401);
    if(user.user_data?.banned){const until=Number(user.user_data?.banUntil)||0;if(until>0&&until<=Date.now())await saveUser(user,{banned:false,banReason:"",banUntil:0,unbannedAt:Date.now(),unbannedBy:"system"});else return json({error:"Замороженный Аккаунт",accountStatus:"frozen",displayName:"Замороженный Аккаунт"},403);}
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

  if(path.startsWith("/api/profile-media/")&&(method==="POST"||method==="DELETE")){
    const kind=path.slice("/api/profile-media/".length);
    if(!["avatar","banner"].includes(kind))return json({error:"Неизвестный тип изображения"},400);
    const oldPath=String(me.user_data?.[kind+"StoragePath"]||"");
    if(method==="DELETE"){
      const oldStoragePath=String(me.user_data?.[kind+"StoragePath"]||"");
      await saveUser(me,{[kind]:"",[kind+"StoragePath"]:""});
      if(oldStoragePath.startsWith(meLower+"/profile/"+kind+"/"))await storageDelete(oldStoragePath);
      return json({ok:true,user:publicUser(me)});
    }
    const bytes=new Uint8Array(await req.arrayBuffer()),limit=kind==="avatar"?8*1024*1024:12*1024*1024;
    if(!bytes.length||bytes.length>limit)return json({error:"Размер изображения превышает допустимый лимит"},413);
    const detected=detectImage(bytes);
    if(!detected)return json({error:"Файл не распознан как поддерживаемое изображение"},415);
    const objectPath=meLower+"/profile/"+kind+"/"+crypto.randomUUID()+"."+detected.ext;
    const stored=await fetch(PROJECT_URL+"/storage/v1/object/FUN/"+objectPath.split("/").map(encodeURIComponent).join("/"),{method:"POST",headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY,"Content-Type":detected.mime,"x-upsert":"true"},body:bytes});
    if(!stored.ok){const detail=(await stored.text()).slice(0,500);console.error("FUN_PROFILE_UPLOAD_FAILED",kind,stored.status,detail);return json({error:"FUN не сохранил изображение",storageStatus:stored.status,detail},502);}
    const uploadId=crypto.randomUUID();
    try{
      await db("arsegramm_uploads","", "POST",{id:uploadId,owner_username_lower:meLower,bucket_id:"FUN",object_path:objectPath,content_type:detected.mime,byte_size:bytes.byteLength,metadata:{scope:"profile",kind}}, "return=minimal");
      await saveUser(me,{[kind]:"/api/profile-media/"+encodeURIComponent(meName)+"/"+kind+"?v="+Date.now(),[kind+"StoragePath"]:objectPath,[kind+"UpdatedAt"]:Date.now()});
    }catch(error){await storageDelete(objectPath);throw error}
    if(oldPath.startsWith(meLower+"/profile/"+kind+"/")&&oldPath!==objectPath)await storageDelete(oldPath);
    return json({ok:true,user:publicUser(me),contentType:detected.mime,size:bytes.byteLength});
  }
  if (path === "/api/chat-media" && method === "POST") {
    const name=clean(url.searchParams.get("name")||"file",180).replace(/[\\/\\\\]/g,"_")||"file";
    const mime=clean(req.headers.get("content-type")||"application/octet-stream",120).toLowerCase();
    const bytes=new Uint8Array(await req.arrayBuffer());
    if(!bytes.length)return json({error:"Файл пустой"},400);
    if(bytes.byteLength>50*1024*1024)return json({error:"Максимальный размер файла — 50 МБ"},413);
    if(/^(text\/html|application\/x-httpd-php|image\/svg\+xml|application\/x-msdownload)/i.test(mime))return json({error:"Этот тип файла не поддерживается"},415);
    const objectPath=meLower+"/chat/"+crypto.randomUUID()+"-"+name.replace(/[^a-zA-Z0-9._ -]/g,"_");
    const stored=await fetch(PROJECT_URL+"/storage/v1/object/FUN/"+objectPath.split("/").map(encodeURIComponent).join("/"),{method:"POST",headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY,"Content-Type":mime,"x-upsert":"false"},body:bytes});
    if(!stored.ok)return json({error:"Не удалось сохранить файл в хранилище"},502);
    const uploadId="f_"+crypto.randomUUID();
    try{await db("arsegramm_uploads","", "POST",{id:uploadId,owner_username_lower:meLower,bucket_id:"FUN",object_path:objectPath,content_type:mime,byte_size:bytes.byteLength,metadata:{name,scope:"chat-pending"},created_at:Date.now()},"return=minimal")}
    catch(error){await storageDelete(objectPath);throw error}
    return json({ok:true,uploadId,name,mime,size:bytes.byteLength});
  }
  if (path.startsWith("/api/files/") && method === "GET") {
    const id=decodeURIComponent(path.slice("/api/files/".length));
    const uploads=await db("arsegramm_uploads","select=id,owner_username_lower,bucket_id,object_path,content_type,byte_size,metadata&id=eq."+encodeURIComponent(id)+"&limit=1");
    const file=uploads?.[0];
    if(!file) return json({error:"Файл не найден"},404);
    const messageId=clean(file.metadata?.messageId,80);
    const rows=messageId?await db("arsegramm_messages","select=from_username_lower,to_username_lower&id=eq."+encodeURIComponent(messageId)+"&limit=1"):[];
    const message=rows?.[0];
    if(file.owner_username_lower!==meLower && (!message || (message.from_username_lower!==meLower && message.to_username_lower!==meLower))) return json({error:"Нет доступа к файлу"},403);
    const stored=await fetch(PROJECT_URL+"/storage/v1/object/"+encodeURIComponent(file.bucket_id)+"/"+file.object_path,{headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY}});
    if(!stored.ok) return json({error:"Не удалось получить файл из Arsegramm Cloud"},502);
    const headers=new Headers(cors);
    headers.set("Content-Type",file.content_type||"application/octet-stream");
    headers.set("Content-Length",String(file.byte_size||""));
    headers.set("Content-Disposition","inline; filename*=UTF-8''"+encodeURIComponent(clean(file.metadata?.name,"180")||"file"));
    headers.set("Cache-Control","private, max-age=60");
    return new Response(stored.body,{status:200,headers});
  }

  if (path === "/api/profile" && method === "PATCH") {
    const b = await req.json(), patch: Record<string, unknown> = {};
    if (typeof b.fullName === "string") patch.fullName = clean(b.fullName, 50);
    if (typeof b.description === "string") patch.description = clean(b.description, 300);
    if (typeof b.profileLayout === "object" && b.profileLayout) {
      const p=b.profileLayout,clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,Number(v)||min));
      patch.profileLayout={avatarPosition:["left","center","right"].includes(p.avatarPosition)?p.avatarPosition:"left",avatarX:clamp(p.avatarX,0,100),avatarY:clamp(p.avatarY,0,100),bannerX:clamp(p.bannerX,0,100),bannerY:clamp(p.bannerY,0,100),bannerHeight:clamp(p.bannerHeight,100,260)};
    }
    if (typeof b.avatar === "string" && !b.avatar.startsWith("data:")) patch.avatar = clean(b.avatar, 500);
    await saveUser(me, patch);
    return json({ user: publicUser(me) });
  }
  if (path === "/api/settings" && (method === "PATCH" || method === "GET")) {
    if (method === "GET") return json({ settings: me.user_data?.settings || {} });
    const b = await req.json(), settings = { ...(me.user_data?.settings || {}), ...b };
    await saveUser(me, { settings });
    return json({ settings, user: publicUser(me) });
  }

  if (path === "/api/channels" && method === "GET") {
    const q=clean(url.searchParams.get("q")||"",80).toLowerCase();
    const memberships=await db("arsegramm_channel_members","select=channel_id,member_role,joined_at&username_lower=eq."+encodeURIComponent(meLower)+"&order=joined_at.desc&limit=200");
    const joinedIds=(memberships||[]).map((x:any)=>x.channel_id), roles=new Map((memberships||[]).map((x:any)=>[x.channel_id,x.member_role]));
    let rows:any[]=[];
    if(q.length>=2) rows=await db("arsegramm_channels","select=id,title,slug,owner_username_lower,description,is_public,invite_code,created_at&is_public=eq.true&order=created_at.desc&limit=100");
    else if(joinedIds.length) rows=await db("arsegramm_channels","select=id,title,slug,owner_username_lower,description,is_public,invite_code,created_at&id=in.("+joinedIds.map(encodeURIComponent).join(",")+")&order=created_at.desc&limit=200");
    return json({channels:(rows||[]).filter((c:any)=>!q||String(c.title).toLowerCase().includes(q)||String(c.slug).toLowerCase().includes(q)).map((c:any)=>({id:c.id,title:c.title,slug:c.slug,description:c.description,isPublic:c.is_public,owner:c.owner_username_lower,createdAt:c.created_at,subscribed:joinedIds.includes(c.id),memberRole:roles.get(c.id)||"",inviteUrl:"https://aeS-russia.github.io/arsegramm/?invite="+encodeURIComponent(c.invite_code)}))});
  }
  if (path === "/api/channels" && method === "POST") {
    const b=await req.json(),action=clean(b.action,20);
    if(action==="create"){
      const title=clean(b.title,60),description=clean(b.description,300);
      if(title.length<2)return json({error:"Название канала должно содержать минимум 2 символа"},400);
      const id=crypto.randomUUID(),baseSlug=lower(title).replace(/[^a-z0-9_]+/g,"_").replace(/^_+|_+$/g,"").slice(0,32)||"channel",slug=baseSlug+"_"+id.slice(0,5),inviteCode=randomToken().slice(0,18),now=Date.now(),isPublic=b.isPublic!==false;
      await db("arsegramm_channels","", "POST",{id,title,slug,owner_username_lower:meLower,description,is_public:isPublic,invite_code:inviteCode,created_at:now},"return=minimal");
      await db("arsegramm_channel_members","", "POST",{channel_id:id,username_lower:meLower,member_role:"owner",joined_at:now},"return=minimal");
      return json({ok:true,channel:{id,title,slug,description,isPublic,owner:meLower,subscribed:true,memberRole:"owner",inviteUrl:"https://aeS-russia.github.io/arsegramm/?invite="+encodeURIComponent(inviteCode)}});
    }
    if(action==="update"){
      const id=clean(b.id,80),rows=await db("arsegramm_channels","select=id,owner_username_lower&id=eq."+encodeURIComponent(id)+"&limit=1"),channel=rows?.[0];
      if(!channel)return json({error:"Канал не найден"},404);
      if(channel.owner_username_lower!==meLower)return json({error:"Настраивать канал может только создатель"},403);
      const patch:any={};
      if(typeof b.isPublic==="boolean")patch.is_public=b.isPublic;
      if(typeof b.discussionEnabled==="boolean")patch.discussion_enabled=b.discussionEnabled;
      if(b.title!==undefined){const title=clean(b.title,60);if(title.length<2)return json({error:"Название слишком короткое"},400);patch.title=title;}
      if(b.description!==undefined)patch.description=clean(b.description,300);
      await db("arsegramm_channels","id=eq."+encodeURIComponent(id),"PATCH",patch,"return=minimal");
      return json({ok:true});
    }
    if(action==="join"||action==="leave"){
      const id=clean(b.id,80),rows=await db("arsegramm_channels","select=id,is_public,invite_code&id=eq."+encodeURIComponent(id)+"&limit=1"),channel=rows?.[0];
      if(!channel)return json({error:"Канал не найден"},404);
      if(action==="leave"){await db("arsegramm_channel_members","channel_id=eq."+encodeURIComponent(id)+"&username_lower=eq."+encodeURIComponent(meLower),"DELETE");return json({ok:true,subscribed:false})}
      if(!channel.is_public&&clean(b.inviteCode,80)!==channel.invite_code)return json({error:"Для вступления нужна пригласительная ссылка"},403);
      await db("arsegramm_channel_members","", "POST",{channel_id:id,username_lower:meLower,member_role:"subscriber",joined_at:Date.now()},"resolution=ignore-duplicates,return=minimal");
      return json({ok:true,subscribed:true});
    }
    return json({error:"Неизвестное действие"},400);
  }
  if(path.startsWith("/api/channel-invites/")&&method==="POST"){
    const code=clean(decodeURIComponent(path.slice("/api/channel-invites/".length)),80);
    const found=await db("arsegramm_channels","select=id,title,slug,description,is_public,invite_code,owner_username_lower&invite_code=eq."+encodeURIComponent(code)+"&limit=1"),channel=found?.[0];
    if(!channel)return json({error:"Пригласительная ссылка недействительна"},404);
    await db("arsegramm_channel_members","", "POST",{channel_id:channel.id,username_lower:meLower,member_role:"subscriber",joined_at:Date.now()},"resolution=ignore-duplicates,return=minimal");
    return json({ok:true,channel:{id:channel.id,title:channel.title,slug:channel.slug,description:channel.description,isPublic:channel.is_public,owner:channel.owner_username_lower,subscribed:true,memberRole:meLower===channel.owner_username_lower?"owner":"subscriber"}});
  }
  if(path.startsWith("/api/channels/")&&path.endsWith("/posts")){
    const id=decodeURIComponent(path.slice("/api/channels/".length,-"/posts".length));
    const found=await db("arsegramm_channels","select=id,title,slug,owner_username_lower,description,is_public,discussion_enabled,invite_code&id=eq."+encodeURIComponent(id)+"&limit=1"),channel=found?.[0];
    if(!channel)return json({error:"Канал не найден"},404);
    const memberships=await db("arsegramm_channel_members","select=member_role,permissions&channel_id=eq."+encodeURIComponent(id)+"&username_lower=eq."+encodeURIComponent(meLower)+"&limit=1"),membership=memberships?.[0];
    if(!membership)return json({error:"Сначала подпишитесь на канал"},403);
    if(method==="GET"){
      const rows=await db("arsegramm_channel_posts","select=id,payload,created_at&channel_id=eq."+encodeURIComponent(id)+"&order=created_at.asc&limit=300");
      return json({channel:{id:channel.id,title:channel.title,slug:channel.slug,description:channel.description,isPublic:channel.is_public,discussionEnabled:channel.discussion_enabled!==false,owner:channel.owner_username_lower,memberRole:membership.member_role,inviteUrl:"https://aeS-russia.github.io/arsegramm/?invite="+encodeURIComponent(channel.invite_code)},posts:(rows||[]).map((x:any)=>x.payload)});
    }
    if(method==="POST"){
      if(!["owner","admin","editor"].includes(membership.member_role))return json({error:"Публиковать сообщения могут только владелец и редакторы"},403);
      const b=await req.json(),content=clean(b.content,4000);if(!content)return json({error:"Пост не может быть пустым"},400);
      const post={id:crypto.randomUUID(),channelId:id,from:meName,fromName:me.user_data?.fullName||meName,content,time:Date.now(),type:"text"};
      await db("arsegramm_channel_posts","", "POST",{id:post.id,channel_id:id,sender_username_lower:meLower,payload:post,created_at:post.time},"return=minimal");
      return json({ok:true,post});
    }
  }

  if (path === "/api/users" && method === "GET") {
    const q = lower(url.searchParams.get("q") || "");
    if (q.length < 3) return json({ users: [], searchRequired: true, message: "Введите минимум 3 символа для поиска" });
    const rows = await db("arsegramm_users", "select=user_id,username,username_lower,user_data,created_at&order=created_at.asc&limit=500");
    const matches = (rows || []).filter((r: any) => r.username_lower !== meLower && (r.username_lower.includes(q) || String(r.user_data?.fullName || "").toLowerCase().includes(q)));
    return json({ users: matches.slice(0, 8).map(publicUser), hasMore: matches.length > 8 });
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

  if (path === "/api/contacts" && method === "GET") {
    const rows = await db("arsegramm_contacts", "select=contact_username_lower&owner_username_lower=eq." + encodeURIComponent(meLower) + "&order=created_at.asc");
    const keys = (rows || []).map((r: any) => r.contact_username_lower);
    const contacts = [];
    for (const key of keys) { const u = await getUser(key); if (u) contacts.push(publicUser(u)); }
    return json({ contacts, usernames: keys });
  }
  if (path === "/api/contacts" && method === "POST") {
    const b = await req.json(), target = await getUser(clean(b.username, 32));
    if (!target) return json({ error: "Пользователь не найден" }, 404);
    if (target.username_lower === meLower) return json({ error: "Нельзя добавить себя в контакты" }, 400);
    if (b.action === "remove") {
      await db("arsegramm_contacts", "owner_username_lower=eq." + encodeURIComponent(meLower) + "&contact_username_lower=eq." + encodeURIComponent(target.username_lower), "DELETE");
    } else {
      await db("arsegramm_contacts", "", "POST", { owner_username_lower: meLower, contact_username_lower: target.username_lower }, "resolution=ignore-duplicates,return=minimal");
    }
    const rows = await db("arsegramm_contacts", "select=contact_username_lower&owner_username_lower=eq." + encodeURIComponent(meLower) + "&order=created_at.asc");
    return json({ ok: true, usernames: (rows || []).map((x: any) => x.contact_username_lower), contact: publicUser(target) });
  }
  if (path.startsWith("/api/contacts/") && method === "DELETE") {
    const key = lower(decodeURIComponent(path.slice("/api/contacts/".length)));
    await db("arsegramm_contacts", "owner_username_lower=eq." + encodeURIComponent(meLower) + "&contact_username_lower=eq." + encodeURIComponent(key), "DELETE");
    return json({ ok: true });
  }
  if (path === "/api/block" && method === "GET") {
    const rows = await db("arsegramm_blocks", "select=blocked_username_lower&owner_username_lower=eq." + encodeURIComponent(meLower) + "&order=created_at.asc");
    const keys = (rows || []).map((x: any) => x.blocked_username_lower), blocked = [];
    for (const key of keys) { const u = await getUser(key); if (u) blocked.push(publicUser(u)); }
    return json({ blocked, usernames: keys });
  }
  if (path === "/api/block" && method === "POST") {
    const b = await req.json(), target = await getUser(clean(b.username, 32));
    if (!target) return json({ error: "Пользователь не найден" }, 404);
    if (target.username_lower === meLower) return json({ error: "Нельзя заблокировать себя" }, 400);
    if (b.action === "unblock") {
      await db("arsegramm_blocks", "owner_username_lower=eq." + encodeURIComponent(meLower) + "&blocked_username_lower=eq." + encodeURIComponent(target.username_lower), "DELETE");
    } else {
      await db("arsegramm_blocks", "", "POST", { owner_username_lower: meLower, blocked_username_lower: target.username_lower }, "resolution=ignore-duplicates,return=minimal");
      await db("arsegramm_contacts", "owner_username_lower=eq." + encodeURIComponent(meLower) + "&contact_username_lower=eq." + encodeURIComponent(target.username_lower), "DELETE");
    }
    const rows = await db("arsegramm_blocks", "select=blocked_username_lower&owner_username_lower=eq." + encodeURIComponent(meLower));
    return json({ ok: true, action: b.action === "unblock" ? "unblock" : "block", usernames: (rows || []).map((x: any) => x.blocked_username_lower) });
  }
  if (path === "/api/premium/plans" && method === "GET") {
    const plans = [{id:"month",label:"1 месяц",days:30,price:3000},{id:"half",label:"6 месяцев",days:183,price:10000},{id:"year",label:"1 год",days:365,price:20000},{id:"two_years",label:"2 года",days:730,price:35000},{id:"forever",label:"Навсегда",days:0,price:50000,forever:true}];
    return json({ plans, premium: me.user_data?.premium || null, owner: "ezovsk1y", ownerPerks: { premiumForever: true } });
  }
  if (path === "/api/premium/buy" && method === "POST") {
    const b = await req.json(), plans: any = { month:{label:"1 месяц",days:30,price:3000},half:{label:"6 месяцев",days:183,price:10000},year:{label:"1 год",days:365,price:20000},two_years:{label:"2 года",days:730,price:35000},forever:{label:"Навсегда",days:0,price:50000,forever:true} };
    const plan = plans[String(b.plan || "")];
    if (!plan) return json({ error: "Неизвестный тариф Arse Premium" }, 400);
    if (me.username_lower === "ezovsk1y" || me.user_data?.premium?.forever) return json({ error: "У вас Arse Premium навсегда — продление не требуется" }, 409);
    const balance = Number(me.user_data?.coins || 0);
    if (balance < plan.price) return json({ error: "Недостаточно ArseCoin", balance, price: plan.price }, 400);
    const now = Date.now(), current = Number(me.user_data?.premium?.until || 0);
    const premium = { active: true, forever: !!plan.forever, plan: String(b.plan), since: now, until: plan.forever ? 0 : Math.max(now,current) + plan.days*86400000 };
    await saveUser(me, { coins: balance-plan.price, premium });
    await db("arsegramm_coin_transactions", "", "POST", { id:"p_"+crypto.randomUUID(), from_username_lower:meLower, to_username_lower:"system", amount:plan.price, delta:-plan.price, tx_type:"premium", note:"Arse Premium · "+plan.label, payload:{plan:b.plan}, created_at:now }, "return=minimal");
    return json({ ok:true, plan, coins:balance-plan.price, premium, user:publicUser(me) });
  }
  if (path === "/api/transfer" && method === "POST") {
    const b = await req.json(), target = await getUser(clean(b.to, 32)), amount = Number(b.amount), note = clean(b.note, 140);
    if (!Number.isInteger(amount) || amount < 1 || amount > 1000000) return json({ error:"Сумма перевода должна быть целым числом от 1 до 1 000 000 AC" },400);
    if (!target) return json({ error:"Получатель не найден" },404);
    if (target.username_lower === meLower) return json({ error:"Нельзя перевести ArseCoin самому себе" },400);
    const ref = "t_"+crypto.randomUUID();
    const result = await db("rpc/arsegramm_transfer_coins","", "POST", { p_from_username:meLower, p_to_username:target.username_lower, p_amount:amount, p_note:note, p_tx_id:ref });
    const data = Array.isArray(result) ? result[0] : result;
    return json({ ok:true, coins:data?.fromCoins, to:target.username, toName:target.user_data?.fullName || target.username, amount, note, ref });
  }
  if (path === "/api/reports" && method === "POST") {
    const b = await req.json(), reason = clean(b.reason,500), target = await getUser(clean(b.targetUsername,32));
    if (reason.length < 3 || !target) return json({ error:"Укажите пользователя и причину жалобы (минимум 3 символа)" },400);
    const id = "r_"+crypto.randomUUID(), now = Date.now();
    const payload = { id, reporter:me.username, reporterName:me.user_data?.fullName || me.username, targetUsername:target.username, messageId:clean(b.messageId,80), reason, status:"open", resolution:"", createdAt:now, resolvedBy:"" };
    await db("arsegramm_reports","", "POST", { id, reporter_username_lower:meLower, target_username_lower:target.username_lower, payload, status:"open", created_at:now, updated_at:now }, "return=minimal");
    return json({ ok:true, id });
  }
  if (path === "/api/admin/stats" && method === "GET") {
    if (!["owner","admin"].includes(me.user_data?.role)) return json({ error:"Доступно только администраторам" },403);
    const [users,messages,reports] = await Promise.all([
      db("arsegramm_users","select=user_id,user_data&limit=10000"),
      db("arsegramm_messages","select=id&limit=10000"),
      db("arsegramm_reports","select=id,status&limit=10000")
    ]);
    const byRole:any = {user:0,moderator:0,admin:0,owner:0}; let totalCoins=0;
    for (const u of users || []) { const role=u.user_data?.role || "user"; byRole[role]=(byRole[role]||0)+1; totalCoins+=Number(u.user_data?.coins||0); }
    return json({ users:(users||[]).length, online:0, banned:(users||[]).filter((u:any)=>u.user_data?.banned).length, byRole, coinsInCirculation:totalCoins, messages:(messages||[]).length, reportsOpen:(reports||[]).filter((x:any)=>x.status==="open").length, reportsTotal:(reports||[]).length, version:VERSION, owner:"ezovsk1y" });
  }
  if(path.startsWith("/api/admin/users/")&&method==="PATCH"){
    if(!["owner","admin"].includes(me.user_data?.role))return json({error:"Доступно только администраторам"},403);
    const username=decodeURIComponent(path.slice("/api/admin/users/".length)).split("/")[0],target=await getUser(username);
    if(!target)return json({error:"Пользователь не найден"},404);
    const targetKey=lower(target.username);
    if(targetKey==="ezovsk1y"||target.user_data?.role==="owner")return json({error:"Аккаунт владельца защищён"},403);
    const b=await req.json(),patch:Record<string,unknown>={};
    if(typeof b.banned==="boolean"){
      if(b.banned){
        const days=Math.max(0,Math.min(365,Number(b.banDays)||0));
        patch.banned=true;patch.banReason=clean(b.banReason,200)||"Нарушение правил";
        patch.banUntil=days?Date.now()+days*86400000:0;patch.bannedAt=Date.now();patch.bannedBy=me.username;
      }else{
        patch.banned=false;patch.banReason="";patch.banUntil=0;patch.unbannedAt=Date.now();patch.unbannedBy=me.username;
      }
    }
    if(typeof b.role==="string"){
      const role=clean(b.role,20);
      if(!["user","moderator","admin"].includes(role))return json({error:"Недопустимая роль"},400);
      if(me.user_data?.role!=="owner"&&role==="admin")return json({error:"Только владелец может назначать администраторов"},403);
      patch.role=role;
    }
    if(!Object.keys(patch).length)return json({error:"Нет поддерживаемых изменений"},400);
    await saveUser(target,patch);
    await db("arsegramm_audit","","POST",{id:crypto.randomUUID(),created_at:Date.now(),actor_username_lower:meLower,action:b.banned===true?"ban":b.banned===false?"unban":"role_change",target:targetKey,details:patch},"return=minimal");
    return json({ok:true,user:publicUser(target)});
  }
  if (path === "/api/admin/users" && method === "GET") {
    if (!["owner","admin"].includes(me.user_data?.role)) return json({ error:"Доступно только администраторам" },403);
    const q=lower(url.searchParams.get("q")||"");
    const rows=await db("arsegramm_users","select=user_id,username,username_lower,user_data,created_at&order=created_at.asc&limit=300");
    return json({ users:(rows||[]).filter((u:any)=>!q||u.username_lower.includes(q)||String(u.user_data?.fullName||"").toLowerCase().includes(q)).map((u:any)=>({ ...publicUser(u), premium:u.user_data?.premium||null, banned:!!u.user_data?.banned, banReason:u.user_data?.banReason||"", createdAt:u.user_data?.createdAt||u.created_at, ownerLocked:u.username_lower==="ezovsk1y" })), canCreateUsers:me.user_data?.role==="owner" });
  }
  if (path === "/api/admin/audit" && method === "GET") {
    if (!["owner","admin"].includes(me.user_data?.role)) return json({ error:"Доступно только администраторам" },403);
    const limit=Math.max(1,Math.min(500,Number(url.searchParams.get("limit"))||200));
    const rows=await db("arsegramm_audit","select=*&order=created_at.desc&limit="+limit);
    return json({ entries:(rows||[]).map((x:any)=>({id:x.id,time:x.created_at,actor:x.actor_username_lower,action:x.action,target:x.target,details:JSON.stringify(x.details||{})})) });
  }
  if (path === "/api/admin/reports" && method === "GET") {
    if (!["owner","admin","moderator"].includes(me.user_data?.role)) return json({ error:"Доступно только администрации" },403);
    const status=clean(url.searchParams.get("status"),20);
    const rows=await db("arsegramm_reports","select=*&"+(status?"status=eq."+encodeURIComponent(status)+"&":"")+"order=created_at.desc&limit=300");
    return json({ reports:(rows||[]).map((x:any)=>x.payload) });
  }
  if (path.startsWith("/api/admin/reports/") && method === "PATCH") {
    if (!["owner","admin","moderator"].includes(me.user_data?.role)) return json({ error:"Доступно только администрации" },403);
    const id=decodeURIComponent(path.slice("/api/admin/reports/".length)), b=await req.json();
    if (!["open","resolved","dismissed"].includes(b.status)) return json({ error:"Некорректный статус" },400);
    const rows=await db("arsegramm_reports","select=payload&id=eq."+encodeURIComponent(id)+"&limit=1");
    if (!rows?.[0]) return json({ error:"Жалоба не найдена" },404);
    const payload={...rows[0].payload,status:b.status,resolution:clean(b.resolution,300),resolvedBy:b.status==="open"?"":me.username,resolvedAt:b.status==="open"?0:Date.now()};
    await db("arsegramm_reports","id=eq."+encodeURIComponent(id),"PATCH",{payload,status:b.status,updated_at:Date.now()},"return=minimal");
    return json({ok:true,report:payload});
  }


  if (path === "/api/sessions" && method === "GET") {
    const rows = await db("arsegramm_sessions","select=token_hash,created_at,last_seen,ip,user_agent&username_lower=eq."+encodeURIComponent(meLower)+"&revoked_at=is.null&order=last_seen.desc&limit=100");
    const currentHash = await sha256(session.token);
    return json({ sessions:(rows||[]).map((x:any)=>({id:x.token_hash,current:x.token_hash===currentHash,createdAt:x.created_at,lastSeen:x.last_seen,ip:x.ip||"",userAgent:x.user_agent||""})) });
  }
  if (path === "/api/sessions/revoke-others" && method === "POST") {
    const currentHash = await sha256(session.token), now=Date.now();
    const rows=await db("arsegramm_sessions","select=token_hash&username_lower=eq."+encodeURIComponent(meLower)+"&revoked_at=is.null&token_hash=neq."+currentHash);
    await db("arsegramm_sessions","username_lower=eq."+encodeURIComponent(meLower)+"&revoked_at=is.null&token_hash=neq."+currentHash,"PATCH",{revoked_at:now},"return=minimal");
    return json({ok:true,revoked:(rows||[]).length});
  }
  if (path.startsWith("/api/sessions/") && method === "DELETE") {
    const id=decodeURIComponent(path.slice("/api/sessions/".length));
    const rows=await db("arsegramm_sessions","select=token_hash&token_hash=eq."+encodeURIComponent(id)+"&username_lower=eq."+encodeURIComponent(meLower)+"&revoked_at=is.null&limit=1");
    if (!rows?.length) return json({error:"Сессия не найдена"},404);
    await db("arsegramm_sessions","token_hash=eq."+encodeURIComponent(id),"PATCH",{revoked_at:Date.now()},"return=minimal");
    return json({ok:true});
  }
  if (path.startsWith("/api/messages/") && path.endsWith("/pin") && method === "POST") {
    const id=decodeURIComponent(path.slice("/api/messages/".length,-4));
    const rows=await db("arsegramm_messages","select=id,payload&id=eq."+encodeURIComponent(id)+"&limit=1");
    const msg=rows?.[0]?.payload;
    if (!msg || (lower(msg.from)!==meLower && lower(msg.to)!==meLower)) return json({error:"Сообщение не найдено"},404);
    const pins=Array.isArray(me.user_data?.pinnedMessages)?me.user_data.pinnedMessages.slice():[];
    const at=pins.indexOf(id); let pinned;
    if(at>=0){pins.splice(at,1);pinned=false;}else{pins.push(id);while(pins.length>100)pins.shift();pinned=true;}
    await saveUser(me,{pinnedMessages:pins});
    return json({ok:true,pinned,pinnedMessages:pins});
  }
  if (path === "/api/admin/config" && (method === "GET" || method === "PATCH")) {
    if (!["owner","admin"].includes(me.user_data?.role)) return json({error:"Доступно только администраторам"},403);
    const rows=await db("arsegramm_state","select=state_value&state_key=eq.config&limit=1");
    const current=rows?.[0]?.state_value||{maxMessageLength:4000,maxFileSize:50*1024*1024,maxUploadMb:50};
    if(method==="GET") return json({config:current});
    const b=await req.json(), next={...current};
    if(b.maxMessageLength!==undefined){const n=Number(b.maxMessageLength);if(!Number.isInteger(n)||n<100||n>20000)return json({error:"Длина сообщения: 100–20000 символов"},400);next.maxMessageLength=n;}
    if(b.maxFileSize!==undefined){const n=Number(b.maxFileSize);if(!Number.isInteger(n)||n<1024||n>200*1024*1024)return json({error:"Размер файла: от 1 КБ до 200 МБ"},400);next.maxFileSize=n;next.maxUploadMb=Math.floor(n/1048576);}
    await db("arsegramm_state","state_key=eq.config","DELETE");
    await db("arsegramm_state","","POST",{state_key:"config",state_value:next,updated_at:Date.now()},"return=minimal");
    return json({ok:true,config:next});
  }

  if (path === "/api/gifts" && method === "GET") {
    const rows=await db("arsegramm_gift_catalog","select=gift_id,gift_data&enabled=eq.true&order=updated_at.asc");
    return json({gifts:(rows||[]).map((r:any)=>({...r.gift_data,id:r.gift_id})),rarities:{common:"Обычный",rare:"Редкий",epic:"Эпический",legendary:"Легендарный"}});
  }
  if (path === "/api/gifts/send" && method === "POST") {
    const b=await req.json(),to=clean(b.to,20).replace(/^@/,""),giftId=clean(b.giftId,40),congrats=clean(b.congrats,200),requestId=clean(b.id,80);
    if(!/^[a-zA-Z0-9_]{3,20}$/.test(to))return json({error:"Укажите корректный username получателя"},400);
    if(lower(to)===meLower)return json({error:"Нельзя отправить подарок самому себе"},400);
    const target=await getUser(to);if(!target)return json({error:"Получатель не найден"},404);
    const catalog=await db("arsegramm_gift_catalog","select=gift_id,gift_data&gift_id=eq."+encodeURIComponent(giftId)+"&enabled=eq.true&limit=1");
    const gift=catalog?.[0]?.gift_data;if(!gift)return json({error:"Подарок больше недоступен"},404);
    const price=Math.max(0,Math.floor(Number(gift.price)||0)),coins=Math.max(0,Math.floor(Number(me.user_data?.coins)||0));
    if(coins<price)return json({error:"Недостаточно ArseCoin"},400);
    const now=Date.now(),id=requestId||crypto.randomUUID(),snapshot={...gift,id:giftId,serial:0,converted:false};
    const giftRow={id,owner_username_lower:lower(target.username),sender_username_lower:meLower,gift_id:giftId,gift_data:{...snapshot,from:me.username,to:target.username,congrats},status:"active",created_at:now};
    await db("arsegramm_user_gifts","","POST",giftRow,"return=minimal");
    await saveUser(me,{coins:coins-price});
    await db("arsegramm_coin_transactions","","POST",{id:"gift_"+id,from_username_lower:meLower,to_username_lower:lower(target.username),amount:price,delta:-price,tx_type:"gift",note:"Подарок: "+clean(gift.name,80),payload:{giftId,id},created_at:now},"return=minimal");
    const msg={id:"giftmsg_"+id,type:"gift",from:me.username,fromName:me.user_data?.fullName||me.username,to:target.username,content:"",gift:{...snapshot,from:me.username,to:target.username,congrats},congrats,time:now,delivered:false,read:false};
    await db("arsegramm_messages","","POST",{id:msg.id,from_username:me.username,from_username_lower:meLower,to_username:target.username,to_username_lower:lower(target.username),payload:msg,created_at:now},"return=minimal");
    return json({ok:true,coins:coins-price,to:target.username,gift:snapshot,message:msg});
  }
  if (path === "/api/gifts/convert" && method === "POST") {
    const b=await req.json(),rawId=clean(b.messageId||b.id,100),id=rawId.startsWith("giftmsg_")?rawId.slice(8):rawId;
    if(!id)return json({error:"Подарок не указан"},400);
    const rows=await db("arsegramm_user_gifts","select=id,owner_username_lower,gift_data,status&id=eq."+encodeURIComponent(id)+"&owner_username_lower=eq."+encodeURIComponent(meLower)+"&limit=1");
    const row=rows?.[0];if(!row)return json({error:"Подарок не найден"},404);
    if(row.status!=="active"||row.gift_data?.converted)return json({error:"Этот подарок уже использован"},409);
    const gift=row.gift_data||{},value=Math.max(1,Math.floor(Number(gift.convertValue)||Math.floor((Number(gift.price)||0)*0.7)));
    const now=Date.now(),coins=Math.max(0,Math.floor(Number(me.user_data?.coins)||0))+value;
    const updated={...gift,converted:true,convertedValue:value,convertedAt:now};
    await db("arsegramm_user_gifts","id=eq."+encodeURIComponent(id)+"&owner_username_lower=eq."+encodeURIComponent(meLower),"PATCH",{gift_data:updated,status:"converted"},"return=minimal");
    await saveUser(me,{coins});
    await db("arsegramm_coin_transactions","","POST",{id:"gift_convert_"+id,from_username_lower:"system",to_username_lower:meLower,amount:value,delta:value,tx_type:"gift_convert",note:"Обмен подарка: "+clean(gift.name,80),payload:{giftId:row.gift_id,giftRecordId:id},created_at:now},"return=minimal");
    return json({ok:true,value,coins,gift:updated});
  }
  if (path === "/api/wallet" && method === "GET") {
    const rows = await db("arsegramm_coin_transactions","select=id,from_username_lower,to_username_lower,amount,delta,tx_type,note,created_at&or=(from_username_lower.eq."+encodeURIComponent(meLower)+",to_username_lower.eq."+encodeURIComponent(meLower)+")&order=created_at.desc&limit=200");
    const owned=await db("arsegramm_user_gifts","select=id,sender_username_lower,gift_id,gift_data,status,created_at&owner_username_lower=eq."+encodeURIComponent(meLower)+"&order=created_at.desc&limit=100");
    const sent=await db("arsegramm_user_gifts","select=id,owner_username_lower,gift_id,gift_data,status,created_at&sender_username_lower=eq."+encodeURIComponent(meLower)+"&order=created_at.desc&limit=100");
    const shape=(x:any)=>({id:x.id,gift:x.gift_data,congrats:x.gift_data?.congrats||"",from:x.sender_username_lower,to:x.owner_username_lower,time:x.created_at,status:x.status});
    return json({coins:Number(me.user_data?.coins||0),lastBonusAt:Number(me.user_data?.lastBonusAt||0),history:(rows||[]).map((x:any)=>({id:x.id,from:x.from_username_lower,to:x.to_username_lower,amount:x.amount,delta:x.delta,type:x.tx_type,note:x.note,time:x.created_at})),giftsReceived:(owned||[]).map(shape),giftsSent:(sent||[]).map(shape)});
  }
  if (path === "/api/bonus" && method === "POST") {
    const last = Number(me.user_data?.lastBonusAt || 0), now = Date.now();
    if (now - last < 86400000) return json({ error: "Бонус ещё не доступен" }, 429);
    const coins = Number(me.user_data?.coins || 0) + 50;
    await saveUser(me, { coins, lastBonusAt: now });
    await db("arsegramm_coin_transactions","", "POST", {id:"b_"+crypto.randomUUID(),from_username_lower:"system",to_username_lower:meLower,amount:50,delta:50,tx_type:"bonus",note:"Ежедневный бонус",payload:{},created_at:now},"return=minimal");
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
  let user: any = null, lastPoll = Date.now() - 30000, lastCallPoll = Date.now() - 30000, poll: number | null = null, closed = false;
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
            const callRows = await db("arsegramm_call_signals", "select=id,from_username_lower,payload,created_at&to_username_lower=eq." + encodeURIComponent(lower(user.username)) + "&created_at=gte." + lastCallPoll + "&order=created_at.asc&limit=30");
            for (const row of callRows || []) {
              send({ type: "call_signal", from: row.from_username_lower, payload: row.payload });
              lastCallPoll = Math.max(lastCallPoll, Number(row.created_at || 0) + 1);
              await db("arsegramm_call_signals", "id=eq." + encodeURIComponent(row.id), "DELETE");
            }
          } catch (e) { console.error("poll", e); }
        }, 1200);
        return;
      }
      if (data.type === "ping") { send({ type: "pong" }); return; }
      if (data.type === "call_signal") {
        const to = clean(data.to, 20).replace(/^@/, "");
        if (!/^[a-zA-Z0-9_]{3,20}$/.test(to) || lower(to) === lower(user.username)) return;
        const target = await getUser(to);
        if (!target) { send({ type: "error", error: "Пользователь для звонка не найден" }); return; }
        const payload = data.payload && typeof data.payload === "object" ? data.payload : {};
        if (JSON.stringify(payload).length > 50000) { send({ type: "error", error: "Сигнал звонка слишком большой" }); return; }
        await db("arsegramm_call_signals", "", "POST", { id: "cs_" + crypto.randomUUID(), from_username_lower: lower(user.username), to_username_lower: lower(target.username), payload, created_at: Date.now() }, "return=minimal");
        return;
      }

      if (data.type === "file") {
        const to=clean(data.to,32), targetName=to.toLowerCase()==="favorites"?user.username:to;
        const target=await getUser(targetName);
        if(!target){send({type:"error",error:"Получатель не найден",id:data.id});return;}
        const id=clean(data.id,80)||crypto.randomUUID(), now=Date.now();
        let file:any=null, name="", mime="", size=0, fid="";
        if(data.uploadId){
          fid=clean(data.uploadId,100);
          const rows=await db("arsegramm_uploads","select=id,owner_username_lower,bucket_id,object_path,content_type,byte_size,metadata&id=eq."+encodeURIComponent(fid)+"&limit=1");
          file=rows?.[0];
          if(!file||file.owner_username_lower!==lower(user.username)||file.metadata?.scope!=="chat-pending"){send({type:"error",error:"Загруженный файл не найден или недоступен",id});return;}
          name=clean(file.metadata?.name,180)||"file";mime=clean(file.content_type,120)||"application/octet-stream";size=Number(file.byte_size)||0;
        }else{
          const base64=String(data.data||"");
          if(!base64||base64.length>Math.ceil(50*1024*1024*1.4)+2048){send({type:"error",error:"Файл пустой или слишком большой",id});return;}
          const binary=atob(base64),bytes=new Uint8Array(binary.length);
          for(let k=0;k<binary.length;k++)bytes[k]=binary.charCodeAt(k);
          if(bytes.byteLength>50*1024*1024){send({type:"error",error:"Максимальный размер файла — 50 МБ",id});return;}
          mime=clean(data.mime,120)||"application/octet-stream";
          if(/^(text\/html|application\/x-httpd-php|image\/svg\+xml)/i.test(mime)){send({type:"error",error:"Этот тип файла не поддерживается",id});return;}
          name=clean(data.name,180).replace(/[\\/\\\\]/g,"_")||"file";size=bytes.byteLength;
          const objectPath=lower(user.username)+"/"+crypto.randomUUID()+"-"+name.replace(/[^a-zA-Z0-9._ -]/g,"_");
          const upload=await fetch(PROJECT_URL+"/storage/v1/object/FUN/"+objectPath.split("/").map(encodeURIComponent).join("/"),{method:"POST",headers:{apikey:DB_KEY,Authorization:"Bearer "+DB_KEY,"Content-Type":mime,"x-upsert":"false"},body:bytes});
          if(!upload.ok){send({type:"error",error:"Не удалось загрузить файл в Supabase Storage",id});return;}
          fid="f_"+crypto.randomUUID();
          await db("arsegramm_uploads","", "POST",{id:fid,owner_username_lower:lower(user.username),bucket_id:"FUN",object_path:objectPath,content_type:mime,byte_size:size,metadata:{name,messageId:id,scope:"chat"},created_at:now},"return=minimal");
        }
        const msg={id,type:"file",from:user.username,fromName:user.user_data?.fullName||user.username,to:to.toLowerCase()==="favorites"?"favorites":target.username,content:clean(data.content,300),name,size,mime,fileId:fid,url:"/api/files/"+fid,replyTo:data.replyTo||null,forwardedFrom:clean(data.forwardedFrom,50)||null,edited:false,time:now,delivered:false,read:false,width:Number(data.width)||0,height:Number(data.height)||0,albumId:clean(data.albumId,100)||undefined,albumIndex:Number.isFinite(Number(data.albumIndex))?Number(data.albumIndex):undefined,albumSize:Number(data.albumSize)||undefined};
        if(file)await db("arsegramm_uploads","id=eq."+encodeURIComponent(fid),"PATCH",{metadata:{name,messageId:id,scope:"chat"}},"return=minimal");
        await db("arsegramm_messages","", "POST",{id,from_username:user.username,from_username_lower:lower(user.username),to_username:msg.to,to_username_lower:lower(target.username),payload:msg,created_at:now},"return=minimal");
        send({type:"message",message:msg});
        send({type:"ack",id,chat:msg.to==="favorites"?"favorites":lower(msg.to),status:"sent"});
        return;
      }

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
