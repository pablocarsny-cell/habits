// Fase 5: horario semanal fijo.
// schedule: { blocks: [{ id, name, kind, days: [0..6], start: 'HH:MM', end: 'HH:MM', projectId }] }
//   kind: 'clase' | 'ejercicio' | 'comida' | 'dormir' | 'proyecto' | 'otro'
//   Si end <= start el bloque cruza la medianoche (p. ej. dormir 23:00–07:00).
// Los bloques de proyecto se confirman con un toque en Hoy y suman horas al proyecto.

import { state, save, registerCollections, uid } from './store.js';
import { registerScreens, registerActions, refresh, openSheet, closeSheet, toast } from './ui.js';
import { today, addDays, weekStart, dow, DAYS_LETTER, DAYS_SHORT, esc } from './util.js';
import { dayExtras } from './habits.js';
import { tasksExtras } from './tasks.js';
import { bedtimeHooks } from './whoop.js';

registerCollections({ schedule: { blocks: [] } });

export const KINDS = [['clase', 'Clase'], ['ejercicio', 'Ejercicio'], ['comida', 'Comida'], ['dormir', 'Dormir'], ['proyecto', 'Proyecto'], ['otro', 'Otro']];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const toHHMM = m => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export function fmtT(m) {
  m = ((m % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), mm = m % 60;
  const h12 = h % 12 || 12;
  return `${h12}${mm ? ':' + String(mm).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`;
}
const blocks = () => state.schedule.blocks;
const dur = b => { const s = toMin(b.start), e = toMin(b.end); return e > s ? e - s : e + 1440 - s; };
const daysLabel = days => ORDER.filter(d => days.includes(d)).map(d => DAYS_SHORT[d].toLowerCase()).join(', ');

// Tramos de un día de la semana [{ b, s, e }] en minutos 0–1440 (los nocturnos se parten).
function segments(g) {
  const out = [];
  for (const b of blocks()) {
    const s = toMin(b.start), e = toMin(b.end);
    if (b.days.includes(g)) out.push({ b, s, e: e > s ? e : 1440 });
    if (e <= s && b.days.includes((g + 6) % 7) && e > 0) out.push({ b, s: 0, e });
  }
  return out.sort((a, c) => a.s - c.s);
}
const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };

// Minutos por semana de bloques de un proyecto (para la tarjeta del proyecto).
export function plannedMin(projectId) {
  return blocks().filter(b => b.kind === 'proyecto' && b.projectId === projectId).reduce((a, b) => a + dur(b) * b.days.length, 0);
}

// La hora de dormir del horario manda sobre la de Whoop para marcar "Dormir temprano".
bedtimeHooks.push(night => {
  const b = blocks().find(x => x.kind === 'dormir' && x.days.includes(dow(night)));
  return b ? b.start : null;
});

// ---------- Hoy: qué sigue + confirmar bloques de proyecto ----------
const projOf = b => (state.projects || []).find(p => p.id === b.projectId && !p.doneAt);
const confirmed = (b, d) => { const p = projOf(b); return p && p.log.some(x => x.blockId === b.id && x.date === d); };
dayExtras.push(date => {
  if (date !== today() || !blocks().length) return '';
  const n = nowMin();
  const segs = segments(dow(date));
  const cur = segs.find(x => x.s <= n && n < x.e);
  const next = segs.find(x => x.s > n);
  const parts = [];
  if (cur) parts.push(`Ahora: <b>${esc(cur.b.name)}</b> hasta ${fmtT(cur.e)}`);
  if (next) parts.push(`Sigue: <b>${esc(next.b.name)}</b> a las ${fmtT(next.s)}`);
  const pend = segs.filter(x => x.b.kind === 'proyecto' && x.e <= n && projOf(x.b) && !confirmed(x.b, date));
  if (!parts.length && !pend.length) return '';
  return `<div class="sched-line">${parts.length ? `<p>${parts.join(' · ')}</p>` : ''}
    ${pend.map(x => `<button class="small" data-action="sch.confirm" data-id="${x.b.id}" data-min="${x.e - x.s}">✓ Hice ${esc(x.b.name)} (${fmtT(x.s)}–${fmtT(x.e)})</button>`).join('')}</div>`;
});

