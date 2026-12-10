-- Dojo: tipo de cada cobrança, para as formas de pagamento aceitas por tipo (Financeiro › Formas de pagamento).
--   tuition        mensalidade (inclui 1ª mensalidade, antecipada e "Matrícula + 1ª mensalidade")
--   enrollment_fee taxa de matrícula cobrada à parte
--   graduation_fee taxa de graduação
--   sale           venda avulsa (Vendas / PDV)
--   other          outra cobrança avulsa (kimono, evento...)
--   affiliate      cobrança de filial
-- O código grava o tipo quando sabe; quando não grava, o trigger deduz pela origem e pela descrição.

alter table public.dojo_invoices add column if not exists charge_kind text;

alter table public.dojo_invoices drop constraint if exists dojo_invoices_charge_kind_check;
alter table public.dojo_invoices add constraint dojo_invoices_charge_kind_check
  check (charge_kind is null or charge_kind in ('tuition', 'enrollment_fee', 'graduation_fee', 'sale', 'other', 'affiliate'));

create or replace function public.dojo_infer_charge_kind(
  _source text, _description text, _enrollment_id uuid, _affiliate_id uuid
) returns text
language sql
immutable
set search_path to 'public'
as $$
  select case
    when _affiliate_id is not null or _source = 'affiliate' then 'affiliate'
    when _source = 'sale' then 'sale'
    when _description ilike 'taxa de gradua%' then 'graduation_fee'
    when _description ilike 'taxa de matr%' then 'enrollment_fee'
    when _source = 'other' then 'other'
    when _enrollment_id is not null then 'tuition'
    when _description ~* '(mensalidade|bimestralidade|trimestralidade|quadrimestralidade|semestralidade|anuidade|matr[ií]cula \+)'
      or _description ~ '\d{4}-\d{2}$' then 'tuition'
    else 'other'
  end
$$;

create or replace function public.dojo_invoices_fill_charge_kind()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.charge_kind is null then
    new.charge_kind := public.dojo_infer_charge_kind(new.source, new.description, new.enrollment_id, new.affiliate_id);
  end if;
  return new;
end $$;

drop trigger if exists trg_dojo_invoices_charge_kind on public.dojo_invoices;
create trigger trg_dojo_invoices_charge_kind
  before insert on public.dojo_invoices
  for each row execute function public.dojo_invoices_fill_charge_kind();

-- Faturas existentes: sem disparar triggers (não mexe em updated_at nem nas travas de aluno inativo).
set local session_replication_role = replica;
update public.dojo_invoices
   set charge_kind = public.dojo_infer_charge_kind(source, description, enrollment_id, affiliate_id)
 where charge_kind is null;
set local session_replication_role = origin;

create index if not exists dojo_invoices_owner_charge_kind_idx on public.dojo_invoices (owner_id, charge_kind);
