/** Telefone brasileiro em dígitos com DDI 55 (null se não parecer um telefone). */
function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 11 || digits.length === 10) return `55${digits}`;
  if (digits.length === 13 && digits.startsWith("55")) return digits;
  if (digits.length === 12 && digits.startsWith("55")) return digits;
  return digits.length >= 10 ? digits : null;
}

/** Link wa.me com mensagem opcional. */
export function whatsappLink(phone: string, message?: string): string {
  const digits = normalizePhone(phone) ?? phone.replace(/\D/g, "");
  const q = message ? `?text=${encodeURIComponent(message)}` : "";
  return `https://wa.me/${digits}${q}`;
}
