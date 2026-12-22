-- Hardening de segurança do Dojo Manager (22/12/2026), depois do teste de invasão de 21/12/2026:
-- um script criou um dono pela API de login do Supabase (sem o código do WhatsApp), e uma conta de ALUNO
-- criou uma "academia" própria e publicou um APK baixável pelo domínio da AMT.

-- 1) Dono de verdade: conta com linha de dono em dojo_users ou com assinatura do Dojo Manager.
--    (Diferente de dojo_is_account_owner, não recusa quem também é aluno/colaborador: um dono que se cadastra
--    como aluno da própria academia para testar o app não pode ter a academia travada.)
create or replace function public.dojo_owner_exists(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_uid is not null and (
    exists (select 1 from public.dojo_users u
             where u.auth_user_id = p_uid and u.owner_id = p_uid
               and u.role = 'owner'::public.dojo_user_role and u.status = 'active')
    or exists (select 1 from public.dojo_subscriptions s where s.owner_id = p_uid)
  );
$$;
revoke all on function public.dojo_owner_exists(uuid) from public, anon;
grant execute on function public.dojo_owner_exists(uuid) to authenticated, service_role;

-- 2) Nenhuma linha de academia nasce (ou muda de dono) para quem não é dono de verdade — vale para o
--    navegador e para o servidor com a chave de administrador. Tabela nova do Dojo com owner_id recebe o
--    trigger pelo laço abaixo (rode de novo) ou pelo create trigger da própria migration.
create or replace function public.dojo_require_real_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.owner_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.owner_id is not distinct from old.owner_id then
    return new;
  end if;
  if not public.dojo_owner_exists(new.owner_id) then
    raise exception 'Conta sem acesso de dono do Dojo Manager.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.dojo_require_real_owner() from public, anon, authenticated;

do $$
declare
  r record;
begin
  for r in
    select c.table_name
      from information_schema.columns c
      join information_schema.tables t using (table_schema, table_name)
     where c.table_schema = 'public'
       and c.column_name = 'owner_id'
       and c.data_type = 'uuid'
       and t.table_type = 'BASE TABLE'
       and (c.table_name like 'dojo\_%' or c.table_name like 'academy\_competition%')
       and c.table_name not in ('dojo_subscriptions', 'dojo_users')
  loop
    execute format('drop trigger if exists aa_dojo_real_owner on public.%I', r.table_name);
    execute format(
      'create trigger aa_dojo_real_owner before insert or update of owner_id on public.%I '
      'for each row execute function public.dojo_require_real_owner()',
      r.table_name
    );
  end loop;
end;
$$;

-- 3) Storage: product-images (fotos da loja) e ig-media aceitavam gravar, trocar e APAGAR de qualquer conta
--    logada. Agora: a AMT (admin) mexe em tudo; o dono do Dojo só grava imagens do editor de certificados em
--    certificates/<id do dono>/. A raiz antiga certificates/ fica aceita só para dono até o front novo subir.
drop policy if exists "product-images authenticated insert" on storage.objects;
drop policy if exists "product-images authenticated update" on storage.objects;
drop policy if exists "product-images authenticated delete" on storage.objects;
drop policy if exists "ig_media_auth_insert" on storage.objects;
drop policy if exists "ig_media_auth_update" on storage.objects;
drop policy if exists "ig_media_auth_delete" on storage.objects;

create policy "loja e certificados: gravar" on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('product-images', 'ig-media') and (
      public.has_role(auth.uid(), 'amt_admin') or public.has_role(auth.uid(), 'admin')
      or (
        (storage.foldername(name))[1] = 'certificates'
        and ((storage.foldername(name))[2] = (auth.uid())::text or array_length(storage.foldername(name), 1) = 1)
        and public.dojo_owner_exists(auth.uid())
      )
    )
  );

