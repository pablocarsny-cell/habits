-- Recordatorios por notificación. Corre todo este archivo una vez en el SQL Editor.

-- 1) Teléfonos suscritos a avisos. Cada usuario solo ve y maneja los suyos.
create table if not exists public.push_subs (
  id bigserial primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  endpoint text not null unique,
  sub jsonb not null,
  tz text,
  last_sent jsonb not null default '{}',
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;
drop policy if exists "propias" on public.push_subs;
create policy "propias" on public.push_subs for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.push_subs to authenticated;
grant select, insert, update, delete on public.push_subs to service_role;
grant usage, select on sequence public.push_subs_id_seq to authenticated, service_role;

-- 2) Llaves para firmar los avisos. Sin políticas: solo el servidor las lee.
create table if not exists public.push_keys (
  id int primary key,
  public_key text not null,
  private_key text not null
);
alter table public.push_keys enable row level security;
grant select, insert, update, delete on public.push_keys to service_role;

-- 3) Revisar cada 15 minutos (llama a la función "recordatorios").
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('recordatorios') where exists (select 1 from cron.job where jobname = 'recordatorios');
select cron.schedule('recordatorios', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://zaaskdocqfsutdxmvfro.supabase.co/functions/v1/recordatorios',
    body := '{"accion":"tick"}'::jsonb,
    headers := '{"Content-Type":"application/json"}'::jsonb
  );
$$);
