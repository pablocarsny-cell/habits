// Almacenamiento: IndexedDB con una "colección" por clave.
// Cada módulo declara sus colecciones y valores iniciales; agregar un módulo
// nuevo (finanzas, lectura...) solo requiere declarar colecciones nuevas.
//
// Stores de IndexedDB:
//   collections  clave = nombre de colección, valor = array u objeto
//   files        clave = id, valor = Blob (reservado para fotos, Fase 2)

const DB_NAME = 'habitos-demo';
const DB_VERSION = 1;
export const SCHEMA_VERSION = 1;

let db;
export const state = {};
const defaults = {};

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('collections')) d.createObjectStore('collections');
      if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => resolve(r && r.result);
    t.onerror = () => reject(t.error);
  });
}

export function registerCollections(map) {
  Object.assign(defaults, map);
}

export async function initStore() {
  db = await openDB();
  const names = Object.keys(defaults);
  for (const name of names) {
    const val = await tx('collections', 'readonly', s => s.get(name));
    if (val !== undefined) {
      state[name] = val;
    } else {
      state[name] = makeDefault(name);
      await putRaw(name);
    }
  }
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }
}

function makeDefault(name) {
  const d = defaults[name];
  return structuredClone(typeof d === 'function' ? d() : d);
}

function putRaw(name) {
  return tx('collections', 'readwrite', s => s.put(state[name], name));
}

// Se llama tras cada cambio hecho por el usuario (la sincronización se engancha aquí).
const saveHooks = [];
export function onSave(fn) { saveHooks.push(fn); }

export function save(name) {
  const p = putRaw(name);
  saveHooks.forEach(h => h(name));
  return p;
}

// Reemplaza una colección con datos que vienen de la nube (no dispara onSave).
export async function setFromRemote(name, data) {
  state[name] = data;
  await putRaw(name);
}

export function collectionNames() { return Object.keys(defaults); }

// Borra los datos locales (al cerrar sesión o cambiar de usuario).
export async function resetLocal() {
  for (const name of Object.keys(defaults)) {
    state[name] = makeDefault(name);
    await putRaw(name);
  }
  await clearFiles();
}

// Archivos binarios (fotos) en el almacén 'files'.
export function putFile(id, blob) { return tx('files', 'readwrite', s => s.put(blob, id)); }
export function getFile(id) { return tx('files', 'readonly', s => s.get(id)); }
export function deleteFile(id) { return tx('files', 'readwrite', s => s.delete(id)); }
function clearFiles() { return tx('files', 'readwrite', s => s.clear()); }

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function exportAll() {
  const data = { app: 'habitos', schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), collections: {} };
  for (const name of Object.keys(defaults)) data.collections[name] = state[name];
  return data;
}

export async function importAll(data) {
  if (!data || data.app !== 'habitos' || !data.collections) throw new Error('Archivo no válido');
  for (const name of Object.keys(defaults)) {
    if (data.collections[name] !== undefined) {
      state[name] = data.collections[name];
      await save(name);
    }
  }
}
