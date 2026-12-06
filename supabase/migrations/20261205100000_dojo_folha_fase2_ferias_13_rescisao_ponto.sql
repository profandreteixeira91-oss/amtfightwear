-- Equipe (AMT Dojo Manager): folha conforme a CLT — fase 2 (férias, 13º salário, rescisão e ponto).
--
-- 1) dojo_team_payslips passa a guardar todos os documentos da folha: holerite mensal, recibo de férias, 13º salário
--    (1ª e 2ª parcela) e termo de rescisão. period_start/period_end guardam o período (gozo das férias, período
--    aquisitivo…) e details os dados próprios de cada documento. Férias podem ter mais de um recibo no mesmo mês
--    (férias fracionadas), por isso ficam fora do índice "um por competência".
-- 2) dojo_team_payroll_runs: guia do INSS/IRRF do 13º (DCTFWeb anual, vence em 20/12).
-- 3) dojo_team_payroll_config.work_schedule: jornada contratual por dia da semana (base do ponto).
-- 4) dojo_team_attendance: até duas entradas e saídas por dia (espelho de ponto) e um registro por dia.
-- A tabela de ponto e a de holerites estavam vazias quando esta migration foi escrita. Idempotente.

-- 1) Documentos da folha ------------------------------------------------------------------------------------------
alter table public.dojo_team_payslips
  add column if not exists period_start date,
  add column if not exists period_end date,
  add column if not exists details jsonb not null default '{}'::jsonb;

alter table public.dojo_team_payslips drop constraint if exists dojo_team_payslips_kind_check;
alter table public.dojo_team_payslips add constraint dojo_team_payslips_kind_check
  check (kind in ('monthly', 'vacation', 'thirteenth_1', 'thirteenth_2', 'termination'));

drop index if exists public.dojo_team_payslips_one_per_month;
create unique index if not exists dojo_team_payslips_one_per_month
  on public.dojo_team_payslips (member_id, competence, kind) where status <> 'canceled' and kind <> 'vacation';
create index if not exists dojo_team_payslips_member_kind on public.dojo_team_payslips (member_id, kind, period_start);

-- 2) Guia do 13º --------------------------------------------------------------------------------------------------
alter table public.dojo_team_payroll_runs
  add column if not exists thirteenth_expense_id uuid references public.dojo_expenses(id) on delete set null;

-- 3) Jornada contratual -------------------------------------------------------------------------------------------
-- {"1": {"start": "08:00", "minutes": 480}, …} — chave = dia da semana (0 = domingo … 6 = sábado).
alter table public.dojo_team_payroll_config
  add column if not exists work_schedule jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'dojo_team_payroll_config_work_schedule_chk') then
    alter table public.dojo_team_payroll_config add constraint dojo_team_payroll_config_work_schedule_chk
      check (jsonb_typeof(work_schedule) = 'object');
  end if;
end $$;

-- 4) Ponto --------------------------------------------------------------------------------------------------------
alter table public.dojo_team_attendance
  add column if not exists entry_1 time,
  add column if not exists exit_1 time,
  add column if not exists entry_2 time,
  add column if not exists exit_2 time;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'dojo_team_attendance_status_chk') then
    alter table public.dojo_team_attendance add constraint dojo_team_attendance_status_chk
      check (status in ('present', 'absent', 'late', 'justified', 'leave', 'holiday', 'day_off'));
  end if;
end $$;

create unique index if not exists dojo_team_attendance_one_per_day
  on public.dojo_team_attendance (member_id, work_date);
