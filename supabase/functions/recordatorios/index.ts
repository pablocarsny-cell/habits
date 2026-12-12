// Supabase Edge Function: recordatorios por notificación (Web Push).
// "Verify JWT" debe estar APAGADO: pg_cron la llama cada 15 min sin sesión.
// No necesita secretos: las llaves VAPID se generan solas la primera vez y se
// guardan en la tabla push_keys (sin políticas: solo el servidor la lee).
//
//   POST { accion: "tick" }    (pg_cron) revisa a cada usuario y avisa si hace falta, una vez al día
//   POST { accion: "clave" }   -> { clave } llave pública para suscribirse
//   POST { accion: "probar" }  (con sesión) manda un aviso de prueba a tus teléfonos

import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const APP_URL = "https://pablocarsny-cell.github.io/habits/";
const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
  auth: { persistSession: false },
});
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type Sub = { id: number; user_id: string; endpoint: string; sub: webpush.PushSubscription; tz: string | null; last_sent: Record<string, string> | null };
type Reminder = { on: boolean; time: string };

let keys: { public_key: string; private_key: string } | null = null;
async function vapid() {
  if (keys) return keys;
  const { data, error } = await admin.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
  if (error) throw new Error(`push_keys: ${error.message}`);
  if (data) keys = data;
  else {
    const k = webpush.generateVAPIDKeys();
    const row = { id: 1, public_key: k.publicKey, private_key: k.privateKey };
    const { error: e2 } = await admin.from("push_keys").insert(row);
    if (e2) throw new Error(`push_keys: ${e2.message}`);
    keys = row;
  }
  webpush.setVapidDetails(APP_URL, keys.public_key, keys.private_key);
  return keys;
}

async function send(s: Sub, payload: Record<string, string>) {
  try {
    await webpush.sendNotification(s.sub, JSON.stringify(payload), { TTL: 3600 });
    return true;
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    if (code === 404 || code === 410) await admin.from("push_subs").delete().eq("id", s.id); // suscripción vencida
    else console.error("push", code, (e as Error).message);
    return false;
  }
}

// Fecha y hora local del usuario.
function localNow(tz: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

async function tick() {
  const { data: subs, error } = await admin.from("push_subs").select("*");
  if (error) throw new Error(error.message);
  const byUser = new Map<string, Sub[]>();
  for (const s of (subs ?? []) as Sub[]) byUser.set(s.user_id, [...(byUser.get(s.user_id) ?? []), s]);
  let sent = 0;
  for (const [userId, list] of byUser) {
    const { data: rows } = await admin.from("user_data").select("collection, data").eq("user_id", userId)
      .in("collection", ["reminders", "meals", "habits", "habitLogs"]);
    const c = Object.fromEntries((rows ?? []).map((r) => [r.collection, r.data]));
    const rem = (c.reminders ?? { meal: { on: true, time: "15:00" }, habits: { on: true, time: "21:00" } }) as Record<string, Reminder>;
    const now = localNow(list[0].tz || "America/Mexico_City");
    const last = { ...(list[0].last_sent ?? {}) };
    let changed = false;
    for (const kind of ["meal", "habits"]) {
      const r = rem[kind];
      if (!r || !r.on || now.time < r.time || last[kind] === now.date) continue;
      last[kind] = now.date;
      changed = true;
      let payload: Record<string, string> | null = null;
      if (kind === "meal") {
        const meals = (c.meals ?? []) as { date: string }[];
        if (!meals.some((m) => m.date === now.date)) payload = { title: "¿Qué has comido hoy?", body: "Aún no registras ninguna comida. Toma foto o escríbela.", tag: "meal", url: "./" };
      } else {
        const habits = ((c.habits ?? []) as { id: string; name: string; archived: boolean }[]).filter((h) => !h.archived);
        const done = ((c.habitLogs ?? {}) as Record<string, Record<string, string>>)[now.date] ?? {};
        const missing = habits.filter((h) => !done[h.id]);
        if (missing.length) payload = { title: `Te ${missing.length === 1 ? "falta 1 hábito" : `faltan ${missing.length} hábitos`}`, body: missing.map((h) => h.name).join(", "), tag: "habits", url: "./" };
      }
      if (payload) for (const s of list) if (await send(s, payload)) sent++;
    }
    if (changed) await admin.from("push_subs").update({ last_sent: last }).eq("user_id", userId);
  }
  return { usuarios: byUser.size, enviados: sent };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const accion = body.accion ?? "tick";
    await vapid();
    if (accion === "clave") return json({ clave: keys!.public_key });
    if (accion === "tick") return json(await tick());
    if (accion === "probar") {
      const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
      const { data: u } = await admin.auth.getUser(token);
      if (!u?.user) return json({ error: "Inicia sesión" }, 401);
      const { data: subs } = await admin.from("push_subs").select("*").eq("user_id", u.user.id);
      if (!subs?.length) return json({ error: "Este teléfono no tiene avisos activados." }, 400);
      let n = 0;
      for (const s of subs as Sub[]) if (await send(s, { title: "Prueba", body: "Así se verán tus recordatorios.", tag: "test", url: "./" })) n++;
      if (!n) return json({ error: "No se pudo enviar el aviso." }, 500);
      return json({ enviados: n });
    }
    return json({ error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
