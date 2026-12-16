// Las cuentas por la API: alta, prueba, baja y autorización (OAuth). Es lo que el contrato pide en §4.4 y §9 y lo que el encargo
// pide con nombre propio: «alta, prueba y baja de cuentas por la API».
//
// - **Alta** (`POST /api/v1/correo/cuentas`): con contraseña de aplicación (IMAP/SMTP) o con OAuth (Google o Microsoft 365). Los
//   secretos se escriben en su fichero (0600) y **no vuelven** en la respuesta ni al registro.
// - **Prueba** (`POST /api/v1/correo/cuentas/<id>/probar`): abre IMAP y SMTP de verdad y cuenta lo que pasa (login, carpetas,
//   quién es); no manda nada ni escribe en el buzón. Es la forma de saber que una contraseña de aplicación vale sin esperar a que
//   falle la sincronización.
// - **Baja** (`DELETE /api/v1/correo/cuentas/<id>`): quita la cuenta del servicio y sus secretos. **No borra nada del buzón del
//   proveedor**: eso se hace allí, a mano, y el documento de la API lo dice.
// - **Autorizar** (`POST /api/v1/correo/cuentas/<id>/autorizar`): da la URL del consentimiento con el cliente OAuth de la
//   instalación; el `refresh_token` que vuelve se guarda en un fichero de secretos.
//
// Sin dependencias.

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { FalloApi } from "./motor.mjs";
import { guardarSecretoDeCuenta, idNuevo, normalizarCuenta } from "./cuentas.mjs";
import { canjearCodigo, nuevoPkce, urlDeAutorizacion } from "./oauth.mjs";

/**
 * Una declaración de secreto que llega por la API (`{ fichero: "/…" }`, `{ variable: "…" }` o `{ valor: "…" }`) se queda dentro
 * de la carpeta de secretos del servicio: quien tiene `gestionar` es el dueño, pero no tiene por qué poder hacer que el servidor
 * lea un fichero cualquiera de la máquina y lo mande al servicio de tokens (auditoría del PR #2, punto 3.9). Solo se acepta el
 * nombre de un fichero de esa carpeta (`google-cliente-secreto`, `ana.refresco`…) o su ruta absoluta dentro de ella.
 */
