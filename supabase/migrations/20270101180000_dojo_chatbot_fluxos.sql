-- Chatbot da academia (Dojo Manager, fase 2, 01/01/2027, decisões do dono): robô no WhatsApp da academia que atende
-- aluno, responsável e interessado com um fluxo que o dono monta (modelo pronto + editor de fluxograma do pacote
-- @amtsistemas/atendimento) e consulta o sistema (mensalidade e PIX, horários, graduação, planos, aula experimental).
-- Sem IA. Escopo em amtdojomanager/docs/chatbot/escopo.md.
--
-- - dojo_chatbot_flows: os fluxos da academia. `draft` é o que o editor salva (rascunho, pode estar incompleto);
--   `published` é o que o robô usa, conferido pelo servidor (conferirRascunho do pacote, com as fontes do Dojo) antes
--   de gravar. Só JSON do fluxo (blocos, textos, ligações), nunca dado de aluno: as Consultas leem o sistema na hora.
--   Só o servidor grava (chave admin, depois de conferir o dono); o dono lê os próprios.
-- As conversas e a chave de ligar o robô no WhatsApp entram com a fase 3.

create table if not exists public.dojo_chatbot_flows (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references auth.users(id) on delete cascade,
  name          text not null check (char_length(btrim(name)) between 1 and 80),
  active        boolean not null default true,
  draft         jsonb not null,
  published     jsonb,
  published_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists dojo_chatbot_flows_owner_idx on public.dojo_chatbot_flows (owner_id, created_at);

alter table public.dojo_chatbot_flows enable row level security;
revoke all on public.dojo_chatbot_flows from anon, authenticated;
grant select on public.dojo_chatbot_flows to authenticated;
grant all on public.dojo_chatbot_flows to service_role;

drop policy if exists "dono vê os próprios fluxos do chatbot" on public.dojo_chatbot_flows;
create policy "dono vê os próprios fluxos do chatbot" on public.dojo_chatbot_flows
  for select to authenticated using (owner_id = auth.uid());

-- Regras de toda tabela dojo_* com owner_id: dono de verdade e conta de demonstração só leitura.
drop trigger if exists aa_dojo_real_owner on public.dojo_chatbot_flows;
create trigger aa_dojo_real_owner before insert or update of owner_id on public.dojo_chatbot_flows
  for each row execute function public.dojo_require_real_owner();
drop trigger if exists zz_dojo_demo_guard on public.dojo_chatbot_flows;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_chatbot_flows
  for each statement execute function public.dojo_demo_guard();
