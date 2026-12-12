// Módulo C: tareas únicas.
// tasks: [{ id, title, due: 'YYYY-MM-DD'|null, note, progress: [{ id, date, done }], completedAt: ISO|null, completedDay: 'YYYY-MM-DD'|null, createdAt }]

import { state, save, registerCollections, uid } from './store.js';
import { registerScreens, registerActions, refresh, go, openSheet, closeSheet, rerenderSheet, toast } from './ui.js';
import { today, addDays, dow, fmtRel, fmtShort, DAYS_SHORT, esc } from './util.js';
import { weekExtras } from './habits.js';

registerCollections({ tasks: [] });

const open = () => state.tasks.filter(t => !t.completedAt);
const byId = id => state.tasks.find(t => t.id === id);
// completedAt se guarda en ISO (UTC); para comparar por día local usamos completedDay.
const stamp = () => ({ completedAt: new Date().toISOString(), completedDay: today() });

// Filas de un día: entregas y avances.
function rowsFor(d, { includeDone = false } = {}) {
  const rows = [];
  for (const t of state.tasks) {
    const done = Boolean(t.completedAt);
    if (t.due === d && (!done || (includeDone && t.completedDay === d))) rows.push({ kind: 'due', t });
    if (done) continue;
    for (const p of t.progress) {
      if (p.date === d && (!p.done || includeDone)) rows.push({ kind: 'prog', t, p });
    }
  }
  return rows;
}
function overdueRows() {
  const t0 = today();
  const rows = [];
  for (const t of open()) {
    if (t.due && t.due < t0) rows.push({ kind: 'due', t });
    for (const p of t.progress) if (!p.done && p.date < t0) rows.push({ kind: 'prog', t, p });
  }
  return rows.sort((a, b) => (a.p ? a.p.date : a.t.due).localeCompare(b.p ? b.p.date : b.t.due));
}

function rowHTML(r, { moveButtons = false, showDate = false } = {}) {
  const { t, p, kind } = r;
  const done = kind === 'due' ? Boolean(t.completedAt) : p.done;
  const verb = kind === 'due' ? 'Entregar' : 'Avanzar';
  const when = kind === 'due' ? t.due : p.date;
  let sub = [];
  if (showDate) sub.push(fmtRel(when));
  if (kind === 'prog' && t.due) sub.push(`entrega ${fmtRel(t.due)}`);
  if (t.note) sub.push(esc(t.note));
  return `<div class="task-row ${done ? 'done' : ''} ${moveButtons ? 'late' : ''}">
    <button class="box" data-action="tasks.check" data-id="${t.id}" data-p="${p ? p.id : ''}" aria-label="Marcar">${done ? '✓' : ''}</button>
    <button class="label" data-action="tasks.edit" data-id="${t.id}"><span class="verb">${verb}:</span> ${esc(t.title)}${sub.length ? `<small>${sub.join(' · ')}</small>` : ''}</button>
    ${moveButtons ? `<div class="move"><button class="small" data-action="tasks.move" data-id="${t.id}" data-p="${p ? p.id : ''}" data-to="0">Hoy</button><button class="small" data-action="tasks.move" data-id="${t.id}" data-p="${p ? p.id : ''}" data-to="1">Mañana</button></div>` : ''}
  </div>`;
}

export function overdueSection() {
  const rows = overdueRows();
  if (!rows.length) return '';
  return `<section class="overdue"><h2>Vencidas <span class="count">${rows.length}</span></h2>${rows.map(r => rowHTML(r, { moveButtons: true, showDate: true })).join('')}</section>`;
}
export function todayTasksSection() {
  const rows = rowsFor(today(), { includeDone: true });
  return `<section><h2>Tareas de hoy</h2>${rows.map(r => rowHTML(r)).join('') || '<p class="muted">Nada para hoy. Usa + para anotar algo.</p>'}</section>`;
}

// Otros módulos (proyectos) agregan bloques al final de Tareas.
export const tasksExtras = [];

