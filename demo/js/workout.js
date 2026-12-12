// Módulo B: entrenamiento.
// exercises: [{ id, name, archived }]
// routine:   formato anterior por día de la semana (solo se lee una vez para migrar a training)
// training:  { routines: [{ id, name, warmup, items: [{ id, exerciseId, sets, repMin, repMax, rest, note }] }],
//              cycle: [routineId...],      // orden del ciclo; toca la siguiente a la última que hiciste
//              restDays: [0],              // días de descanso (0 = domingo); igual puedes entrenar
//              legacy: { day: routineId },  // sesiones viejas guardadas por día de la semana
//              activities: ['Pádel', ...], log: [{ id, date, name }],  // actividades sueltas
//              habitId }                   // hábito que se marca solo (null = automático, '' = ninguno)
// sessions:  [{ id, date, routineId, day?, startedAt, endedAt }]
// sets:      [{ id, sessionId, exerciseId, date, n, weight, reps, at }]   (peso en libras)

import { state, save, registerCollections, uid } from './store.js';
import { registerScreens, registerActions, refresh, go, back, render, toast, onAfterRender, openSheet, closeSheet } from './ui.js';
import { today, addDays, dow, DAYS_LETTER, DAYS_LONG, fmtShort, fmtLong, esc, fmtSecs } from './util.js';
import { weekExtras, activeHabits, streakSkips } from './habits.js';

const WEIGHT_STEP = 5;

// Otros módulos (Whoop) pueden mostrar algo arriba de la pantalla Entreno.
export const headerExtras = [];

const LIBRARY = [
  'Press banca con barra', 'Press inclinado con mancuernas', 'Press militar con mancuernas', 'Elevaciones laterales',
  'Cruce de poleas', 'Extensión de tríceps en polea', 'Jalón al pecho', 'Remo con barra', 'Remo sentado en polea',
  'Face pull', 'Curl con barra', 'Curl martillo', 'Sentadilla con barra', 'Peso muerto rumano', 'Prensa de piernas',
  'Curl femoral', 'Extensión de cuádriceps', 'Elevación de talones', 'Fondos en paralelas', 'Dominadas',
  'Pájaros con mancuernas', 'Zancadas con mancuernas', 'Hip thrust', 'Plancha'
];
// [nombre, series, repMin, repMax, descanso]
const PLAN = {
  push: ['Pecho / Hombro / Tríceps', [
    ['Press banca con barra', 4, 6, 8, 120], ['Press inclinado con mancuernas', 3, 8, 10, 90],
    ['Press militar con mancuernas', 3, 8, 10, 90], ['Elevaciones laterales', 3, 12, 15, 60],
    ['Cruce de poleas', 3, 12, 15, 60], ['Extensión de tríceps en polea', 3, 10, 12, 60]]],
  pull: ['Espalda / Bíceps / Hombro posterior', [
    ['Jalón al pecho', 4, 8, 10, 90], ['Remo con barra', 3, 8, 10, 90], ['Remo sentado en polea', 3, 10, 12, 75],
    ['Face pull', 3, 12, 15, 60], ['Curl con barra', 3, 8, 10, 60], ['Curl martillo', 3, 10, 12, 60]]],
  legs: ['Pierna', [
    ['Sentadilla con barra', 4, 6, 8, 150], ['Peso muerto rumano', 3, 8, 10, 120], ['Prensa de piernas', 3, 10, 12, 90],
    ['Curl femoral', 3, 10, 12, 60], ['Extensión de cuádriceps', 3, 12, 15, 60], ['Elevación de talones', 3, 12, 15, 60]]]
};
const WARMUP = '5 min de cardio suave + 2 series ligeras del primer ejercicio';

let seededExercises = null;
function seedExercises() {
  seededExercises = LIBRARY.map((name, i) => ({ id: 'e' + i, name, archived: false }));
  return seededExercises;
}
function seedRoutine() {
  const ex = seededExercises || seedExercises();
  const idOf = name => ex.find(e => e.name === name).id;
  const make = key => ({
    name: PLAN[key][0], warmup: WARMUP,
    items: PLAN[key][1].map(([n, sets, repMin, repMax, rest]) => ({ id: uid(), exerciseId: idOf(n), sets, repMin, repMax, rest, note: '' }))
  });
  return { days: { 1: make('push'), 2: make('pull'), 3: make('legs'), 4: make('push'), 5: make('pull'), 6: make('legs'), 0: { name: 'Descanso', warmup: '', items: [] } } };
}

registerCollections({ exercises: seedExercises, routine: seedRoutine, training: {}, sessions: [], sets: [] });

// ---------- rutinas, ciclo y actividades ----------
const DEFAULT_ACTS = ['Pádel', 'Golf', 'Correr', 'Caminar'];
function T() {
  const t = state.training;
  if (t.routines) return t;
  // Migración: convierte la rutina por día de la semana en rutinas guardadas + ciclo.
  const routines = [], cycle = [], restDays = [], legacy = {}, keys = [];
  const days = (state.routine && state.routine.days) || {};
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    const p = days[d];
    if (!p || !p.items || !p.items.length) { restDays.push(d); continue; }
    const key = p.name + '|' + p.items.map(i => i.exerciseId).join(',');
    let i = keys.indexOf(key);
    if (i === -1) {
      keys.push(key);
      routines.push({ id: uid(), name: p.name || DAYS_LONG[d], warmup: p.warmup || '', items: p.items.map(x => ({ ...x })) });
      i = routines.length - 1;
      cycle.push(routines[i].id);
    }
    legacy[d] = routines[i].id;
  }
  Object.assign(t, { routines, cycle, restDays, legacy, activities: DEFAULT_ACTS.slice(), log: [], habitId: null });
  save('training');
  return t;
}
const routineById = id => T().routines.find(r => r.id === id);
const REST = { name: 'Descanso', warmup: '', items: [] };
const dayPlan = rid => routineById(rid) || REST;
const sessRid = s => s.routineId || (T().legacy || {})[s.day];
const hasSets = s => state.sets.some(x => x.sessionId === s.id);
const byTime = (a, b) => (a.date + (a.startedAt || '')).localeCompare(b.date + (b.startedAt || ''));

