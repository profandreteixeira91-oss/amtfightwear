import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireStoreOwner } from "@/lib/auth/owner-middleware";

/**
 * Caixa de entrada do WhatsApp no admin (só o dono da loja). As conversas vêm do
 * webhook da Evolution; o envio usa a mesma API dos avisos de pedido.
 */

const db = async () => (await import("@/integrations/supabase/client.server")).supabaseAdmin;
const siteUrl = () => (process.env.SITE_URL || "https://amtfightwear.com.br").replace(/\/+$/, "");

export type WaChat = {
  id: string;
  remote_jid: string;
  phone_normalized: string | null;
  name: string | null;
  customer_id: string | null;
  last_message_at: string | null;
  last_message_preview: string | null;
  last_message_from_me: boolean | null;
  unread_count: number;
  tags: string[];
  archived: boolean;
  follow_up_at: string | null;
  follow_up_note: string | null;
  customer: { id: string; full_name: string; company: string | null; phone: string | null } | null;
};

export type WaMessage = {
  id: string;
  message_id: string;
  from_me: boolean;
  type: string;
  body: string | null;
  media_mime: string | null;
  media_name: string | null;
  quoted_body: string | null;
  status: string | null;
  sent_at: string;
};

const CHAT_COLUMNS =
  "id, remote_jid, phone_normalized, name, customer_id, last_message_at, last_message_preview, last_message_from_me, unread_count, tags, archived, follow_up_at, follow_up_note, customers(id, full_name, company, phone)";

type ChatRow = Omit<WaChat, "customer"> & { customers: WaChat["customer"] | WaChat["customer"][] };
const toChat = ({ customers, ...c }: ChatRow): WaChat => ({
  ...c,
  customer: Array.isArray(customers) ? (customers[0] ?? null) : customers,
});

async function chatById(id: string): Promise<WaChat> {
  const sb = await db();
  const { data, error } = await sb.from("whatsapp_chats").select(CHAT_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Conversa não encontrada.");
  return toChat(data as unknown as ChatRow);
}

/* ------------------------------- Situação ------------------------------- */

/** Conexão do número, webhook ativo e quantas conversas já estão no admin. */
export const adminWaInboxStatus = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async () => {
    const evo = await import("@/lib/whatsapp/evolution.server");
    const sb = await db();
    const expected = `${siteUrl()}/api/public/hooks/whatsapp`;
    const { count } = await sb.from("whatsapp_chats").select("id", { count: "exact", head: true });
    if (!evo.evolutionConfig()) return { configured: false, connected: false, webhookActive: false, chats: count ?? 0, error: null as string | null };
    try {
      const [state, hook] = await Promise.all([evo.evolutionConnectionState(), evo.evolutionFindWebhook()]);
      return {
        configured: true,
        connected: state === "open",
        webhookActive: !!hook?.enabled && hook.url === expected,
        chats: count ?? 0,
        error: null as string | null,
      };
    } catch (err) {
      return { configured: true, connected: false, webhookActive: false, chats: count ?? 0, error: err instanceof Error ? err.message : String(err) };
    }
  });

/** Liga o webhook da instância da loja para este site (mensagens chegam no admin). */
export const adminWaActivateInbox = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .handler(async () => {
    const { evolutionSetWebhook } = await import("@/lib/whatsapp/evolution.server");
    const { webhookToken } = await import("@/lib/whatsapp/inbox.server");
    const token = await webhookToken();
    if (!token) throw new Error("WhatsApp não configurado (EVOLUTION_API_KEY).");
    await evolutionSetWebhook(`${siteUrl()}/api/public/hooks/whatsapp`, { "x-amt-token": token });
    return { ok: true };
  });

const IMPORT_DAYS = 90;
const IMPORT_MESSAGES = 40;
const IMPORT_BATCH = 8;

/**
 * Importa o histórico guardado na Evolution (conversas dos últimos 90 dias, até 40
 * mensagens cada), em lotes: o painel chama de novo com `cursor` até `done`.
 */
