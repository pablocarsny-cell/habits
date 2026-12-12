// Recordatorios por notificación (Web Push). El servidor (función "recordatorios",
// llamada cada 15 min por pg_cron) revisa tus datos y avisa una vez al día si a la
// hora elegida no has registrado comida o te faltan hábitos.
// reminders: { meal: { on, time }, habits: { on, time } }

import { state, save, registerCollections } from './store.js';
import { registerScreens, registerActions, refresh, toast } from './ui.js';
import { esc } from './util.js';
import { cloudEnabled, callFunction, savePushSub, deletePushSub } from './cloud.js';

registerCollections({ reminders: { meal: { on: true, time: '15:00' }, habits: { on: true, time: '21:00' } } });

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
let subscribed = null; // null = sin revisar
async function checkSub() {
  if (!supported()) return false;
  const reg = await navigator.serviceWorker.ready;
  const s = await reg.pushManager.getSubscription();
  subscribed = Boolean(s) && Notification.permission === 'granted';
  return subscribed;
}
const b64ToBytes = b64 => {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, c => c.charCodeAt(0));
};

function remindersScreen() {
  if (subscribed === null && supported()) checkSub().then(() => refresh());
  const r = state.reminders;
  const row = (k, label) => `<div class="card rem">
    <label class="check-line"><input type="checkbox" ${r[k].on ? 'checked' : ''} data-change="rem.on" data-k="${k}"> ${label}</label>
    <label class="field">Hora<input type="time" value="${esc(r[k].time)}" data-change="rem.time" data-k="${k}"></label></div>`;
  let status;
  if (!cloudEnabled) status = '<p class="muted">Los avisos necesitan tu cuenta.</p>';
  else if (!supported()) status = `<p class="warn small">${/iPhone|iPad/.test(navigator.userAgent) && !standalone() ? 'En iPhone los avisos solo funcionan si abres la app desde el ícono de tu pantalla de inicio (Compartir → Agregar a inicio), con iOS 16.4 o más nuevo.' : 'Este navegador no permite avisos.'}</p>`;
  else if (subscribed) status = `<p class="good">✓ Avisos activados en este teléfono.</p>
    <div class="row2"><button data-action="rem.test">Probar aviso</button><button data-action="rem.off">Desactivar</button></div>`;
  else status = `<button class="primary block" data-action="rem.enable">Activar avisos en este teléfono</button>`;
  return `<div class="topbar"><button class="icon" data-action="nav.back" aria-label="Volver">‹</button><h1>Recordatorios</h1></div>
    <p class="muted small">Te aviso una vez al día solo si hace falta.</p>
    ${row('meal', 'Si a esta hora no has registrado ninguna comida')}
    ${row('habits', 'Si a esta hora te faltan hábitos por marcar')}
    <section>${status}</section>`;
}

registerScreens({ recordatorios: { tab: 'mas', render: remindersScreen, fab: false } });

registerActions({
  'rem.on': (d, el) => { state.reminders[d.k].on = el.checked; save('reminders'); },
  'rem.time': (d, el) => { if (el.value) { state.reminders[d.k].time = el.value; save('reminders'); } },
  'rem.enable': async () => {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { toast('No diste permiso de notificaciones'); return; }
      const { clave } = await callFunction('recordatorios', { accion: 'clave' });
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(clave) });
      await savePushSub(sub.toJSON(), Intl.DateTimeFormat().resolvedOptions().timeZone);
      subscribed = true;
      toast('Avisos activados');
      refresh();
    } catch (e) {
      alert(/no está instalada/.test(e.message) ? 'Falta instalar la función "recordatorios" en Supabase.' : e.message);
    }
  },
  'rem.off': async () => {
    const reg = await navigator.serviceWorker.ready;
    const s = await reg.pushManager.getSubscription();
    if (s) { await deletePushSub(s.endpoint).catch(() => {}); await s.unsubscribe(); }
    subscribed = false;
    refresh();
  },
  'rem.test': async () => {
    try { await callFunction('recordatorios', { accion: 'probar' }); toast('Enviado. Debe llegar en unos segundos.'); }
    catch (e) { alert(e.message); }
  }
});