// ---------- Tareas: semana tipo calendario ----------
const H0 = 6, H1 = 24, PX = 26; // de 6 AM a medianoche, 26 px por hora
function weekCalendar() {
  const t0 = today();
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart(t0), i));
  const n = nowMin();
  const hours = Array.from({ length: H1 - H0 }, (_, i) => `<div class="cal-h" style="top:${i * PX}px">${fmtT((H0 + i) * 60).replace(':00', '')}</div>`).join('');
  const cols = days.map(d => {
    const g = dow(d);
    const segs = segments(g).filter(x => x.e > H0 * 60).map(x => {
      const s = Math.max(x.s, H0 * 60);
      return `<button class="cal-b k-${x.b.kind}" style="top:${((s - H0 * 60) / 60) * PX}px;height:${Math.max(14, ((x.e - s) / 60) * PX - 2)}px" data-action="sch.edit" data-id="${x.b.id}">${esc(x.b.name)}</button>`;
    }).join('');
    const nowLine = d === t0 && n >= H0 * 60 ? `<div class="cal-now" style="top:${((n - H0 * 60) / 60) * PX}px"></div>` : '';
    return `<div class="cal-col ${d === t0 ? 'today' : ''}" data-action="sch.gap" data-day="${g}">${segs}${nowLine}</div>`;
  }).join('');
  const head = days.map(d => `<div class="${d === t0 ? 'today' : ''}">${DAYS_LETTER[dow(d)]}</div>`).join('');
  return `<section class="sched"><h2>Horario de la semana</h2>
    <div class="cal-head"><div></div>${head}</div>
    <div class="cal" style="height:${(H1 - H0) * PX}px"><div class="cal-hours">${hours}</div>${cols}</div>
    <p class="muted small">Toca un espacio libre para agregar un bloque. Edítalo en ⚙ → Horario.</p></section>`;
}
tasksExtras.unshift(weekCalendar); // arriba de Proyectos

