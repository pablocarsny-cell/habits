// Arranque: carga módulos, sesión y pantallas generales (Hoy, Más, login).
// Para agregar un módulo nuevo (fotos, finanzas...): crea js/<modulo>.js que
// registre sus colecciones, pantallas y acciones, e impórtalo aquí.

import { initStore, state, exportAll, importAll } from './store.js';
import { registerScreens, registerActions, render, refresh, go, goTab, initDelegation, toast } from './ui.js';
import { today, download, toCSV, esc } from './util.js';
import { habitsSection } from './habits.js';
import { todayCard } from './workout.js';
import { overdueSection, todayTasksSection } from './tasks.js';
import { foodSection, syncPhotos } from './food.js';
import { syncWhoop, handleReturn } from './whoop.js';
import { weightLink } from './body.js';
import './reminders.js';
import './schedule.js';
import { projectsSection } from './projects.js';
import { cloudEnabled, initCloud, ensureOwner, pull, push, signIn, signUp, signOut, currentUser, setRemoteChangeHandler, syncError } from './cloud.js';

function homeScreen(params) {
  const date = params.date || today();
  if (date !== today()) return habitsSection(date);
  return overdueSection() + habitsSection(date) + foodSection() + weightLink() + todayCard() + todayTasksSection() + projectsSection();
}

function moreScreen() {
  const u = currentUser();
  return `<div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Ajustes</h1></div>
    <section class="menu">
      <button data-action="nav.go" data-to="habitos-editar">Hábitos<small>agregar, renombrar, archivar, ordenar</small></button>
      <button data-action="nav.go" data-to="rutinas">Rutinas<small>rutinas guardadas, ciclo, descanso, otras actividades</small></button>
      <button data-action="nav.go" data-to="ejercicios">Ejercicios<small>biblioteca e historial</small></button>
      <button data-action="nav.go" data-to="horario">Horario<small>bloques fijos de la semana: clases, gym, comidas, dormir</small></button>
      <button data-action="nav.go" data-to="tareas-archivo">Tareas completadas</button>
      <button data-action="nav.go" data-to="metas">Metas de comida<small>calcularlas con tu peso y Whoop, comidas frecuentes</small></button>
      ${cloudEnabled ? '<button data-action="nav.go" data-to="recordatorios">Recordatorios<small>aviso si no has registrado comida o hábitos</small></button>' : ''}
      ${cloudEnabled ? '<button data-action="nav.go" data-to="whoop">Whoop<small>sueño, recovery, calorías</small></button>' : ''}
    </section>
    <section><h2>Respaldo</h2>
      <button class="block" data-action="data.json">Exportar todo (JSON)</button>
      <button class="block" data-action="data.csv">Exportar a CSV (Excel)</button>
      <label class="block button">Importar respaldo JSON<input type="file" accept="application/json,.json" data-change="data.import" hidden></label>
    </section>
    ${cloudEnabled ? `<section><h2>Cuenta</h2><p class="muted">${esc(u ? u.email : '')} · <span class="sync-label"></span></p>${syncError() ? `<p class="error small">${esc(syncError())}</p>` : ''}
      <button class="block" data-action="auth.out">Cerrar sesión</button></section>` : ''}`;
}

function loginScreen(params) {
  const up = params.mode === 'up';
  return `<div class="login">
    <h1>Hábitos</h1>
    <p class="muted">Tus datos son privados: solo tu cuenta puede verlos.</p>
    <form data-submit="auth.in" data-mode="${up ? 'up' : 'in'}" class="sheet-form">
      <h2>${up ? 'Crear cuenta' : 'Entrar'}</h2>
      <input name="email" type="email" placeholder="Correo" autocomplete="email" value="${esc(params.email || '')}" required>
      <input name="password" type="password" placeholder="Contraseña (mín. 6)" autocomplete="${up ? 'new-password' : 'current-password'}" minlength="6" required>
      ${params.error ? `<p class="error">${esc(params.error)}</p>` : ''}
      <button class="primary block">${up ? 'Crear cuenta' : 'Entrar'}</button>
    </form>
    <button class="link" data-action="auth.mode" data-mode="${up ? 'in' : 'up'}">${up ? 'Ya tengo cuenta: entrar' : '¿Primera vez? Crear cuenta'}</button></div>`;
}

registerScreens({
  hoy: { render: homeScreen },
  mas: { render: moreScreen, fab: false },
  login: { render: loginScreen, fab: false }
});

