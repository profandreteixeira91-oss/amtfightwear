-- Dojo Manager: turma reservada (01/01/2027).
-- Aula particular costuma ter o nome do aluno no nome da turma ("Particular Joaquim / Mírian"). O Site da academia e o
-- Chatbot mostram a grade a qualquer pessoa, então a academia pode tirar a turma dessa grade pública. A turma continua
-- igual em todo o resto (agenda, presença, App do Aluno de quem está nela).
alter table public.dojo_classes
  add column if not exists show_public boolean not null default true;

comment on column public.dojo_classes.show_public is
  'Mostrar a turma (nome, horários, professor) no Site da academia e no Chatbot. false = turma reservada, fora da grade pública.';
