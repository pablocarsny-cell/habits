// Fase 4: proyectos de largo plazo con meta de horas por semana.
// projects: [{ id, name, goalH, target, createdAt, doneAt, log: [{ id, date, min }] }]
//   goalH: horas por semana (lunes a domingo) · target: fecha objetivo opcional 'YYYY-MM-DD'

import { state, save, registerCollections, uid } from './store.js';
import { registerScreens, registerActions, refresh, openSheet, closeSheet, rerenderSheet, toast } from './ui.js';
import { today, addDays, weekStart, diffDays, fmtShort, fmtLong, DAYS_LETTER, dow, esc } from './util.js';
import { weekExtras } from './habits.js';
import { tasksExtras } from './tasks.js';
import { plannedMin } from './schedule.js';

registerCollections({ projects: [] });

const active = () => state.projects.filter(p => !p.doneAt);
const minsOn = (p, days) => p.log.filter(x => days.includes(x.date)).reduce((a, x) => a + x.min, 0);
const weekDays = start => Array.from({ length: 7 }, (_, i) => addDays(start, i));
const fmtH = min => {
  if (!min) return '0 h';
  const h = min / 60;
  return h < 1 ? `${min} min` : `${Number.isInteger(h) ? h : h.toFixed(1)} h`;
};
function targetLabel(p) {
  if (!p.target) return '';
  const n = diffDays(today(), p.target);
  return n > 1 ? `faltan ${n} días` : n === 1 ? 'mañana es la fecha' : n === 0 ? 'hoy es la fecha' : `fecha pasada hace ${-n} días`;
}

function cardHTML(p) {
  const done = minsOn(p, weekDays(weekStart(today())));
  const goal = p.goalH * 60;
  const pct = goal ? Math.min(100, (100 * done) / goal) : 0;
  const tl = targetLabel(p);
  return `<div class="card proj">
    <button class="proj-name" data-action="proj.edit" data-id="${p.id}">${esc(p.name)}<small>${fmtH(done)} de ${fmtH(goal)} esta semana${plannedMin(p.id) ? ` · ${fmtH(plannedMin(p.id))} en tu horario` : ''}${tl ? ' · ' + tl : ''}</small></button>
    <div class="track"><span style="width:${pct}%" class="${done >= goal && goal ? 'met' : ''}"></span></div>
    <div class="row2"><button data-action="proj.log" data-id="${p.id}" data-min="30">+30 min</button><button data-action="proj.log" data-id="${p.id}" data-min="60">+1 h</button></div>
  </div>`;
}

// Sección (baja prioridad): al final de Hoy y de Tareas.
export function projectsSection({ withNew = false } = {}) {
  const list = active();
  if (!list.length && !withNew) return '';
  return `<section class="projects"><h2>Proyectos</h2>${list.map(cardHTML).join('')}
    ${withNew ? `<button class="link" data-action="proj.new">＋ Nuevo proyecto de largo plazo</button>
    ${state.projects.some(p => p.doneAt) ? '<button class="link" data-action="nav.go" data-to="proyectos-archivo">Ver proyectos completados</button>' : ''}` : ''}</section>`;
}

function formSheet(p) {
  return `<form data-submit="proj.save" ${p ? `data-id="${p.id}"` : ''} class="sheet-form">
    <h2>${p ? 'Editar proyecto' : 'Nuevo proyecto'}</h2>
    <label class="field">Nombre<input name="name" value="${esc(p ? p.name : '')}" required autocomplete="off" placeholder="Ej. Aprender inglés"></label>
    <label class="field">Meta de horas por semana<input name="goalH" inputmode="decimal" value="${p ? p.goalH : 3}" required></label>
    <label class="field">Fecha objetivo (opcional)<input name="target" type="date" value="${p && p.target ? p.target : ''}"></label>
    <button class="primary block">Guardar</button>
    ${p ? `${p.log.length ? `<h2 class="sub">Últimos registros</h2>${p.log.slice(-6).reverse().map(x => `<div class="edit-row"><span class="grow">${esc(fmtShort(x.date))} · ${fmtH(x.min)}</span><button type="button" class="icon small" data-action="proj.unlog" data-id="${p.id}" data-lid="${x.id}" aria-label="Borrar">✕</button></div>`).join('')}` : ''}
      <button type="button" class="block" data-action="proj.done" data-id="${p.id}">${p.doneAt ? 'Reabrir proyecto' : '✓ Marcar como completado'}</button>
      <button type="button" class="block danger" data-action="proj.delete" data-id="${p.id}">Eliminar</button>` : ''}
  </form>`;
}

