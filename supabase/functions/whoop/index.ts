// Supabase Edge Function: integración con WHOOP (API oficial v2, OAuth2).
// Los tokens de WHOOP viven SOLO en la tabla whoop_tokens (sin políticas: solo el servidor la lee).
//
// Secretos necesarios: WHOOP_CLIENT_ID, WHOOP_CLIENT_SECRET.
// "Verify JWT" debe estar APAGADO: WHOOP llama a esta función al volver del login,
// y las acciones de la app verifican el usuario aquí mismo.
//
//   GET  ?code=...&state=...          vuelta de WHOOP tras autorizar -> guarda tokens y regresa a la app
//   POST { action: "start" }          -> { url } para conectar
//   POST { action: "status" }         -> { connected }
//   POST { action: "sync", since }    -> { connected, sleeps, recoveries, cycles, workouts }
//   POST { action: "disconnect" }

import { createClient } from "npm:@supabase/supabase-js@2";

const APP_URL = "https://pablocarsny-cell.github.io/habits/";
const AUTH_URL = "https://api.prod.whoop.com/oauth/oauth2/auth";
const TOKEN_URL = "https://api.prod.whoop.com/oauth/oauth2/token";
const API = "https://api.prod.whoop.com/developer/v2";
const SCOPES = "offline read:sleep read:recovery read:cycles read:workout";

const CLIENT_ID = (Deno.env.get("WHOOP_CLIENT_ID") ?? "").trim().replace(/^["']|["']$/g, "");
const CLIENT_SECRET = (Deno.env.get("WHOOP_CLIENT_SECRET") ?? "").trim().replace(/^["']|["']$/g, "");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const REDIRECT_URI = `${SUPABASE_URL}/functions/v1/whoop`;

const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
  auth: { persistSession: false },
});

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

type TokenRow = {
  user_id: string;
  access_token: string | null;
  refresh_token: string | null;
  expires_at: string | null;
  state: string | null;
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function randomState() {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params }),
  });
  if (!res.ok) throw new Error(`WHOOP token ${res.status}: ${await res.text()}`);
  return await res.json() as { access_token: string; refresh_token?: string; expires_in: number };
}

async function saveTokens(userId: string, t: { access_token: string; refresh_token?: string; expires_in: number }, oldRefresh?: string | null) {
  const { error } = await admin.from("whoop_tokens").upsert({
    user_id: userId,
    access_token: t.access_token,
    refresh_token: t.refresh_token ?? oldRefresh ?? null,
    expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
    state: null,
  });
  if (error) throw error;
}

async function getRow(userId: string): Promise<TokenRow | null> {
  const { data, error } = await admin.from("whoop_tokens").select("*").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data as TokenRow | null;
}

// Devuelve un access token vigente, renovándolo si vence en menos de 5 minutos.
async function accessToken(userId: string): Promise<string | null> {
  const row = await getRow(userId);
  if (!row || !row.access_token) return null;
  if (row.expires_at && new Date(row.expires_at).getTime() - Date.now() > 5 * 60 * 1000) return row.access_token;
  if (!row.refresh_token) return null;
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: row.refresh_token, scope: "offline" });
  await saveTokens(userId, t, row.refresh_token);
  return t.access_token;
}

// Trae todas las páginas de una colección desde `since`.
async function collection(token: string, path: string, since: string) {
  const out: unknown[] = [];
  let next: string | undefined;
  for (let page = 0; page < 20; page++) {
    const url = new URL(`${API}${path}`);
    url.searchParams.set("limit", "25");
    url.searchParams.set("start", since);
    if (next) url.searchParams.set("nextToken", next);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`WHOOP ${path} ${res.status}`);
    const body = await res.json() as { records: unknown[]; next_token?: string | null };
    out.push(...body.records);
    if (!body.next_token) break;
    next = body.next_token;
  }
  return out;
}

async function userFromRequest(req: Request) {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data.user) return null;
  return data.user;
}

async function handleCallback(url: URL) {
  const back = (status: string) => Response.redirect(`${APP_URL}?whoop=${status}`, 302);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return back("error");
  const { data } = await admin.from("whoop_tokens").select("user_id").eq("state", state).maybeSingle();
  if (!data) return back("error");
  try {
    const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI });
    await saveTokens(data.user_id, t);
    return back("ok");
  } catch (e) {
    console.error(e);
    return back("error");
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  if (req.method === "GET") return handleCallback(url);
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  try {
    const user = await userFromRequest(req);
    if (!user) return json({ error: "Sesión no válida" }, 401);
    if (!CLIENT_ID || !CLIENT_SECRET) return json({ error: "Faltan los secretos WHOOP_CLIENT_ID / WHOOP_CLIENT_SECRET" }, 500);
    const body = await req.json() as { action: string; since?: string };

    if (body.action === "start") {
      const state = randomState();
      const row = await getRow(user.id);
      const { error } = await admin.from("whoop_tokens").upsert({ ...(row ?? {}), user_id: user.id, state });
      if (error) throw error;
      const auth = new URL(AUTH_URL);
      auth.searchParams.set("client_id", CLIENT_ID);
      auth.searchParams.set("redirect_uri", REDIRECT_URI);
      auth.searchParams.set("response_type", "code");
      auth.searchParams.set("scope", SCOPES);
      auth.searchParams.set("state", state);
      return json({ url: auth.toString() });
    }

    if (body.action === "status") {
      const row = await getRow(user.id);
      return json({ connected: Boolean(row && row.access_token) });
    }

    if (body.action === "sync") {
      const token = await accessToken(user.id);
      if (!token) return json({ connected: false });
      const since = body.since ?? new Date(Date.now() - 30 * 86400000).toISOString();
      const [sleeps, recoveries, cycles, workouts] = await Promise.all([
        collection(token, "/activity/sleep", since),
        collection(token, "/recovery", since),
        collection(token, "/cycle", since),
        collection(token, "/activity/workout", since),
      ]);
      return json({ connected: true, sleeps, recoveries, cycles, workouts });
    }

    if (body.action === "disconnect") {
      const row = await getRow(user.id);
      if (row?.access_token) {
        await fetch(`${API}/user/access`, { method: "DELETE", headers: { Authorization: `Bearer ${row.access_token}` } }).catch(() => {});
      }
      await admin.from("whoop_tokens").delete().eq("user_id", user.id);
      return json({ connected: false });
    }

    return json({ error: "acción inválida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
