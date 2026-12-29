// Pagamento da loja AMT Fight Wear: o checkout da AMT Pagamentos (pacote @amtsistemas/checkout) com o tema da loja.
// Pix, cartão (parcelas e juros das regras do admin) e boleto. `c` é a cobrança do núcleo: a página pede um token novo
// a cada visita (o link do orçamento enviado pelo WhatsApp não expira enquanto a cobrança estiver em aberto). Quem
// marca o pedido ou o orçamento como pago é o aviso assinado do núcleo (/api/public/loja/amtpag), nunca esta página.
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { z } from "zod";
import { ChevronLeft, Loader2 } from "lucide-react";
import { Checkout, type Tema } from "@amtsistemas/checkout/react";
import "@amtsistemas/checkout/estilo.css";
import amtLogo from "@/assets/amt-logo.jpg";
import { getStorePayToken } from "@/lib/store/amtpag.functions";

export const Route = createFileRoute("/loja/pagar")({
  validateSearch: z.object({ c: z.string().max(60).optional() }),
  head: () => ({
    meta: [
      { title: "Pagamento — AMT Fight Wear" },
      { name: "robots", content: "noindex" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: Pagar,
});

// Vermelho da marca (--primary da loja) sobre o fundo claro da vitrine.
const TEMA: Tema = {
  modo: "claro",
  primaria: "#dd0011",
  sobrePrimaria: "#ffffff",
  destaque: "#dd0011",
  fundo: "#f5f5f5",
  superficie: "#ffffff",
  texto: "#111111",
  textoSuave: "#5c5c5c",
  borda: "#e5e5e5",
  raio: "12px",
};

function Pagar() {
  const { c } = Route.useSearch();
  const navigate = useNavigate();
  const getToken = useServerFn(getStorePayToken);
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "ready"; token: string; orderId: string | null }
    | { kind: "error"; message: string }
  >({ kind: "loading" });

  useEffect(() => {
    if (!c) {
      setState({ kind: "error", message: "Link de pagamento incompleto." });
      return;
    }
    let alive = true;
    getToken({ data: { c } })
      .then((r) => alive && setState({ kind: "ready", token: r.token, orderId: r.orderId }))
      .catch(
        (e: unknown) =>
          alive &&
          setState({
            kind: "error",
            message: e instanceof Error ? e.message : "Não foi possível abrir este pagamento.",
          }),
      );
    return () => {
      alive = false;
    };
  }, [c, getToken]);

  const orderId = state.kind === "ready" ? state.orderId : null;
  // Selo de divulgação da AMT Sistemas: a UTM é contada no site dela, em /admin › Visitas.
  const selo = (
    <a
      href="https://amtsistemas.com.br/?utm_source=fightwear-pagamento&utm_medium=selo&utm_campaign=feito-pela-amt"
      target="_blank"
      rel="noopener"
      title="AMT Sistemas: sites, sistemas e automações sob medida"
      className="text-xs text-neutral-400 transition-colors hover:text-neutral-700"
    >
      Desenvolvido pela <span className="font-semibold">AMT Sistemas</span>
    </a>
  );

  // Pronto: o checkout ocupa a tela inteira (no computador: resumo à esquerda, pagamento à direita).
  if (state.kind === "ready") {
    return (
      <Checkout
        token={state.token}
        // Só para testar com o núcleo local (modo simulado); sem ela, o núcleo de produção.
        base={import.meta.env.VITE_AMTPAG_URL || undefined}
        tema={TEMA}
        marca={{ nome: "AMT Fight Wear", logo: amtLogo }}
        buscarCep
        voltar={
          orderId
            ? {
                texto: "Meu pedido",
                href: `/loja/pedido/${orderId}`,
                aoClicar: () => void navigate({ to: "/loja/pedido/$id", params: { id: orderId } }),
              }
            : { texto: "Loja", href: "/", aoClicar: () => void navigate({ to: "/" }) }
        }
        rodape={selo}
        aoConcluir={() => {
          if (orderId) {
            setTimeout(() => navigate({ to: "/loja/pedido/$id", params: { id: orderId } }), 2500);
          }
        }}
      />
    );
  }

  return (
    <div className="flex min-h-dvh flex-col bg-[#f5f5f5] text-[#111111]">
      <header className="flex items-center justify-between gap-3 px-4 py-4 sm:px-8">
        <Link
          to="/"
          className="inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-900"
        >
          <ChevronLeft className="h-4 w-4" /> Loja
        </Link>
      </header>
      <main className="flex flex-1 justify-center px-4 pb-6 sm:px-8">
        <div className="w-full max-w-md">
          {state.kind === "loading" && (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-neutral-200 bg-white p-8 text-sm text-neutral-600">
              <Loader2 className="h-4 w-4 animate-spin" /> Abrindo o pagamento…
            </div>
          )}
          {state.kind === "error" && (
            <div className="rounded-2xl border border-neutral-200 bg-white p-6 text-sm text-neutral-700">
              {state.message}{" "}
              <Link to="/loja/conta/pedidos" className="font-medium text-neutral-900 underline">
                Ver meus pedidos
              </Link>
            </div>
          )}
        </div>
      </main>
      <footer className="flex justify-center pb-6">{selo}</footer>
    </div>
  );
}
