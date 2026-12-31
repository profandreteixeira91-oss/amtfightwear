-- Site da academia (Dojo Manager, 30/12/2026, decisões do dono): o dono monta a própria página de apresentação no
-- editor por seções (10 modelos prontos), ligada à grade de horários, aos planos e à matrícula online. Endereço
-- <slug>.amtdojomanager.com.br e, se quiser, domínio próprio (Cloudflare for SaaS). Cobrado à parte do plano:
-- R$ 49,90/mês (anual = 10 mensalidades), numa assinatura separada na AMT Pagamentos.
--
-- - dojo_sites: rascunho (o que o editor salva) e versão publicada (o que o site mostra), em JSON conferido pelo
--   servidor (src/lib/dojo/site/site-doc.ts). Grade, planos, modalidades e contatos não ficam aqui: o site lê do
--   sistema na hora. Só o servidor grava (chave admin, depois de conferir o dono).
-- - dojo_site_subscriptions: a assinatura do site no núcleo (amtpag_assinatura_id), espelhada pelos avisos
--   assinados (/api/public/dojo/amtpag, metadados kind = 'site'). As cobranças entram em
--   dojo_subscription_payments com kind = 'site'.

create table if not exists public.dojo_sites (
  owner_id       uuid primary key references auth.users(id) on delete cascade,
  draft          jsonb not null,
  published      jsonb,
  published_at   timestamptz,
  custom_domain  text unique
    check (custom_domain is null or custom_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$'),
  domain_status  text not null default 'none' check (domain_status in ('none', 'pending', 'active', 'error')),
  domain_cf_id   text,
  domain_error   text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

alter table public.dojo_sites enable row level security;
revoke all on public.dojo_sites from anon, authenticated;
grant select on public.dojo_sites to authenticated;
grant all on public.dojo_sites to service_role;

drop policy if exists "dono vê o próprio site" on public.dojo_sites;
create policy "dono vê o próprio site" on public.dojo_sites
  for select to authenticated using (owner_id = auth.uid());

create table if not exists public.dojo_site_subscriptions (
  id                      uuid primary key default gen_random_uuid(),
  owner_id                uuid not null unique references auth.users(id) on delete cascade,
  status                  text not null default 'pending' check (status in ('pending', 'active', 'cancelled')),
  billing_period          text not null default 'monthly' check (billing_period in ('monthly', 'annual')),
  amtpag_assinatura_id    text unique,
  payment_method          text,
  current_period_end      timestamptz,
  next_due_date           date,
  current_payment_status  text,
  cancelled_at            timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

alter table public.dojo_site_subscriptions enable row level security;
revoke all on public.dojo_site_subscriptions from anon, authenticated;
grant select on public.dojo_site_subscriptions to authenticated;
grant all on public.dojo_site_subscriptions to service_role;

drop policy if exists "dono vê a assinatura do site" on public.dojo_site_subscriptions;
create policy "dono vê a assinatura do site" on public.dojo_site_subscriptions
  for select to authenticated using (owner_id = auth.uid());

-- Regras de toda tabela dojo_* com owner_id: dono de verdade e conta de demonstração só leitura.
drop trigger if exists aa_dojo_real_owner on public.dojo_sites;
create trigger aa_dojo_real_owner before insert or update of owner_id on public.dojo_sites
  for each row execute function public.dojo_require_real_owner();
drop trigger if exists zz_dojo_demo_guard on public.dojo_sites;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_sites
  for each statement execute function public.dojo_demo_guard();

drop trigger if exists aa_dojo_real_owner on public.dojo_site_subscriptions;
create trigger aa_dojo_real_owner before insert or update of owner_id on public.dojo_site_subscriptions
  for each row execute function public.dojo_require_real_owner();
drop trigger if exists zz_dojo_demo_guard on public.dojo_site_subscriptions;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_site_subscriptions
  for each statement execute function public.dojo_demo_guard();

-- Cobranças do site no mesmo espelho das cobranças da assinatura do sistema.
alter table public.dojo_subscription_payments drop constraint if exists dojo_subscription_payments_kind_check;
alter table public.dojo_subscription_payments add constraint dojo_subscription_payments_kind_check
  check (kind in ('ciclo', 'avulsa', 'site'));
