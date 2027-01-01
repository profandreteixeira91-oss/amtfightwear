-- Chatbot da academia (Dojo Manager, fases 3 e 4, 01/01/2027, decisões do dono): o robô no WhatsApp da academia
-- (webhook da Evolution), a academia assumindo e devolvendo a conversa, a caixa de conversas e a assinatura à parte.
-- Escopo em amtdojomanager/docs/chatbot/escopo.md.
--
-- - dojo_chatbot_settings: liga/desliga o robô no WhatsApp e quantas horas ele fica parado depois que a academia
--   assume uma conversa (0 = só volta quando a academia devolver no painel).
-- - dojo_chatbot_conversations / dojo_chatbot_messages: só as conversas de quem escreveu com o robô ligado (nunca
--   as outras conversas do celular da academia). `state` é o estado do motor (@amtsistemas/atendimento).
-- - dojo_whatsapp_sent: ids das mensagens que o sistema mandou pelo número da academia (lembretes, cobranças,
--   confirmações, robô). Mensagem "de mim" que não está aqui foi digitada pela academia: a conversa passa para ela.
--   Só o servidor lê e grava; guarda 7 dias.
-- - dojo_chatbot_subscriptions: assinatura do chatbot na AMT Pagamentos (R$ 49,90/mês ou R$ 499/ano), no mesmo
--   molde da do site; incluso no Premium. Cobranças em dojo_subscription_payments com kind = 'chatbot'.
-- Tudo só o servidor grava (chave admin, depois de conferir o dono); o dono lê os próprios.

