// Un Gmail de juguete, en 127.0.0.1 y en memoria, para las pruebas del servidor de correo: nada real, ninguna cuenta de nadie.
//
// Habla lo que habla el servidor: `profile` (de ahí sale el `historyId` por el que se empieza), `messages` con su `q` (lo justo:
// `is:unread`, `has:attachment`, `from:` y texto), `messages.get` en `metadata`, `full` y `raw`, `history.list` incremental,
// `labels`, `messages.modify`, `messages.batchModify`, `messages.trash`, `attachments`, `drafts` y `messages.send`, y `watch`
// (que apunta que se ha pedido). Cada cambio deja su rastro en el historial, como el de verdad.
//
// Uso en una prueba:
//   const g = await levantarGmailJuguete({ cuentas: [{ token: "t1", correo: "juguete@example.org", mensajes: [...] }] });
//   const c = clienteGmail({ token: () => "t1", base: `http://127.0.0.1:${g.puerto}` });
//   ...
//   await g.cerrar();
//
// **La cuota**, como la de Google: con `cuota: { unidadesPorVentana, ventanaMs }` el juguete no solo cuenta las peticiones que
// llegan, sino que las rechaza si en la ventana se ha gastado más de lo que da (costes de `cuota.mjs`, un 403 con el cuerpo de
// Google y `Retry-After` solo si se pide con `conRetryAfter`, que Google no siempre lo manda). Así una prueba puede comprobar el
// ritmo de verdad: `estado.cuota.rechazos` dice cuántas veces se pasó el servidor y `estado.cuota.marcas` permite mirar cualquier
// ventana. `g.ponerCuota(...)` lo cambia a mitad de una prueba (el caso de la cuota que gastó lo de siempre y luego se suelta).
// Con `retrasoMs` el juguete tarda en contestar, para que las peticiones se solapen como en la vida real y se pueda mirar
// `estado.concurrencia.pico`.

import { createServer } from "node:http";

import { costeDeGmail } from "../cuota.mjs";

/** Un mensaje de juguete: `{ gid, hilo, etiquetas, fecha, fuente }` (`fuente` es el RFC 822, en texto o Buffer). */
const nuevoEstadoMensaje = m => ({
    gid: m.gid,
    hilo: m.hilo ?? m.gid,
    etiquetas: [...(m.etiquetas ?? ["INBOX"])],
    fecha: Number(m.fecha ?? Date.now()),
    fuente: Buffer.isBuffer(m.fuente) ? m.fuente : Buffer.from(String(m.fuente), "utf8")
});

/** Las cabeceras de un mensaje RFC 822, sin analizar MIME: para `metadata` basta y no depende del analizador. */
function cabecerasDe(fuente) {
    const texto = Buffer.isBuffer(fuente) ? fuente.toString("utf8") : String(fuente);
    const corte = texto.indexOf("\r\n\r\n");
    const zona = (corte === -1 ? texto : texto.slice(0, corte)).replace(/\r\n[ \t]+/g, " ");
    const salida = {};
    for (const linea of zona.split(/\r?\n/)) {
        const i = linea.indexOf(":");
        if (i < 1) continue;
        const nombre = linea.slice(0, i).trim();
        const valor = linea.slice(i + 1).trim();
        if (!(nombre in salida)) salida[nombre] = valor;
    }
    return salida;
}

const b64url = datos => Buffer.from(datos).toString("base64url");

/** Un `payload` de Gmail para `format=full`, con las partes de texto y los adjuntos (que se anuncian con `attachmentId`). */
function cargaDe(estado) {
    const cabeceras = cabecerasDe(estado.fuente);
    const lista = Object.entries(cabeceras).map(([name, value]) => ({ name, value }));
    const tipo = cabeceras["Content-Type"] ?? "text/plain; charset=utf-8";
    const esMultipart = /^multipart\//i.test(tipo);
    const payload = { mimeType: tipo.split(";")[0], headers: lista, body: {} };
    if (!esMultipart) {
        payload.body = { size: estado.fuente.length, data: b64url(estado.fuente) };
        return payload;
    }
    // De un multipart de juguete se sacan dos cosas: un cuerpo de texto inventado y un adjunto si lo anuncia (`X-Adjunto`).
    const adjunto = cabeceras["X-Adjunto"];
    payload.parts = [{ mimeType: "text/plain", headers: [], body: { size: 12, data: b64url("hola, juguete") } }];
    if (adjunto) {
        const [nombre, tipoAdj, contenido] = adjunto.split("|");
        estado.adjuntos = { ...(estado.adjuntos ?? {}), [nombre]: Buffer.from(contenido ?? "adjunto", "utf8") };
        payload.parts.push({
            mimeType: tipoAdj ?? "application/octet-stream",
            filename: nombre,
            headers: [
                { name: "Content-Type", value: tipoAdj ?? "application/octet-stream" },
                { name: "Content-Disposition", value: `attachment; filename="${nombre}"` }
            ],
            body: { size: Buffer.from(contenido ?? "adjunto", "utf8").length, attachmentId: `adj-${estado.gid}-${nombre}` }
        });
    }
    return payload;
}

