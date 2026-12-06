-- Equipe (AMT Dojo Manager): folha conforme a CLT, data de pagamento e holerite — fase 1.
--
-- 1) dojo_team_members: documentos trabalhistas (PIS/PASEP, CTPS, CBO) para o holerite.
-- 2) dojo_team_payroll_config: tipo de vínculo (CLT, estágio, aprendiz, autônomo/RPA, MEI, PJ), regra da data de
--    pagamento (Nº dia útil do mês seguinte, dia fixo do mês seguinte ou dia fixo do próprio mês), jornada semanal,
--    dependentes de IR, filhos para salário-família, vale-transporte, ISS do RPA e itens fixos (proventos/descontos).
-- 3) dojo_team_payslips: um holerite por colaborador e competência. Rascunho guarda as variáveis do mês (faltas, horas
--    extras…); fechado guarda o cálculo e uma cópia dos dados do colaborador e da academia (reimpressão idêntica).
--    O colaborador lê os próprios holerites fechados (mesmo critério de "Members view own payments").
-- 4) dojo_team_payroll_runs: fechamento por competência, com as guias (FGTS e INSS/IRRF) lançadas em Contas a pagar.
-- 5) dojo_hr_settings: ajustes da academia (tabelas de INSS/IRRF editáveis, INSS patronal, guias automáticas).
-- Só cria tabelas e colunas novas; nenhum dado existente muda. Idempotente.

-- 1) Documentos trabalhistas -------------------------------------------------------------------------------------
alter table public.dojo_team_members
  add column if not exists pis_pasep text,
  add column if not exists ctps_number text,
  add column if not exists ctps_series text,
  add column if not exists cbo text;

