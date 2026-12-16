// Las credenciales de las cuentas: los secretos (IMAP/SMTP) y los permisos de Google y Microsoft.
//
// Regla que no se salta nadie: **los secretos no viven en la base ni en el catálogo de cuentas**. El catálogo (0600) dice qué
// cuentas hay y cómo se llaman sus ficheros; los valores están en ficheros sueltos de la carpeta de secretos (0600, del usuario
// del servicio, contrato §9). Así el catálogo, los documentos y el registro pueden hablar de cuentas sin arrastrar una
// contraseña, y una copia del catálogo no da acceso a nada.
//
// Los permisos OAuth (Google y Microsoft 365) se renuevan aquí con el `refresh_token`: el token de acceso dura una hora y se
// guarda en memoria hasta un poco antes de caducar. Un envío no se queda esperando a un 401. Las renovaciones de una cuenta van
// de una en una (una sola petición para todas las ventanas que la pidan a la vez): con varias a la vez y respuestas
// desordenadas se grababa un `refresh_token` ya muerto.
//
// Y el `refresh_token` **también cambia**: Microsoft (y a veces Google) devuelven uno nuevo en cada renovación, y el viejo
// deja de valer. Si no se guarda, el día que caduque la cuenta se queda sin poder renovar y sin arreglo sin reautorizar a
// mano. Aquí se escribe en su fichero
// de secreto según llega (temporal en la misma carpeta y `rename`, 0600, mismo usuario, con `fsync` del fichero y de la
// carpeta) y se queda además en memoria, para que un fallo al escribir no pierda el nuevo: el permiso sigue valiendo y el
// journal dice qué pasó, nunca el valor.
//
// Sin dependencias.

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

const URL_GOOGLE = "https://oauth2.googleapis.com/token";
const URL_MICROSOFT = "https://login.microsoftonline.com";
/**
 * El ámbito que necesita Microsoft 365 para que su IMAP y su SMTP acepten el token **por XOAUTH2** (es lo que el usuario
 * consiente, y hay que pedirlo también en cada renovación: en la petición v2 de `/token`, sin `scope`, el token nuevo sale sin
 * ámbitos y no vale para el buzón).
 */
export const AMBITO_MICROSOFT = "https://outlook.office365.com/IMAP.AccessAsUser.All https://outlook.office365.com/SMTP.Send offline_access";
/** El ámbito de Gmail (solo la API; IMAP/SMTP de Google va por contraseña de aplicación o por OAuth con el permiso de correo). */
export const AMBITO_GOOGLE = "https://mail.google.com/";

/** Un secreto que no se puede leer: se dice cuál falta, nunca su valor. */
export class FalloCredencial extends Error {
    constructor(mensaje) {
        super(mensaje);
        this.name = "FalloCredencial";
    }
}

/**
 * Lee un secreto declarado como `{ fichero }`, `{ variable }` (entorno) o `{ valor }` (solo para pruebas y migraciones a mano).
 * `base` es la carpeta de secretos del servicio; un `fichero` relativo se resuelve contra ella.
 */
export function leerSecreto(declaracion, { base = "/var/lib/atenea-correo/secretos", entorno = process.env, motivo = "credencial", log = null } = {}) {
    if (!declaracion || typeof declaracion !== "object") throw new FalloCredencial(`falta la ${motivo}`);
    if (typeof declaracion.variable === "string" && declaracion.variable) {
        const v = entorno[declaracion.variable];
        if (!v) throw new FalloCredencial(`la variable ${declaracion.variable} de la ${motivo} está vacía`);
        return v;
    }
    if (typeof declaracion.valor === "string" && declaracion.valor) {
        // `{ valor }` es para pruebas y migraciones a mano: en el archivo de verdad, el secreto acabaría en la base y en la copia
        // cifrada de Drive. Se avisa (sin enseñar el valor) y se sigue, para no dejar sin correo a quien lo tenga así.
        log?.(`la ${motivo} está puesta como valor en cuentas.json: pásala a un fichero de ${base} (el valor no se enseña)`);
        return declaracion.valor;
    }
    if (typeof declaracion.fichero === "string" && declaracion.fichero) {
        const ruta = declaracion.fichero.startsWith("/") ? declaracion.fichero : join(base, declaracion.fichero);
        if (!existsSync(ruta)) throw new FalloCredencial(`no está el fichero de la ${motivo} (${ruta})`);
        const v = readFileSync(ruta, "utf8").trim();
        if (!v) throw new FalloCredencial(`el fichero de la ${motivo} está vacío (${ruta})`);
        // Un `null`, un `undefined` o unas comillas vacías son lo que deja un `jq -r` de un campo que no existe: pasaban por
        // buenos (comprobación del prototipo, punto 3.3) y la cuenta se quedaba con una «contraseña» que no era.
        if (/^(null|undefined|~|""|'')$/i.test(v)) {
            throw new FalloCredencial(`el fichero de la ${motivo} tiene «${v}» en vez de un valor (${ruta})`);
        }
        return v;
    }
    throw new FalloCredencial(`la ${motivo} no dice dónde está (fichero, variable o valor)`);
}

