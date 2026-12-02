// La puerta (§4.4 del contrato): quién llama, qué puede hacer y que la petición venga firmada de verdad.
//
//   X-Atenea-Sujeto    sesion:<id> | dispositivo:<id> | agente:<id>
//   X-Atenea-Permisos  leer,enviar,gestionar
//   X-Atenea-Hora      epoch ms
//   X-Atenea-Firma     HMAC-SHA256 en hex, con la clave compartida puerta↔app, de
//                      <método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>
//
// Se rechaza (401) cualquier petición sin firma válida o con más de 30 s de diferencia con el reloj del servidor. Los
// permisos se comprueban aparte (403): primero se sabe quién es, y luego qué le dejan hacer.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sinFirma, sinPermiso } from "./errores.mjs";

/** Lo que incluye cada permiso: `gestionar` incluye los otros dos, y `enviar` incluye leer. */
export const ALCANCE = {
  leer: ["leer"],
  enviar: ["enviar", "leer"],
  gestionar: ["gestionar", "enviar", "leer"],
};

export const PERMISOS_VALIDOS = Object.keys(ALCANCE);

/** El máximo desfase de reloj que se admite, en milisegundos (30 s, §4.4). */
export const DESFASE_MAXIMO_MS = 30_000;

/** El sha256 de un cuerpo, en hex (lo que entra en el mensaje firmado). */
export const sha256Hex = (cuerpo) => createHash("sha256").update(cuerpo ?? Buffer.alloc(0)).digest("hex");

/** Lo que se dice cuando una petición no trae la firma de la puerta. */
const SIN_FIRMA = "Falta la firma de la puerta: esta petición no viene de ella.";

/**
 * Que vengan las cuatro cabeceras, sin comprobar el HMAC (que necesita el sha256 del cuerpo). Es lo barato y se hace
 * **antes de leer el cuerpo**: así una subida sin firma se rechaza con 401 en el acto, en vez de escribir en disco todo
 * lo que alguien quiera mandar para recibir el 401 al final.
 *
 * `X-Atenea-Permisos` puede venir **vacía**: es lo que manda la puerta en una ruta pública —sujeto `anonimo` y sin
 * permisos, contrato §3—, y una cabecera vacía no es una cabecera que falte. Vacía de verdad (sin la cabecera) no hay
 * firma que valga.
 */
export function exigirCabecerasDeLaPuerta(cabeceras) {
  const faltan = ["x-atenea-sujeto", "x-atenea-permisos", "x-atenea-hora", "x-atenea-firma"].filter((nombre) => cabeceras[nombre] === undefined || cabeceras[nombre] === null);
  if (faltan.length > 0) throw sinFirma(SIN_FIRMA);
}

/**
 * La firma que corresponde a una petición. `ruta` es «ruta con consulta», tal cual: `/buscar?q=tasa`.
 */
export function firmar({ clave, metodo, ruta, sujeto, permisos, hora, sha256Cuerpo }) {
  const mensaje = [String(metodo).toUpperCase(), ruta, sujeto, permisos, String(hora), sha256Cuerpo].join("\n");
  return createHmac("sha256", clave).update(mensaje).digest("hex");
}

/** Compara dos hexadecimales sin que el tiempo diga cuánto se parece. */
function iguales(a, b) {
  const uno = Buffer.from(String(a ?? ""), "utf8");
  const otro = Buffer.from(String(b ?? ""), "utf8");
  if (uno.length !== otro.length) return false;
  return timingSafeEqual(uno, otro);
}

/**
 * Comprueba la firma. `rutas` son las formas aceptables de «ruta con consulta»: la petición puede llegar con el prefijo
 * de la app puesto (`/api/v1/archivos/buscar`) o ya quitado por la puerta (`/buscar`), y la puerta puede haber firmado
 * cualquiera de las dos. Se acepta la que cuadre; el resto de la firma tiene que ser exacta.
 *
 * Devuelve `{ sujeto, permisos, hora, firma }` si vale; si no, lanza 401 con el motivo. La firma se devuelve para
 * apuntarla en la guarda de firmas de un solo uso (§4.4).
 */
