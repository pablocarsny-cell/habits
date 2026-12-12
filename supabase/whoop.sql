-- Fase 4: tokens de WHOOP. RLS activado y SIN políticas: la app no puede leerla,
-- solo la función 'whoop' en el servidor (con la service role key).
create table public.whoop_tokens (
  user_id uuid primary key references auth.users on delete cascade,
  access_token text,
  refresh_token text,
  expires_at timestamptz,
  state text
);
alter table public.whoop_tokens enable row level security;
-- Permiso explícito solo para el servidor (algunos proyectos no lo dan por defecto).
grant select, insert, update, delete on public.whoop_tokens to service_role;