// La siguiente rutina del ciclo según lo último que entrenaste antes de "before".
// Si faltas un día no se salta nada: sigue donde te quedaste.
function nextInCycle(before) {
  const t = T();
  if (!t.cycle.length) return null;
  const past = state.sessions.filter(s => s.date < before && t.cycle.includes(sessRid(s)) && hasSets(s)).sort(byTime);
  const last = past[past.length - 1];
  return last ? t.cycle[(t.cycle.indexOf(sessRid(last)) + 1) % t.cycle.length] : t.cycle[0];
}
// Qué toca un día: lo que ya hiciste ese día, o la siguiente del ciclo. rest = día de descanso / sin entreno.
export function todayPlan() { return planFor(today()); }
function planFor(d) {
  const done = state.sessions.filter(s => s.date === d && hasSets(s)).sort(byTime);
  if (done.length) return { rid: sessRid(done[done.length - 1]), rest: false };
  const rid = nextInCycle(d);
  return { rid, rest: !rid || d < today() || T().restDays.includes(dow(d)) };
}

// Hábito de ejercicio que se marca solo al registrar una serie o una actividad.
function exHabitId() {
  const t = T();
  const list = activeHabits();
  if (t.habitId === '') return null;
  if (t.habitId && list.some(h => h.id === t.habitId)) return t.habitId;
  const h = list.find(x => /ejercicio|entren|gym|gimnasio/i.test(x.name));
  return h ? h.id : null;
}
function syncExHabit(date) {
  const hid = exHabitId();
  if (!hid) return;
  const active = state.sessions.some(s => s.date === date && hasSets(s)) || T().log.some(x => x.date === date);
  const logs = state.habitLogs[date] || {};
  if (active && !logs[hid]) {
    state.habitLogs[date] = { ...logs, [hid]: 'entreno' };
    save('habitLogs');
  } else if (!active && logs[hid] === 'entreno') {
    delete logs[hid];
    if (!Object.keys(logs).length) delete state.habitLogs[date];
    save('habitLogs');
  }
}

// ---------- racha de entreno ----------
// Cuenta días seguidos con entreno (gym o actividad). Los días de descanso no la rompen;
// si entrenas en un día de descanso, también suma. Si hoy aún no entrenas, cuenta desde ayer.
const trainedOn = d => state.sessions.some(s => s.date === d && hasSets(s)) || T().log.some(x => x.date === d);
const restOn = d => T().restDays.includes(dow(d));
function firstTrainDate() {
  const ds = state.sessions.filter(hasSets).map(s => s.date).concat(T().log.map(x => x.date));
  return ds.length ? ds.reduce((a, b) => (a < b ? a : b)) : null;
}
export function trainStreak() {
  const first = firstTrainDate();
  if (!first) return { now: 0, best: 0 };
  const t0 = today();
  let now = 0;
  let d = trainedOn(t0) ? t0 : addDays(t0, -1);
  while (d >= first) {
    if (trainedOn(d)) now++;
    else if (!restOn(d)) break;
    d = addDays(d, -1);
  }
  let best = 0, cur = 0;
  for (d = first; d <= t0; d = addDays(d, 1)) {
    if (trainedOn(d)) { cur++; best = Math.max(best, cur); } else if (!restOn(d) && d !== t0) cur = 0;
  }
  return { now, best };
}
function streakHTML() {
  const { now, best } = trainStreak();
  if (!best) return '';
  return `<p class="streak">🔥 Racha de entreno: <b>${now} día${now === 1 ? '' : 's'}</b>${best > now ? ` <span class="muted">· récord ${best}</span>` : now > 1 ? ' <span class="muted">· tu récord</span>' : ''}</p>`;
}
// El hábito de ejercicio tampoco pierde la racha en días de descanso.
streakSkips.push((hid, d) => hid === exHabitId() && restOn(d));

function activitiesHTML(d = today()) {
  const t = T();
  if (!t.activities.length) return '';
  const done = t.log.filter(x => x.date === d);
  return `<div class="acts"><p class="muted small">¿Otra actividad ${d === today() ? 'hoy' : 'ese día'}?</p><div class="chips wrap">${t.activities.map(a => {
    const on = done.some(x => x.name === a);
    return `<button class="chip ${on ? 'on' : ''}" data-action="act.toggle" data-date="${d}" data-name="${esc(a)}">${on ? '✓ ' : ''}${esc(a)}</button>`;
  }).join('')}</div></div>`;
}

// ---------- consultas ----------
const exName = id => (state.exercises.find(e => e.id === id) || { name: '¿?' }).name;

