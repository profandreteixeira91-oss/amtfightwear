-- Dojo: dados do pagamento de uma conta a pagar (Financeiro › Contas a pagar › Pagar).
-- Ao pagar, `amount` passa a ser o valor efetivamente pago (é o que os totais somam) e o valor
-- previsto fica em `original_amount`, junto de juros/multa e desconto. Tudo opcional.
alter table public.dojo_expenses
  add column if not exists payment_method text,
  add column if not exists original_amount numeric(12, 2),
  add column if not exists interest_amount numeric(12, 2),
  add column if not exists discount_amount numeric(12, 2),
  add column if not exists payment_account text,
  add column if not exists payment_reference text,
  add column if not exists payment_notes text;

alter table public.dojo_expenses drop constraint if exists dojo_expenses_payment_method_check;
alter table public.dojo_expenses add constraint dojo_expenses_payment_method_check
  check (payment_method is null or payment_method in
    ('pix', 'boleto', 'transfer', 'debit_card', 'credit_card', 'cash', 'auto_debit', 'check', 'other'));

alter table public.dojo_expenses drop constraint if exists dojo_expenses_payment_values_check;
alter table public.dojo_expenses add constraint dojo_expenses_payment_values_check
  check (coalesce(original_amount, 0) >= 0 and coalesce(interest_amount, 0) >= 0 and coalesce(discount_amount, 0) >= 0);