export const adminWaImportHistory = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ cursor: z.number().int().min(0).default(0) }).parse(i ?? {}))
  .handler(async ({ data }) => {
    const evo = await import("@/lib/whatsapp/evolution.server");
    const inbox = await import("@/lib/whatsapp/inbox.server");
    const sb = await db();
    const since = new Date(Date.now() - IMPORT_DAYS * 86400000).toISOString();
    const chats = (await evo.evolutionFindChats())
      .filter((c) => c.remoteJid && !inbox.isIgnoredJid(c.remoteJid) && (c.updatedAt ?? "") >= since)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const slice = chats.slice(data.cursor, data.cursor + IMPORT_BATCH);
    let messages = 0;
    for (const c of slice) {
      const parsed = (await evo.evolutionFindMessages(c.remoteJid, IMPORT_MESSAGES))
        .map((r) => inbox.parseEvolutionMessage(r))
        .filter((p): p is NonNullable<typeof p> => !!p);
      const name = parsed.find((p) => p.push_name)?.push_name ?? (c.pushName && c.pushName !== "Você" ? c.pushName : null);
      const chatId = await inbox.upsertChat(c.remoteJid, { phone: parsed.find((p) => p.phone)?.phone ?? null, name });
      messages += await inbox.insertMessages(chatId, parsed);
      // Importar não é "mensagem nova": as não lidas seguem o que o WhatsApp mostra.
      await sb.from("whatsapp_chats").update({ unread_count: Math.max(0, Number(c.unreadCount ?? 0)) }).eq("id", chatId);
    }
    const next = data.cursor + slice.length;
    return { total: chats.length, next, done: next >= chats.length, messages };
  });

/* ------------------------------- Conversas ------------------------------- */

export const adminWaListChats = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z
      .object({ filter: z.enum(["todas", "nao_lidas", "clientes", "sem_cliente", "retorno", "arquivadas"]).default("todas") })
      .parse(i ?? {}),
  )
  .handler(async ({ data }) => {
    const sb = await db();
    let q = sb.from("whatsapp_chats").select(CHAT_COLUMNS).order("last_message_at", { ascending: false, nullsFirst: false }).limit(400);
    q = data.filter === "arquivadas" ? q.eq("archived", true) : q.eq("archived", false);
    if (data.filter === "nao_lidas") q = q.gt("unread_count", 0);
    if (data.filter === "clientes") q = q.not("customer_id", "is", null);
    if (data.filter === "sem_cliente") q = q.is("customer_id", null);
    if (data.filter === "retorno") q = q.not("follow_up_at", "is", null);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return (rows ?? []).map((r) => toChat(r as unknown as ChatRow));
  });

export const adminWaGetChat = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data }) => {
    const sb = await db();
    const chat = await chatById(data.id);
    const { data: msgs, error } = await sb
      .from("whatsapp_messages")
      .select("id, message_id, from_me, type, body, media_mime, media_name, quoted_body, status, sent_at")
      .eq("chat_id", data.id)
      .eq("hidden", false) // cópias internas do chat do site
      .order("sent_at", { ascending: false })
      .limit(150);
    if (error) throw new Error(error.message);
    return { chat, messages: ((msgs ?? []) as WaMessage[]).reverse() };
  });

/** O mesmo celular com e sem o nono dígito (o WhatsApp de contas antigas grava sem ele). */
function phoneVariants(phone: string): string[] {
  const out = [phone];
  if (phone.startsWith("55") && phone.length === 13 && phone[4] === "9") out.push(phone.slice(0, 4) + phone.slice(5));
  if (phone.startsWith("55") && phone.length === 12 && /[6-9]/.test(phone[4])) out.push(`${phone.slice(0, 4)}9${phone.slice(4)}`);
  return out;
}

