import { supabase } from "@/integrations/supabase/client";
import { belongsOnlyElsewhere, DOJO_ACCOUNT_MESSAGE } from "@/lib/auth/account-systems";

export const authService = {
  // Conta só do AMT Dojo Manager não entra na loja (src/lib/auth/account-systems.ts).
  signInWithPassword: async (email: string, password: string): Promise<{ error: Error | null }> => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return { error };
    if (belongsOnlyElsewhere(data.user?.app_metadata, "loja")) {
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
      return { error: new Error(DOJO_ACCOUNT_MESSAGE) };
    }
    return { error: null };
  },

  // Cadastro de cliente: pelo servidor (signUpStoreCustomer em src/lib/store/customer-signup.functions.ts).
  // O cadastro público do Supabase Auth fica desligado.

  // OAuth nativo do Supabase: redireciona para o Google e volta com a sessão na URL.
  signInWithGoogle: (redirectTo: string = window.location.origin) =>
    supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo } }),

  signOut: () => supabase.auth.signOut(),

  resetPassword: (email: string) =>
    supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password`,
    }),
};
