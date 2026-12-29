-- Cobrança à parte da assinatura do Dojo Manager (28/12/2026, decisão do dono): na AMT Pagamentos o ciclo cobra
-- sempre o valor exato do plano; quando a AMT marca um valor avulso maior (next_charge_amount, ex.: pró-rata da troca
-- do vencimento), a diferença vira uma cobrança avulsa no núcleo (Pix ou cartão), com o mesmo vencimento, e aparece
-- para o dono pagar na tela Assinatura. 'ciclo' = mensalidade/anuidade da assinatura; 'avulsa' = cobrança à parte.
alter table public.dojo_subscription_payments
  add column if not exists kind text not null default 'ciclo' check (kind in ('ciclo', 'avulsa')),
  add column if not exists description text;
