-- Medição do funil do AMT Dojo Manager (relatório no Control Center da AMT Sistemas › Sistemas › Dojo Manager).
--
-- dojo_funnel_visits: uma linha por página pública vista (/dojo, /dojo/planos, /dojo/auth, /ferramentas/...).
--   Sem IP, sem cookie e sem identificar a pessoa: session_id é aleatório e vive só na aba do navegador
--   (sessionStorage). Origem (UTM e site de origem) só na primeira página da sessão (entry = true).
-- dojo_signup_attribution: de onde veio cada conta de dono, gravado pelo servidor ao criar a conta
--   (verifyDojoSignupCode), com a primeira origem que o navegador guardou ao chegar no site.
-- platform_dojo_funnel(p_days): agregados para a Edge Function platform-overview (só service_role).
--
-- As duas tabelas não têm políticas: só o servidor (service_role) lê e grava.

create table if not exists public.dojo_funnel_visits (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  session_id text not null check (char_length(session_id) between 8 and 64),
  host text not null,
  path text not null check (char_length(path) <= 300),
  entry boolean not null default false,
  referrer_host text check (char_length(referrer_host) <= 200),
  utm_source text check (char_length(utm_source) <= 80),
  utm_medium text check (char_length(utm_medium) <= 80),
  utm_campaign text check (char_length(utm_campaign) <= 120),
  device text check (device in ('mobile', 'tablet', 'desktop'))
);
create index if not exists dojo_funnel_visits_created_at_idx on public.dojo_funnel_visits (created_at);
alter table public.dojo_funnel_visits enable row level security;
revoke all on public.dojo_funnel_visits from anon, authenticated;

create table if not exists public.dojo_signup_attribution (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  utm_source text check (char_length(utm_source) <= 80),
  utm_medium text check (char_length(utm_medium) <= 80),
  utm_campaign text check (char_length(utm_campaign) <= 120),
  referrer_host text check (char_length(referrer_host) <= 200),
  landing_path text check (char_length(landing_path) <= 300),
  first_seen_at timestamptz
);
alter table public.dojo_signup_attribution enable row level security;
revoke all on public.dojo_signup_attribution from anon, authenticated;

-- Nome da origem a partir da UTM ou do site de origem. Mesma regra para visitas e contas.
create or replace function public.dojo_funnel_source(p_utm_source text, p_referrer_host text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when nullif(trim(p_utm_source), '') is not null then lower(trim(p_utm_source))
    when p_referrer_host ~* '(^|\.)instagram\.com$' then 'instagram'
    when p_referrer_host ~* '(^|\.)(facebook\.com|fb\.com|fb\.me)$' then 'facebook'
    when p_referrer_host ~* '(^|\.)google\.' then 'google'
    when p_referrer_host ~* '(^|\.)bing\.com$' then 'bing'
    when p_referrer_host ~* '(^|\.)(whatsapp\.com|wa\.me)$' then 'whatsapp'
    when p_referrer_host ~* '(^|\.)(youtube\.com|youtu\.be)$' then 'youtube'
    when p_referrer_host ~* '(^|\.)linkedin\.com$' then 'linkedin'
    when p_referrer_host ~* '(^|\.)b2bstack\.com\.br$' then 'b2bstack'
    when nullif(trim(p_referrer_host), '') is not null then lower(regexp_replace(trim(p_referrer_host), '^www\.', ''))
    else 'direto'
  end
$$;

-- Agregados do funil dos últimos p_days dias (dias no horário de Brasília). Só conta os domínios de produção.
create or replace function public.platform_dojo_funnel(p_days int default 90)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with params as (
    select greatest(1, least(coalesce(p_days, 90), 400)) as days
  ),
  since as (
    select (date_trunc('day', now() at time zone 'America/Sao_Paulo') - make_interval(days => (select days from params) - 1))
           at time zone 'America/Sao_Paulo' as ts
  ),
  v as (
    select *, (created_at at time zone 'America/Sao_Paulo')::date as day
    from public.dojo_funnel_visits
    where created_at >= (select ts from since)
      and host in ('amtdojomanager.com.br', 'www.amtdojomanager.com.br', 'dojomanager.amtfightwear.com.br')
  ),
  sessions as (
    select distinct on (session_id) session_id, day, path as landing_path,
           public.dojo_funnel_source(utm_source, referrer_host) as source,
           nullif(lower(trim(utm_medium)), '') as medium, nullif(trim(utm_campaign), '') as campaign, device
    from v
    order by session_id, entry desc, created_at
  )
  select jsonb_build_object(
    'since', (select ts from since),
    'days', (select days from params),
    'visits', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'source', source, 'sessions', n) order by day, source)
                        from (select day, source, count(*) as n from sessions group by 1, 2) x), '[]'::jsonb),
    'pageviews', (select count(*) from v),
    'campaigns', coalesce((select jsonb_agg(jsonb_build_object('source', source, 'medium', medium, 'campaign', campaign, 'sessions', n) order by n desc)
                           from (select source, medium, campaign, count(*) as n from sessions
                                 where medium is not null or campaign is not null group by 1, 2, 3 order by 4 desc limit 30) x), '[]'::jsonb),
    'pages', coalesce((select jsonb_agg(jsonb_build_object('path', path, 'views', n, 'entries', e) order by n desc)
                       from (select path, count(*) as n, count(*) filter (where entry) as e from v group by 1 order by 2 desc limit 15) x), '[]'::jsonb),
    'devices', coalesce((select jsonb_object_agg(coalesce(device, 'desconhecido'), n)
                         from (select device, count(*) as n from sessions group by 1) x), '{}'::jsonb),
    'signup_starts', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'count', n) order by day)
                               from (select (created_at at time zone 'America/Sao_Paulo')::date as day, count(distinct lower(email)) as n
                                     from public.dojo_signup_codes where created_at >= (select ts from since) group by 1) x), '[]'::jsonb),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object(
                             'owner_id', s.owner_id, 'created_at', s.created_at,
                             'source', case when a.owner_id is null then null else public.dojo_funnel_source(a.utm_source, a.referrer_host) end,
                             'medium', nullif(lower(trim(a.utm_medium)), ''), 'campaign', nullif(trim(a.utm_campaign), ''),
                             'landing_path', a.landing_path) order by s.created_at)
                          from (select owner_id, min(created_at) as created_at from public.dojo_subscriptions group by 1) s
                          left join public.dojo_signup_attribution a on a.owner_id = s.owner_id
                          where s.created_at >= (select ts from since)), '[]'::jsonb)
  )
$$;

revoke all on function public.platform_dojo_funnel(int) from public, anon, authenticated;
grant execute on function public.platform_dojo_funnel(int) to service_role;
