// Módulo Fase 2: fotos de comida.
// meals: [{ id, date, meal, note, file, uploaded, createdAt, analyses: [] }]
//   meal: 'desayuno' | 'comida' | 'snack' | 'cena'
//   file: nombre del archivo (en IndexedDB 'files' y en Supabase Storage <user_id>/<file>)
//   analyses: reservado para la Fase 3 (análisis con Claude)

import { state, save, registerCollections, uid, putFile, getFile, deleteFile } from './store.js';
import { registerScreens, registerActions, refresh, go, openSheet, closeSheet, toast, onAfterRender } from './ui.js';
import { today, addDays, fmtLong, esc } from './util.js';
import { canUseStorage, uploadFile, downloadFile, removeFile } from './cloud.js';

registerCollections({ meals: [] });

export const MEALS = [['desayuno', 'Desayuno'], ['comida', 'Comida'], ['snack', 'Snack'], ['cena', 'Cena']];
const mealLabel = m => (MEALS.find(x => x[0] === m) || [m, m])[1];
const ofDay = d => state.meals.filter(x => x.date === d).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

// ---------- imágenes ----------
const MAX_SIDE = 1600;
async function compress(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('No se pudo leer la foto'));
      i.src = url;
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
  } finally {
    URL.revokeObjectURL(url);
  }
}

const urls = new Map();
async function urlFor(file) {
  if (urls.has(file)) return urls.get(file);
  let blob = await getFile(file);
  if (!blob && canUseStorage()) {
    blob = await downloadFile(file);
    await putFile(file, blob);
  }
  if (!blob) return null;
  const u = URL.createObjectURL(blob);
  urls.set(file, u);
  return u;
}
onAfterRender(fillImages);
function fillImages() {
  document.querySelectorAll('img[data-file]:not([src])').forEach(async img => {
    try {
      const u = await urlFor(img.dataset.file);
      if (u) img.src = u; else img.classList.add('missing');
    } catch { img.classList.add('missing'); }
  });
}

// ---------- subida y borrado en la nube ----------
const DEL_KEY = 'habitos-pending-deletes';
const pendingDeletes = () => JSON.parse(localStorage.getItem(DEL_KEY) || '[]');
let syncing = false;
export async function syncPhotos() {
  if (syncing || !canUseStorage()) return;
  syncing = true;
  try {
    for (const m of state.meals.filter(x => !x.uploaded)) {
      const blob = await getFile(m.file);
      if (!blob) continue;
      await uploadFile(m.file, blob);
      m.uploaded = true;
      save('meals');
    }
    for (const f of pendingDeletes()) {
      await removeFile(f);
      localStorage.setItem(DEL_KEY, JSON.stringify(pendingDeletes().filter(x => x !== f)));
    }
  } catch (e) {
    console.warn('fotos', e);
  } finally {
    syncing = false;
  }
}
window.addEventListener('online', syncPhotos);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncPhotos(); });

// ---------- captura ----------
let pending = null; // { blob, url, meal }

