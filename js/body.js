// Peso corporal, metas calculadas y tendencias (gráficas por semanas).
// weights: [{ date, kg }]   (uno por día; el último del día manda)
// profile: { sex: 'h' | 'm', age, heightCm, pace }   pace = kg a bajar por semana

import { state, save, registerCollections } from './store.js';
import { registerActions, refresh, openSheet, closeSheet, toast } from './ui.js';
import { today, addDays, weekStart, fmtShort, esc } from './util.js';
import { weekExtras } from './habits.js';
import { nutrition, goalsExtras } from './food.js';
import { burnedOn } from './whoop.js';

registerCollections({ weights: [], profile: { sex: 'h', age: null, heightCm: null, pace: 0.5 } });

const KCAL_PER_KG = 7700;
const n0 = x => Math.round(x).toLocaleString('es-MX');
const sorted = () => state.weights.slice().sort((a, b) => a.date.localeCompare(b.date));
export function latestWeight() { const w = sorted(); return w.length ? w[w.length - 1] : null; }
const weightOn = d => { const w = state.weights.find(x => x.date === d); return w ? w.kg : null; };

// ---------- registro de peso (Hoy) ----------
export function weightLink() {
  const w = weightOn(today());
  return `<button class="link small-link" data-action="body.weigh">⚖ ${w != null ? `Peso de hoy: ${w} kg` : 'Registrar peso de hoy'}</button>`;
}
function weighSheet() {
  const last = latestWeight();
  return `<form data-submit="body.saveWeight" class="sheet-form">
    <h2>Peso de hoy</h2>
    <label class="field">Kilos<input name="kg" inputmode="decimal" value="${weightOn(today()) ?? (last ? last.kg : '')}" required autofocus></label>
    <p class="muted small">Pésate a la misma hora (mejor en la mañana, antes de desayunar).${last ? ` Último: ${last.kg} kg el ${esc(fmtShort(last.date))}.` : ''}</p>
    <button class="primary block">Guardar</button>
  </form>`;
}

// ---------- metas calculadas ----------
// Gasto diario: promedio de calorías quemadas en Whoop (últimos 14 días completos); sin Whoop, estimado.
function tdee() {
  const vals = [];
  for (let i = 1; i <= 14; i++) { const b = burnedOn(addDays(today(), -i)); if (b != null) vals.push(b); }
  if (vals.length >= 5) return { kcal: vals.reduce((a, b) => a + b, 0) / vals.length, src: `promedio de Whoop en ${vals.length} días` };
  const p = state.profile, w = latestWeight();
  if (!w || !p.age || !p.heightCm) return null;
  const bmr = 10 * w.kg + 6.25 * p.heightCm - 5 * p.age + (p.sex === 'm' ? -161 : 5);
  return { kcal: bmr * 1.5, src: 'estimado con tus datos (sin Whoop)' };
}
export function suggestedGoals() {
  const w = latestWeight(), t = tdee();
  if (!w || !t) return null;
  const p = state.profile;
  let kcal = t.kcal - (p.pace * KCAL_PER_KG) / 7;
  const floor = t.kcal * 0.75; // no más de 25 % de déficit
  const limited = kcal < floor;
  kcal = Math.round(Math.max(kcal, floor) / 10) * 10;
  const protein = Math.round(2 * w.kg);
  const fat = Math.round(0.8 * w.kg);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  return { kcal, protein, carbs, fat, tdee: Math.round(t.kcal), src: t.src, limited };
}
goalsExtras.push(() => {
  const p = state.profile, w = latestWeight(), s = suggestedGoals();
  const f = (k, l, extra = '') => `<label class="field">${l}<input inputmode="decimal" value="${p[k] ?? ''}" data-change="body.profile" data-k="${k}" ${extra}></label>`;
  return `<section><h2>Calcular mis metas</h2>
    <div class="nums">${f('age', 'Edad')}${f('heightCm', 'Estatura cm')}
      <label>Peso kg<input inputmode="decimal" value="${w ? w.kg : ''}" data-change="body.weightInline"></label></div>
    <div class="chips center">${[['h', 'Hombre'], ['m', 'Mujer']].map(([v, l]) => `<button class="chip ${p.sex === v ? 'on' : ''}" data-action="body.set" data-k="sex" data-v="${v}">${l}</button>`).join('')}</div>
    <p class="muted small">Bajar por semana:</p>
    <div class="chips center">${[0.25, 0.5, 0.75].map(v => `<button class="chip ${p.pace === v ? 'on' : ''}" data-action="body.set" data-k="pace" data-v="${v}">${v} kg</button>`).join('')}</div>
    ${s ? `<div class="card calc">
      <p>Gastas ≈<b>${n0(s.tdee)} kcal</b> al día (${esc(s.src)}).</p>
      <p>Meta: <b>${n0(s.kcal)} kcal</b> · proteína <b>${s.protein} g</b> · carbos <b>${s.carbs} g</b> · grasa <b>${s.fat} g</b></p>
      ${s.limited ? '<p class="warn small">Lo limité a 25 % menos de lo que gastas para no perder músculo.</p>' : ''}
      <p class="muted small">Proteína 2 g por kg y grasa 0.8 g por kg para bajar grasa sin perder músculo. Se recalcula cuando cambia tu peso o tu Whoop.</p>
      <button class="primary block" data-action="body.apply">Usar estas metas</button></div>`
      : '<p class="muted small">Llena edad, estatura y peso (o conecta Whoop y registra tu peso) para calcularlas.</p>'}
  </section>`;
});

