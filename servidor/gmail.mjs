// Gmail para el servidor de correo de Atenea: la API REST de Google, con el permiso de la cuenta y su `historyId`, sin dependencias.
//
// Lo que necesita el servidor es distinto de lo que necesitaba la CLI: no busca en el servidor cada vez, sino que se trae todo lo
// que ha cambiado desde la última vez (`users.history.list` con `startHistoryId`) y guarda la copia. Además: enviar, borradores,
// etiquetas, bajar un adjunto, y el `users.watch` de Pub/Sub **preparado** (se pide, no se llama solo: hace falta el tema y el
// permiso de Google Cloud de la instalación, ver el documento).
//
// Los ids son los de siempre (`<cuenta>.g.<id de Gmail>`), así que lo que ya está escrito no cambia.
//
// La cuota de Gmail es por usuario y la comparten la web del correo, el avisador y los agentes, así que cada petición pasa antes por el cupo
// de su cuenta (`cuota.mjs`) y un 403 de cuota o un 429 no se reintentan aquí: se lanzan con `cuota: true` y quien sincroniza
// espera con `esperaCreciente`. Antes se reintentaba a los 700 ms y el bucle volvía cada 15 s: eso es lo que hizo 155 rechazos.
//
// Sin dependencias.

import { idGmail } from "./almacen.mjs";
import { RAZONES_DE_CUOTA, costeDeGmail, esperaDeCabecera } from "./cuota.mjs";

const API_POR_DEFECTO = "https://gmail.googleapis.com/gmail/v1/users/me";

/** Etiquetas del sistema que son carpetas (las demás del sistema no ensucian la lista de carpetas). */
const OCULTAS = new Set(["UNREAD", "IMPORTANT", "CHAT", "YELLOW_STAR"]);
/** El uso que tiene cada etiqueta del sistema. */
const USO = { INBOX: "entrada", SENT: "enviados", DRAFT: "borradores", SPAM: "spam", TRASH: "papelera", STARRED: "destacados" };

/** Los nombres que se aceptan al pedir una carpeta, como en la CLI. */
export const ALIAS = {
    entrada: "INBOX", recibidos: "INBOX", inbox: "INBOX", enviados: "SENT", sent: "SENT", borradores: "DRAFT", draft: "DRAFT",
    drafts: "DRAFT", spam: "SPAM", papelera: "TRASH", trash: "TRASH", destacados: "STARRED", starred: "STARRED"
};

/** Un fallo de Gmail con el texto de Google y si volverá a las andadas (429, 5xx) o no (400, 403, 404). */
export class FalloGmail extends Error {
    constructor(mensaje, { estado = 0, temporal = false, ambiguo = false, cuota = false, reintentarDespues = null } = {}) {
        super(mensaje);
        this.name = "FalloGmail";
        this.estado = estado;
        this.temporal = temporal;
        /** El proveedor pudo aceptarlo aunque la respuesta se perdiera: no se repite solo. */
        this.ambiguo = ambiguo;
        /** Google dice que no por cuota o por ir demasiado rápido: hay que esperar, no reintentar al momento. */
        this.cuota = cuota;
        /** Lo que pide Google esperar (`Retry-After`), si lo dice. */
        this.reintentarDespues = reintentarDespues;
    }
}

const dormir = ms => new Promise(r => setTimeout(r, ms));

/**
 * Un cliente de Gmail para una cuenta. `token()` devuelve un token de acceso válido (lo renueva `creditoDe`), y `base` y `urlToken`
 * se pueden cambiar para las pruebas (el Gmail de juguete de `prueba/gmail-juguete.mjs`). `cupo` es el cubo de la cuota de la
 * cuenta (`cuota.mjs`): cada petición espera a que quepa antes de salir.
 */