create table if not exists public.dojo_chatbot_settings (
  owner_id     uuid primary key references auth.users(id) on delete cascade,
  enabled      boolean not null default false,
  pause_hours  integer not null default 12 check (pause_hours between 0 and 168),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.dojo_chatbot_conversations (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references auth.users(id) on delete cascade,
  jid               text not null check (char_length(jid) between 3 and 120),
  phone             text check (phone is null or phone ~ '^[0-9]{10,15}$'),
  contact_name      text check (contact_name is null or char_length(contact_name) <= 120),
  status            text not null default 'encerrada' check (status in ('robo', 'humano', 'encerrada')),
  state             jsonb,
  bot_paused_until  timestamptz,
  unread            integer not null default 0 check (unread >= 0),
  last_message_at   timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (owner_id, jid)
);
create index if not exists dojo_chatbot_conversations_owner_idx
  on public.dojo_chatbot_conversations (owner_id, last_message_at desc nulls last);
-- O servidor grava o estado do motor só se ninguém mexeu na conversa no meio (compara updated_at).
drop trigger if exists set_updated_at on public.dojo_chatbot_conversations;
create trigger set_updated_at before update on public.dojo_chatbot_conversations
  for each row execute function public.set_updated_at();

create table if not exists public.dojo_chatbot_messages (
  id               bigint generated always as identity primary key,
  owner_id         uuid not null references auth.users(id) on delete cascade,
  conversation_id  uuid not null references public.dojo_chatbot_conversations(id) on delete cascade,
  external_id      text check (external_id is null or char_length(external_id) <= 200),
  direction        text not null check (direction in ('in', 'out')),
  origin           text not null check (origin in ('contato', 'robo', 'equipe')),
  type             text not null default 'texto' check (char_length(type) <= 20),
  body             text check (body is null or char_length(body) <= 8000),
  media            jsonb,
  created_at       timestamptz not null default now(),
  unique (conversation_id, external_id)
);
create index if not exists dojo_chatbot_messages_conversation_idx
  on public.dojo_chatbot_messages (conversation_id, created_at desc);

create table if not exists public.dojo_whatsapp_sent (
  message_id     text primary key check (char_length(message_id) between 1 and 200),
  instance_name  text not null check (char_length(instance_name) between 1 and 120),
  created_at     timestamptz not null default now()
);
create index if not exists dojo_whatsapp_sent_created_idx on public.dojo_whatsapp_sent (created_at);

create table if not exists public.dojo_chatbot_subscriptions (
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

-- Acesso: RLS ligada; o navegador só lê o que é do próprio dono; só o servidor grava.
alter table public.dojo_chatbot_settings enable row level security;
alter table public.dojo_chatbot_conversations enable row level security;
alter table public.dojo_chatbot_messages enable row level security;
alter table public.dojo_whatsapp_sent enable row level security;
alter table public.dojo_chatbot_subscriptions enable row level security;

revoke all on public.dojo_chatbot_settings from anon, authenticated;
revoke all on public.dojo_chatbot_conversations from anon, authenticated;
revoke all on public.dojo_chatbot_messages from anon, authenticated;
revoke all on public.dojo_whatsapp_sent from anon, authenticated;
revoke all on public.dojo_chatbot_subscriptions from anon, authenticated;

grant select on public.dojo_chatbot_settings to authenticated;
grant select on public.dojo_chatbot_conversations to authenticated;
grant select on public.dojo_chatbot_messages to authenticated;
grant select on public.dojo_chatbot_subscriptions to authenticated;

grant all on public.dojo_chatbot_settings to service_role;
grant all on public.dojo_chatbot_conversations to service_role;
grant all on public.dojo_chatbot_messages to service_role;
grant all on public.dojo_whatsapp_sent to service_role;
grant all on public.dojo_chatbot_subscriptions to service_role;

drop policy if exists "dono vê a configuração do chatbot" on public.dojo_chatbot_settings;
create policy "dono vê a configuração do chatbot" on public.dojo_chatbot_settings
  for select to authenticated using (owner_id = auth.uid());
drop policy if exists "dono vê as conversas do chatbot" on public.dojo_chatbot_conversations;
create policy "dono vê as conversas do chatbot" on public.dojo_chatbot_conversations
  for select to authenticated using (owner_id = auth.uid());
drop policy if exists "dono vê as mensagens do chatbot" on public.dojo_chatbot_messages;
create policy "dono vê as mensagens do chatbot" on public.dojo_chatbot_messages
  for select to authenticated using (owner_id = auth.uid());
drop policy if exists "dono vê a assinatura do chatbot" on public.dojo_chatbot_subscriptions;
create policy "dono vê a assinatura do chatbot" on public.dojo_chatbot_subscriptions
  for select to authenticated using (owner_id = auth.uid());

-- Regras de toda tabela dojo_* com owner_id: dono de verdade e conta de demonstração só leitura.
drop trigger if exists aa_dojo_real_owner on public.dojo_chatbot_settings;
create trigger aa_dojo_real_owner before insert or update of owner_id on public.dojo_chatbot_settings
  for each row execute function public.dojo_require_real_owner();
drop trigger if exists aa_dojo_real_owner on public.dojo_chatbot_conversations;
create trigger aa_dojo_real_owner before insert or update of owner_id on public.dojo_chatbot_conversations
  for each row execute function public.dojo_require_real_owner();
drop trigger if exists aa_dojo_real_owner on public.dojo_chatbot_messages;
create trigger aa_dojo_real_owner before insert or update of owner_id on public.dojo_chatbot_messages
  for each row execute function public.dojo_require_real_owner();
drop trigger if exists aa_dojo_real_owner on public.dojo_chatbot_subscriptions;
create trigger aa_dojo_real_owner before insert or update of owner_id on public.dojo_chatbot_subscriptions
  for each row execute function public.dojo_require_real_owner();

drop trigger if exists zz_dojo_demo_guard on public.dojo_chatbot_settings;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_chatbot_settings
  for each statement execute function public.dojo_demo_guard();
drop trigger if exists zz_dojo_demo_guard on public.dojo_chatbot_conversations;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_chatbot_conversations
  for each statement execute function public.dojo_demo_guard();
drop trigger if exists zz_dojo_demo_guard on public.dojo_chatbot_messages;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_chatbot_messages
  for each statement execute function public.dojo_demo_guard();
drop trigger if exists zz_dojo_demo_guard on public.dojo_whatsapp_sent;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_whatsapp_sent
  for each statement execute function public.dojo_demo_guard();
drop trigger if exists zz_dojo_demo_guard on public.dojo_chatbot_subscriptions;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_chatbot_subscriptions
  for each statement execute function public.dojo_demo_guard();

-- Cobranças do chatbot no mesmo espelho das cobranças da assinatura do sistema e do site.
alter table public.dojo_subscription_payments drop constraint if exists dojo_subscription_payments_kind_check;
alter table public.dojo_subscription_payments add constraint dojo_subscription_payments_kind_check
  check (kind in ('ciclo', 'avulsa', 'site', 'chatbot'));