create policy "loja e certificados: alterar" on storage.objects
  for update to authenticated
  using (
    bucket_id in ('product-images', 'ig-media') and (
      public.has_role(auth.uid(), 'amt_admin') or public.has_role(auth.uid(), 'admin')
      or (
        (storage.foldername(name))[1] = 'certificates'
        and ((storage.foldername(name))[2] = (auth.uid())::text or array_length(storage.foldername(name), 1) = 1)
        and public.dojo_owner_exists(auth.uid())
      )
    )
  )
  with check (
    bucket_id in ('product-images', 'ig-media') and (
      public.has_role(auth.uid(), 'amt_admin') or public.has_role(auth.uid(), 'admin')
      or (
        (storage.foldername(name))[1] = 'certificates'
        and ((storage.foldername(name))[2] = (auth.uid())::text or array_length(storage.foldername(name), 1) = 1)
        and public.dojo_owner_exists(auth.uid())
      )
    )
  );

create policy "loja e certificados: apagar" on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('product-images', 'ig-media') and (
      public.has_role(auth.uid(), 'amt_admin') or public.has_role(auth.uid(), 'admin')
      or (
        (storage.foldername(name))[1] = 'certificates'
        and (storage.foldername(name))[2] = (auth.uid())::text
        and public.dojo_owner_exists(auth.uid())
      )
    )
  );

-- 4) Buckets do Dojo: gravar na própria pasta exige ser dono de verdade (aluno e conta solta não hospedam
--    arquivo nos buckets públicos). Política restritiva: soma-se às que já existem.
drop policy if exists "dojo buckets: so dono grava" on storage.objects;
create policy "dojo buckets: so dono grava" on storage.objects
  as restrictive
  for insert to authenticated
  with check (
    bucket_id not in ('dojo-documents', 'dojo-brand', 'dojo-students', 'dojo-videos', 'dojo-certificates', 'dojo-fight-videos')
    or public.dojo_owner_exists(auth.uid())
    or public.has_role(auth.uid(), 'amt_admin')
  );
drop policy if exists "dojo buckets: so dono altera" on storage.objects;
create policy "dojo buckets: so dono altera" on storage.objects
  as restrictive
  for update to authenticated
  using (
    bucket_id not in ('dojo-documents', 'dojo-brand', 'dojo-students', 'dojo-videos', 'dojo-certificates', 'dojo-fight-videos')
    or public.dojo_owner_exists(auth.uid())
    or public.has_role(auth.uid(), 'amt_admin')
  )
  with check (
    bucket_id not in ('dojo-documents', 'dojo-brand', 'dojo-students', 'dojo-videos', 'dojo-certificates', 'dojo-fight-videos')
    or public.dojo_owner_exists(auth.uid())
    or public.has_role(auth.uid(), 'amt_admin')
  );

-- 5) Tipo e tamanho por bucket (sem SVG nem HTML, que viram página no domínio do Storage).
update storage.buckets set
  allowed_mime_types = array['image/png','image/jpeg','image/webp','image/gif','image/heic','image/heif','image/avif'],
  file_size_limit = 10485760
 where id in ('dojo-brand', 'dojo-students');
update storage.buckets set
  allowed_mime_types = array['application/pdf','image/png','image/jpeg','image/webp','image/heic','image/heif'],
  file_size_limit = 20971520
 where id = 'dojo-certificates';
-- Documentos do dono, da AMT Pay e dos colaboradores (a ficha do colaborador aceita Word e Excel).
update storage.buckets set
  allowed_mime_types = array['application/pdf','image/png','image/jpeg','image/webp','image/heic','image/heif',
    'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  file_size_limit = 20971520
 where id = 'dojo-documents';
update storage.buckets set
  allowed_mime_types = array['video/*','image/png','image/jpeg','image/webp']
 where id in ('dojo-videos', 'dojo-fight-videos');
update storage.buckets set
  allowed_mime_types = array['image/png','image/jpeg','image/webp','image/gif','image/avif','video/mp4','video/quicktime','video/webm']
 where id in ('ig-media', 'site-assets');
update storage.buckets set
  allowed_mime_types = array['application/vnd.android.package-archive'],
  file_size_limit = 314572800
 where id = 'dojo-apk';

-- 6) ig_sync_log: linhas sem user_id não ficam abertas a qualquer conta logada (as funções gravam com a chave de serviço).
drop policy if exists "own sync log" on public.ig_sync_log;
create policy "own sync log" on public.ig_sync_log
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
