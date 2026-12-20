// La API del correo, con las convenciones del contrato común (§5, §7 y §8) encima de las acciones del prototipo.
//
//   puerta ──(firma §4.4)──►  correo (127.0.0.1:8791)  ──IMAP/SMTP/Gmail/Microsoft──►  el proveedor
//
// - **Solo peticiones firmadas por la puerta** (§4.4): sin `X-Atenea-Firma` válida no entra nada, y con más de 30 s de diferencia
//   tampoco. El servidor escucha en 127.0.0.1 y nunca se expone (contrato §3).
// - **Los permisos, de la puerta**: `X-Atenea-Permisos` (`leer`, `enviar`, `gestionar`), y aquí se comprueba el que pide cada ruta
//   (403 si no llega). Tabla completa en `docs/API.md`.
// - **Rutas en español, versionadas** (`/api/v1/correo/…`) y **los dos caminos**: la puerta reparte por prefijo y quita el
//   `/api/v1/correo`, así que esta API entiende `/api/v1/correo/buscar`, `/api/v1/buscar` y `/buscar` (el mismo recurso, para que
//   una puerta que quite más o menos prefijo no rompa nada).
// - **Errores del contrato** (§5): `{ "error": { "codigo": "texto_corto", "mensaje": "frase en español" } }` con su estado HTTP.
// - **Idempotencia** (§5): toda escritura acepta `Idempotency-Key`; repetir la misma clave en 24 h devuelve la misma respuesta sin
//   repetir el efecto (imprescindible en `enviar`).
// - **Paginación** (§5): `?limite=` (50 por defecto, 200 como mucho) y `?despues=<cursor>`, con `siguiente` en la respuesta.
// - **`buscar`** (§7) y **`eventos`** (§8, Server-Sent Events con `Last-Event-ID`), más `resolver` y `usos` (§6).
// - **`GET /salud`**: lo que se mira cuando algo no llega. Pide el permiso `leer`.
// - **Cuerpo máximo 20 MB** (413 si se pasa: un adjunto de 10 MB en base64 cabe) y tope de trabajo por petición.
//
// Sin dependencias.

import { createServer } from "node:http";

import { CABECERAS, DERIVA_MAXIMA_MS, FalloPuerta, verificarPeticion } from "./puerta.mjs";
import { alcanza, pideSimulacion, permisoDe, permisoNecesario, tienePermiso } from "./permisos.mjs";

/** Lo máximo que se acepta de cuerpo: un adjunto de 10 MB en base64 entra de sobra. */
export const MAX_CUERPO = 20 * 1024 * 1024;
/** Lo que se deja trabajar a una petición antes de contestar 504 (el proveedor puede tardar). */
export const TRABAJO_MS = 110_000;
/** Un flujo de eventos es una conexión abierta a propósito: tiene su cupo, aparte del de las peticiones. */
export const MAX_EVENTOS = 8;
/** Cada cuánto mira una petición si la que tiene su misma `Idempotency-Key` ya acabó (y cuánto espera, como mucho). */
const ESPERA_IDEMPOTENCIA_PASO = 50;
const esperaIdempotenciaMs = TRABAJO_MS;
/** Esperar sin bloquear: una petición que espera a la que tiene su misma clave. */
const dormir = ms => new Promise(r => setTimeout(r, ms));

/** El error del contrato (§5). */
const errorJson = (codigo, mensaje, extra = {}) => ({ error: { codigo, mensaje, ...extra } });

/**
 * Un fallo de la base que solo pide reintentar (`SQLITE_BUSY` / `SQLITE_LOCKED`): la tiene otro proceso un momento. No es culpa de
 * quien llama, así que no puede contestarse un 400 (comprobación del PR #2, 3.5).
 */
function baseOcupada(e) {
    const codigo = Number(e?.errcode ?? e?.errstr ?? e?.codigo);
    if (codigo === 5 || codigo === 6) return true;
    return /database (?:table )?is locked|database is busy|SQLITE_BUSY|SQLITE_LOCKED/i.test(String(e?.message ?? ""));
}

/** El estado HTTP de un fallo del motor (los códigos 1, 2 y 3 de siempre, o el que traiga puesto). */
function estadoDe(e) {
    if (baseOcupada(e)) return 503;
    if (Number.isFinite(e?.http)) return e.http;
    if (e?.codigo === 3) return 403;
    if (e?.codigo === 2) return 400;
    return 400;
}

/** ¿Quien pide es un navegador que espera una página (`Accept: text/html`)? Una llamada de API pide JSON o cualquier cosa. */
const pideHtml = req => /(^|,)\s*text\/html\s*(;|,|$)/i.test(String(req?.headers?.accept ?? ""));

