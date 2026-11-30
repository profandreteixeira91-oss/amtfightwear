#!/usr/bin/env node
/**
 * Instala/renova o certificado A1 da NF-e na Edge Function `nfe-sefaz`.
 *
 *   node scripts/nfe-certificado.mjs caminho/certificado.pfx [--novo-segredo]
 *
 * - Pede a senha do .pfx (sem mostrar na tela).
 * - Extrai certificado (com a cadeia) e chave privada (PKCS#8) com o openssl.
 * - Mostra titular, CNPJ e validade, e pede confirmação.
 * - Grava NFE_CERT_PEM e NFE_CERT_KEY_PEM nos segredos do Supabase (função nfe-sefaz).
 * - --novo-segredo: gera também o NFE_RELAY_SECRET (copie o valor para os
 *   segredos da Cloudflare do amtfightwear e para o .env.local).
 * - Apaga os arquivos temporários ao final. Nada é gravado no repositório.
 *
 * Requer: openssl no PATH e o Supabase CLI logado (npx supabase login).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const PROJECT_REF = process.env.SUPABASE_PROJECT_REF || "gudjmkiyprgwgxmzbgji";
const pfx = process.argv[2];
const newSecret = process.argv.includes("--novo-segredo");

if (!pfx || !existsSync(pfx)) {
  console.error("Uso: node scripts/nfe-certificado.mjs caminho/certificado.pfx [--novo-segredo]");
  process.exit(1);
}

// Um só leitor para todas as perguntas (a senha não é mostrada na tela).
const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: !!process.stdin.isTTY,
});
let muted = false;
rl._writeToOutput = (s) => {
  if (!muted) rl.output.write(s);
};
const lines = rl[Symbol.asyncIterator]();

async function prompt(question, hidden = false) {
  process.stdout.write(question);
  muted = hidden;
  const { value } = await lines.next();
  muted = false;
  if (hidden) process.stdout.write("\n");
  // O pipe do PowerShell pode trazer BOM/CR junto do texto.
  return String(value ?? "")
    .replace(/^﻿/, "")
    .replace(/\r$/, "");
}
const askHidden = (q) => prompt(q, true);
const ask = async (q) => (await prompt(q)).trim();

const dir = mkdtempSync(join(tmpdir(), "nfe-cert-"));
const env = { ...process.env, NFE_PFX_PW: "" };

// No Windows o openssl costuma vir só com o Git (fora do PATH do PowerShell).
const OPENSSL =
  process.env.OPENSSL ||
  (process.platform === "win32"
    ? [
        "C:\\Program Files\\Git\\ucrt64\\bin\\openssl.exe",
        "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
        "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
      ].find((p) => existsSync(p))
    : undefined) ||
  "openssl";

function openssl(args) {
  try {
    return execFileSync(OPENSSL, args, { env, stdio: ["ignore", "pipe", "pipe"] }).toString();
  } catch (e) {
    // .pfx antigos (RC2/3DES) precisam de -legacy no OpenSSL 3.
    const message = String(e.stderr || e.message);
    if (args[0] === "pkcs12" && !args.includes("-legacy")) {
      try {
        return openssl([...args, "-legacy"]);
      } catch {
        if (/mac verify|invalid password/i.test(message)) throw new Error("Senha incorreta.");
        throw new Error(message);
      }
    }
    throw new Error(message);
  }
}

try {
  env.NFE_PFX_PW = await askHidden("Senha do certificado: ");
  const leaf = openssl(["pkcs12", "-in", pfx, "-passin", "env:NFE_PFX_PW", "-nokeys", "-clcerts"]);
  let chain = "";
  try {
    chain = openssl(["pkcs12", "-in", pfx, "-passin", "env:NFE_PFX_PW", "-nokeys", "-cacerts"]);
  } catch {
    chain = "";
  }
  const rawKey = openssl(["pkcs12", "-in", pfx, "-passin", "env:NFE_PFX_PW", "-nocerts", "-nodes"]);
  const keyIn = join(dir, "key-in.pem");
  writeFileSync(keyIn, rawKey, { mode: 0o600 });
  const key = openssl(["pkcs8", "-topk8", "-nocrypt", "-in", keyIn]);

  const onlyPem = (s) =>
    (s.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || []).join("\n");
  const certPem = [onlyPem(leaf), onlyPem(chain)].filter(Boolean).join("\n") + "\n";
  const leafFile = join(dir, "leaf.pem");
  writeFileSync(leafFile, onlyPem(leaf));
  const info = openssl([
    "x509",
    "-in",
    leafFile,
    "-noout",
    "-subject",
    "-enddate",
    "-nameopt",
    "utf8,sep_multiline",
  ]);
  const subject = info.match(/CN=(.+)/)?.[1]?.trim() ?? "?";
  const cnpj = subject.match(/:(\d{14})/)?.[1] ?? "?";
  const end = new Date(info.match(/notAfter=(.+)/)?.[1] ?? "");

  console.log("\nCertificado:", subject);
  console.log("CNPJ:", cnpj);
  console.log("Válido até:", isNaN(end) ? "?" : end.toLocaleDateString("pt-BR"));
  if (!isNaN(end) && end < new Date()) throw new Error("Certificado vencido.");
  if (
    (
      await ask(`\nGravar nos segredos da função nfe-sefaz (projeto ${PROJECT_REF})? [s/N] `)
    ).toLowerCase() !== "s"
  ) {
    throw Object.assign(new Error("Cancelado."), { cancelled: true });
  }

  const q = (s) =>
    `"${s.trim().replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n")}"`;
  const secrets = [`NFE_CERT_PEM=${q(certPem)}`, `NFE_CERT_KEY_PEM=${q(key)}`];
  let secret = null;
  if (newSecret) {
    secret = randomBytes(32).toString("base64url");
    secrets.push(`NFE_RELAY_SECRET=${q(secret)}`);
  }
  const envFile = join(dir, "secrets.env");
  writeFileSync(envFile, secrets.join("\n") + "\n", { mode: 0o600 });
  execFileSync(
    "npx",
    ["supabase", "secrets", "set", "--project-ref", PROJECT_REF, "--env-file", envFile],
    {
      stdio: "inherit",
      shell: process.platform === "win32",
    },
  );
  console.log("\nCertificado instalado na função nfe-sefaz.");
  if (secret) {
    // Guarda no .env.local (fora do Git) para a loja local e os testes.
    const local = join(process.cwd(), ".env.local");
    const before = existsSync(local) ? readFileSync(local, "utf8") : "";
    const rest = before
      .split(/\r?\n/)
      .filter((l) => l && !/^NFE_RELAY_SECRET=/.test(l))
      .join("\n");
    writeFileSync(local, (rest ? rest + "\n" : "") + `NFE_RELAY_SECRET=${secret}\n`, {
      mode: 0o600,
    });
    console.log(`\nNFE_RELAY_SECRET gerado e gravado em ${local}.`);
    console.log(
      "Cadastre o MESMO valor como Secret na Cloudflare (worker da loja › Settings › Variables and Secrets):",
    );
    console.log(secret);
  }
  console.log("\nDepois: Admin › Fiscal › Emitente › Testar configuração.");
} catch (e) {
  if (e.cancelled) console.log(e.message);
  else {
    console.error("\nErro:", e.message);
    process.exitCode = 1;
  }
} finally {
  rl.close();
  rmSync(dir, { recursive: true, force: true });
  if (existsSync(join(process.cwd(), "supabase", ".temp")))
    rmSync(join(process.cwd(), "supabase", ".temp"), { recursive: true, force: true });
}
