-- Follow-up dos leads do Dojo Manager (função support-inbox, leads.ts no repositório amtdojomanager): quem recebeu o
-- link do teste grátis no WhatsApp do suporte e ainda não criou a conta recebe mensagens a cada 30 min. O cron chama
-- support-inbox?cron=leads a cada 10 min, com o mesmo segredo 'cron_secret' do Vault do follow-up do teste.
-- As mensagens usam as tabelas trial_followups / trial_followup_state (system = 'dojo_lead', owner_id = id da conversa)
-- e liga/desliga em app_settings 'dojo_lead_followup' (começa desligado).
--
-- Origem do contato (support-inbox/origin.ts): anúncio de clique para WhatsApp (dados do anúncio que o WhatsApp manda
-- junto), chat do site, Instagram, Facebook, Google, site, indicação ou direto. Gravada na 1ª mensagem de conversa nova
-- (ou à mão no /admin) e usada no follow-up e no relatório por origem.

alter table public.support_wa_chats
  add column if not exists lead_origin text,
  add column if not exists lead_origin_detail jsonb,
  add column if not exists lead_origin_at timestamptz;

alter table public.support_wa_chats drop constraint if exists support_wa_chats_lead_origin_check;
alter table public.support_wa_chats add constraint support_wa_chats_lead_origin_check
  check (lead_origin is null or lead_origin in ('meta_ad', 'instagram', 'facebook', 'google', 'site', 'site_chat', 'referral', 'direct'));

create index if not exists support_wa_chats_lead_origin_idx on public.support_wa_chats (lead_origin) where lead_origin is not null;

create or replace function public.support_leads_tick()
returns bigint
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $$
declare
  _secret text;
begin
  select decrypted_secret into _secret from vault.decrypted_secrets where name = 'cron_secret';
  if _secret is null then
    raise warning 'support_leads_tick: cron_secret ausente no Vault';
    return null;
  end if;
  return net.http_post(
    url := 'https://gudjmkiyprgwgxmzbgji.supabase.co/functions/v1/support-inbox?cron=leads',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', _secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
end;
$$;

revoke all on function public.support_leads_tick() from public, anon, authenticated;

select cron.schedule('support-dojo-leads', '*/10 * * * *', $$select public.support_leads_tick();$$);