function tasksScreen() {
  const t0 = today();
  let html = overdueSection();
  html += '<h1 class="screen-title">Próximos 7 días</h1>';
  for (let i = 0; i < 7; i++) {
    const d = addDays(t0, i);
    const rows = rowsFor(d, { includeDone: i === 0 });
    const title = i === 0 ? 'Hoy' : i === 1 ? 'Mañana' : `${DAYS_SHORT[dow(d)]} ${Number(d.slice(8))}`;
    html += `<section class="day-group"><h2>${title}</h2>${rows.map(r => rowHTML(r)).join('') || '<p class="muted small">—</p>'}</section>`;
  }
  const later = open().filter(t => t.due && t.due > addDays(t0, 6)).sort((a, b) => a.due.localeCompare(b.due));
  if (later.length) html += `<section><h2>Más adelante</h2>${later.map(t => rowHTML({ kind: 'due', t }, { showDate: true })).join('')}</section>`;
  const nodate = open().filter(t => !t.due);
  if (nodate.length) {
    html += `<section><h2>Sin fecha</h2>${nodate.map(t => `<div class="task-row">
      <button class="box" data-action="tasks.check" data-id="${t.id}" data-p="" aria-label="Completar"></button>
      <button class="label" data-action="tasks.edit" data-id="${t.id}">${esc(t.title)}${t.note ? `<small>${esc(t.note)}</small>` : ''}</button></div>`).join('')}</section>`;
  }
  html += `<button class="link" data-action="nav.go" data-to="tareas-archivo">Ver completadas</button>`;
  html += tasksExtras.map(f => f()).join('');
  return html;
}

function archiveScreen() {
  const done = state.tasks.filter(t => t.completedAt).sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  return `<div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Completadas</h1></div>
    ${done.map(t => `<div class="task-row done">
      <button class="box" data-action="tasks.check" data-id="${t.id}" data-p="" aria-label="Reabrir">✓</button>
      <button class="label" data-action="tasks.edit" data-id="${t.id}">${esc(t.title)}<small>completada ${esc(fmtShort(t.completedDay || t.completedAt.slice(0, 10)))}</small></button>
    </div>`).join('') || '<p class="muted">Aún no hay tareas completadas.</p>'}`;
}

// ---------- captura y edición ----------
function dueChips(current) {
  const t0 = today();
  const opts = [['', 'Sin fecha'], [t0, 'Hoy'], [addDays(t0, 1), 'Mañana']];
  for (let i = 2; i < 8; i++) {
    const d = addDays(t0, i);
    if (dow(d) >= 1 && dow(d) <= 5) opts.push([d, `${DAYS_SHORT[dow(d)]} ${Number(d.slice(8))}`]);
  }
  const known = opts.some(o => o[0] === (current || ''));
  return `<div class="chips wrap">${opts.map(([v, l]) => `<label class="chip"><input type="radio" name="due" value="${v}" ${v === (current || '') ? 'checked' : ''}><span>${l}</span></label>`).join('')}
    <label class="chip cal"><input type="radio" name="due" value="custom" ${known ? '' : 'checked'}><span>📅</span><input type="date" name="dueCustom" value="${known ? '' : current}" aria-label="Elegir fecha"></label></div>`;
}
function readDue(form) {
  const v = form.querySelector('input[name=due]:checked')?.value || '';
  if (v === 'custom') return form.dueCustom.value || null;
  return v || null;
}

function addSheet() {
  return `<form data-submit="tasks.save" class="sheet-form">
    <h2>Nueva tarea</h2>
    <input name="title" placeholder="¿Qué hay que hacer?" autocomplete="off" autofocus required>
    <p class="label-sm">Fecha límite</p>
    ${dueChips(null)}
    <div class="row2"><button type="submit" name="next" value="progress">+ Avances</button><button type="submit" class="primary" name="next" value="">Guardar</button></div>
  </form>`;
}

function progressSheet(id) {
  const t = byId(id);
  if (!t) return '';
  const t0 = today();
  const end = t.due ? addDays(t.due, -1) : addDays(t0, 13);
  const days = [];
  for (let d = t0; d <= end && days.length < 21; d = addDays(d, 1)) days.push(d);
  const has = d => t.progress.some(p => p.date === d);
  const extra = t.progress.filter(p => !days.includes(p.date)).sort((a, b) => a.date.localeCompare(b.date));
  return `<div class="sheet-form">
    <h2>Avances: ${esc(t.title)}</h2>
    <p class="muted">${t.due ? `Entrega ${esc(fmtRel(t.due))}. ` : ''}Toca los días en que quieres avanzar.</p>
    <div class="chips wrap">${days.map(d => `<button class="chip ${has(d) ? 'on' : ''}" data-action="tasks.toggleProg" data-id="${t.id}" data-date="${d}">${d === t0 ? 'Hoy' : `${DAYS_SHORT[dow(d)]} ${Number(d.slice(8))}`}</button>`).join('')}
      ${extra.map(p => `<button class="chip on" data-action="tasks.toggleProg" data-id="${t.id}" data-date="${p.date}">${esc(fmtShort(p.date))}</button>`).join('')}</div>
    ${days.length ? '' : '<p class="muted">No quedan días antes de la entrega.</p>'}
    <button class="primary block" data-action="sheet.close">Listo</button>
  </div>`;
}