// ---------- tendencias (Resumen) ----------
let range = 4; // semanas
function weeksBack(n) {
  const start = weekStart(today());
  return Array.from({ length: n }, (_, i) => addDays(start, -7 * (n - 1 - i)));
}
function lineChart2(series, labels, unit) {
  const all = series.flatMap(s => s.values).filter(v => v != null);
  if (!all.length) return '<p class="muted small">Aún no hay datos.</p>';
  const W = 320, H = 150, P = 30;
  let min = Math.min(...all), max = Math.max(...all);
  if (max - min < 1) { min -= 1; max += 1; }
  const n = labels.length;
  const x = i => (n === 1 ? W / 2 : P + (i * (W - P - 8)) / (n - 1));
  const y = v => H - 22 - ((v - min) / (max - min)) * (H - 36);
  const lines = series.map(s => {
    const pts = s.values.map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean);
    return `<polyline class="${s.cls}" points="${pts.join(' ')}"/>${s.values.map((v, i) => (v == null ? '' : `<circle class="${s.cls}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3"/>`)).join('')}`;
  }).join('');
  const fmt = v => (Math.abs(v) >= 100 ? n0(v) : v.toFixed(1));
  return `<svg viewBox="0 0 ${W} ${H}" class="chart trend" role="img">
    <text x="2" y="${y(max) + 4}" class="ax">${fmt(max)}</text><text x="2" y="${y(min) + 4}" class="ax">${fmt(min)}</text>
    ${lines}
    <text x="${P}" y="${H - 4}" class="ax">${esc(labels[0])}</text><text x="${W - 8}" y="${H - 4}" class="ax" text-anchor="end">${esc(labels[n - 1])}</text>
    <text x="${W - 2}" y="10" class="ax" text-anchor="end">${unit}</text></svg>
    <div class="legend">${series.map(s => `<span class="${s.cls}">● ${esc(s.label)}</span>`).join('')}</div>`;
}
const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

