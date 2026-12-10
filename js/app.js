// Arranque: carga módulos, sesión y pantallas generales (Hoy, Más, login).
// Para agregar un módulo nuevo (fotos, finanzas...): crea js/<modulo>.js que
// registre sus colecciones, pantallas y acciones, e impórtalo aquí.

import { initStore, state, exportAll, importAll } from './store.js';
import { registerScreens, registerActions, render, refresh, go, goTab, initDelegation, toast } from './ui.js';
import { today, download, toCSV, esc } from './util.js';
import { habitsSection } from './habits.js';
import { todayCard } from './workout.js';
import { overdueSection, todayTasksSection } from './tasks.js';
import { cloudEnabled, initCloud, ensureOwner, pull, push, signIn, signUp, signOut, currentUser, setRemoteChangeHandler } from './cloud.js';

function homeScreen(params) {
  const date = params.date || today();
  if (date !== today()) return habitsSection(date);
  return overdueSection() + habitsSection(date) + todayCard() + todayTasksSection();
}

function moreScreen() {
  const u = currentUser();
  return `<h1 class="screen-title">Más</h1>
    <section class="menu">
      <button data-action="nav.go" data-to="habitos-editar">Hábitos<small>agregar, renombrar, archivar, ordenar</small></button>
      <button data-action="nav.go" data-to="rutina">Rutina<small>ejercicios por día, series, descansos</small></button>
      <button data-action="nav.go" data-to="ejercicios">Ejercicios<small>biblioteca e historial</small></button>
      <button data-action="nav.go" data-to="tareas-archivo">Tareas completadas</button>
    </section>
    <section><h2>Respaldo</h2>
      <button class="block" data-action="data.json">Exportar todo (JSON)</button>
      <button class="block" data-action="data.csv">Exportar a CSV (Excel)</button>
      <label class="block button">Importar respaldo JSON<input type="file" accept="application/json,.json" data-change="data.import" hidden></label>
    </section>
    ${cloudEnabled ? `<section><h2>Cuenta</h2><p class="muted">${esc(u ? u.email : '')} · <span class="sync-label"></span></p>
      <button class="block" data-action="auth.out">Cerrar sesión</button></section>` : ''}`;
}

function loginScreen(params) {
  return `<div class="login">
    <h1>Hábitos</h1>
    <p class="muted">Tus datos son privados: solo tu cuenta puede verlos.</p>
    <form data-submit="auth.in" class="sheet-form">
      <input name="email" type="email" placeholder="Correo" autocomplete="email" required>
      <input name="password" type="password" placeholder="Contraseña (mín. 6)" autocomplete="current-password" minlength="6" required>
      ${params.error ? `<p class="error">${esc(params.error)}</p>` : ''}
      <button class="primary block" name="mode" value="in">Entrar</button>
      <button class="block" name="mode" value="up">Crear cuenta</button>
    </form></div>`;
}

registerScreens({
  hoy: { render: homeScreen },
  mas: { render: moreScreen },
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
  return { habitos: habits, series: sets, tareas: tasks };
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
  'auth.in': async (d, form, e) => {
    const email = form.email.value.trim(), password = form.password.value;
    try {
      if (e.submitter && e.submitter.value === 'up') {
        const r = await signUp(email, password);
        if (r === 'confirm') return go('login', { error: 'Revisa tu correo para confirmar la cuenta y luego entra.' }, { replace: true });
      } else {
        await signIn(email, password);
      }
      await ensureOwner();
      await pull();
      goTab('hoy');
    } catch (err) {
      go('login', { error: err.message === 'Invalid login credentials' ? 'Correo o contraseña incorrectos.' : err.message }, { replace: true });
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
    if (user) { await ensureOwner(); pull(); }
    goTab('hoy');
  }
  // Al volver a la app al día siguiente, "Hoy" debe ser hoy.
  let lastDay = today();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && today() !== lastDay) { lastDay = today(); render(); }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  window.addEventListener('beforeunload', () => push());
}

boot().catch(e => {
  document.getElementById('main').innerHTML = `<p class="error">Error al iniciar: ${esc(e.message)}</p>`;
  console.error(e);
});