function sessionFor(date, rid) {
  return state.sessions.find(s => s.date === date && sessRid(s) === rid);
}
function setsOf(sessionId, exerciseId) {
  return state.sets.filter(s => s.sessionId === sessionId && s.exerciseId === exerciseId).sort((a, b) => a.n - b.n);
}
// Sesiones anteriores de un ejercicio (más reciente primero), cada una = array de series.
function pastGroups(exerciseId, excludeSessionId) {
  const by = new Map();
  for (const s of state.sets) {
    if (s.exerciseId !== exerciseId || s.sessionId === excludeSessionId) continue;
    if (!by.has(s.sessionId)) by.set(s.sessionId, []);
    by.get(s.sessionId).push(s);
  }
  return [...by.values()].map(g => g.sort((a, b) => a.n - b.n))
    .sort((a, b) => (b[0].date + b[0].at).localeCompare(a[0].date + a[0].at));
}
// Sugerencia: tope del rango en todas las series, en las 2 últimas sesiones, con el mismo peso.
function suggestion(item, excludeSessionId) {
  const g = pastGroups(item.exerciseId, excludeSessionId).slice(0, 2);
  if (g.length < 2) return null;
  const w = g[0][0].weight;
  const ok = g.every(sets => sets.length >= item.sets && sets.every(s => s.weight === w && s.reps >= item.repMax));
  return ok ? { from: w, to: w + WEIGHT_STEP, reps: item.repMax } : null;
}
const fmtSets = sets => sets.map(s => `${s.weight}×${s.reps}`).join(' · ');

// ---------- estado de la pantalla Entrenar ----------
const ws = { today: null, date: null, rid: null, rest: false, step: 0, draft: null };
function steps(plan) {
  return (plan.warmup ? [{ warmup: true }] : []).concat(plan.items);
}
function selectDate(date) {
  const tp = planFor(date);
  ws.today = today();
  ws.date = date;
  ws.rest = tp.rest;
  resetWorkout(tp.rid);
}
function resetWorkout(rid) {
  ws.rid = rid;
  ws.draft = null;
  const plan = dayPlan(rid);
  const st = steps(plan);
  const sess = sessionFor(ws.date, rid);
  ws.step = 0;
  if (sess) {
    // Retomar en el primer ejercicio sin terminar.
    const i = st.findIndex(it => !it.warmup && setsOf(sess.id, it.exerciseId).length < it.sets);
    ws.step = i === -1 ? Math.max(0, st.length - 1) : i;
  }
}

function prefill(item, sess) {
  const done = sess ? setsOf(sess.id, item.exerciseId) : [];
  const n = done.length + 1;
  const last = pastGroups(item.exerciseId, sess && sess.id)[0] || [];
  const ref = last.find(s => s.n === n) || last[last.length - 1];
  const prev = done[done.length - 1];
  return {
    weight: prev ? prev.weight : ref ? ref.weight : 0,
    reps: ref ? ref.reps : item.repMax
  };
}

