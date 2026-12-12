// Módulo A: hábitos diarios.
// habits:    [{ id, name, order, archived, createdAt }]
// habitLogs: { 'YYYY-MM-DD': { [habitId]: 'manual' | 'whoop' | 'entreno' } }   (whoop/entreno = marcado automático)

import { state, save, registerCollections, uid } from './store.js';
import { registerScreens, registerActions, refresh, go, back } from './ui.js';
import { today, addDays, weekStart, fmtLong, fmtShort, DAYS_LETTER, dow, esc } from './util.js';

registerCollections({
  habits: () => {
    const t = new Date().toISOString();
    return ['Dormir temprano', 'Comer saludable', 'Hacer ejercicio'].map((name, i) => ({ id: uid() + i, name, order: i, archived: false, createdAt: t }));
  },
  habitLogs: {}
});

export function activeHabits() {
  return state.habits.filter(h => !h.archived).sort((a, b) => a.order - b.order);
}
export function isDone(habitId, date) {
  return Boolean(state.habitLogs[date] && state.habitLogs[date][habitId]);
}
function toggle(habitId, date) {
  const day = state.habitLogs[date] || (state.habitLogs[date] = {});
  if (day[habitId]) delete day[habitId]; else day[habitId] = 'manual';
  if (!Object.keys(day).length) delete state.habitLogs[date];
  save('habitLogs');
}

// Racha: días seguidos cumplidos terminando hoy (si hoy aún no, se cuenta desde ayer).
// Otros módulos pueden indicar días que no rompen la racha (p. ej. descanso del entreno).
export const streakSkips = []; // fn(habitId, date) -> true si ese día no cuenta ni rompe
export function streak(habitId) {
  const skip = d => streakSkips.some(f => f(habitId, d));
  let d = today();
  if (!isDone(habitId, d)) d = addDays(d, -1);
  let n = 0;
  for (let guard = 0; guard < 3650; guard++) {
    if (isDone(habitId, d)) n++;
    else if (!skip(d)) break;
    d = addDays(d, -1);
  }
  return n;
}

// Sección de hábitos para la pantalla Hoy.
export function habitsSection(date) {
  const t = today();
  const list = activeHabits();
  const nav = `
    <div class="daynav">
      <button class="icon" data-action="habits.day" data-date="${addDays(date, -1)}" aria-label="Día anterior">‹</button>
      <div class="daynav-title">${date === t ? 'Hoy' : esc(fmtLong(date))}${date === t ? `<small>${esc(fmtLong(date))}</small>` : '<small>marcando un día pasado</small>'}</div>
      <button class="icon" data-action="habits.day" data-date="${addDays(date, 1)}" ${date >= t ? 'disabled' : ''} aria-label="Día siguiente">›</button>
    </div>`;
  const rows = list.map(h => {
    const done = isDone(h.id, date);
    const src = done && state.habitLogs[date][h.id];
    const auto = src === 'whoop' ? 'marcado por Whoop' : src === 'entreno' ? 'marcado por tu entreno' : '';
    return `<button class="check-row ${done ? 'done' : ''}" data-action="habits.toggle" data-id="${h.id}" data-date="${date}">
      <span class="box">${done ? '✓' : ''}</span><span class="label">${esc(h.name)}${auto ? `<small>${auto}</small>` : ''}</span></button>`;
  }).join('');
  const doneCount = list.filter(h => isDone(h.id, date)).length;
  return `${nav}${dayExtras.map(f => f(date)).join('')}
    <section>
      <h2>Hábitos <span class="count">${doneCount}/${list.length}</span></h2>
      ${rows || '<p class="muted">Sin hábitos. Agrégalos en Más → Hábitos.</p>'}
    </section>`;
}

