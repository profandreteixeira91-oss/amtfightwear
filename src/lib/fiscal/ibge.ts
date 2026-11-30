import { IBGE_MUNICIPIOS } from "./ibge-municipios";

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

let index: Map<string, string> | null = null;

/** Código IBGE (7 dígitos) do município pelo nome e UF, sem consulta externa. */
export function ibgeCityCode(city: string | null | undefined, uf: string | null | undefined): string | null {
  if (!city || !uf) return null;
  if (!index) {
    index = new Map();
    for (const [u, list] of Object.entries(IBGE_MUNICIPIOS)) {
      for (const item of list.split(";")) {
        const [name, code] = item.split("|");
        index.set(`${u}|${norm(name)}`, code);
      }
    }
  }
  return index.get(`${uf.toUpperCase()}|${norm(city)}`) ?? null;
}
