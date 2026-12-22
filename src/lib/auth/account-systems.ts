// Separação de contas entre a loja AMT Fight Wear e o AMT Dojo Manager (22/12/2026).
//
// Os dois sistemas usam o mesmo Supabase Auth. Cada login carrega em `app_metadata.systems` a que sistema pertence
// ("loja", "dojo" ou os dois, só para a equipe AMT). `app_metadata` só muda com a chave de administrador — o
// usuário não altera. A loja recusa conta só do Dojo (middleware do servidor, RLS das tabelas da loja e telas de
// login). Conta antiga sem a marca continua valendo (a migration 20261222180000 marcou todas as que existiam).

export type AccountSystem = "dojo" | "loja";

export function systemsOf(appMetadata: unknown): AccountSystem[] | null {
  const raw = (appMetadata as { systems?: unknown } | null | undefined)?.systems;
  return Array.isArray(raw)
    ? (raw.filter((s) => s === "dojo" || s === "loja") as AccountSystem[])
    : null;
}

/** Conta marcada só para o outro sistema (sem marca = conta antiga, aceita). */
export function belongsOnlyElsewhere(appMetadata: unknown, here: AccountSystem): boolean {
  const systems = systemsOf(appMetadata);
  return systems !== null && !systems.includes(here);
}

export const DOJO_ACCOUNT_MESSAGE =
  "Este e-mail é de uma conta do AMT Dojo Manager. As contas da loja são separadas: crie sua conta da loja com outro e-mail.";
