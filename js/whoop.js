// Módulo Fase 4: WHOOP.
// whoop: {
//   connected, lastSync,
//   settings: { habitId, bedtime: 'HH:MM' },     // hábito que se marca solo y hora límite
//   days: { 'YYYY-MM-DD': { sleep: { bed, wake, hours, perf }, recovery: { score, hrv, rhr }, strain, kcal, workouts: [{ sport, strain, minutes, kcal }] } }
//   kcal = gasto total del día (ciclo de WHOOP, incluye metabolismo basal), convertido de kilojoules
// }
// Los tokens de WHOOP nunca llegan al teléfono: viven en la función 'whoop' de Supabase.

import { state, save, registerCollections } from './store.js';
import { registerScreens, registerActions, refresh, toast } from './ui.js';
import { addDays, esc, fmtShort, today } from './util.js';
import { callFunction, cloudEnabled, currentUser } from './cloud.js';
import { dayExtras, weekExtras, activeHabits } from './habits.js';
import { headerExtras } from './workout.js';

registerCollections({ whoop: { connected: false, lastSync: null, settings: { habitId: null, bedtime: '23:00' }, days: {} } });

const FN = 'whoop';
const KJ = 4.184; // kilojoules por kilocaloría
const W = () => state.whoop;

// ---------- normalizar datos ----------
// Hora local del registro usando su timezone_offset ("-05:00").
function local(iso, offset) {
  const m = /^([+-])(\d\d):(\d\d)$/.exec(offset || '+00:00') || ['', '+', '00', '00'];
  const mins = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  const d = new Date(new Date(iso).getTime() + mins * 60000);
  const s = d.toISOString();
  return { date: s.slice(0, 10), hh: d.getUTCHours(), mm: d.getUTCMinutes(), time: s.slice(11, 16) };
}
const dayOf = (days, k) => days[k] || (days[k] = {});

// El ciclo de WHOOP empieza al dormirse y cuenta para el día en que despiertas:
// si empezó de noche (18:00 o después) es del día siguiente; si no, de ese mismo día.
// No depende del sueño porque un ciclo recién empezado puede llegar sin él.
const NIGHT_H = 18;
function cycleDay(c) {
  const t = local(c.start, c.timezone_offset);
  return t.hh >= NIGHT_H ? addDays(t.date, 1) : t.date;
}

function merge(r) {
  const days = W().days;
  const touched = new Set();
  const sleepDay = {};
  for (const s of r.sleeps.filter(x => !x.nap)) {
    const wake = local(s.end, s.timezone_offset);
    const bed = local(s.start, s.timezone_offset);
    const sc = s.score && s.score.stage_summary;
    const hours = sc ? (sc.total_in_bed_time_milli - sc.total_awake_time_milli) / 3.6e6 : (new Date(s.end) - new Date(s.start)) / 3.6e6;
    const d = dayOf(days, wake.date);
    if (d.sleep && d.sleep.hours > hours && d.sleep.id !== s.id) continue; // nos quedamos con el sueño principal
    d.sleep = { id: s.id, bed: bed.time, bedDate: bed.date, bedH: bed.hh, wake: wake.time, hours, perf: s.score ? s.score.sleep_performance_percentage : null };
    sleepDay[s.id] = wake.date;
    touched.add(wake.date);
  }
  for (const c of r.cycles) {
    const k = cycleDay(c);
    if (c.score) {
      const d = dayOf(days, k);
      d.strain = c.score.strain;
      if (c.score.kilojoule != null) d.kcal = c.score.kilojoule / KJ;
    }
  }
  for (const rc of r.recoveries) {
    const k = sleepDay[rc.sleep_id];
    if (k && rc.score) dayOf(days, k).recovery = { score: rc.score.recovery_score, hrv: rc.score.hrv_rmssd_milli, rhr: rc.score.resting_heart_rate };
  }
  const wByDay = {};
  for (const w of r.workouts) {
    const k = local(w.start, w.timezone_offset).date;
    (wByDay[k] || (wByDay[k] = [])).push({ sport: w.sport_name, strain: w.score ? w.score.strain : null, kcal: w.score && w.score.kilojoule != null ? w.score.kilojoule / KJ : null, minutes: Math.round((new Date(w.end) - new Date(w.start)) / 60000) });
  }
  for (const [k, list] of Object.entries(wByDay)) dayOf(days, k).workouts = list;
  autoMark();
}