function trendsHTML() {
  const t0 = today();
  const weeks = weeksBack(range);
  const labels = weeks.map(w => fmtShort(w));
  const daysOf = w => Array.from({ length: 7 }, (_, i) => addDays(w, i)).filter(d => d < t0);
  const inW = [], outW = [], kgW = [];
  for (const w of weeks) {
    const ds = daysOf(w);
    inW.push(avg(ds.map(d => nutrition(d)).filter(n => n.analyzed).map(n => n.kcal)));
    outW.push(avg(ds.map(burnedOn).filter(v => v != null)));
    kgW.push(avg(Array.from({ length: 7 }, (_, i) => weightOn(addDays(w, i))).filter(v => v != null)));
  }
  // Peso esperado según el déficit: parte del primer peso del periodo y resta déficit/7700.
  const ws = sorted().filter(x => x.date >= weeks[0]);
  let expected = weeks.map(() => null), note = '';
  if (ws.length) {
    const w0 = ws[0];
    let acc = 0, days = 0;
    expected = weeks.map(w => {
      const end = addDays(w, 6);
      if (end < w0.date) return null;
      for (let d = w > w0.date ? w : w0.date; d <= end && d < t0; d = addDays(d, 1)) {
        const n = nutrition(d), b = burnedOn(d);
        if (n.analyzed && b != null) { acc += b - n.kcal; days++; }
      }
      return w0.kg - acc / KCAL_PER_KG;
    });
    const last = ws[ws.length - 1];
    note = days ? `Desde el ${esc(fmtShort(w0.date))}: déficit acumulado ${n0(acc)} kcal ≈ ${(acc / KCAL_PER_KG).toFixed(2)} kg en ${days} días con datos. En la báscula ${w0.kg - last.kg >= 0 ? 'bajaste' : 'subiste'} ${Math.abs(w0.kg - last.kg).toFixed(1)} kg.` : '';
  }
  return `<h2>Tendencias</h2>
    <div class="chips center">${[[4, '4 semanas'], [12, '3 meses'], [26, '6 meses']].map(([v, l]) => `<button class="chip ${range === v ? 'on' : ''}" data-action="body.range" data-v="${v}">${l}</button>`).join('')}</div>
    <p class="muted small center">Calorías por día (promedio de cada semana)</p>
    ${lineChart2([{ values: inW, cls: 's-in', label: 'Consumidas' }, { values: outW, cls: 's-out', label: 'Quemadas' }], labels, 'kcal')}
    <p class="muted small center">Peso (promedio de cada semana)</p>
    ${lineChart2([{ values: kgW, cls: 's-kg', label: 'Báscula' }, { values: expected, cls: 's-exp', label: 'Esperado por déficit' }], labels, 'kg')}
    ${note ? `<p class="muted small">${note}</p>` : ''}`;
}
weekExtras.push(() => trendsHTML());

registerActions({
  'body.weigh': () => openSheet(weighSheet),
  'body.saveWeight': (d, form) => {
    const kg = parseFloat(form.kg.value.replace(',', '.'));
    if (isNaN(kg) || kg < 20 || kg > 400) { toast('Peso no válido'); return; }
    state.weights = state.weights.filter(x => x.date !== today()).concat({ date: today(), kg });
    save('weights');
    closeSheet();
    toast('Peso guardado');
    refresh();
  },
  'body.weightInline': (d, el) => {
    const kg = parseFloat(el.value.replace(',', '.'));
    if (isNaN(kg) || kg < 20 || kg > 400) return;
    state.weights = state.weights.filter(x => x.date !== today()).concat({ date: today(), kg });
    save('weights');
    refresh();
  },
  'body.profile': (d, el) => {
    const v = parseFloat(el.value.replace(',', '.'));
    state.profile[d.k] = isNaN(v) ? null : v;
    save('profile');
    refresh();
  },
  'body.set': d => {
    state.profile[d.k] = d.k === 'pace' ? Number(d.v) : d.v;
    save('profile');
    refresh();
  },
  'body.apply': () => {
    const s = suggestedGoals();
    if (!s) return;
    Object.assign(state.goals, { kcal: s.kcal, protein: s.protein, carbs: s.carbs, fat: s.fat });
    save('goals');
    toast('Metas actualizadas');
    refresh();
  },
  'body.range': d => { range = Number(d.v); refresh(); }
});