// Últimos 7 días: qué rutina o actividad hiciste cada día. Tocar un día lo abre para ver o editar.
const shortName = n => n.split(/[\/·,(]/)[0].trim();
function weekStrip() {
  const t0 = today();
  const cells = Array.from({ length: 7 }, (_, i) => addDays(t0, i - 6)).map(d => {
    const done = state.sessions.filter(s => s.date === d && hasSets(s)).map(s => routineById(sessRid(s))).filter(Boolean).map(r => shortName(r.name));
    const acts = T().log.filter(x => x.date === d).map(x => x.name);
    const label = [...new Set(done)].concat(acts).join(' + ');
    const rest = !label && T().restDays.includes(dow(d));
    return `<button class="wday ${d === ws.date ? 'on' : ''} ${label ? 'did' : ''}" data-action="wk.date" data-date="${d}">
      <span class="wl">${d === t0 ? 'Hoy' : DAYS_LETTER[dow(d)] + ' ' + Number(d.slice(8))}</span><span class="wr">${label ? esc(label) : rest ? 'desc.' : '—'}</span></button>`;
  }).join('');
  return `<div class="wstrip">${cells}</div>`;
}

function workoutScreen() {
  if (ws.today !== today()) selectDate(today());
  const isToday = ws.date === today();
  const extras = (isToday ? headerExtras.map(f => f()).join('') : '') + streakHTML() + weekStrip();
  if (!T().routines.length) {
    return `${extras}<div class="empty"><h1>Sin rutinas</h1><p class="muted">Crea una en ⚙ → Rutinas.</p></div>${activitiesHTML(ws.date)}`;
  }
  if (ws.rest) {
    const nxt = routineById(ws.rid);
    return `${extras}<div class="empty">${isToday ? `<h1>Hoy toca descanso</h1>
      ${nxt ? `<p class="muted">Lo siguiente en tu ciclo es <b>${esc(nxt.name)}</b>.</p><button class="primary" data-action="wk.train">Entrenar de todas formas</button>` : ''}`
      : `<h1>No registraste entreno</h1><p class="muted">${esc(fmtLong(ws.date))}</p>${nxt ? `<button class="primary" data-action="wk.train">Registrar ${esc(nxt.name)}</button>` : ''}`}
      <button class="link" data-action="wk.pick">Elegir otra rutina</button></div>${activitiesHTML(ws.date)}`;
  }
  const plan = dayPlan(ws.rid);
  const st = steps(plan);
  const sess = sessionFor(ws.date, ws.rid);
  const isNext = isToday && ws.rid === todayPlan().rid;
  const header = `${extras}<p class="eyebrow wk-title">${isToday ? (isNext ? 'Toca hoy' : 'Elegiste') : esc(fmtLong(ws.date))} · ${esc(plan.name)} <button class="link inline" data-action="wk.pick">cambiar</button></p>`;

  if (!plan.items.length) {
    return `${header}<div class="empty"><h1>Rutina vacía</h1><p class="muted">Agrégale ejercicios en ⚙ → Rutinas.</p></div>${activitiesHTML(ws.date)}`;
  }
  ws.step = Math.min(ws.step, st.length - 1);
  const it = st[ws.step];
  const exCount = plan.items.length;
  const nav = `<div class="row2">
      <button data-action="wk.step" data-dir="-1" ${ws.step === 0 ? 'disabled' : ''}>‹ Anterior</button>
      ${ws.step < st.length - 1 ? `<button data-action="wk.step" data-dir="1">Siguiente ›</button>` : `<button class="primary" data-action="wk.finish">Terminar</button>`}
    </div>`;
  const dots = `<div class="dots">${st.map((s, i) => {
    const full = !s.warmup && sess && setsOf(sess.id, s.exerciseId).length >= s.sets;
    return `<button class="dot ${i === ws.step ? 'on' : ''} ${full ? 'full' : ''}" data-action="wk.goto" data-i="${i}" aria-label="Paso ${i + 1}"></button>`;
  }).join('')}</div>`;

  if (it.warmup) {
    return `${header}${dots}
      <div class="card wk-card"><p class="eyebrow">Paso 1 · Calentamiento</p><h1>Calentamiento</h1><p class="big-note">${esc(plan.warmup)}</p>
      <button class="primary block" data-action="wk.step" data-dir="1">Listo, empezar</button></div>${activitiesHTML(ws.date)}`;
  }

  const done = sess ? setsOf(sess.id, it.exerciseId) : [];
  const last = pastGroups(it.exerciseId, sess && sess.id)[0];
  const sug = suggestion(it, sess && sess.id);
  if (!ws.draft) ws.draft = prefill(it, sess);
  const idx = plan.items.indexOf(it) + 1;

  let rows = done.map(s => `<div class="set done"><span class="n">${s.n}</span><span class="v">${s.weight} lb × ${s.reps}</span>
      <button class="icon small" data-action="wk.unset" data-id="${s.id}" aria-label="Borrar serie">✕</button></div>`).join('');
  const nextN = done.length + 1;
  const extra = nextN > it.sets;
  rows += `<div class="set current ${extra ? 'extra' : ''}">
      <span class="n">${nextN}</span>
      <div class="stepper"><button data-action="wk.adj" data-f="weight" data-d="-${WEIGHT_STEP}">−</button>
        <input inputmode="decimal" value="${ws.draft.weight}" data-change="wk.input" data-f="weight" aria-label="Peso"><span class="unit">lb</span>
        <button data-action="wk.adj" data-f="weight" data-d="${WEIGHT_STEP}">+</button></div>
      <div class="stepper"><button data-action="wk.adj" data-f="reps" data-d="-1">−</button>
        <input inputmode="numeric" value="${ws.draft.reps}" data-change="wk.input" data-f="reps" aria-label="Repeticiones"><span class="unit">reps</span>
        <button data-action="wk.adj" data-f="reps" data-d="1">+</button></div>
      <button class="${extra ? '' : 'primary'} log" data-action="wk.log">${extra ? '+ Serie extra' : '✓ Registrar serie'}</button>
    </div>`;
  for (let n = nextN + 1; n <= it.sets; n++) rows += `<div class="set pending"><span class="n">${n}</span><span class="v muted">pendiente</span></div>`;

  return `${header}${dots}
    <div class="card wk-card">
      <div class="ex-head">
        <button class="icon arrow" data-action="wk.step" data-dir="-1" ${ws.step === 0 ? 'disabled' : ''} aria-label="Ejercicio anterior">‹</button>
        <div class="grow"><p class="eyebrow">Ejercicio ${idx} de ${exCount}</p><h1>${esc(exName(it.exerciseId))}</h1></div>
        <button class="icon arrow" data-action="wk.step" data-dir="1" ${ws.step >= st.length - 1 ? 'disabled' : ''} aria-label="Siguiente ejercicio">›</button>
      </div>
      <p class="target">${it.sets}×${it.repMin}${it.repMax !== it.repMin ? '-' + it.repMax : ''} · descanso ${it.rest} s</p>
      ${it.note ? `<p class="note">${esc(it.note)}</p>` : ''}
      <p class="last">${last ? `Última vez (${esc(fmtShort(last[0].date))}): <b>${fmtSets(last)}</b>` : 'Primera vez: elige un peso cómodo.'}</p>
      ${sug ? `<p class="suggest">Completaste ${sug.reps} reps en todas las series 2 sesiones seguidas con ${sug.from} lb. Puedes probar <b>${sug.to} lb</b>.</p>` : ''}
      <div class="sets">${rows}</div>
      <button class="link" data-action="wk.history" data-id="${it.exerciseId}">Ver historial</button>
    </div>
    ${nav}${ws.step === st.length - 1 ? activitiesHTML(ws.date) : ''}`;
}

function pickSheet() {
  const t = T();
  const next = todayPlan().rid;
  const order = [...t.cycle.map(routineById).filter(Boolean), ...t.routines.filter(r => !t.cycle.includes(r.id))];
  return `<div class="sheet-form"><h2>¿Qué rutina hoy?</h2><div class="menu">${order.map(r => `<button data-action="wk.choose" data-rid="${r.id}">${esc(r.name)}<small>${r.id === next ? 'siguiente en el ciclo · ' : t.cycle.includes(r.id) ? '' : 'fuera del ciclo · '}${r.items.length} ejercicios</small></button>`).join('')}</div></div>`;
}

// Deslizar a la izquierda/derecha sobre la tarjeta cambia de ejercicio.
let touch = null;
document.addEventListener('touchstart', e => {
  const card = e.target.closest && e.target.closest('.wk-card');
  touch = card && !e.target.closest('input') && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
}, { passive: true });
document.addEventListener('touchend', e => {
  if (!touch || document.body.dataset.screen !== 'entrenar') return;
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
  touch = null;
  if (Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy)) return;
  const max = steps(dayPlan(ws.rid)).length - 1;
  const next = ws.step + (dx < 0 ? 1 : -1);
  if (next < 0 || next > max) return;
  ws.step = next;
  ws.draft = null;
  render();
}, { passive: true });