// Marca solo el hábito elegido si te acostaste antes de la hora límite.
// La noche cuenta para el día en que te acostaste (si fue después de medianoche, para el día anterior).
// Nunca quita una marca manual.
export const bedtimeHooks = []; // fn(fechaNoche) -> 'HH:MM' | null
function defaultHabit() {
  const h = activeHabits().find(x => /dormir/i.test(x.name));
  return h ? h.id : null;
}
function autoMark() {
  const st = W().settings;
  const habitId = st.habitId === null ? defaultHabit() : st.habitId;
  if (!habitId) return;
  // Hora límite: la del bloque "Dormir" del horario si existe para esa noche, si no la de ajustes.
  const limitFor = night => {
    const v = bedtimeHooks.map(f => f(night)).find(Boolean) || st.bedtime || '23:00';
    const [th, tm] = v.split(':').map(Number);
    return (th < 12 ? th + 24 : th) * 60 + tm;
  };
  let changed = false;
  for (const d of Object.values(W().days)) {
    if (!d.sleep || d.sleep.bedH === undefined) continue;
    const [bh, bm] = d.sleep.bed.split(':').map(Number);
    const night = bh < 12 ? addDays(d.sleep.bedDate, -1) : d.sleep.bedDate;
    const mins = (bh < 12 ? bh + 24 : bh) * 60 + bm;
    const logs = state.habitLogs[night] || {};
    const early = mins <= limitFor(night);
    if (early && !logs[habitId]) {
      state.habitLogs[night] = { ...logs, [habitId]: 'whoop' };
      changed = true;
    } else if (!early && logs[habitId] === 'whoop') {
      delete logs[habitId];
      if (!Object.keys(logs).length) delete state.habitLogs[night];
      changed = true;
    }
  }
  if (changed) save('habitLogs');
}

// ---------- sincronizar ----------
let syncing = false;
export async function syncWhoop({ force = false } = {}) {
  if (!cloudEnabled || !currentUser() || !navigator.onLine || syncing) return;
  const w = W();
  if (!w.connected && !force) return;
  if (!force && w.v >= 2 && w.lastSync && Date.now() - new Date(w.lastSync).getTime() < 30 * 60000) return;
  syncing = true;
  try {
    // v2: se agregaron calorías; la primera vez se vuelven a traer los últimos 30 días.
    const since = w.lastSync && w.v >= 2 ? new Date(new Date(w.lastSync).getTime() - 3 * 86400000).toISOString() : undefined;
    const r = await callFunction(FN, { action: 'sync', since });
    w.connected = Boolean(r.connected);
    if (r.connected) {
      merge(r);
      w.lastSync = new Date().toISOString();
      w.v = 2;
    }
    save('whoop');
    refresh();
  } catch (e) {
    console.warn('whoop', e);
    if (force) toast('Whoop: ' + e.message);
  } finally {
    syncing = false;
  }
}

// Vuelta desde la autorización de WHOOP (?whoop=ok|error).
export function handleReturn() {
  const p = new URLSearchParams(location.search);
  const v = p.get('whoop');
  if (!v) return;
  history.replaceState(null, '', location.pathname);
  if (v === 'ok') {
    W().connected = true;
    save('whoop');
    toast('Whoop conectado');
    syncWhoop({ force: true });
  } else {
    toast('No se pudo conectar Whoop');
  }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncWhoop(); });

// Calorías quemadas (gasto total del día según WHOOP), o null si no hay dato.
export function burnedOn(date) {
  if (!W().connected) return null;
  const d = W().days[date];
  return d && d.kcal != null ? d.kcal : null;
}

