// La sincronización: tener en la copia local todo el correo de las cuentas, al día.
//
//   Gmail ──users.history.list desde el último historyId──┐
//                                                         ├──► almacén (mensajes nuevos, etiquetas, borrados)
//   IMAP  ──UIDNEXT + flags + IDLE (CONDSTORE si lo hay)──┘         │
//                                                                   └──► eventos (correo nuevo, para las ventanas y el avisador)
//
// - Gmail no tiene IDLE: se pregunta por su historial cada pocos segundos (una llamada barata que casi siempre vuelve vacía) y,
//   al volver a la web, se pregunta enseguida. Si el `historyId` es tan viejo que Google ya no lo conoce, se vuelve a traer la
//   ventana entera: mejor eso que quedarse sin ver correo para siempre.
// - **La cuota de Gmail se cuida**: es por usuario y la comparten la web del correo, el avisador y los agentes, así que las peticiones van de
//   pocas en pocas (`loteGmail`), el cupo de `cuota.mjs` las separa en el tiempo y un 403 de cuota o un 429 paran la cuenta con una
//   espera creciente con azar, no con el reloj de 15 s. Los cuerpos, poco a poco (`cuerposGmailPorPasada`): primero los metadatos.
// - IMAP va por carpetas, como cualquier cliente: se guarda `UIDVALIDITY` y `UIDNEXT` de cada una. Si el servidor cambia la
//   numeración (`UIDVALIDITY`), se tira lo de esa carpeta y se vuelve a traer; si no, se piden los UID nuevos (`uid_next:*`) y,
//   en la misma pasada, las banderas de los últimos (un correo leído en el móvil tiene que salir leído aquí) y qué se borró.
//   Con `CONDSTORE`/`QRESYNC` se pregunta solo por lo que cambió desde el `MODSEQ` guardado.
// - Los cuerpos se bajan en una cola aparte, de los nuevos a los viejos: lo que se ve en una búsqueda se puede leer sin esperar al
//   proveedor, y un buzón enorme no bloquea la llegada de lo de hoy. Los adjuntos se bajan al pedirlos, no antes.
// - `IDLE` da el «llega ahora mismo»: una sesión por cuenta IMAP vigila la entrada y, **en cuanto el servidor dice algo** (correo
//   nuevo, uno borrado o uno marcado en otro cliente: `EXISTS`, `EXPUNGE`, `FETCH`), se hace una pasada de la entrada (sin esperar
//   a que acabe la ventana del IDLE) en una conexión aparte. Los avisos juntan las ráfagas (`agruparMs`) y las pasadas nunca se
//   solapan: lo que llega durante una pasada pide otra después. Al (re)entrar en IDLE se hace una pasada también: lo que llegó
//   mientras la sesión no estaba se ve igual. Si la conexión se cae o se queda muda, se reconecta con una espera creciente (nada de
//   martillear al servidor); y un servidor que no anuncia IDLE se sincroniza con un reloj corto de la entrada (`cadaSinIdleMs`).
//   Lo que no está en la entrada (otras carpetas) lo ve la pasada entera del reloj (`cadaMs`).
// - Gmail por API se entera preguntando por el historial (`cadaGmailMs`): tarda lo que dure ese reloj (15 s), no más.
// - Cada pasada que encuentra correo nuevo emite `correo_nuevo` (con su aviso); si encuentra lo que **cambió o se borró** en otro
//   sitio, emite `correo_cambiado` (sin aviso: un borrado no es una noticia para el iPhone). Cada cosa, una sola vez.
//
// Sin dependencias.

import { corto, direccionesDeTexto } from "./almacen.mjs";
import { nombreDeCabecera } from "./mime.mjs";
import { esperaCreciente } from "./cuota.mjs";

const DIA_MS = 86_400_000;
/** Las carpetas que no son de correo en Exchange (Microsoft 365), como en cualquier cliente. */
const EXCHANGE_SIN_CORREO =
    /^(Calendar|Calendario|Contacts|Contactos|Journal|Diario|Notes|Notas|Tasks|Tareas|Outbox|Bandeja de salida|Conversation History|Historial de conversaciones|Sync Issues|Problemas de sincronizaci[oó]n|RSS Feeds|Fuentes RSS)(\/.*)?$/i;

/** El uso de una carpeta IMAP por sus atributos (`\Sent`, `\Drafts`…), o por su nombre si el servidor no los da. */
export function usoDeCarpeta(ficha) {
    const atributos = (ficha?.atributos ?? []).map(a => String(a).toLowerCase());
    const nombre = String(ficha?.ruta ?? "").toLowerCase();
    if (atributos.includes("\\inbox") || nombre === "inbox" || nombre === "entrada") return "entrada";
    if (atributos.includes("\\sent") || /(^|\/)(sent|enviados|sent items|sent mail)$/.test(nombre)) return "enviados";
    if (atributos.includes("\\drafts") || /(^|\/)(drafts|borradores|borradores)$/.test(nombre)) return "borradores";
    if (atributos.includes("\\trash") || /(^|\/)(trash|deleted|papelera|deleted items|elementos eliminados)$/.test(nombre)) return "papelera";
    if (atributos.includes("\\junk") || /(^|\/)(junk|spam|correo no deseado|elementos de correo no deseado)$/.test(nombre)) return "spam";
    if (atributos.includes("\\archive") || /(^|\/)(archive|archivo|all mail|todos)$/.test(nombre)) return "archivo";
    if (atributos.includes("\\flagged")) return "destacados";
    return null;
}

/** Parte una lista en trozos de `n`. */
const trozos = (lista, n) => {
    const salida = [];
    for (let i = 0; i < lista.length; i += n) salida.push(lista.slice(i, i + n));
    return salida;
};

/**
 * Crea el sincronizador. Todo lo que puede tardar se puede cambiar (`opciones`) para las pruebas: la ventana, los topes y los
 * tiempos de cada motor.
 */
