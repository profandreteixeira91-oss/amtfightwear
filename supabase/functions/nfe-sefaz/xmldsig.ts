/**
 * Assinatura XMLDSig "enveloped" da NF-e (RSA-SHA1, C14N inclusiva), só com
 * WebCrypto — roda no Deno (Edge Function) e no Node (testes).
 *
 * Recebe XML já em forma canônica, gerado por `src/lib/fiscal/nfe-xml.ts`:
 * o elemento assinado (`infNFe`, `infEvento`, `infInut`) não declara namespace
 * e herda o da NF-e do elemento pai; na forma canônica do subconjunto, o C14N
 * acrescenta `xmlns="http://www.portalfiscal.inf.br/nfe"` no elemento.
 */

const NFE_NS = "http://www.portalfiscal.inf.br/nfe";
const DSIG_NS = "http://www.w3.org/2000/09/xmldsig#";
const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";

function pemBody(pem: string, label: string): Uint8Array {
  const re = new RegExp(`-----BEGIN ${label}-----([\\s\\S]*?)-----END ${label}-----`);
  const m = pem.match(re);
  if (!m) throw new Error(`PEM sem bloco ${label}.`);
  const b64 = m[1].replace(/\s+/g, "");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Certificado do signatário (só o primeiro bloco do PEM, sem cabeçalhos). */
export function certificateBase64(certPem: string): string {
  return b64(pemBody(certPem, "CERTIFICATE"));
}

const keyCache = new Map<string, CryptoKey>();

async function importKey(keyPem: string): Promise<CryptoKey> {
  const cached = keyCache.get(keyPem);
  if (cached) return cached;
  if (/BEGIN RSA PRIVATE KEY/.test(keyPem)) {
    throw new Error(
      "Chave em formato PKCS#1: converta para PKCS#8 (openssl pkcs8 -topk8 -nocrypt).",
    );
  }
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemBody(keyPem, "PRIVATE KEY"),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" },
    false,
    ["sign"],
  );
  keyCache.set(keyPem, key);
  return key;
}

function signedInfo(id: string, digest: string, withNs: boolean): string {
  return (
    `<SignedInfo${withNs ? ` xmlns="${DSIG_NS}"` : ""}>` +
    `<CanonicalizationMethod Algorithm="${C14N}"></CanonicalizationMethod>` +
    `<SignatureMethod Algorithm="${DSIG_NS}rsa-sha1"></SignatureMethod>` +
    `<Reference URI="#${id}"><Transforms>` +
    `<Transform Algorithm="${DSIG_NS}enveloped-signature"></Transform>` +
    `<Transform Algorithm="${C14N}"></Transform>` +
    `</Transforms><DigestMethod Algorithm="${DSIG_NS}sha1"></DigestMethod>` +
    `<DigestValue>${digest}</DigestValue></Reference></SignedInfo>`
  );
}

/**
 * Assina o elemento `tag` (com atributo Id) e insere `<Signature>` logo depois
 * dele, como irmão — o lugar exigido pelos schemas da NF-e e dos eventos.
 */
export async function signElement(
  xml: string,
  tag: "infNFe" | "infEvento" | "infInut",
  keyPem: string,
  certPem: string,
): Promise<string> {
  const re = new RegExp(`<${tag} ([^>]*)>[\\s\\S]*?</${tag}>`);
  const m = xml.match(re);
  if (!m || m.index === undefined)
    throw new Error(`Elemento <${tag}> não encontrado para assinar.`);
  if (/xmlns=/.test(m[1]))
    throw new Error(`<${tag}> não deve declarar namespace (já vem do elemento pai).`);
  const id = m[1].match(/Id="([^"]+)"/)?.[1];
  if (!id) throw new Error(`<${tag}> sem atributo Id.`);

  // Forma canônica do subconjunto: namespace herdado vai para o elemento raiz do subconjunto.
  const canonical = m[0].replace(`<${tag} `, `<${tag} xmlns="${NFE_NS}" `);
  const digest = b64(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(canonical)));

  const key = await importKey(keyPem);
  const sigValue = b64(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      key,
      new TextEncoder().encode(signedInfo(id, digest, true)),
    ),
  );

  const signature =
    `<Signature xmlns="${DSIG_NS}">${signedInfo(id, digest, false)}` +
    `<SignatureValue>${sigValue}</SignatureValue>` +
    `<KeyInfo><X509Data><X509Certificate>${certificateBase64(certPem)}</X509Certificate></X509Data></KeyInfo>` +
    `</Signature>`;

  const end = m.index + m[0].length;
  return xml.slice(0, end) + signature + xml.slice(end);
}
