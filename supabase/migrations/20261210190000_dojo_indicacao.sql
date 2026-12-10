-- Programa de indicação do AMT Dojo Manager (10/12/2026, decisão do dono do SaaS):
-- * cada dono tem um código (link amtdojomanager.com.br/?indicacao=CODIGO);
-- * a academia indicada ganha 30 dias de teste em vez de 14;
-- * quem indicou ganha 1 mês grátis quando a indicada paga a 1ª mensalidade (pagamento de verdade, nunca crédito);
-- * sem limite de meses; o mês grátis pula a próxima cobrança PIX (rotina diária). No cartão, a AMT aplica.
-- Tudo é lido e gravado pelo servidor (service_role): as tabelas não têm política para o navegador.

create table if not exists public.dojo_referral_codes (
  owner_id   uuid primary key references auth.users(id) on delete cascade,
  code       text not null unique check (code ~ '^[A-Z0-9]{6,12}$'),
  created_at timestamptz not null default now()
);

create table if not exists public.dojo_referrals (
  id                uuid primary key default gen_random_uuid(),
  referrer_owner_id uuid not null references auth.users(id) on delete cascade,
  referred_owner_id uuid not null unique references auth.users(id) on delete cascade,
  code              text not null,
  status            text not null default 'cadastrado' check (status in ('cadastrado', 'pago', 'cancelado')),
  created_at        timestamptz not null default now(),
  paid_at           timestamptz,
  check (referrer_owner_id <> referred_owner_id)
);
create index if not exists dojo_referrals_referrer_idx on public.dojo_referrals (referrer_owner_id, created_at desc);

create table if not exists public.dojo_subscription_credits (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null references auth.users(id) on delete cascade,
  referral_id      uuid unique references public.dojo_referrals(id) on delete set null,
  months           integer not null default 1 check (months between 1 and 12),
  reason           text not null default 'indicacao' check (reason in ('indicacao', 'cortesia')),
  status           text not null default 'disponivel' check (status in ('disponivel', 'usado', 'cancelado')),
  created_at       timestamptz not null default now(),
  used_at          timestamptz,
  used_for_due_date date
);
create index if not exists dojo_subscription_credits_owner_idx on public.dojo_subscription_credits (owner_id, status, created_at);

alter table public.dojo_referral_codes enable row level security;
alter table public.dojo_referrals enable row level security;
alter table public.dojo_subscription_credits enable row level security;
revoke all on public.dojo_referral_codes, public.dojo_referrals, public.dojo_subscription_credits from anon, authenticated;
grant all on public.dojo_referral_codes, public.dojo_referrals, public.dojo_subscription_credits to service_role;

-- Teste de 30 dias para a academia indicada. Vale em todo caminho que começa (ou recomeça) o teste de 14 dias:
-- cadastro com código, conta criada pelo login, e a conclusão da implantação assistida (dojo_apply_implementation).
-- Só troca o teste "de 14 dias a partir de agora"; qualquer outra data (ajuste da AMT, teste guardado) fica como veio.
create or replace function public.dojo_referral_trial_bonus()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'trialing'
     and new.trial_ends_at is not null
     and new.trial_ends_at between now() + interval '13 days 23 hours' and now() + interval '14 days 1 hour'
     and exists (select 1 from public.dojo_referrals r where r.referred_owner_id = new.owner_id and r.status <> 'cancelado')
  then
    new.trial_ends_at := now() + interval '30 days';
  end if;
  return new;
end;
$$;

drop trigger if exists dojo_subscriptions_referral_trial on public.dojo_subscriptions;
create trigger dojo_subscriptions_referral_trial
  before insert or update of trial_ends_at, status on public.dojo_subscriptions
  for each row execute function public.dojo_referral_trial_bonus();

-- A indicada pagou uma mensalidade de verdade: a indicação vira "pago" e quem indicou ganha 1 mês grátis.
-- Idempotente (uma vez por indicação). Devolve o id do crédito criado, ou null.
create or replace function public.dojo_qualify_referral(p_owner uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref public.dojo_referrals%rowtype;
  v_credit uuid;
begin
  update public.dojo_referrals
     set status = 'pago', paid_at = now()
   where referred_owner_id = p_owner and status = 'cadastrado'
  returning * into v_ref;
  if not found then
    return null;
  end if;
  insert into public.dojo_subscription_credits (owner_id, referral_id, months, reason)
  values (v_ref.referrer_owner_id, v_ref.id, 1, 'indicacao')
  on conflict (referral_id) do nothing
  returning id into v_credit;
  return v_credit;
end;
$$;

-- Usa o crédito mais antigo no lugar da cobrança PIX do ciclo: o vencimento anda os meses do crédito e o ciclo fica
-- quitado. Chamado pela rotina diária antes de gerar o PIX. Devolve null se não havia crédito.
create or replace function public.dojo_use_subscription_credit(p_sub uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sub public.dojo_subscriptions%rowtype;
  v_credit public.dojo_subscription_credits%rowtype;
  v_due date;
  v_next date;
begin
  select * into v_sub from public.dojo_subscriptions where id = p_sub for update;
  if not found or v_sub.subscription_type is distinct from 'pix' or v_sub.status <> 'active'
     or v_sub.current_payment_status = 'pending' then
    return null;
  end if;
  select * into v_credit from public.dojo_subscription_credits
   where owner_id = v_sub.owner_id and status = 'disponivel'
   order by created_at
   limit 1
   for update skip locked;
  if not found then
    return null;
  end if;

  v_due := coalesce(v_sub.next_due_date, (now() at time zone 'America/Sao_Paulo')::date);
  v_next := (v_due + make_interval(months => v_credit.months))::date;

  update public.dojo_subscriptions
     set next_due_date = v_next,
         current_period_end = (v_next::timestamp + time '12:00') at time zone 'America/Sao_Paulo',
         current_payment_status = 'approved',
         last_qr_code = null,
         last_copy_paste = null,
         next_charge_amount = case when next_charge_due_date is not null and next_charge_due_date <= v_due
                                   then null else next_charge_amount end,
         next_charge_note = case when next_charge_due_date is not null and next_charge_due_date <= v_due
                                 then null else next_charge_note end,
         next_charge_due_date = case when next_charge_due_date is not null and next_charge_due_date <= v_due
                                     then null else next_charge_due_date end
   where id = p_sub;

  update public.dojo_subscription_credits
     set status = 'usado', used_at = now(), used_for_due_date = v_due
   where id = v_credit.id;

  return jsonb_build_object('credit_id', v_credit.id, 'skipped_due_date', v_due, 'next_due_date', v_next);
end;
$$;

revoke all on function public.dojo_qualify_referral(uuid) from public, anon, authenticated;
revoke all on function public.dojo_use_subscription_credit(uuid) from public, anon, authenticated;
grant execute on function public.dojo_qualify_referral(uuid) to service_role;
grant execute on function public.dojo_use_subscription_credit(uuid) to service_role;
