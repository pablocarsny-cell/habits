// Solo para el demo: llena datos de ejemplo la primera vez.
import { state, save, uid } from './store.js';
export function seed() {
  if (localStorage.getItem('habitos-demo-seeded')) return;
  localStorage.setItem('habitos-demo-seeded', '1');
  const ingles = { id: uid(), name: 'Aprender inglés', goalH: 4, target: null, createdAt: new Date().toISOString(), doneAt: null, log: [] };
  state.projects.push(ingles);
  const B = (name, kind, days, start, end, projectId = null) => ({ id: uid(), name, kind, days, start, end, projectId });
  state.schedule.blocks.push(
    B('Gym', 'ejercicio', [1, 2, 3, 4, 5, 6], '07:00', '08:15'),
    B('Comida', 'comida', [1, 2, 3, 4, 5], '14:00', '15:00'),
    B('Microeconomía', 'clase', [1, 3], '18:00', '21:00'),
    B('Finanzas', 'clase', [2, 4], '19:00', '21:00'),
    B('Inglés', 'proyecto', [6], '10:00', '12:00', ingles.id),
    B('Dormir', 'dormir', [0, 1, 2, 3, 4, 5, 6], '23:30', '07:00')
  );
  save('projects');
  save('schedule');
}