/**
 * Conversa da caixa de entrada para um telefone (ex.: cliente de um pedido). Usa a que já existe,
 * pelo telefone ou pelo cliente com esse telefone; senão confere o número no WhatsApp e cria a conversa
 * vazia. `chatId: null` quando o WhatsApp da loja não está ligado ou o número não tem WhatsApp:
 * aí a tela cai no link wa.me.
 */
export const adminWaChatForPhone = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z.object({ phone: z.string().trim().min(8).max(40), name: z.string().trim().max(160).optional() }).parse(i),
  )
  .handler(async ({ data }): Promise<{ chatId: string | null; reason?: string }> => {
    const { normalizeWhatsAppNumber, evolutionConfig, evolutionCheckNumber } = await import(
      "@/lib/whatsapp/evolution.server"
    );
    const phone = normalizeWhatsAppNumber(data.phone);
    if (!phone) return { chatId: null, reason: "Telefone inválido." };
    const variants = phoneVariants(phone);
    const sb = await db();

    const pick = async (column: "phone_normalized" | "customer_id", values: string[]) => {
      if (!values.length) return null;
      const { data: rows, error } = await sb
        .from("whatsapp_chats")
        .select("id")
        .in(column, values)
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .limit(1);
      if (error) throw new Error(error.message);
      return rows?.[0]?.id ?? null;
    };

    const byPhone = await pick("phone_normalized", variants);
    if (byPhone) return { chatId: byPhone };
    // Conversas @lid não têm telefone, mas podem estar ligadas ao cliente.
    const { data: customers } = await sb.from("customers").select("id").in("phone_normalized", variants);
    const byCustomer = await pick("customer_id", (customers ?? []).map((c) => c.id));
    if (byCustomer) return { chatId: byCustomer };

    if (!evolutionConfig()) return { chatId: null, reason: "O WhatsApp da loja não está ligado ao admin." };
    let jid: string | null;
    try {
      jid = await evolutionCheckNumber(phone);
    } catch (err) {
      console.error("[whatsapp] não conferiu o número", err);
      return { chatId: null, reason: "Não deu para conferir o número no WhatsApp agora." };
    }
    if (!jid) return { chatId: null, reason: "Este número não tem WhatsApp." };
    const { upsertChat } = await import("@/lib/whatsapp/inbox.server");
    const chatId = await upsertChat(jid, { phone, name: data.name || null });
    return { chatId };
  });

/** Zera as não lidas e marca como lidas no WhatsApp do cliente. */
export const adminWaMarkRead = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data }) => {
    const sb = await db();
    const chat = await chatById(data.id);
    if (!chat.unread_count) return { ok: true };
    await sb.from("whatsapp_chats").update({ unread_count: 0 }).eq("id", chat.id);
    const { data: unread } = await sb
      .from("whatsapp_messages")
      .select("message_id")
      .eq("chat_id", chat.id)
      .eq("from_me", false)
      .eq("source", "whatsapp") // mensagens digitadas no chat do site não existem no WhatsApp
      .order("sent_at", { ascending: false })
      .limit(Math.min(chat.unread_count, 20));
    try {
      const { evolutionMarkRead } = await import("@/lib/whatsapp/evolution.server");
      await evolutionMarkRead(chat.remote_jid, (unread ?? []).map((m) => m.message_id));
    } catch (err) {
      console.error("[whatsapp] não marcou como lida no WhatsApp", err);
    }
    return { ok: true };
  });

export const adminWaSendText = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid(), text: z.string().trim().min(1).max(4000) }).parse(i))
  .handler(async ({ data }) => {
    const chat = await chatById(data.id);
    const { sendWhatsAppText } = await import("@/lib/whatsapp/evolution.server");
    const r = await sendWhatsAppText(chat.remote_jid, data.text, 600);
    if (!r.ok) throw new Error(r.error);
    return { ok: true };
  });

const MAX_MEDIA_BYTES = 12 * 1024 * 1024;

