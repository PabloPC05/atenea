// Los enlaces para compartir: una URL con caducidad y de un solo uso, que se puede revocar.
//
// - El token son 32 bytes al azar en base64url (43 caracteres). De la base de datos solo se guarda su sha256: un volcado
//   no da enlaces vivos.
// - Se reclama de forma atómica al empezar a servir: si la descarga o la subida se corta a medias, se devuelve el uso y
//   el enlace sigue valiendo mientras no caduque. Así «un solo uso» no se gasta con un corte de red.
// - Caduca (7 días por defecto, 30 como mucho) y se puede revocar en cualquier momento; la siguiente petición ya no vale.
// - Se sirven por la ruta pública `/compartido/<token>` (el nombre del contrato, §3), con `/publico/<token>` como alias,
//   y el token es la única credencial: la puerta las pasa con `X-Atenea-Sujeto: anonimo` y sin permisos, y aquí se
//   atienden antes de mirar la firma. Está contado en docs/API.md.

import { createHash, randomBytes } from "node:crypto";
import { conflicto, malPeticion, noEsta } from "./errores.mjs";
import { nuevoId } from "./ids.mjs";
import { rutaEnDisco } from "./rutas.mjs";
import { ahoraIso, isoAMs, msAIso } from "./tiempo.mjs";

const MINUTO = 60 * 1000;
export const CADUCA_POR_DEFECTO_MS = 7 * 24 * 60 * MINUTO;
export const CADUCA_MAXIMA_MS = 30 * 24 * 60 * MINUTO;
export const CADUCA_MINIMA_MS = MINUTO;
export const USOS_MAXIMOS = 1000;

const hashToken = (token) => createHash("sha256").update(token).digest("hex");

/** Cómo se ve un enlace en la API (nunca con el token: solo se enseña al crearlo). */
const publico = (fila) => ({
  id: fila.id,
  tipo: fila.tipo,
  documento: fila.archivo_id,
  ruta: fila.ruta,
  carpeta: fila.carpeta,
  nombre: fila.nombre,
  creado: fila.creado,
  caduca: fila.caduca,
  usos: Number(fila.usos),
  usos_hechos: Number(fila.usos_hechos),
  revocado: fila.revocado,
  usado: fila.usado,
  ip: fila.ip ?? null,
  bytes: fila.bytes === null || fila.bytes === undefined ? null : Number(fila.bytes),
  caducado: isoAMs(fila.caduca) <= Date.now(),
  vivo: fila.revocado === null && isoAMs(fila.caduca) > Date.now() && Number(fila.usos_hechos) < Number(fila.usos),
});

