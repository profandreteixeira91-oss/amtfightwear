-- Área do parceiro (Parceiros AMT, fase 2, 31/12/2026, decisões do dono).
--
-- O parceiro entra em amtdojomanager.com.br/parceiro com um código de 6 números mandado pelo WhatsApp do suporte. Não
-- existe conta no Auth para ele (não vira dono, aluno nem colaborador): a sessão é um cookie do servidor do Dojo, com o
-- hash guardado aqui. Lá ele acompanha as indicações, o extrato e os repasses, baixa os comprovantes, atualiza Pix,
-- documento, e-mail e cidade e pega o material de divulgação (o gerado com o link dele e os arquivos que a AMT sobe
-- pelo Control Center).
--
-- Tudo aqui é lido e gravado só com a chave de serviço (servidor do Dojo e Edge Function amt-partners).

create table if not exists public.dojo_amt_partner_login_codes (
  id uuid primary key default gen_random_uuid(),
  -- Vazio quando o número não é de um parceiro: a linha existe só para os limites por número e por IP (a resposta é a
  -- mesma para não revelar quem é parceiro) e nenhuma mensagem sai.
  affiliate_id uuid references public.dojo_amt_partners(id) on delete cascade,
  phone text not null check (phone ~ '^[0-9]{10,13}$'),
  code_hash text not null,
  attempts integer not null default 0 check (attempts >= 0),
  expires_at timestamptz not null,
  used_at timestamptz,
  ip text,
  created_at timestamptz not null default now()
);
create index if not exists dojo_amt_partner_login_codes_phone_idx
  on public.dojo_amt_partner_login_codes (phone, created_at desc);
create index if not exists dojo_amt_partner_login_codes_ip_idx
  on public.dojo_amt_partner_login_codes (ip, created_at desc);

create table if not exists public.dojo_amt_partner_sessions (
  id uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.dojo_amt_partners(id) on delete cascade,
  token_hash text not null unique,
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists dojo_amt_partner_sessions_affiliate_idx
  on public.dojo_amt_partner_sessions (affiliate_id);

-- Material que a AMT sobe no Control Center para todos os parceiros: arquivo (bucket privado abaixo), link ou texto.
create table if not exists public.dojo_amt_partner_materials (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 2 and 120),
  description text check (description is null or char_length(description) <= 500),
  kind text not null check (kind in ('arquivo', 'link', 'texto')),
  storage_path text check (storage_path is null or storage_path ~ '^materiais/[A-Za-z0-9._/-]+$'),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  mime_type text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  url text check (url is null or url ~ '^https://'),
  body text check (body is null or char_length(body) <= 4000),
  active boolean not null default true,
  sort integer not null default 0,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint dojo_amt_partner_materials_content check (
    (kind = 'arquivo' and storage_path is not null)
    or (kind = 'link' and url is not null)
    or (kind = 'texto' and body is not null)
  )
);

create or replace function public.dojo_amt_partner_materials_touch()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists dojo_amt_partner_materials_touch on public.dojo_amt_partner_materials;
create trigger dojo_amt_partner_materials_touch before update on public.dojo_amt_partner_materials
  for each row execute function public.dojo_amt_partner_materials_touch();

alter table public.dojo_amt_partner_login_codes enable row level security;
alter table public.dojo_amt_partner_sessions enable row level security;
alter table public.dojo_amt_partner_materials enable row level security;
revoke all on public.dojo_amt_partner_login_codes, public.dojo_amt_partner_sessions, public.dojo_amt_partner_materials
  from anon, authenticated;
grant all on public.dojo_amt_partner_login_codes, public.dojo_amt_partner_sessions, public.dojo_amt_partner_materials
  to service_role;

-- Conta de demonstração: só leitura (regra de toda tabela do public).
drop trigger if exists zz_dojo_demo_guard on public.dojo_amt_partner_login_codes;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_amt_partner_login_codes
  for each statement execute function public.dojo_demo_guard();
drop trigger if exists zz_dojo_demo_guard on public.dojo_amt_partner_sessions;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_amt_partner_sessions
  for each statement execute function public.dojo_demo_guard();
drop trigger if exists zz_dojo_demo_guard on public.dojo_amt_partner_materials;
create trigger zz_dojo_demo_guard before insert or update or delete on public.dojo_amt_partner_materials
  for each statement execute function public.dojo_demo_guard();

-- Arquivos do material: bucket privado (o parceiro baixa por link assinado gerado pelo servidor do Dojo; a AMT sobe
-- por link assinado gerado pela Edge Function). Sem SVG nem HTML.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'dojo-partner-materials',
  'dojo-partner-materials',
  false,
  52428800,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'video/mp4']
)
on conflict (id) do nothing;

-- Ninguém com login (dono, aluno, loja) lê nem grava nesse bucket: só a chave de serviço.
drop policy if exists "dojo-partner-materials: so servidor" on storage.objects;
create policy "dojo-partner-materials: so servidor" on storage.objects
  as restrictive
  for all to anon, authenticated
  using (bucket_id <> 'dojo-partner-materials')
  with check (bucket_id <> 'dojo-partner-materials');