function archiveScreen() {
  const list = state.projects.filter(p => p.doneAt).sort((a, b) => b.doneAt.localeCompare(a.doneAt));
  const total = p => p.log.reduce((a, x) => a + x.min, 0);
  return `<div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Proyectos completados</h1></div>
    ${list.map(p => `<button class="check-row done" data-action="proj.edit" data-id="${p.id}"><span class="box">✓</span>
      <span class="label">${esc(p.name)}<small>${fmtH(total(p))} en total · terminado ${esc(fmtLong(p.doneAt.slice(0, 10)))}</small></span></button>`).join('') || '<p class="muted">Aún no hay proyectos completados.</p>'}`;
}

// Resumen semanal: horas por día y total contra la meta.
weekExtras.push(days => {
  const list = state.projects.filter(p => (!p.doneAt || p.doneAt.slice(0, 10) >= days[0]) && p.createdAt.slice(0, 10) <= days[6]);
  if (!list.length) return '';
  const t0 = today();
  const rows = list.map(p => {
    const cells = days.map(d => {
      const m = minsOn(p, [d]);
      return `<td class="ncell ${d === t0 ? 'partial' : ''}">${d > t0 || !m ? '' : (m / 60).toFixed(1).replace('.0', '')}</td>`;
    }).join('');
    const tot = minsOn(p, days), goal = p.goalH * 60;
    return `<tr><th class="hname">${esc(p.name)}<small class="${tot >= goal ? 'good' : ''}">${fmtH(tot)} de ${fmtH(goal)}</small></th>${cells}</tr>`;
  }).join('');
  return `<h2>Proyectos</h2>
    <div class="grid-wrap"><table class="grid ntable"><thead><tr><th></th>${days.map(d => `<th class="${d === t0 ? 'today' : ''}">${DAYS_LETTER[dow(d)]}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="muted small">Horas por día.</p>`;
});

tasksExtras.push(() => projectsSection({ withNew: true }));

registerScreens({ 'proyectos-archivo': { tab: 'tareas', render: archiveScreen } });

const find = id => state.projects.find(p => p.id === id);
registerActions({
  'proj.new': () => openSheet(() => formSheet(null)),
  'proj.edit': d => openSheet(() => formSheet(find(d.id))),
  'proj.save': (d, form) => {
    const name = form.name.value.trim();
    const goalH = parseFloat(form.goalH.value.replace(',', '.'));
    if (!name || isNaN(goalH) || goalH < 0) return;
    const p = d.id ? find(d.id) : null;
    if (p) Object.assign(p, { name, goalH, target: form.target.value || null });
    else state.projects.push({ id: uid(), name, goalH, target: form.target.value || null, createdAt: new Date().toISOString(), doneAt: null, log: [] });
    save('projects');
    closeSheet();
    refresh();
  },
  'proj.log': d => {
    const p = find(d.id);
    p.log.push({ id: uid(), date: today(), min: Number(d.min) });
    save('projects');
    toast(`+${fmtH(Number(d.min))} en ${p.name}`);
    refresh();
  },
  'proj.unlog': d => {
    const p = find(d.id);
    p.log = p.log.filter(x => x.id !== d.lid);
    save('projects');
    rerenderSheet();
    refresh();
  },
  'proj.done': d => {
    const p = find(d.id);
    p.doneAt = p.doneAt ? null : new Date().toISOString();
    save('projects');
    closeSheet();
    if (p.doneAt) toast('Proyecto completado');
    refresh();
  },
  'proj.delete': d => {
    if (!confirm('¿Eliminar este proyecto y sus horas?')) return;
    state.projects = state.projects.filter(p => p.id !== d.id);
    save('projects');
    closeSheet();
    refresh();
  }
});