/**
 * La ruta de un secreto declarado como fichero, o `null` si es una variable de entorno o un valor en línea (eso no se puede
 * escribir). `base` es la carpeta de secretos del servicio, como en `leerSecreto`.
 */
function rutaDe(declaracion, base) {
    if (typeof declaracion?.fichero !== "string" || !declaracion.fichero) return null;
    return declaracion.fichero.startsWith("/") ? declaracion.fichero : join(base, declaracion.fichero);
}

/**
 * Escribe un secreto (un `refresh_token`, una contraseña de aplicación) en su fichero, de forma atómica: un temporal en la misma carpeta (0600 y del
 * mismo usuario, que es quien corre el servicio) y un `rename` encima, así que nadie lee un archivo a medias ni un fichero
 * vacío si se corta la luz. El valor no sale de aquí: no se registra ni se mete en un mensaje de error.
 *
 * Y se **sincroniza** el fichero y la carpeta (`fsync`) antes y después del `rename`: un corte de luz justo detrás del
 * `rename` puede dejar el `refresh_token` nuevo solo en la caché del disco, y la autorización antigua (que el proveedor ya
 * ha invalidado) sí en el fichero. Con `fsync` el permiso nuevo está en el disco cuando esta función vuelve.
 */
export function escribirSecreto(ruta, valor) {
    // La carpeta de secretos, creada si hace falta (0700): la primera cuenta de una instalación recién puesta puede llegar antes
    // de que nadie la haya hecho.
    mkdirSync(dirname(ruta), { recursive: true, mode: 0o700 });
    const temporal = `${ruta}.nuevo-${process.pid}`;
    let descriptor = null;
    try {
        descriptor = openSync(temporal, "w", 0o600);
        writeSync(descriptor, `${valor}\n`);
        fsyncSync(descriptor);
        closeSync(descriptor);
        descriptor = null;
        renameSync(temporal, ruta);
        // La entrada de la carpeta, para que el `rename` también esté en el disco. Si la carpeta no se deja abrir (no debería),
        // no se da por fallida la escritura: el rename ya está hecho y el valor nuevo es el que vale.
        try {
            const carpeta = openSync(dirname(ruta), "r");
            try {
                fsyncSync(carpeta);
            } finally {
                closeSync(carpeta);
            }
        } catch {
            /* la carpeta no se pudo sincronizar; el fichero sí */
        }
    } catch (e) {
        if (descriptor !== null) {
            try {
                closeSync(descriptor);
            } catch {
                /* ya estaba cerrado */
            }
        }
        try {
            unlinkSync(temporal);
        } catch {
            /* el temporal no llegó a crearse, o ya no está */
        }
        throw e;
    }
}

/**
 * Los tokens de acceso de las cuentas OAuth, en memoria, renovándolos con su `refresh_token`.
 *
 * El permiso de una cuenta vive en `cuenta.config.oauth = { proveedor: "google"|"microsoft", cliente, secreto, refresco,
 * inquilino?, ambito? }`; `secreto` y `refresco` son declaraciones de secreto (ver `leerSecreto`), y `cliente` es el identificador
 * público del permiso: texto, o una declaración (`{ variable }`) si se prefiere no tenerlo en `correo.json`. Se puede cambiar la
 * URL del servicio de tokens (`urls`) para las pruebas.
 */