export const adminWaSendMedia = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        base64: z.string().min(10),
        mimetype: z.string().max(120),
        fileName: z.string().trim().min(1).max(200),
        caption: z.string().max(1000).optional(),
      })
      .parse(i),
  )
  .handler(async ({ data }) => {
    if ((data.base64.length * 3) / 4 > MAX_MEDIA_BYTES) throw new Error("Arquivo maior que 12 MB.");
    const chat = await chatById(data.id);
    const { sendWhatsAppMedia } = await import("@/lib/whatsapp/evolution.server");
    const mediatype = data.mimetype.startsWith("image/") ? "image" : data.mimetype.startsWith("video/") ? "video" : "document";
    const r = await sendWhatsAppMedia(chat.remote_jid, {
      mediatype,
      mimetype: data.mimetype,
      fileName: data.fileName,
      base64: data.base64,
      caption: data.caption,
    });
    if (!r.ok) throw new Error(r.error);
    return { ok: true };
  });

/** Produtos ativos do catálogo para o botão "Produto" da conversa. */
export const adminWaCatalog = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async () => {
    const { data, error } = await (await db())
      .from("products")
      .select("id, name, slug, price, image_url")
      .eq("status", "active")
      .order("name")
      .limit(1000);
    if (error) throw new Error(error.message);
    return (data ?? []) as Array<{ id: string; name: string; slug: string; price: number; image_url: string | null }>;
  });

/**
 * Manda um produto do catálogo na conversa: foto + nome, preço e link da loja (o preço é o do cadastro, nunca digitado).
 * Com `sizeGuide`, inclui o link do guia de medidas. Sem foto (ou se ela não baixar), vai só o texto.
 */
export const adminWaSendProduct = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z.object({ id: z.string().uuid(), productId: z.string().uuid(), sizeGuide: z.boolean().optional() }).parse(i),
  )
  .handler(async ({ data }) => {
    const chat = await chatById(data.id);
    const { data: p, error } = await (await db())
      .from("products")
      .select("name, slug, price, image_url, status")
      .eq("id", data.productId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!p || p.status !== "active") throw new Error("Produto não encontrado ou inativo.");
    const price = Number(p.price ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const lines = [`*${p.name}*`, price, `${siteUrl()}/loja/produto/${p.slug}`];
    if (data.sizeGuide) lines.push("", `Guia de medidas: ${siteUrl()}/loja/guia-kimono`);
    const caption = lines.join("\n");
    const { sendWhatsAppMedia, sendWhatsAppText } = await import("@/lib/whatsapp/evolution.server");
    if (p.image_url) {
      let base64: string | null = null;
      let mimetype = "";
      try {
        const img = await fetch(p.image_url, { signal: AbortSignal.timeout(15000) });
        mimetype = (img.headers.get("content-type") ?? "").split(";")[0].trim();
        const buf = img.ok && mimetype.startsWith("image/") ? new Uint8Array(await img.arrayBuffer()) : null;
        if (buf && buf.byteLength <= MAX_MEDIA_BYTES) {
          let bin = "";
          for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
          base64 = btoa(bin);
        }
      } catch (err) {
        console.error("[whatsapp] foto do produto não baixou; vai só o texto", err);
      }
      if (base64) {
        const r = await sendWhatsAppMedia(chat.remote_jid, {
          mediatype: "image",
          mimetype,
          fileName: `${p.slug}.${mimetype.split("/")[1] || "jpg"}`,
          base64,
          caption,
        });
        if (!r.ok) throw new Error(r.error);
        return { ok: true, withImage: true };
      }
    }
    const r = await sendWhatsAppText(chat.remote_jid, caption, 600);
    if (!r.ok) throw new Error(r.error);
    return { ok: true, withImage: false };
  });

/** Foto/áudio/documento de uma mensagem, para exibir no admin. */
export const adminWaMedia = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ message_id: z.string().min(4).max(200) }).parse(i))
  .handler(async ({ data }) => {
    const { evolutionMediaBase64 } = await import("@/lib/whatsapp/evolution.server");
    const m = await evolutionMediaBase64(data.message_id);
    return { dataUrl: `data:${m.mimetype ?? "application/octet-stream"};base64,${m.base64}`, fileName: m.fileName };
  });

