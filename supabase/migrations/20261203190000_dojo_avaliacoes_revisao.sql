-- Avaliações (AMT Dojo Manager): revisão do módulo.
--
-- 1) dojo_eval_sessions.template_snapshot: cópia do modelo no momento da criação da avaliação. Antes a avaliação só
--    guardava as notas por id de critério: editar o modelo mudava avaliações já feitas e excluir o modelo
--    (template_id → null) apagava o conteúdo delas.
-- 2) dojo_eval_sessions.graduation_id: graduação registrada ao concluir; evita graduação duplicada ao concluir de novo.
-- 3) O aluno lê as próprias avaliações agendadas e concluídas (antes não lia nenhuma: só o dono tinha acesso) e o
--    retorno do professor (dojo_eval_plans) das concluídas. Usa is_my_student(), que respeita o status do aluno
--    (cancelado/congelado não lê) e vários alunos no mesmo login.
-- 4) Preenche a cópia do modelo nas avaliações existentes.
-- Idempotente.

alter table public.dojo_eval_sessions
  add column if not exists template_snapshot jsonb,
  add column if not exists graduation_id uuid references public.dojo_graduations(id) on delete set null;

create index if not exists dojo_eval_sessions_owner_status_idx on public.dojo_eval_sessions (owner_id, status, updated_at desc);
create index if not exists dojo_eval_sessions_student_idx on public.dojo_eval_sessions (student_id, finished_at desc);

drop policy if exists "Student reads own evaluations" on public.dojo_eval_sessions;
create policy "Student reads own evaluations" on public.dojo_eval_sessions
  for select to authenticated
  using (status in ('done', 'scheduled') and public.is_my_student(student_id));

drop policy if exists "Student reads own evaluation feedback" on public.dojo_eval_plans;
create policy "Student reads own evaluation feedback" on public.dojo_eval_plans
  for select to authenticated
  using (exists (
    select 1 from public.dojo_eval_sessions s
    where s.id = dojo_eval_plans.session_id and s.status = 'done' and public.is_my_student(s.student_id)
  ));

update public.dojo_eval_sessions s
   set template_snapshot = jsonb_build_object(
         'template_id', e.id,
         'title', e.title,
         'method', coalesce(e.method, 'numeric'),
         'modality', e.modality,
         'version', e.version,
         'passing_score', e.passing_score,
         'total_score', coalesce(e.total_score, 0),
         'structure', coalesce(e.structure, '{"categories": []}'::jsonb),
         'belt_id', e.belt_id,
         'end_belt_id', e.end_belt_id,
         'degree', coalesce(e.degree, 0),
         'auto_graduate', coalesce(e.auto_graduate, false))
  from public.dojo_evaluations e
 where e.id = s.template_id and s.template_snapshot is null;