function csvExports() {
  const names = Object.fromEntries(state.habits.map(h => [h.id, h.name]));
  const habits = [['fecha', 'habito', 'origen']];
  for (const [d, m] of Object.entries(state.habitLogs).sort()) for (const [id, src] of Object.entries(m)) habits.push([d, names[id] || id, src]);
  const ex = Object.fromEntries(state.exercises.map(e => [e.id, e.name]));
  const sets = [['fecha', 'ejercicio', 'serie', 'peso_lb', 'reps']];
  for (const s of state.sets.slice().sort((a, b) => (a.date + a.at).localeCompare(b.date + b.at))) sets.push([s.date, ex[s.exerciseId] || s.exerciseId, s.n, s.weight, s.reps]);
  const tasks = [['titulo', 'fecha_limite', 'avances', 'nota', 'completada']];
  for (const t of state.tasks) tasks.push([t.title, t.due || '', t.progress.map(p => p.date + (p.done ? ' ✓' : '')).join(' | '), t.note, t.completedDay || '']);
  const proj = [['proyecto', 'fecha', 'minutos']];
  for (const pr of state.projects) for (const x of pr.log) proj.push([pr.name, x.date, x.min]);
  const peso = [['fecha', 'kg']];
  for (const w of state.weights.slice().sort((a, b) => a.date.localeCompare(b.date))) peso.push([w.date, w.kg]);
  return { habitos: habits, series: sets, tareas: tasks, proyectos: proj, peso };
}

function authError(err) {
  const m = (err && err.message) || String(err);
  const map = {
    'Invalid login credentials': 'Correo o contraseña incorrectos. Si aún no tienes cuenta, toca "¿Primera vez? Crear cuenta".',
    'Email not confirmed': 'Tu correo no está confirmado. En Supabase → Authentication → Users, abre tu usuario y confírmalo (o bórralo y vuelve a crear la cuenta con "Confirm email" apagado).',
    'User already registered': 'Ese correo ya tiene cuenta. Toca "Entrar".',
    'Signups not allowed for this instance': 'Los registros nuevos están desactivados en Supabase.'
  };
  return map[m] || `Error: ${m}`;
}

registerActions({
  'nav.go': d => go(d.to),
  'nav.tab': d => goTab(d.to),
  'data.json': () => download(`habitos-${today()}.json`, JSON.stringify(exportAll(), null, 1)),
  'data.csv': () => {
    const files = csvExports();
    Object.entries(files).forEach(([name, rows], i) => setTimeout(() => download(`${name}-${today()}.csv`, '﻿' + toCSV(rows), 'text/csv'), i * 400));
  },
  'data.import': async (d, el) => {
    const f = el.files[0];
    if (!f) return;
    if (!confirm('Esto reemplaza los datos actuales con los del archivo. ¿Continuar?')) { el.value = ''; return; }
    try {
      await importAll(JSON.parse(await f.text()));
      toast('Datos importados');
      render();
    } catch (e) {
      alert('No se pudo importar: ' + e.message);
    }
  },
  'auth.mode': d => go('login', { mode: d.mode }, { replace: true }),
  'auth.in': async (d, form) => {
    const email = form.email.value.trim(), password = form.password.value;
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      if (d.mode === 'up') {
        const r = await signUp(email, password);
        if (r === 'confirm') return go('login', { mode: 'in', email, error: 'Cuenta creada pero falta confirmar el correo (o ya existía). Revisa tu correo, o apaga "Confirm email" en Supabase, y toca Entrar.' }, { replace: true });
      } else {
        await signIn(email, password);
      }
      await ensureOwner();
      await pull();
      syncPhotos();
      goTab('hoy');
    } catch (err) {
      go('login', { mode: d.mode, email, error: authError(err) }, { replace: true });
    }
  },
  'auth.out': async () => {
    if (!confirm('¿Cerrar sesión? Los datos quedan en la nube y se borran de este teléfono.')) return;
    await signOut();
    goTab('login');
  }
});

async function boot() {
  initDelegation();
  document.querySelectorAll('#tabs [data-tab]').forEach(b => b.addEventListener('click', () => goTab(b.dataset.tab)));
  await initStore();
  const { user } = await initCloud();
  setRemoteChangeHandler(() => refresh());
  if (cloudEnabled && !user) {
    goTab('login');
  } else {
    if (user) { await ensureOwner(); pull().then(() => { syncPhotos(); handleReturn(); syncWhoop(); }); }
    goTab('hoy');
  }
  // Al volver a la app al día siguiente, "Hoy" debe ser hoy.
  let lastDay = today();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && today() !== lastDay) { lastDay = today(); render(); }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
  window.addEventListener('beforeunload', () => push());
}

boot().catch(e => {
  document.getElementById('main').innerHTML = `<p class="error">Error al iniciar: ${esc(e.message)}</p>`;
  console.error(e);
});
