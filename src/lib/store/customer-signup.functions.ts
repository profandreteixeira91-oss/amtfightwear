import * as React from "react";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

/**
 * Cadastro de cliente da loja pelo servidor (22/12/2026).
 *
 * O cadastro público do Supabase Auth ("Allow new users to sign up") vai ser desligado: em 21/12/2026 um script
 * criou contas direto na API de login. A conta passa a nascer aqui, com a chave de administrador, depois do
 * Cloudflare Turnstile (TURNSTILE_SECRET_KEY no servidor; VITE_TURNSTILE_SITE_KEY no navegador). O link de
 * confirmação sai de generateLink (que não envia e-mail) e vai com o mesmo modelo do Send Email Hook.
 */

const SITE_NAME = process.env.EMAIL_SITE_NAME || "AMT Marketing";
const SITE_URL = process.env.SITE_URL || "https://amtfightwear.com.br";

const signupInput = z.object({
  fullName: z.string().trim().min(3).max(120),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(72),
  turnstileToken: z.string().max(4096).default(""),
  /** Caminho da loja para onde o link de confirmação volta (só /loja...). */
  redirectPath: z.string().max(300).optional(),
});

function clientIp(): string {
  const h = getRequest().headers;
  return (
    h.get("cf-connecting-ip") ??
    h.get("x-real-ip") ??
    h.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    ""
  );
}

function safeStorePath(raw: string | undefined): string {
  if (!raw || !/^\/(?!\/)/.test(raw)) return "/loja/conta";
  const path = raw.split("?")[0] ?? "";
  return path.startsWith("/loja") ? raw : "/loja/conta";
}

/** true = humano confirmado pela Cloudflare. Sem segredo configurado, recusa (o cadastro fica fechado). */
async function verifyTurnstile(token: string, ip: string): Promise<boolean> {
  const secret = (process.env.TURNSTILE_SECRET_KEY ?? "").trim();
  if (!secret) {
    console.error("[customer-signup] TURNSTILE_SECRET_KEY ausente: cadastro recusado.");
    return false;
  }
  if (!token) return false;
  const form = new URLSearchParams({ secret, response: token });
  if (ip) form.set("remoteip", ip);
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
    });
    const body = (await res.json()) as { success?: boolean };
    return body.success === true;
  } catch (err) {
    console.error("[customer-signup] Turnstile indisponível", err);
    return false;
  }
}

export const signUpStoreCustomer = createServerFn({ method: "POST" })
  .validator((i: unknown) => signupInput.parse(i))
  .handler(async ({ data }) => {
    if (!(await verifyTurnstile(data.turnstileToken, clientIp()))) {
      throw new Error(
        "Não conseguimos confirmar que você não é um robô. Recarregue a página e tente de novo.",
      );
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const redirectTo = new URL(safeStorePath(data.redirectPath), SITE_URL).toString();
    const { data: link, error } = await supabaseAdmin.auth.admin.generateLink({
      type: "signup",
      email: data.email,
      password: data.password,
      options: { data: { full_name: data.fullName }, redirectTo },
    });
    if (error || !link?.properties?.action_link) {
      const msg = error?.message ?? "";
      if (/already|registered|exists/i.test(msg)) {
        throw new Error("Este e-mail já tem conta. Use “Entrar” ou “Esqueci minha senha”.");
      }
      if (/password/i.test(msg))
        throw new Error("Senha fraca: use pelo menos 8 caracteres, com letras e números.");
      console.error("[customer-signup] generateLink", msg);
      throw new Error("Não foi possível criar a conta agora. Tente novamente em alguns minutos.");
    }

    // Conta da loja (src/lib/auth/account-systems.ts): o AMT Dojo Manager não aceita este login.
    const systems = (link.user.app_metadata as { systems?: unknown } | undefined)?.systems;
    if (!Array.isArray(systems) || !systems.includes("loja")) {
      const { error: markError } = await supabaseAdmin.auth.admin.updateUserById(link.user.id, {
        app_metadata: { ...link.user.app_metadata, systems: ["loja"] },
      });
      if (markError) console.error("[customer-signup] marca loja", markError.message);
    }

    const [{ render }, { SignupEmail }, { sendEmail }] = await Promise.all([
      import("@react-email/render"),
      import("@/lib/email-templates/signup"),
      import("@/lib/email/provider.server"),
    ]);
    const element = React.createElement(SignupEmail, {
      siteName: SITE_NAME,
      siteUrl: SITE_URL,
      recipient: data.email,
      confirmationUrl: link.properties.action_link,
    });
    await sendEmail({
      to: data.email,
      subject: "Confirm your email",
      html: await render(element),
      text: await render(element, { plainText: true }),
      tag: "auth-signup",
    });
    return { ok: true as const };
  });
