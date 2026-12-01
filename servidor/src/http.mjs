// Lo común de HTTP: responder en JSON con la forma del contrato, leer el cuerpo con su límite, y la paginación.
//
// Nada de dependencias: `node:http` y lo que trae Node. Los límites están en la configuración y se dice en la
// documentación (413 si se pasan, §5).

import { Fallo, demasiadoGrande, malPeticion } from "./errores.mjs";

/** Lo más que se acepta de un cuerpo JSON (los cuerpos grandes van por la subida en flujo). */
export const MAX_JSON = 1024 * 1024;

export const CABECERAS_BASE = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

/** Un JSON en UTF-8, con su código, y las cabeceras comunes. */
export function responderJson(res, estado, datos, cabeceras = {}) {
  if (res.headersSent) return;
  const cuerpo = JSON.stringify(datos);
  res.writeHead(estado, {
    ...CABECERAS_BASE,
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(cuerpo),
    ...cabeceras,
  });
  res.end(cuerpo);
}

/** El error, con la forma del contrato: `{ error: { codigo, mensaje } }`. */
export function responderFallo(res, fallo) {
  const conocido = fallo instanceof Fallo;
  const estado = conocido ? fallo.estado : 500;
  const cuerpo = conocido
    ? fallo.cuerpo()
    : { error: { codigo: "error_interno", mensaje: "Algo ha fallado en el servidor. Está en su registro." } };
  if (estado >= 500) console.error("[archivos]", fallo?.stack ?? fallo);
  responderJson(res, estado, cuerpo, estado === 401 ? { "www-authenticate": 'Atenea realm="archivos"' } : {});
}

/**
 * Consume el cuerpo de una petición con un tope. Si se pasa, **sigue leyendo y tirando lo que llegue** hasta un tope
 * razonable y solo entonces responde 413: si se cortara la lectura al pasarse, el cliente vería la conexión cortada en
 * vez del error. Pasado ese tope de cortesía, sí se corta (no se le regala memoria a quien insista).
 *
 * `alTrozo` se llama con cada trozo mientras no se haya pasado del tope.
 */
export function consumirCuerpo(req, { alTrozo = null, maximo = MAX_JSON, que = "el cuerpo" } = {}) {
  return new Promise((bien, mal) => {
    let total = 0;
    let pasado = false;
    const cortesia = maximo * 2 + 8 * 1024 * 1024;
    const quitar = () => {
      req.off("data", datos);
      req.off("end", fin);
      req.off("error", alError);
      req.off("aborted", abortado);
    };
    const demasiado = () => demasiadoGrande(`${que[0].toUpperCase()}${que.slice(1)} pasa del límite de ${Math.round(maximo / 1024 / 1024)} MB.`);
    const datos = (trozo) => {
      total += trozo.length;
      if (total > maximo) pasado = true;
      if (pasado) {
        if (total > cortesia) {
          quitar();
          req.destroy();
          mal(demasiado());
        }
        return;
      }
      try {
        alTrozo?.(trozo);
      } catch (error) {
        quitar();
        req.destroy();
        mal(error);
      }
    };
    const fin = () => {
      quitar();
      if (pasado) mal(demasiado());
      else bien(total);
    };
    const alError = (error) => {
      quitar();
      mal(error);
    };
    const abortado = () => {
      quitar();
      mal(new Fallo(400, "peticion_invalida", "La petición se cortó a medias."));
    };
    req.on("data", datos);
    req.on("end", fin);
    req.on("error", alError);
    req.on("aborted", abortado);
  });
}

/** Lee el cuerpo entero con un tope; si se pasa, 413. */
export async function leerCuerpo(req, { maximo = MAX_JSON, que = "el cuerpo" } = {}) {
  const trozos = [];
  const total = await consumirCuerpo(req, { maximo, que, alTrozo: (trozo) => trozos.push(trozo) });
  return Buffer.concat(trozos, total);
}

/** Lee el cuerpo y lo entiende como JSON (un objeto; si no, 400). */
export async function leerJson(req, { maximo = MAX_JSON } = {}) {
  const crudo = await leerCuerpo(req, { maximo });
  if (crudo.length === 0) return {};
  let datos;
  try {
    datos = JSON.parse(crudo.toString("utf8"));
  } catch {
    throw malPeticion("El cuerpo no es JSON, o no está bien formado.");
  }
  if (datos === null || typeof datos !== "object" || Array.isArray(datos)) throw malPeticion("El cuerpo tiene que ser un objeto JSON.");
  return datos;
}

/** Un parámetro de la URL que tiene que ser un texto no vacío. */
export function exigirParametro(url, nombre, { obligatorio = true, defecto = null } = {}) {
  const valor = url.searchParams.get(nombre);
  if (valor === null || valor.trim() === "") {
    if (obligatorio) throw malPeticion(`Falta el parámetro «${nombre}».`);
    return defecto;
  }
  return valor.trim();
}

/** Un parámetro entero, con su tope y su defecto. */
export function parametroEntero(url, nombre, { defecto, minimo = 0, maximo = Number.MAX_SAFE_INTEGER } = {}) {
  const crudo = url.searchParams.get(nombre);
  if (crudo === null || crudo.trim() === "") return defecto;
  const n = Number(crudo);
  if (!Number.isInteger(n) || n < minimo || n > maximo) throw malPeticion(`«${nombre}» tiene que ser un entero entre ${minimo} y ${maximo}.`);
  return n;
}

/** El límite de una página: 50 por defecto y 200 como mucho (§5). */
export const limiteDe = (url) => parametroEntero(url, "limite", { defecto: 50, minimo: 1, maximo: 200 });

/** Un valor como cursor opaco (base64url de un JSON pequeño), como pide el contrato para `?despues=`. */
export const codificarCursor = (valor) => Buffer.from(JSON.stringify(valor), "utf8").toString("base64url");

/** El valor de un cursor; si no se entiende, 400 (no se inventa una página). */
export function descodificarCursor(texto) {
  if (texto === null || texto === undefined || texto === "") return null;
  try {
    return JSON.parse(Buffer.from(String(texto), "base64url").toString("utf8"));
  } catch {
    throw malPeticion("El cursor «despues» no se entiende: usa el «siguiente» de la respuesta anterior.");
  }
}

/** El tipo de un archivo por su extensión, lo justo para que el navegador sepa qué hacer con él. */
const TIPOS = {
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".heic": "image/heic",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odp": "application/vnd.oasis.opendocument.presentation",
};

export function tipoDe(nombre) {
  const punto = nombre.lastIndexOf(".");
  const ext = punto >= 0 ? nombre.slice(punto).toLowerCase() : "";
  return TIPOS[ext] ?? "application/octet-stream";
}

/**
 * Un `Content-Disposition` que no rompe nada: nombre ASCII y, si tiene acentos o espacios raros, el `filename*` de
 * RFC 5987. Se escapan las comillas y las barras para que no se pueda salir de la cabecera.
 */
export function disposicion(nombre, { enLinea = false } = {}) {
  const tipo = enLinea ? "inline" : "attachment";
  const seguro = String(nombre).replace(/["\\\r\n]/g, "_");
  const ascii = seguro.replace(/[^\x20-\x7e]/g, "_");
  return `${tipo}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(seguro)}`;
}
