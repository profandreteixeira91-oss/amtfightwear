import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { Check, Loader2, Search, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { adminWaListChats, type WaChat } from "@/lib/whatsapp/inbox.functions";
import { cn } from "@/lib/utils";

/** Quem é o cliente (para sugerir a conversa certa). */
export type ChatCustomer = {
  name?: string | null;
  company?: string | null;
  phone?: string | null;
};

const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");
const fold = (v: string | null | undefined) =>
  (v ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
const STOP = new Set(["the", "dos", "das", "de", "da", "do", "e"]);

export function prettyPhone(d: string): string {
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d);
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : `+${d}`;
}

export function chatTitle(c: WaChat): string {
  return (
    c.customer?.full_name ||
    c.name ||
    (c.phone_normalized ? prettyPhone(c.phone_normalized) : "Contato")
  );
}

function chatSubtitle(c: WaChat): string {
  return [c.customer?.company, c.phone_normalized ? prettyPhone(c.phone_normalized) : null]
    .filter(Boolean)
    .join(" · ");
}

function ago(iso: string | null): string {
  if (!iso) return "";
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (d <= 0) return "hoje";
  if (d === 1) return "ontem";
  if (d < 30) return `há ${d} dias`;
  return new Date(iso).toLocaleDateString("pt-BR");
}

/** Conversa que parece ser deste cliente: mesmo telefone ou nome/empresa parecidos. */
function matchScore(c: WaChat, who: ChatCustomer): number {
  const phone = digits(who.phone);
  if (phone.length >= 8 && digits(c.phone_normalized).endsWith(phone.slice(-8))) return 100;
  const hay = fold([c.name, c.customer?.full_name, c.customer?.company].filter(Boolean).join(" "));
  if (!hay) return 0;
  let best = 0;
  for (const name of [who.company, who.name]) {
    const words = fold(name)
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP.has(w));
    if (!words.length) continue;
    const hits = words.filter((w) => hay.includes(w)).length;
    best = Math.max(best, Math.round((hits / words.length) * 80));
  }
  return best;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).replace(/^data:[^,]*,/, ""));
    fr.onerror = () => reject(fr.error ?? new Error("Falha ao ler o arquivo"));
    fr.readAsDataURL(blob);
  });
}

/**
 * Lista as conversas do WhatsApp da loja, com as do cliente sugeridas primeiro.
 * Uma única sugestão forte já vem escolhida.
 */
export function WhatsAppChatPicker({
  open,
  customer,
  onSelect,
}: {
  open: boolean;
  customer: ChatCustomer;
  onSelect: (chat: WaChat | null) => void;
}) {
  const chatsFn = useServerFn(adminWaListChats);
  const chats = useQuery({
    queryKey: ["store", "wa-chats-for-quote"],
    queryFn: () => chatsFn({ data: { filter: "todas" } }),
    enabled: open,
    staleTime: 30_000,
  });
  const [search, setSearch] = useState("");
  const [chatId, setChatId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setChatId(null);
  }, [open, customer.name, customer.company, customer.phone]);

  const ranked = useMemo(() => {
    const strong = (n: number) => (n >= 50 ? n : 0);
    return (chats.data ?? [])
      .map((chat) => ({ chat, score: matchScore(chat, customer) }))
      .sort((a, b) => strong(b.score) - strong(a.score));
  }, [chats.data, customer]);

  const visible = useMemo(() => {
    const q = fold(search);
    const qd = digits(search);
    const list = !q
      ? ranked
      : ranked.filter(({ chat }) => {
          const hay = fold(
            [chat.name, chat.customer?.full_name, chat.customer?.company].filter(Boolean).join(" "),
          );
          return hay.includes(q) || (qd.length >= 3 && digits(chat.phone_normalized).includes(qd));
        });
    return list.slice(0, 40);
  }, [ranked, search]);

  useEffect(() => {
    if (chatId || !ranked.length) return;
    const strong = ranked.filter((r) => r.score >= 80);
    if (strong.length === 1) setChatId(strong[0].chat.id);
  }, [ranked, chatId]);

  const selected = (chats.data ?? []).find((c) => c.id === chatId) ?? null;
  useEffect(() => {
    onSelect(selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- avisa só quando a escolha muda
  }, [selected?.id]);

  return (
    <div>
      <Label htmlFor="wa-chat-search" className="text-[10px] uppercase text-muted-foreground">
        Conversa do cliente no WhatsApp
      </Label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="wa-chat-search"
          placeholder="Buscar por nome, empresa ou número…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-10 pl-9"
          autoComplete="off"
        />
      </div>
      <div
        role="listbox"
        aria-label="Conversas do WhatsApp"
        className="mt-2 max-h-56 overflow-y-auto rounded-xl border"
      >
        {chats.isLoading ? (
          <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Carregando conversas…
          </div>
        ) : chats.error ? (
          <div className="p-3 text-xs text-destructive">
            Não foi possível carregar as conversas.
          </div>
        ) : visible.length === 0 ? (
          <div className="p-3 text-xs text-muted-foreground">
            {search
              ? "Nenhuma conversa encontrada. O cliente precisa ter falado com a loja no WhatsApp."
              : "Nenhuma conversa no WhatsApp da loja ainda."}
          </div>
        ) : (
          visible.map(({ chat, score }) => {
            const active = chat.id === chatId;
            return (
              <button
                key={chat.id}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => setChatId(active ? null : chat.id)}
                className={cn(
                  "flex w-full items-center gap-3 border-b px-3 py-2 text-left transition-colors last:border-0",
                  active ? "bg-[#25D366]/10" : "hover:bg-muted/60",
                )}
              >
                <span
                  className={cn(
                    "grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-semibold",
                    active ? "bg-[#25D366] text-white" : "bg-muted text-muted-foreground",
                  )}
                >
                  {active ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    chatTitle(chat).slice(0, 1).toUpperCase()
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{chatTitle(chat)}</span>
                    {score >= 50 && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                        <Sparkles className="h-2.5 w-2.5" /> Sugerido
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {chatSubtitle(chat) || chat.last_message_preview || "—"}
                  </span>
                </span>
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {ago(chat.last_message_at)}
                </span>
              </button>
            );
          })
        )}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {selected ? (
          <>
            Vai para <strong>{chatTitle(selected)}</strong>
            {selected.phone_normalized ? ` (${prettyPhone(selected.phone_normalized)})` : ""}
          </>
        ) : (
          "Escolha a conversa de quem já falou com a loja."
        )}
      </p>
    </div>
  );
}