function editSheet(id) {
  const t = byId(id);
  if (!t) return '';
  const progress = t.progress.slice().sort((a, b) => a.date.localeCompare(b.date));
  return `<form data-submit="tasks.update" data-id="${t.id}" class="sheet-form">
    <h2>Editar tarea</h2>
    <input name="title" value="${esc(t.title)}" required>
    <p class="label-sm">Fecha límite</p>
    ${dueChips(t.due)}
    <textarea name="note" rows="2" placeholder="Nota (opcional)">${esc(t.note)}</textarea>
    <p class="label-sm">Avances</p>
    <div class="chips wrap">${progress.map(p => `<span class="chip on">${p.done ? '✓ ' : ''}${esc(fmtShort(p.date))}</span>`).join('') || '<span class="muted small">Ninguno</span>'}
      <button type="button" class="chip" data-action="tasks.progress" data-id="${t.id}">Editar avances</button></div>
    <div class="row2">
      <button type="button" class="danger" data-action="tasks.delete" data-id="${t.id}">Eliminar</button>
      <button type="submit" class="primary">Guardar</button>
    </div>
    <button type="button" class="block" data-action="tasks.check" data-id="${t.id}" data-p="" data-close="1">${t.completedAt ? 'Reabrir tarea' : '✓ Completar tarea'}</button>
  </form>`;
}

weekExtras.push(days => {
  const n = state.tasks.filter(t => t.completedAt && days.includes(t.completedDay || t.completedAt.slice(0, 10))).length;
  return `<div class="summary-line"><span>Tareas completadas</span><b>${n}</b></div>`;
});

registerScreens({
  tareas: { render: tasksScreen },
  'tareas-archivo': { tab: 'tareas', render: archiveScreen }
});

registerActions({
  'tasks.new': () => openSheet(addSheet),
  'tasks.save': (d, form, e) => {
    const title = form.title.value.trim();
    if (!title) return;
    const t = { id: uid(), title, due: readDue(form), note: '', progress: [], completedAt: null, completedDay: null, createdAt: new Date().toISOString() };
    state.tasks.push(t);
    save('tasks');
    if (e.submitter && e.submitter.value === 'progress') {
      openSheet(() => progressSheet(t.id));
    } else {
      closeSheet();
      toast('Tarea guardada');
    }
    refresh();
  },
  'tasks.edit': d => openSheet(() => editSheet(d.id)),
  'tasks.progress': d => openSheet(() => progressSheet(d.id)),
  'tasks.update': (d, form) => {
    const t = byId(d.id);
    t.title = form.title.value.trim() || t.title;
    t.due = readDue(form);
    t.note = form.note.value.trim();
    save('tasks');
    closeSheet();
    refresh();
  },
  'tasks.delete': d => {
    if (!confirm('¿Eliminar esta tarea?')) return;
    state.tasks = state.tasks.filter(t => t.id !== d.id);
    save('tasks');
    closeSheet();
    refresh();
  },
  'tasks.toggleProg': d => {
    const t = byId(d.id);
    const i = t.progress.findIndex(p => p.date === d.date);
    if (i >= 0) t.progress.splice(i, 1); else t.progress.push({ id: uid(), date: d.date, done: false });
    save('tasks');
    rerenderSheet();
    refresh();
  },
  'tasks.check': d => {
    const t = byId(d.id);
    if (d.p) {
      const p = t.progress.find(x => x.id === d.p);
      p.done = !p.done;
    } else if (t.completedAt) {
      t.completedAt = null;
      t.completedDay = null;
    } else {
      Object.assign(t, stamp());
    }
    save('tasks');
    if (d.close) closeSheet();
    refresh();
  },
  'tasks.move': d => {
    const t = byId(d.id);
    const target = addDays(today(), Number(d.to));
    if (d.p) t.progress.find(x => x.id === d.p).date = target;
    else t.due = target;
    save('tasks');
    toast(`Movida a ${d.to === '0' ? 'hoy' : 'mañana'}`);
    refresh();
  },
  'sheet.close': () => closeSheet()
});

