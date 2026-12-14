-- Dojo Manager — comprovantes de PIX (cobrança sem o dono mexer).
--
-- O aluno ou responsável paga no PIX da academia (qualquer banco) e manda o
-- comprovante pelo WhatsApp, pela página da cobrança ou pelo app. O servidor
-- lê o comprovante, confere com as cobranças em aberto e dá baixa sozinho
-- quando tudo bate; o resto fica em "A conferir" para o dono.
--
-- Tudo passa pelo servidor (service role): sem políticas para clientes.

create table if not exists public.dojo_payment_proofs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  student_id uuid references public.dojo_students(id) on delete set null,
  -- Cobranças quitadas (ou sugeridas) por este comprovante.
  invoice_ids uuid[] not null default '{}',
  source text not null check (source in ('whatsapp', 'pay_page', 'student_app')),
  sender_phone text,
  -- Id da mensagem do WhatsApp: o webhook repetido não processa duas vezes.
  source_ref text,
  file_path text,
  mime_type text,
  status text not null default 'pending_review'
    check (status in ('auto_approved', 'pending_review', 'approved', 'rejected', 'ignored')),
  amount numeric(12, 2),
  paid_at timestamptz,
  -- ID end-to-end do PIX: um comprovante só quita uma vez.
  e2e_id text,
  checks jsonb not null default '{}'::jsonb,
  reason text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists dojo_payment_proofs_e2e_uniq
  on public.dojo_payment_proofs (owner_id, e2e_id)
  where e2e_id is not null and status not in ('rejected', 'ignored');
-- Banco já criado sem a coluna (primeira versão desta migration).
alter table public.dojo_payment_proofs add column if not exists source_ref text;
create unique index if not exists dojo_payment_proofs_source_ref_uniq
  on public.dojo_payment_proofs (owner_id, source_ref)
  where source_ref is not null;
create index if not exists dojo_payment_proofs_owner_status
  on public.dojo_payment_proofs (owner_id, status, created_at desc);
create index if not exists dojo_payment_proofs_invoices
  on public.dojo_payment_proofs using gin (invoice_ids);

alter table public.dojo_payment_proofs enable row level security;

drop trigger if exists trg_dojo_payment_proofs_upd on public.dojo_payment_proofs;
create trigger trg_dojo_payment_proofs_upd
  before update on public.dojo_payment_proofs
  for each row execute function public.set_updated_at();

-- Lembrete de cobrança no WhatsApp: cobranças da mensagem (irmãos viram uma
-- mensagem só) e o PIX copia e cola, enviado logo depois, sozinho, para
-- copiar com um toque.
alter table public.dojo_whatsapp_outbox
  add column if not exists invoice_ids uuid[],
  add column if not exists follow_up text;

-- Arquivos dos comprovantes: privado, lido só pelo servidor (link assinado).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'dojo-payment-proofs',
  'dojo-payment-proofs',
  false,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
)
on conflict (id) do nothing;
