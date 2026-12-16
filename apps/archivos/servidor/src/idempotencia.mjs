// La idempotencia (§5): toda escritura acepta `Idempotency-Key`, y repetir la misma clave en 24 h devuelve la misma
// respuesta sin repetir el efecto. Es lo que evita que un reintento de red suba dos veces el mismo archivo.
//
// La huella de la petición (método, ruta y sha256 del cuerpo) va con la clave: la misma clave con otra petición no
// devuelve la respuesta de la otra, se rechaza (409). Si no, una clave reutilizada por error devolvería algo que no es.
//
// **Lo que no se guarda en la base.** `POST /compartir` devuelve el token del enlace, que es la única credencial que
// tiene (y su URL lo lleva dentro). Guardar esa respuesta tal cual dejaba el token en claro 24 horas en la tabla
// `idempotencia`, así que un volcado de la base daba enlaces vivos, que es justo lo que no puede pasar. El token y la
// URL se quedan **en memoria** (con su tope y su caducidad) y en la base va el resto de la respuesta: mientras el
// servidor siga en marcha, un reintento recibe exactamente lo mismo; tras un reinicio recibe todo menos el token.

import { conflicto } from "./errores.mjs";

/** El tope de una respuesta guardada: una subida devuelve poco, pero por si acaso. */
const MAX_RESPUESTA = 256 * 1024;

/** Los campos de una respuesta que son un secreto y no se pueden quedar en la base. */
const CAMPOS_SECRETOS = ["token", "url"];

/** Cuántos secretos se guardan en memoria a la vez (lo demás, se vuelve a pedir). */
const MAX_SECRETOS = 1000;

/** Un cuerpo partido en lo que se puede guardar y lo que no. */
function separarSecretos(cuerpo) {
  if (cuerpo === null || typeof cuerpo !== "object" || Array.isArray(cuerpo)) return { guardable: cuerpo, secretos: null };
  const guardable = { ...cuerpo };
  const secretos = {};
  for (const campo of CAMPOS_SECRETOS) {
    if (guardable[campo] === undefined) continue;
    secretos[campo] = guardable[campo];
    delete guardable[campo];
  }
  return { guardable, secretos: Object.keys(secretos).length > 0 ? secretos : null };
}

export function crearIdempotencia({ indice, config }) {
  const preparar = (sql) => {
    const s = indice.bd.prepare(sql);
    if (typeof s.setReadBigInts === "function") s.setReadBigInts(true);
    return s;
  };
  const buscar = preparar("SELECT huella, estado, respuesta, creada FROM idempotencia WHERE clave = ?");
  const guardar = preparar("INSERT INTO idempotencia (clave, huella, estado, respuesta, creada) VALUES (?, ?, ?, ?, ?) ON CONFLICT(clave) DO UPDATE SET huella = excluded.huella, estado = excluded.estado, respuesta = excluded.respuesta, creada = excluded.creada");
  const borrarViejas = preparar("DELETE FROM idempotencia WHERE creada < ?");

  /** Los secretos de las respuestas, solo en memoria y con su caducidad. */
  const secretos = new Map();

  const olvidarSecretosViejos = (ahora = Date.now()) => {
    for (const [clave, guardado] of secretos) {
      if (ahora - guardado.creada > config.idempotenciaMs) secretos.delete(clave);
    }
    // Con tope: si hay muchos a la vez, se van los más viejos.
    while (secretos.size > MAX_SECRETOS) secretos.delete(secretos.keys().next().value);
  };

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
      secretos.delete(clave);
      return null;
    }
    const huella = huellaDe({ metodo, ruta, sha256Cuerpo });
    if (fila.huella !== huella) {
      throw conflicto("Esa Idempotency-Key ya se usó para otra petición: usa una clave nueva para esta.");
    }
    let cuerpo;
    try {
      cuerpo = JSON.parse(fila.respuesta);
    } catch {
      return null;
    }
    // Lo que había en la base más lo que solo está en memoria (el token del enlace, si esta misma clave lo creó).
    const enMemoria = secretos.get(clave);
    if (enMemoria) {
      olvidarSecretosViejos();
      return { estado: Number(fila.estado), cuerpo: { ...cuerpo, ...enMemoria.secretos } };
    }
    return { estado: Number(fila.estado), cuerpo };
  }

  /** Guarda la respuesta de esta clave, para que un reintento reciba lo mismo (sin los secretos en la base). */
  function apuntar(clave, { metodo, ruta, sha256Cuerpo }, estado, cuerpo) {
    if (!clave) return;
    const { guardable, secretos: privado } = separarSecretos(cuerpo);
    const texto = JSON.stringify(guardable);
    if (texto.length > MAX_RESPUESTA) return; // una respuesta enorme no se guarda: mejor repetir el efecto que mentir
    guardar.run(clave, huellaDe({ metodo, ruta, sha256Cuerpo }), estado, texto, Date.now());
    if (privado) {
      olvidarSecretosViejos();
      secretos.set(clave, { secretos: privado, creada: Date.now() });
    }
  }

  /** Tira lo que ya ha caducado (se llama de vez en cuando, no hace falta más). */
  const limpiar = () => {
    borrarViejas.run(Date.now() - config.idempotenciaMs);
    olvidarSecretosViejos();
  };

  return { mirar, apuntar, limpiar, huellaDe };
}
