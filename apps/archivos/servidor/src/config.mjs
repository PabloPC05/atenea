// La configuración del servidor: variables ATENEA_* y los secretos en archivos (§9 del contrato).
//
// Los secretos nunca van en variables de entorno —salen en los registros y en `ps`— así que la clave compartida con
// la puerta se lee siempre de un archivo (credencial de systemd o secreto de Docker).

import { mkdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

const DATOS = "/var/lib/atenea-archivos";

/**
 * Las exclusiones de más que se le piden al índice (`ATENEA_ARCHIVOS_EXCLUSIONES`): la ruta de un JSON con listas de textos
 * en `carpetas`, `archivosSueltos`, `prefijos`, `nombres`, `patrones` y `conflictos` (lo que no se dice, queda como estaba;
 * se suman a las de siempre, no las sustituyen). Vacía, no hay ninguna de más. Un JSON que no se puede leer, o que no es
 * un objeto de listas de textos, para el arranque en vez de dejar entrar lo que se quería dejar fuera.
 */
export function leerExclusiones(ruta) {
  if (ruta === undefined || ruta === null || ruta === "") return {};
  let datos;
  try {
    datos = JSON.parse(readFileSync(ruta, "utf8"));
  } catch (error) {
    throw new Error(`no pude leer las exclusiones de ${ruta}: ${error.message}`);
  }
  if (datos === null || typeof datos !== "object" || Array.isArray(datos)) {
    throw new Error(`las exclusiones de ${ruta} tienen que ser un objeto JSON`);
  }
  const salida = {};
  for (const clave of ["carpetas", "archivosSueltos", "prefijos", "nombres", "patrones", "conflictos"]) {
    if (datos[clave] === undefined) continue;
    if (!Array.isArray(datos[clave]) || !datos[clave].every((v) => typeof v === "string")) {
      throw new Error(`en ${ruta}, «${clave}» tiene que ser una lista de textos`);
    }
    salida[clave] = datos[clave];
  }
  return salida;
}


/**
 * Los espacios de trabajo adicionales (`ATENEA_ARCHIVOS_ESPACIOS`): un JSON inline o la ruta de un archivo con una lista
 * de `{ id, nombre, raiz, indexarIds?, soloLectura?, exclusiones? }`. Se valida entero al arrancar: un id que no vale,
 * uno repetido, una raíz que no es absoluta o que no es (ni se puede crear) una carpeta, o unas exclusiones mal formadas
 * paran el arranque en vez de dejar entrar algo que no se esperaba.
 *
 * La bóveda principal (`boveda`) no se configura aquí y su id está reservado.
 */
export function leerEspacios(valor) {
  if (valor === undefined || valor === null || String(valor).trim() === "") return [];
  const texto = String(valor).trim();
  let datos;
  if (texto.startsWith("[") || texto.startsWith("{")) {
    try {
      datos = JSON.parse(texto);
    } catch (error) {
      throw new Error(`no pude leer los espacios de la configuración: ${error.message}`);
    }
  } else {
    try {
      datos = JSON.parse(readFileSync(texto, "utf8"));
    } catch (error) {
      throw new Error(`no pude leer los espacios de ${texto}: ${error.message}`);
    }
  }
  const lista = Array.isArray(datos) ? datos : datos && typeof datos === "object" && Array.isArray(datos.espacios) ? datos.espacios : null;
  if (lista === null) throw new Error("los espacios tienen que ser una lista JSON (o un objeto con «espacios»)");

  const salida = [];
  const vistos = new Set();
  for (const [indice, crudo] of lista.entries()) {
    const donde = `el espacio ${indice + 1}`;
    if (crudo === null || typeof crudo !== "object" || Array.isArray(crudo)) {
      throw new Error(`${donde} tiene que ser un objeto JSON`);
    }
    if (typeof crudo.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(crudo.id)) {
      throw new Error(`${donde} tiene un id que no vale: tiene que ser [a-z0-9][a-z0-9_-]{0,39}`);
    }
    if (crudo.id === "boveda") throw new Error(`${donde} usa el id reservado «boveda»`);
    if (vistos.has(crudo.id)) throw new Error(`el espacio «${crudo.id}» está repetido`);
    vistos.add(crudo.id);
    if (typeof crudo.nombre !== "string" || crudo.nombre.trim() === "") {
      throw new Error(`el espacio «${crudo.id}» necesita un nombre`);
    }
    if (typeof crudo.raiz !== "string" || crudo.raiz.trim() === "" || !isAbsolute(crudo.raiz)) {
      throw new Error(`la raíz del espacio «${crudo.id}» tiene que ser una ruta absoluta`);
    }
    if (crudo.indexarIds !== undefined && typeof crudo.indexarIds !== "boolean") {
      throw new Error(`«indexarIds» del espacio «${crudo.id}» tiene que ser verdadero o falso`);
    }
    if (crudo.soloLectura !== undefined && typeof crudo.soloLectura !== "boolean") {
      throw new Error(`«soloLectura» del espacio «${crudo.id}» tiene que ser verdadero o falso`);
    }
    const exclusiones = normalizarExclusionesDeEspacio(crudo.exclusiones, crudo.id);
    const raiz = resolve(crudo.raiz);
    // La raíz tiene que existir o poder crearse como carpeta; si ya hay algo que no es una carpeta, no vale.
    try {
      const info = statSync(raiz);
      if (!info.isDirectory()) throw new Error(`la raíz del espacio «${crudo.id}» no es una carpeta`);
    } catch (error) {
      if (error.code !== "ENOENT") {
        if (error.message?.includes("no es una carpeta")) throw error;
        throw new Error(`no pude mirar la raíz del espacio «${crudo.id}» (${error.code ?? error.message})`);
      }
      try {
        mkdirSync(raiz, { recursive: true });
      } catch (creando) {
        throw new Error(`no pude crear la raíz del espacio «${crudo.id}»: ${creando.message}`);
      }
    }
    salida.push({
      id: crudo.id,
      nombre: crudo.nombre.trim(),
      raiz,
      indexarIds: crudo.indexarIds ?? false,
      soloLectura: crudo.soloLectura ?? false,
      exclusiones,
    });
  }
  return salida;
}

/** Las exclusiones de un espacio: una lista de patrones o un objeto con `carpetas`, `nombres`, `prefijos` y `patrones`. */
function normalizarExclusionesDeEspacio(crudo, id) {
  const vacio = { carpetas: [], nombres: [], prefijos: [], patrones: [] };
  if (crudo === undefined || crudo === null) return vacio;
  if (Array.isArray(crudo)) {
    if (!crudo.every((v) => typeof v === "string")) throw new Error(`las exclusiones del espacio «${id}» tienen que ser una lista de textos`);
    return { ...vacio, patrones: [...crudo] };
  }
  if (typeof crudo !== "object") throw new Error(`las exclusiones del espacio «${id}» tienen que ser una lista o un objeto`);
  const salida = { ...vacio };
  for (const clave of ["carpetas", "nombres", "prefijos", "patrones"]) {
    if (crudo[clave] === undefined) continue;
    if (!Array.isArray(crudo[clave]) || !crudo[clave].every((v) => typeof v === "string")) {
      throw new Error(`en las exclusiones del espacio «${id}», «${clave}» tiene que ser una lista de textos`);
    }
    salida[clave] = [...crudo[clave]];
  }
  return salida;
}

/** Un número entero de una variable, con su valor por defecto. */
function entero(entorno, nombre, porDefecto) {
  const crudo = entorno[nombre];
  if (crudo === undefined || crudo === "") return porDefecto;
  const n = Number(crudo);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${nombre} tiene que ser un entero no negativo, no «${crudo}»`);
  return n;
}

/** El sí/no de una variable de entorno: «1», «true», «si», «yes» u «on» son sí; vacía o ausente, no. */
function si(entorno, nombre) {
  const crudo = entorno[nombre];
  if (crudo === undefined || crudo === "") return false;
  return ["1", "true", "si", "sí", "yes", "on"].includes(String(crudo).trim().toLowerCase());
}

function texto(entorno, nombre, porDefecto) {
  const crudo = entorno[nombre];
  return crudo === undefined || crudo.trim() === "" ? porDefecto : crudo.trim();
}

/**
 * La configuración, con sus valores por defecto. `entorno` se puede pasar (las pruebas lo hacen) y entonces no se
 * toca `process.env`.
 */
export function cargarConfig(entorno = process.env) {
  const raiz = resolve(texto(entorno, "ATENEA_ARCHIVOS_RAIZ", `${DATOS}/archivos`));
  const indice = resolve(texto(entorno, "ATENEA_ARCHIVOS_INDICE", `${DATOS}/indice/index.sqlite`));

  const archivoClave = texto(entorno, "ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO", "");
  let claveFirma = null;
  if (archivoClave !== "") {
    // Se lee una vez al arrancar: si el archivo cambia, se reinicia el servicio (como las credenciales de systemd).
    claveFirma = readFileSync(archivoClave, "utf8").trim();
    if (claveFirma === "") throw new Error(`la clave de firma de ${archivoClave} está vacía`);
  }

  const maxSubidaMb = entero(entorno, "ATENEA_ARCHIVOS_MAX_SUBIDA_MB", 10 * 1024);
  // 16 y no 64: la puerta lee el cuerpo entero en memoria para el sha256 de la firma (§4.4) y su tope de cuerpo por
  // defecto es 25 MB, así que un trozo de más chocaría con su 413 antes de llegar aquí. Se puede subir, pero hay que
  // subir también el de la puerta.
  const maxTrozoMb = entero(entorno, "ATENEA_ARCHIVOS_MAX_TROZO_MB", 16);
  const maxEnlaceMb = entero(entorno, "ATENEA_ARCHIVOS_MAX_ENLACE_MB", 100);

  return {
    raiz,
    indice,
    datos: DATOS,
    /** La carpeta de los metadatos (la papelera y las subidas a medias), dentro de la raíz y fuera de las listas. */
    metadatos: ".atenea",
    escucha: texto(entorno, "ATENEA_ARCHIVOS_ESCUCHA", "127.0.0.1"),
    puerto: entero(entorno, "ATENEA_ARCHIVOS_PUERTO", 8792),
    /** La dirección pública de la suite, para armar las URLs de los enlaces y las rutas web. */
    urlPublica: texto(entorno, "ATENEA_ARCHIVOS_URL_PUBLICA", "https://atenea.ejemplo.com").replace(/\/+$/, ""),
    claveFirma,
    /** Los límites de tamaño, en bytes (§5: documentados, 413 si se pasan). */
    maxSubida: maxSubidaMb * 1024 * 1024,
    maxTrozo: maxTrozoMb * 1024 * 1024,
    maxEnlace: maxEnlaceMb * 1024 * 1024,
    /** Los días que se guarda lo borrado antes de purgarlo (§ del encargo: 30). */
    papeleraDias: entero(entorno, "ATENEA_ARCHIVOS_PAPELERA_DIAS", 30),
    /** Cuánto se recuerdan las firmas aceptadas (§4.4: la ventana, 60 s), para que no se pueda repetir una petición. */
    firmasVentanaMs: entero(entorno, "ATENEA_ARCHIVOS_FIRMAS_SEGUNDOS", 60) * 1000,
    /** Cuántas conexiones de `/eventos` (SSE) se admiten a la vez por sujeto. */
    eventosMaximos: entero(entorno, "ATENEA_ARCHIVOS_EVENTOS_MAXIMOS", 8),
    /** Cada cuánto se escanea la carpeta. 0 lo apaga (las pruebas lo apagan y llaman al escaneo a mano). */
    escaneoMs: entero(entorno, "ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS", 300) * 1000,
    /** Cuánto dura una respuesta guardada por Idempotency-Key (§5: 24 h). */
    idempotenciaMs: entero(entorno, "ATENEA_ARCHIVOS_IDEMPOTENCIA_HORAS", 24) * 3600 * 1000,
    /** Lo más que se lee de un documento al buscar por su texto y al devolverlo con `leer`. */
    maxTexto: entero(entorno, "ATENEA_ARCHIVOS_MAX_TEXTO", 100_000),
    /** Cuánto se espera antes de calcular el sha256 de un archivo (puede estar a medio escribir). */
    esperaHashS: entero(entorno, "ATENEA_ARCHIVOS_ESPERA_HASH_SEGUNDOS", 60),
    /** Las carpetas que no se indexan (además de la papelera). Se puede añadir un archivo JSON con más. */
    exclusiones: texto(entorno, "ATENEA_ARCHIVOS_EXCLUSIONES", ""),
    /** Los espacios de trabajo adicionales (la bóveda principal no va aquí): ya validados al arrancar. */
    espacios: leerEspacios(entorno.ATENEA_ARCHIVOS_ESPACIOS),
    /** Si la web se puede enmarcar en un `iframe` del mismo origen (`frame-ancestors 'self'` en vez de `'none'`). */
    permitirMarcoMismoOrigen: si(entorno, "ATENEA_PERMITIR_MARCO_MISMO_ORIGEN"),
    /**
     * La web construida (los estáticos de `web/dist`), que sirve este mismo proceso. Por defecto, la del repositorio;
     * en la imagen de Docker y en el módulo de NixOS se apunta a donde se copia.
     */
    web: resolve(texto(entorno, "ATENEA_ARCHIVOS_WEB", join(import.meta.dirname, "..", "..", "web", "dist"))),
  };
}