export function crearSincronizador({
    almacen, conectores, log = () => {},
    ventanaDias = 180, maxInicial = 3000, maxCarpetas = 40,
    cadaMs = 5 * 60_000, cadaGmailMs = 15_000,
    // La vigilancia (IDLE): cuánto dura cada sesión antes de renovarla (menos que los 29 min del RFC: así una conexión muerta
    // sin avisar cuesta como mucho esto), cuánto se junta una ráfaga de avisos en una sola pasada, cuánto espera el servidor
    // para contestar al `DONE` (pasado el plazo se corta la conexión) y la espera de las reconexiones (creciente, con azar: base y
    // tope; una sesión que dura `sesionEstableMs` empieza de cero).
    vigilarMs = 10 * 60_000, agruparMs = 300, plazoDoneMs = 30_000,
    reintentoBaseMs = 15_000, reintentoMaxMs = 5 * 60_000, sesionEstableMs = 60_000,
    // Sin IDLE en el servidor, la entrada se mira con este reloj (la pasada entera sigue con el suyo, `cadaMs`).
    cadaSinIdleMs = 60_000,
    conIdle = true, lote = 50, cuerpoLote = 25, cuerpoTope = 1024 * 1024,
    // Gmail: pocas peticiones a la vez (el cupo de `cuota.mjs` ya las separa en el tiempo) y los cuerpos poco a poco. La cuota es
    // por usuario y la comparten la web del correo, el avisador y los agentes: la primera sincronización de verdad hizo 155 rechazos en 5
    // minutos por ir a saco, y puede dejar sin Gmail a lo de siempre.
    loteGmail = 4, cuerposGmailPorPasada = 5,
    // `cuotaBaseMs` es a la vez el mínimo de la espera: siempre crece desde ahí, y `cuotaMaxMs` la corta.
    cuotaBaseMs = 30_000, cuotaMaxMs = 15 * 60_000, azar = Math.random,
    motor = null
} = {}) {
    if (!almacen) throw new Error("crearSincronizador: falta el almacén");
    if (!conectores) throw new Error("crearSincronizador: faltan los conectores");

    /** cuenta → { corriendo: Promise|null, ultimo, error, motor } */
    const estado = new Map();
    /** cuenta → promesa de la pasada de cuerpos en curso */
    const cuerpos = new Map();
    /**
     * Los `c_` de los que ya se avisó hace poco. El mismo correo en dos cuentas (un Cco, una lista) llega dos veces, y en la puerta
     * eso sería dos avisos al iPhone del mismo correo: se avisa una vez (auditoría del PR #2, punto 2.1).
     */
    const avisados = new Map();
    /** Lo que un aviso así dura en la memoria: más que cualquier pasada, menos que volver a bajar la ventana entera. */
    const AVISO_MS = 30 * 60_000;
    /** Los ids que todavía no se han avisado (y los apunta). */
    const sinAvisar = ids => {
        const limite = ahora() - AVISO_MS;
        for (const [id, cuando] of avisados) if (cuando < limite) avisados.delete(id);
        const nuevos = [];
        for (const id of ids) {
            if (avisados.has(id)) continue;
            avisados.set(id, ahora());
            nuevos.push(id);
        }
        return nuevos;
    };

    /**
     * Lo que la puerta manda al iPhone (contrato §8). Su centinela (`puerta/src/avisos/centinela.ts`) solo interrumpe cuando los
     * `datos` de un evento traen `aviso: { titulo, cuerpo? }`, así que lo que se decide aquí es el texto: un correo nuevo, quién lo
     * manda y de qué; varios, cuántos y el asunto del más reciente. (`avisar: true` se queda por compatibilidad.)
     */
    const avisoDeNuevos = ids => {
        const reciente = almacen.masRecienteDe(ids);
        if (!reciente) return null;
        const limpio = texto => String(texto ?? "").replace(/\s+/g, " ").trim();
        const asunto = limpio(reciente.asunto);
        const cuerpo = asunto || limpio(reciente.extracto).slice(0, 120);
        if (ids.length === 1) {
            const remitente = limpio(reciente.de_nombre) || limpio(reciente.de_correo);
            return { titulo: remitente || cuerpo || "Correo nuevo", ...(cuerpo ? { cuerpo } : {}) };
        }
        return { titulo: `${ids.length} correos nuevos`, ...(cuerpo ? { cuerpo } : {}) };
    };
    let parado = true;
    const relojes = new Set();
    const idle = new Map();
    /** cuenta → lo que para su reloj: las cuentas que se siguen (las del arranque y las que se dan de alta después). */
    const seguidas = new Map();
    let motorDelServicio = motor;
    let mimeDelServicio = null;

    const ahora = () => Date.now();
    const anotar = (cuenta, cambios) => {
        const previo = estado.get(cuenta) ?? {};
        estado.set(cuenta, { ...previo, ...cambios });
    };

    /** El analizador de MIME, cargado la primera vez que hace falta. */
    async function mime() {
        if (!mimeDelServicio) mimeDelServicio = await import("./mime.mjs");
        return mimeDelServicio;
    }

    /** El motor (para las reglas y para saber qué hacer al llegar correo); se puede poner después de arrancar. */
    function ponerMotor(m) {
        motorDelServicio = m;
    }

    function unReloj(cada, fn) {
        // `setTimeout` encadenado y no `setInterval`: una pasada lenta no se solapa consigo misma.
        let vivo = true;
        let t = null;
        const tanda = async () => {
            if (!vivo) return;
            try {
                await fn();
            } catch (e) {
                log("una pasada de sincronización falló", { error: e.message });
            }
            if (!vivo) return;
            t = setTimeout(tanda, cada);
            t.unref?.();
        };
        t = setTimeout(tanda, cada);
        t.unref?.();
        const pararlo = () => {
            vivo = false;
            if (t) clearTimeout(t);
            relojes.delete(pararlo);
        };
        relojes.add(pararlo);
        return pararlo;
    }

    // --- Gmail -------------------------------------------------------------------------------------------------------

    /** Guarda la ficha de un mensaje de Gmail a partir de sus metadatos (`format=metadata`). */
    function filaDeGmail(cuenta, m) {
        const cab = nombre => m.payload?.headers?.find(h => h.name.toLowerCase() === nombre)?.value ?? null;
        const etiquetas = m.labelIds ?? [];
        const usos = etiquetas.map(l => gmailUsos[l]).filter(Boolean);
        return {
            id: `${cuenta.id}.g.${m.id}`,
            cuenta: cuenta.id,
            hilo: m.threadId ?? m.id,
            gid: m.id,
            asunto: cab("subject") ?? "",
            de_nombre: partirDe(cab("from")).nombre,
            de_correo: partirDe(cab("from")).correo,
            para: m.payload?.headers?.find(h => h.name.toLowerCase() === "to")?.value ?? null,
            cc: m.payload?.headers?.find(h => h.name.toLowerCase() === "cc")?.value ?? null,
            // El `Reply-To`: a quién va «responder». Sin la cabecera es `""` (= «no lo trae»); `null` queda para «no se sabe».
            responder_a: cab("reply-to") ?? "",
            fecha: Number(m.internalDate ?? ahora()),
            extracto: String(m.snippet ?? "").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"),
            leido: !etiquetas.includes("UNREAD"),
            destacado: etiquetas.includes("STARRED"),
            con_adjuntos: (m.payload?.parts ?? []).some(p => p.filename) ? 1 : 0,
            tamano: Number(m.sizeEstimate ?? 0) || null,
            carpetas: etiquetas,
            usos,
            ruta: etiquetas.find(l => gmailUsos[l] === "entrada") ?? "INBOX",
            message_id: cab("message-id"),
            referencias: cab("references"),
            en_respuesta: cab("in-reply-to")
        };
    }
    const gmailUsos = { INBOX: "entrada", SENT: "enviados", DRAFT: "borradores", SPAM: "spam", TRASH: "papelera", STARRED: "destacados" };

    /** Crea las filas de las carpetas (etiquetas) de una cuenta de Gmail. */
    async function carpetasDeGmail(cuenta, gmail) {
        const etiquetas = (await gmail.etiquetas()).filter(l => !["UNREAD", "IMPORTANT", "CHAT", "YELLOW_STAR"].includes(l.id) && !String(l.id).startsWith("CATEGORY_"));
        for (const l of etiquetas) {
            const uso = gmailUsos[l.id] ?? null;
            almacen.guardarCarpeta(cuenta.id, {
                // El nombre es el de siempre («Recibidos», «Enviados»…); la ruta sigue siendo la etiqueta de Gmail.
                ruta: l.id, nombre: uso ? nombreDeUso(uso, l.name) : l.name, uso, separador: "/",
                no_leidos: Number(l.messagesUnread ?? 0) || null
            });
        }
        return etiquetas;
    }

    /**
     * Los metadatos de un correo de Gmail, decidiendo qué hacer con el fallo: un 404 es un correo **borrado** (no está en el
     * buzón), así que no se reencola; lo demás, sí (se pierde nada). Antes se reencolaba todo, 404 incluidos, y hasta 500 ids
     * borrados se volvían a pedir cada 15 s: eso es parte de los 429 y de la cuota agotada (auditoría del 2026-11-30, punto 12).
     */
    async function metadatosDeGmail(cuenta, gmail, gid) {
        try {
            return { mensaje: await gmail.metadatos(gid) };
        } catch (e) {
            if (e?.estado === 404) {
                log("un correo de Gmail ya no está (404): no se reencola", { cuenta: cuenta.id, gid });
                return { borrado: true };
            }
            // **Un 403 de cuota (o un 429) no es «este correo no se puede leer»: es «Google dice que pare».** Se relanza para
            // que `sincronizar` haga lo que ya sabe hacer con él (espera creciente, `cuotaHasta` y la cuenta parada) y para que
            // la pasada no llegue a apuntar el `historyId`. Antes se tragaba aquí y el servicio seguía pidiendo a ritmo de cupo,
            // daba la ventana inicial por terminada y tiraba sin reintento lo que no cabía en la lista de pendientes: es el
            // estado que paró el prototipo el 2026-11-30 y que `/salud` no contaba (comprobación del prototipo, punto 1).
            if (e?.cuota) throw e;
            log("no pude leer los metadatos de un correo de Gmail", { cuenta: cuenta.id, gid, error: e.message });
            return { pendiente: true };
        }
    }

    /**
     * Cuántos metadatos de Gmail se pueden dejar pendientes a la vez. Antes eran 500 y lo que no cabía **se tiraba en silencio**
     * (los correos seguían en Gmail, pero la copia se quedaba a medias y sin aviso): ahora la lista es más grande y, cuando se
     * llena, la pasada **se para** en vez de perder el resto (comprobación del prototipo, punto 5.2).
     */
    const MAX_PENDIENTES = 2000;
    /** Se lanzó al llenarse la lista de pendientes: la pasada se corta y no se apunta el `historyId`. */
    class FalloPendientesLlenos extends Error {
        constructor(cuenta) {
            super(`la lista de metadatos pendientes de ${cuenta.id} está llena (${MAX_PENDIENTES}): la pasada se para para no perder el resto`);
            this.name = "FalloPendientesLlenos";
        }
    }

    /** Los mensajes de Gmail cuyos metadatos no se pudieron leer: se reintentan en la pasada siguiente (no se pierden). */
    const clavePendientes = cuenta => `gmail:pendientes:${cuenta.id}`;
    function anotarPendiente(cuenta, gid) {
        const ya = almacen.estado(clavePendientes(cuenta), []) ?? [];
        if (ya.includes(gid)) return;
        if (ya.length >= MAX_PENDIENTES) throw new FalloPendientesLlenos(cuenta);
        almacen.ponerEstado(clavePendientes(cuenta), [...ya, gid]);
        // La fecha del primero que se quedó esperando: para poder decir en `/salud` desde cuándo.
        if (!almacen.estado(`gmail:pendientes-desde:${cuenta.id}`)) {
            almacen.ponerEstado(`gmail:pendientes-desde:${cuenta.id}`, ahora());
        }
    }
    async function recuperarPendientes(cuenta, gmail, nuevos) {
        const gids = almacen.estado(clavePendientes(cuenta), []) ?? [];
        if (!gids.length) return;
        const quedan = [];
        for (const trozo of trozos(gids, loteGmail)) {
            const metas = await Promise.all(trozo.map(gid => metadatosDeGmail(cuenta, gmail, gid)));
            metas.forEach((r, i) => {
                if (r.pendiente) {
                    quedan.push(trozo[i]);
                    return;
                }
                if (!r.mensaje) return;
                const guardado = almacen.guardarMensaje(filaDeGmail(cuenta, r.mensaje));
                if (guardado.nuevo) nuevos.push(`${cuenta.id}.g.${r.mensaje.id}`);
            });
        }
        almacen.ponerEstado(clavePendientes(cuenta), quedan);
        if (quedan.length) log("siguen sin metadatos algunos correos de Gmail", { cuenta: cuenta.id, cuantos: quedan.length });
    }

    /** La primera vez de una cuenta de Gmail: se trae la ventana de correo y, si acaba entera, se apunta su `historyId`. */
    async function inicialGmail(cuenta) {
        const gmail = conectores.gmail(cuenta);
        const perfil = await gmail.perfil();
        if (perfil.emailAddress && perfil.emailAddress !== cuenta.correo) almacen.guardarCuenta({ ...cuenta, correo: perfil.emailAddress });
        await carpetasDeGmail(cuenta, gmail);
        const q = `newer_than:${ventanaDias}d`;
        let pagina;
        let traidos = 0;
        let cortada = false;
        const nuevos = [];
        try {
            do {
                const r = await gmail.buscar({ q, pageToken: pagina, maxResults: 500 });
                const ids = (r?.messages ?? []).map(m => m.id);
                let consumidos = 0;
                for (const trozo of trozos(ids, loteGmail)) {
                    const metas = await Promise.all(trozo.map(gid => metadatosDeGmail(cuenta, gmail, gid)));
                    consumidos += trozo.length;
                    metas.forEach((meta, i) => {
                        if (meta.pendiente) {
                            anotarPendiente(cuenta, trozo[i]);
                            return;
                        }
                        if (!meta.mensaje) return;
                        const m = meta.mensaje;
                        const antes = almacen.mensaje(`${cuenta.id}.g.${m.id}`);
                        const r2 = almacen.guardarMensaje(filaDeGmail(cuenta, m));
                        if (r2.nuevo && !antes) nuevos.push(almacen.mensaje(`${cuenta.id}.g.${m.id}`)?.id_c ?? `${cuenta.id}.g.${m.id}`);
                        traidos += 1;
                    });
                    // El tope, **por correo y no por página**: antes se miraba al final de cada página de 500, así que se
                    // bajaban hasta 499 más de los que decía `maxInicial` (comprobación del prototipo, punto 3.1). Y una
                    // ventana que cabe justa **no** se da por cortada: solo lo está si queda algo por traer.
                    if (traidos >= maxInicial) {
                        cortada = consumidos < ids.length || Boolean(r?.nextPageToken);
                        break;
                    }
                }
                if (cortada) break;
                pagina = r?.nextPageToken;
                if (!pagina) break;
            } while (pagina);
        } catch (e) {
            // La lista de pendientes se llenó: se para la ventana aquí (sin `historyId`) en vez de perder los que faltan.
            if (!(e instanceof FalloPendientesLlenos)) throw e;
            log(e.message, { cuenta: cuenta.id, traidos });
            cortada = true;
        }
        if (cortada) {
            // **Sin `historyId`**: lo que pasa de `maxInicial` no se ha bajado, y el incremental de la pasada siguiente
            // empezaría por delante de lo que falta, así que no se bajaría **nunca** y sin aviso (auditoría del 2026-11-30,
            // punto 12). Sin él, la próxima pasada vuelve a empezar la ventana: los que ya están se actualizan (no se
            // duplican) y esto se dice en el journal y en `/salud` hasta que se termine la ventana.
            almacen.ponerEstado(`gmail:inicial-cortada:${cuenta.id}`, { cuando: ahora(), traidos, maxInicial, pendientes: pendientesDe(cuenta) });
            log("la primera sincronización de Gmail no cupo: no se apunta el historyId y la próxima pasada vuelve a empezar la " +
                "ventana (lo que ya está no se duplica; lo que falta no se pierde). Si no termina nunca, sube " +
                "ATENEA_CORREO_MAX_INICIAL o baja la ventana en días", { cuenta: cuenta.id, correos: traidos, maxInicial });
            return { nuevos, inicial: true, cortada: true };
        }
        // El historyId, al final: si algo falla a mitad, la próxima pasada vuelve a traer la ventana en vez de perderla.
        almacen.ponerEstado(`gmail:historial:${cuenta.id}`, perfil.historyId ?? null);
        almacen.ponerEstado(`gmail:inicial-cortada:${cuenta.id}`, null);
        log("primera sincronización de Gmail", { cuenta: cuenta.id, correos: traidos });
        return { nuevos, inicial: true };
    }

    /** El incremental de Gmail: lo que ha cambiado desde el `historyId` guardado. */
    async function incrementalGmail(cuenta) {
        const gmail = conectores.gmail(cuenta);
        let desde = almacen.estado(`gmail:historial:${cuenta.id}`);
        if (!desde) return inicialGmail(cuenta);
        const nuevos = [];
        const cambios = { borrados: 0, cambiados: 0 };
        await recuperarPendientes(cuenta, gmail, nuevos);
        let pagina;
        let ultimo = desde;
        let quedan = true;
        while (quedan) {
            let r;
            try {
                r = await gmail.historial({ desde, pageToken: pagina });
            } catch (e) {
                // 404: el historial que pide es tan viejo que Google ya no lo guarda. Se vuelve a traer la ventana.
                if (e.estado === 404) {
                    log("el historyId de Gmail es viejo: se trae la ventana entera", { cuenta: cuenta.id, desde });
                    almacen.ponerEstado(`gmail:historial:${cuenta.id}`, null);
                    return inicialGmail(cuenta);
                }
                throw e;
            }
            const añadidos = new Set();
            for (const h of r?.history ?? []) {
                for (const x of h.messagesAdded ?? []) añadidos.add(x.message.id);
                for (const x of h.messagesDeleted ?? []) {
                    if (almacen.borrarMensaje(`${cuenta.id}.g.${x.message.id}`)) cambios.borrados += 1;
                }
                for (const x of h.labelsAdded ?? []) añadidos.add(x.message.id);
                for (const x of h.labelsRemoved ?? []) añadidos.add(x.message.id);
            }
            for (const trozo of trozos([...añadidos], loteGmail)) {
                const metas = await Promise.all(trozo.map(gid => metadatosDeGmail(cuenta, gmail, gid)));
                metas.forEach((meta, i) => {
                    if (meta.pendiente) {
                        anotarPendiente(cuenta, trozo[i]);
                        return;
                    }
                    if (!meta.mensaje) return;
                    const id = `${cuenta.id}.g.${meta.mensaje.id}`;
                    const antes = almacen.mensaje(id);
                    const fila = filaDeGmail(cuenta, meta.mensaje);
                    const r2 = almacen.guardarMensaje(fila);
                    if (r2.nuevo) nuevos.push(id);
                    // Lo que ya estaba y ha cambiado de leído, destacado o etiquetas (en el móvil, en la web de Gmail…).
                    else if (antes && (Boolean(antes.leido) !== fila.leido || Boolean(antes.destacado) !== fila.destacado ||
                        [...(antes.carpetas ?? [])].sort().join("\n") !== [...fila.carpetas].sort().join("\n"))) cambios.cambiados += 1;
                });
            }
            ultimo = r?.historyId ?? ultimo;
            pagina = r?.nextPageToken;
            if (!pagina) quedan = false;
        }
        almacen.ponerEstado(`gmail:historial:${cuenta.id}`, ultimo);
        return { nuevos, cambios, inicial: false };
    }

    // --- IMAP --------------------------------------------------------------------------------------------------------

    /** Las carpetas de una cuenta IMAP, con su uso (las que no son de correo se quedan fuera). */
    async function prepararCarpetas(cuenta, cli) {
        const lista = await cli.carpetas();
        const buenas = [];
        const enElServidor = new Set();
        for (const f of lista) {
            if (EXCHANGE_SIN_CORREO.test(f.ruta)) continue;
            const uso = usoDeCarpeta(f);
            // Las etiquetas de Gmail por IMAP ([Gmail]/Todos, [Gmail]/Spam…) no se traen: la cuenta de Gmail va por su API.
            if (cuenta.tipo === "imap" && /\[Gmail\]/i.test(f.ruta) && uso !== "entrada") continue;
            enElServidor.add(f.ruta);
            almacen.guardarCarpeta(cuenta.id, { ruta: f.ruta, nombre: uso ? nombreDeUso(uso, f.nombre) : f.nombre, uso, separador: f.separador });
            buenas.push({ ...f, uso });
        }
        // Una carpeta renombrada o borrada deja de estar: se quita de la copia (si no, el correo se duplica y quedan fantasmas).
        for (const c of almacen.carpetas(cuenta.id)) {
            if (enElServidor.has(c.ruta)) continue;
            for (const f of almacen.idsDeCarpeta(cuenta.id, c.ruta)) {
                const fila = almacen.mensaje(f.id);
                const otras = (fila?.carpetas ?? []).filter(r => r !== c.ruta);
                if (!otras.length) {
                    almacen.borrarMensaje(f.id);
                    continue;
                }
                almacen.actualizarMensaje(f.id, {
                    carpetas: JSON.stringify(otras),
                    // Si estaba en la carpeta que ya no existe, su UID allí ya no vale: se vuelve a bajar si hace falta.
                    ...(fila.ruta === c.ruta ? { ruta: otras[0], uid: null } : {})
                });
            }
            almacen.borrarCarpeta(cuenta.id, c.ruta);
            log("carpeta que ya no está en el servidor: se quita de la copia", { cuenta: cuenta.id, ruta: c.ruta });
        }
        // Primero la entrada y las de siempre; luego las demás, y solo hasta el tope (una cuenta con 200 carpetas no se sincroniza).
        const orden = f => ["entrada", "enviados", "borradores", "papelera", "archivo", "spam", "destacados"].indexOf(f.uso ?? "") + 1 || 99;
        return buenas.sort((a, b) => orden(a) - orden(b) || a.ruta.localeCompare(b.ruta)).slice(0, maxCarpetas);
    }
    const NOMBRE_USO = { entrada: "Recibidos", enviados: "Enviados", borradores: "Borradores", papelera: "Papelera", spam: "Spam", archivo: "Archivo", destacados: "Destacados" };
    const nombreDeUso = (uso, nombre) => (NOMBRE_USO[uso] ?? nombre);

    /** La ficha de un mensaje de IMAP a partir de sus cabeceras, para guardarlo sin el cuerpo. */
    function filaDeImap(cuenta, ruta, uso, msg) {
        const cab = n => msg.cabeceras?.[n.toLowerCase()] ?? null;
        const { nombre, correo } = partirDe(cab("from"));
        const refs = String(cab("references") ?? "").match(/<[^>]+>/g) ?? [];
        const messageId = cab("message-id");
        return {
            id: `${cuenta.id}.${cortoDe(ruta)}.${msg.uid}`,
            cuenta: cuenta.id,
            hilo: refs[0] ?? cab("in-reply-to") ?? messageId ?? `${cuenta.id}.${cortoDe(ruta)}.${msg.uid}`,
            ruta, uid: msg.uid,
            asunto: cab("subject") ?? "",
            de_nombre: nombre, de_correo: correo,
            para: cab("to"), cc: cab("cc"),
            // El `Reply-To`: a quién va «responder». Sin la cabecera es `""` (= «no lo trae»); `null` queda para «no se sabe».
            responder_a: cab("reply-to") ?? "",
            // La fecha: la que da el servidor (INTERNALDATE) o, si no, la de la cabecera `Date`; nunca «ahora» si se sabe.
            fecha: msg.fecha ?? fechaDeCabecera(cab("date")) ?? ahora(),
            extracto: "",
            leido: (msg.flags ?? []).includes("\\Seen"),
            destacado: (msg.flags ?? []).includes("\\Flagged"),
            tamano: msg.tamano ?? null,
            carpetas: [ruta],
            usos: uso ? [uso] : [],
            message_id: messageId,
            referencias: refs,
            en_respuesta: cab("in-reply-to")
        };
    }

    const cortoDe = ruta => corto(ruta);

    /**
     * Guarda lo que se ha traído de una carpeta sin duplicar lo que ya está: si esa carpeta ya tiene una fila con ese UID —un
     * `mover` deja la fila apuntando ya al destino, con el id de antes—, se actualiza esa fila en vez de crear otra con id nuevo.
     */
    function guardarDeImap(cuenta, ruta, fila) {
        const previa = almacen.porRutaUid(cuenta.id, ruta, fila.uid);
        if (previa && previa.id !== fila.id) {
            almacen.actualizarMensaje(previa.id, {
                ruta, uid: fila.uid, carpetas: JSON.stringify(fila.carpetas),
                leido: fila.leido, destacado: fila.destacado, ...(fila.tamano !== null ? { tamano: fila.tamano } : {})
            });
            log("adoptada la fila de un correo que ya estaba en esa carpeta", { cuenta: cuenta.id, id: previa.id, ruta, uid: fila.uid });
            return { id: previa.id, nuevo: false };
        }
        return { ...almacen.guardarMensaje(fila), id: fila.id };
    }

    /** Una carpeta de una cuenta IMAP: lo nuevo, las banderas y lo borrado. */
    async function pasadaCarpeta(cuenta, cli, ficha, { nuevos, cambios }) {
        const guardada = almacen.carpetas(cuenta.id).find(c => c.ruta === ficha.ruta) ?? {};
        const sel = await cli.abrir(ficha.ruta, { escritura: false });
        const cabeceras = ["From", "To", "Cc", "Reply-To", "Subject", "Date", "Message-ID", "References", "In-Reply-To"];
        const primeraVez = !guardada.uid_validez;
        const cambioDeNumeracion = !primeraVez && guardada.uid_validez !== sel.uidValidez;
        if (primeraVez || cambioDeNumeracion) {
            // Primera vez, o el servidor ha cambiado la numeración de la carpeta (`UIDVALIDITY`): los UID de antes ya no significan
            // nada, así que se tira lo de esa carpeta y se trae la ventana otra vez. En el cambio **no se anuncia cada correo como
            // nuevo**: son los mismos de antes con otro número, y de golpe eran hasta `maxInicial` eventos «nuevo» (3.000), con sus
            // reglas y sus avisos, que no son correo nuevo (auditoría del 2026-11-30).
            for (const f of almacen.idsDeCarpeta(cuenta.id, ficha.ruta)) almacen.borrarMensaje(f.id);
            const desde = new Date(ahora() - ventanaDias * DIA_MS);
            const uids = (await cli.buscar({ desde })).slice(-maxInicial);
            let recuperados = 0;
            for (const trozo of trozos(uids, lote)) {
                const mensajes = await cli.traer(trozo, { cabeceras, flags: true, tamano: true });
                for (const m of mensajes) {
                    const r = guardarDeImap(cuenta, ficha.ruta, filaDeImap(cuenta, ficha.ruta, ficha.uso, m));
                    if (r.nuevo) recuperados += 1;
                    if (!cambioDeNumeracion && r.nuevo && ficha.uso === "entrada") nuevos.push(r.id);
                }
            }
            almacen.guardarCarpeta(cuenta.id, { ruta: ficha.ruta, uid_validez: sel.uidValidez, uid_next: sel.uidNext, mod_seq: sel.modseq ?? null });
            if (cambioDeNumeracion) {
                log("la numeración de la carpeta cambió: se vuelve a traer sin anunciar cada correo como nuevo", {
                    cuenta: cuenta.id, carpeta: ficha.ruta, recuperados
                });
            } else {
                log("carpeta sincronizada por primera vez", { cuenta: cuenta.id, carpeta: ficha.ruta, mensajes: uids.length });
            }
            return;
        }
        // Lo nuevo: desde el último UID que se trajo.
        const desdeUid = Number(guardada.uid_next ?? 1);
        const nuevosUids = (await cli.buscar({ uids: `${desdeUid}:*` })).filter(u => u >= desdeUid);
        for (const trozo of trozos(nuevosUids, lote)) {
            const mensajes = await cli.traer(trozo, { cabeceras, flags: true, tamano: true });
            for (const m of mensajes) {
                const r = guardarDeImap(cuenta, ficha.ruta, filaDeImap(cuenta, ficha.ruta, ficha.uso, m));
                if (r.nuevo && ficha.uso === "entrada") nuevos.push(r.id);
            }
        }
        // Las banderas de los últimos: leído, destacado o borrado en otro cliente.
        const vivos = new Set(await cli.buscar({ criterio: "ALL" }));
        const nuestros = almacen.idsDeCarpeta(cuenta.id, ficha.ruta);
        const recientes = nuestros.filter(x => x.uid !== null).sort((a, b) => b.uid - a.uid);
        for (const trozo of trozos(recientes.slice(0, 300).map(x => x.uid), lote)) {
            const banderas = await cli.traer(trozo, { cabeceras: [], flags: true, tamano: false });
            for (const m of banderas) {
                const id = `${cuenta.id}.${cortoDe(ficha.ruta)}.${m.uid}`;
                const previo = almacen.mensaje(id) ?? almacen.porRutaUid(cuenta.id, ficha.ruta, m.uid);
                if (!previo) continue;
                const leido = (m.flags ?? []).includes("\\Seen");
                const destacado = (m.flags ?? []).includes("\\Flagged");
                if (leido !== previo.leido || destacado !== previo.destacado) {
                    almacen.actualizarMensaje(previo.id, { leido, destacado });
                    cambios.cambiados += 1;
                }
            }
        }
        // Lo que ya no está en el servidor (borrado desde otro cliente).
        for (const nuestro of nuestros) {
            if (!vivos.has(nuestro.uid) && nuestro.uid !== null && almacen.borrarMensaje(nuestro.id)) cambios.borrados += 1;
        }
        almacen.guardarCarpeta(cuenta.id, {
            ruta: ficha.ruta, uid_validez: sel.uidValidez, uid_next: sel.uidNext, mod_seq: sel.modseq ?? null,
            no_leidos: sel.existencias !== undefined && sel.no_leidos !== undefined ? sel.no_leidos : undefined
        });
    }

    /** Una pasada de una cuenta IMAP: abrir, carpetas, lo nuevo y lo borrado. */
    async function pasadaImap(cuenta, { soloEntrada = false } = {}) {
        const cli = await conectores.imap(cuenta);
        const nuevos = [];
        const cambios = { borrados: 0, cambiados: 0 };
        try {
            const carpetas = await prepararCarpetas(cuenta, cli);
            for (const f of carpetas) {
                // `soloEntrada`: lo que pide la vigilancia (que solo mira la entrada); el reloj de 5 min hace las demás.
                if (soloEntrada && f.uso !== "entrada") continue;
                try {
                    await pasadaCarpeta(cuenta, cli, f, { nuevos, cambios });
                } catch (e) {
                    log("no pude sincronizar una carpeta", { cuenta: cuenta.id, carpeta: f.ruta, error: e.message });
                }
            }
        } finally {
            await cli.cerrar();
        }
        return { nuevos, cambios, inicial: false };
    }

    // --- cuerpos -----------------------------------------------------------------------------------------------------

    /** Baja los cuerpos que faltan de una cuenta (los nuevos primero, hasta `cuerpoLote`; en Gmail, pocos por pasada). */
    async function bajarCuerpos(cuenta) {
        if (cuerpos.has(cuenta.id)) return cuerpos.get(cuenta.id);
        const tarea = (async () => {
            // En Gmail cada cuerpo es una petición de 5 unidades de cuota que se comparte con lo de siempre: se bajan de pocos en
            // pocos (y el que se pide al leerlo se baja igual). En IMAP no hay cuota que cuidar.
            const limite = cuenta.tipo === "gmail" ? Math.min(cuerpoLote, cuerposGmailPorPasada) : cuerpoLote;
            const pendientes = almacen.sinCuerpo({ cuenta: cuenta.id, limite, tope: cuerpoTope });
            if (!pendientes.length) return 0;
            const { analizar } = await mime();
            let n = 0;
            let cli = null;
            try {
                for (const f of pendientes) {
                    try {
                        let fuente;
                        if (cuenta.tipo === "gmail") fuente = await conectores.gmail(cuenta).fuente(f.gid);
                        else {
                            if (!cli) cli = await conectores.imap(cuenta);
                            if (f.ruta) await cli.abrir(f.ruta, { escritura: false });
                            fuente = await cli.fuente(f.uid);
                        }
                        if (!fuente?.length) {
                            almacen.actualizarMensaje(f.id, { cuerpo_ok: 1, extracto: "" });
                            continue;
                        }
                        const analizado = analizar(fuente);
                        const adjuntos = (analizado.adjuntos ?? []).map(a => ({
                            indice: a.indice, nombre: a.nombre, tipo: a.tipo, tamano: a.tamano,
                            ...(a.incrustado ? { enLinea: true } : {}), ...(a.contenidoId ? { contenidoId: a.contenidoId } : {})
                        }));
                        const texto = analizado.texto ?? "";
                        almacen.actualizarMensaje(f.id, {
                            cuerpo_texto: texto, cuerpo_html: analizado.html ?? null, adjuntos: JSON.stringify(adjuntos),
                            extracto: texto.replace(/\s+/g, " ").trim().slice(0, 220), cuerpo_ok: 1,
                            con_adjuntos: adjuntos.some(a => !a.enLinea) ? 1 : 0,
                            ...(analizado.asunto ? { asunto: analizado.asunto } : {})
                        });
                        n += 1;
                    } catch (e) {
                        log("no pude bajar un cuerpo", { cuenta: cuenta.id, id: f.id, error: e.message });
                    }
                }
            } finally {
                await cli?.cerrar();
            }
            return n;
        })();
        cuerpos.set(cuenta.id, tarea);
        try {
            return await tarea;
        } finally {
            cuerpos.delete(cuenta.id);
        }
    }

    // --- la pasada de una cuenta -------------------------------------------------------------------------------------

    /** Una pasada completa de una cuenta: lo nuevo del proveedor, los eventos y los cuerpos que falten. */
    async function pasadaCuenta(cuenta, { soloEntrada = false } = {}) {
        if (cuenta.tipo !== "gmail" && cuenta.tipo !== "imap") {
            log("cuenta de un tipo que este servidor no sabe sincronizar", { cuenta: cuenta.id, tipo: cuenta.tipo });
            return { nuevos: [] };
        }
        const { nuevos: internos, cambios } = cuenta.tipo === "gmail" ? await incrementalGmail(cuenta) : await pasadaImap(cuenta, { soloEntrada });
        // Lo que sale de aquí habla ya en los ids del contrato (§6): el de dentro no sale del servidor. Un id que ya no está en la
        // copia (lo adoptó la fila del mismo correo al volver de otra carpeta) no se puede traducir, así que se calla: antes se
        // colaba tal cual y el aviso llevaba un id interno que ya no existía (comprobación del PR #2, 2.8). Y dos copias del mismo
        // `c_` (dos correos que el contrato llama igual, o dos buzones) son un solo id para el aviso.
        const todos = [];
        for (const id of internos) {
            const idC = almacen.mensaje(id)?.id_c ?? null;
            if (idC && !todos.includes(idC)) todos.push(idC);
        }
        // El aviso, una sola vez por correo aunque esté en dos cuentas.
        const nuevos = sinAvisar(todos);
        if (nuevos.length) {
            // Contrato §8: el correo nuevo emite un evento que **pide aviso** (la puerta manda el aviso al iPhone: ninguna app
            // habla con Apple). Los ids son los `c_` del contrato §6, y `aviso` es lo que su centinela convierte en el aviso.
            const aviso = avisoDeNuevos(nuevos);
            almacen.anotarEvento({
                tipo: "correo_nuevo", cuenta: cuenta.id,
                datos: { ids: nuevos.slice(0, 200), cuantos: nuevos.length, avisar: true, ...(aviso ? { aviso } : {}) }
            });
            try {
                await motorDelServicio?.alLlegarCorreo?.(cuenta, nuevos);
            } catch (e) {
                log("las reglas de correo nuevo fallaron", { cuenta: cuenta.id, error: e.message });
            }
        }
        // Lo que cambió o se borró en otro sitio: las ventanas lo ven al momento. Es el estado el que cambia, no un reloj, así que
        // cada cambio sale en un solo evento; y no pide aviso (no es una noticia).
        if (cambios && (cambios.borrados || cambios.cambiados)) {
            almacen.anotarEvento({
                tipo: "correo_cambiado", cuenta: cuenta.id,
                datos: { cuantos: cambios.borrados + cambios.cambiados, borrados: cambios.borrados, cambiados: cambios.cambiados }
            });
        }
        await bajarCuerpos(cuenta);
        return { nuevos: todos };
    }

    /**
     * Sincroniza una cuenta ahora (si ya hay una pasada suya en marcha, espera a esa) y dice qué ha traído. Es lo que piden las
     * pruebas, el arranque y la ventana de la web al volver a ella.
     *
     * Si la cuenta está esperando por cuota (un 403 de Gmail o un 429), no se llama al proveedor: se contesta `esperando: true` con
     * lo que queda de espera. Así el reloj de 15 s no vuelve a insistir: la cuota es por usuario y la comparten la web del correo, el
     * avisador y los agentes.
     */
    async function sincronizar(cuentaId, { soloEntrada = false } = {}) {
        const cuenta = almacen.cuentas().find(c => c.id === cuentaId);
        if (!cuenta) throw new Error(`no hay la cuenta ${cuentaId}`);
        const enCurso = estado.get(cuentaId)?.corriendo;
        if (enCurso) {
            // Una pasada que solo mira la entrada no vale para quien pide la entera: espera a que acabe y hace la suya.
            if (!(estado.get(cuentaId).soloEntrada && !soloEntrada)) return enCurso;
            await enCurso.catch(() => {});
            return sincronizar(cuentaId, { soloEntrada });
        }
        const hasta = estado.get(cuentaId)?.cuotaHasta ?? 0;
        if (hasta > ahora()) return { nuevos: [], esperando: true, esperaMs: hasta - ahora() };
        const tarea = (async () => {
            const r = await pasadaCuenta(cuenta, { soloEntrada });
            anotar(cuentaId, { ultimo: ahora(), error: null, corriendo: null, soloEntrada: false, cuotaHasta: 0, intentosCuota: 0 });
            return r;
        })().catch(e => {
            const previo = estado.get(cuentaId)?.intentosCuota ?? 0;
            if (e?.cuota) {
                // 403 de cuota o 429: espera creciente con azar (y la de Google, si la dice). Nada de volver a los 15 s.
                const espera = e.reintentarDespues
                    ?? esperaCreciente({ intento: previo, baseMs: cuotaBaseMs, maxMs: cuotaMaxMs, minimoMs: cuotaBaseMs, azar });
                anotar(cuentaId, { ultimo: ahora(), error: e.message, corriendo: null, soloEntrada: false, cuotaHasta: ahora() + espera, intentosCuota: previo + 1 });
                log("Gmail pide esperar por cuota: la cuenta se para un rato", {
                    cuenta: cuentaId, esperaMs: espera, intento: previo + 1, error: e.message
                });
            } else {
                anotar(cuentaId, { ultimo: ahora(), error: e.message, corriendo: null, soloEntrada: false });
            }
            log("falló la sincronización de una cuenta", { cuenta: cuentaId, error: e.message });
            throw e;
        });
        anotar(cuentaId, { corriendo: tarea, soloEntrada });
        return tarea;
    }

    /** Sincroniza todas las cuentas (de una en una: los proveedores no son infinitos). */
    async function alDia(cuentaId = null) {
        const cuentas = cuentaId ? almacen.cuentas().filter(c => c.id === cuentaId) : almacen.cuentas();
        const salida = {};
        for (const c of cuentas) {
            try {
                const r = await sincronizar(c.id);
                salida[c.id] = r?.esperando ? { esperando: true, esperaMs: r.esperaMs } : { nuevos: r.nuevos.length };
            } catch (e) {
                salida[c.id] = { error: e.message };
            }
        }
        return salida;
    }

    // --- el bucle de IMAP IDLE ---------------------------------------------------------------------------------------

    /**
     * Mantiene un IDLE por cuenta IMAP: el correo nuevo (y lo borrado o marcado en otro sitio) llega al momento en vez de esperar al
     * reloj. La sesión en IDLE solo escucha; lo que oye pide una pasada de la entrada, que corre en otra conexión mientras el IDLE
     * sigue en marcha, así que no hay un hueco entre «terminé de mirar» y «vuelvo a escuchar» por donde se cuele un correo.
     */
    function vigilarCuenta(cuenta) {
        let vivo = true;
        let cli = null;
        let hecho = null;
        /** Caídas seguidas sin que la sesión llegara a ser estable: de ahí sale la espera de la reconexión. */
        let fallos = 0;
        let despertar = null;
        const dormir = ms => new Promise(resolver => {
            const reloj = setTimeout(() => {
                despertar = null;
                resolver();
            }, ms);
            despertar = () => {
                clearTimeout(reloj);
                despertar = null;
                resolver();
            };
        });

        // --- lo que pide el IDLE: una pasada de la entrada, con las ráfagas juntas y sin solaparse ---
        let agrupando = null;
        let enMarcha = false;
        let repetir = false;
        const correrPasadas = async () => {
            if (enMarcha) {
                repetir = true;
                return;
            }
            enMarcha = true;
            try {
                do {
                    repetir = false;
                    // Si hay una pasada en curso (el reloj, o la anterior) puede que ya haya mirado la entrada: se espera a que acabe y
                    // se hace otra, que empieza después del aviso.
                    const enCurso = estado.get(cuenta.id)?.corriendo;
                    if (enCurso) await enCurso.catch(() => {});
                    if (!vivo) return;
                    try {
                        await sincronizar(cuenta.id, { soloEntrada: true });
                    } catch (e) {
                        log("la pasada que pidió la vigilancia falló; el reloj la repetirá", { cuenta: cuenta.id, error: e.message });
                    }
                    if (repetir && vivo) await dormir(agruparMs);
                } while (repetir && vivo);
            } finally {
                enMarcha = false;
            }
        };
        const pedirPasada = () => {
            if (!vivo || agrupando) return;
            agrupando = setTimeout(() => {
                agrupando = null;
                correrPasadas();
            }, agruparMs);
        };

        const cerrarSesion = async () => {
            const sesion = cli;
            cli = null;
            try {
                await sesion?.cerrar();
            } catch {
                /* ya estaba */
            }
        };

        const ciclo = async () => {
            while (vivo) {
                const inicio = ahora();
                try {
                    cli = await conectores.imap(cuenta);
                    // Si han pedido parar mientras se conectaba: se suelta la sesión (LOGOUT) en vez de quedarse en IDLE con el
                    // servicio parado.
                    if (!vivo) return await cerrarSesion();
                    if (cli.capacidades && !cli.capacidades.has("IDLE")) {
                        // Sin IDLE no hay nada que esperar: la entrada se mira con un reloj corto (no con el de 5 min), y no se reintenta.
                        log("el servidor IMAP no anuncia IDLE: se mira la entrada con el reloj", { cuenta: cuenta.id, cadaMs: cadaSinIdleMs });
                        await cerrarSesion();
                        sinIdle(cuenta);
                        return;
                    }
                    const entrada = almacen.rutaDeUso(cuenta.id, "entrada") ?? "INBOX";
                    await cli.abrir(entrada, { escritura: false });
                    if (!vivo) return await cerrarSesion();
                    await cli.vigilar({
                        duranteMs: vigilarMs, plazoDoneMs, conMapa: false,
                        // Al entrar (y al reentrar tras una caída o al renovar la ventana) se mira la entrada: lo que llegó mientras no
                        // se escuchaba se ve igual. Y cada cosa que diga el servidor, también.
                        alEmpezar: () => {
                            anotar(cuenta.id, { vigilancia: "idle" });
                            pedirPasada();
                        },
                        alEvento: pedirPasada
                    });
                    const seguia = cli?.conectado === true;
                    await cerrarSesion();
                    if (!vivo) return;
                    // Se acabó la ventana y la conexión estaba bien: se vuelve a entrar sin más. Si el servidor se despidió o la
                    // conexión se cayó, es una caída como cualquier otra.
                    if (seguia) {
                        fallos = 0;
                        continue;
                    }
                    log("el servidor cerró la vigilancia; se reconecta", { cuenta: cuenta.id });
                } catch (e) {
                    if (!vivo) return;
                    if (/IDLE/i.test(String(e.message))) {
                        log("esta cuenta no puede vigilarse (IDLE): se mira la entrada con el reloj", { cuenta: cuenta.id, error: e.message });
                        await cerrarSesion();
                        sinIdle(cuenta);
                        return;
                    }
                    log("se cortó la vigilancia de una cuenta; se reintenta", { cuenta: cuenta.id, error: e.message });
                    await cerrarSesion();
                }
                // Caída: espera creciente con azar. Una sesión que aguantó (`sesionEstableMs`) no cuenta como fallo seguido.
                fallos = ahora() - inicio >= sesionEstableMs ? 1 : fallos + 1;
                const espera = esperaCreciente({ intento: fallos - 1, baseMs: reintentoBaseMs, maxMs: reintentoMaxMs, minimoMs: 1, azar });
                anotar(cuenta.id, { vigilancia: "reconectando" });
                await dormir(espera);
            }
        };
        // Al parar: `vivo = false` y se suelta el IDLE (`DONE`), para que `vigilar` vuelva y el propio bucle haga el LOGOUT
        // (`cli.cerrar()`). `parar()` espera a que el bucle termine: antes solo se apagaba la bandera y la sesión se quedaba
        // abierta en iCloud o en Microsoft 365 hasta que el proceso moría (auditoría del 2026-11-30).
        idle.set(cuenta.id, {
            parar: () => {
                vivo = false;
                if (agrupando) clearTimeout(agrupando);
                agrupando = null;
                despertar?.();
                try {
                    cli?.pararVigilancia?.();
                } catch {
                    /* la sesión ya no está */
                }
                return hecho ?? Promise.resolve();
            }
        });
        hecho = ciclo().catch(() => {});
    }

    /**
     * Una cuenta cuyo servidor no da IDLE: la pasada entera sigue con su reloj de siempre y la entrada se mira, además, con uno mucho
     * más corto. (La vigilancia lo avisó una vez y no vuelve a intentarlo.)
     */
    function sinIdle(cuenta) {
        anotar(cuenta.id, { vigilancia: "reloj" });
        const pararEntera = seguidas.get(cuenta.id);
        if (parado || !pararEntera) return;
        const pararEntrada = unReloj(cadaSinIdleMs, () => sincronizar(cuenta.id, { soloEntrada: true }));
        seguidas.set(cuenta.id, () => {
            pararEntera();
            pararEntrada();
        });
    }

    /**
     * Empieza a seguir una cuenta: una pasada ahora, su reloj y, si es IMAP, su vigilancia (IDLE). Es lo que hace el arranque con
     * cada cuenta, y lo que hace el alta por la API con la nueva: antes solo se hacía al arrancar, y una cuenta dada de alta por la
     * API no tenía ni reloj ni IDLE hasta reiniciar el servicio. Con la sincronización parada (o una cuenta que ya se sigue, o que
     * no es de un tipo que se sincronice) no hace nada. Devuelve si empezó.
     */
    function seguir(cuenta) {
        if (parado || !cuenta || seguidas.has(cuenta.id)) return false;
        if (cuenta.tipo !== "gmail" && cuenta.tipo !== "imap") return false;
        sincronizar(cuenta.id).catch(() => {});
        const pararReloj = unReloj(cuenta.tipo === "gmail" ? cadaGmailMs : cadaMs, () => sincronizar(cuenta.id));
        seguidas.set(cuenta.id, pararReloj);
        if (cuenta.tipo === "imap" && conIdle) vigilarCuenta(cuenta);
        return true;
    }

    /**
     * Deja de seguir una cuenta (la baja): su reloj se para y su IDLE se suelta (`DONE` y `LOGOUT`). Sin esto, la cuenta dada de
     * baja seguía con su sesión abierta en el proveedor y su reloj fallando cada pasada hasta reiniciar.
     */
    async function dejar(cuentaId) {
        seguidas.get(cuentaId)?.();
        seguidas.delete(cuentaId);
        const vigilancia = idle.get(cuentaId);
        idle.delete(cuentaId);
        await Promise.resolve(vigilancia?.parar()).catch(() => {});
    }

    /** Arranca los bucles: una pasada ahora, los relojes de cada motor y la vigilancia de las cuentas IMAP. */
    async function arrancar() {
        parado = false;
        const cuentas = almacen.cuentas();
        for (const cuenta of cuentas) seguir(cuenta);
        log("sincronización en marcha", { cuentas: cuentas.length, idle: conIdle });
    }

    /**
     * Para todo: relojes, vigilancias y pasadas en curso. Las sesiones IMAP en IDLE se sueltan (`DONE`) y se cierran con su
     * `LOGOUT`, y se espera a que eso pase (con un tope, para que la parada del servicio no se quede colgada): antes se apagaba
     * la bandera y la sesión se quedaba abierta en el proveedor tras cada reinicio (auditoría del 2026-11-30).
     */
    async function parar({ esperaMs = 3_000 } = {}) {
        parado = true;
        for (const pararReloj of [...relojes]) pararReloj();
        relojes.clear();
        seguidas.clear();
        const sesiones = [...idle.values()].map(v => Promise.resolve(v.parar()));
        idle.clear();
        for (const [, e] of estado) {
            // Las conexiones IMAP en curso (una pasada normal) se cierran solas al acabar su pasada; aquí solo se deja de
            // programar más y se espera a las vigilancias.
            e.corriendo = null;
        }
        if (sesiones.length) {
            await Promise.race([
                Promise.allSettled(sesiones),
                new Promise(resolver => {
                    const reloj = setTimeout(resolver, esperaMs);
                    reloj.unref?.();
                })
            ]);
        }
    }

    /** Cuántos metadatos de Gmail quedan pendientes de reintentar (y desde cuándo el más viejo). */
    const pendientesDe = cuenta => {
        const cuantos = (almacen.estado(clavePendientes(cuenta), []) ?? []).length;
        if (!cuantos) return 0;
        return { cuantos, desde: almacen.estado(`gmail:pendientes-desde:${cuenta.id}`) ?? null };
    };

    /** Lo que se puede contar de la sincronización: por cuenta, cuándo fue la última y qué error tiene (para `/salud`). */
    const salud = () =>
        Object.fromEntries(almacen.cuentas().map(c => {
            const e = estado.get(c.id) ?? {};
            const esperandoMs = Math.max(0, (e.cuotaHasta ?? 0) - ahora());
            return [c.id, {
                tipo: c.tipo,
                ultimo: e.ultimo ?? null,
                error: e.error ?? null,
                // Si Gmail pidió esperar por cuota, cuánto le queda: es lo primero que se mira cuando algo no llega.
                ...(esperandoMs ? { esperandoCuotaMs: esperandoMs, intentosCuota: e.intentosCuota ?? 0 } : {}),
                ...(c.tipo === "gmail" ? { historyId: almacen.estado(`gmail:historial:${c.id}`) } : {}),
                // Si la primera sincronización no cupo en `maxInicial`, aquí se ve (y en el journal): no se bajó la ventana
                // entera y el `historyId` está sin apuntar a propósito.
                ...(almacen.estado(`gmail:inicial-cortada:${c.id}`) ? { inicialCortada: almacen.estado(`gmail:inicial-cortada:${c.id}`) } : {}),
                // Los metadatos que quedaron pendientes: antes no se veían y se tiraban sin aviso al pasar de 500.
                ...(c.tipo === "gmail" ? { pendientes: pendientesDe(c) } : {}),
                carpeta: c.tipo === "gmail" ? null : almacen.rutaDeUso(c.id, "entrada"),
                // Cómo se entera del correo nuevo una cuenta IMAP: `idle` (al momento), `reloj` (su servidor no da IDLE) o
                // `reconectando` (la vigilancia se cayó y vuelve con una espera creciente). En Gmail, el reloj del historial.
                ...(c.tipo === "imap" && e.vigilancia ? { vigilancia: e.vigilancia } : {})
            }];
        }));

    return {
        arrancar, parar, seguir, dejar, sincronizar, alDia, bajarCuerpos, salud, ponerMotor, estado: () => estado,
        sincronizado: () => !parado
    };
}

/** La fecha de una cabecera `Date` (RFC 2822), en milisegundos, o `null` si no se entiende. */
export function fechaDeCabecera(valor) {
    const t = valor ? Date.parse(String(valor)) : NaN;
    return Number.isFinite(t) ? t : null;
}

/**
 * «Ana <ana@x.es>» → { nombre: "Ana", correo: "ana@x.es" }. El nombre sale **decodificado y limpio** (`=?UTF-8?B?…?=` →
 * «Mamá»; sin saltos de línea, controles ni ángulos) y la dirección, sola. Aguanta nombres entre comillas con comas y comillas
 * escapadas, y palabras codificadas con una coma dentro. Con varias direcciones, la primera.
 */
export function partirDe(valor) {
    const texto = String(valor ?? "").trim();
    if (!texto) return { nombre: null, correo: null };
    const invalidos = [];
    const [primera] = direccionesDeTexto(texto, invalidos);
    if (primera) return { nombre: primera.name || null, correo: primera.address };
    // Sin dirección dentro («Sin dirección»): lo que haya es el nombre, y no se inventa un correo.
    return { nombre: nombreDeCabecera(invalidos[0] ?? texto) || null, correo: null };
}
