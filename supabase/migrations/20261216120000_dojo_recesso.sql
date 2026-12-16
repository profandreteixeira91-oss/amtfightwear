-- Dojo Manager — períodos de recesso da academia (Minha conta › Recesso).
--
-- De uma data até outra (dias de Brasília, inclusive): os avisos automáticos de aula ao aluno não saem (lembrete de
-- aula, mudança de grade, confirmação de presença), os de financeiro saem normalmente, e as faltas desses dias não
-- contam (lista de presença, Radar, Ausências, análise do atleta). Vale para a academia toda. As regras ficam em
-- src/lib/dojo/recess.ts (repositório amtdojomanager); o app do aluno e os envios leem pelo servidor.

create table if not exists public.dojo_recess_periods (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  title text not null check (char_length(title) between 1 and 80),
  start_date date not null,
  end_date date not null,
  -- Aviso publicado no quadro de avisos pelo botão "Avisar os alunos" (um por recesso).
  announcement_id uuid references public.dojo_announcements(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint dojo_recess_periods_range check (end_date >= start_date and end_date - start_date <= 120)
);

create index if not exists dojo_recess_periods_owner_dates
  on public.dojo_recess_periods (owner_id, start_date, end_date);

alter table public.dojo_recess_periods enable row level security;

drop policy if exists "Owners manage recess periods" on public.dojo_recess_periods;
create policy "Owners manage recess periods" on public.dojo_recess_periods
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop trigger if exists trg_dojo_recess_periods_upd on public.dojo_recess_periods;
create trigger trg_dojo_recess_periods_upd
  before update on public.dojo_recess_periods
  for each row execute function public.set_updated_at();

-- Demonstração aberta: tabela nova também recusa gravação com o token da demonstração.
drop trigger if exists zz_dojo_demo_guard on public.dojo_recess_periods;
create trigger zz_dojo_demo_guard
  before insert or update or delete on public.dojo_recess_periods
  for each statement execute function public.dojo_demo_guard();
