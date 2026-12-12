// Núcleo de UI: rutas, acciones por delegación, hoja inferior y avisos.

export const actions = {};   // nombre -> fn(dataset, el, event)
export const screens = {};   // nombre -> { tab, render(params) }
export const route = { screen: 'hoy', params: {} };
const history = [];

export function registerScreens(map) { Object.assign(screens, map); }
export function registerActions(map) { Object.assign(actions, map); }

export function go(screen, params = {}, { replace = false } = {}) {
  if (!replace && route.screen !== screen) history.push({ screen: route.screen, params: route.params });
  route.screen = screen;
  route.params = params;
  render();
  window.scrollTo(0, 0);
}
export function back() {
  const prev = history.pop() || { screen: 'hoy', params: {} };
  route.screen = prev.screen;
  route.params = prev.params;
  render();
}
export function goTab(screen) {
  history.length = 0;
  go(screen, {}, { replace: true });
}

let afterRender = [];
export function onAfterRender(fn) { afterRender.push(fn); }

export function render() {
  const s = screens[route.screen] || screens.hoy;
  const main = document.getElementById('main');
  const y = window.scrollY;
  main.innerHTML = s.render(route.params);
  document.querySelectorAll('#tabs [data-tab]').forEach(b => {
    b.classList.toggle('on', b.dataset.tab === (s.tab || route.screen));
  });
  document.getElementById('fab').hidden = s.fab === false;
  document.body.dataset.screen = route.screen;
  // ⚙ solo en las pestañas principales.
  document.getElementById('gear').hidden = !['hoy', 'comida', 'entrenar', 'tareas', 'semana'].includes(route.screen);
  afterRender.forEach(f => f());
  return y;
}
// Re-render sin perder la posición de scroll (tras marcar algo).
export function refresh() {
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
  if (document.getElementById('sheet').open && sheetRender) {
    document.getElementById('sheet-body').innerHTML = sheetRender();
  }
}

let sheetRender = null;
export function openSheet(renderFn) {
  sheetRender = renderFn;
  const dlg = document.getElementById('sheet');
  document.getElementById('sheet-body').innerHTML = renderFn();
  if (!dlg.open) dlg.showModal();
  afterRender.forEach(f => f());
  const f = dlg.querySelector('[autofocus]');
  if (f) f.focus();
}
export function rerenderSheet() {
  if (!sheetRender) return;
  document.getElementById('sheet-body').innerHTML = sheetRender();
  afterRender.forEach(f => f());
}
export function closeSheet() {
  sheetRender = null;
  const dlg = document.getElementById('sheet');
  if (dlg.open) dlg.close();
}

let toastTimer;
export function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
}

export function initDelegation() {
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const fn = actions[el.dataset.action];
    if (!fn) return console.warn('Acción desconocida', el.dataset.action);
    e.preventDefault();
    fn(el.dataset, el, e);
  });
  document.addEventListener('change', e => {
    const el = e.target.closest('[data-change]');
    if (!el) return;
    const fn = actions[el.dataset.change];
    if (fn) fn(el.dataset, el, e);
  });
  // Algunos Safari no informan qué botón envió el formulario (e.submitter):
  // lo recordamos nosotros al tocarlo.
  let lastSubmitter = null;
  document.addEventListener('click', e => {
    const b = e.target.closest('form button:not([type=button])');
    if (b) lastSubmitter = b;
  }, true);
  document.addEventListener('submit', e => {
    const el = e.target.closest('[data-submit]');
    if (!el) return;
    e.preventDefault();
    const sub = e.submitter || (lastSubmitter && el.contains(lastSubmitter) ? lastSubmitter : null);
    lastSubmitter = null;
    const fn = actions[el.dataset.submit];
    if (fn) fn(el.dataset, el, { submitter: sub, event: e });
  });
}
