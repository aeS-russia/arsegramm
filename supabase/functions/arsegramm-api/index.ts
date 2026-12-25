const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json"
};
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = Deno.env.get("SUPABASE_URL");
  const secretMap = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
  const secret = secretMap.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const publicMap = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
  const publicKey = publicMap.default || Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !secret) return new Response(JSON.stringify({error:"Not configured"}), {status:503,headers:cors});
  if (publicKey && req.headers.get("apikey") !== publicKey) return new Response(JSON.stringify({error:"Invalid API key"}), {status:401,headers:cors});
  const result = await fetch(url + "/rest/v1/arsegramm_users?select=username_lower", {
    headers: { apikey: secret, Authorization: "Bearer " + secret }
  });
  if (!result.ok) return new Response(JSON.stringify({error:"Database unavailable"}), {status:503,headers:cors});
  const rows = await result.json();
  return new Response(JSON.stringify({ok:true,name:"Arsegramm",version:"4.3.0-supabase",registered:rows.length}), {headers:cors});
});