/**
 * Levanta el Gmail de juguete. Devuelve `{ puerto, url, estado, nuevo, quitar, ponerEtiquetas, historial, cerrar }`; `estado` es lo
 * que se ha pedido (para comprobar que el servidor llamó a lo que tocaba).
 */
export async function levantarGmailJuguete({ puerto = 0, cuentas = [], log = () => {}, cuota = null, retrasoMs = 0 } = {}) {
    const conRetryAfter = !!cuota?.conRetryAfter;
    const porToken = new Map();
    const estado = { llamadas: [], historialId: 1, historia: [], enviados: [], borradores: [], vistos: [], watch: null };
    // La concurrencia: peticiones recibidas y todavía sin contestar (`ahora`) y el máximo que se ha visto (`pico`).
    estado.concurrencia = { ahora: 0, pico: 0 };
    // La cuota, si la prueba la pide: lo gastado en la ventana y las veces que se dijo que no. Los ajustes se pueden cambiar a
    // mitad de una prueba (`ponerCuota`), como cuando lo de siempre deja de gastar la cuota de la cuenta y la ventana se suelta.
    let ajustes = null;
    estado.cuota = { limite: 0, ventanaMs: 60_000, aceptadas: 0, rechazos: 0, unidades: 0, pico: 0, marcas: [] };
    const ponerCuota = (nueva) => {
        const limite = Number(nueva?.unidadesPorVentana ?? 0);
        ajustes = limite > 0 ? { limite, ventanaMs: Number(nueva?.ventanaMs ?? 60_000) } : null;
        // Las marcas empiezan de cero: el cupo nuevo es un presupuesto nuevo.
        estado.cuota = { limite: ajustes?.limite ?? 0, ventanaMs: ajustes?.ventanaMs ?? 60_000, aceptadas: 0, rechazos: 0, unidades: 0, pico: 0, marcas: [] };
    };
    ponerCuota(cuota);
    /**
     * Cobra una petición: devuelve los segundos que habría que esperar si no cabe (y la rechaza), o 0 si cabe. Es un cupo de
     * ventana deslizante de verdad, el que hace que el servidor tenga que ir despacio.
     */
    function cobrar(metodo, ruta) {
        if (!ajustes) return 0;
        const { limite, ventanaMs } = ajustes;
        const coste = costeDeGmail(metodo, ruta);
        const t = Date.now();
        const marcas = estado.cuota.marcas;
        while (marcas.length && marcas[0].t <= t - ventanaMs) marcas.shift();
        const gastado = marcas.reduce((n, x) => n + x.unidades, 0);
        if (gastado + coste > limite) {
            estado.cuota.rechazos += 1;
            // Lo que habría que esperar: hasta que la marca más vieja salga de la ventana (o la ventana entera si no hay marcas).
            const hasta = marcas.length ? marcas[0].t + ventanaMs - t : ventanaMs;
            return Math.max(1, Math.ceil(Math.max(0, hasta) / 1000));
        }
        marcas.push({ t, ruta, metodo, unidades: coste });
        estado.cuota.aceptadas += 1;
        estado.cuota.unidades += coste;
        estado.cuota.pico = Math.max(estado.cuota.pico, gastado + coste);
        return 0;
    }
    for (const c of cuentas) {
        porToken.set(c.token, {
            token: c.token,
            correo: c.correo,
            mensajes: new Map((c.mensajes ?? []).map(m => {
                const e = nuevoEstadoMensaje(m);
                return [e.gid, e];
            }))
        });
    }

    /** Apunta un cambio en el historial (el id sube con cada uno, como el de verdad). */
    const apuntar = (registro) => {
        estado.historialId += 1;
        estado.historia.push({ id: String(estado.historialId), ...registro });
        return estado.historialId;
    };

    const busca = (cuenta, gid) => cuenta.mensajes.get(gid) ?? null;

    /** El mensaje en la forma de `messages.get` según el `format`. */
    const comoMensaje = (cuenta, m, formato) => {
        const cabeceras = cabecerasDe(m.fuente);
        const base = {
            id: m.gid, threadId: m.hilo, labelIds: [...m.etiquetas], snippet: String(cabeceras.Subject ?? "").slice(0, 40),
            internalDate: String(m.fecha), sizeEstimate: m.fuente.length
        };
        if (formato === "metadata") {
            const nombres = ["From", "To", "Cc", "Reply-To", "Subject", "Date", "Message-ID", "References", "In-Reply-To", "Content-Type"];
            return {
                ...base,
                payload: {
                    mimeType: (cabeceras["Content-Type"] ?? "text/plain").split(";")[0],
                    headers: nombres.filter(n => cabeceras[n]).map(n => ({ name: n, value: cabeceras[n] }))
                }
            };
        }
        if (formato === "raw") return { ...base, raw: b64url(m.fuente) };
        return { ...base, payload: cargaDe(m) };
    };

    /** La `q` de Gmail, en versión mínima: lo que usan las pruebas y lo que arma el sincronizador. */
    function casa(m, q) {
        const cabeceras = cabecerasDe(m.fuente);
        const texto = `${cabeceras.Subject ?? ""} ${cabeceras.From ?? ""} ${cabeceras.To ?? ""}`.toLowerCase();
        const cuerpo = m.fuente.toString("utf8").toLowerCase();
        const consulta = String(q ?? "").trim().toLowerCase();
        if (!consulta) return true;
        for (const trozo of consulta.matchAll(/(\w+):("[^"]*"|\S+)|"([^"]*)"|(\S+)/g)) {
            const [, clave, valor, comillas, suelto] = trozo;
            const v = (valor ?? comillas ?? suelto ?? "").replace(/^"|"$/g, "");
            if (clave === "is" && v === "unread" && !m.etiquetas.includes("UNREAD")) return false;
            else if (clave === "is" && v === "read" && m.etiquetas.includes("UNREAD")) return false;
            else if (clave === "is" && v === "starred" && !m.etiquetas.includes("STARRED")) return false;
            else if (clave === "has" && v === "attachment" && !cabeceras["X-Adjunto"]) return false;
            else if (clave === "from" && !String(cabeceras.From ?? "").toLowerCase().includes(v)) return false;
            else if (clave === "to" && !String(cabeceras.To ?? "").toLowerCase().includes(v)) return false;
            else if (clave === "subject" && !String(cabeceras.Subject ?? "").toLowerCase().includes(v)) return false;
            else if (clave === "in" && !m.etiquetas.map(e => e.toLowerCase()).includes(v)) return false;
            else if (!clave && v && !texto.includes(v) && !cuerpo.includes(v)) return false;
        }
        return true;
    }

    const servidor = createServer((req, res) => {
        const u = new URL(req.url, "http://x");
        const trozos = [];
        req.on("data", d => trozos.push(d));
        req.on("end", () => {
            estado.concurrencia.ahora += 1;
            if (estado.concurrencia.ahora > estado.concurrencia.pico) estado.concurrencia.pico = estado.concurrencia.ahora;
            const cuerpo = trozos.length ? JSON.parse(Buffer.concat(trozos).toString("utf8")) : null;
            /** Cierra la respuesta (y descuenta la petición en vuelo); con `retrasoMs`, más tarde. */
            const cerrar = (codigo, datos, cabeceras = {}) => {
                const escribir = () => {
                    estado.concurrencia.ahora -= 1;
                    res.writeHead(codigo, codigo === 204 ? {} : { "Content-Type": "application/json", ...cabeceras });
                    res.end(datos === undefined ? "" : datos);
                };
                if (retrasoMs > 0) setTimeout(escribir, retrasoMs);
                else escribir();
            };
            const responder = (codigo, datos, cabeceras = {}) => cerrar(codigo, datos === undefined ? "" : JSON.stringify(datos), cabeceras);
            /** Un `204`, como el de Google: sin cuerpo. */
            const vaciar = () => cerrar(204);
            const token = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
            const cuenta = porToken.get(token);
            estado.llamadas.push({ metodo: req.method, ruta: u.pathname, consulta: u.search, token: !!cuenta });
            if (!cuenta) return responder(401, { error: { message: "Invalid Credentials", code: 401 } });
            // Las rutas son las de la API con `users/me` delante.
            const ruta = u.pathname.replace(/^\/gmail\/v1\/users\/me/, "");
            // La cuota, como la de Google: si en la ventana ya se ha gastado lo que da, esta petición se rechaza.
            const castigo = cobrar(req.method, ruta);
            if (castigo) {
                return responder(403, {
                    error: {
                        code: 403,
                        message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com'",
                        errors: [{ message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'", domain: "usageLimits", reason: "rateLimitExceeded" }],
                        status: "RESOURCE_EXHAUSTED"
                    }
                }, conRetryAfter ? { "Retry-After": String(castigo) } : {});
            }
            if (ruta === "/profile") return responder(200, { emailAddress: cuenta.correo, historyId: String(estado.historialId), messagesTotal: cuenta.mensajes.size });
            if (ruta === "/labels" && req.method === "GET") {
                const etiquetas = [
                    { id: "INBOX", name: "INBOX", type: "system" }, { id: "SENT", name: "SENT", type: "system" },
                    { id: "DRAFT", name: "DRAFT", type: "system" }, { id: "TRASH", name: "TRASH", type: "system" },
                    { id: "SPAM", name: "SPAM", type: "system" }, { id: "UNREAD", name: "UNREAD", type: "system" },
                    { id: "STARRED", name: "STARRED", type: "system" },
                    ...(estado.etiquetas ?? []).map(e => ({ id: e.id, name: e.name, type: "user" }))
                ];
                return responder(200, { labels: etiquetas });
            }
            if (ruta === "/labels" && req.method === "POST") {
                const id = `Label_${(estado.etiquetas ?? []).length + 1}`;
                estado.etiquetas = [...(estado.etiquetas ?? []), { id, name: cuerpo?.name ?? id }];
                return responder(200, { id, name: cuerpo?.name ?? id, type: "user" });
            }
            let m;
            if (ruta === "/messages" && req.method === "GET") {
                const q = u.searchParams.get("q");
                const etiqueta = u.searchParams.get("labelIds");
                const spamBasura = u.searchParams.get("includeSpamTrash") === "true";
                const lista = [...cuenta.mensajes.values()]
                    .filter(x => casa(x, q) && (!etiqueta || x.etiquetas.includes(etiqueta)))
                    .filter(x => spamBasura || !x.etiquetas.includes("TRASH"))
                    .sort((a, b) => b.fecha - a.fecha)
                    .map(x => ({ id: x.gid, threadId: x.hilo }));
                return responder(200, { messages: lista, resultSizeEstimate: lista.length });
            }
            if (ruta === "/messages/send" && req.method === "POST") {
                const fuente = Buffer.from(cuerpo?.raw ?? "", "base64url");
                const gid = `enviado-${estado.enviados.length + 1}`;
                const nuevo = nuevoEstadoMensaje({ gid, hilo: cuerpo?.threadId ?? gid, etiquetas: ["SENT"], fuente });
                cuenta.mensajes.set(gid, nuevo);
                estado.enviados.push({ gid, fuente, hilo: cuerpo?.threadId ?? null });
                apuntar({ messagesAdded: [{ message: { id: gid, threadId: nuevo.hilo, labelIds: ["SENT"] } }] });
                return responder(200, { id: gid, threadId: nuevo.hilo, labelIds: ["SENT"] });
            }
            if (ruta === "/messages/batchModify" && req.method === "POST") {
                for (const id of cuerpo?.ids ?? []) {
                    m = busca(cuenta, id);
                    if (!m) continue;
                    for (const l of cuerpo?.addLabelIds ?? []) if (!m.etiquetas.includes(l)) m.etiquetas.push(l);
                    m.etiquetas = m.etiquetas.filter(l => !(cuerpo?.removeLabelIds ?? []).includes(l));
                    apuntar({ labelsAdded: [{ message: { id, labelIds: cuerpo?.addLabelIds ?? [] } }], labelsRemoved: [{ message: { id, labelIds: cuerpo?.removeLabelIds ?? [] } }] });
                }
                return vaciar();
            }
            if (ruta === "/history") {
                const desde = Number(u.searchParams.get("startHistoryId") ?? 0);
                const historia = estado.historia.filter(h => Number(h.id) > desde);
                if (!historia.length && desde > estado.historialId) return responder(404, { error: { message: "Requested entity was not found.", code: 404 } });
                return responder(200, { history: historia, historyId: String(estado.historialId) });
            }
            if (ruta === "/watch" && req.method === "POST") {
                estado.watch = cuerpo;
                return responder(200, { historyId: String(estado.historialId), expiration: String(Date.now() + 86_400_000) });
            }
            if (ruta === "/stop" && req.method === "POST") return responder(200, {});
            if (ruta === "/drafts" && req.method === "POST") {
                const fuente = Buffer.from(cuerpo?.message?.raw ?? "", "base64url");
                const gid = `borrador-${estado.borradores.length + 1}`;
                const borrador = { id: `b-${gid}`, gid, hilo: cuerpo?.message?.threadId ?? gid, fuente };
                estado.borradores.push(borrador);
                cuenta.mensajes.set(gid, nuevoEstadoMensaje({ gid, hilo: borrador.hilo, etiquetas: ["DRAFT"], fuente }));
                apuntar({ messagesAdded: [{ message: { id: gid, threadId: borrador.hilo, labelIds: ["DRAFT"] } }] });
                return responder(200, { id: borrador.id, message: { id: gid, threadId: borrador.hilo } });
            }
            if (ruta === "/drafts" && req.method === "GET") {
                return responder(200, { drafts: estado.borradores.map(b => ({ id: b.id, message: { id: b.gid, threadId: b.hilo } })) });
            }
            const borrador = /^\/drafts\/([^/]+)$/.exec(ruta);
            if (borrador) {
                const b = estado.borradores.find(x => x.id === decodeURIComponent(borrador[1]));
                if (!b) return responder(404, { error: { message: "not found", code: 404 } });
                if (req.method === "DELETE") {
                    estado.borradores = estado.borradores.filter(x => x !== b);
                    cuenta.mensajes.delete(b.gid);
                    apuntar({ messagesDeleted: [{ message: { id: b.gid } }] });
                    return vaciar();
                }
                if (req.method === "PUT") {
                    b.fuente = Buffer.from(cuerpo?.message?.raw ?? "", "base64url");
                    cuenta.mensajes.set(b.gid, nuevoEstadoMensaje({ gid: b.gid, hilo: b.hilo, etiquetas: ["DRAFT"], fuente: b.fuente }));
                    return responder(200, { id: b.id, message: { id: b.gid, threadId: b.hilo } });
                }
                return responder(200, { id: b.id, message: comoMensaje(cuenta, busca(cuenta, b.gid), "full") });
            }
            if (ruta === "/drafts/send" && req.method === "POST") {
                const b = estado.borradores.find(x => x.id === cuerpo?.id);
                if (!b) return responder(404, { error: { message: "not found", code: 404 } });
                estado.borradores = estado.borradores.filter(x => x !== b);
                cuenta.mensajes.delete(b.gid);
                const gid = `enviado-${estado.enviados.length + 1}`;
                const nuevo = nuevoEstadoMensaje({ gid, hilo: b.hilo, etiquetas: ["SENT"], fuente: b.fuente });
                cuenta.mensajes.set(gid, nuevo);
                estado.enviados.push({ gid, fuente: b.fuente, hilo: b.hilo });
                apuntar({ messagesAdded: [{ message: { id: gid, threadId: b.hilo, labelIds: ["SENT"] } }] });
                return responder(200, { id: gid, threadId: b.hilo, labelIds: ["SENT"] });
            }
            const adjunto = /^\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(ruta);
            if (adjunto) {
                m = busca(cuenta, decodeURIComponent(adjunto[1]));
                if (!m) return responder(404, { error: { message: "not found", code: 404 } });
                cargaDe(m);
                const nombre = decodeURIComponent(adjunto[2]).replace(`adj-${m.gid}-`, "");
                const datos = m.adjuntos?.[nombre];
                if (!datos) return responder(404, { error: { message: "no hay adjunto", code: 404 } });
                return responder(200, { data: b64url(datos), size: datos.length });
            }
            const modificar = /^\/messages\/([^/]+)\/modify$/.exec(ruta);
            if (modificar) {
                m = busca(cuenta, decodeURIComponent(modificar[1]));
                if (!m) return responder(404, { error: { message: "not found", code: 404 } });
                for (const l of cuerpo?.addLabelIds ?? []) if (!m.etiquetas.includes(l)) m.etiquetas.push(l);
                m.etiquetas = m.etiquetas.filter(l => !(cuerpo?.removeLabelIds ?? []).includes(l));
                apuntar({ labelsAdded: [{ message: { id: m.gid, labelIds: cuerpo?.addLabelIds ?? [] } }], labelsRemoved: [{ message: { id: m.gid, labelIds: cuerpo?.removeLabelIds ?? [] } }] });
                return responder(200, comoMensaje(cuenta, m, "metadata"));
            }
            const papelera = /^\/messages\/([^/]+)\/trash$/.exec(ruta);
            if (papelera) {
                m = busca(cuenta, decodeURIComponent(papelera[1]));
                if (!m) return responder(404, { error: { message: "not found", code: 404 } });
                if (!m.etiquetas.includes("TRASH")) m.etiquetas.push("TRASH");
                apuntar({ labelsAdded: [{ message: { id: m.gid, labelIds: ["TRASH"] } }] });
                return responder(200, comoMensaje(cuenta, m, "metadata"));
            }
            const uno = /^\/messages\/([^/]+)$/.exec(ruta);
            if (uno) {
                m = busca(cuenta, decodeURIComponent(uno[1]));
                if (!m) return responder(404, { error: { message: "Requested entity was not found.", code: 404 } });
                estado.vistos.push(m.gid);
                return responder(200, comoMensaje(cuenta, m, u.searchParams.get("format") ?? "full"));
            }
            responder(404, { error: { message: `ruta de juguete desconocida: ${ruta}`, code: 404 } });
        });
    });

    await new Promise(r => servidor.listen(puerto, "127.0.0.1", r));
    const puertoReal = servidor.address().port;
    log("Gmail de juguete escuchando", { puerto: puertoReal, cuentas: porToken.size });

    return {
        puerto: puertoReal,
        url: `http://127.0.0.1:${puertoReal}`,
        estado,
        /** Añade un mensaje a la cuenta y lo apunta en el historial, como un correo que llega. */
        nuevo({ token, gid, hilo, etiquetas, fecha, fuente }) {
            const cuenta = porToken.get(token);
            if (!cuenta) throw new Error(`no hay cuenta de juguete con el token ${token}`);
            const e = nuevoEstadoMensaje({ gid, hilo, etiquetas, fecha, fuente });
            cuenta.mensajes.set(e.gid, e);
            apuntar({ messagesAdded: [{ message: { id: e.gid, threadId: e.hilo, labelIds: e.etiquetas } }] });
            return e.gid;
        },
        /** Quita un mensaje (como un borrado que el historial cuenta). */
        quitar({ token, gid }) {
            const cuenta = porToken.get(token);
            cuenta?.mensajes.delete(gid);
            apuntar({ messagesDeleted: [{ message: { id: gid } }] });
        },
        /** Cambia las etiquetas de un mensaje sin pasar por la API (lo que hace el dueño en su móvil). */
        ponerEtiquetas({ token, gid, etiquetas }) {
            const m = busca(porToken.get(token), gid);
            const antes = [...m.etiquetas];
            m.etiquetas = [...etiquetas];
            apuntar({
                labelsAdded: [{ message: { id: gid, labelIds: etiquetas.filter(l => !antes.includes(l)) } }],
                labelsRemoved: [{ message: { id: gid, labelIds: antes.filter(l => !etiquetas.includes(l)) } }]
            });
        },
        /** Cambia el cupo del juguete (o lo quita con `null`), con las marcas a cero: la ventana se ha soltado. */
        ponerCuota,
        /** El `historyId` de ahora (lo que devuelve `profile`). */
        historyId: () => String(estado.historialId),
        // Si una conexión se queda abierta (un `fetch` a medias), no se espera para siempre: se cortan y se cierra.
        cerrar: () => new Promise(r => {
            const aLaFuerza = setTimeout(() => servidor.closeAllConnections?.(), 2000);
            aLaFuerza.unref?.();
            servidor.close(() => {
                clearTimeout(aLaFuerza);
                r();
            });
        })
    };
}
