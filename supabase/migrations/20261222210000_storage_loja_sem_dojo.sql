-- Buckets da loja só para a loja (22/12/2026, depois da separação de contas loja × Dojo).
--
-- O hardening de hoje (20261222120000) ainda deixava o dono do Dojo gravar certificados em product-images e ig-media
-- (pasta certificates/<id do dono>/ e a raiz antiga certificates/). Desde o commit c010737 do amtdojomanager, já no ar,
-- o Dojo grava imagens de certificado e de contrato no próprio bucket dojo-brand. Os arquivos antigos continuam
-- públicos (leitura) e os certificados salvos seguem abrindo; só a gravação passa a ser da equipe da loja.

drop policy if exists "loja e certificados: gravar" on storage.objects;
drop policy if exists "loja e certificados: alterar" on storage.objects;
drop policy if exists "loja e certificados: apagar" on storage.objects;

drop policy if exists "loja: gravar" on storage.objects;
create policy "loja: gravar" on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('product-images', 'ig-media')
    and (public.has_role(auth.uid(), 'amt_admin') or public.has_role(auth.uid(), 'admin'))
  );

drop policy if exists "loja: alterar" on storage.objects;
create policy "loja: alterar" on storage.objects
  for update to authenticated
  using (
    bucket_id in ('product-images', 'ig-media')
    and (public.has_role(auth.uid(), 'amt_admin') or public.has_role(auth.uid(), 'admin'))
  )
  with check (
    bucket_id in ('product-images', 'ig-media')
    and (public.has_role(auth.uid(), 'amt_admin') or public.has_role(auth.uid(), 'admin'))
  );

drop policy if exists "loja: apagar" on storage.objects;
create policy "loja: apagar" on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('product-images', 'ig-media')
    and (public.has_role(auth.uid(), 'amt_admin') or public.has_role(auth.uid(), 'admin'))
  );