export function permisosOAuth({ base = "/var/lib/atenea-correo/secretos", urls = {}, log = () => {} } = {}) {
    /** cuenta → { token, caduca } */
    const guardados = new Map();
    /** cuenta → el `refresh_token` más nuevo que dio el proveedor (el del fichero, o el que no se pudo escribir). */
    const refrescos = new Map();

    /** La URL del servicio de tokens de un proveedor, con su inquilino si lo lleva. */
    function urlDe({ proveedor, inquilino }) {
        if (proveedor === "google") return urls.google ?? URL_GOOGLE;
        if (proveedor === "microsoft") return urls.microsoft ?? `${URL_MICROSOFT}/${inquilino || "common"}/oauth2/v2.0/token`;
        throw new FalloCredencial(`proveedor de permiso desconocido: ${proveedor}`);
    }

    /** cuenta → la renovación en curso, para que varias ventanas no pidan N tokens a la vez (ver `tokenDe`). */
    const enCurso = new Map();

    /**
     * El token de acceso de una cuenta, renovado si hace falta.
     *
     * Las renovaciones de una misma cuenta van **de una en una**: si el sincronizador, un `leer` y el flujo de eventos piden
     * token a la vez, todos esperan a la misma petición. Antes cada uno pedía el suyo con el mismo `refresh_token`, y con las
     * respuestas desordenadas se quedaba en memoria (y en el fichero) el `refresh_token` del que contestó el último: si era el
     * viejo, el proveedor lo había invalidado ya y la cuenta se quedaba sin poder renovar (auditoría del 2026-11-30, punto 2).
     * Va así a propósito: con varias a la vez y respuestas desordenadas se queda el `refresh_token` del que conteste el último.
     *
     * `{ forzar: true }` fuerza una renovación aunque el token guardado parezca bueno: es lo que hace `gmail.mjs` ante un 401
     * (el proveedor lo ha revocado o lo ha dado por caducado antes que su reloj).
     */
    async function tokenDe(cuenta, { forzar = false } = {}) {
        const o = cuenta?.config?.oauth;
        if (!o) throw new FalloCredencial(`la cuenta ${cuenta?.id} no tiene permiso OAuth`);
        const guardado = guardados.get(cuenta.id);
        if (!forzar && guardado && guardado.caduca > Date.now()) return guardado.token;
        const ya = enCurso.get(cuenta.id);
        if (ya) return ya;
        const tarea = renovar(cuenta, o).finally(() => {
            if (enCurso.get(cuenta.id) === tarea) enCurso.delete(cuenta.id);
        });
        enCurso.set(cuenta.id, tarea);
        return tarea;
    }

    /** La renovación de verdad (una por cuenta y momento): pide el token al proveedor y guarda lo que devuelva. */
    async function renovar(cuenta, o) {
        // El del fichero, salvo que ya tengamos uno más nuevo en memoria (p. ej. no se pudo escribir en su momento).
        const refresco = refrescos.get(cuenta.id) ?? leerSecreto(o.refresco, { base, motivo: "autorización de " + cuenta.correo });
        const cuerpo = new URLSearchParams({
            // Texto (lo normal, no es un secreto) o una declaración; si es un objeto y se manda tal cual, el `client_id` sale
            // «[object Object]» y Google contesta `invalid_client` (revisión del despliegue, hallazgo 2).
            client_id: typeof o.cliente === "string"
                ? o.cliente
                : leerSecreto(o.cliente, { base, motivo: "cliente OAuth de " + cuenta.correo }),
            refresh_token: refresco,
            grant_type: "refresh_token",
            // El ámbito: el de la cuenta o, para Microsoft, el de IMAP/SMTP de siempre. Sin `scope`, la petición OAuth v2 de
            // Microsoft (`/oauth2/v2.0/token`) sale sin ámbitos y el token nuevo no sirve para el buzón: `AMBITO_MICROSOFT`
            // estaba exportado y no lo usaba nadie (auditoría del 2026-11-30, punto 1). Google no manda `scope` al renovar
            // salvo que la cuenta lo diga: se queda con el que dio el consentimiento.
            ...((o.ambito ?? (o.proveedor === "microsoft" ? AMBITO_MICROSOFT : null)) ? { scope: o.ambito ?? AMBITO_MICROSOFT } : {})
        });
        if (o.secreto) cuerpo.set("client_secret", leerSecreto(o.secreto, { base, motivo: "cliente OAuth de " + cuenta.correo }));
        let r;
        try {
            r = await fetch(urlDe(o), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: cuerpo });
        } catch (e) {
            throw new FalloCredencial(`no pude renovar el permiso de ${cuenta.correo}: ${e.cause?.code ?? e.message}`);
        }
        const texto = await r.text();
        let j = null;
        try {
            j = JSON.parse(texto);
        } catch {
            /* no era JSON */
        }
        if (!r.ok || !j?.access_token) {
            const motivo = j?.error_description ?? j?.error ?? texto.slice(0, 200);
            throw new FalloCredencial(`${o.proveedor} no renovó el permiso de ${cuenta.correo} (${r.status}): ${motivo}`);
        }
        // El `refresh_token` puede venir nuevo (Microsoft casi siempre, Google a veces) y el viejo deja de valer: se guarda
        // en su fichero según llega, y si no se puede, se queda en memoria (la renovación siguiente usa el nuevo igual) y se
        // dice en el journal. El valor no se registra nunca: ni el token nuevo ni el viejo.
        const nuevo = typeof j.refresh_token === "string" && j.refresh_token && j.refresh_token !== refresco ? j.refresh_token : null;
        if (nuevo) {
            refrescos.set(cuenta.id, nuevo);
            const ruta = rutaDe(o.refresco, base);
            if (!ruta) {
                log("el proveedor dio un refresh_token nuevo y su autorización no está en un fichero: solo se guarda en memoria", {
                    cuenta: cuenta.id, proveedor: o.proveedor
                });
            } else {
                try {
                    escribirSecreto(ruta, nuevo);
                    log("el proveedor dio un refresh_token nuevo: guardado en su fichero", { cuenta: cuenta.id, proveedor: o.proveedor });
                } catch (e) {
                    // Sin el valor y sin `e.message` (que puede llevar argumentos): el código y la ruta, que no son secretos.
                    log("no pude guardar el refresh_token nuevo; la próxima renovación usa el de memoria", {
                        cuenta: cuenta.id, proveedor: o.proveedor, ruta, error: e?.code ?? "sin código"
                    });
                }
            }
        }
        const caduca = Date.now() + Math.max(60, Number(j.expires_in ?? 3600) - 120) * 1000;
        guardados.set(cuenta.id, { token: j.access_token, caduca });
        log("permiso renovado", { cuenta: cuenta.id, proveedor: o.proveedor });
        return j.access_token;
    }

    /** Algo cambió (se añadió, se quitó o se reautorizó una cuenta): se olvida lo guardado, también el refresco en memoria. */
    const olvidar = id => {
        guardados.delete(id);
        refrescos.delete(id);
        enCurso.delete(id);
    };

    return { tokenDe, olvidar };
}

/**
 * Los datos de conexión de una cuenta IMAP/SMTP: `{ usuario, contrasena?, token? }` con el secreto ya leído.
 *
 * Si la cuenta tiene permiso OAuth (por ejemplo, Microsoft 365), `token` es una función que da el token de acceso de ahora; si no, `contrasena` es la
 * contraseña de aplicación. El usuario es el de la cuenta salvo que la configuración diga otro.
 */
export function accesoDe(cuenta, { base, permisos, entorno = process.env, log = null } = {}) {
    const imap = cuenta?.config?.imap ?? {};
    const smtp = cuenta?.config?.smtp ?? imap;
    const usuario = imap.usuario || cuenta.correo;
    if (cuenta?.config?.oauth) {
        if (!permisos) throw new FalloCredencial(`la cuenta ${cuenta.id} necesita permiso OAuth y no hay permisos`);
        const token = () => permisos.tokenDe(cuenta);
        return { usuario, token, imap, smtp };
    }
    const declaracion = imap.clave ?? imap.contrasena;
    const contrasena = leerSecreto(declaracion, { base, entorno, log, motivo: "contraseña de " + (cuenta?.correo ?? "la cuenta") });
    return { usuario, contrasena, imap, smtp };
}
