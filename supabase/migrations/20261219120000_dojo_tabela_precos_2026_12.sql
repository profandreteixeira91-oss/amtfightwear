-- Dojo Manager: tabela de preços de dez/2026 (plano Início, Premium com unidades extras, plano anual).
-- Vale só para assinaturas novas: as que já existem ficam na tabela '2026-11' e continuam pagando o
-- mesmo valor. O valor cobrado sai de planChargeAmount (src/lib/dojo/saas-plans.ts no amtdojomanager).

-- 1) Plano Início
alter table public.dojo_subscriptions drop constraint if exists dojo_subscriptions_plan_code_check;
alter table public.dojo_subscriptions
  add constraint dojo_subscriptions_plan_code_check
  check (plan_code = any (array['legacy', 'inicio', 'essencial', 'profissional', 'premium']));

-- 2) Tabela de preços da assinatura (grandfathering) e período de cobrança
alter table public.dojo_subscriptions
  add column if not exists price_table text not null default '2026-12'
    check (price_table in ('2026-11', '2026-12')),
  add column if not exists billing_period text not null default 'monthly'
    check (billing_period in ('monthly', 'annual'));

comment on column public.dojo_subscriptions.price_table is
  'Tabela de preços da assinatura: 2026-11 = clientes anteriores (preço mantido), 2026-12 = tabela atual.';
comment on column public.dojo_subscriptions.billing_period is
  'monthly ou annual (anual = 10 mensalidades por 12 meses; plan_amount guarda o valor do ano).';

-- Todas as assinaturas existentes mantêm os preços antigos.
update public.dojo_subscriptions set price_table = '2026-11';

-- 3) Preço base e limites (Premium novo: 269,90 com 2 unidades incluídas; o extra por unidade é do app)
create or replace function public.dojo_plan_price(p_plan text)
 returns numeric
 language sql
 immutable
 set search_path to 'public'
as $function$
  select case p_plan
    when 'inicio' then 69.90
    when 'essencial' then 99.90
    when 'profissional' then 159.90
    when 'premium' then 269.90
  end::numeric
$function$;

create or replace function public.dojo_plan_limit(p_owner uuid, p_resource text)
 returns integer
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select case public.dojo_plan_effective(p_owner)
    when 'inicio' then
      case p_resource when 'students' then 40 when 'units' then 1 when 'system_users' then 1 end
    when 'essencial' then
      case p_resource when 'students' then 100 when 'units' then 1 when 'system_users' then 2 end
    when 'profissional' then
      case p_resource when 'students' then 300 when 'units' then 1 when 'system_users' then 5 end
    else null
  end
$function$;

-- 4) Só o servidor muda a tabela de preços e o período
create or replace function public.dojo_subscriptions_guard_plan()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
    declare
      v_created timestamptz;
    begin
      -- Servidor (service role) e SQL direto (sem JWT) podem tudo.
      if coalesce(auth.role(), 'service_role') = 'service_role' then
        return new;
      end if;

      if tg_op = 'INSERT' then
        select created_at into v_created from auth.users where id = new.owner_id;
        if v_created is not null and v_created < '2026-11-08 23:59:46.799326+00'::timestamptz then
          new.plan_code := 'legacy';          -- conta antiga: valor enviado mantido
        else
          new.plan_code := 'premium';         -- conta nova: teste no Premium
          new.plan_amount := public.dojo_plan_price('premium');
        end if;
        new.price_table := '2026-12';
        new.billing_period := 'monthly';
        new.next_charge_amount := null;       -- valor avulso só a AMT define
        new.next_charge_due_date := null;
        new.next_charge_note := null;
      else
        new.plan_code := old.plan_code;
        new.plan_amount := old.plan_amount;
        new.price_table := old.price_table;
        new.billing_period := old.billing_period;
        new.next_charge_amount := old.next_charge_amount;
        new.next_charge_due_date := old.next_charge_due_date;
        new.next_charge_note := old.next_charge_note;
      end if;
      return new;
    end
    $function$;
