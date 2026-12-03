-- Assinatura do AMT Dojo Manager: valor avulso para UM vencimento (ex.: pró-rata na troca do dia de vencimento).
--
-- next_charge_amount / next_charge_due_date / next_charge_note: quando next_charge_due_date é igual ao
-- next_due_date da assinatura, a cobrança desse ciclo (PIX gerado pela rotina diária ou pela tela do dono) sai com
-- next_charge_amount em vez do preço do plano. Ao confirmar o pagamento desse ciclo, o servidor limpa os três campos
-- e as cobranças seguintes voltam ao preço do plano. Só a AMT (service role) define esses campos: o dono não altera
-- (mesma trava de plan_code/plan_amount).
-- Idempotente.

alter table public.dojo_subscriptions
  add column if not exists next_charge_amount numeric(10, 2),
  add column if not exists next_charge_due_date date,
  add column if not exists next_charge_note text;

alter table public.dojo_subscriptions drop constraint if exists dojo_subscriptions_next_charge_amount_check;
alter table public.dojo_subscriptions add constraint dojo_subscriptions_next_charge_amount_check
  check (next_charge_amount is null or next_charge_amount > 0);

create or replace function public.dojo_subscriptions_guard_plan()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
    declare
      v_created timestamptz;
    begin
      -- Servidor (service role) e SQL direto (sem JWT) podem tudo.
      if coalesce(auth.role(), 'service_role') = 'service_role' then
        return new;
      end if;

      if tg_op = 'INSERT' then
        select created_at into v_created from auth.users where id = new.owner_id;
        if v_created is not null and v_created < '2026-11-08 23:59:46.799326+00'::timestamptz then
          new.plan_code := 'legacy';          -- conta antiga: valor enviado mantido
        else
          new.plan_code := 'premium';         -- conta nova: teste no Premium
          new.plan_amount := public.dojo_plan_price('premium');
        end if;
        new.next_charge_amount := null;       -- valor avulso só a AMT define
        new.next_charge_due_date := null;
        new.next_charge_note := null;
      else
        new.plan_code := old.plan_code;
        new.plan_amount := old.plan_amount;
        new.next_charge_amount := old.next_charge_amount;
        new.next_charge_due_date := old.next_charge_due_date;
        new.next_charge_note := old.next_charge_note;
      end if;
      return new;
    end
    $function$;
