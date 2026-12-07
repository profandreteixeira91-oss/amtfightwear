-- Boas-vindas do teste grátis do AMT Dojo Manager pelo WhatsApp do suporte (Edge Function support-inbox,
-- onboarding.ts, no repositório amtdojomanager): 5 mensagens durante o teste de 14 dias, sobre a implantação
-- assistida e os primeiros passos.
--
-- Usa as tabelas do follow-up depois do teste com system = 'dojo_onboarding':
--   trial_followups       — cada passo da sequência; passa a aceitar até 10 passos e o status 'skipped' (passo que
--                           não fazia sentido para a academia ou passou do prazo; o motivo fica em message);
--   trial_followup_state  — parada por academia (SAIR, assinou, parado no /admin).
-- Liga/desliga em app_settings 'trial_onboarding' ({"enabled": true}), gravado pelo Control Center.

alter table public.trial_followups drop constraint if exists trial_followups_step_check;
alter table public.trial_followups
  add constraint trial_followups_step_check check (step between 1 and 10);

alter table public.trial_followups drop constraint if exists trial_followups_status_check;
alter table public.trial_followups
  add constraint trial_followups_status_check check (status in ('sent', 'failed', 'skipped'));