// ---------- cronómetro de descanso (calculado con la hora de fin) ----------
const TIMER_KEY = 'habitos-demo-timer';
let timer = JSON.parse(localStorage.getItem(TIMER_KEY) || 'null');
let audio = null;
function unlockAudio() {
  if (!audio) {
    try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* sin audio */ }
  }
  if (audio && audio.state === 'suspended') audio.resume();
}
function beep() {
  if (!audio) return;
  [0, 0.35, 0.7].forEach(t => {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.4, audio.currentTime + t);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + t + 0.25);
    o.connect(g).connect(audio.destination);
    o.start(audio.currentTime + t);
    o.stop(audio.currentTime + t + 0.3);
  });
}
function startTimer(secs) {
  timer = { endAt: Date.now() + secs * 1000, total: secs };
  localStorage.setItem(TIMER_KEY, JSON.stringify(timer));
  tick();
}
function stopTimer() {
  timer = null;
  localStorage.removeItem(TIMER_KEY);
  tick();
}
function tick() {
  const bar = document.getElementById('timer');
  if (!bar) return;
  if (!timer) { bar.hidden = true; return; }
  const left = (timer.endAt - Date.now()) / 1000;
  if (left <= 0) {
    if (!timer.fired) {
      timer.fired = true;
      if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 400]);
      beep();
    }
    if (left < -4) return stopTimer();
    bar.hidden = false;
    bar.classList.add('finished');
    bar.querySelector('.t').textContent = '¡A la siguiente serie!';
    return;
  }
  bar.hidden = false;
  bar.classList.remove('finished');
  bar.querySelector('.t').textContent = `Descanso ${fmtSecs(left)}`;
  bar.querySelector('.fill').style.width = `${100 * (1 - left / timer.total)}%`;
}
setInterval(tick, 250);
document.addEventListener('visibilitychange', tick);
document.addEventListener('pointerdown', unlockAudio, { capture: true });
onAfterRender(tick);