-- 2) Vínculo e regras da folha -----------------------------------------------------------------------------------
alter table public.dojo_team_payroll_config
  add column if not exists employment_type text,
  add column if not exists pay_day_rule text not null default 'business_day',
  add column if not exists pay_day smallint not null default 5,
  add column if not exists weekly_hours numeric(5,2) not null default 44,
  add column if not exists ir_dependents smallint not null default 0,
  add column if not exists family_allowance_children smallint not null default 0,
  add column if not exists transport_voucher boolean not null default false,
  add column if not exists transport_voucher_cost numeric(12,2),
  add column if not exists iss_rate numeric(5,2),
  add column if not exists recurring_items jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'dojo_team_payroll_config_employment_type_chk') then
    alter table public.dojo_team_payroll_config add constraint dojo_team_payroll_config_employment_type_chk
      check (employment_type is null or employment_type in ('clt', 'intern', 'apprentice', 'autonomous', 'mei', 'pj', 'other'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'dojo_team_payroll_config_pay_day_rule_chk') then
    alter table public.dojo_team_payroll_config add constraint dojo_team_payroll_config_pay_day_rule_chk
      check (pay_day_rule in ('business_day', 'fixed_day', 'fixed_day_same'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'dojo_team_payroll_config_pay_day_chk') then
    alter table public.dojo_team_payroll_config add constraint dojo_team_payroll_config_pay_day_chk
      check (pay_day between 1 and 31);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'dojo_team_payroll_config_numbers_chk') then
    alter table public.dojo_team_payroll_config add constraint dojo_team_payroll_config_numbers_chk
      check (weekly_hours > 0 and weekly_hours <= 60
        and ir_dependents between 0 and 30
        and family_allowance_children between 0 and 30
        and (transport_voucher_cost is null or transport_voucher_cost >= 0)
        and (iss_rate is null or (iss_rate >= 0 and iss_rate <= 5))
        and jsonb_typeof(recurring_items) = 'array');
  end if;
end $$;

-- 3) Holerites ----------------------------------------------------------------------------------------------------
create table if not exists public.dojo_team_payslips (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references public.dojo_team_members(id) on delete cascade,
  competence date not null check (extract(day from competence) = 1),
  kind text not null default 'monthly' check (kind in ('monthly')),
  status text not null default 'draft' check (status in ('draft', 'closed', 'canceled')),
  employment_type text,
  pay_date date,
  inputs jsonb not null default '{}'::jsonb,
  items jsonb not null default '[]'::jsonb,
  gross numeric(12,2) not null default 0,
  total_deductions numeric(12,2) not null default 0,
  net numeric(12,2) not null default 0,
  base_inss numeric(12,2),
  inss numeric(12,2),
  base_fgts numeric(12,2),
  fgts numeric(12,2),
  base_irrf numeric(12,2),
  irrf numeric(12,2),
  employer_costs jsonb not null default '{}'::jsonb,
  snapshot jsonb not null default '{}'::jsonb,
  team_payment_id uuid references public.dojo_team_payments(id) on delete set null,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists dojo_team_payslips_one_per_month
  on public.dojo_team_payslips (member_id, competence, kind) where status <> 'canceled';
create index if not exists dojo_team_payslips_owner_competence on public.dojo_team_payslips (owner_id, competence);
create index if not exists dojo_team_payslips_member on public.dojo_team_payslips (member_id, competence desc);

grant select, insert, update, delete on public.dojo_team_payslips to authenticated;
grant all on public.dojo_team_payslips to service_role;
alter table public.dojo_team_payslips enable row level security;

drop policy if exists "Owners manage payslips" on public.dojo_team_payslips;
create policy "Owners manage payslips" on public.dojo_team_payslips
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "Members view own closed payslips" on public.dojo_team_payslips;
create policy "Members view own closed payslips" on public.dojo_team_payslips
  for select to authenticated
  using (status = 'closed' and member_id in (select id from public.dojo_team_members where user_id = auth.uid()));

drop trigger if exists update_dojo_team_payslips_updated_at on public.dojo_team_payslips;
create trigger update_dojo_team_payslips_updated_at
  before update on public.dojo_team_payslips
  for each row execute function public.update_updated_at_column();

-- 4) Fechamento por competência (guias) ---------------------------------------------------------------------------
create table if not exists public.dojo_team_payroll_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  competence date not null check (extract(day from competence) = 1),
  fgts_expense_id uuid references public.dojo_expenses(id) on delete set null,
  taxes_expense_id uuid references public.dojo_expenses(id) on delete set null,
  totals jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, competence)
);

grant select, insert, update, delete on public.dojo_team_payroll_runs to authenticated;
grant all on public.dojo_team_payroll_runs to service_role;
alter table public.dojo_team_payroll_runs enable row level security;

drop policy if exists "Owners manage payroll runs" on public.dojo_team_payroll_runs;
create policy "Owners manage payroll runs" on public.dojo_team_payroll_runs
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop trigger if exists update_dojo_team_payroll_runs_updated_at on public.dojo_team_payroll_runs;
create trigger update_dojo_team_payroll_runs_updated_at
  before update on public.dojo_team_payroll_runs
  for each row execute function public.update_updated_at_column();

-- 5) Ajustes de RH da academia ------------------------------------------------------------------------------------
create table if not exists public.dojo_hr_settings (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  tax_tables jsonb not null default '{}'::jsonb,
  employer_inss_rate numeric(5,2) not null default 0 check (employer_inss_rate >= 0 and employer_inss_rate <= 30),
  create_tax_guides boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

grant select, insert, update, delete on public.dojo_hr_settings to authenticated;
grant all on public.dojo_hr_settings to service_role;
alter table public.dojo_hr_settings enable row level security;

drop policy if exists "Owners manage hr settings" on public.dojo_hr_settings;
create policy "Owners manage hr settings" on public.dojo_hr_settings
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop trigger if exists update_dojo_hr_settings_updated_at on public.dojo_hr_settings;
create trigger update_dojo_hr_settings_updated_at
  before update on public.dojo_hr_settings
  for each row execute function public.update_updated_at_column();
