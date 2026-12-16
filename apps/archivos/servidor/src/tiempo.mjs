// Las fechas, siempre ISO 8601 con zona y en UTC (§5 del contrato: «2026-12-01T14:05:00Z»).

/** Ahora, como ISO 8601 en UTC y sin milisegundos (que es como lo pide el contrato). */
export function ahoraIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Un ISO del contrato a milisegundos desde la época. */
export const isoAMs = (iso) => Date.parse(iso);

/** Milisegundos desde la época a un ISO del contrato. */
export const msAIso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** El texto sin mayúsculas ni acentos, para buscar como se escribe: «Matrícula» se encuentra con «matricula». */
export function plano(texto) {
  return String(texto ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}