function captureSheet() {
  if (!pending) return '';
  return `<form data-submit="food.save" class="sheet-form">
    <h2>Guardar foto</h2>
    <img class="preview" src="${pending.url}" alt="">
    <div class="chips wrap">${MEALS.map(([v, l]) => `<label class="chip"><input type="radio" name="meal" value="${v}" ${v === pending.meal ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <input name="note" placeholder="Nota (opcional)" autocomplete="off">
    <button class="primary block">Guardar</button>
  </form>`;
}

function guessMeal() {
  const h = new Date().getHours();
  return h < 11 ? 'desayuno' : h < 16 ? 'comida' : h < 19 ? 'snack' : 'cena';
}

// Sección en Hoy: un botón de cámara por comida.
export function foodSection() {
  const d = today();
  const list = ofDay(d);
  const slots = MEALS.map(([v, l]) => {
    const items = list.filter(x => x.meal === v);
    const last = items[items.length - 1];
    return `<label class="meal-slot ${items.length ? 'has' : ''}">
      ${last ? `<img data-file="${esc(last.file)}" alt="">` : '<span class="cam">📷</span>'}
      <span class="ml">${l}${items.length > 1 ? ` · ${items.length}` : ''}</span>
      <input type="file" accept="image/*" capture="environment" data-change="food.picked" data-meal="${v}" hidden>
    </label>`;
  }).join('');
  return `<section><h2>Comida ${list.length ? `<button class="link inline" data-action="food.gallery" data-date="${d}">ver día</button>` : ''}</h2>
    <div class="meal-slots">${slots}</div></section>`;
}

function galleryScreen(params) {
  const t = today();
  const date = params.date || t;
  const list = ofDay(date);
  const groups = MEALS.map(([v, l]) => {
    const items = list.filter(x => x.meal === v);
    return `<section><h2>${l}</h2><div class="photo-grid">
      ${items.map(m => `<button class="photo" data-action="food.view" data-id="${m.id}"><img data-file="${esc(m.file)}" alt="">${m.note ? `<span class="cap">${esc(m.note)}</span>` : ''}</button>`).join('')}
      <label class="photo add"><span>＋</span><input type="file" accept="image/*" data-change="food.picked" data-meal="${v}" data-date="${date}" hidden></label>
    </div></section>`;
  }).join('');
  return `
    <div class="daynav">
      <button class="icon" data-action="food.gallery" data-date="${addDays(date, -1)}" aria-label="Día anterior">‹</button>
      <div class="daynav-title">Comidas<small>${esc(fmtLong(date))}</small></div>
      <button class="icon" data-action="food.gallery" data-date="${addDays(date, 1)}" ${date >= t ? 'disabled' : ''} aria-label="Día siguiente">›</button>
    </div>
    ${groups}`;
}

function viewSheet(id) {
  const m = state.meals.find(x => x.id === id);
  if (!m) return '';
  return `<form data-submit="food.update" data-id="${m.id}" class="sheet-form">
    <h2>${esc(mealLabel(m.meal))} · ${esc(fmtLong(m.date))}</h2>
    <img class="preview" data-file="${esc(m.file)}" alt="">
    <div class="chips wrap">${MEALS.map(([v, l]) => `<label class="chip"><input type="radio" name="meal" value="${v}" ${v === m.meal ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <input name="note" value="${esc(m.note)}" placeholder="Nota (opcional)" autocomplete="off">
    <div class="row2">
      <button type="button" class="danger" data-action="food.delete" data-id="${m.id}">Eliminar</button>
      <button class="primary">Guardar</button>
    </div>
  </form>`;
}

registerScreens({ comidas: { tab: 'hoy', render: galleryScreen } });

registerActions({
  'food.picked': async (d, el) => {
    const f = el.files && el.files[0];
    el.value = '';
    if (!f) return;
    try {
      const blob = await compress(f);
      if (pending) URL.revokeObjectURL(pending.url);
      pending = { blob, url: URL.createObjectURL(blob), meal: d.meal || guessMeal(), date: d.date || today() };
      openSheet(captureSheet);
    } catch (e) {
      alert(e.message);
    }
  },
  'food.save': async (d, form) => {
    if (!pending) return;
    const id = uid();
    const file = `${id}.jpg`;
    await putFile(file, pending.blob);
    urls.set(file, pending.url);
    state.meals.push({
      id, date: pending.date, meal: form.querySelector('input[name=meal]:checked')?.value || pending.meal,
      note: form.note.value.trim(), file, uploaded: false, createdAt: new Date().toISOString(), analyses: []
    });
    pending = null;
    save('meals');
    closeSheet();
    toast('Foto guardada');
    refresh();
    syncPhotos();
  },
  'food.gallery': d => go('comidas', { date: d.date }, { replace: document.body.dataset.screen === 'comidas' }),
  'food.view': d => { openSheet(() => viewSheet(d.id)); fillImages(); },
  'food.update': (d, form) => {
    const m = state.meals.find(x => x.id === d.id);
    m.meal = form.querySelector('input[name=meal]:checked')?.value || m.meal;
    m.note = form.note.value.trim();
    save('meals');
    closeSheet();
    refresh();
  },
  'food.delete': async d => {
    if (!confirm('¿Eliminar esta foto?')) return;
    const m = state.meals.find(x => x.id === d.id);
    state.meals = state.meals.filter(x => x.id !== d.id);
    save('meals');
    await deleteFile(m.file);
    if (m.uploaded) localStorage.setItem(DEL_KEY, JSON.stringify([...pendingDeletes(), m.file]));
    closeSheet();
    refresh();
    syncPhotos();
  }
});
