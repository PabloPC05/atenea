// La idempotencia (§5): toda escritura acepta `Idempotency-Key`, y repetir la misma clave en 24 h devuelve la misma
// respuesta sin repetir el efecto. Es lo que evita que un reintento de red suba dos veces el mismo archivo.
//
// La huella de la petición (método, ruta y sha256 del cuerpo) va con la clave: la misma clave con otra petición no
// devuelve la respuesta de la otra, se rechaza (409). Si no, una clave reutilizada por error devolvería algo que no es.

import { conflicto } from "./errores.mjs";

/** El tope de una respuesta guardada: una subida devuelve poco, pero por si acaso. */
const MAX_RESPUESTA = 256 * 1024;

export function crearIdempotencia({ indice, config }) {
  const preparar = (sql) => {
    const s = indice.bd.prepare(sql);
    if (typeof s.setReadBigInts === "function") s.setReadBigInts(true);
    return s;
  };
  const buscar = preparar("SELECT huella, estado, respuesta, creada FROM idempotencia WHERE clave = ?");
  const guardar = preparar("INSERT INTO idempotencia (clave, huella, estado, respuesta, creada) VALUES (?, ?, ?, ?, ?) ON CONFLICT(clave) DO UPDATE SET huella = excluded.huella, estado = excluded.estado, respuesta = excluded.respuesta, creada = excluded.creada");
  const borrarViejas = preparar("DELETE FROM idempotencia WHERE creada < ?");

  /** La huella de esta petición: método, ruta con consulta y el sha256 del cuerpo. */
  const huellaDe = ({ metodo, ruta, sha256Cuerpo }) => `${metodo} ${ruta} ${sha256Cuerpo}`;

  /**
   * Devuelve la respuesta guardada si esta clave ya se usó (y la petición es la misma), o null si hay que hacerla.
   * Si la clave existe pero la petición es otra, 409.
   */
  function mirar(clave, { metodo, ruta, sha256Cuerpo }) {
    if (!clave) return null;
    const fila = buscar.get(clave);
    if (!fila) return null;
    if (Date.now() - Number(fila.creada) > config.idempotenciaMs) {
      borrarViejas.run(Date.now() - config.idempotenciaMs);
      return null;
    }
    const huella = huellaDe({ metodo, ruta, sha256Cuerpo });
    if (fila.huella !== huella) {
      throw conflicto("Esa Idempotency-Key ya se usó para otra petición: usa una clave nueva para esta.");
    }
    try {
      return { estado: Number(fila.estado), cuerpo: JSON.parse(fila.respuesta) };
    } catch {
      return null;
    }
  }

  /** Guarda la respuesta de esta clave, para que un reintento reciba lo mismo. */
  function apuntar(clave, { metodo, ruta, sha256Cuerpo }, estado, cuerpo) {
    if (!clave) return;
    const texto = JSON.stringify(cuerpo);
    if (texto.length > MAX_RESPUESTA) return; // una respuesta enorme no se guarda: mejor repetir el efecto que mentir
    guardar.run(clave, huellaDe({ metodo, ruta, sha256Cuerpo }), estado, texto, Date.now());
  }

  /** Tira lo que ya ha caducado (se llama de vez en cuando, no hace falta más). */
  const limpiar = () => borrarViejas.run(Date.now() - config.idempotenciaMs);

  return { mirar, apuntar, limpiar, huellaDe };
}
