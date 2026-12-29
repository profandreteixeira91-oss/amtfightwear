-- Assinatura do AMT Dojo Manager pela AMT Pagamentos (núcleo próprio na Efí, 28/12/2026).
-- Só Pix Automático e cartão de crédito (decisão do dono). A assinatura vive no núcleo, que cobra cada ciclo;
-- o Dojo espelha cada cobrança em dojo_subscription_payments pelo aviso assinado do núcleo.
-- Contas no PIX avulso ou no cartão do Mercado Pago passam para o núcleo na próxima renovação.

-- 'amtpag' = assinatura no núcleo. 'card'/'pix' ficam para as contas do Mercado Pago até migrarem.
alter table public.dojo_subscriptions drop constraint if exists dojo_subscriptions_subscription_type_check;
alter table public.dojo_subscriptions
  add constraint dojo_subscriptions_subscription_type_check
  check (subscription_type in ('card', 'pix', 'amtpag'));

alter table public.dojo_subscriptions add column if not exists amtpag_assinatura_id text unique;

-- Cobranças do núcleo, uma por ciclo (o histórico da tela Assinatura). Só o servidor grava.
create table if not exists public.dojo_subscription_payments (
  id                  uuid primary key default gen_random_uuid(),
  owner_id            uuid not null references auth.users(id) on delete cascade,
  amtpag_cobranca_id  text not null unique,
  due_date            date not null,
  amount              numeric(10,2) not null check (amount > 0),
  status              text not null check (status in ('pendente', 'vencida', 'paga', 'cancelada', 'estornada')),
  method              text,
  paid_amount         numeric(10,2),
  paid_at             timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists dojo_subscription_payments_owner_idx
  on public.dojo_subscription_payments (owner_id, due_date desc);

alter table public.dojo_subscription_payments enable row level security;
revoke all on public.dojo_subscription_payments from anon, authenticated;
grant select on public.dojo_subscription_payments to authenticated;
grant all on public.dojo_subscription_payments to service_role;

drop policy if exists "dono vê as próprias cobranças" on public.dojo_subscription_payments;
create policy "dono vê as próprias cobranças" on public.dojo_subscription_payments
  for select to authenticated using (owner_id = auth.uid());

-- Regras de toda tabela dojo_* com owner_id: dono de verdade e conta de demonstração só leitura.
drop trigger if exists aa_dojo_real_owner on public.dojo_subscription_payments;
create trigger aa_dojo_real_owner before insert or update of owner_id on public.dojo_subscription_payments
  for each row execute function public.dojo_require_real_owner();
drop trigger if exists zz_dojo_demo_guard on public.dojo_subscription_payments;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_subscription_payments
  for each statement execute function public.dojo_demo_guard();

-- Mês grátis do Indique e ganhe numa assinatura do núcleo: o Dojo manda cada mês como crédito (um ciclo
-- grátis por mês do crédito) e marca aqui; cada ciclo pago por crédito soma um em amtpag_months_used, e o
-- crédito vira 'usado' quando todos os meses dele foram usados.
alter table public.dojo_subscription_credits add column if not exists amtpag_sent_at timestamptz;
alter table public.dojo_subscription_credits
  add column if not exists amtpag_months_used integer not null default 0;

-- Trava da assinatura: só o servidor muda cobrança, status e período. A política "Owner updates own
-- subscription" deixava o dono alterar pelo navegador status, current_period_end e current_payment_status
-- (e passaria a alterar amtpag_assinatura_id). Nenhuma tela grava a assinatura com o token do dono: só o
-- servidor (service role). Pelo navegador, UPDATE não muda nada e INSERT nasce como teste grátis; regras do
-- banco que atualizam a assinatura de dentro de outro gatilho continuam valendo.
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
    -- Pelo navegador só nasce teste grátis (até 31 dias, por causa dos 30 do Indique e ganhe).
    new.status := 'trialing';
    new.trial_ends_at := least(coalesce(new.trial_ends_at, now() + interval '14 days'), now() + interval '31 days');
    new.current_period_end := null;
    new.next_due_date := null;
    new.current_payment_status := null;
    new.cancelled_at := null;
    new.subscription_type := null;
    new.payment_method := null;
    new.mp_preapproval_id := null;
    new.mp_pix_id := null;
    new.last_payment_id := null;
    new.amtpag_assinatura_id := null;
    return new;
  end if;

  -- UPDATE feito por outra regra do banco (ex.: dojo_implementation_guard segura o teste em +30 dias quando o
  -- dono envia a implantação): vale. UPDATE direto com o token do dono: a linha fica como estava.
  if pg_trigger_depth() > 1 then
    return new;
  end if;
  return old;
end
$function$;
