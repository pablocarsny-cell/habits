# Hábitos

App personal (PWA) para hábitos diarios, rutina de gimnasio y tareas únicas. Español, móvil primero, modo oscuro.
HTML + CSS + JavaScript sin framework ni compilación. Datos en el teléfono (IndexedDB, funciona offline) y copia privada en Supabase.

## Correr en tu computadora
```
npx http-server -c-1 .
```
Abre http://localhost:8080. Si `js/config.js` está vacío, la app funciona solo local, sin cuenta.

## Supabase (datos privados con login)
1. Crea un proyecto gratis en supabase.com.
2. En **SQL Editor** corre `supabase/schema.sql` (datos) y `supabase/storage.sql` (fotos).
3. En **Project Settings → API** copia la Project URL y la publishable/anon key a `js/config.js`.
   Nunca pongas ahí la `service_role`/secret key.
4. Abre la app, toca **Crear cuenta**. Luego, en Supabase → Authentication → Sign In / Providers,
   desactiva "Allow new users to sign up" para que nadie más se registre.

Row Level Security hace que cada cuenta solo vea sus propios datos, aunque compartas el link.

## Análisis de fotos con Claude (Fase 3)
La API key de Anthropic vive solo en una Edge Function de Supabase, nunca en la app.
1. Crea una API key en platform.claude.com (necesita saldo).
2. Supabase → Edge Functions → Deploy a new function → Via Editor. Nombre: `analizar-comida`.
   Pega `supabase/functions/analizar-comida/index.ts` y despliega (deja "Verify JWT" activado).
3. Supabase → Edge Functions → Secrets: agrega `ANTHROPIC_API_KEY` con tu key.
Modelo: `claude-sonnet-5-5` (cámbialo a `claude-opus-5-5` en la constante `MODEL` si quieres más precisión).

## Whoop (Fase 4)
Los tokens de WHOOP viven solo en la tabla `whoop_tokens` (sin acceso desde la app) y en la función `whoop`.
1. En developer-dashboard.whoop.com crea una app con Redirect URL
   `https://zaaskdocqfsutdxmvfro.supabase.co/functions/v1/whoop` y los scopes
   offline, read:sleep, read:recovery, read:cycles, read:workout.
2. En Supabase corre `supabase/whoop.sql`.
3. Edge Functions → nueva función `whoop` con `supabase/functions/whoop/index.ts`, con **Verify JWT apagado**
   (WHOOP la llama al volver del login; la función verifica tu sesión por su cuenta).
4. Secrets: `WHOOP_CLIENT_ID` y `WHOOP_CLIENT_SECRET`.
5. En la app: Más → Whoop → Conectar.
"Dormir temprano" se marca solo si te acostaste antes de la hora límite (23:00 por defecto); nunca desmarca lo que marcaste tú.

## Desplegar (GitHub Pages)
1. Sube esta carpeta a un repositorio de GitHub.
2. Settings → Pages → Deploy from a branch → `main` / root.
3. Abre la URL `https://<usuario>.github.io/<repo>/` en el celular.
   - iPhone (Safari): Compartir → Agregar a inicio.
   - Android (Chrome): menú ⋮ → Instalar app.

Al publicar cambios, sube `VERSION` en `sw.js` para que el teléfono los descargue.

## Respaldar tus datos
- Automático: cada cambio se sincroniza a Supabase cuando hay conexión.
- Manual: **Más → Exportar todo (JSON)**. Para restaurar: **Más → Importar respaldo JSON**.
- Las fotos de comida viven en el bucket privado `fotos` de Supabase Storage; el JSON guarda sus datos (fecha, comida, nota) pero no las imágenes.
- **Exportar a CSV** baja 3 archivos (hábitos, series, tareas) para Excel o Sheets.

## Estructura
- `js/store.js` almacenamiento por colecciones; `js/cloud.js` login y sincronización.
- `js/habits.js`, `js/workout.js`, `js/tasks.js` un archivo por módulo. Para agregar uno nuevo
  (fotos, finanzas…), crea `js/<modulo>.js` que registre sus colecciones, pantallas y acciones, e impórtalo en `js/app.js`.
- `js/food.js` fotos de comida: se reducen a 1600 px, se guardan en IndexedDB (`files`) y se suben a Storage. Cada foto tiene `analyses: []` reservado para la Fase 3.

## Recordatorios (avisos)
1. SQL Editor: corre `supabase/recordatorios.sql` (tablas, permisos y revisión cada 15 min con pg_cron).
2. Edge Functions → nueva función `recordatorios` con el código de `supabase/functions/recordatorios/index.ts`, **Verify JWT apagado**. No necesita secretos.
3. En el iPhone abre la app desde el ícono de inicio → ⚙ → Recordatorios → Activar avisos.
