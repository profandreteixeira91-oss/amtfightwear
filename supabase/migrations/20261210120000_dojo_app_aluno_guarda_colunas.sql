-- App do aluno: o aluno só altera pelo banco o que o próprio app permite.
-- As policies de UPDATE do aluno liberam a linha inteira; estes triggers limitam as colunas.
-- Valem só para a role "authenticated" que não é o dono da academia: o dono, o service_role
-- e as funções SECURITY DEFINER (current_user = dono da função) não passam por aqui.

-- ---------------------------------------------------------------- dojo_students
create or replace function public.dojo_students_student_column_guard()
returns trigger
language plpgsql
set search_path to 'public'
as $$
declare
  allowed text[] := array[
    'phone', 'photo_url', 'address', 'street', 'address_number', 'address_complement',
    'neighborhood', 'city', 'state', 'zip',
    'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relationship',
    'anamnesis', 'health_insurance',
    'lgpd_consent', 'lgpd_consent_at', 'facial_recognition_consent', 'facial_recognition_consent_at',
    'image_rights_consent', 'terms_accepted',
    'updated_at'
  ];
begin
  if current_user <> 'authenticated' or auth.uid() is not distinct from old.owner_id then
    return new;
  end if;
  if (to_jsonb(new) - allowed) is distinct from (to_jsonb(old) - allowed) then
    raise exception 'Este dado só pode ser alterado pela academia.' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_dojo_students_student_guard on public.dojo_students;
create trigger trg_dojo_students_student_guard
  before update on public.dojo_students
  for each row execute function public.dojo_students_student_column_guard();

-- ---------------------------------------------------------------- academy_competition_athletes
create or replace function public.academy_competition_athletes_student_guard()
returns trigger
language plpgsql
set search_path to 'public'
as $$
declare
  allowed text[] := array['status', 'category', 'weight_class', 'updated_at'];
begin
  if current_user <> 'authenticated' or auth.uid() is not distinct from new.owner_id then
    return new;
  end if;
  if new.status not in ('interested', 'confirmed', 'cancelled') then
    raise exception 'Este status só pode ser definido pela academia.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    -- O que é da academia começa vazio quando o próprio aluno demonstra interesse.
    new.notes := null;
    new.paid := false;
    new.amount_paid := null;
    new.payment_method := null;
    new.registration_number := null;
    new.teacher_id := null;
    new.weight_kg := null;
    new.belt_id := null;
    new.belt_name := null;
    new.age_group := null;
    new.documents := '[]'::jsonb;
    return new;
  end if;
  if old.status in ('registered', 'weigh_in', 'competing', 'finished') then
    raise exception 'Sua inscrição já está com a academia. Para mudar, fale com o professor.' using errcode = '42501';
  end if;
  if (to_jsonb(new) - allowed) is distinct from (to_jsonb(old) - allowed) then
    raise exception 'Este dado só pode ser alterado pela academia.' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_aca_athletes_student_guard on public.academy_competition_athletes;
create trigger trg_aca_athletes_student_guard
  before insert or update on public.academy_competition_athletes
  for each row execute function public.academy_competition_athletes_student_guard();

-- ---------------------------------------------------------------- dojo_student_notifications
create or replace function public.dojo_student_notifications_student_guard()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if current_user <> 'authenticated' or auth.uid() is not distinct from old.owner_id then
    return new;
  end if;
  if (to_jsonb(new) - 'read_at') is distinct from (to_jsonb(old) - 'read_at') then
    raise exception 'O aluno só pode marcar a notificação como lida.' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_dojo_student_notifications_student_guard on public.dojo_student_notifications;
create trigger trg_dojo_student_notifications_student_guard
  before update on public.dojo_student_notifications
  for each row execute function public.dojo_student_notifications_student_guard();

-- ---------------------------------------------------------------- dojo_videos
-- O aluno lê só vídeo publicado, não arquivado e já liberado (as regras de acesso por
-- turma/faixa/plano continuam no servidor, em getMyVideos).
drop policy if exists "Student reads owner videos" on public.dojo_videos;
create policy "Student reads owner videos" on public.dojo_videos
  for select to authenticated
  using (
    owner_id = public.get_my_student_owner_id()
    and status = 'published'
    and archived_at is null
    and (scheduled_at is null or scheduled_at <= now())
    and (published_at is null or published_at <= now())
  );

-- ---------------------------------------------------------------- dojo_announcements
-- Aviso direcionado (turma, faixa, unidade, status, aluno) só para quem é público dele.
drop policy if exists "ann_student_read_published" on public.dojo_announcements;
create policy "ann_student_read_published" on public.dojo_announcements
  for select to authenticated
  using (
    owner_id = public.get_my_student_owner_id()
    and status = 'published'
    and publish_at <= now()
    and (expires_at is null or expires_at > now())
    and public.dojo_announcement_visible_to_student(id, public.get_my_student_id())
  );