export function clienteGmail({ token, base = API_POR_DEFECTO, log = () => {}, cupo = null }) {
    if (typeof token !== "function") throw new Error("clienteGmail: falta el token");
    const raiz = String(base).replace(/\/$/, "");

    /**
     * Una llamada a la API. Reintenta los 5xx tres veces con espera creciente (el servidor de Google está caído, no es culpa de la
     * cuota). Un 429 o un 403 de cuota **no** se reintentan aquí: se lanzan con `cuota: true` y `reintentarDespues` para que quien
     * sincroniza espere lo que toca (esperar aquí dejaría colgada una petición del usuario).
     *
     * `reintentar: false` es para lo que **no** se puede repetir: mandar un correo. Ahí un 5xx o un corte de red dejan la duda
     * de si Google lo aceptó, así que el fallo se marca `ambiguo` y quien lo manda decide (aquí, no reintentar).
     */
    async function llamar(ruta, { metodo = "GET", cuerpo, consulta, crudo = false, reintentar = true } = {}) {
        const url = new URL(raiz + ruta);
        for (const [k, v] of Object.entries(consulta ?? {})) {
            for (const x of Array.isArray(v) ? v : [v]) if (x !== undefined && x !== null && x !== "") url.searchParams.append(k, String(x));
        }
        // La cuota, antes de salir: si la ventana está llena, esto espera.
        await cupo?.gastar(costeDeGmail(metodo, ruta));
        let renovado = false;
        for (let intento = 0; ; intento++) {
            let r;
            try {
                r = await fetch(url, {
                    method: metodo,
                    headers: { Authorization: `Bearer ${await token()}`, ...(cuerpo !== undefined ? { "Content-Type": "application/json" } : {}) },
                    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined
                });
            } catch (e) {
                throw new FalloGmail(`no pude llegar a Gmail: ${e.cause?.code ?? e.message}`, { temporal: true, ambiguo: !reintentar });
            }
            if (r.status >= 500 && reintentar && intento < 3) {
                await dormir(700 * 2 ** intento);
                continue;
            }
            // Un 401 es el permiso: o se ha revocado, o Google lo ha dado por caducado antes que nuestro reloj. Se fuerza una
            // renovación (el token guardado puede parecer bueno y no valer) y se reintenta una vez. Antes el 401 salía tal cual y
            // la cuenta se quedaba en «error» hasta que caducara sola (auditoría del 2026-11-30, punto 12).
            if (r.status === 401 && !renovado && reintentar) {
                renovado = true;
                let pude = false;
                try {
                    await token(true);
                    pude = true;
                } catch {
                    // Sin renovación no hay nada que reintentar: sale el 401 de abajo tal cual.
                }
                if (pude) {
                    // El cuerpo de esta respuesta no se lee: se tira y se vuelve a pedir con el token nuevo.
                    try {
                        await r.body?.cancel?.();
                    } catch {
                        /* ya estaba */
                    }
                    continue;
                }
            }
            const texto = crudo ? Buffer.from(await r.arrayBuffer()) : await r.text();
            if (!r.ok) {
                let motivo = r.statusText;
                let razones = [];
                try {
                    const j = JSON.parse(texto);
                    motivo = j?.error?.message ?? motivo;
                    razones = (j?.error?.errors ?? []).map(x => String(x?.reason ?? ""));
                } catch {
                    /* el texto no era JSON */
                }
                // Un 429 siempre es «vas demasiado rápido»; un 403 lo es si Google lo dice en el motivo o en las razones.
                const esCuota = r.status === 429 || (r.status === 403 && (razones.some(x => RAZONES_DE_CUOTA.test(x)) || RAZONES_DE_CUOTA.test(motivo) || /quota/i.test(motivo)));
                throw new FalloGmail(`Gmail dijo ${r.status}: ${motivo}`, {
                    estado: r.status, temporal: esCuota || r.status >= 500,
                    // Un 5xx al mandar pudo dejarlo aceptado; un 4xx (429 incluido) no.
                    ambiguo: !reintentar && r.status >= 500,
                    cuota: esCuota,
                    reintentarDespues: esCuota ? esperaDeCabecera(r.headers.get("retry-after")) : null
                });
            }
            if (crudo) return texto;
            try {
                return texto ? JSON.parse(texto) : null;
            } catch {
                throw new FalloGmail("Gmail contestó algo que no es JSON", { temporal: true });
            }
        }
    }

    /** La cuenta tal cual la ve Gmail: su dirección y su `historyId` de ahora (por ahí empieza el incremental). */
    const perfil = () => llamar("/profile");

    /** Los mensajes que casan con una búsqueda de Gmail (`q` tal cual, con su sintaxis). Páginas de 500. */
    const buscar = async ({ q, labelIds, pageToken, maxResults = 500, includeSpamTrash = false, campos } = {}) =>
        llamar("/messages", {
            consulta: {
                q, labelIds, pageToken, maxResults, includeSpamTrash: includeSpamTrash ? "true" : undefined,
                fields: campos ?? "messages/id,messages/threadId,nextPageToken,resultSizeEstimate"
            }
        });

    /** Los metadatos de un mensaje (cabeceras, etiquetas, extracto), sin bajarse el cuerpo entero. */
    const metadatos = (gid, cabeceras = ["From", "To", "Cc", "Subject", "Date", "Message-ID", "References", "In-Reply-To", "Reply-To", "Content-Type"]) =>
        llamar(`/messages/${gid}`, { consulta: { format: "metadata", metadataHeaders: cabeceras } });

    /** El mensaje entero, con la estructura de sus partes y los cuerpos en base64url. */
    const completo = gid => llamar(`/messages/${gid}`, { consulta: { format: "full" } });

    /** El mensaje tal cual llegó (RFC 822), para el analizador de MIME del servidor. */
    const fuente = gid => llamar(`/messages/${gid}`, { consulta: { format: "raw" } }).then(r => Buffer.from(r?.raw ?? "", "base64url"));

    /** Lo que ha cambiado desde `historyId`: `{ history: […], historyId, más }`. */
    const historial = ({ desde, pageToken, tipos = ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"] } = {}) =>
        llamar("/history", { consulta: { startHistoryId: desde, pageToken, historyTypes: tipos } });

    const etiquetas = async () => (await llamar("/labels"))?.labels ?? [];
    const crearEtiqueta = nombre => llamar("/labels", { metodo: "POST", cuerpo: { name: nombre, labelListVisibility: "labelShow", messageListVisibility: "show" } });
    const renombrarEtiqueta = (id, nombre) => llamar(`/labels/${encodeURIComponent(id)}`, { metodo: "PATCH", cuerpo: { name: nombre } });
    const borrarEtiqueta = id => llamar(`/labels/${encodeURIComponent(id)}`, { metodo: "DELETE" });

    const modificar = (gid, { addLabelIds = [], removeLabelIds = [] }) =>
        llamar(`/messages/${gid}/modify`, { metodo: "POST", cuerpo: { addLabelIds, removeLabelIds } });
    const modificarLote = (ids, { addLabelIds = [], removeLabelIds = [] }) =>
        llamar("/messages/batchModify", { metodo: "POST", cuerpo: { ids, addLabelIds, removeLabelIds } });
    const borrar = gid => llamar(`/messages/${gid}/trash`, { metodo: "POST" });

    /** El contenido de un adjunto por su `attachmentId` (los que llegan en `format=full`). */
    const adjunto = (gid, attachmentId) =>
        llamar(`/messages/${gid}/attachments/${encodeURIComponent(attachmentId)}`).then(r => Buffer.from(r?.data ?? "", "base64url"));

    const enviarMime = (mime, threadId) =>
        llamar("/messages/send", { metodo: "POST", reintentar: false, cuerpo: { raw: Buffer.from(mime).toString("base64url"), ...(threadId ? { threadId } : {}) } });
    const guardarBorrador = (mime, threadId) =>
        llamar("/drafts", { metodo: "POST", cuerpo: { message: { raw: Buffer.from(mime).toString("base64url"), ...(threadId ? { threadId } : {}) } } });
    const actualizarBorrador = (borradorId, mime, threadId) =>
        llamar(`/drafts/${borradorId}`, { metodo: "PUT", cuerpo: { message: { raw: Buffer.from(mime).toString("base64url"), ...(threadId ? { threadId } : {}) } } });
    const leerBorrador = borradorId => llamar(`/drafts/${borradorId}`, { consulta: { format: "full" } });
    const enviarBorrador = borradorId => llamar("/drafts/send", { metodo: "POST", reintentar: false, cuerpo: { id: borradorId } });
    const borrarBorrador = borradorId => llamar(`/drafts/${borradorId}`, { metodo: "DELETE" });
    const borradores = ({ limite = 20, q } = {}) => llamar("/drafts", { consulta: { maxResults: limite, q } });

    /** El aviso de Gmail por Pub/Sub, preparado: no se llama solo (hace falta el tema de Google Cloud y su permiso). */
    const vigilar = ({ tema, labelIds = ["INBOX"] }) =>
        llamar("/watch", { metodo: "POST", cuerpo: { topicName: tema, labelIds, labelFilterAction: "include" } });

    const pararVigilancia = () => llamar("/stop", { metodo: "POST" });

    return {
        perfil, buscar, metadatos, completo, fuente, historial,
        etiquetas, crearEtiqueta, renombrarEtiqueta, borrarEtiqueta,
        modificar, modificarLote, borrar, adjunto,
        enviarMime, guardarBorrador, actualizarBorrador, leerBorrador, enviarBorrador, borrarBorrador, borradores,
        vigilar, pararVigilancia, log
    };
}

/** La dirección de la cuenta y su `historyId` de ahora (lo primero que se apunta al sincronizar). */
export async function estadoInicial(gmail) {
    const perfil = await gmail.perfil();
    return { correo: perfil?.emailAddress ?? null, historyId: perfil?.historyId ?? null };
}

/** El uso de una etiqueta de Gmail, si es una de las de siempre. */
export const usoDeEtiqueta = id => USO[id] ?? null;
/** Las etiquetas que son carpetas para la CLI (las del sistema que importan y las de la instalación). */
export const esCarpeta = l => !OCULTAS.has(l.id) && !String(l.id).startsWith("CATEGORY_");

export { idGmail };
