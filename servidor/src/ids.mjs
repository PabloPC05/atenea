// Los IDs del contrato (§6): «f_» y 8 caracteres de base32 de Crockford en minúscula, al azar.
//
// El alfabeto de Crockford no tiene i, l, o ni u: no se confunden con 1, 0 ni entre ellas al leerlas en voz alta o al
// copiarlas a mano. El ID no cambia aunque el archivo se mueva o se renombre: lo guardan las citas de la memoria
// («[doc: f_7k2m9xqa · Carpeta/archivo.pdf]»), la web y los agentes, así que es lo que hay que conservar.

import { randomBytes } from "node:crypto";

export const ALFABETO = "0123456789abcdefghjkmnpqrstvwxyz";
export const LARGO = 8;

/** Un ID nuevo: `f_` y 8 caracteres (40 bits al azar, 5 por carácter). */
export function nuevoId(prefijo = "f_") {
  const bytes = randomBytes(5);
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let texto = "";
  for (let i = 0; i < LARGO; i++) {
    texto = ALFABETO[Number(n & 31n)] + texto;
    n >>= 5n;
  }
  return prefijo + texto;
}

/** ¿Tiene la forma de un ID de este prefijo? (Sin comprobar que exista.) */
export function esId(valor, prefijo = "f_") {
  if (typeof valor !== "string" || !valor.startsWith(prefijo)) return false;
  const cuerpo = valor.slice(prefijo.length);
  return cuerpo.length === LARGO && [...cuerpo].every((c) => ALFABETO.includes(c));
}
