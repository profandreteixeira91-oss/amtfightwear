-- Pagamentos da loja AMT Fight Wear pela AMT Pagamentos (núcleo próprio na Efí, 28/12/2026). O pedido e o orçamento
-- viram cobranças avulsas no núcleo (Pix, cartão parcelado pelas regras do admin, boleto); o resultado chega pelo aviso
-- assinado em /api/public/loja/amtpag. Pedidos antigos do Mercado Pago continuam pelo webhook do Mercado Pago.

alter table public.store_orders add column if not exists amtpag_cobranca_id text unique;

-- Cobranças de orçamento (sinal 50%, saldo ou total), uma por cobrança do núcleo. Só o servidor lê e grava.
create table if not exists public.store_quote_charges (
  id                  uuid primary key default gen_random_uuid(),
  quote_id            uuid not null references public.store_quotes(id) on delete cascade,
  kind                text not null check (kind in ('sinal', 'saldo', 'total')),
  amtpag_cobranca_id  text not null unique,
  amount              numeric(12,2) not null check (amount > 0),
  status              text not null check (status in ('pendente', 'vencida', 'paga', 'cancelada', 'estornada')),
  method              text,
  paid_amount         numeric(12,2),
  installments        integer,
  paid_at             timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists store_quote_charges_quote_idx on public.store_quote_charges (quote_id, created_at desc);

alter table public.store_quote_charges enable row level security;
revoke all on public.store_quote_charges from anon, authenticated;
grant all on public.store_quote_charges to service_role;

-- Conta de demonstração do Dojo é só leitura em toda tabela do public.
drop trigger if exists zz_dojo_demo_guard on public.store_quote_charges;
create trigger zz_dojo_demo_guard before insert or update or delete on public.store_quote_charges
  for each statement execute function public.dojo_demo_guard();