// ---------- ⚙ → Horario ----------
function blockSheet(b) {
  const projects = (state.projects || []).filter(p => !p.doneAt);
  return `<form data-submit="sch.save" ${b.id ? `data-id="${b.id}"` : ''} class="sheet-form">
    <h2>${b.id ? 'Editar bloque' : 'Nuevo bloque'}</h2>
    <input name="name" value="${esc(b.name || '')}" placeholder="Nombre (ej. Microeconomía)" autocomplete="off" required>
    <div class="chips wrap">${KINDS.map(([v, l]) => `<label class="chip"><input type="radio" name="kind" value="${v}" ${v === (b.kind || 'clase') ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    ${projects.length ? `<label class="field">Proyecto (si es tiempo de proyecto)<select name="projectId"><option value="">—</option>${projects.map(p => `<option value="${p.id}" ${p.id === b.projectId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : ''}
    <div class="chips center">${ORDER.map(d => `<label class="chip"><input type="checkbox" name="days" value="${d}" ${(b.days || []).includes(d) ? 'checked' : ''}><span>${DAYS_LETTER[d]}</span></label>`).join('')}</div>
    <div class="row2"><label class="field">Empieza<input type="time" name="start" value="${b.start || '18:00'}" required></label><label class="field">Termina<input type="time" name="end" value="${b.end || '19:00'}" required></label></div>
    <button class="primary block">Guardar</button>
    ${b.id ? `<button type="button" class="block danger" data-action="sch.delete" data-id="${b.id}">Eliminar bloque</button>` : ''}
  </form>`;
}

// Sugerencias simples (sin AI).
function suggestions() {
  const out = [];
  for (const b of blocks().filter(x => x.kind === 'dormir')) {
    const wake = toMin(b.start) + 8 * 60;
    if (dur(b) !== 480) out.push({ text: `Te duermes a las ${fmtT(toMin(b.start))}: para dormir 8 h despierta a las ${fmtT(wake)}.`, label: 'Ajustar', fix: { id: b.id, end: toHHMM(wake) } });
  }
  const dinnerDays = {};
  for (const g of ORDER) {
    const segs = segments(g);
    const cls = segs.filter(x => x.b.kind === 'clase' && x.e >= 18 * 60 && x.e <= 22 * 60 + 30).pop();
    if (!cls) continue;
    if (segs.some(x => x.b.kind === 'comida' && x.s >= cls.e && x.s <= cls.e + 120)) continue;
    const at = cls.e + 15;
    (dinnerDays[at] || (dinnerDays[at] = [])).push(g);
  }
  for (const [at, days] of Object.entries(dinnerDays)) {
    const s = Number(at);
    out.push({ text: `Cena después de clase: ${daysLabel(days)} a las ${fmtT(s)}.`, label: 'Agregar cena', add: { name: 'Cena', kind: 'comida', days, start: toHHMM(s), end: toHHMM(s + 30) } });
  }
  for (const p of (state.projects || []).filter(x => !x.doneAt)) {
    let missing = p.goalH * 60 - plannedMin(p.id);
    if (missing < 60) continue;
    const gaps = [];
    for (const g of [1, 2, 3, 4, 5, 6, 0]) {
      if (missing < 60) break;
      // Deja 1 h libre después de una clase de tarde para cenar.
      const busy = segments(g).map(x => ({ s: x.s, e: x.b.kind === 'clase' && x.e >= 18 * 60 ? x.e + 60 : x.e }));
      for (let st = 18 * 60; st + 60 <= 22 * 60; st += 30) {
        if (!busy.some(x => x.s < st + 60 && x.e > st)) { gaps.push([g, st]); missing -= 60; break; }
      }
    }
    if (!gaps.length) continue;
    out.push({
      text: `${p.name}: tu meta es ${p.goalH} h/semana y el horario tiene ${+(plannedMin(p.id) / 60).toFixed(1)} h. Huecos libres: ${gaps.map(([g, st]) => `${DAYS_SHORT[g].toLowerCase()} ${fmtT(st)}–${fmtT(st + 60)}`).join(', ')}.`,
      label: 'Agregar al horario',
      add: gaps.map(([g, st]) => ({ name: p.name, kind: 'proyecto', projectId: p.id, days: [g], start: toHHMM(st), end: toHHMM(st + 60) }))
    });
  }
  return out;
}

function scheduleScreen() {
  const list = blocks().slice().sort((a, b) => a.start.localeCompare(b.start));
  const kindL = k => (KINDS.find(x => x[0] === k) || [k, k])[1];
  const sugs = suggestions();
  return `<div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Horario</h1></div>
    <p class="muted small">Tus bloques fijos de cada semana. Se ven en Tareas, y en Hoy te dice qué sigue.</p>
    <section class="menu">${list.map(b => `<button data-action="sch.edit" data-id="${b.id}"><span><i class="dotk k-${b.kind}"></i>${esc(b.name)}</span><small>${kindL(b.kind)} · ${daysLabel(b.days)} · ${fmtT(toMin(b.start))}–${fmtT(toMin(b.end))}</small></button>`).join('') || '<p class="muted">Aún no hay bloques.</p>'}</section>
    <button class="primary block" data-action="sch.new">＋ Agregar bloque</button>
    ${sugs.length ? `<section><h2>Sugerencias</h2>${sugs.map((s, i) => `<div class="card sug"><p>${esc(s.text)}</p><button class="small" data-action="sch.sug" data-i="${i}">${s.label}</button></div>`).join('')}</section>` : ''}`;
}

registerScreens({ horario: { tab: 'mas', render: scheduleScreen, fab: false } });

registerActions({
  'sch.new': () => openSheet(() => blockSheet({ days: [1, 2, 3, 4, 5] })),
  'sch.edit': d => { const b = blocks().find(x => x.id === d.id); if (b) openSheet(() => blockSheet(b)); },
  'sch.gap': (d, el, e) => {
    if (e.target !== el) return;
    const y = e.clientY - el.getBoundingClientRect().top;
    const start = Math.min(23 * 60, H0 * 60 + Math.floor((y / PX) * 2) * 30);
    openSheet(() => blockSheet({ days: [Number(d.day)], start: toHHMM(start), end: toHHMM(start + 60) }));
  },
  'sch.save': (d, form) => {
    const days = [...form.querySelectorAll('input[name=days]:checked')].map(i => Number(i.value));
    const data = {
      name: form.name.value.trim(), kind: form.querySelector('input[name=kind]:checked')?.value || 'otro',
      days, start: form.start.value, end: form.end.value, projectId: form.projectId ? form.projectId.value || null : null
    };
    if (!data.name || !days.length || !data.start || !data.end) { toast('Falta nombre, días u horas'); return; }
    if (data.kind !== 'proyecto') data.projectId = null;
    const b = d.id && blocks().find(x => x.id === d.id);
    if (b) Object.assign(b, data); else blocks().push({ id: uid(), ...data });
    save('schedule');
    closeSheet();
    refresh();
  },
  'sch.delete': d => {
    if (!confirm('¿Eliminar este bloque?')) return;
    state.schedule.blocks = blocks().filter(x => x.id !== d.id);
    save('schedule');
    closeSheet();
    refresh();
  },
  'sch.sug': d => {
    const s = suggestions()[Number(d.i)];
    if (!s) return;
    if (s.fix) Object.assign(blocks().find(x => x.id === s.fix.id), { end: s.fix.end });
    if (s.add) [].concat(s.add).forEach(x => blocks().push({ id: uid(), projectId: null, ...x }));
    save('schedule');
    toast('Listo');
    refresh();
  },
  'sch.confirm': d => {
    const b = blocks().find(x => x.id === d.id);
    const p = projOf(b);
    if (!p) return;
    p.log.push({ id: uid(), date: today(), min: Number(d.min), blockId: b.id });
    save('projects');
    toast(`+${Number(d.min) / 60} h en ${p.name}`);
    refresh();
  }
});
