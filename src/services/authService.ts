import { supabase } from "@/integrations/supabase/client";

export const authService = {
  signInWithPassword: (email: string, password: string) =>
    supabase.auth.signInWithPassword({ email, password }),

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
