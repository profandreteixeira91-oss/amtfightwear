/**
 * Versão publicada x versão desta aba.
 *
 * Cada publicação troca o nome dos arquivos das telas. Uma aba aberta antes dela ainda tem a versão anterior e,
 * no próximo clique do menu, pediria um arquivo que não existe mais (tela de erro e recarga). Aqui a aba
 * pergunta ao servidor qual versão está no ar (/api/public/version) e, se mudou, a próxima troca de página vira
 * um carregamento completo da página de destino, que já vem na versão nova.
 */

declare const __APP_BUILD_ID__: string;

/** Versão desta aba ("dev" fora do build de produção: aí nada é verificado). */
export const APP_BUILD_ID: string = typeof __APP_BUILD_ID__ === "string" ? __APP_BUILD_ID__ : "dev";

const ENDPOINT = "/api/public/version";
/** Antes de trocar de página, confere de novo se a última conferência tem mais que isto. */
const FRESH_MS = 60_000;
/** Tempo máximo que a troca de página espera pela conferência. */
const NAV_CHECK_TIMEOUT_MS = 800;
const BACKGROUND_EVERY_MS = 3 * 60_000;
/** Versão para a qual esta aba já recarregou: se ainda assim não bater, não insiste (evita recarregar a cada clique). */
const RELOADED_FOR_KEY = "amt:version-reloaded-for";

let published: string | null = null;
let checkedAt = 0;
let inflight: Promise<void> | null = null;

const enabled = () => typeof window !== "undefined" && APP_BUILD_ID !== "dev";

function checkPublishedVersion(timeoutMs = 5_000): Promise<void> {
  if (inflight) return inflight;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  inflight = fetch(ENDPOINT, { cache: "no-store", signal: controller.signal })
    .then((res) => (res.ok ? (res.json() as Promise<{ build?: unknown }>) : null))
    .then((body) => {
      if (body && typeof body.build === "string" && body.build) published = body.build;
      checkedAt = Date.now();
    })
    .catch(() => {
      /* sem rede ou lento: fica a última resposta */
    })
    .finally(() => {
      clearTimeout(timer);
      inflight = null;
    });
  return inflight;
}

function reloadedFor(): string | null {
  try {
    return sessionStorage.getItem(RELOADED_FOR_KEY);
  } catch {
    return null;
  }
}

function hasNewerVersion(): boolean {
  return !!published && published !== APP_BUILD_ID && reloadedFor() !== published;
}

let watching = false;
/** Confere a versão ao abrir, ao voltar para a aba e a cada poucos minutos. */
export function installVersionWatch() {
  if (watching || !enabled()) return;
  watching = true;
  void checkPublishedVersion();
  setInterval(() => {
    if (document.visibilityState === "visible") void checkPublishedVersion();
  }, BACKGROUND_EVERY_MS);
  const onReturn = () => {
    if (document.visibilityState === "visible" && Date.now() - checkedAt > FRESH_MS) void checkPublishedVersion();
  };
  document.addEventListener("visibilitychange", onReturn);
  window.addEventListener("focus", onReturn);
}

/**
 * Chamada antes de cada troca de página. Se já existe versão nova, abre o destino com carregamento completo e
 * devolve true (a navegação dentro do app não deve continuar).
 */
export async function openInNewVersionIfPublished(href: string): Promise<boolean> {
  if (!enabled()) return false;
  if (Date.now() - checkedAt > FRESH_MS) await checkPublishedVersion(NAV_CHECK_TIMEOUT_MS);
  if (!hasNewerVersion()) return false;
  try {
    sessionStorage.setItem(RELOADED_FOR_KEY, published!);
  } catch {
    /* sem sessionStorage: recarrega mesmo assim */
  }
  window.location.assign(href);
  return true;
}