function weekScreen(params) {
  const t = today();
  const start = params.start || weekStart(t);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const elapsed = days.filter(d => d <= t).length || 7;
  const list = activeHabits();
  const head = days.map(d => `<th class="${d === t ? 'today' : ''}">${DAYS_LETTER[dow(d)]}<small>${Number(d.slice(8))}</small></th>`).join('');
  const rows = list.map(h => {
    const cells = days.map(d => {
      const future = d > t;
      const done = isDone(h.id, d);
      return `<td><button class="cell ${done ? 'done' : ''} ${future ? 'future' : ''}" ${future ? 'disabled' : ''} data-action="habits.toggle" data-id="${h.id}" data-date="${d}" aria-label="${esc(h.name)} ${d}">${done ? '✓' : ''}</button></td>`;
    }).join('');
    const count = days.filter(d => d <= t && isDone(h.id, d)).length;
    const pct = Math.round(100 * count / elapsed);
    return `<tr><th class="hname">${esc(h.name)}<small>${pct}% · racha ${streak(h.id)}</small></th>${cells}</tr>`;
  }).join('');
  const extras = weekExtras.map(f => f(days)).join('');
  return `
    <div class="daynav">
      <button class="icon" data-action="habits.week" data-start="${addDays(start, -7)}" aria-label="Semana anterior">‹</button>
      <div class="daynav-title">Resumen<small>${esc(fmtShort(days[0]))} – ${esc(fmtShort(days[6]))}</small></div>
      <button class="icon" data-action="habits.week" data-start="${addDays(start, 7)}" ${addDays(start, 7) > t ? 'disabled' : ''} aria-label="Semana siguiente">›</button>
    </div>
    <div class="grid-wrap"><table class="grid"><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table></div>
    ${extras}`;
}

// Otros módulos pueden añadir líneas al resumen semanal y bloques bajo la fecha en Hoy.
export const weekExtras = [];
export const dayExtras = [];

function editScreen() {
  const list = state.habits.slice().sort((a, b) => a.order - b.order);
  const active = list.filter(h => !h.archived);
  const archived = list.filter(h => h.archived);
  const row = (h, i, arr) => `
    <div class="edit-row">
      <input class="grow" value="${esc(h.name)}" data-change="habits.rename" data-id="${h.id}" aria-label="Nombre">
      ${h.archived ? `<button class="small" data-action="habits.archive" data-id="${h.id}">Restaurar</button>` : `
      <button class="icon small" data-action="habits.move" data-id="${h.id}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Subir">↑</button>
      <button class="icon small" data-action="habits.move" data-id="${h.id}" data-dir="1" ${i === arr.length - 1 ? 'disabled' : ''} aria-label="Bajar">↓</button>
      <button class="small" data-action="habits.archive" data-id="${h.id}">Archivar</button>`}
    </div>`;
  return `
    <div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Hábitos</h1></div>
    <form class="add-row" data-submit="habits.add">
      <input name="name" placeholder="Nuevo hábito (ej. leer 10 min)" autocomplete="off">
      <button class="primary">Agregar</button>
    </form>
    <section>${active.map(row).join('')}</section>
    ${archived.length ? `<section><h2>Archivados</h2><p class="muted">Su historial se conserva.</p>${archived.map(row).join('')}</section>` : ''}`;
}

registerScreens({
  semana: { render: weekScreen },
  'habitos-editar': { tab: 'mas', render: editScreen }
});

registerActions({
  'habits.toggle': d => { toggle(d.id, d.date); refresh(); },
  'habits.day': d => go('hoy', { date: d.date }, { replace: true }),
  'habits.week': d => go('semana', { start: d.start }, { replace: true }),
  'habits.add': (d, form) => {
    const name = form.name.value.trim();
    if (!name) return;
    const max = Math.max(-1, ...state.habits.map(h => h.order));
    state.habits.push({ id: uid(), name, order: max + 1, archived: false, createdAt: new Date().toISOString() });
    save('habits');
    refresh();
  },
  'habits.rename': (d, el) => {
    const h = state.habits.find(x => x.id === d.id);
    const name = el.value.trim();
    if (h && name) { h.name = name; save('habits'); }
  },
  'habits.archive': d => {
    const h = state.habits.find(x => x.id === d.id);
    h.archived = !h.archived;
    if (!h.archived) h.order = Math.max(...state.habits.map(x => x.order)) + 1;
    save('habits');
    refresh();
  },
  'habits.move': d => {
    const list = activeHabits();
    const i = list.findIndex(h => h.id === d.id);
    const j = i + Number(d.dir);
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    list.forEach((h, k) => { h.order = k; });
    save('habits');
    refresh();
  },
  'nav.back': () => back()
});