export const adminWaUpdateChat = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
        archived: z.boolean().optional(),
        follow_up_at: z.string().max(10).nullable().optional(),
        follow_up_note: z.string().max(300).nullable().optional(),
        customer_id: z.string().uuid().nullable().optional(),
      })
      .parse(i),
  )
  .handler(async ({ data }) => {
    const sb = await db();
    const { id, ...patch } = data;
    const update: typeof patch & { phone_normalized?: string } = Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined),
    );
    if (update.follow_up_at === "") update.follow_up_at = null;
    // Vincular a um cliente com telefone também ensina o telefone desta conversa.
    if (patch.customer_id) {
      const { data: c } = await sb.from("customers").select("phone_normalized").eq("id", patch.customer_id).maybeSingle();
      const chat = await chatById(id);
      if (c?.phone_normalized && !chat.phone_normalized) update.phone_normalized = c.phone_normalized;
    }
    const { error } = await sb.from("whatsapp_chats").update(update).eq("id", id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** Cadastra o contato da conversa como cliente e já vincula. */
export const adminWaCreateCustomer = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        full_name: z.string().trim().min(1).max(160),
        company: z.string().trim().max(160).optional(),
        phone: z.string().trim().max(40).optional(),
      })
      .parse(i),
  )
  .handler(async ({ data }) => {
    const sb = await db();
    const chat = await chatById(data.id);
    const phone = data.phone || chat.phone_normalized || null;
    const { data: row, error } = await sb
      .from("customers")
      .insert({ full_name: data.full_name, company: data.company || null, phone, origin: "whatsapp", segment: "lead" })
      .select("id")
      .single();
    if (error) {
      if (error.code === "23505") throw new Error("Já existe um cliente com este telefone. Use \"Vincular cliente\".");
      throw new Error(error.message);
    }
    await sb.from("whatsapp_chats").update({ customer_id: row.id }).eq("id", chat.id);
    return { id: row.id };
  });

/* ---------------------------- Respostas rápidas ---------------------------- */

export type QuickReply = { id: string; title: string; body: string };
const QUICK_KEY = "whatsapp_quick_replies";
const DEFAULT_QUICK: QuickReply[] = [
  { id: "saudacao", title: "Saudação", body: "Olá, {nome}! Aqui é da AMT Fight Wear. Como posso te ajudar?" },
  { id: "orcamento", title: "Pedir dados do orçamento", body: "Para eu montar seu orçamento, me diga: modelo, cor, tamanhos e quantidade de cada um." },
  { id: "prazo", title: "Prazo de produção", body: "Nosso prazo de produção é de até 10 dias úteis após a confirmação do pagamento, mais o frete." },
  { id: "andamento", title: "Andamento do pedido", body: "{nome}, seu pedido está em produção. Assim que for despachado te envio o código de rastreio por aqui." },
];

export const adminWaQuickReplies = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async (): Promise<QuickReply[]> => {
    const sb = await db();
    const { data } = await sb.from("app_settings").select("value").eq("key", QUICK_KEY).maybeSingle();
    const list = z.array(z.object({ id: z.string(), title: z.string(), body: z.string() })).safeParse(data?.value);
    return list.success && list.data.length ? list.data : DEFAULT_QUICK;
  });

export const adminWaSaveQuickReplies = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z
      .array(z.object({ id: z.string().min(1).max(40), title: z.string().trim().min(1).max(60), body: z.string().trim().min(1).max(1000) }))
      .max(40)
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const sb = await db();
    const { error } = await sb
      .from("app_settings")
      .upsert({ key: QUICK_KEY, value: data as never, updated_by: context.userId }, { onConflict: "key" });
    if (error) throw new Error(error.message);
    return { ok: true };
  });
