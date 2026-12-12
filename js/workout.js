// Módulo B: entrenamiento.
// exercises: [{ id, name, archived }]
// routine:   { days: { '0'..'6': { name, warmup, items: [{ id, exerciseId, sets, repMin, repMax, rest, note }] } } }  (0 = domingo)
// sessions:  [{ id, date, day, startedAt, endedAt }]
// sets:      [{ id, sessionId, exerciseId, date, n, weight, reps, at }]   (peso en libras)

import { state, save, registerCollections, uid } from './store.js';
import { registerScreens, registerActions, refresh, go, render, toast, onAfterRender } from './ui.js';
import { today, dow, DAYS_LETTER, DAYS_LONG, fmtShort, esc, fmtSecs } from './util.js';
import { weekExtras } from './habits.js';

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

registerCollections({ exercises: seedExercises, routine: seedRoutine, sessions: [], sets: [] });

// ---------- consultas ----------
const exName = id => (state.exercises.find(e => e.id === id) || { name: '¿?' }).name;
const dayPlan = d => state.routine.days[d] || { name: 'Descanso', warmup: '', items: [] };

function sessionFor(date, day) {
  return state.sessions.find(s => s.date === date && s.day === day);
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
const ws = { date: null, day: null, step: 0, draft: null };
function steps(plan) {
  return (plan.warmup ? [{ warmup: true }] : []).concat(plan.items);
}
function resetWorkout(day) {
  ws.date = today();
  ws.day = day;
  ws.draft = null;
  const plan = dayPlan(day);
  const st = steps(plan);
  const sess = sessionFor(ws.date, day);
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

function workoutScreen() {
  if (ws.date !== today() || ws.day === null) resetWorkout(dow(today()));
  const plan = dayPlan(ws.day);
  const st = steps(plan);
  const sess = sessionFor(ws.date, ws.day);
  const chips = [1, 2, 3, 4, 5, 6, 0].map(d => `<button class="chip ${d === ws.day ? 'on' : ''}" data-action="wk.day" data-day="${d}">${DAYS_LETTER[d]}</button>`).join('');
  const header = `${headerExtras.map(f => f()).join('')}<div class="chips center">${chips}</div><p class="eyebrow">${esc(DAYS_LONG[ws.day])} · ${esc(plan.name)}</p>`;

  if (!plan.items.length) {
    return `${header}<div class="empty"><h1>Hoy toca descanso</h1><p class="muted">Si quieres entrenar otro día de la rutina, elígelo arriba.</p></div>`;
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
      <div class="card"><p class="eyebrow">Paso 1 · Calentamiento</p><h1>Calentamiento</h1><p class="big-note">${esc(plan.warmup)}</p>
      <button class="primary block" data-action="wk.step" data-dir="1">Listo, empezar</button></div>`;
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
    <div class="card">
      <p class="eyebrow">Ejercicio ${idx} de ${exCount}</p>
      <h1>${esc(exName(it.exerciseId))}</h1>
      <p class="target">${it.sets}×${it.repMin}${it.repMax !== it.repMin ? '-' + it.repMax : ''} · descanso ${it.rest} s</p>
      ${it.note ? `<p class="note">${esc(it.note)}</p>` : ''}
      <p class="last">${last ? `Última vez (${esc(fmtShort(last[0].date))}): <b>${fmtSets(last)}</b>` : 'Primera vez: elige un peso cómodo.'}</p>
      ${sug ? `<p class="suggest">Completaste ${sug.reps} reps en todas las series 2 sesiones seguidas con ${sug.from} lb. Puedes probar <b>${sug.to} lb</b>.</p>` : ''}
      <div class="sets">${rows}</div>
      <button class="link" data-action="wk.history" data-id="${it.exerciseId}">Ver historial</button>
    </div>
    ${nav}`;
}

// ---------- cronómetro de descanso (calculado con la hora de fin) ----------
const TIMER_KEY = 'habitos-timer';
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
function routineScreen(params) {
  const day = params.day ?? 1;
  const plan = dayPlan(day);
  const chips = [1, 2, 3, 4, 5, 6, 0].map(d => `<button class="chip ${d === day ? 'on' : ''}" data-action="rt.day" data-day="${d}">${DAYS_LETTER[d]}</button>`).join('');
  const items = plan.items.map((it, i) => `
    <div class="card item">
      <div class="edit-row">
        <select class="grow" data-change="rt.field" data-day="${day}" data-id="${it.id}" data-f="exerciseId">${exerciseOptions(it.exerciseId)}</select>
        <button class="icon small" data-action="rt.move" data-day="${day}" data-id="${it.id}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Subir">↑</button>
        <button class="icon small" data-action="rt.move" data-day="${day}" data-id="${it.id}" data-dir="1" ${i === plan.items.length - 1 ? 'disabled' : ''} aria-label="Bajar">↓</button>
        <button class="icon small" data-action="rt.remove" data-day="${day}" data-id="${it.id}" aria-label="Quitar">✕</button>
      </div>
      <div class="nums">
        <label>Series<input inputmode="numeric" value="${it.sets}" data-change="rt.field" data-day="${day}" data-id="${it.id}" data-f="sets"></label>
        <label>Reps mín<input inputmode="numeric" value="${it.repMin}" data-change="rt.field" data-day="${day}" data-id="${it.id}" data-f="repMin"></label>
        <label>Reps máx<input inputmode="numeric" value="${it.repMax}" data-change="rt.field" data-day="${day}" data-id="${it.id}" data-f="repMax"></label>
        <label>Descanso s<input inputmode="numeric" value="${it.rest}" data-change="rt.field" data-day="${day}" data-id="${it.id}" data-f="rest"></label>
      </div>
      <input placeholder="Nota (opcional)" value="${esc(it.note)}" data-change="rt.field" data-day="${day}" data-id="${it.id}" data-f="note">
    </div>`).join('');
  return `
    <div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Rutina</h1></div>
    <div class="chips center">${chips}</div>
    <section>
      <label class="field">Nombre del día<input value="${esc(plan.name)}" data-change="rt.dayfield" data-day="${day}" data-f="name"></label>
      <label class="field">Calentamiento (vacío = sin paso de calentamiento)<textarea rows="2" data-change="rt.dayfield" data-day="${day}" data-f="warmup">${esc(plan.warmup)}</textarea></label>
    </section>
    <section><h2>Ejercicios de ${esc(DAYS_LONG[day])}</h2>${items || '<p class="muted">Día de descanso.</p>'}
      <form class="add-row" data-submit="rt.add" data-day="${day}">
        <select name="ex" class="grow">${exerciseOptions()}</select><button class="primary">Agregar</button>
      </form>
      <button class="link" data-action="nav.go" data-to="ejercicios">Biblioteca de ejercicios</button>
    </section>`;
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
  const d = dow(today());
  const plan = dayPlan(d);
  if (!plan.items.length) return `<section><h2>Entreno</h2><p class="muted">Hoy toca descanso.</p></section>`;
  const sess = sessionFor(today(), d);
  const doneSets = sess ? state.sets.filter(s => s.sessionId === sess.id).length : 0;
  const totalSets = plan.items.reduce((a, it) => a + Number(it.sets), 0);
  return `<section><h2>Entreno</h2>
    <button class="check-row go ${doneSets >= totalSets ? 'done' : ''}" data-action="nav.tab" data-to="entrenar">
      <span class="box">${doneSets >= totalSets ? '✓' : '▶'}</span>
      <span class="label">${esc(plan.name)}<small>${doneSets ? `${doneSets} de ${totalSets} series` : `${plan.items.length} ejercicios`}</small></span>
    </button></section>`;
}

weekExtras.push(days => {
  const planned = days.filter(d => dayPlan(dow(d)).items.length).length;
  const trained = new Set(state.sessions.filter(s => days.includes(s.date) && state.sets.some(x => x.sessionId === s.id)).map(s => s.date)).size;
  return `<div class="summary-line"><span>Entrenamientos</span><b>${trained} de ${planned}</b></div>`;
});

registerScreens({
  entrenar: { render: workoutScreen, fab: false },
  ejercicio: { tab: 'entrenar', render: historyScreen, fab: false },
  rutina: { tab: 'mas', render: routineScreen },
  ejercicios: { tab: 'mas', render: libraryScreen }
});

function currentItem() {
  const st = steps(dayPlan(ws.day));
  return st[ws.step];
}

registerActions({
  'wk.day': d => { resetWorkout(Number(d.day)); refresh(); },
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
    let sess = sessionFor(ws.date, ws.day);
    if (!sess) {
      sess = { id: uid(), date: ws.date, day: ws.day, startedAt: new Date().toISOString(), endedAt: null };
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
    refresh();
  },
  'wk.unset': d => {
    if (!confirm('¿Borrar esta serie?')) return;
    const s = state.sets.find(x => x.id === d.id);
    state.sets = state.sets.filter(x => x.id !== d.id);
    state.sets.filter(x => x.sessionId === s.sessionId && x.exerciseId === s.exerciseId && x.n > s.n).forEach(x => { x.n--; });
    save('sets');
    ws.draft = null;
    refresh();
  },
  'wk.finish': () => {
    const sess = sessionFor(ws.date, ws.day);
    if (sess) { sess.endedAt = new Date().toISOString(); save('sessions'); }
    stopTimer();
    toast(sess ? 'Sesión guardada' : 'No registraste series');
    go('hoy', {}, { replace: true });
  },
  'wk.history': d => go('ejercicio', { id: d.id }),
  'timer.add': () => { if (timer) { timer.endAt = Math.max(timer.endAt, Date.now()) + 15000; timer.total += 15; timer.fired = false; localStorage.setItem(TIMER_KEY, JSON.stringify(timer)); tick(); } },
  'timer.skip': () => stopTimer(),

  'rt.day': d => go('rutina', { day: Number(d.day) }, { replace: true }),
  'rt.dayfield': (d, el) => {
    const day = state.routine.days[d.day] || (state.routine.days[d.day] = { name: '', warmup: '', items: [] });
    day[d.f] = el.value.trim();
    save('routine');
  },
  'rt.field': (d, el) => {
    const it = state.routine.days[d.day].items.find(x => x.id === d.id);
    if (['sets', 'repMin', 'repMax', 'rest'].includes(d.f)) {
      const v = parseInt(el.value, 10);
      if (isNaN(v) || v < 0) { el.value = it[d.f]; return; }
      it[d.f] = v;
      if (it.repMax < it.repMin) it.repMax = it.repMin;
    } else {
      it[d.f] = d.f === 'note' ? el.value.trim() : el.value;
    }
    save('routine');
  },
  'rt.move': d => {
    const items = state.routine.days[d.day].items;
    const i = items.findIndex(x => x.id === d.id), j = i + Number(d.dir);
    [items[i], items[j]] = [items[j], items[i]];
    save('routine');
    refresh();
  },
  'rt.remove': d => {
    const day = state.routine.days[d.day];
    day.items = day.items.filter(x => x.id !== d.id);
    save('routine');
    refresh();
  },
  'rt.add': (d, form) => {
    const day = state.routine.days[d.day] || (state.routine.days[d.day] = { name: DAYS_LONG[d.day], warmup: '', items: [] });
    if (day.name === 'Descanso' && !day.items.length) day.name = DAYS_LONG[d.day];
    day.items.push({ id: uid(), exerciseId: form.ex.value, sets: 3, repMin: 8, repMax: 12, rest: 90, note: '' });
    save('routine');
    refresh();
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

