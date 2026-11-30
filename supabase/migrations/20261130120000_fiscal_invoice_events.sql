-- Eventos da NF-e (cancelamento, carta de correção) e inutilizações, emitidos
-- direto na SEFAZ. Cada linha guarda o XML legal (procEventoNFe / procInutNFe),
-- que precisa ser mantido por 5 anos. Só o servidor da loja (service_role) acessa.
create table if not exists public.fiscal_invoice_events (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid references public.fiscal_invoices(id) on delete restrict,
  kind text not null check (kind in ('cancelamento', 'cce', 'inutilizacao')),
  sequence integer not null default 1,
  environment text not null check (environment in ('homologacao', 'producao')),
  status text not null check (status in ('registered', 'rejected')),
  cstat text,
  motivo text,
  protocol text,
  text text,
  number_start integer,
  number_end integer,
  xml_content text,
  created_by uuid,
  created_at timestamptz not null default now()
);

create index if not exists fiscal_invoice_events_invoice_idx on public.fiscal_invoice_events (invoice_id, kind, sequence);

alter table public.fiscal_invoice_events enable row level security;
-- Sem políticas: leitura e escrita só pelo cliente admin no servidor (requireStoreOwner).
