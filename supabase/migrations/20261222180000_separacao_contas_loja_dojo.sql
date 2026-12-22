-- Separação das contas da loja AMT Fight Wear e do AMT Dojo Manager (22/12/2026).
-- Os dois sistemas usam o mesmo Supabase Auth. Cada login passa a carregar em app_metadata.systems a que sistema
-- pertence ("dojo", "loja"; os dois só para a equipe AMT). app_metadata só muda com a chave de administrador.
-- Conta sem a marca (antiga) continua aceita nos dois; esta migration marca todas as que existem.

-- 1) A conta logada pertence ao sistema? (sem marca = sim; equipe AMT = sim)
create or replace function public.account_in_system(p_system text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is null
    or exists (
      select 1 from auth.users u
       where u.id = auth.uid()
         and (jsonb_typeof(u.raw_app_meta_data -> 'systems') is distinct from 'array'
              or (u.raw_app_meta_data -> 'systems') ? p_system)
    )
    or public.has_role(auth.uid(), 'amt_admin');
$$;
revoke all on function public.account_in_system(text) from public, anon;
grant execute on function public.account_in_system(text) to authenticated, service_role;

-- 2) Marca as contas que já existem.
with dojo_ids as (
  select auth_user_id as id from public.dojo_users
  union select auth_user_id from public.student_accounts
  union select auth_user_id from public.dojo_staff_accounts where auth_user_id is not null
  union select user_id from public.dojo_team_members where user_id is not null
  union select user_id from public.dojo_students where user_id is not null
  union select id from auth.users where raw_user_meta_data ->> 'account_type' = 'dojo_manager'
),
store_ids as (
  select user_id as id from public.store_orders where user_id is not null
),
admin_ids as (
  select user_id as id from public.user_roles where role = 'amt_admin'
)
update auth.users u
   set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('systems',
     case
       when u.id in (select id from admin_ids) then '["dojo","loja"]'::jsonb
       when u.id in (select id from dojo_ids) and u.id in (select id from store_ids) then '["dojo","loja"]'::jsonb
       when u.id in (select id from dojo_ids) then '["dojo"]'::jsonb
       else '["loja"]'::jsonb
     end)
 where not (coalesce(u.raw_app_meta_data, '{}'::jsonb) ? 'systems');

-- 3) Tabelas de cliente e de gestão da loja: só conta da loja (o catálogo continua público; profiles, user_roles e
--    app_settings são usados pelos dois sistemas). Política restritiva: soma-se às que já existem.
do $$
declare
  t text;
begin
  foreach t in array array[
    'store_carts', 'store_cart_items', 'store_quotes', 'store_orders', 'store_order_items', 'store_order_events',
    'order_notifications', 'customers', 'orders', 'order_items', 'store_finance_entries', 'store_import_jobs',
    'store_production_jobs', 'store_production_comments', 'store_production_stage_events', 'store_shipping_settings',
    'store_admin_notification_prefs', 'store_admin_push_subscriptions', 'sales_agent_settings', 'sales_cart_items',
    'sales_carts', 'sales_conversations', 'sales_kb_articles', 'sales_messages', 'whatsapp_chats', 'whatsapp_messages',
    'app_pricing_configs', 'fixed_expenses', 'product_cost_compositions', 'pricing_scenarios', 'marketing_investments',
    'cost_change_history', 'price_research', 'price_suggestions', 'meta_connections', 'meta_oauth_states',
    'scheduled_posts', 'auto_post_settings'
  ]
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists "so conta da loja" on public.%I', t);
      execute format(
        'create policy "so conta da loja" on public.%I as restrictive for all to authenticated '
        'using ((select public.account_in_system(''loja''))) with check ((select public.account_in_system(''loja'')))',
        t
      );
    end if;
  end loop;
end;
$$;

-- 4) Aluno do Dojo: conta só da loja nunca é reconhecida como aluno (nem pelo e-mail igual ao da ficha).
CREATE OR REPLACE FUNCTION public.get_my_student_id()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE raw text;
BEGIN
  IF NOT public.account_in_system('dojo') THEN RETURN NULL; END IF;
  BEGIN raw := current_setting('request.headers', true)::json ->> 'x-active-student'; EXCEPTION WHEN OTHERS THEN raw := NULL; END;
  IF raw IS NOT NULL AND raw <> '' THEN RETURN public.active_student_from_header(); END IF;
  RETURN (SELECT id FROM public.dojo_students WHERE cancelled_at IS NULL AND status IS DISTINCT FROM 'frozen' AND (user_id = auth.uid() OR (email IS NOT NULL AND email = (SELECT email FROM auth.users WHERE id = auth.uid()))) ORDER BY (user_id = auth.uid()) DESC NULLS LAST LIMIT 1);
END $function$;

CREATE OR REPLACE FUNCTION public.is_my_student(_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public.account_in_system('dojo') AND EXISTS (SELECT 1 FROM public.dojo_students s WHERE s.id = _id AND s.cancelled_at IS NULL AND s.status IS DISTINCT FROM 'frozen' AND (s.user_id = auth.uid() OR (s.email IS NOT NULL AND s.email = (SELECT u.email FROM auth.users u WHERE u.id = auth.uid()))));
$function$;