/** ¿La petición pide la búsqueda general por subcadena (`?subcadena=1`) en vez de la estricta de palabras? */
const esSubcadena = url => /^(1|true|si|sí)$/i.test(String(url.searchParams.get("subcadena") ?? ""));

/** El código corto de un fallo (el que traiga, o uno por el número). */
const codigoDe = e => (baseOcupada(e) ? "ocupada" : (e?.codigoTexto ?? (e?.codigo === 3 ? "no_se_puede" : e?.codigo === 2 ? "peticion_mal" : "error")));

/** Un cursor opaco para la paginación: `base64url({ fecha, id })`. */
export const cursorDe = pagina => (pagina ? Buffer.from(JSON.stringify(pagina)).toString("base64url") : null);
export const cursorLeido = texto => {
    if (!texto) return null;
    try {
        const o = JSON.parse(Buffer.from(String(texto), "base64url").toString("utf8"));
        return Number.isFinite(o?.fecha) && o?.id ? o : null;
    } catch {
        return null;
    }
};

/**
 * Levanta la API. `llamar(accion, argumentos, contexto)` es el motor; `cuentas` son las operaciones de alta/prueba/baja;
 * `eventos` da `{ suscribir(fn), pasados({ desde }) }`; `salud()` cuenta cómo va el servicio; `clave` lee la clave compartida con
 * la puerta (se relee en cada petición).
 */