/** Los enlaces, sobre el índice y la carpeta raíz. */
export function crearEnlaces({ indice, config }) {
  const sentencias = new Map();
  const preparar = (sql) => {
    let s = sentencias.get(sql);
    if (!s) {
      s = indice.bd.prepare(sql);
      if (typeof s.setReadBigInts === "function") s.setReadBigInts(true);
      sentencias.set(sql, s);
    }
    return s;
  };
  const hacer = (sql, ...args) => {
    // Al apagar el servidor con una descarga en vuelo, el índice ya está cerrado y sus sentencias no valen. Devolver el
    // uso de un enlace o apuntar sus bytes es lo último que se hace y no puede acabar en una traza que no es de nadie.
    if (indice.bd.isOpen === false) return { changes: 0 };
    return preparar(sql).run(...args);
  };
  const una = (sql, ...args) => {
    const fila = preparar(sql).get(...args);
    return fila ? { ...fila } : null;
  };

  const COLUMNAS = "id, token_sha256, tipo, archivo_id, ruta, carpeta, nombre, creado, caduca, usos, usos_hechos, revocado, sujeto, usado, ip, bytes";

  /** La dirección pública de un enlace. */
  const urlDe = (token) => `${config.urlPublica}/api/v1/archivos/compartido/${token}`;

  /**
   * Crea un enlace. `tipo` es «descarga» (de un documento) o «subida» (a una carpeta, con un nombre). `caducaSegundos`
   * y `usos` tienen sus topes de la configuración del contrato (un solo uso si no se dice otra cosa).
   */
  function crear({ archivoId = null, ruta = null, carpeta = null, nombre = null, tipo = "descarga", caducaSegundos = null, usos = 1, sujeto = null } = {}) {
    if (!["descarga", "subida"].includes(tipo)) throw malPeticion("El tipo de enlace es «descarga» o «subida».");

    const caducaMs = caducaSegundos === null ? CADUCA_POR_DEFECTO_MS : Number(caducaSegundos) * 1000;
    if (!Number.isFinite(caducaMs) || caducaMs < CADUCA_MINIMA_MS) throw malPeticion("El enlace tiene que durar al menos un minuto.");
    if (caducaMs > CADUCA_MAXIMA_MS) throw malPeticion(`Un enlace no puede durar más de ${CADUCA_MAXIMA_MS / 24 / 3600 / 1000} días.`);
    if (!Number.isInteger(usos) || usos < 1 || usos > USOS_MAXIMOS) throw malPeticion(`Los usos de un enlace van de 1 a ${USOS_MAXIMOS}.`);

    if (tipo === "descarga") {
      if (!archivoId && !ruta) throw malPeticion("Un enlace de descarga necesita el documento (su ID o su ruta).");
      // Por `ruta` se busca con el nombre que hay en el disco, como en `/leer` y `/descargar`: pedir `café` en NFC tiene
      // que encontrar el archivo que está en NFD. Era la única ruta que se había quedado sin resolver la otra forma.
      const fila = archivoId ? indice.porId(archivoId) : indice.porRuta(rutaEnDisco(indice.raiz, ruta)?.relativa ?? ruta);
      if (!fila) throw noEsta("No existe ese documento para compartirlo.");
      if (fila.borrado !== null) throw conflicto("Ese documento está en la papelera: no se comparte.");
      archivoId = fila.id;
      ruta = fila.ruta;
    } else {
      if (!nombre) throw malPeticion("Un enlace de subida necesita el nombre con el que se quedará el archivo.");
      carpeta = carpeta === null ? "" : String(carpeta);
    }

    const token = randomBytes(32).toString("base64url");
    const id = nuevoId("e_");
    const creado = ahoraIso();
    const caduca = msAIso(Date.now() + caducaMs);
    hacer(
      "INSERT INTO enlaces (id, token_sha256, tipo, archivo_id, ruta, carpeta, nombre, creado, caduca, usos, usos_hechos, revocado, sujeto, usado, ip, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, NULL, NULL, NULL)",
      id,
      hashToken(token),
      tipo,
      archivoId,
      ruta,
      carpeta,
      nombre,
      creado,
      caduca,
      usos,
      sujeto,
    );
    indice.anotarEvento("enlace_creado", archivoId ?? id, { tipo, caduca, usos });
    return { ...publico(una(`SELECT ${COLUMNAS} FROM enlaces WHERE id = ?`, id)), url: urlDe(token), token };
  }

  /** El enlace de un token, si existe (no se gasta). */
  const porToken = (token) => (typeof token === "string" && token.length > 0 ? una(`SELECT ${COLUMNAS} FROM enlaces WHERE token_sha256 = ?`, hashToken(token)) : null);

  const porId = (id) => {
    const fila = una(`SELECT ${COLUMNAS} FROM enlaces WHERE id = ?`, id);
    return fila ? publico(fila) : null;
  };

  /** Los enlaces que ha creado alguien (o todos), lo más reciente primero. */
  function listar({ limite = 50, despues = null, sujeto = null } = {}) {
    const todos = preparar(`SELECT ${COLUMNAS} FROM enlaces ${sujeto ? "WHERE sujeto = ?" : ""} ORDER BY creado DESC, id ASC`)
      .all(...(sujeto ? [sujeto] : []))
      .map((f) => publico({ ...f }));
    const desde = despues === null ? 0 : todos.findIndex((f) => f.id === despues) + 1;
    const pagina = todos.slice(desde, desde + limite);
    return { total: todos.length, elementos: pagina, siguiente: desde + limite < todos.length ? pagina[pagina.length - 1].id : null };
  }

  /**
   * Comprueba que el enlace vale y gasta un uso, todo en una sola escritura: dos peticiones a la vez con el mismo
   * enlace de un solo uso no pueden pasar las dos.
   */
  function reclamar(token, { ip = null } = {}) {
    const fila = porToken(token);
    if (!fila) throw noEsta("Este enlace no existe.");
    if (fila.revocado !== null) throw noEsta("Este enlace se ha revocado.");
    if (isoAMs(fila.caduca) <= Date.now()) throw noEsta("Este enlace ha caducado.");
    const r = hacer(
      "UPDATE enlaces SET usos_hechos = usos_hechos + 1, usado = ?, ip = ? WHERE id = ? AND revocado IS NULL AND usos_hechos < usos",
      ahoraIso(),
      ip,
      fila.id,
    );
    if (Number(r.changes) !== 1) throw noEsta("Este enlace ya se ha usado todas las veces que valía.");
    return publico(una(`SELECT ${COLUMNAS} FROM enlaces WHERE id = ?`, fila.id));
  }

  /** Devuelve el uso que se gastó, si la descarga o la subida se cortó a medias. */
  function liberar(id) {
    hacer("UPDATE enlaces SET usos_hechos = CASE WHEN usos_hechos > 0 THEN usos_hechos - 1 ELSE 0 END, usado = NULL WHERE id = ?", id);
  }

  /** Apunta cuántos bytes se llevaron (o se subieron) por el enlace, cuando termina bien. */
  const anotarBytes = (id, bytes) => hacer("UPDATE enlaces SET bytes = ? WHERE id = ?", bytes, id);

  /** Revocar: la siguiente petición con ese enlace ya no vale. */
  function revocar(id) {
    const fila = porId(id);
    if (!fila) throw noEsta(`No existe el enlace ${id}.`);
    if (fila.revocado !== null) return publico(fila);
    hacer("UPDATE enlaces SET revocado = ? WHERE id = ?", ahoraIso(), id);
    indice.anotarEvento("enlace_revocado", fila.archivo_id ?? id, { enlace: id });
    return publico(porId(id));
  }

  return { crear, porToken, porId, listar, reclamar, liberar, anotarBytes, revocar, urlDe, hashToken };
}
