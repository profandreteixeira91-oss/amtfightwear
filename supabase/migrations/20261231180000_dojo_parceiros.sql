-- Parceiros AMT, fase 1 (31/12/2026, decisões do dono do SaaS):
-- * parceiro = quem indica o AMT Dojo Manager sem precisar ser dono de academia (professor, contador, federação, loja);
--   entra cadastrado pela AMT no Control Center ou pedindo na página pública /dojo/parceiros (fica "pendente" até a
--   AMT aprovar; o código só nasce na aprovação);
-- * o link é o mesmo do Indique e ganhe (amtdojomanager.com.br/?indicacao=CODIGO): o código do parceiro nunca repete um
--   código de dono (e vice-versa);
-- * a academia que chega pelo parceiro ganha 30 dias de teste (o mesmo gatilho do Indique e ganhe);
-- * comissão de 25% do que a academia pagar de verdade (sem crédito nem mês grátis, sem o site da academia) nos 12 meses
--   a partir do 1º pagamento; a conta é feita no Control Center (Edge Function `amt-partners`) e o pagamento é um Pix
--   manual da AMT por mês, registrado em dojo_amt_partner_payouts. Sem repasse automático: o app da Efí não tem pix.send.
-- Tudo é lido e gravado pelo servidor (service_role): as tabelas não têm política para o navegador.

create table if not exists public.dojo_amt_partners (
  id                uuid primary key default gen_random_uuid(),
  code              text unique check (code is null or code ~ '^[A-Z0-9]{6,12}$'),
  name              text not null check (char_length(btrim(name)) between 2 and 120),
  whatsapp          text not null check (whatsapp ~ '^[0-9]{10,13}$'),
  email             text check (email is null or char_length(email) <= 160),
  city              text check (city is null or char_length(city) <= 80),
  state             text check (state is null or state ~ '^[A-Z]{2}$'),
  profile           text not null default 'outro'
                    check (profile in ('professor', 'contador', 'federacao', 'loja', 'influenciador', 'outro')),
  pitch             text check (pitch is null or char_length(pitch) <= 1000),
  pix_key           text check (pix_key is null or char_length(pix_key) <= 140),
  document          text check (document is null or document ~ '^[0-9]{11}$|^[0-9]{14}$'),
  status            text not null default 'pendente' check (status in ('pendente', 'ativo', 'pausado', 'recusado')),
  source            text not null default 'amt' check (source in ('amt', 'site')),
  commission_rate   numeric(4,3) not null default 0.25 check (commission_rate > 0 and commission_rate <= 0.5),
  commission_months integer not null default 12 check (commission_months between 1 and 60),
  admin_notes       text check (admin_notes is null or char_length(admin_notes) <= 2000),
  created_at        timestamptz not null default now(),
  approved_at       timestamptz,
  updated_at        timestamptz not null default now(),
  check (status in ('pendente', 'recusado') or code is not null)
);
create index if not exists dojo_amt_partners_status_idx on public.dojo_amt_partners (status, created_at desc);
create index if not exists dojo_amt_partners_whatsapp_idx on public.dojo_amt_partners (whatsapp);

create table if not exists public.dojo_amt_partner_referrals (
  id                uuid primary key default gen_random_uuid(),
  affiliate_id        uuid not null references public.dojo_amt_partners(id) on delete restrict,
  referred_owner_id uuid not null unique references auth.users(id) on delete cascade,
  code              text not null,
  status            text not null default 'cadastrado' check (status in ('cadastrado', 'cancelado')),
  created_at        timestamptz not null default now()
);
create index if not exists dojo_amt_partner_referrals_affiliate_idx
  on public.dojo_amt_partner_referrals (affiliate_id, created_at desc);

create table if not exists public.dojo_amt_partner_payouts (
  id          uuid primary key default gen_random_uuid(),
  affiliate_id  uuid not null references public.dojo_amt_partners(id) on delete restrict,
  period      text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  amount      numeric(10,2) not null check (amount > 0),
  items       jsonb not null default '[]'::jsonb,
  note        text check (note is null or char_length(note) <= 500),
  paid_by     text,
  paid_at     timestamptz not null default now(),
  unique (affiliate_id, period)
);

alter table public.dojo_amt_partners enable row level security;
alter table public.dojo_amt_partner_referrals enable row level security;
alter table public.dojo_amt_partner_payouts enable row level security;
revoke all on public.dojo_amt_partners, public.dojo_amt_partner_referrals, public.dojo_amt_partner_payouts from anon, authenticated;
grant all on public.dojo_amt_partners, public.dojo_amt_partner_referrals, public.dojo_amt_partner_payouts to service_role;

-- Conta de demonstração: só leitura (regra de toda tabela do public).
drop trigger if exists zz_dojo_demo_guard on public.dojo_amt_partners;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_amt_partners
  for each statement execute function public.dojo_demo_guard();
drop trigger if exists zz_dojo_demo_guard on public.dojo_amt_partner_referrals;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_amt_partner_referrals
  for each statement execute function public.dojo_demo_guard();
drop trigger if exists zz_dojo_demo_guard on public.dojo_amt_partner_payouts;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_amt_partner_payouts
  for each statement execute function public.dojo_demo_guard();

-- Um só espaço de códigos: o link ?indicacao= serve aos dois programas, então código de parceiro nunca repete o de um
-- dono (nem o contrário).
create or replace function public.dojo_amt_partner_code_unique()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.code is null then
    return new;
  end if;
  if tg_table_name = 'dojo_amt_partners'
     and exists (select 1 from public.dojo_referral_codes c where c.code = new.code) then
    raise exception 'código já usado por uma academia' using errcode = '23505';
  end if;
  if tg_table_name = 'dojo_referral_codes'
     and exists (select 1 from public.dojo_amt_partners p where p.code = new.code) then
    raise exception 'código já usado por um parceiro' using errcode = '23505';
  end if;
  return new;
end;
$$;

drop trigger if exists dojo_amt_partner_code_unique on public.dojo_amt_partners;
create trigger dojo_amt_partner_code_unique before insert or update of code on public.dojo_amt_partners
  for each row execute function public.dojo_amt_partner_code_unique();
drop trigger if exists dojo_amt_partner_code_unique on public.dojo_referral_codes;
create trigger dojo_amt_partner_code_unique before insert or update of code on public.dojo_referral_codes
  for each row execute function public.dojo_amt_partner_code_unique();

create or replace function public.dojo_amt_partners_touch()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if new.status = 'ativo' and new.approved_at is null then
    new.approved_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists dojo_amt_partners_touch on public.dojo_amt_partners;
create trigger dojo_amt_partners_touch before insert or update on public.dojo_amt_partners
  for each row execute function public.dojo_amt_partners_touch();

-- Teste de 30 dias: agora também para a academia que chegou por um parceiro. O resto da regra é a mesma do Indique e
-- ganhe (só troca o teste "de 14 dias a partir de agora").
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
     and (
       exists (select 1 from public.dojo_referrals r where r.referred_owner_id = new.owner_id and r.status <> 'cancelado')
       or exists (select 1 from public.dojo_amt_partner_referrals p
                  where p.referred_owner_id = new.owner_id and p.status <> 'cancelado')
     )
  then
    new.trial_ends_at := now() + interval '30 days';
  end if;
  return new;
end;
$$;