export function crearApi({
    host = "127.0.0.1", puerto = 8791, llamar, cuentas = null, eventos = null, salud = null, clave, web = null,
    idempotencia = null, guardarIdempotencia = null, reservarIdempotencia = null, liberarIdempotencia = null,
    respuestaDeEnvio = null,
    log = () => {}, maxCuerpo = MAX_CUERPO, trabajoMs = TRABAJO_MS, maxConexiones = 64, maxEventos = MAX_EVENTOS,
    latidoMs = 25_000, ahora = () => Date.now()
} = {}) {
    if (typeof llamar !== "function") throw new Error("crearApi: falta el motor (llamar)");
    if (typeof clave !== "function") throw new Error("crearApi: falta la clave de la puerta");
    let servidor = null;
    let abiertas = 0;
    let flujos = 0;

    /** El cuerpo de una petición, con su tope (413 si se pasa, como manda el contrato). */
    const leerCuerpo = req => new Promise((resolver, rechazar) => {
        const trozos = [];
        let tamano = 0;
        req.on("data", d => {
            tamano += d.length;
            if (tamano > maxCuerpo) {
                rechazar(Object.assign(new Error(`el cuerpo pasa de ${maxCuerpo} bytes`), { http: 413, codigo: "cuerpo_enorme" }));
                // Se deja de leer y se deja que se conteste el 413: si se destruye la conexión aquí, el cliente ve un corte de red
                // en vez de la respuesta del contrato.
                req.pause();
                return;
            }
            trozos.push(d);
        });
        req.on("end", () => resolver(Buffer.concat(trozos)));
        req.on("error", rechazar);
    });

    const json = (res, codigo, datos) => {
        const cuerpo = JSON.stringify(datos);
        res.writeHead(codigo, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(cuerpo);
    };

    /**
     * La ruta, sin el prefijo de la puerta: `/api/v1/correo/buscar` → `/buscar`. Se aceptan las tres formas a propósito (la puerta
     * reparte por prefijo y puede quitar todo el `/api/v1/correo`, parte, o nada).
     *
     * El prefijo se quita **entero**: antes `/correos` empezaba por `/correo` y se quedaba en `/s`, así que las rutas que empiezan
     * por `/correos…` daban 404 sin llegar al motor (comprobación de la web de Correo, hallazgo 6).
     */
    function restoDe(ruta) {
        let p = String(ruta ?? "/");
        if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
        const quitar = prefijo =>
            p === prefijo ? "/" : p.startsWith(`${prefijo}/`) ? p.slice(prefijo.length) : null;
        for (const prefijo of ["/api/v1/correo", "/api/v1", "/correo"]) {
            const quitado = quitar(prefijo);
            if (quitado !== null) {
                p = quitado;
                break;
            }
        }
        return p.startsWith("/") ? p : `/${p}`;
    }

    /**
     * ¿La petición pide marcar el correo como leído? La forma de leerlo es la misma en la comprobación del permiso y en lo que se
     * hace después (auditoría del PR #2, punto 1.2: `?marcar_leido=1` se colaba con solo `leer`).
     */
    function marcarLeidoDe(url) {
        const valor = url.searchParams.get("marcar_leido");
        return valor === null ? undefined : valor !== "0" && valor !== "false";
    }

    /** Los argumentos que deciden el permiso de una ruta (hoy, solo el `?marcar_leido=` de leer un correo). */
    const argumentosDeRuta = url => ({ marcar_leido: marcarLeidoDe(url) });

    /**
     * Lo que identifica el efecto de una petición, para la `Idempotency-Key` del §5: **la acción**, no la ruta con la que se pide
     * (las dos formas de `docs/API.md`, `POST /<acción>` y `POST /acciones/<acción>`, son la misma acción y por tanto la misma
     * clave: con la ruta tal cual, la misma clave mandaba el correo dos veces —comprobación del PR #2, 3.1—), y su objeto cuando lo
     * lleva (`deshacer_envio <envío>`), para que la misma clave en dos acciones distintas no devuelva la respuesta de la otra.
     */
    function accionDe(nombre, argumentos = null) {
        const objeto = argumentos?.envio ?? argumentos?.id;
        return objeto === undefined || objeto === null || objeto === "" ? String(nombre) : `${nombre} ${objeto}`;
    }

    /** Lo que una ruta pide en permisos (la tabla de `docs/API.md`, en código). */
    function permisoDeRuta(metodo, resto, url) {
        if (metodo === "GET") {
            if (resto === "/salud") return "salud";
            if (resto === "/buscar") return "buscar";
            if (resto === "/correos") return "correos";
            if (/^\/correos\/[^/]+$/.test(resto)) return "leer";
            if (/^\/correos\/[^/]+\/hilo$/.test(resto)) return "hilo";
            if (/^\/correos\/[^/]+\/adjuntos\/\d+$/.test(resto)) return "adjunto";
            if (resto === "/cuentas") return "cuentas";
            if (/^\/cuentas\/[^/]+$/.test(resto)) return "cuentas";
            if (resto === "/eventos") return "eventos";
            if (/^\/resolver\/[^/]+$/.test(resto)) return "resolver";
            if (/^\/usos\/[^/]+$/.test(resto)) return "usos";
            if (resto === "/envios") return "envios";
            // La vuelta del consentimiento OAuth: una **ruta pública** (contrato §3). Llega del navegador, tras una redirección
            // desde Google o Microsoft, así que no trae la cookie de sesión de la puerta (que es `SameSite=Strict`) y la puerta la
            // pasa con el sujeto `anonimo` y sin permisos. Lo que la protege es el `state` de un solo uso, corto y atado a la
            // cuenta que empezó la autorización, más PKCE (auditoría del PR #2, punto 1.3).
            if (resto === "/oauth/volver") return "publica";
            if (resto === "/carpetas") return "carpetas";
            if (resto === "/borradores") return "borradores";
            if (resto === "/reglas") return "reglas";
            if (resto === "/sin_confirmar") return "sin_confirmar";
            if (resto === "/acciones" || resto.startsWith("/acciones/")) return null;
        }
        if (metodo === "POST" || metodo === "DELETE" || metodo === "PATCH" || metodo === "PUT") {
            if (resto === "/cuentas") return "crear_cuenta";
            if (/^\/cuentas\/[^/]+\/probar$/.test(resto)) return "probar_cuenta";
            if (/^\/cuentas\/[^/]+\/autorizar$/.test(resto)) return "crear_cuenta";
            if (/^\/cuentas\/[^/]+$/.test(resto)) return "borrar_cuenta";
            if (/^\/envios\/[^/]+\/deshacer$/.test(resto)) return "deshacer_envio";
            if (/^\/envios\/[^/]+\/reenviar$/.test(resto)) return "reenviar_envio";
            if (/^\/envios\/[^/]+\/descartar$/.test(resto)) return "descartar_envio";
            if (resto.startsWith("/acciones/")) return null; // se decide con la acción
            // La forma del prototipo: `POST /api/v1/correo/<accion>`.
            const accion = resto.replace(/^\//, "");
            if (/^[a-z_]+$/.test(accion)) return null; // se decide con la acción
        }
        return "ninguno";
    }

    /** Un flujo de eventos (§8): `{ tipo, id, fecha, datos }`, con `Last-Event-ID` para no perder nada al reconectar. */
    function flujoEventos(req, res, url) {
        if (!eventos) return json(res, 501, errorJson("sin_eventos", "este servidor no da el flujo de eventos"));
        if (flujos >= maxEventos) {
            return json(res, 503, errorJson("demasiados_flujos", `ya hay ${flujos} flujos abiertos (el máximo es ${maxEventos})`));
        }
        flujos += 1;
        res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store",
            Connection: "keep-alive", "X-Accel-Buffering": "no"
        });
        res.write(": flujo del correo de Atenea\n\n");
        const desde = Number(req.headers["last-event-id"] ?? url.searchParams.get("desde") ?? 0) || 0;
        const escribir = e => res.write(`id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`);
        // **Un solo camino**: `suscribir` recibe el `desde` y se encarga del replay. Antes se mandaba `pasados` y además se
        // suscribía sin `desde`, que volvía a mandar los últimos 100: el flujo daba `1,2,3,1,2,3` y con `Last-Event-ID: 2` también
        // los viejos (auditoría del PR #2, punto 2.4).
        const quitar = eventos.suscribir(escribir, { desde });
        let vivo = true;
        let latido = null;
        const terminar = () => {
            if (!vivo) return;
            vivo = false;
            flujos -= 1;
            if (latido) clearInterval(latido);
            quitar();
        };
        latido = setInterval(() => {
            // El latido solo mantiene viva la conexión. **No** revalida nada: la firma de la petición que abrió el flujo vale para
            // esa petición, no para siempre, y este servidor no tiene forma de saber si la puerta retiró el acceso. Lo que cierra un
            // flujo es la puerta, que es la única que habla con las apps (auditoría del PR #2, punto 3.1: el comentario decía que se
            // revalidaba y no se revalidaba).
            try {
                res.write(": latido\n\n");
            } catch {
                terminar();
            }
        }, latidoMs);
        latido.unref?.();
        req.on("close", terminar);
        res.on("close", terminar);
        return undefined;
    }

    /** Lo que hace falta para contestar `GET /buscar` (§7): la forma exacta del contrato. */
    const filaDeBusqueda = f => ({
        id: f.id,
        tipo: "correo",
        titulo: f.asunto ?? "",
        resumen: f.extracto ?? "",
        fecha: new Date(f.fecha).toISOString(),
        ruta_web: `/correo/correo/${f.id}`
    });

    async function atender(req, res) {
        const url = new URL(req.url, "http://correo");
        const resto = restoDe(url.pathname);
        const metodo = String(req.method ?? "GET").toUpperCase();

        // `GET /salud` **sin firma** es la señal de vida (¿está el proceso?), como en el servidor de juguete de la puerta: contesta un
        // `{ ok, servicio, vivo }` que no cuenta nada. Con firma es la salud de verdad (con las cuentas, la cola y los envíos), que
        // pide `leer`. Así lo espera la batería de conformidad de la puerta, que la pide sin firma para ver si la app está viva
        // (auditoría del PR #2: era 401 y la batería la daba por muerta).
        if (metodo === "GET" && resto === "/salud" && !req.headers[CABECERAS.firma]) {
            return json(res, 200, { ok: true, servicio: "atenea-correo", vivo: true });
        }

        // El flujo de eventos necesita la firma de la puerta pero va con `GET` y un cuerpo vacío: se comprueba igual que el resto
        // (la firma cubre el método, la ruta con la consulta y el cuerpo, así que un flujo también va firmado).
        let crudo;
        try {
            crudo = metodo === "GET" || metodo === "DELETE" ? Buffer.alloc(0) : await leerCuerpo(req);
        } catch (e) {
            return json(res, e.http ?? 400, errorJson(e.codigo ?? "cuerpo_mal", e.message));
        }

        // 1) La puerta: firma, sujeto y permisos (§4.4).
        let quien;
        try {
            quien = verificarPeticion({
                cabeceras: req.headers, metodo, ruta: String(req.url ?? "/"), cuerpo: crudo,
                clave: clave(), ahora
            });
        } catch (e) {
            if (e instanceof FalloPuerta) {
                res.setHeader?.("WWW-Authenticate", "Atenea-Signature");
                return json(res, e.http, errorJson(e.codigo, e.message, { deriva_maxima_ms: DERIVA_MAXIMA_MS }));
            }
            throw e;
        }

        // 2) La web de la app (contrato §3). La puerta quita el prefijo igual a la web que a la API (`/correo/x` y
        //    `/api/v1/correo/x` llegan como `/x`), así que lo que decide es `X-Atenea-Ruta-Original`: si es de la web, se sirven
        //    sus estáticos y, para cualquier otra ruta, `index.html` (los enlaces directos). Va después de la firma —también la
        //    web se pide a través de la puerta— y antes de los permisos, que no son cosa de la web.
        if (web?.atender(req, res, { rutaOriginal: req.headers["x-atenea-ruta-original"] }) === true) return undefined;

        // 3) El permiso de la ruta (las acciones lo miran aparte, con sus argumentos).
        const permiso = permisoDeRuta(metodo, resto, url);
        if (permiso === "ninguno") return json(res, 404, errorJson("ruta_desconocida", `no hay «${metodo} ${url.pathname}»: mira docs/API.md`));
        if (permiso === "publica") {
            // Una ruta pública (contrato §3): pasa sin sesión y sin permisos, con el sujeto `anonimo`. Lo que la protege no son los
            // permisos, sino lo suyo: aquí, el `state` de un solo uso y de vida corta.
        } else if (permiso && !alcanza(quien.permisos, permiso, argumentosDeRuta(url))) {
            return json(res, 403, errorJson(
                "sin_permiso", `quien llama (${quien.sujeto}) no tiene el permiso «${permisoNecesario(permiso, argumentosDeRuta(url)) ?? permiso}»`
            ));
        }

        const contexto = {
            ...quien, ruta: String(req.url ?? "/"), metodo, idempotencia, guardarIdempotencia, reservarIdempotencia,
            liberarIdempotencia, respuestaDeEnvio
        };

        /** El cuerpo JSON de la petición (o `{}`). */
        const cuerpo = () => {
            if (!crudo.length) return {};
            try {
                const o = JSON.parse(crudo.toString("utf8"));
                if (o && typeof o === "object" && !Array.isArray(o)) return o;
                throw new Error("el cuerpo tiene que ser un objeto JSON");
            } catch (e) {
                throw Object.assign(new Error(`el cuerpo no es JSON: ${e.message}`), { http: 400, codigo: "json_mal" });
            }
        };

        /**
         * La idempotencia (§5): la misma clave, la misma respuesta, sin repetir el efecto. La clave lleva **la acción**
         * (`accionDe`, no la ruta: las dos formas de pedir lo mismo comparten clave —comprobación del PR #2, 3.1—) y se **reserva
         * antes** de tocar el motor: dos peticiones a la vez con la misma clave hacen el efecto una vez, y la segunda espera a que
         * la primera acabe para contestar lo mismo (auditoría del PR #2, punto 1.1a).
         *
         * Si la reserva se quedó abandonada (el proceso se murió) pero ya tenía un **envío** atado, se devuelve aquel envío tal y
         * como esté y no se hace el efecto otra vez: sin eso, un reintento con la misma clave pasados los cinco minutos mandaba el
         * correo otra vez, con otro `Message-ID` (comprobación del PR #2, 3.4 y 3.2).
         */
        const idempotente = async (accion, hacer) => {
            const claveIdem = String(req.headers["idempotency-key"] ?? "").trim();
            if (!claveIdem) return hacer();
            if (claveIdem.length > 200) throw Object.assign(new Error("la Idempotency-Key pasa de 200 caracteres"), { http: 400, codigo: "clave_larga" });
            const cual = { clave: claveIdem, sujeto: quien.sujeto, ruta: String(accion) };
            // Solo `enviar` crea envíos: es la única acción en la que una clave puede tener uno detrás al que volver.
            const conEnvio = String(accion) === "enviar";
            const yaEstaba = contexto.idempotencia?.({ ...cual, ahora: ahora() });
            if (yaEstaba && !contexto.reservarIdempotencia) return { codigo: yaEstaba.codigo, cuerpo: yaEstaba.respuesta, repetida: true };
            if (contexto.reservarIdempotencia) {
                let reserva = contexto.reservarIdempotencia({ ...cual, ahora: ahora(), conEnvio });
                // La primera petición sigue trabajando: se espera a que acabe, como esperaría un cliente que reintenta.
                for (let esperado = 0; reserva.estado === "en_curso" && esperado < esperaIdempotenciaMs; esperado += ESPERA_IDEMPOTENCIA_PASO) {
                    await dormir(ESPERA_IDEMPOTENCIA_PASO);
                    reserva = contexto.reservarIdempotencia({ ...cual, ahora: ahora(), conEnvio });
                }
                if (reserva.estado === "hecha") return { codigo: reserva.codigo, cuerpo: reserva.respuesta, repetida: true };
                if (reserva.estado === "en_curso") {
                    throw Object.assign(
                        new Error("otra petición está haciendo esto mismo con esta Idempotency-Key: vuelve en un momento y no lo repitas"),
                        { http: 409, codigo: "en_curso" }
                    );
                }
                if (reserva.estado === "atada") {
                    // La petición que reservó la clave se murió, pero su envío existe: se contesta el estado de **aquel** envío.
                    const cuerpo = contexto.respuestaDeEnvio?.(reserva.envio) ?? null;
                    if (cuerpo) {
                        contexto.guardarIdempotencia?.({ ...cual, codigo: 200, respuesta: cuerpo, creada: ahora() });
                        return { codigo: 200, cuerpo, repetida: true };
                    }
                    // El envío ya no está: no hay nada que devolver, así que se suelta la clave y la petición hace su efecto.
                    contexto.liberarIdempotencia?.(cual);
                    contexto.reservarIdempotencia({ ...cual, ahora: ahora(), conEnvio });
                }
            }
            // Lo que haga el efecto puede necesitar saber a qué clave pertenece (un envío se ata a la suya en cuanto existe).
            contexto.claveIdem = cual;
            let r;
            try {
                r = await hacer();
            } catch (e) {
                // El efecto no se hizo: la clave se suelta para que el reintento del cliente pueda intentarlo de verdad.
                contexto.liberarIdempotencia?.(cual);
                throw e;
            }
            contexto.guardarIdempotencia?.({
                ...cual, codigo: r.codigo ?? 200, respuesta: r.cuerpo, creada: ahora()
            });
            return r;
        };

        try {
            // --- salud -------------------------------------------------------------------------------------------
            if (metodo === "GET" && resto === "/salud") {
                return json(res, 200, { ok: true, ...(salud ? await salud() : {}) });
            }

            // --- buscar (§7) -------------------------------------------------------------------------------------
            if (metodo === "GET" && resto === "/buscar") {
                const limite = Math.min(Math.max(Number(url.searchParams.get("limite") ?? 50), 1), 200);
                const q = url.searchParams.get("q") ?? "";
                const r = await llamar("buscar", {
                    consulta: q, limite, con_total: true, despues: cursorLeido(url.searchParams.get("despues")),
                    ...(url.searchParams.get("cuenta") ? { cuenta: url.searchParams.get("cuenta") } : {}),
                    // La búsqueda general (subcadena, por las cabeceras y el cuerpo descomprimido) en vez de la estricta de palabras.
                    ...(esSubcadena(url) ? { subcadena: true } : {})
                }, contexto);
                return json(res, 200, {
                    total: r.total ?? r.correos?.length ?? 0,
                    resultados: (r.correos ?? []).map(filaDeBusqueda),
                    // Una lista del contrato (§5) lleva su `siguiente` si hay más: la búsqueda también.
                    siguiente: cursorDe(r.siguiente)
                });
            }

            // --- correos: la lista paginada (§5) -----------------------------------------------------------------
            if (metodo === "GET" && resto === "/correos") {
                const limite = Math.min(Math.max(Number(url.searchParams.get("limite") ?? 50), 1), 200);
                const despues = cursorLeido(url.searchParams.get("despues"));
                const r = await llamar("correos", {
                    limite, despues, q: url.searchParams.get("q") ?? undefined,
                    carpeta: url.searchParams.get("carpeta") ?? undefined,
                    cuenta: url.searchParams.get("cuenta") ?? undefined,
                    desde: url.searchParams.get("desde") ?? undefined,
                    hasta: url.searchParams.get("hasta") ?? undefined,
                    ...(esSubcadena(url) ? { subcadena: true } : {})
                }, contexto);
                return json(res, 200, { correos: r.correos, siguiente: cursorDe(r.siguiente) });
            }
            // `?cuenta=` y `?copia=`: el mismo `c_` puede estar en dos buzones (la misma copia) o repetirse dentro de una cuenta
            // (dos correos que el §6 llama igual). La cuenta elige el buzón; la copia, cuál de los dos correos.
            const conCuenta = { ...(url.searchParams.get("cuenta") ? { cuenta: url.searchParams.get("cuenta") } : {}), ...(url.searchParams.get("copia") ? { copia: url.searchParams.get("copia") } : {}) };
            let m = /^\/correos\/([^/]+)\/hilo$/.exec(resto);
            if (metodo === "GET" && m) return json(res, 200, await llamar("hilo", { id: decodeURIComponent(m[1]), ...conCuenta }, contexto));
            m = /^\/correos\/([^/]+)\/adjuntos\/(\d+)$/.exec(resto);
            if (metodo === "GET" && m) {
                return json(res, 200, await llamar("adjunto", { id: decodeURIComponent(m[1]), indice: Number(m[2]), ...conCuenta }, contexto));
            }
            m = /^\/correos\/([^/]+)$/.exec(resto);
            if (metodo === "GET" && m) {
                const marcarLeido = marcarLeidoDe(url);
                const uno = await llamar("leer", {
                    id: decodeURIComponent(m[1]),
                    ...conCuenta,
                    ...(marcarLeido === undefined ? {} : { marcar_leido: marcarLeido })
                }, contexto);
                // La acción `leer` de una lista devuelve el error de cada correo dentro (así una lista sigue teniendo sentido); para
                // un solo correo por su ruta, eso es un 404 del contrato.
                if (uno && typeof uno === "object" && uno.error && !uno.texto) {
                    return json(res, 404, errorJson("no_esta", String(uno.error)));
                }
                return json(res, 200, uno);
            }

            // --- resolver y usos (§6) ----------------------------------------------------------------------------
            m = /^\/resolver\/([^/]+)$/.exec(resto);
            if (metodo === "GET" && m) return json(res, 200, await llamar("resolver", { id: decodeURIComponent(m[1]), ...conCuenta }, contexto));
            m = /^\/usos\/([^/]+)$/.exec(resto);
            if (metodo === "GET" && m) return json(res, 200, await llamar("usos", { id: decodeURIComponent(m[1]), ...conCuenta }, contexto));

            // --- envíos (retención y deshacer) -------------------------------------------------------------------
            if (metodo === "GET" && resto === "/envios") {
                return json(res, 200, { envios: await llamar("envios", Object.fromEntries(url.searchParams), contexto) });
            }
            m = /^\/envios\/([^/]+)\/deshacer$/.exec(resto);
            if (metodo === "POST" && m) {
                const id = decodeURIComponent(m[1]);
                const r = await idempotente(accionDe("deshacer_envio", { id }), async () => ({
                    codigo: 200, cuerpo: await llamar("deshacer_envio", { id }, contexto)
                }));
                return json(res, r.codigo, r.cuerpo);
            }
            // Las dos decisiones del dueño sobre un envío **dudoso**: reenviarlo (asumiendo que puede llegar dos veces) o descartarlo.
            // Son las únicas formas de que un envío dudoso se vuelva a mandar (comprobación del PR #2, punto 3).
            m = /^\/envios\/([^/]+)\/(reenviar|descartar)$/.exec(resto);
            if (metodo === "POST" && m) {
                const id = decodeURIComponent(m[1]);
                const accion = m[2] === "reenviar" ? "reenviar_envio" : "descartar_envio";
                const r = await idempotente(accionDe(accion, { id }), async () => ({
                    codigo: 200, cuerpo: await llamar(accion, { id }, contexto)
                }));
                return json(res, r.codigo, r.cuerpo);
            }

            // --- cuentas: alta, prueba, baja y autorización ------------------------------------------------------
            if (!cuentas && (resto === "/cuentas" || resto.startsWith("/cuentas/"))) {
                return json(res, 501, errorJson("sin_cuentas", "este servidor no gestiona cuentas por la API"));
            }
            if (metodo === "GET" && resto === "/cuentas") return json(res, 200, { cuentas: cuentas.listar() });
            if (metodo === "GET" && /^\/cuentas\/[^/]+$/.test(resto)) {
                const id = decodeURIComponent(resto.split("/")[2]);
                const una = cuentas.listar().find(c => c.id === id);
                if (!una) return json(res, 404, errorJson("no_esta", `no hay la cuenta ${id}`));
                return json(res, 200, una);
            }
            if (metodo === "POST" && resto === "/cuentas") {
                const r = await idempotente("alta_cuenta", async () => ({ codigo: 201, cuerpo: cuentas.alta(cuerpo()) }));
                return json(res, r.codigo, r.cuerpo);
            }
            m = /^\/cuentas\/([^/]+)\/probar$/.exec(resto);
            if (metodo === "POST" && m) {
                return json(res, 200, await cuentas.probar(decodeURIComponent(m[1])));
            }
            m = /^\/cuentas\/([^/]+)\/autorizar$/.exec(resto);
            if (metodo === "POST" && m) {
                return json(res, 200, cuentas.autorizar(decodeURIComponent(m[1])));
            }
            m = /^\/cuentas\/([^/]+)$/.exec(resto);
            if (metodo === "DELETE" && m) {
                const id = decodeURIComponent(m[1]);
                const r = await idempotente(accionDe("borrar_cuenta", { id }), async () => ({ codigo: 200, cuerpo: cuentas.baja(id) }));
                return json(res, r.codigo, r.cuerpo);
            }
            // La vuelta del consentimiento es pública: si el servidor no gestiona cuentas, se dice (no se finge que vale).
            if (metodo === "GET" && resto === "/oauth/volver") {
                if (!cuentas) return json(res, 501, errorJson("sin_cuentas", "este servidor no gestiona cuentas por la API"));
                const datos = {
                    code: url.searchParams.get("code"), state: url.searchParams.get("state"),
                    proveedor: url.searchParams.get("proveedor"), error: url.searchParams.get("error")
                };
                // Quien vuelve es el navegador del dueño (pide HTML): no se le enseña un JSON, se le manda a la web de Correo con
                // un `?oauth=ok` o `?oauth=error&motivo=<código>` (contrato §3, v0.7: la vuelta vive en el origen de la web). Una ruta
                // relativa, sin dominio y sin ningún dato de la cuenta, del proveedor ni del testigo. Quien pide JSON (un script,
                // una prueba) sigue recibiéndolo como siempre.
                if (pideHtml(req)) {
                    let destino;
                    try {
                        await cuentas.volver(datos);
                        destino = `${web?.prefijo ?? "/correo"}/cuentas?oauth=ok`;
                    } catch (e) {
                        const motivo = /^[a-z_]{1,40}$/.test(String(codigoDe(e))) ? codigoDe(e) : "error";
                        log("la vuelta del consentimiento no salió bien", { motivo, error: String(e?.message ?? e) });
                        destino = `${web?.prefijo ?? "/correo"}/cuentas?oauth=error&motivo=${motivo}`;
                    }
                    res.writeHead(303, { Location: destino, "Cache-Control": "no-store" });
                    res.end();
                    return undefined;
                }
                return json(res, 200, await cuentas.volver(datos));
            }

            // --- el flujo de eventos (§8) ------------------------------------------------------------------------
            if (metodo === "GET" && resto === "/eventos") return flujoEventos(req, res, url);

            // --- las acciones: `POST /acciones/<accion>` y la forma del prototipo `POST /<accion>` ----------------
            if (metodo === "POST") {
                const nombre = resto.startsWith("/acciones/") ? resto.slice("/acciones/".length) : resto.replace(/^\//, "");
                if (/^[a-z_]+$/.test(nombre)) {
                    const argumentos = crudo.length ? cuerpo() : {};
                    // Una simulación de regla no tiene efecto que repetir: no se guarda en la idempotencia (así no envenena con su
                    // respuesta una aplicación de verdad con la misma clave). El permiso se comprueba igual, dentro de ejecutarAccion.
                    const r = pideSimulacion(nombre, argumentos)
                        ? { codigo: 200, cuerpo: await ejecutarAccion(nombre, argumentos, contexto) }
                        : await idempotente(accionDe(nombre, argumentos), async () => ({ codigo: 200, cuerpo: await ejecutarAccion(nombre, argumentos, contexto) }));
                    const salida = r.repetida ? { ...r.cuerpo, idempotente: true } : r.cuerpo;
                    return json(res, r.codigo, salida);
                }
            }

            // --- recursos de solo lectura de las acciones que no son un correo ----------------------------------
            if (metodo === "GET" && ["/carpetas", "/borradores", "/reglas", "/sin_confirmar"].includes(resto)) {
                return json(res, 200, await llamar(resto.slice(1), Object.fromEntries(url.searchParams), contexto));
            }

            return json(res, 404, errorJson("ruta_desconocida", `no hay «${metodo} ${url.pathname}»: mira docs/API.md`));
        } catch (e) {
            if (e && typeof e === "object" && !e.codigoTexto && !Number.isFinite(e.http)) {
                log("una petición de la API falló", { metodo, ruta: url.pathname, error: e.message });
            }
            const estado = estadoDe(e);
            return json(res, estado, errorJson(codigoDe(e), String(e?.message || e), e?.detalle ? { detalle: e.detalle } : {}));
        }
    }

    /** Ejecuta una acción del motor comprobando antes sus permisos, y devuelve solo el resultado (el cuerpo de la respuesta). */
    async function ejecutarAccion(nombre, argumentos, contexto) {
        const necesario = permisoNecesario(nombre, argumentos);
        if (!necesario) throw Object.assign(new Error(`no hay la acción «${nombre}» (mira docs/API.md)`), { http: 404, codigoTexto: "accion_desconocida" });
        if (!tienePermiso(contexto.permisos, necesario)) {
            throw Object.assign(
                new Error(`quien llama (${contexto.sujeto}) no tiene el permiso «${necesario}» para «${nombre}»`),
                { http: 403, codigoTexto: "sin_permiso" }
            );
        }
        return llamar(nombre, argumentos, contexto);
    }

    function arrancar() {
        if (servidor) return servidor;
        servidor = createServer((req, res) => {
            const esFlujo = /\/eventos(?:[?#]|$)/.test(String(req.url ?? ""));
            if (!esFlujo) {
                if (abiertas >= maxConexiones) return json(res, 503, errorJson("demasiadas_conexiones", "demasiadas conexiones; prueba en un momento"));
                abiertas += 1;
                res.on("close", () => {
                    abiertas -= 1;
                });
            }
            const reloj = setTimeout(() => {
                if (!res.writableEnded) json(res, 504, errorJson("tarda_demasiado", "la acción tardó demasiado y se cortó: puede haberse hecho ya (míralo antes de repetirla)"));
            }, trabajoMs);
            reloj.unref?.();
            atender(req, res)
                .catch(e => {
                    log("una petición de la API rompió sin querer", { error: e?.message ?? String(e) });
                    try {
                        json(res, 500, errorJson("error_del_servidor", "error del servidor de correo"));
                    } catch {
                        /* ya estaba cerrada */
                    }
                })
                .finally(() => clearTimeout(reloj));
        });
        servidor.on("error", e => log("la API no pudo escuchar", { host, puerto, error: e.message }));
        servidor.listen(puerto, host, () => log("el correo escucha", { host, puerto }));
        return servidor;
    }

    function cerrar() {
        if (!servidor) return;
        try {
            servidor.close();
        } catch {
            /* ya estaba */
        }
        servidor = null;
    }

    /** `{ address, port }` donde escucha (en las pruebas, el puerto que da el sistema con `puerto: 0`). */
    const direccion = () => servidor?.address() ?? null;

    return { arrancar, cerrar, direccion, atender };
}