// ---------- historial por ejercicio ----------
function lineChart(values, labels, unit) {
  if (!values.length) return '';
  const W = 320, H = 140, P = 28;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const x = i => values.length === 1 ? W / 2 : P + (i * (W - 2 * P)) / (values.length - 1);
  const y = v => H - P - ((v - min) / span) * (H - 2 * P);
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const dots = values.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3.5"/>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img">
    <text x="4" y="${y(max) + 4}" class="ax">${max}</text>${max !== min ? `<text x="4" y="${y(min) + 4}" class="ax">${min}</text>` : ''}
    <polyline points="${pts}"/>${dots}
    <text x="${P}" y="${H - 6}" class="ax">${esc(labels[0])}</text>
    <text x="${W - P}" y="${H - 6}" class="ax" text-anchor="end">${esc(labels[labels.length - 1])}</text>
    <text x="${W - 4}" y="12" class="ax" text-anchor="end">${unit}</text></svg>`;
}

function historyScreen({ id }) {
  const groups = pastGroups(id).slice().reverse(); // más antigua primero
  const top = groups.map(g => Math.max(...g.map(s => s.weight)));
  const repsAtTop = groups.map((g, i) => Math.max(...g.filter(s => s.weight === top[i]).map(s => s.reps)));
  const labels = groups.map(g => fmtShort(g[0].date));
  const list = groups.slice().reverse().map(g => `<div class="hist-row"><span>${esc(fmtShort(g[0].date))}</span><b>${fmtSets(g)}</b></div>`).join('');
  return `
    <div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>${esc(exName(id))}</h1></div>
    ${groups.length ? `
      <section><h2>Peso máximo</h2>${lineChart(top, labels, 'lb')}</section>
      <section><h2>Reps con ese peso</h2>${lineChart(repsAtTop, labels, 'reps')}</section>
      <section><h2>Sesiones</h2>${list}</section>` : '<p class="muted">Aún no hay series registradas.</p>'}`;
}

// ---------- editor de rutina y biblioteca ----------
function exerciseOptions(selected) {
  return state.exercises.filter(e => !e.archived || e.id === selected).slice().sort((a, b) => a.name.localeCompare(b.name, 'es'))
    .map(e => `<option value="${e.id}" ${e.id === selected ? 'selected' : ''}>${esc(e.name)}</option>`).join('');
}
function planScreen() {
  const t = T();
  const name = id => (routineById(id) || { name: '¿?' }).name;
  const cyc = t.cycle.map((id, i) => `<div class="edit-row"><span class="num">${i + 1}</span><span class="grow">${esc(name(id))}</span>
      <button class="icon small" data-action="pl.move" data-i="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Subir">↑</button>
      <button class="icon small" data-action="pl.move" data-i="${i}" data-dir="1" ${i === t.cycle.length - 1 ? 'disabled' : ''} aria-label="Bajar">↓</button>
      <button class="icon small" data-action="pl.out" data-i="${i}" aria-label="Quitar del ciclo">✕</button></div>`).join('');
  const notIn = t.routines.filter(r => !t.cycle.includes(r.id));
  const rest = [1, 2, 3, 4, 5, 6, 0].map(d => `<button class="chip ${t.restDays.includes(d) ? 'on' : ''}" data-action="pl.rest" data-day="${d}">${DAYS_LETTER[d]}</button>`).join('');
  const hid = exHabitId();
  return `<div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Rutinas</h1></div>
    <section><h2>Ciclo</h2>
      <p class="muted small">Cada día toca la siguiente del ciclo. Si faltas un día no se salta: sigue donde te quedaste.</p>
      ${cyc || '<p class="muted">El ciclo está vacío.</p>'}
      ${notIn.length ? `<form class="add-row" data-submit="pl.in"><select name="rid" class="grow">${notIn.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select><button class="primary">Agregar</button></form>` : ''}
    </section>
    <section><h2>Días de descanso</h2><div class="chips center">${rest}</div>
      <p class="muted small">Ese día no toca rutina, pero puedes entrenar igual.</p></section>
    <section><h2>Rutinas guardadas</h2><div class="menu">
      ${t.routines.map(r => `<button data-action="pl.edit" data-id="${r.id}">${esc(r.name)}<small>${r.items.length} ejercicios${t.cycle.includes(r.id) ? '' : ' · fuera del ciclo'}</small></button>`).join('')}</div>
      <form class="add-row" data-submit="pl.new"><input name="name" placeholder="Nueva rutina (ej. Full body)" autocomplete="off"><button class="primary">Crear</button></form>
      <button class="link" data-action="nav.go" data-to="ejercicios">Biblioteca de ejercicios</button>
    </section>
    <section><h2>Otras actividades</h2>
      <p class="muted small">Aparecen en Hoy y en Entreno. Al marcarlas cuenta como ejercicio del día.</p>
      ${t.activities.map((a, i) => `<div class="edit-row"><span class="grow">${esc(a)}</span><button class="icon small" data-action="act.remove" data-i="${i}" aria-label="Quitar">✕</button></div>`).join('')}
      <form class="add-row" data-submit="act.add"><input name="name" placeholder="Nueva actividad (ej. Natación)" autocomplete="off"><button class="primary">Agregar</button></form>
    </section>
    <section><h2>Hábito que se marca solo</h2>
      <select data-change="pl.habit"><option value="">Ninguno</option>${activeHabits().map(h => `<option value="${h.id}" ${h.id === hid ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select>
      <p class="muted small">Se marca cuando registras una serie o una actividad.</p></section>`;
}

function routineScreen(params) {
  const r = routineById(params.id);
  if (!r) return `<div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Rutina</h1></div><p class="muted">Esta rutina ya no existe.</p>`;
  const rid = r.id;
  const items = r.items.map((it, i) => `
    <div class="card item">
      <div class="edit-row">
        <select class="grow" data-change="rt.field" data-rid="${rid}" data-id="${it.id}" data-f="exerciseId">${exerciseOptions(it.exerciseId)}</select>
        <button class="icon small" data-action="rt.move" data-rid="${rid}" data-id="${it.id}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Subir">↑</button>
        <button class="icon small" data-action="rt.move" data-rid="${rid}" data-id="${it.id}" data-dir="1" ${i === r.items.length - 1 ? 'disabled' : ''} aria-label="Bajar">↓</button>
        <button class="icon small" data-action="rt.remove" data-rid="${rid}" data-id="${it.id}" aria-label="Quitar">✕</button>
      </div>
      <div class="nums">
        <label>Series<input inputmode="numeric" value="${it.sets}" data-change="rt.field" data-rid="${rid}" data-id="${it.id}" data-f="sets"></label>
        <label>Reps mín<input inputmode="numeric" value="${it.repMin}" data-change="rt.field" data-rid="${rid}" data-id="${it.id}" data-f="repMin"></label>
        <label>Reps máx<input inputmode="numeric" value="${it.repMax}" data-change="rt.field" data-rid="${rid}" data-id="${it.id}" data-f="repMax"></label>
        <label>Descanso s<input inputmode="numeric" value="${it.rest}" data-change="rt.field" data-rid="${rid}" data-id="${it.id}" data-f="rest"></label>
      </div>
      <input placeholder="Nota (opcional)" value="${esc(it.note)}" data-change="rt.field" data-rid="${rid}" data-id="${it.id}" data-f="note">
    </div>`).join('');
  return `
    <div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>${esc(r.name)}</h1></div>
    <section>
      <label class="field">Nombre<input value="${esc(r.name)}" data-change="rt.rfield" data-rid="${rid}" data-f="name"></label>
      <label class="field">Calentamiento (vacío = sin paso de calentamiento)<textarea rows="2" data-change="rt.rfield" data-rid="${rid}" data-f="warmup">${esc(r.warmup)}</textarea></label>
    </section>
    <section><h2>Ejercicios</h2>${items || '<p class="muted">Sin ejercicios todavía.</p>'}
      <form class="add-row" data-submit="rt.add" data-rid="${rid}">
        <select name="ex" class="grow">${exerciseOptions()}</select><button class="primary">Agregar</button>
      </form>
      <button class="link" data-action="nav.go" data-to="ejercicios">Biblioteca de ejercicios</button>
    </section>
    <section><button class="block" data-action="rt.copy" data-rid="${rid}">Duplicar rutina</button>
      <button class="block danger" data-action="rt.delete" data-rid="${rid}">Eliminar rutina</button></section>`;
}

function libraryScreen() {
  const list = state.exercises.filter(e => !e.archived).slice().sort((a, b) => a.name.localeCompare(b.name, 'es'));
  return `
    <div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Ejercicios</h1></div>
    <form class="add-row" data-submit="ex.add"><input name="name" placeholder="Nuevo ejercicio" autocomplete="off"><button class="primary">Agregar</button></form>
    <section>${list.map(e => `
      <div class="edit-row">
        <input class="grow" value="${esc(e.name)}" data-change="ex.rename" data-id="${e.id}" aria-label="Nombre">
        <button class="small" data-action="wk.history" data-id="${e.id}">Historial</button>
      </div>`).join('')}</section>`;
}

// ---------- tarjeta en Hoy y resumen semanal ----------
export function todayCard() {
  if (!T().routines.length) return `<section><h2>Entreno</h2>${activitiesHTML()}</section>`;
  const tp = todayPlan();
  const plan = dayPlan(tp.rid);
  let row;
  if (tp.rest || !plan.items.length) {
    row = `<button class="check-row go" data-action="nav.tab" data-to="entrenar"><span class="box">☾</span>
      <span class="label">Hoy toca descanso<small>${tp.rid ? `siguiente: ${esc(plan.name)}` : ''}</small></span></button>`;
  } else {
    const sess = sessionFor(today(), tp.rid);
    const doneSets = sess ? state.sets.filter(s => s.sessionId === sess.id).length : 0;
    const totalSets = plan.items.reduce((a, it) => a + Number(it.sets), 0);
    row = `<button class="check-row go ${doneSets >= totalSets ? 'done' : ''}" data-action="nav.tab" data-to="entrenar">
      <span class="box">${doneSets >= totalSets ? '✓' : '▶'}</span>
      <span class="label">${esc(plan.name)}<small>${doneSets ? `${doneSets} de ${totalSets} series` : `${plan.items.length} ejercicios`}</small></span>
    </button>`;
  }
  const sk = trainStreak().now;
  return `<section><h2>Entreno${sk ? ` <span class="count">🔥 ${sk} día${sk === 1 ? '' : 's'}</span>` : ''}</h2>${row}${activitiesHTML()}</section>`;
}

weekExtras.push(days => {
  const t = T();
  const planned = days.filter(d => !t.restDays.includes(dow(d))).length;
  const trained = new Set(state.sessions.filter(s => days.includes(s.date) && hasSets(s)).map(s => s.date)).size;
  const counts = {};
  t.log.filter(x => days.includes(x.date)).forEach(x => { counts[x.name] = (counts[x.name] || 0) + 1; });
  const acts = Object.entries(counts).map(([n, c]) => `${esc(n)}${c > 1 ? ` ×${c}` : ''}`).join(', ');
  const sk = trainStreak();
  return `<div class="summary-line"><span>Entrenamientos</span><b>${trained} de ${planned}</b></div>${sk.best ? `<div class="summary-line"><span>Racha de entreno</span><b>${sk.now} día${sk.now === 1 ? '' : 's'} · récord ${sk.best}</b></div>` : ''}${acts ? `<div class="summary-line"><span>Otras actividades</span><b>${acts}</b></div>` : ''}`;
});

registerScreens({
  entrenar: { render: workoutScreen, fab: false },
  ejercicio: { tab: 'entrenar', render: historyScreen, fab: false },
  rutinas: { tab: 'mas', render: planScreen, fab: false },
  rutina: { tab: 'mas', render: routineScreen, fab: false },
  ejercicios: { tab: 'mas', render: libraryScreen }
});

function currentItem() {
  const st = steps(dayPlan(ws.rid));
  return st[ws.step];
}

registerActions({
  'wk.train': () => { ws.rest = false; refresh(); },
  'wk.date': d => { selectDate(d.date); render(); },
  'wk.pick': () => openSheet(pickSheet),
  'wk.choose': d => { ws.rest = false; resetWorkout(d.rid); closeSheet(); render(); window.scrollTo(0, 0); },
  'act.toggle': d => {
    const t = T(), day = d.date || today();
    const i = t.log.findIndex(x => x.date === day && x.name === d.name);
    if (i >= 0) t.log.splice(i, 1); else t.log.push({ id: uid(), date: day, name: d.name });
    save('training');
    syncExHabit(day);
    refresh();
  },
  'wk.step': d => { ws.step += Number(d.dir); ws.draft = null; render(); window.scrollTo(0, 0); },
  'wk.goto': d => { ws.step = Number(d.i); ws.draft = null; render(); },
  'wk.adj': d => {
    ws.draft[d.f] = Math.max(0, Number(ws.draft[d.f]) + Number(d.d));
    refresh();
  },
  'wk.input': (d, el) => {
    const v = parseFloat(el.value.replace(',', '.'));
    if (!isNaN(v) && v >= 0) ws.draft[d.f] = v;
  },
  'wk.log': () => {
    // Captura lo que haya en los campos aunque no se haya disparado "change".
    document.querySelectorAll('.set.current input').forEach(el => {
      const v = parseFloat(el.value.replace(',', '.'));
      if (!isNaN(v) && v >= 0) ws.draft[el.dataset.f] = v;
    });
    const it = currentItem();
    let sess = sessionFor(ws.date, ws.rid);
    if (!sess) {
      sess = { id: uid(), date: ws.date, routineId: ws.rid, startedAt: new Date().toISOString(), endedAt: null };
      state.sessions.push(sess);
      save('sessions');
    }
    const n = setsOf(sess.id, it.exerciseId).length + 1;
    state.sets.push({ id: uid(), sessionId: sess.id, exerciseId: it.exerciseId, date: ws.date, n, weight: ws.draft.weight, reps: ws.draft.reps, at: new Date().toISOString() });
    save('sets');
    const keep = ws.draft.weight;
    ws.draft = prefill(it, sess);
    ws.draft.weight = keep;
    startTimer(Number(it.rest) || 60);
    syncExHabit(ws.date);
    refresh();
  },
  'wk.unset': d => {
    if (!confirm('¿Borrar esta serie?')) return;
    const s = state.sets.find(x => x.id === d.id);
    state.sets = state.sets.filter(x => x.id !== d.id);
    state.sets.filter(x => x.sessionId === s.sessionId && x.exerciseId === s.exerciseId && x.n > s.n).forEach(x => { x.n--; });
    save('sets');
    ws.draft = null;
    syncExHabit(s.date);
    refresh();
  },
  'wk.finish': () => {
    const sess = sessionFor(ws.date, ws.rid);
    if (sess) { sess.endedAt = new Date().toISOString(); save('sessions'); }
    stopTimer();
    toast(sess ? 'Sesión guardada' : 'No registraste series');
    go('hoy', {}, { replace: true });
  },
  'wk.history': d => go('ejercicio', { id: d.id }),
  'timer.add': () => { if (timer) { timer.endAt = Math.max(timer.endAt, Date.now()) + 15000; timer.total += 15; timer.fired = false; localStorage.setItem(TIMER_KEY, JSON.stringify(timer)); tick(); } },
  'timer.skip': () => stopTimer(),

  'pl.move': d => {
    const c = T().cycle, i = Number(d.i), j = i + Number(d.dir);
    [c[i], c[j]] = [c[j], c[i]];
    save('training'); refresh();
  },
  'pl.out': d => { T().cycle.splice(Number(d.i), 1); save('training'); refresh(); },
  'pl.in': (d, form) => { if (form.rid.value) { T().cycle.push(form.rid.value); save('training'); refresh(); } },
  'pl.rest': d => {
    const t = T(), day = Number(d.day);
    t.restDays = t.restDays.includes(day) ? t.restDays.filter(x => x !== day) : [...t.restDays, day];
    save('training'); ws.today = null; refresh();
  },
  'pl.edit': d => go('rutina', { id: d.id }),
  'pl.new': (d, form) => {
    const name = form.name.value.trim();
    if (!name) return;
    const r = { id: uid(), name, warmup: WARMUP, items: [] };
    T().routines.push(r);
    T().cycle.push(r.id);
    save('training');
    go('rutina', { id: r.id });
  },
  'pl.habit': (d, el) => { T().habitId = el.value; save('training'); },
  'act.add': (d, form) => {
    const name = form.name.value.trim();
    if (!name || T().activities.includes(name)) return;
    T().activities.push(name); save('training'); refresh();
  },
  'act.remove': d => { T().activities.splice(Number(d.i), 1); save('training'); refresh(); },

  'rt.rfield': (d, el) => {
    const r = routineById(d.rid);
    if (d.f === 'name' && !el.value.trim()) { el.value = r.name; return; }
    r[d.f] = el.value.trim();
    save('training');
  },
  'rt.field': (d, el) => {
    const it = routineById(d.rid).items.find(x => x.id === d.id);
    if (['sets', 'repMin', 'repMax', 'rest'].includes(d.f)) {
      const v = parseInt(el.value, 10);
      if (isNaN(v) || v < 0) { el.value = it[d.f]; return; }
      it[d.f] = v;
      if (it.repMax < it.repMin) it.repMax = it.repMin;
    } else {
      it[d.f] = d.f === 'note' ? el.value.trim() : el.value;
    }
    save('training');
  },
  'rt.move': d => {
    const items = routineById(d.rid).items;
    const i = items.findIndex(x => x.id === d.id), j = i + Number(d.dir);
    [items[i], items[j]] = [items[j], items[i]];
    save('training');
    refresh();
  },
  'rt.remove': d => {
    const r = routineById(d.rid);
    r.items = r.items.filter(x => x.id !== d.id);
    save('training');
    refresh();
  },
  'rt.add': (d, form) => {
    routineById(d.rid).items.push({ id: uid(), exerciseId: form.ex.value, sets: 3, repMin: 8, repMax: 12, rest: 90, note: '' });
    save('training');
    refresh();
  },
  'rt.copy': d => {
    const r = routineById(d.rid);
    const c = { id: uid(), name: r.name + ' (copia)', warmup: r.warmup, items: r.items.map(x => ({ ...x, id: uid() })) };
    T().routines.push(c);
    save('training');
    go('rutina', { id: c.id }, { replace: true });
  },
  'rt.delete': d => {
    if (!confirm('¿Eliminar esta rutina? Tu historial de series se queda.')) return;
    const t = T();
    t.routines = t.routines.filter(x => x.id !== d.rid);
    t.cycle = t.cycle.filter(x => x !== d.rid);
    save('training');
    ws.today = null;
    back();
  },
  'ex.add': (d, form) => {
    const name = form.name.value.trim();
    if (!name) return;
    state.exercises.push({ id: uid(), name, archived: false });
    save('exercises');
    refresh();
  },
  'ex.rename': (d, el) => {
    const e = state.exercises.find(x => x.id === d.id);
    if (el.value.trim()) { e.name = el.value.trim(); save('exercises'); }
  }
});