export function comprobarFirma({ clave, cabeceras, metodo, rutas, sha256Cuerpo, ahora = Date.now(), desfaseMs = DESFASE_MAXIMO_MS }) {
  if (!clave) throw sinFirma("El servidor no tiene la clave de la puerta: no se puede comprobar nada.");

  const sujeto = cabeceras["x-atenea-sujeto"];
  const permisos = cabeceras["x-atenea-permisos"];
  const hora = cabeceras["x-atenea-hora"];
  const firma = cabeceras["x-atenea-firma"];

  exigirCabecerasDeLaPuerta(cabeceras);
  // `anonimo` es el sujeto con el que la puerta pasa una ruta pública (§3): sin sesión y **sin permisos**. Se acepta
  // su firma como cualquier otra; lo que no se acepta es un `anonimo` con permisos, que sería una puerta que regala.
  if (!/^(?:anonimo|(?:sesion|dispositivo|agente):.+)$/.test(sujeto)) throw sinFirma("El sujeto de la petición no tiene la forma del contrato.");
  if (sujeto === "anonimo" && String(permisos ?? "").trim() !== "") throw sinFirma("Un sujeto anónimo llega sin permisos: la puerta no le da ninguno.");
  if (!/^\d+$/.test(String(hora))) throw sinFirma("La hora de la petición no es un número de milisegundos.");
  const desfase = Math.abs(ahora - Number(hora));
  if (desfase > desfaseMs) {
    throw sinFirma(`La firma es de hace ${Math.round(desfase / 1000)} s y solo vale 30 s: mira el reloj.`);
  }

  const esperadas = (Array.isArray(rutas) ? rutas : [rutas]).map((ruta) => firmar({ clave, metodo, ruta, sujeto, permisos, hora, sha256Cuerpo }));
  if (!esperadas.some((esperada) => iguales(esperada, firma))) {
    throw sinFirma("La firma no cuadra con esta petición.");
  }

  return { sujeto, permisos: permisosDe(permisos), permisosTexto: permisos, hora: Number(hora), firma };
}

/** Cuánto se acuerdan las firmas aceptadas (§4.4: la ventana, 60 s). */
export const VENTANA_FIRMAS_MS = 60_000;

/**
 * La guarda de firmas de un solo uso (§4.4): la firma cubre el método, la ruta, el sujeto, los permisos, la hora y el
 * sha256 del cuerpo, así que dos peticiones con la misma firma son la misma petición. Si una firma ya se aceptó dentro
 * de la ventana, se rechaza con 401: una petición capturada no se puede repetir.
 *
 * Se acuerda de las **aceptadas**, no de todas: una firma que no cuadra no gasta el sitio. Quien llama puede pasar su
 * reloj (`ahora`), que es lo que usan las pruebas para no esperar un minuto.
 */
export function crearGuardaDeFirmas({ ventanaMs = VENTANA_FIRMAS_MS, tope = 10_000, ahora = () => Date.now() } = {}) {
  const aceptadas = new Map(); // firma → cuándo se aceptó

  const olvidarLoViejo = (instante) => {
    for (const [firma, cuando] of aceptadas) {
      if (instante - cuando <= ventanaMs) continue;
      aceptadas.delete(firma);
    }
  };

  /**
   * Apunta una firma aceptada. Devuelve `true` si es nueva (adelante) y `false` si ya se aceptó dentro de la ventana
   * (la petición es un reintento capturado).
   */
  function apuntar(firma) {
    const instante = ahora();
    olvidarLoViejo(instante);
    if (aceptadas.has(firma)) return false;
    // Con tope: si hay muchísimas a la vez, se van las más viejas. Olvidar una firma es volver a aceptarla, y eso no
    // abre nada: pasado el desfase de 30 s del reloj, esa firma ya no vale por su hora. Lo que no puede es crecer sin fin.
    while (aceptadas.size >= tope) aceptadas.delete(aceptadas.keys().next().value);
    aceptadas.set(firma, instante);
    return true;
  }

  /** Cuántas firmas se recuerdan ahora mismo (para las pruebas). */
  const cuantas = () => {
    olvidarLoViejo(ahora());
    return aceptadas.size;
  };

  return { apuntar, cuantas };
}

/**
 * Los permisos que trae la cabecera, ya con lo que incluye cada uno. Si trae alguno que no existe, no se tiene en
 * cuenta (nunca se gana permiso por escribir una palabra).
 */
export function permisosDe(texto) {
  const pedidos = String(texto ?? "")
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const conjunto = new Set();
  for (const pedido of pedidos) {
    for (const incluido of ALCANCE[pedido] ?? []) conjunto.add(incluido);
  }
  return conjunto;
}

/** Que quien llama tenga el permiso que hace falta para esta acción; si no, 403. */
export function exigirPermiso(permisos, necesario, { que = null } = {}) {
  const tiene = permisos instanceof Set ? permisos : permisosDe(permisos);
  if (tiene.has(necesario)) return;
  const frase = que ?? `Esta acción necesita el permiso «${necesario}».`;
  throw sinPermiso(frase);
}
