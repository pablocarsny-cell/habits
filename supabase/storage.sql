-- Fase 2: bucket privado para fotos de comida. Cada usuario solo accede a su carpeta <user_id>/.
insert into storage.buckets (id, name, public) values ('fotos', 'fotos', false);
create policy "fotos: solo el dueño lee" on storage.objects for select to authenticated
  using (bucket_id = 'fotos' and (storage.foldername(name))[1] = (select auth.uid()::text));
create policy "fotos: solo el dueño sube" on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and (storage.foldername(name))[1] = (select auth.uid()::text));
create policy "fotos: solo el dueño borra" on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and (storage.foldername(name))[1] = (select auth.uid()::text));
