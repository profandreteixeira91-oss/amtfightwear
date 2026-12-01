import { RouteErrorFallback, type RouteErrorHome } from "@/components/common/RouteErrorFallback";

/** Para onde o botão de voltar leva, conforme a área do sistema em que o erro aconteceu. */
function storeHome(pathname: string): RouteErrorHome {
  if (pathname.startsWith("/admin") || pathname.startsWith("/ads"))
    return { href: "/admin", label: "Voltar ao painel" };
  if (pathname.startsWith("/loja")) return { href: "/loja", label: "Voltar à loja" };
  return { href: "/", label: "Ir para o início" };
}

type ErrorProps = { error: unknown; reset: () => void };

/** Erro na raiz: ocupa a tela toda. */
export function ScreenRouteError(props: ErrorProps) {
  return <RouteErrorFallback {...props} variant="screen" home={storeHome} />;
}

/** Erro numa página: aparece dentro do layout, com o menu lateral ainda disponível. */
export function PageRouteError(props: ErrorProps) {
  return <RouteErrorFallback {...props} variant="page" home={storeHome} />;
}
