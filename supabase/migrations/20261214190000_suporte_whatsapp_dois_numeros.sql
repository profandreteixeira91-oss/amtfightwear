-- WhatsApp do Control Center com dois números (função support-inbox): o do suporte (instância amt-suporte, onde caem
-- os anúncios, o chat do site e os clientes) e o da prospecção do Dojo Manager feita pelo AMT Social (instância
-- amtdojomanager). Cada conversa guarda o número (instance) e o mesmo contato pode ter uma conversa em cada um.
-- last_inbound_at (última mensagem do contato) separa na prospecção quem respondeu de quem só recebeu.

alter table public.support_wa_chats
  add column if not exists instance text not null default 'amt-suporte',
  add column if not exists last_inbound_at timestamptz;

alter table public.support_wa_chats drop constraint if exists support_wa_chats_remote_jid_key;
alter table public.support_wa_chats drop constraint if exists support_wa_chats_instance_remote_jid_key;
alter table public.support_wa_chats add constraint support_wa_chats_instance_remote_jid_key unique (instance, remote_jid);

create index if not exists support_wa_chats_instance_last_idx on public.support_wa_chats (instance, last_message_at desc);

update public.support_wa_chats c
set last_inbound_at = m.at
from (select chat_id, max(sent_at) as at from public.support_wa_messages where not from_me group by chat_id) m
where m.chat_id = c.id and c.last_inbound_at is distinct from m.at;

-- Mensagem recebida também marca last_inbound_at (inclusive histórico importado, mais antigo que a última mensagem).
create or replace function public.support_wa_messages_touch_chat()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not new.from_me and not new.hidden then
    update public.support_wa_chats c
    set last_inbound_at = greatest(coalesce(c.last_inbound_at, new.sent_at), new.sent_at)
    where c.id = new.chat_id;
  end if;
  if new.hidden or new.source in ('auto', 'relay') then
    return null;
  end if;
  update public.support_wa_chats c set
    last_message_at = new.sent_at,
    last_message_preview = left(coalesce(new.body, case new.type
      when 'image' then '📷 Foto' when 'audio' then '🎤 Áudio' when 'video' then '🎬 Vídeo'
      when 'document' then '📄 ' || coalesce(new.media_name, 'Documento') when 'sticker' then 'Figurinha'
      else 'Mensagem' end), 160),
    last_message_from_me = new.from_me,
    -- Resposta do suporte zera as não lidas (a do assistente virtual não); mensagem recebida soma uma e tira do arquivo.
    unread_count = case when new.from_me and new.source <> 'bot' then 0 when new.from_me then c.unread_count else c.unread_count + 1 end,
    archived = case when new.from_me then c.archived else false end
  where c.id = new.chat_id and (c.last_message_at is null or c.last_message_at <= new.sent_at);
  return null;
end $function$;