function declaracionDentroDeSecretos(valor, base) {
    if (!valor || typeof valor !== "object" || Array.isArray(valor)) return valor;
    const copia = { ...valor };
    if (typeof copia.fichero === "string" && copia.fichero) {
        const nombre = copia.fichero.replace(/^.*\//, "");
        if (copia.fichero.includes("/") && !copia.fichero.startsWith(`${String(base).replace(/\/+$/, "")}/`)) {
            throw fallo(`el fichero de un secreto tiene que estar en la carpeta de secretos: ${copia.fichero}`, 400, "secreto_fuera");
        }
        if (!/^[A-Za-z0-9._-]{1,120}$/.test(nombre) || nombre === "." || nombre === "..") {
            throw fallo(`el nombre de un fichero de secreto no vale: ${copia.fichero}`, 400, "secreto_fuera");
        }
        copia.fichero = nombre;
    }
    return copia;
}

/** Todas las declaraciones de secreto de una configuración de cuenta, miradas una a una. */
function configDentroDeSecretos(config, base) {
    if (!config || typeof config !== "object") return config;
    const salida = { ...config };
    if (salida.oauth && typeof salida.oauth === "object") {
        const o = { ...salida.oauth };
        for (const campo of ["cliente", "secreto", "refresco"]) {
            if (campo in o) o[campo] = declaracionDentroDeSecretos(o[campo], base);
        }
        salida.oauth = o;
    }
    if (salida.imap && typeof salida.imap === "object") {
        salida.imap = { ...salida.imap };
        if ("clave" in salida.imap) salida.imap.clave = declaracionDentroDeSecretos(salida.imap.clave, base);
    }
    if (salida.smtp && typeof salida.smtp === "object") {
        salida.smtp = { ...salida.smtp };
        if ("clave" in salida.smtp) salida.smtp.clave = declaracionDentroDeSecretos(salida.smtp.clave, base);
    }
    return salida;
}

/** Lo que vive un `state` del consentimiento: corto, para que un enlace que se quedó abierto no sirva mañana. */
const VIDA_ESTADO_MS = 10 * 60_000;

/** Un fallo de cuentas con su estado HTTP y su código corto del contrato (§5). */
const fallo = (mensaje, http = 400, codigoTexto = "cuenta_mal", detalle) =>
    new FalloApi(mensaje, 2, { http, codigoTexto, ...(detalle ? { detalle } : {}) });

/**
 * Monta las operaciones de cuentas. `clientes` son los clientes OAuth de la instalación (`{ google: { cliente, secreto },
 * microsoft: { cliente, secreto, inquilino } }`) y `publica` la dirección pública (la de la puerta), que es a donde vuelve el
 * consentimiento.
 */
export function crearCuentasApi({ almacen, conectores, secretos, clientes = {}, publica = "", urls = {}, sincronizador = null, log = () => {} }) {
    /** La respuesta pública de una cuenta: sin secretos, sin valores de configuración que sean secretos. */
    const publica_ = c => ({
        id: c.id,
        correo: c.correo,
        tipo: c.tipo,
        nombre: c.nombre,
        preset: c.config?.preset ?? null,
        remitentes: (c.remitentes ?? []).map(r => (r.name ? `${r.name} <${r.address}>` : r.address)),
        // `autorizada` es de verdad: el fichero de la autorización está. Una cuenta recién dada de alta (o a la que se le borró el
        // fichero) dice que no, en vez de fingir que sí.
        permiso: c.config?.oauth
            ? {
                proveedor: c.config.oauth.proveedor,
                autorizada: Boolean(c.config.oauth.refresco?.fichero && existsSync(join(secretos, c.config.oauth.refresco.fichero)))
            }
            : null
    });

    const listar = () => almacen.cuentas().map(publica_);

    const deId = id => {
        const c = almacen.cuentas().find(x => x.id === String(id ?? "").trim()) ?? null;
        if (!c) throw fallo(`no hay la cuenta ${id}`, 404, "no_esta");
        return c;
    };

    /**
     * El alta: `{ correo, tipo, preset, servidores, usuario, contrasena, oauth, nombre, remitentes }`.
     *
     * Con `contrasena` (una contraseña de aplicación) se guarda en `<id>.clave`; con `oauth` la cuenta queda pendiente de
     * autorizar (la URL la da `autorizar`). El cliente OAuth puede venir en la petición o ser el de la instalación.
     */
    function alta(datos = {}) {
        if (!datos.correo) throw fallo("falta la dirección de la cuenta", 400, "falta_correo");
        let cuenta;
        try {
            const r = normalizarCuenta({
                id: datos.id ?? idNuevo(),
                correo: datos.correo,
                tipo: datos.tipo ?? "imap",
                nombre: datos.nombre,
                preset: datos.preset,
                remitentes: datos.remitentes,
                config: datos.config ?? undefined
            });
            cuenta = r.cuenta;
        } catch (e) {
            throw fallo(e.message, 400, "cuenta_mal");
        }
        if (almacen.cuentas().some(c => c.correo.toLowerCase() === cuenta.correo.toLowerCase())) {
            throw fallo(`ya hay una cuenta con la dirección ${cuenta.correo}`, 409, "cuenta_repetida");
        }
        // Las declaraciones de secreto que vienen en la petición no pueden sacar al servidor de su carpeta de secretos.
        const config = configDentroDeSecretos({ ...cuenta.config }, secretos);
        // Los servidores: los del preset, o los que diga la petición (host y puerto de IMAP y SMTP).
        if (datos.servidores) config.imap = { ...(config.imap ?? {}), ...(datos.servidores.imap ?? {}) };
        if (datos.servidores?.smtp) config.smtp = { ...(config.smtp ?? {}), ...datos.servidores.smtp };
        if (datos.usuario) config.imap = { ...(config.imap ?? {}), usuario: String(datos.usuario) };
        // El permiso: contraseña de aplicación, o OAuth (con el cliente de la instalación si no dice otro).
        // El permiso OAuth se pide con `oauth` en el alta; una cuenta de Gmail sin él (ni sin contraseña) es un error más abajo.
        const oauthPedido = datos.oauth ?? null;
        const proveedorPedido = oauthPedido
            ? String(oauthPedido.proveedor ?? (cuenta.tipo === "gmail" ? "google" : "microsoft"))
            : null;
        // Una cuenta IMAP/SMTP sin servidores no se puede usar: o vienen en la petición, o hay un preset, o va por OAuth de un
        // proveedor que ya los trae (Microsoft trae los suyos en el preset `microsoft`).
        if (cuenta.tipo === "imap" && !config.imap?.host && !config.preset) {
            if (proveedorPedido === "microsoft") config.preset = "microsoft";
            else {
                throw fallo("una cuenta IMAP necesita su servidor (servidores.imap.host) o un preset (icloud, gmail, microsoft…)", 400, "falta_servidor");
            }
        }
        if (datos.contrasena || datos.clave) {
            const valor = String(datos.contrasena ?? datos.clave);
            const declaracion = guardarSecretoDeCuenta({ base: secretos, nombre: `${cuenta.id}.clave`, valor });
            config.imap = { ...(config.imap ?? {}), clave: declaracion };
            delete config.oauth;
        } else if (oauthPedido) {
            const proveedor = proveedorPedido;
            const porDefecto = clientes[proveedor] ?? {};
            // La web puede mandar el cliente vacío: entonces vale el de la instalación. Si lo manda, se normaliza como
            // cualquier declaración (un objeto no puede salirse de la carpeta de secretos).
            const clientePedido = oauthPedido.cliente === undefined || oauthPedido.cliente === null || oauthPedido.cliente === ""
                ? undefined
                : declaracionDentroDeSecretos(oauthPedido.cliente, secretos);
            const cliente = clientePedido ?? porDefecto.cliente ?? null;
            if (!cliente) {
                throw fallo(`no hay cliente OAuth de ${proveedor}: pásalo en la petición o configúralo en la instalación (ATENEA_${proveedor.toUpperCase()}_CLIENTE)`, 400, "falta_cliente_oauth");
            }
            const inquilinoPedido = oauthPedido.inquilino === undefined || oauthPedido.inquilino === null || oauthPedido.inquilino === ""
                ? undefined
                : String(oauthPedido.inquilino);
            const inquilino = inquilinoPedido ?? porDefecto.inquilino ?? null;
            // El secreto puede venir en la petición (la web lo escribe en su campo): se guarda en un fichero 0600 de la
            // cuenta, como cualquier otro secreto, y nunca queda en la base. Si no viene, vale el de la instalación.
            let secreto = porDefecto.secreto ?? null;
            const secretoPedido = oauthPedido.secreto;
            if (typeof secretoPedido === "string" && secretoPedido.trim() !== "") {
                secreto = guardarSecretoDeCuenta({ base: secretos, nombre: `${cuenta.id}.oauth-secreto`, valor: secretoPedido });
            } else if (secretoPedido && typeof secretoPedido === "object") {
                secreto = declaracionDentroDeSecretos(secretoPedido, secretos);
            }
            config.oauth = {
                proveedor,
                cliente,
                ...(inquilino ? { inquilino } : {}),
                ...(secreto ? { secreto } : {}),
                // La autorización llega después (`autorizar` → `oauth/volver`): el fichero se apunta ya, para saber dónde va.
                refresco: { fichero: `${cuenta.id}.refresco` }
            };
            if (!datos.contrasena) delete config.imap?.clave;
        } else if (cuenta.tipo === "gmail") {
            throw fallo("una cuenta de Gmail necesita su autorización OAuth (oauth o el cliente de la instalación)", 400, "falta_oauth");
        } else if (!config.imap?.clave) {
            throw fallo("una cuenta IMAP necesita su contraseña de aplicación (contrasena) o su permiso OAuth (oauth)", 400, "falta_permiso");
        }
        const guardada = almacen.guardarCuenta({ ...cuenta, config });
        log("cuenta añadida", { cuenta: guardada.id, tipo: guardada.tipo, permiso: config.oauth ? config.oauth.proveedor : "contrasena" });
        // La cuenta nueva entra ya en la sincronización (su pasada, su reloj y su IDLE), sin esperar a que se reinicie el servicio.
        sincronizador?.seguir?.(guardada);
        return { cuenta: publica_(guardada), ...(config.oauth ? { autorizar: `/api/v1/correo/cuentas/${guardada.id}/autorizar` } : {}) };
    }

    /**
     * La prueba: abrir IMAP y SMTP de verdad y contar lo que pasa. Solo lee (el IMAP se abre en `EXAMINE` y no se manda nada), así
     * que vale también con el modo solo lectura encendido.
     */
    async function probar(id) {
        const cuenta = deId(id);
        const salida = { id: cuenta.id, correo: cuenta.correo, imap: null, smtp: null, ok: false };
        try {
            const imap = await conectores.imap(cuenta);
            try {
                const carpetas = await imap.carpetas();
                const entrada = almacen.rutaDeUso(cuenta.id, "entrada") ?? carpetas.find(c => /inbox/i.test(c.ruta ?? c.name ?? ""))?.ruta ?? null;
                salida.imap = { ok: true, usuario: imap.usuario ?? null, carpetas: carpetas.length, entrada };
            } finally {
                await imap.cerrar().catch(() => {});
            }
        } catch (e) {
            salida.imap = { ok: false, error: String(e.message || e) };
        }
        // El SMTP: se conecta y se autentica, y se cierra sin mandar nada (`enviar` no se llama). `conectores.smtp` solo **crea**
        // el cliente (conecta al primer envío): sin el `conectar()` de aquí, la prueba decía `smtp.ok: true` con el servidor
        // apagado o con una contraseña que no vale, porque no llegaba a hablar con él.
        try {
            const smtp = await conectores.smtp(cuenta);
            try {
                await smtp.conectar();
                salida.smtp = { ok: true, host: smtp.host ?? null };
            } finally {
                await smtp.cerrar?.().catch(() => {});
            }
        } catch (e) {
            salida.smtp = { ok: false, error: String(e.message || e) };
        }
        salida.ok = Boolean(salida.imap?.ok && salida.smtp?.ok);
        return salida;
    }

    /** La baja: fuera la cuenta, sus mensajes, sus carpetas y sus secretos. **Nada en el buzón del proveedor.** */
    function baja(id) {
        const cuenta = deId(id);
        // Primero se deja de sincronizar (reloj e IDLE), y después se borra: nadie vigila una cuenta que ya no está.
        sincronizador?.dejar?.(cuenta.id)?.catch?.(() => {});
        almacen.borrarCuenta(cuenta.id);
        for (const nombre of [`${cuenta.id}.clave`, `${cuenta.id}.refresco`, `${cuenta.id}.oauth-secreto`]) {
            try {
                rmSync(join(secretos, nombre), { force: true });
            } catch (e) {
                log("no pude borrar un secreto de la cuenta que se va", { cuenta: cuenta.id, error: e.message });
            }
        }
        conectores.olvidar?.(cuenta.id);
        log("cuenta quitada", { cuenta: cuenta.id });
        return { quitada: cuenta.id, correo: cuenta.correo, aviso: "los correos siguen en el buzón del proveedor: esta baja solo los quita de esta instalación" };
    }

    /**
     * La URL del consentimiento. El `state` es un testigo **de un solo uso**, de **vida corta** (`VIDA_ESTADO_MS`) y **atado a la
     * cuenta** que empezó la autorización: se guarda en su tabla y se gasta al volver, así que un enlace de otra instalación, uno
     * repetido o uno viejo no sirven. Y lleva **PKCE**: el código que vuelve no se canjea sin el verificador, que no sale de aquí.
     */
    function autorizar(id) {
        const cuenta = deId(id);
        const o = cuenta.config?.oauth;
        if (!o) throw fallo(`la cuenta ${cuenta.correo} no va por OAuth: no hay nada que autorizar`, 400, "sin_oauth");
        const estado = idNuevo() + idNuevo();
        const { verificador, reto } = nuevoPkce();
        almacen.crearEstadoOAuth({
            estado, cuenta: cuenta.id, proveedor: o.proveedor, verificador, creado: Date.now(), vidaMs: VIDA_ESTADO_MS
        });
        const url = urlDeAutorizacion({
            proveedor: o.proveedor, cliente: o.cliente, publica, estado, reto, inquilino: o.inquilino ?? null, urls
        });
        return { cuenta: cuenta.id, proveedor: o.proveedor, estado, url, caduca_en_ms: VIDA_ESTADO_MS };
    }

    /**
     * La vuelta del consentimiento: `GET /api/v1/correo/oauth/volver?code=…&state=…[&proveedor=…]`. Canjea el código, guarda el
     * `refresh_token` en su fichero y deja la cuenta lista. Un `state` que no está (o que ya se usó) se rechaza.
     */
    async function volver({ code, state, proveedor = null, error = null }) {
        // El proveedor puede volver con un `error` en vez de un código (el dueño dijo que no, o el cliente está mal): se dice lo
        // que dijo, sin gastar el testigo como si fuera un canje.
        if (!code && error) {
            // El testigo se gasta igualmente: un consentimiento rechazado no se puede reintentar con el mismo enlace.
            almacen.usarEstadoOAuth({ estado: state, ahora: Date.now(), vidaMs: VIDA_ESTADO_MS });
            throw fallo(`el consentimiento no se dio (${String(error)}): vuelve a empezar la autorización`, 400, "consentimiento_rechazado");
        }
        const gastado = almacen.usarEstadoOAuth({ estado: state, ahora: Date.now(), vidaMs: VIDA_ESTADO_MS });
        if (!gastado) {
            throw fallo("el consentimiento vuelve sin un testigo válido (o ya se usó): vuelve a empezar la autorización", 400, "estado_mal");
        }
        if (gastado.caducado) {
            throw fallo(`el consentimiento ha tardado más de ${Math.round(VIDA_ESTADO_MS / 60_000)} minutos: vuelve a empezar la autorización`, 400, "estado_caducado");
        }
        const cuenta = deId(gastado.cuenta);
        const o = cuenta.config?.oauth ?? {};
        const cual = proveedor ?? o.proveedor;
        if (cual !== o.proveedor) throw fallo(`el consentimiento es de ${cual} y la cuenta va por ${o.proveedor}`, 400, "proveedor_mal");
        // El testigo es de la cuenta que empezó la autorización **y de su proveedor**: si la cuenta cambió de proveedor entre el
        // `autorizar` y la vuelta, este consentimiento no es suyo.
        if (gastado.proveedor && gastado.proveedor !== o.proveedor) {
            throw fallo(`el consentimiento se empezó para ${gastado.proveedor} y la cuenta va por ${o.proveedor}: vuelve a empezar la autorización`, 400, "proveedor_mal");
        }
        let secreto = null;
        if (o.secreto) {
            try {
                const { leerSecreto } = await import("./credenciales.mjs");
                secreto = leerSecreto(o.secreto, { base: secretos, motivo: "cliente OAuth de " + cuenta.correo });
            } catch (e) {
                log("no pude leer el secreto del cliente OAuth (¿es un cliente público?)", { cuenta: cuenta.id, error: e.message });
            }
        }
        const r = await canjearCodigo({
            proveedor: o.proveedor, cliente: o.cliente, secreto, inquilino: o.inquilino ?? null,
            codigo: code, publica, verificador: gastado.verificador ?? null, urls
        });
        if (!r.refresco) {
            throw fallo(`${o.proveedor} no devolvió una autorización nueva (¿ya estaba autorizada esta cuenta?): quita el permiso en el proveedor y vuelve a empezar`, 400, "sin_refresco");
        }
        guardarSecretoDeCuenta({ base: secretos, nombre: `${cuenta.id}.refresco`, valor: r.refresco });
        conectores.olvidar?.(cuenta.id);
        log("cuenta autorizada", { cuenta: cuenta.id, proveedor: o.proveedor });
        return { cuenta: cuenta.id, correo: cuenta.correo, autorizada: true, proveedor: o.proveedor };
    }

    return { listar, alta, probar, baja, autorizar, volver };
}
