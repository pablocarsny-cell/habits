// Sesión y sincronización con Supabase.
// Modelo: los datos viven en IndexedDB (rápido y offline) y cada colección se
// copia entera a la tabla public.user_data (una fila por usuario y colección).
// Row Level Security garantiza que cada usuario solo lee y escribe sus filas.

import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { state, onSave, setFromRemote, collectionNames, resetLocal } from './store.js';

export const cloudEnabled = Boolean(SUPABASE_URL && SUPABASE_KEY && window.supabase);
let client = null;
let user = null;
let onRemoteChange = () => {};

// Metadatos de sincronización por colección: { dirty, changedAt, remoteAt }
const META_KEY = 'habitos-sync';
const OWNER_KEY = 'habitos-owner';
let meta = JSON.parse(localStorage.getItem(META_KEY) || '{}');
const saveMeta = () => localStorage.setItem(META_KEY, JSON.stringify(meta));

export function setRemoteChangeHandler(fn) { onRemoteChange = fn; }
export function currentUser() { return user; }

export async function initCloud() {
  if (!cloudEnabled) return { user: null };
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'habitos-auth' }
  });
  const { data } = await client.auth.getSession();
  user = data.session ? data.session.user : null;

  onSave(name => {
    meta[name] = { ...(meta[name] || {}), dirty: true, changedAt: new Date().toISOString() };
    saveMeta();
    schedulePush();
  });
  window.addEventListener('online', () => { push(); pull(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pull();
    else push();
  });
  return { user };
}

// Si el usuario del teléfono cambia, no mezclamos datos de otra cuenta.
export async function ensureOwner() {
  if (!user) return;
  const owner = localStorage.getItem(OWNER_KEY);
  if (owner && owner !== user.id) {
    await resetLocal();
    meta = {};
    saveMeta();
  }
  localStorage.setItem(OWNER_KEY, user.id);
}

export async function signIn(email, password) {
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  user = data.user;
}

export async function signUp(email, password) {
  const { data, error } = await client.auth.signUp({ email, password });
  if (error) throw error;
  if (!data.session) return 'confirm';
  user = data.user;
  return 'ok';
}

export async function signOut() {
  await push();
  await client.auth.signOut();
  user = null;
  localStorage.removeItem(OWNER_KEY);
  meta = {};
  saveMeta();
  await resetLocal();
}

let pushTimer = null;
function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(push, 1500);
}

let pushing = false;
export async function push() {
  if (!client || !user || !navigator.onLine || pushing) return;
  const dirty = collectionNames().filter(n => meta[n] && meta[n].dirty);
  if (!dirty.length) return;
  pushing = true;
  try {
    const now = new Date().toISOString();
    const rows = dirty.map(n => ({ user_id: user.id, collection: n, data: state[n], updated_at: now }));
    const { error } = await client.from('user_data').upsert(rows, { onConflict: 'user_id,collection' });
    if (error) throw error;
    for (const n of dirty) {
      // Si cambió otra vez mientras subíamos, sigue sucio.
      if (meta[n].changedAt <= now) meta[n].dirty = false;
      meta[n].remoteAt = now;
    }
    saveMeta();
    setStatus('ok');
  } catch (e) {
    console.warn('push', e);
    setStatus('error', e);
  } finally {
    pushing = false;
    if (collectionNames().some(n => meta[n] && meta[n].dirty)) schedulePush();
  }
}

export async function pull() {
  if (!client || !user || !navigator.onLine) return;
  try {
    const { data, error } = await client.from('user_data').select('collection,data,updated_at');
    if (error) throw error;
    let changed = false;
    const seen = new Set();
    for (const row of data) {
      seen.add(row.collection);
      const m = meta[row.collection] || {};
      const remoteNewer = !m.remoteAt || row.updated_at > m.remoteAt;
      if (!remoteNewer) continue;
      // Conflicto (cambios aquí y allá): gana el más reciente.
      if (m.dirty && m.changedAt > row.updated_at) continue;
      await setFromRemote(row.collection, row.data);
      meta[row.collection] = { dirty: false, remoteAt: row.updated_at };
      changed = true;
    }
    // Colecciones que aún no existen en la nube: subir la versión local.
    for (const n of collectionNames()) {
      if (!seen.has(n)) meta[n] = { ...(meta[n] || {}), dirty: true, changedAt: new Date().toISOString() };
    }
    saveMeta();
    setStatus('ok');
    if (changed) onRemoteChange();
    push();
  } catch (e) {
    console.warn('pull', e);
    setStatus('error', e);
  }
}

// ---------- archivos (Supabase Storage, bucket privado 'fotos') ----------
// Ruta: <user_id>/<nombre>. Las políticas solo dejan leer/escribir la carpeta propia.
const BUCKET = 'fotos';
export function canUseStorage() { return Boolean(client && user && navigator.onLine); }
export async function uploadFile(name, blob) {
  const { error } = await client.storage.from(BUCKET).upload(`${user.id}/${name}`, blob, { contentType: blob.type || 'image/jpeg', upsert: true });
  if (error) throw error;
}
export async function downloadFile(name) {
  const { data, error } = await client.storage.from(BUCKET).download(`${user.id}/${name}`);
  if (error) throw error;
  return data;
}
export async function removeFile(name) {
  const { error } = await client.storage.from(BUCKET).remove([`${user.id}/${name}`]);
  if (error) throw error;
}

// ---------- funciones en el servidor (Edge Functions) ----------
export async function callFunction(name, body) {
  if (!client || !user) throw new Error('Inicia sesión para usar el análisis.');
  if (!navigator.onLine) throw new Error('Sin conexión. Inténtalo cuando tengas internet.');
  const { data, error } = await client.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch { /* sin cuerpo */ }
    if (/not found|404/i.test(msg)) msg = 'La función de análisis aún no está instalada en Supabase.';
    throw new Error(msg);
  }
  return data;
}

// ---------- avisos (Web Push) ----------
export async function savePushSub(sub, tz) {
  if (!client || !user) throw new Error('Inicia sesión primero.');
  const { error } = await client.from('push_subs').upsert({ user_id: user.id, endpoint: sub.endpoint, sub, tz }, { onConflict: 'endpoint' });
  if (error) throw new Error(/push_subs/.test(error.message) ? 'Falta crear la tabla de avisos en Supabase (supabase/recordatorios.sql).' : error.message);
}
export async function deletePushSub(endpoint) {
  if (!client || !user) return;
  await client.from('push_subs').delete().eq('endpoint', endpoint);
}

export let syncStatus = 'idle';
let lastError = '';
export function syncError() { return syncStatus === 'error' ? lastError : ''; }
function setStatus(s, err) {
  if (err) lastError = (err && err.message) || String(err);
  syncStatus = s;
  document.documentElement.dataset.sync = s;
}
