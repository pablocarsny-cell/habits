// Módulo Fase 2: fotos de comida.
// meals: [{ id, date, meal, note, file, text, uploaded, createdAt, analyses: [] }]
//   text: descripción escrita cuando no hay foto (file = null)
//   meal: 'desayuno' | 'comida' | 'snack' | 'cena'
//   file: nombre del archivo (en IndexedDB 'files' y en Supabase Storage <user_id>/<file>)
//   analyses: [{ at, descripcion, preguntas, respuestas, resultado }]  (Fase 3, análisis con Claude)
//   draft:    { descripcion, preguntas } mientras esperan respuestas

import { state, save, registerCollections, uid, putFile, getFile, deleteFile } from './store.js';
import { registerScreens, registerActions, refresh, go, openSheet, closeSheet, rerenderSheet, toast, onAfterRender } from './ui.js';
import { today, addDays, fmtLong, esc, DAYS_LETTER, dow } from './util.js';
import { burnedOn } from './whoop.js';
import { weekExtras } from './habits.js';
import { canUseStorage, uploadFile, downloadFile, removeFile, callFunction, cloudEnabled } from './cloud.js';

registerCollections({
  meals: [],
  // Metas diarias (editables en ⚙ → Metas de comida).
  goals: { kcal: 2000, protein: 150, carbs: 200, fat: 65 },
  // Comidas frecuentes: [{ id, name, meal, resultado }] para registrar con un toque sin volver a analizar.
  favorites: []
});
// Otros módulos agregan bloques a la pantalla de metas (calculadora).
export const goalsExtras = [];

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
    for (const m of state.meals.filter(x => !x.uploaded && x.file)) {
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

// Comida sin foto: el usuario escribe qué comió y cómo se preparó.
let writing = null; // { meal, date }
function writeSheet() {
  if (!writing) return '';
  return `<form data-submit="food.saveText" class="sheet-form">
    <h2>Escribir lo que comí${writing.date !== today() ? ` · ${esc(fmtLong(writing.date))}` : ''}</h2>
    ${state.favorites.length ? `<p class="muted small">Frecuentes (se guardan con un toque):</p><div class="chips wrap favs">${state.favorites.map(f => `<button type="button" class="chip" data-action="fav.use" data-id="${f.id}">⭐ ${esc(f.name)}</button>`).join('')}</div>` : ''}
    <div class="chips wrap">${MEALS.map(([v, l]) => `<label class="chip"><input type="radio" name="meal" value="${v}" ${v === writing.meal ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <textarea name="text" rows="4" required placeholder="Qué comiste, cuánto y cómo se preparó. Ej.: 2 tacos de pastor con piña y salsa verde, tortilla de maíz, y una Coca de 355 ml"></textarea>
    <p class="muted small">Toca el micrófono del teclado para dictar.</p>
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
      ${last && last.file ? `<img data-file="${esc(last.file)}" alt="">` : last ? '<span class="cam">✎</span>' : '<span class="cam">📷</span>'}
      <span class="ml">${l}${items.length > 1 ? ` · ${items.length}` : ''}</span>
      <input type="file" accept="image/*" capture="environment" data-change="food.picked" data-meal="${v}" hidden>
    </label>`;
  }).join('');
  const n = nutrition(d);
  return `<section><h2>Comida ${n.analyzed ? `<span class="count">≈${n0(n.kcal)} / ${n0(state.goals.kcal)} kcal · ${Math.round(n.p)} g prot.</span>` : ''} ${list.length ? `<button class="link inline" data-action="nav.tab" data-to="comida">ver</button>` : ''}</h2>
    <div class="meal-slots">${slots}</div>
    <button class="link small-link" data-action="food.write">✎ Sin foto: escribir lo que comí${state.favorites.length ? ' · ⭐ frecuentes' : ''}</button></section>`;
}

// ---------- totales de nutrición ----------
// Suma el último análisis de cada foto del día. Usamos el punto medio de cada rango.
const mid = r => (r.min + r.max) / 2;
export function nutrition(date) {
  const list = ofDay(date);
  const t = { photos: list.length, analyzed: 0, kcal: 0, kmin: 0, kmax: 0, p: 0, c: 0, g: 0 };
  for (const m of list) {
    const a = m.analyses && m.analyses[m.analyses.length - 1];
    if (!a) continue;
    const r = a.resultado;
    t.analyzed++;
    t.kcal += mid(r.calorias); t.kmin += r.calorias.min; t.kmax += r.calorias.max;
    t.p += mid(r.proteina_g); t.c += mid(r.carbohidratos_g); t.g += mid(r.grasa_g);
  }
  return t;
}
const n0 = x => Math.round(x).toLocaleString('es-MX');
function bar(val, goal, label, unit) {
  const pct = goal ? Math.min(100, (100 * val) / goal) : 0;
  return `<div class="mbar"><div class="mlabel"><span>${label}</span><span><b>${n0(val)}</b> / ${n0(goal)} ${unit}</span></div>
    <div class="track"><span style="width:${pct}%" class="${val > goal * 1.05 ? 'over' : ''}"></span></div></div>`;
}

function summaryCard(date) {
  const g = state.goals;
  const t = nutrition(date);
  const burned = burnedOn(date);
  const isToday = date === today();
  const left = g.kcal - t.kcal;
  let balance = '';
  if (burned != null && t.analyzed) {
    const diff = burned - t.kcal;
    balance = `<div class="balance ${diff >= 0 ? 'good' : 'low'}">
      <span>Quemadas${isToday ? ' hasta ahora' : ''} <b>${n0(burned)}</b></span>
      <span>${diff >= 0 ? 'Déficit' : 'Superávit'} <b>${n0(Math.abs(diff))} kcal</b></span></div>`;
  } else if (burned != null) {
    balance = `<div class="balance"><span>Quemadas${isToday ? ' hasta ahora' : ''} <b>${n0(burned)} kcal</b></span></div>`;
  }
  const pending = t.photos - t.analyzed;
  return `<div class="card nutri">
    <div class="kbig">${t.analyzed ? '≈' + n0(t.kcal) : '0'} <small>/ ${n0(g.kcal)} kcal</small></div>
    <div class="track big"><span style="width:${Math.min(100, (100 * t.kcal) / g.kcal)}%" class="${t.kcal > g.kcal * 1.05 ? 'over' : ''}"></span></div>
    <p class="muted small">${t.analyzed ? `${left >= 0 ? `Te quedan ≈${n0(left)} kcal` : `Te pasaste ≈${n0(-left)} kcal`} · rango ${n0(t.kmin)}–${n0(t.kmax)}` : 'Sin comidas analizadas todavía.'}${pending ? ` · ${pending} comida${pending > 1 ? 's' : ''} sin analizar` : ''}</p>
    ${bar(t.p, g.protein, 'Proteína', 'g')}${bar(t.c, g.carbs, 'Carbos', 'g')}${bar(t.g, g.fat, 'Grasa', 'g')}
    ${balance}
  </div>`;
}

function comidaScreen(params) {
  const t = today();
  const date = params.date || t;
  const list = ofDay(date);
  const groups = MEALS.map(([v, l]) => {
    const items = list.filter(x => x.meal === v);
    return `<section><h2>${l}</h2><div class="photo-grid">
      ${items.map(m => `<button class="photo ${m.file ? '' : 'text'}" data-action="food.view" data-id="${m.id}">${m.file ? `<img data-file="${esc(m.file)}" alt="">` : `<span class="txt">${esc(m.text)}</span>`}${m.note || kcalLabel(m) ? `<span class="cap">${esc([kcalLabel(m), m.note].filter(Boolean).join(' · '))}</span>` : ''}${m.analyses && m.analyses.length ? '' : '<span class="tag">sin analizar</span>'}</button>`).join('')}
      <label class="photo add"><span>📷</span><input type="file" accept="image/*" data-change="food.picked" data-meal="${v}" data-date="${date}" hidden></label>
      <button class="photo add" data-action="food.write" data-meal="${v}" data-date="${date}">✎</button>
    </div></section>`;
  }).join('');
  return `
    <div class="daynav">
      <button class="icon" data-action="food.gallery" data-date="${addDays(date, -1)}" aria-label="Día anterior">‹</button>
      <div class="daynav-title">${date === t ? 'Comida de hoy' : 'Comida'}<small>${esc(fmtLong(date))}</small></div>
      <button class="icon" data-action="food.gallery" data-date="${addDays(date, 1)}" ${date >= t ? 'disabled' : ''} aria-label="Día siguiente">›</button>
    </div>
    ${summaryCard(date)}
    ${groups}`;
}

function goalsScreen() {
  const g = state.goals;
  const f = (k, l, u) => `<label class="field">${l} (${u})<input inputmode="numeric" value="${g[k]}" data-change="food.goal" data-k="${k}"></label>`;
  return `<div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Metas de comida</h1></div>
    <section>${f('kcal', 'Calorías al día', 'kcal')}${f('protein', 'Proteína', 'g')}${f('carbs', 'Carbohidratos', 'g')}${f('fat', 'Grasa', 'g')}</section>
    ${goalsExtras.map(f => f()).join('')}
    ${state.favorites.length ? `<section><h2>Comidas frecuentes</h2>${state.favorites.map(f => `<div class="edit-row">
      <input class="grow" value="${esc(f.name)}" data-change="fav.rename" data-id="${f.id}" aria-label="Nombre">
      <span class="muted small">${Math.round(mid(f.resultado.calorias))} kcal</span>
      <button class="icon small" data-action="fav.remove" data-id="${f.id}" aria-label="Quitar">✕</button></div>`).join('')}</section>` : ''}`;
}

// Filas de nutrición en Resumen (semana).
weekExtras.push(days => {
  const t0 = today();
  const cols = days.map(d => {
    const n = nutrition(d);
    const b = burnedOn(d);
    return { d, n, b, has: n.analyzed > 0, future: d > t0, partial: d === t0 };
  });
  if (!cols.some(c => c.has || c.b != null)) return '';
  const cell = (c, v, cls = '') => `<td class="ncell ${cls} ${c.partial ? 'partial' : ''}">${c.future || v == null ? '' : v}</td>`;
  const k = v => String(Math.round(v));
  const row = (label, fn) => `<tr><th class="hname">${label}</th>${cols.map(fn).join('')}</tr>`;
  const rows = [
    row('Consumidas', c => cell(c, c.has ? k(c.n.kcal) : null)),
    row('Quemadas', c => cell(c, c.b != null ? k(c.b) : null)),
    row('Déficit', c => { if (!c.has || c.b == null) return cell(c, null); const x = c.b - c.n.kcal; return cell(c, (x >= 0 ? '' : '+') + Math.round(Math.abs(x)), x >= 0 ? 'good' : 'low'); }),
    row('Proteína g', c => cell(c, c.has ? Math.round(c.n.p) : null, c.has && c.n.p >= state.goals.protein ? 'good' : '')),
    row('Carbos g', c => cell(c, c.has ? Math.round(c.n.c) : null)),
    row('Grasa g', c => cell(c, c.has ? Math.round(c.n.g) : null))
  ].join('');
  const full = cols.filter(c => c.has && !c.partial && !c.future);
  const both = full.filter(c => c.b != null);
  const totalDef = both.reduce((a, c) => a + (c.b - c.n.kcal), 0);
  const avgIn = full.length ? full.reduce((a, c) => a + c.n.kcal, 0) / full.length : null;
  return `<h2>Nutrición</h2>
    <div class="grid-wrap"><table class="grid ntable"><thead><tr><th></th>${days.map(d => `<th class="${d === t0 ? 'today' : ''}">${DAYS_LETTER[dow(d)]}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
    ${avgIn != null ? `<div class="summary-line"><span>Consumidas por día (promedio)</span><b>${n0(avgIn)} kcal</b></div>` : ''}
    ${both.length ? `<div class="summary-line"><span>${totalDef >= 0 ? 'Déficit' : 'Superávit'} de la semana (${both.length} días)</span><b class="${totalDef >= 0 ? 'good' : 'low'}">${n0(Math.abs(totalDef))} kcal ≈ ${(Math.abs(totalDef) / 7700).toFixed(3)} kg (${n0(Math.abs(totalDef) / 7.7)} g)</b></div>` : ''}
    <p class="muted small">Estimaciones por foto o descripción (punto medio del rango). Hoy no cuenta en los totales hasta que termine.</p>`;
});

function viewSheet(id) {
  const m = state.meals.find(x => x.id === id);
  if (!m) return '';
  return `<form data-submit="food.update" data-id="${m.id}" class="sheet-form">
    <h2>${esc(mealLabel(m.meal))} · ${esc(fmtLong(m.date))}</h2>
    ${m.file ? `<img class="preview" data-file="${esc(m.file)}" alt="">` : ''}
    <div class="chips wrap">${MEALS.map(([v, l]) => `<label class="chip"><input type="radio" name="meal" value="${v}" ${v === m.meal ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    ${m.file ? `<input name="note" value="${esc(m.note)}" placeholder="Nota (opcional)" autocomplete="off">` : `<textarea name="text" rows="3">${esc(m.text)}</textarea>`}
    <div class="row2">
      <button type="button" class="danger" data-action="food.delete" data-id="${m.id}">Eliminar</button>
      <button>Guardar cambios</button>
    </div>
  </form>
  ${analysisHTML(m)}`;
}

// ---------- análisis con Claude (Fase 3) ----------
const busy = new Map();   // id -> 'preguntas' | 'estimar'
const errors = new Map(); // id -> mensaje

async function imageForAPI(m) {
  if (!m.file) return null;
  let blob = await getFile(m.file);
  if (!blob && canUseStorage()) blob = await downloadFile(m.file);
  if (!blob) throw new Error('No encuentro la foto en este teléfono.');
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function runStep(id, paso) {
  const m = state.meals.find(x => x.id === id);
  if (!m || busy.has(id)) return;
  busy.set(id, paso);
  errors.delete(id);
  rerenderSheet();
  try {
    const imagen = await imageForAPI(m);
    const base = { paso, comida: mealLabel(m.meal), nota: m.note };
    if (imagen) base.imagen = imagen; else base.texto = m.text;
    if (paso === 'preguntas') {
      const r = await callFunction('analizar-comida', base);
      if (!r.es_comida) {
        errors.set(id, `No parece comida: ${r.descripcion}`);
      } else if (!r.preguntas.length) {
        m.draft = { descripcion: r.descripcion, preguntas: [] };
        save('meals');
        busy.delete(id);
        return runStep(id, 'estimar');
      } else {
        m.draft = { descripcion: r.descripcion, preguntas: r.preguntas };
        save('meals');
      }
    } else {
      const d = m.draft || { descripcion: '', preguntas: [] };
      const respuestas = d.respuestas || [];
      const r = await callFunction('analizar-comida', { ...base, descripcion: d.descripcion, preguntas: d.preguntas, respuestas });
      (m.analyses || (m.analyses = [])).push({ at: new Date().toISOString(), descripcion: d.descripcion, preguntas: d.preguntas, respuestas, resultado: r });
      delete m.draft;
      save('meals');
    }
  } catch (e) {
    errors.set(id, e.message || String(e));
  } finally {
    busy.delete(id);
    rerenderSheet();
    refresh();
  }
}

const rng = (r, u = '') => `${Math.round(r.min)}–${Math.round(r.max)}${u}`;
export function kcalLabel(m) {
  const a = m.analyses && m.analyses[m.analyses.length - 1];
  return a ? rng(a.resultado.calorias, ' kcal') : '';
}

function analysisHTML(m) {
  const id = m.id;
  const err = errors.get(id) ? `<p class="error">${esc(errors.get(id))}</p>` : '';
  if (busy.has(id)) {
    return `<div class="analysis"><p class="muted">${busy.get(id) === 'preguntas' ? (m.file ? 'Mirando la foto…' : 'Leyendo tu descripción…') : 'Calculando rangos…'}</p></div>`;
  }
  if (m.draft && m.draft.preguntas.length) {
    return `<div class="analysis">
      <p>${esc(m.draft.descripcion)}</p>
      ${m.draft.preguntas.map((q, i) => `<label class="field">${esc(q)}<input class="answer" data-i="${i}" autocomplete="off" placeholder="Toca el micrófono del teclado para dictar"></label>`).join('')}
      ${err}
      <div class="row2"><button data-action="food.estimate" data-id="${id}" data-skip="1">Saltar</button><button class="primary" data-action="food.estimate" data-id="${id}">Calcular</button></div>
    </div>`;
  }
  const list = m.analyses || [];
  const a = list[list.length - 1];
  if (a) {
    const r = a.resultado;
    return `<div class="analysis">
      <p>${esc(r.descripcion)}</p>
      <div class="kcal">${rng(r.calorias)} <small>kcal</small></div>
      <div class="macros"><span>Proteína<b>${rng(r.proteina_g, ' g')}</b></span><span>Carbos<b>${rng(r.carbohidratos_g, ' g')}</b></span><span>Grasa<b>${rng(r.grasa_g, ' g')}</b></span></div>
      <p class="muted small">Confianza ${esc(r.confianza)}. ${esc(r.notas)}</p>
      <p class="warn small">Es una estimación${m.file ? ' por foto' : ''}: las grasas (aceite, salsas, aderezos) suelen subestimarse.</p>
      ${err}
      ${state.favorites.some(f => f.from === id) ? '<p class="muted small">⭐ Guardada como frecuente</p>' : `<button class="block" data-action="fav.add" data-id="${id}">⭐ Guardar como comida frecuente</button>`}
      <button class="block" data-action="food.analyze" data-id="${id}">Pedir otra opinión${list.length > 1 ? ` (${list.length} hasta ahora)` : ''}</button>
    </div>`;
  }
  if (!cloudEnabled) return '';
  return `<div class="analysis">${err}<button class="block" data-action="food.analyze" data-id="${id}">Analizar con Claude</button></div>`;
}

registerScreens({ comida: { render: comidaScreen }, comidas: { tab: 'comida', render: comidaScreen }, metas: { tab: 'mas', render: goalsScreen } });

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
    refresh();
    syncPhotos();
    if (cloudEnabled && navigator.onLine) {
      openSheet(() => viewSheet(id));
      fillImages();
      runStep(id, 'preguntas');
    } else {
      closeSheet();
      toast('Foto guardada');
    }
  },
  'fav.add': d => {
    const m = state.meals.find(x => x.id === d.id);
    const a = m && m.analyses[m.analyses.length - 1];
    if (!a) return;
    const def = (m.text || a.resultado.descripcion || mealLabel(m.meal)).slice(0, 40);
    const name = prompt('Nombre de la comida frecuente', def);
    if (!name || !name.trim()) return;
    state.favorites.push({ id: uid(), name: name.trim(), meal: m.meal, from: m.id, resultado: a.resultado });
    save('favorites');
    rerenderSheet();
    toast('Guardada como frecuente');
  },
  'fav.use': d => {
    const f = state.favorites.find(x => x.id === d.id);
    if (!f || !writing) return;
    const meal = document.querySelector('#sheet input[name=meal]:checked')?.value || writing.meal;
    state.meals.push({
      id: uid(), date: writing.date, meal, note: '', text: f.name, file: null, uploaded: true, fav: f.id,
      createdAt: new Date().toISOString(), analyses: [{ at: new Date().toISOString(), descripcion: f.name, preguntas: [], respuestas: [], resultado: f.resultado }]
    });
    writing = null;
    save('meals');
    closeSheet();
    toast(`${f.name} registrada`);
    refresh();
  },
  'fav.rename': (d, el) => {
    const f = state.favorites.find(x => x.id === d.id);
    if (f && el.value.trim()) { f.name = el.value.trim(); save('favorites'); }
  },
  'fav.remove': d => {
    state.favorites = state.favorites.filter(x => x.id !== d.id);
    save('favorites');
    refresh();
  },
  'food.write': d => {
    writing = { meal: d.meal || guessMeal(), date: d.date || today() };
    openSheet(writeSheet);
    setTimeout(() => document.querySelector('#sheet textarea')?.focus(), 50);
  },
  'food.saveText': (d, form) => {
    const text = form.text.value.trim();
    if (!text || !writing) return;
    const id = uid();
    state.meals.push({
      id, date: writing.date, meal: form.querySelector('input[name=meal]:checked')?.value || writing.meal,
      note: '', text, file: null, uploaded: true, createdAt: new Date().toISOString(), analyses: []
    });
    writing = null;
    save('meals');
    refresh();
    if (cloudEnabled && navigator.onLine) {
      openSheet(() => viewSheet(id));
      runStep(id, 'preguntas');
    } else {
      closeSheet();
      toast('Comida guardada');
    }
  },
  'food.gallery': d => go('comida', { date: d.date }, { replace: document.body.dataset.screen === 'comida' }),
  'food.goal': (d, el) => {
    const v = parseInt(el.value, 10);
    if (isNaN(v) || v <= 0) { el.value = state.goals[d.k]; return; }
    state.goals[d.k] = v;
    save('goals');
  },
  'food.view': d => { openSheet(() => viewSheet(d.id)); fillImages(); },
  'food.update': (d, form) => {
    const m = state.meals.find(x => x.id === d.id);
    m.meal = form.querySelector('input[name=meal]:checked')?.value || m.meal;
    if (m.file) m.note = form.note.value.trim();
    else if (form.text.value.trim() && form.text.value.trim() !== m.text) {
      m.text = form.text.value.trim();
      m.analyses = [];
      delete m.draft;
      save('meals');
      refresh();
      if (cloudEnabled && navigator.onLine) { rerenderSheet(); runStep(m.id, 'preguntas'); return; }
    }
    save('meals');
    closeSheet();
    refresh();
  },
  'food.analyze': d => runStep(d.id, 'preguntas'),
  'food.estimate': d => {
    const m = state.meals.find(x => x.id === d.id);
    if (!m.draft) return;
    m.draft.respuestas = d.skip ? [] : [...document.querySelectorAll('#sheet .answer')].map(i => i.value.trim());
    save('meals');
    runStep(d.id, 'estimar');
  },
  'food.delete': async d => {
    const m = state.meals.find(x => x.id === d.id);
    if (!confirm(m.file ? '¿Eliminar esta foto?' : '¿Eliminar esta comida?')) return;
    state.meals = state.meals.filter(x => x.id !== d.id);
    save('meals');
    if (!m.file) { closeSheet(); refresh(); return; }
    await deleteFile(m.file);
    if (m.uploaded) localStorage.setItem(DEL_KEY, JSON.stringify([...pendingDeletes(), m.file]));
    closeSheet();
    refresh();
    syncPhotos();
  }
});
