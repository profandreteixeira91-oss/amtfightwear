-- Tabela de preço "teste" da assinatura do Dojo Manager (28/12/2026): todo plano a R$ 2 por mês, só para a AMT
-- testar a cobrança de verdade (AMT Pagamentos) numa conta dela. Posta e tirada pela AMT direto no banco; o valor
-- sai de planChargeAmount (src/lib/dojo/saas-plans.ts, TEST_TABLE_PRICE).
alter table public.dojo_subscriptions drop constraint if exists dojo_subscriptions_price_table_check;
alter table public.dojo_subscriptions
  add constraint dojo_subscriptions_price_table_check
  check (price_table in ('2026-11', '2026-12', 'teste'));
