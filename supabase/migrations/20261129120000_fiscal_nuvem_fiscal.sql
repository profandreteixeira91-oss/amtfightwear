-- NF-e real pela Nuvem Fiscal: cada nota guarda o id do documento no provedor
-- e o ambiente em que foi emitida (homologação/produção), para consultar,
-- baixar DANFE/XML e cancelar depois mesmo que o ambiente do emitente mude.
alter table public.fiscal_invoices
  add column if not exists provider text,
  add column if not exists provider_id text,
  add column if not exists environment text;

alter table public.fiscal_invoices
  drop constraint if exists fiscal_invoices_environment_check;
alter table public.fiscal_invoices
  add constraint fiscal_invoices_environment_check
  check (environment is null or environment in ('homologacao', 'producao'));

create index if not exists fiscal_invoices_order_id_idx on public.fiscal_invoices (order_id);
create index if not exists fiscal_invoices_quote_id_idx on public.fiscal_invoices (quote_id);