// ---------- vistas ----------
const recColor = s => s >= 67 ? 'good' : s >= 34 ? 'mid' : 'low';
const fmtH = h => `${Math.floor(h)} h ${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

dayExtras.push(date => {
  if (!W().connected) return '';
  const d = W().days[date];
  if (!d) return '';
  const cells = [];
  if (d.recovery) cells.push(`<div class="stat ${recColor(d.recovery.score)}"><small>Recovery</small><b>${Math.round(d.recovery.score)}%</b></div>`);
  if (d.sleep) cells.push(`<div class="stat"><small>Sueño</small><b>${fmtH(d.sleep.hours)}</b>${d.sleep.perf != null ? `<small>${Math.round(d.sleep.perf)}%</small>` : ''}</div>`);
  if (d.kcal != null) cells.push(`<div class="stat"><small>Quemadas</small><b>${Math.round(d.kcal).toLocaleString('es-MX')}</b><small>kcal</small></div>`);
  else if (d.strain != null) cells.push(`<div class="stat"><small>Strain</small><b>${d.strain.toFixed(1)}</b></div>`);
  const w = (d.workouts || []).map(x => `${esc(x.sport)} ${x.minutes} min${x.kcal != null ? ` · ${Math.round(x.kcal)} kcal` : ''}`).join(' · ');
  return `<div class="whoop-row">${cells.join('')}</div>${w ? `<p class="muted small whoop-w">Entrenos Whoop: ${w}</p>` : ''}`;
});

headerExtras.push(() => {
  if (!W().connected) return '';
  const d = W().days[today()];
  if (!d) return '';
  const w = (d.workouts || []);
  return `<div class="card whoop-ent">
    <div class="whoop-row">
      ${d.kcal != null ? `<div class="stat"><small>Quemadas hoy</small><b>${Math.round(d.kcal)}</b><small>kcal</small></div>` : ''}
      ${d.strain != null ? `<div class="stat"><small>Strain</small><b>${d.strain.toFixed(1)}</b></div>` : ''}
      ${d.recovery ? `<div class="stat ${recColor(d.recovery.score)}"><small>Recovery</small><b>${Math.round(d.recovery.score)}%</b></div>` : ''}
    </div>
    ${w.length ? `<p class="muted small whoop-w">${w.map(x => `${esc(x.sport)} · ${x.minutes} min${x.kcal != null ? ` · ${Math.round(x.kcal)} kcal` : ''}`).join('<br>')}</p>` : ''}
  </div>`;
});

weekExtras.push(days => {
  if (!W().connected) return '';
  const ds = days.map(k => W().days[k]).filter(Boolean);
  const sl = ds.filter(d => d.sleep).map(d => d.sleep.hours);
  const rc = ds.filter(d => d.recovery).map(d => d.recovery.score);
  const kc = ds.filter(d => d.kcal != null).map(d => d.kcal);
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
  return (sl.length ? `<div class="summary-line"><span>Sueño promedio (Whoop)</span><b>${fmtH(avg(sl))}</b></div>` : '') +
    (rc.length ? `<div class="summary-line"><span>Recovery promedio</span><b>${Math.round(avg(rc))}%</b></div>` : '') +
    (kc.length ? `<div class="summary-line"><span>Calorías quemadas por día (Whoop)</span><b>${Math.round(avg(kc)).toLocaleString('es-MX')} kcal</b></div>` : '');
});

function whoopScreen() {
  const w = W();
  if (!cloudEnabled) return '<p class="muted">Whoop requiere iniciar sesión.</p>';
  const habitId = w.settings.habitId === null ? defaultHabit() : w.settings.habitId;
  const opts = `<option value="">Ninguno</option>` + activeHabits().map(h => `<option value="${h.id}" ${h.id === habitId ? 'selected' : ''}>${esc(h.name)}</option>`).join('');
  return `
    <div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Whoop</h1></div>
    ${w.connected ? `
      <p>Conectado.${w.lastSync ? ` Última sincronización: ${esc(fmtShort(w.lastSync.slice(0, 10)))} ${esc(new Date(w.lastSync).toTimeString().slice(0, 5))}.` : ''}</p>
      <button class="primary block" data-action="whoop.sync">Sincronizar ahora</button>
      <section><h2>Marcar automáticamente</h2>
        <label class="field">Hábito<select data-change="whoop.habit">${opts}</select></label>
        <label class="field">Si me acuesto antes de<input type="time" value="${esc(w.settings.bedtime)}" data-change="whoop.bedtime"></label>
        <p class="muted small">Solo marca, nunca desmarca lo que marcaste tú.</p>
      </section>
      <button class="block danger" data-action="whoop.disconnect">Desconectar Whoop</button>`
    : `<p class="muted">Conecta tu Whoop para ver sueño, recovery, strain y entrenos junto a tus hábitos.</p>
      <button class="primary block" data-action="whoop.connect">Conectar Whoop</button>`}`;
}

registerScreens({ whoop: { tab: 'mas', render: whoopScreen } });

registerActions({
  'whoop.connect': async () => {
    try {
      const r = await callFunction(FN, { action: 'start' });
      location.href = r.url;
    } catch (e) {
      toast('Whoop: ' + e.message);
    }
  },
  'whoop.sync': () => syncWhoop({ force: true }).then(() => toast('Whoop sincronizado')),
  'whoop.disconnect': async () => {
    if (!confirm('¿Desconectar Whoop? Los datos ya traídos se conservan.')) return;
    try { await callFunction(FN, { action: 'disconnect' }); } catch (e) { console.warn(e); }
    W().connected = false;
    save('whoop');
    refresh();
  },
  'whoop.habit': (d, el) => { W().settings.habitId = el.value; save('whoop'); autoMark(); },
  'whoop.bedtime': (d, el) => { if (el.value) { W().settings.bedtime = el.value; save('whoop'); autoMark(); } }
});
