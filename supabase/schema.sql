-- Corre esto una vez en Supabase → SQL Editor.
-- Una fila por usuario y colección (habits, habitLogs, exercises, routine, sessions, sets, tasks...).
create table public.user_data (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  collection text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, collection)
);
alter table public.user_data enable row level security;
-- Cada usuario solo puede leer y escribir sus propias filas.
create policy "solo el dueño" on public.user_data for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
-- Permiso explícito (algunos proyectos no lo dan por defecto). RLS sigue limitando a tus filas.
grant select, insert, update, delete on public.user_data to authenticated;
