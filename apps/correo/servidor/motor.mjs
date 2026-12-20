// El motor del correo: una sola puerta para leer y escribir, la misma para la puerta, las apps y los agentes.
//
// - **Las acciones son las del prototipo**: `buscar`, `leer`, `hilo`, `adjunto`, `enviar`, `responder`, `mover`, `carpetas`, `reglas`…
//   con sus mismos nombres, argumentos y resultados (las apps de Apple y los agentes ya están programados contra esa lista), más
//   los IDs `c_` del contrato (§6) en todo lo que sale. Ver `docs/API.md`.
// - **Escribir es primero en el proveedor y después en la copia**: `mover`, `marcar`, `etiquetar`, `enviar` hablan con Gmail o con
//   IMAP/SMTP, y solo si eso sale bien se toca la copia local. Si el proveedor no responde (un 5xx, un corte), la orden queda en la
//   `cola` del almacén y se reintenta sola: nada se pierde si el servidor se cae, y la ventana recibe «pendiente» en vez de un
//   error que le haga creer que no se hizo.
// - **Leer nunca espera al proveedor**: los cuerpos y los adjuntos se bajan al pedirlos si no están en la copia, y se quedan.
// - **Reglas**: los filtros, iguales para todas las cuentas, se aplican al correo nuevo de Recibidos al sincronizar (y a mano
//   con `aplicar_regla`). `alLlegarCorreo` es el enganche para lo que vendrá después (webhooks, análisis con la memoria, el aviso de
//   ntfy): aquí solo se aplican las reglas.
// - **Modo solo lectura** (`soloLectura`, `ATENEA_CORREO_SOLO_LECTURA=1`): la lista `SOLO_LEER` es lo único que pasa. Todo lo demás
//   contesta «el servidor está en modo solo lectura» y no llega ni al proveedor ni a la copia; la cola de escrituras no corre,
//   `leer` con `marcar_leido` se rechaza (no marca nada) y las reglas no se aplican al correo nuevo. Es una opción de
//   configuración, para una instalación que solo quiere mirar el correo.
//   Sincronizar y leer siguen igual, y no marcan nada: todo lo que baja un cuerpo va con `BODY.PEEK` y los buzones se abren con
//   `EXAMINE`. Falla cerrado: una acción nueva que no esté en `SOLO_LEER` no pasa hasta que se decida que es de lectura.
//
// Sin dependencias.

import { AsyncLocalStorage } from "node:async_hooks";

import { interpretarConsulta, lista, USOS_MOVER, corto, idGmail, randomHex, direccionesDeTexto } from "./almacen.mjs";
import { partirDe } from "./sincronizador.mjs";
import { citaDe, idDeCorreo, normalizarMessageId } from "./ids.mjs";
// Quién decide si una petición pide marcar como leído: la misma función para el permiso y para marcar de verdad.
import { pideMarcarLeido, pideSimulacion } from "./permisos.mjs";

/**
 * El mensaje sin su cabecera `Bcc:` (Cco), para lo que sale a la red. El resto de bytes no se toca: se trabaja en latin1 para que
 * un adjunto binario siga siendo el mismo byte a byte.
 */
export function sinCco(fuente) {
    const texto = fuente.toString("latin1");
    const corte = texto.indexOf("\r\n\r\n");
    if (corte === -1) return fuente;
    const lineas = texto.slice(0, corte).split("\r\n");
    const limpias = [];
    let saltando = false;
    for (const linea of lineas) {
        if (/^bcc:/i.test(linea)) {
            saltando = true;
            continue;
        }
        if (saltando && /^[ \t]/.test(linea)) continue;
        saltando = false;
        limpias.push(linea);
    }
    return Buffer.from(limpias.join("\r\n") + texto.slice(corte), "latin1");
}

/** El tope de un adjunto que se puede pedir por la API (el mismo que admite la CLI). */
const MAX_ADJUNTO = 10 * 1024 * 1024;
/** Lo que se reintenta una escritura antes de rendirse y contarlo. */
const MAX_INTENTOS = 12;
/**
 * Lo que se espera a que el dueño decida con un envío dudoso: `retiene_hasta` muy lejos, para que el reloj no lo vuelva a coger
 * nunca. Un envío que pudo llegar al proveedor no se reenvía solo (comprobación del PR #2, punto 3): lo decide su dueño.
 */
const ESPERA_AL_DUENO = 8.64e15;

/**
 * Las acciones que no cambian NADA fuera de la copia local: las únicas que pasan con el modo solo lectura. Es una lista blanca y
 * no una negra a propósito: si mañana se añade una acción y nadie la apunta aquí, el prototipo la rechaza en vez de dejar que
 * escriba en los buzones del dueño. `guardar_adjunto` no está porque escribe en sus archivos (aunque no en el correo), y `al_dia`
 * tampoco: fuerza trabajo contra el proveedor, y el modo es para mirar.
 */
export const SOLO_LEER = new Set([
    "cuentas", "buscar", "correos", "leer", "hilo", "adjunto", "carpetas", "borradores", "leer_borrador", "preparar", "reglas",
    "sin_confirmar", "salud", "envios", "resolver", "usos", "previsualizar_regla"
]);

/**
 * Un error de la API. `codigo` es el número de siempre (1 lo demás, 2 de uso, 3 de permiso o modo solo lectura) y con él se elige
 * el estado HTTP del contrato (§5); `opciones` deja fijar a mano el estado y el código corto cuando el error tiene nombre propio
 * (un 409 de versión de borrador, un 404 de correo que no está…).
 */
export class FalloApi extends Error {
    constructor(mensaje, codigo = 1, opciones = {}) {
        super(mensaje);
        this.name = "FalloApi";
        this.codigo = codigo;
        // El estado HTTP, siempre: el que se pida o el que toca por el código (3 es de permiso o de modo solo lectura).
        this.http = opciones.http ?? (codigo === 3 ? 403 : 400);
        if (opciones.codigoTexto) this.codigoTexto = opciones.codigoTexto;
        if (opciones.detalle) this.detalle = opciones.detalle;
    }
}

const esObjeto = v => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * El nombre de un adjunto, limpio: sin ruta, sin caracteres de control y sin los puntos del principio (lo dicta quien manda el
 * correo, así que puede traer `../../etc/passwd` o un `\r\n`). Es lo que devuelve `guardar_adjunto`, para que cada ventana no
 * tenga que acordarse de limpiarlo.
 */
export function nombreSeguro(nombre) {
    const texto = String(nombre ?? "")
        .replace(/\\/g, "/")
        .split("/")
        .pop()
        ?.replace(/[\u0000-\u001f\u007f]/g, "")
        .replace(/^\.+/, "")
        .trim();
    return texto || "adjunto";
}

/** Una carpeta relativa para los archivos del dueño: sin `..`, sin rutas absolutas y sin caracteres raros. */
export function carpetaSegura(carpeta, porDefecto = "Correo/Adjuntos") {
    const partes = String(carpeta ?? "")
        .replace(/\\/g, "/")
        .split("/")
        .map(x => x.replace(/[\u0000-\u001f\u007f]/g, "").trim())
        .filter(x => x && x !== "." && x !== "..");
    return partes.length ? partes.join("/") : porDefecto;
}

/** Una cabecera de direcciones como lista de textos: `[{nombre, correo}]`, `["a@x"]`, «Ana <a@x>, b@y» o su JSON. */
export function direccionesDe(valor) {
    // `{ name, address }` es lo que dan Gmail e IMAP y lo que se guarda; `{ nombre, correo }`, lo que da `mime`.
    const uno = v => {
        if (typeof v === "string") return v;
        const address = v?.address ?? v?.correo ?? null;
        if (!address) return null;
        const nombre = v?.name ?? v?.nombre ?? "";
        return nombre ? `${nombre} <${address}>` : address;
    };
    let lista = valor;
    if (typeof lista === "string") {
        const t = lista.trim();
        if (t.startsWith("[")) {
            try {
                lista = JSON.parse(t);
            } catch {
                lista = [t];
            }
        } else lista = t ? t.split(/,\s*(?![^<]*>)/) : [];
    }
    return (Array.isArray(lista) ? lista : lista ? [lista] : []).map(uno).filter(Boolean);
}

/**
 * Direcciones de cualquier forma → siempre `[{ name, address }]`: cadenas («a@x», «Ana <a@x>», «a@x, b@y», un grupo), objetos
 * `{ name, address }` o `{ nombre, correo }`, listas que mezclen todo eso, o el JSON de una lista. Es la forma única de `para`, `cc`
 * y `cco` al salir (`preparar`) y la que aceptan al entrar (`enviar`, `responder`, `reenviar`). Con `invalidos` (una lista) se
 * apunta lo que no era una dirección, para que quien envía lo sepa en vez de mandar el correo sin esa persona.
 */
export function comoDirecciones(valor, invalidos = null) {
    const salida = [];
    const poner = v => {
        if (v === null || v === undefined || v === "") return;
        if (Array.isArray(v)) {
            for (const x of v) poner(x);
            return;
        }
        if (typeof v === "string") {
            const texto = v.trim();
            if (texto.startsWith("[")) {
                try {
                    const json = JSON.parse(texto);
                    if (Array.isArray(json)) return poner(json);
                } catch {
                    /* no era JSON: una cabecera cruda que empieza por «[» */
                }
            }
            salida.push(...direccionesDeTexto(texto, invalidos));
            return;
        }
        if (typeof v === "object") {
            const address = String(v.address ?? v.correo ?? "").trim();
            if (address.includes("@") && !/\s/.test(address)) salida.push({ name: String(v.name ?? v.nombre ?? "").trim(), address });
            else invalidos?.push(JSON.stringify(v));
        }
    };
    poner(valor);
    return salida;
}

/** Sin repetir (sin mirar mayúsculas), la primera vez que sale; si una repetida trae nombre y la primera no, se le queda el nombre. */
function sinRepetir(direcciones) {
    const vistas = new Map();
    for (const d of direcciones) {
        const clave = d.address.toLowerCase();
        const antes = vistas.get(clave);
        if (!antes) vistas.set(clave, { name: d.name ?? "", address: d.address });
        else if (!antes.name && d.name) antes.name = d.name;
    }
    return [...vistas.values()];
}

/** Lo obligatorio de cada acción, para contestar «falta X» en vez de un error de dentro. */
const OBLIGATORIO = {
    leer: [],
    hilo: ["id"],
    adjunto: ["id", "indice"],
    guardar_adjunto: ["id", "indice"],
    enviar: ["para", "asunto"],
    responder: ["id"],
    reenviar: ["id", "para"],
    mover: ["ids", "destino"],
    etiquetar: ["ids", "carpeta"],
    marcar: ["ids"],
    borrar_carpeta: ["carpeta"],
    crear_carpeta: ["nombre"],
    renombrar_carpeta: ["carpeta", "nombre"],
    leer_borrador: ["id"],
    enviar_borrador: ["id"],
    borrar_borrador: ["id"],
    editar_regla: ["id"],
    borrar_regla: ["id"],
    aplicar_regla: ["id"],
    previsualizar_regla: ["id"]
};

/**
 * Crea el motor. `sincronizador` es opcional: con él, `al_dia` fuerza una pasada; sin él (pruebas), las acciones de escritura
 * funcionan igual y solo falta ese atajo.
 *
 * `soloLectura` (el prototipo arrancaba así) cierra todas las escrituras: ver `SOLO_LEER`.
 */
export function crearMotor({
    almacen, conectores, sincronizador = null, motor = null, log = () => {}, ahora = () => Date.now(), soloLectura = false,
    // Los segundos que se retiene un envío antes de mandarlo de verdad (se puede deshacer), y lo que se usa para comprobar con el
    // proveedor si un envío dudoso llegó a salir (buscar en Enviados por su `Message-ID`).
    retencionMs = 0, memoria = null,
    // El latido de un envío en marcha y el silencio que se tolera antes de darlo por muerto (el margen es varias veces el latido:
    // mide el silencio del proceso, no lo que tarde el proveedor), y cada cuánto y cuántas veces se busca un dudoso en Enviados
    // antes de dejarlo para que su dueño decida.
    latidoMs = 15_000, margenAtascoMs = 60_000, esperaMiradasMs = 30_000, miradas = 3, miradasSinPoder = 6
} = {}) {
    if (!almacen) throw new Error("crearMotor: falta el almacén");
    if (!conectores) throw new Error("crearMotor: faltan los conectores");
    let mimeDelServicio = null;
    const mime = async () => (mimeDelServicio ??= await import("./mime.mjs"));

    // --- el modo solo lectura ----------------------------------------------------------------------------------------

    /** El error único del modo solo lectura: el mismo para el socket, la API y cualquier clave. */
    const noSePuedeEscribir = accion => new FalloApi(
        `el servidor del correo está en modo solo lectura: no se puede «${accion}» (buscar, leer, hilo, adjuntos y carpetas sí)`,
        3
    );

    /** Lo que no es escribir pero tampoco es leer: forzar una pasada de sincronización contra el proveedor. */
    const noSeFuerzaLaSincronizacion = () => new FalloApi(
        "el servidor del correo está en modo solo lectura: aquí no se fuerza una sincronización (ni «al_dia» ni «buscar --servidor»); va a su ritmo, y lo que hay en la copia ya se puede leer",
        3
    );

    /** `true` si esta petición tendría que escribir en el proveedor o fuera. Se llama antes de tocar nada. */
    const prohibido = (accion, argumentos) => {
        if (!soloLectura) return false;
        // `aplicar_regla` con `simular` no escribe nada: es una vista previa y se puede pedir también en solo lectura. El permiso
        // sigue siendo el de siempre (`gestionar`), que lo comprueba la API antes de llegar aquí.
        if (pideSimulacion(accion, argumentos)) return false;
        if (!SOLO_LEER.has(accion)) return true;
        // `leer` con `marcar_leido` es una escritura escondida: la decide la misma función que el permiso, así que no hay forma
        // de pedirla que se cuele. No se ignora en silencio: el que lo pide se entera.
        return accion === "leer" && pideMarcarLeido(argumentos);
    };

    // --- utilidades --------------------------------------------------------------------------------------------------

    /** La cuenta por id, dirección, remitente o nombre corto («gmail», «trabajo»…), como la CLI. */
    const cuentaDe = referencia => {
        const cuentas = almacen.cuentas();
        if (!referencia) return null;
        const r = String(referencia).trim().toLowerCase();
        return cuentas.find(c => c.id === r)
            ?? cuentas.find(c => String(c.correo).toLowerCase() === r)
            ?? cuentas.find(c => (c.remitentes ?? []).some(x => String(x.address ?? x).toLowerCase() === r))
            ?? cuentas.find(c => String(c.nombre ?? "").toLowerCase() === r)
            ?? null;
    };

    /** El 404 de una cuenta que no está: el mismo que `GET /cuentas/<id>` (`no_esta`), para cualquier acción que la acepte. */
    const noHayCuenta = referencia => new FalloApi(
        `no hay la cuenta «${referencia}». Mira «correo cuentas»`, 2, { http: 404, codigoTexto: "no_esta" }
    );

    /**
     * La cuenta que pide un argumento `cuenta`, o `null` si no pide ninguna. Si pide una que no existe, **404**: nunca se cambia
     * por «todas» ni por «la primera». Antes `cuentaDe(x)?.id ?? null` convertía una cuenta mal escrita en «sin filtro»: `al_dia`
     * sincronizaba todas, `mover` buscaba en todas y `enviar` mandaba desde la primera (lo que salió al probar la app).
     */
    const cuentaPedida = referencia => {
        if (referencia === undefined || referencia === null || String(referencia).trim() === "") return null;
        const c = cuentaDe(referencia);
        if (!c) throw noHayCuenta(referencia);
        return c;
    };

    /** Las cuentas a las que se refiere un argumento `cuenta` (una, varias con comas, o todas). */
    const cuentasDe = referencia => {
        if (!referencia) return almacen.cuentas();
        const nombres = String(referencia).split(",").map(x => x.trim()).filter(Boolean);
        const salida = [];
        for (const n of nombres) {
            const c = cuentaDe(n);
            if (!c) throw noHayCuenta(n);
            if (!salida.includes(c)) salida.push(c);
        }
        return salida;
    };

    const cuentaDeId = id => {
        const c = String(id ?? "").split(".")[0];
        return almacen.cuentas().find(x => x.id === c) ?? null;
    };

    /** La cuenta de un mensaje de la copia (o `null`). */
    const cuentaDeMensaje = fila => almacen.cuentas().find(c => c.id === fila.cuenta) ?? null;

    /**
     * Un mensaje de la copia por id, o un error que diga qué hacer. `{ cuenta }` resuelve el `c_` en esa cuenta (el mismo correo
     * puede estar en dos buzones) y `{ copia }` elige entre dos copias del mismo `c_` dentro de una cuenta (el sustituto del §6
     * se lo pone igual a dos correos del mismo segundo). Sin ellas manda la primera en el tiempo, que es lo que hacía antes.
     */
    const exigirMensaje = (id, { cuenta = null, copia = null } = {}) => {
        const deLaCuenta = cuentaPedida(cuenta);
        const m = almacen.mensaje(id, { ...(deLaCuenta ? { cuenta: deLaCuenta.id } : {}), ...(copia ? { copia } : {}) });
        if (!m) {
            const donde = cuenta ? `en la cuenta «${cuenta}»` : "en la copia";
            throw new FalloApi(
                `no hay el correo ${id} ${donde}${copia ? ` (copia ${copia})` : ""}. Búscalo con «correo buscar» (o el id es de una cuenta que aún no se ha sincronizado)`,
                1
            );
        }
        return m;
    };

    /** La fecha de un argumento ISO (o el número en milisegundos). */
    const fecha = v => {
        if (Number.isFinite(v)) return v;
        const t = v ? Date.parse(String(v)) : NaN;
        return Number.isFinite(t) ? t : undefined;
    };

    /** La carpeta de la copia a la que va un destino («archivo», «papelera», una carpeta o etiqueta). */
    const destinoDe = (cuenta, destino) => String(destino ?? "").trim();

    /** Una cuenta con su cliente de Gmail o su conexión IMAP; el que lo abre lo cierra (`abrir`). */
    async function abrir(cuenta) {
        if (cuenta.tipo === "gmail") return { gmail: conectores.gmail(cuenta), cerrar: async () => {} };
        const imap = await conectores.imap(cuenta);
        return { imap, cerrar: () => imap.cerrar() };
    }

    // --- escrituras en el proveedor -----------------------------------------------------------------------------------

    /**
     * Hace una escritura en el proveedor. Si falla por algo que puede pasar (red, 5xx, un corte), la deja en la cola y devuelve
     * `{ pendiente: true }`; si falla por algo que no va a mejorar (un 400, un mensaje que ya no está), lanza el error.
     */
    /**
     * Los fallos en los que el proveedor **no llegó a ver el mensaje**: reintentar es seguro. En los demás, con un envío, pudo
     * aceptarlo antes de que se perdiera la respuesta. `ambiguo === false` lo dice Gmail; los códigos de red, los de una conexión que
     * ni se abrió. (Aquí había un `e.antesDeDatos` que no ponía nadie: se leía como una protección y no lo era; comprobación del
     * PR #2, 3.6.)
     */
    const seguroQueNoSalio = e => e?.ambiguo === false
        || ["ECONNREFUSED", "EAI_AGAIN", "ENOTFOUND", "EHOSTUNREACH"].includes(e?.code);

    /**
     * Si la orden que se está ejecutando viene de la cola. Va por contexto asíncrono y no por una bandera del módulo: mientras
     * una pasada de la cola está metiendo una orden (hasta un minuto), un envío del usuario tiene que seguir apuntándose.
     */
    const colaEnCurso = new AsyncLocalStorage();

    /**
     * Si hay una pasada de los envíos en marcha en este proceso. El reloj del servicio es un `setInterval` que no espera a la
     * pasada anterior: sin este cerrojo, dos pasadas a la vez se llevaban los mismos envíos y uno salía dos veces (comprobación
     * del PR #2, 3.1).
     */
    let pasadaEnMarcha = false;

    /**
     * Hace una escritura en el proveedor. Si falla por algo que puede pasar (red, 5xx, un corte), la deja en la cola y devuelve
     * `{ pendiente: true }`; si falla por algo que no va a mejorar (un 400, un mensaje que ya no está), lanza el error.
     *
     * Aquí no se encola nunca un envío: los envíos van por su tabla (`envios`), donde un «no sé si salió» se resuelve comprobando
     * el `Message-ID` con el proveedor. El `sin_confirmar` de la cola era código muerto (auditoría del PR #2, punto 3.8).
     */
    async function escribir(cuenta, accion, argumentos, hacer) {
        // El segundo cerrojo del modo solo lectura: `llamar` ya no deja llegar aquí, y lo que se cuele por dentro (las reglas del
        // correo nuevo) se para también. Aquí no hay cola: no se apunta nada para después.
        if (soloLectura) throw noSePuedeEscribir(accion);
        try {
            return await hacer();
        } catch (e) {
            const temporal = e?.temporal === true || ["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN"].includes(e?.code);
            if (!temporal) throw e;
            if (colaEnCurso.getStore()) throw e;
            const id = almacen.encolar({ cuenta: cuenta.id, accion, argumentos, error: e.message });
            log("escritura en cola: el proveedor no responde", {
                cuenta: cuenta.id, accion, cola: id, error: e.message
            });
            return { pendiente: true, cola: Number(id), motivo: e.message };
        }
    }

    /** Una cuenta IMAP: en qué carpeta está el mensaje, para poder escribir en ella. */
    const carpetaDe = (fila, cuenta) => fila.ruta ?? almacen.rutaDeUso(cuenta.id, "entrada") ?? "INBOX";

    /**
     * Los mensajes de una lista agrupados por cuenta y carpeta, y los que no están en la copia aparte (`faltan`, cada uno con su
     * error). Antes, uno que faltara tiraba la petición entera aunque los demás sí estuvieran; ahora se dice por correo, como en
     * `mover`.
     */
    function porCarpetaYCuenta(ids, { cuenta: pedida = null, copia = null } = {}) {
        const grupos = new Map();
        const faltan = [];
        const soloDe = cuentaPedida(pedida)?.id ?? null;
        for (const id of ids) {
            let fila;
            try {
                fila = exigirMensaje(id, { cuenta: soloDe, copia });
            } catch (e) {
                faltan.push({ ...errorDe(id, e), codigo: "no_esta" });
                continue;
            }
            const cuenta = cuentaDeMensaje(fila);
            if (!cuenta) {
                faltan.push({ id, error: `no hay la cuenta del correo ${id}`, codigo: "no_esta" });
                continue;
            }
            const clave = `${cuenta.id}\u0000${fila.ruta ?? ""}`;
            const g = grupos.get(clave) ?? { cuenta, ruta: fila.ruta ?? null, filas: [] };
            g.filas.push(fila);
            grupos.set(clave, g);
        }
        return { grupos: [...grupos.values()], faltan };
    }

    /**
     * Un correo que no se pudo hacer, para la lista `errores`: su id, la frase y un código corto (`no_esta` si no está en la copia;
     * el del fallo si lo trae; `no_se_hizo` si lo rechazó el proveedor).
     */
    const errorDe = (id, e) => ({ id, error: String(e?.message || e), codigo: e?.codigoTexto ?? "no_se_hizo" });

    // --- acciones de lectura ------------------------------------------------------------------------------------------

    /** Lo que la CLI enseña en `correo cuentas`. */
    function cuentas() {
        const salud = sincronizador?.salud?.() ?? {};
        return almacen.cuentas().map(c => ({
            id: c.id,
            correo: c.correo,
            tipo: c.tipo,
            // El nombre que se le puso a la cuenta (la web lo enseña en vez de lo de antes de la `@`).
            ...(c.nombre ? { nombre: c.nombre } : {}),
            estado: salud[c.id]?.error ? "error" : (salud[c.id]?.ultimo ? "al día" : "sin sincronizar"),
            ...(salud[c.id]?.error ? { error: salud[c.id].error } : {}),
            remitentes: (c.remitentes ?? []).map(r => (r.name ? `${r.name} <${r.address}>` : r.address)),
            carpetas: almacen.carpetas(c.id).map(f => (f.uso ? `${f.ruta} (${f.uso})` : f.ruta))
        }));
    }

    /**
     * Un mensaje en la forma que devuelven `buscar` y `borradores`: **el id es el `c_` del contrato** (§6) y el `id_c` lo repite
     * (para quien lo busque por su nombre). El id interno (el que sabe volver al proveedor) no sale de aquí.
     */
    function filaParaAgente(f, repetidos = null) {
        const cuenta = cuentaDeMensaje(f);
        const id = f.id_c ?? f.id;
        return {
            id,
            id_c: id,
            cuenta: cuenta?.correo ?? f.cuenta,
            // Solamente cuando el `c_` está repetido dentro de la cuenta: dos correos distintos que el §6 llama igual (o dos
            // buzones). Entonces la entrada dice cuál es por su copia, que es lo que se pasa en `{ copia }` para leerla, marcarla
            // o moverla. Sin repetidos no sale: lo que sale son los `c_` del contrato.
            ...(repetidos?.has(id) ? { copia: f.id } : {}),
            fecha: new Date(f.fecha).toISOString(),
            de: f.de_nombre ? `${f.de_nombre} <${f.de_correo}>` : f.de_correo,
            para: direccionesDe(f.para).join(", "),
            cc: f.cc ? direccionesDe(f.cc).join(", ") : undefined,
            asunto: f.asunto,
            extracto: f.extracto,
            leido: f.leido,
            ...(f.destacado ? { destacado: true } : {}),
            ...(f.con_adjuntos ? { adjuntos: f.adjuntos?.map(a => ({ indice: a.indice, nombre: a.nombre, tipo: a.tipo, tamano: a.tamano })) } : {}),
            carpetas: f.carpetas
        };
    }

    /** Los nombres con los que se pide una carpeta, como en main: «Recibidos», «Enviados», «Papelera»… */
    const CARPETAS_DE_SIEMPRE = {
        recibidos: "entrada", entrada: "entrada", inbox: "entrada",
        enviados: "enviados", sent: "enviados", borradores: "borradores", drafts: "borradores",
        papelera: "papelera", trash: "papelera", spam: "spam",
        archivo: "archivo", archivados: "archivo", destacados: "destacados", todos: "todos"
    };

    /** `--carpeta <nombre>`: vale el nombre de la carpeta, su ruta (la etiqueta) o uno de los de siempre. */
    function carpetaPedida(cuenta, nombre) {
        const t = String(nombre ?? "").trim();
        if (!t) return "";
        const uso = CARPETAS_DE_SIEMPRE[t.toLowerCase()];
        if (uso) return almacen.rutaDeUso(cuenta.id, uso) ?? uso;
        const f = almacen.carpetas(cuenta.id).find(x => x.ruta === t || String(x.nombre ?? "").toLowerCase() === t.toLowerCase());
        return f ? f.ruta : t;
    }

    /**
     * Una página de la copia **mezclando las cuentas como una sola lista**. El cursor va sobre el orden de la bandeja unificada
     * (`fecha DESC, id DESC`) y no sobre el de cada cuenta: cada cuenta devuelve lo suyo **después del mismo cursor** y el corte se
     * hace al mezclar. Antes se pedía una página a cada cuenta y se devolvía el `siguiente` de la última que tenía más, así que al
     * mezclar y cortar se quedaban correos entre el corte de una cuenta y el cursor que se devolvía: con dos cuentas y `limite` 10
     * salían 65 de 66 (comprobación de la web de Correo, hallazgo 7).
     *
     * `carpeta` puede ser una función de la cuenta (cada una llama a su carpeta como quiera).
     */
    function paginaDeLaCopia({ cuentas, limite, despues = null, q = undefined, carpeta = "", extra = {}, subcadena = false }) {
        const filas = [];
        let algunaTieneMas = false;
        for (const c of cuentas) {
            const pagina = almacen.listarPagina({
                cuenta: c.id, n: limite, despues,
                q, carpeta: typeof carpeta === "function" ? carpeta(c) : carpeta, extra, subcadena
            });
            filas.push(...pagina.correos);
            if (pagina.siguiente) algunaTieneMas = true;
        }
        filas.sort((x, y) => y.fecha - x.fecha || (x.id < y.id ? 1 : x.id > y.id ? -1 : 0));
        const correos = filas.slice(0, limite);
        const ultimo = correos.at(-1);
        const hayMas = algunaTieneMas || filas.length > limite;
        return { correos, siguiente: hayMas && ultimo ? { fecha: ultimo.fecha, id: ultimo.id } : null };
    }

    /** `buscar`: la copia local, con la sintaxis de Gmail, y el total exacto si se pide. */
    async function buscar(a = {}) {
        const pedida = cuentaPedida(a.cuenta);
        const cuentas = pedida ? [pedida] : almacen.cuentas();
        // `--servidor` fuerza una pasada contra el proveedor: en solo lectura no se hace, y no solo porque la lista blanca lo
        // rechace antes de llegar aquí, sino también por dentro (el cerrojo no depende de quién llame).
        if (a.servidor && !soloLectura) await sincronizador?.alDia?.(cuentas.length === 1 ? cuentas[0].id : null).catch(() => {});
        // El mismo tope que cualquier lista del contrato (§5: 200). Cada cuenta pone sus `limite` más nuevos y el corte se hace al
        // mezclar.
        const limite = Math.min(Math.max(Number(a.limite ?? 20), 1), 200);
        const extra = {
            de: a.de, para: a.para, asunto: a.asunto, adjuntos: a.adjuntos ? true : undefined,
            destacado: a.destacados ? true : undefined, desde: fecha(a.desde), hasta: fecha(a.hasta),
            leido: a.no_leidos ? false : undefined
        };
        let total = 0;
        for (const c of cuentas) {
            total += almacen.contar({ cuenta: c.id, q: a.consulta, carpeta: a.carpeta ? carpetaPedida(c, a.carpeta) : "", extra, subcadena: a.subcadena });
        }
        // Hasta `limite` de CADA cuenta, y se mezcla después: el corte se hace al mezclar, así que no se puede perder lo que va por
        // delante (auditoría del 2026-11-30, punto 4). Y el `siguiente`, como en la lista (§5).
        const pagina = paginaDeLaCopia({
            cuentas, limite, despues: a.despues ?? null, q: a.consulta,
            carpeta: c => (a.carpeta ? carpetaPedida(c, a.carpeta) : ""), extra, subcadena: a.subcadena
        });
        const repetidos = new Set();
        for (const c of cuentas) for (const id of almacen.idCsRepetidos(c.id)) repetidos.add(id);
        const correos = pagina.correos.map(f => filaParaAgente(f, repetidos));
        if (a.detalle_adjuntos) for (const c of correos) if (c.adjuntos) c.lista_adjuntos = c.adjuntos;
        if (!a.con_total) return correos;
        return { total, mostrando: correos.length, correos, siguiente: pagina.siguiente };
    }

    /**
     * `correos`: la lista de la copia, paginada como manda el contrato (§5): `?limite=` (50 por defecto, 200 como mucho) y
     * `?despues=<cursor>`, con `siguiente` en la respuesta si hay más. El cursor lo pone y lo lee la API.
     */
    function correos(a = {}) {
        const pedida = cuentaPedida(a.cuenta);
        const cuentas = pedida ? [pedida] : almacen.cuentas();
        const limite = Math.min(Math.max(Number(a.limite ?? 50), 1), 200);
        const pagina = paginaDeLaCopia({
            cuentas, limite, despues: a.despues ?? null, q: a.q ?? a.consulta,
            carpeta: c => (a.carpeta ? carpetaPedida(c, a.carpeta) : ""),
            extra: { desde: fecha(a.desde), hasta: fecha(a.hasta), leido: a.no_leidos ? false : undefined },
            subcadena: a.subcadena
        });
        const repetidos = new Set();
        for (const c of cuentas) for (const id of almacen.idCsRepetidos(c.id)) repetidos.add(id);
        // Con `hilos`, cada fila dice de qué conversación es y cuántos mensajes tiene (y cuántos sin leer): así quien pinta la lista
        // puede enseñar una fila por conversación. Es opcional para no cargar con ello a quien no lo pide (agentes, `buscar`).
        const conHilo = f => {
            const fila = filaParaAgente(f, repetidos);
            if (!a.hilos) return fila;
            const { mensajes, sin_leer: sinLeer } = almacen.resumenDeHilo(f.cuenta, f.hilo);
            return { ...fila, hilo: f.hilo, mensajes_en_hilo: mensajes, sin_leer_en_hilo: sinLeer };
        };
        return { correos: pagina.correos.map(conHilo), siguiente: pagina.siguiente };
    }

    /** `leer`: el correo entero, bajando el cuerpo si no está en la copia. */
    async function leerUno(id, { marcarLeido = false, cuenta: deLaCuenta = null, copia = null } = {}) {
        const f = exigirMensaje(id, { cuenta: deLaCuenta, copia });
        const f2 = await asegurarCuerpo(f);
        const cuenta = cuentaDeMensaje(f2);
        if (marcarLeido && !f2.leido) await marcar({ ids: [f2.id], leido: true }).catch(e => log("no pude marcar como leído", { id, error: e.message }));
        const idC = f2.id_c ?? f2.id;
        return {
            id: idC,
            id_c: idC,
            cuenta: cuenta?.correo ?? f2.cuenta,
            // Cuál de las copias es, cuando el `c_` está repetido en la cuenta (dos correos que el §6 llama igual, o dos buzones): es
            // lo que se pasa en `{ copia }` para volver a ella. La lista ya lo llevaba; al abrir uno de los dos no se sabía cuál era
            // (comprobación del PR #2, 3.6).
            ...(almacen.idCsRepetidos(f2.cuenta).has(idC) ? { copia: f2.id } : {}),
            fecha: new Date(f2.fecha).toISOString(),
            de: f2.de_nombre ? `${f2.de_nombre} <${f2.de_correo}>` : f2.de_correo,
            para: direccionesDe(f2.para).join(", "),
            cc: f2.cc ? direccionesDe(f2.cc).join(", ") : undefined,
            asunto: f2.asunto,
            texto: String(f2.cuerpo_texto ?? "").slice(0, 60_000),
            // El cuerpo en HTML **tal cual viene**, sin limpiarlo: quitarlo dejaba a la web sin nada que pintar (comprobación de la
            // web de Correo, hallazgo «la API no manda el `html`»). Lo aísla quien lo pinta (la web, con su `iframe` sin scripts); el
            // servidor no toca los bytes del correo de nadie.
            html: f2.cuerpo_html ?? null,
            adjuntos: (f2.adjuntos ?? []).filter(x => !x.enLinea).map(x => ({ indice: x.indice, nombre: x.nombre, tipo: x.tipo, tamano: x.tamano })),
            carpetas: f2.carpetas,
            // Como en la lista (`filaParaAgente`): la vista de lectura de la app y de la web necesita saber si el correo está
            // destacado para ofrecer «Destacar» o «Quitar de destacados». Sin esto, siempre lo veía como no destacado (integración
            // con la app de Apple, encargo de integración, punto 5).
            destacado: Boolean(f2.destacado),
            mensajes_en_hilo: almacen.enHilo(f2.hilo),
            cita: citaDe({ id: f2.id_c ?? f2.id, fecha: f2.fecha, asunto: f2.asunto })
        };
    }

    /** El mensaje entero (RFC 822) de un correo, pedido a su proveedor. */
    async function fuenteDeMensaje(cuenta, f) {
        const abierto = await abrir(cuenta);
        try {
            if (abierto.gmail) return await abierto.gmail.fuente(f.gid);
            if (f.ruta) await abierto.imap.abrir(f.ruta, { escritura: false });
            return await abierto.imap.fuente(f.uid);
        } finally {
            await abierto.cerrar();
        }
    }

    /** Se asegura de que el cuerpo de un mensaje está en la copia; si no, lo baja del proveedor y lo guarda. */
    async function asegurarCuerpo(f) {
        if (f.cuerpo_ok) return f;
        const cuenta = cuentaDeMensaje(f);
        if (!cuenta) return f;
        const { analizar } = await mime();
        try {
            const fuente = await fuenteDeMensaje(cuenta, f);
            if (!fuente?.length) return f;
            const analizado = analizar(fuente);
            const adjuntos = (analizado.adjuntos ?? []).map(x => ({
                indice: x.indice, nombre: x.nombre, tipo: x.tipo, tamano: x.tamano,
                ...(x.incrustado ? { enLinea: true } : {}), ...(x.contenidoId ? { contenidoId: x.contenidoId } : {})
            }));
            const texto = analizado.texto ?? "";
            almacen.actualizarMensaje(f.id, {
                cuerpo_texto: texto, cuerpo_html: analizado.html ?? null, adjuntos: JSON.stringify(adjuntos),
                extracto: texto.replace(/\s+/g, " ").trim().slice(0, 220), cuerpo_ok: 1,
                con_adjuntos: adjuntos.some(x => !x.enLinea) ? 1 : 0,
                // Con el mensaje entero a mano, el `Reply-To` se aprovecha (una copia de antes no lo tenía).
                ...(f.responder_a === null || f.responder_a === undefined ? { responder_a: analizado.cabeceras["reply-to"] ?? "" } : {})
            });
            return almacen.mensaje(f.id) ?? f;
        } catch (e) {
            log("no pude bajar el cuerpo de un correo", { id: f.id, error: e.message });
            return f;
        }
    }

    /** `leer`: uno o varios (hasta 20), cada uno con su error si falla. */
    async function leer(a = {}) {
        const ids = a.ids?.length ? lista(a.ids) : a.id ? [a.id] : [];
        if (!ids.length) throw new FalloApi("falta id (o ids)", 2);
        // Una cuenta que no existe es un 404 de la petición, no un error dentro de cada correo de la lista.
        cuentaPedida(a.cuenta);
        // La MISMA función que decide los permisos: si dice que no hay que marcar, no se marca, venga la forma que venga.
        const marcarLeido = pideMarcarLeido(a);
        const salida = [];
        for (const id of ids.slice(0, 20)) {
            try {
                salida.push(await leerUno(id, { marcarLeido, cuenta: a.cuenta ?? null, copia: a.copia ?? null }));
            } catch (e) {
                salida.push({ id, error: String(e.message || e) });
            }
        }
        return a.ids?.length || ids.length > 1 ? salida : salida[0];
    }

    /** `hilo`: la conversación entera, del más viejo al más nuevo. */
    async function hilo(a = {}) {
        if (!a.id) throw new FalloApi("falta id", 2);
        const f = exigirMensaje(a.id, { cuenta: a.cuenta, copia: a.copia });
        // `almacen.hilo` da las filas enteras (con `gid`, `ruta`, `uid` y `cuerpo_ok`): las de lista no valen para bajar cuerpos,
        // y con ellas se pedía `/messages/undefined` en un hilo de Gmail (revisión del PR #82, punto 4).
        const mensajes = almacen.hilo(f.hilo).slice(-25);
        const salida = [];
        for (const m of mensajes) {
            const conCuerpo = m.cuerpo_ok ? m : await asegurarCuerpo(m);
            const cuenta = cuentaDeMensaje(conCuerpo);
            salida.push({
                id: conCuerpo.id_c ?? conCuerpo.id,
                id_c: conCuerpo.id_c ?? conCuerpo.id,
                cuenta: cuenta?.correo ?? conCuerpo.cuenta,
                fecha: new Date(conCuerpo.fecha).toISOString(),
                de: conCuerpo.de_nombre ? `${conCuerpo.de_nombre} <${conCuerpo.de_correo}>` : conCuerpo.de_correo,
                para: direccionesDe(conCuerpo.para),
                asunto: conCuerpo.asunto,
                texto: String(conCuerpo.cuerpo_texto ?? conCuerpo.extracto ?? "").slice(0, 20_000)
            });
        }
        return salida;
    }

    /** Los bytes de un adjunto: de la copia si está, y si no, del proveedor (y se queda). */
    async function contenidoAdjunto(f, indice) {
        const cuenta = cuentaDeMensaje(f);
        if (!cuenta) throw new FalloApi(`no hay la cuenta del correo ${f.id}`, 1);
        const conCuerpo = await asegurarCuerpo(f);
        const ficha = (conCuerpo.adjuntos ?? []).filter(x => !x.enLinea)[Number(indice)];
        if (!ficha) throw new FalloApi(`el correo ${f.id} no tiene un adjunto ${indice}`, 2);
        if (ficha.cache) {
            const guardado = almacen.leerContenido(ficha.cache);
            if (guardado) return { ficha, contenido: guardado };
        }
        const abierto = await abrir(cuenta);
        try {
            let contenido;
            if (abierto.gmail) {
                if (!ficha.adjuntoId) throw new FalloApi(`Gmail no da el adjunto «${ficha.nombre}» por separado; vuelve a leer el correo`, 1);
                contenido = await abierto.gmail.adjunto(f.gid, ficha.adjuntoId);
            } else {
                // En IMAP el adjunto se saca del mensaje entero: se guarda el mensaje en la copia y se corta la parte.
                if (f.ruta) await abierto.imap.abrir(f.ruta, { escritura: false });
                const fuente = await abierto.imap.fuente(f.uid);
                const { analizar } = await mime();
                const analizado = analizar(fuente);
                const el = (analizado.adjuntos ?? []).filter(x => !x.incrustado)[Number(indice)];
                if (!el) throw new FalloApi(`el correo ${f.id} no tiene un adjunto ${indice}`, 2);
                contenido = el.contenido;
            }
            if (contenido.length > MAX_ADJUNTO) throw new FalloApi(`el adjunto ocupa ${contenido.length} bytes; el máximo por aquí es ${MAX_ADJUNTO}`, 1);
            const ruta = almacen.guardarContenido(contenido);
            const adjuntos = (conCuerpo.adjuntos ?? []).map(x => (x.indice === ficha.indice && !x.enLinea ? { ...x, cache: ruta.split("/").pop() } : x));
            almacen.actualizarMensaje(f.id, { adjuntos: JSON.stringify(adjuntos) });
            return { ficha, contenido };
        } finally {
            await abierto.cerrar();
        }
    }

    /** `adjunto`: un adjunto por la API (texto o base64), como hoy. */
    async function adjunto(a = {}) {
        const f = exigirMensaje(a.id, { cuenta: a.cuenta, copia: a.copia });
        const { ficha, contenido } = await contenidoAdjunto(f, a.indice);
        if (/^text\/|json|xml|csv|calendar/.test(ficha.tipo)) return { nombre: ficha.nombre, tipo: ficha.tipo, texto: contenido.toString("utf8") };
        return { nombre: ficha.nombre, tipo: ficha.tipo, tamano: contenido.length, base64: contenido.toString("base64") };
    }

    /**
     * `guardar_adjunto`: deja el adjunto en los archivos del dueño. El servidor del correo **no escribe** en los archivos: devuelve
     * los bytes y la ruta propuesta, y la ventana (la CLI, por su socket de archivos) los deja. Así el correo no necesita permiso
     * sobre las notas ni sobre el disco de la casa.
     */
    async function guardarAdjunto(a = {}) {
        const f = exigirMensaje(a.id, { cuenta: a.cuenta, copia: a.copia });
        const { ficha, contenido } = await contenidoAdjunto(f, a.indice);
        return {
            nombre: nombreSeguro(a.nombre ?? ficha.nombre),
            tipo: ficha.tipo,
            tamano: contenido.length,
            base64: contenido.toString("base64"),
            carpeta: carpetaSegura(a.carpeta),
            para: "archivos"
        };
    }

    // --- escrituras --------------------------------------------------------------------------------------------------

    /** `marcar`: leído/no leído y destacado. Primero el proveedor; si no responde, a la cola. */
    async function marcar(a = {}) {
        const ids = lista(a.ids);
        if (!ids.length) throw new FalloApi("faltan ids", 2);
        if (a.leido === undefined && a.destacado === undefined) throw new FalloApi("di qué marcar: leido o destacado", 2);
        const hechos = [];
        const errores = [];
        const pendientes = [];
        const { grupos, faltan } = porCarpetaYCuenta(ids, { cuenta: a.cuenta ?? null, copia: a.copia ?? null });
        errores.push(...faltan);
        for (const grupo of grupos) {
            for (const f of grupo.filas) {
                try {
                    const r = await escribir(grupo.cuenta, "marcar", { ids: [f.id], leido: a.leido, destacado: a.destacado }, async () => {
                        const abierto = await abrir(grupo.cuenta);
                        try {
                            if (abierto.gmail) {
                                const del = { addLabelIds: [], removeLabelIds: [] };
                                if (a.leido === true) del.removeLabelIds.push("UNREAD");
                                if (a.leido === false) del.addLabelIds.push("UNREAD");
                                if (a.destacado === true) del.addLabelIds.push("STARRED");
                                if (a.destacado === false) del.removeLabelIds.push("STARRED");
                                await abierto.gmail.modificar(f.gid, del);
                            } else {
                                if (f.ruta) await abierto.imap.abrir(f.ruta);
                                if (a.leido !== undefined) await abierto.imap.marcar([f.uid], ["\\Seen"], { poner: a.leido === true });
                                if (a.destacado !== undefined) await abierto.imap.marcar([f.uid], ["\\Flagged"], { poner: a.destacado === true });
                            }
                        } finally {
                            await abierto.cerrar();
                        }
                    });
                    if (r?.pendiente) pendientes.push(f.id_c ?? f.id);
                    else {
                        const cambios = {};
                        if (a.leido !== undefined) cambios.leido = !!a.leido;
                        if (a.destacado !== undefined) cambios.destacado = !!a.destacado;
                        const carpetas = (f.carpetas ?? []).filter(l => !(a.leido === true && l === "UNREAD") && !(a.leido === false && l === "UNREAD"));
                        almacen.actualizarMensaje(f.id, { ...cambios, carpetas: JSON.stringify(a.leido === false ? [...new Set([...carpetas, "UNREAD"])] : carpetas) });
                        hechos.push(f.id_c ?? f.id);
                    }
                } catch (e) {
                    errores.push(errorDe(f.id_c ?? f.id, e));
                }
            }
        }
        return { hechos, errores, ...(pendientes.length ? { pendientes } : {}) };
    }

    /** `mover`, `archivar`, `papelera` y `etiquetar`: una sola acción sobre ids de cualquier cuenta. */
    async function accionAccion(ids, cuentaReferencia, { accion, destino, quitar = false, copia = null } = {}) {
        const hechos = [];
        const errores = [];
        const pendientes = [];
        // La cuenta se resuelve por su id o por su dirección, y se pasa a la resolución: es lo que hace que `mover` con un `c_` que
        // está en dos buzones mueva el de la cuenta que se pide y no siempre el primero (comprobación del PR #2, 2.7).
        const soloDe = cuentaPedida(cuentaReferencia)?.id ?? null;
        for (const id of ids) {
            let f;
            try {
                f = exigirMensaje(id, { cuenta: soloDe, copia });
            } catch (e) {
                // Un id que no está en la copia se dice, en vez de contestar 200 con `hechos: []` y dejarlo pasar por hecho.
                errores.push({ ...errorDe(id, e), codigo: "no_esta" });
                continue;
            }
            const cuenta = cuentaDeMensaje(f);
            if (soloDe && cuenta?.id !== soloDe) {
                errores.push({ id, error: `ese correo no es de la cuenta «${cuentaReferencia}»`, codigo: "no_esta" });
                continue;
            }
            try {
                let movido = null;
                const r = await escribir(cuenta, "accion", { ids: [f.id], accion, destino, quitar }, async () => {
                    const abierto = await abrir(cuenta);
                    try {
                        if (abierto.gmail) {
                            const del = { addLabelIds: [], removeLabelIds: [] };
                            const etiqueta = destinoDe(cuenta, destino);
                            if (accion === "archivar") del.removeLabelIds.push("INBOX");
                            else if (accion === "papelera") del.addLabelIds.push("TRASH");
                            else if (accion === "spam") del.addLabelIds.push("SPAM");
                            else if (accion === "entrada") {
                                del.addLabelIds.push("INBOX");
                                del.removeLabelIds.push("TRASH", "SPAM");
                            } else if (accion === "etiquetar") (quitar ? del.removeLabelIds : del.addLabelIds).push(await etiquetaDeGmail(abierto.gmail, etiqueta));
                            else if (accion === "mover") del.addLabelIds.push(await etiquetaDeGmail(abierto.gmail, etiqueta));
                            else throw new FalloApi(`Gmail no sabe «${accion}»`, 2);
                            if (f.gid) await abierto.gmail.modificar(f.gid, del);
                        } else {
                            if (f.ruta) await abierto.imap.abrir(f.ruta);
                            if (accion === "archivar") {
                                const archivo = almacen.rutaDeUso(cuenta.id, "archivo");
                                if (!archivo) throw new FalloApi(`la cuenta ${cuenta.correo} no tiene carpeta de Archivo; usa «correo mover --a <carpeta>»`, 2);
                                movido = await abierto.imap.mover([f.uid], archivo);
                                destino = archivo;
                            } else if (accion === "papelera" || accion === "spam" || accion === "mover") {
                                const ruta = accion === "mover" ? destinoDe(cuenta, destino) : almacen.rutaDeUso(cuenta.id, accion);
                                if (!ruta) throw new FalloApi(`la cuenta ${cuenta.correo} no tiene carpeta de ${accion}`, 2);
                                movido = await abierto.imap.mover([f.uid], ruta);
                                destino = ruta;
                            } else if (accion === "entrada") {
                                const entrada = almacen.rutaDeUso(cuenta.id, "entrada") ?? "INBOX";
                                movido = await abierto.imap.mover([f.uid], entrada);
                                destino = entrada;
                            } else if (accion === "etiquetar") {
                                if (!abierto.imap.copiar) throw new FalloApi(`la cuenta ${cuenta.correo} no sabe etiquetar por IMAP: usa mover a la carpeta`, 2);
                                if (quitar) await borrarDeCarpeta(abierto.imap, f, destino);
                                else await abierto.imap.copiar([f.uid], destino);
                            } else throw new FalloApi(`acción desconocida: ${accion}`, 2);
                        }
                    } finally {
                        await abierto.cerrar();
                    }
                });
                if (r?.pendiente) pendientes.push(f.id_c ?? f.id);
                else {
                    aplicarAccionLocal(f, cuenta, { accion, destino, quitar, movido });
                    hechos.push(f.id_c ?? f.id);
                }
            } catch (e) {
                errores.push(errorDe(f.id_c ?? f.id, e));
            }
        }
        return { hechos, errores, ...(pendientes.length ? { pendientes } : {}) };
    }

    /** Una etiqueta de Gmail por nombre (o su id si ya lo es), creándola si no existe. */
    async function etiquetaDeGmail(gmail, nombre) {
        const n = String(nombre ?? "").trim();
        if (!n) throw new FalloApi("falta la carpeta o etiqueta", 2);
        const deSistema = { entrada: "INBOX", recibidos: "INBOX", inbox: "INBOX", enviados: "SENT", sent: "SENT", borradores: "DRAFT", spam: "SPAM", papelera: "TRASH", trash: "TRASH", destacados: "STARRED" };
        if (deSistema[n.toLowerCase()]) return deSistema[n.toLowerCase()];
        const etiquetas = await gmail.etiquetas();
        const encontrada = etiquetas.find(l => l.id === n) ?? etiquetas.find(l => l.name.toLowerCase() === n.toLowerCase());
        if (encontrada) return encontrada.id;
        const creada = await gmail.crearEtiqueta(n);
        return creada.id;
    }

    /** Quita un mensaje de una carpeta IMAP (la etiqueta, en Gmail): se copia a la papelera… o se borra de la carpeta. */
    async function borrarDeCarpeta(imap, f, destino) {
        if (!imap.copiar) throw new FalloApi("este servidor IMAP no sabe quitar de una carpeta", 2);
        if (String(destino).toLowerCase() === String(f.ruta ?? "").toLowerCase()) {
            const papelera = almacen.rutaDeUso(almacen.mensaje(f.id).cuenta, "papelera");
            if (papelera) await imap.mover([f.uid], papelera);
            return;
        }
        throw new FalloApi(`para quitar «${destino}» de un correo IMAP, muévelo a otra carpeta`, 2);
    }

    /** El cambio en la copia local de una acción que ya ha ido bien en el proveedor. */
    function aplicarAccionLocal(f, cuenta, { accion, destino, quitar, movido }) {
        const carpetas = new Set(f.carpetas ?? []);
        if (accion === "archivar") {
            carpetas.delete("INBOX");
            const archivo = almacen.rutaDeUso(cuenta.id, "archivo");
            if (archivo) carpetas.add(archivo);
        } else if (accion === "papelera") {
            carpetas.add(almacen.rutaDeUso(cuenta.id, "papelera") ?? "TRASH");
        } else if (accion === "spam") {
            carpetas.add(almacen.rutaDeUso(cuenta.id, "spam") ?? "SPAM");
        } else if (accion === "entrada") {
            carpetas.add(almacen.rutaDeUso(cuenta.id, "entrada") ?? "INBOX");
        } else if (accion === "mover" || accion === "etiquetar") {
            if (quitar) carpetas.delete(destino);
            else if (accion === "mover") {
                // En Gmail mover es añadir una etiqueta (el correo sigue en Recibidos); en IMAP es cambiar de carpeta.
                if (cuenta.tipo !== "gmail") carpetas.clear();
                carpetas.add(destino);
            } else carpetas.add(destino);
        }
        const cambios = { carpetas: JSON.stringify([...carpetas]) };
        // El `COPYUID` dice en qué UID ha quedado: sin esto la fila sigue apuntando a la carpeta de antes.
        const i = Array.isArray(movido?.origen) ? movido.origen.indexOf(f.uid) : -1;
        const nuevoUid = movido?.destino?.[i >= 0 ? i : 0];
        if (accion !== "etiquetar" && Number.isFinite(nuevoUid)) {
            cambios.ruta = destino;
            cambios.uid = nuevoUid;
        }
        almacen.actualizarMensaje(f.id, cambios);
    }

    /** `mover` (y `archivar`, `papelera`, que son el mismo con otro destino). */
    async function mover(a = {}) {
        const ids = lista(a.ids);
        const destino = String(a.destino ?? "").trim();
        if (!ids.length || !destino) throw new FalloApi("faltan ids o destino", 2);
        const uso = USOS_MOVER[destino.toLowerCase()];
        if (uso) return accionAccion(ids, a.cuenta, { accion: uso, copia: a.copia ?? null });
        return accionAccion(ids, a.cuenta, { accion: "mover", destino, copia: a.copia ?? null });
    }

    /** `etiquetar`: añade (o quita) una carpeta o etiqueta. */
    async function etiquetar(a = {}) {
        const ids = lista(a.ids);
        if (!ids.length || !a.carpeta) throw new FalloApi("faltan ids o carpeta", 2);
        return accionAccion(ids, a.cuenta, { accion: "etiquetar", destino: a.carpeta, quitar: !!a.quitar, copia: a.copia ?? null });
    }

    /** Las carpetas de una cuenta (o de todas), con sus no leídos. */
    function carpetas(a = {}) {
        const pedida = cuentaPedida(a.cuenta);
        const cuentas = pedida ? [pedida] : almacen.cuentas();
        return cuentas.map(c => ({
            cuenta: c.correo,
            carpetas: almacen.carpetas(c.id).map(f => ({
                ruta: f.ruta, nombre: f.nombre, ...(f.uso ? { uso: f.uso } : {}), ...(f.no_leidos ? { no_leidos: f.no_leidos } : {})
            }))
        }));
    }

    /**
     * Las tres acciones de carpetas pasan por `escribir()`: son escrituras en el proveedor (`CREATE`, `RENAME`, `DELETE` y los
     * `POST`/`PATCH`/`DELETE` de las etiquetas de Gmail), así que el segundo cerrojo del modo solo lectura también las cubre. Antes
     * no lo hacían: llamadas por dentro mandaban escrituras con el modo encendido (comprobación del prototipo, §2).
     */
    async function crearCarpeta(a = {}) {
        const cuenta = cuentaPedida(a.cuenta) ?? almacen.cuentas()[0];
        if (!cuenta) throw new FalloApi("no hay cuentas", 1);
        const nombre = String(a.nombre ?? "").trim();
        if (!nombre) throw new FalloApi("falta el nombre de la carpeta", 2);
        const r = await escribir(cuenta, "crear_carpeta", { nombre }, async () => {
            const abierto = await abrir(cuenta);
            try {
                if (abierto.gmail) {
                    await abierto.gmail.crearEtiqueta(nombre);
                    almacen.guardarCarpeta(cuenta.id, { ruta: nombre, nombre, uso: null, separador: "/" });
                } else {
                    const separador = almacen.carpetas(cuenta.id).find(f => f.separador)?.separador ?? "/";
                    await abierto.imap.crearCarpeta?.(nombre);
                    almacen.guardarCarpeta(cuenta.id, { ruta: nombre, nombre, uso: null, separador });
                }
            } finally {
                await abierto.cerrar();
            }
        });
        if (r?.pendiente) return { hechos: [], errores: [], pendientes: [`${cuenta.correo}/${nombre}`] };
        return { hechos: [`${cuenta.correo}/${nombre}`], errores: [] };
    }

    async function renombrarCarpeta(a = {}) {
        const cuenta = cuentaPedida(a.cuenta) ?? almacen.cuentas()[0];
        if (!cuenta) throw new FalloApi("no hay cuentas", 1);
        const ruta = String(a.carpeta ?? "").trim();
        const nombre = String(a.nombre ?? "").trim();
        if (!ruta || !nombre) throw new FalloApi("faltan la carpeta y el nombre nuevo", 2);
        const r = await escribir(cuenta, "renombrar_carpeta", { carpeta: ruta, nombre }, async () => {
            const abierto = await abrir(cuenta);
            try {
                if (abierto.gmail) await abierto.gmail.renombrarEtiqueta(ruta, nombre);
                else await abierto.imap.renombrarCarpeta?.(ruta, nombre);
            } finally {
                await abierto.cerrar();
            }
        });
        if (r?.pendiente) return { hechos: [], errores: [], pendientes: [`${ruta} → ${nombre}`] };
        almacen.borrarCarpeta(cuenta.id, ruta);
        almacen.guardarCarpeta(cuenta.id, { ruta: nombre, nombre });
        return { hechos: [`${ruta} → ${nombre}`], errores: [] };
    }

    async function borrarCarpeta(a = {}) {
        const cuenta = cuentaPedida(a.cuenta) ?? almacen.cuentas()[0];
        if (!cuenta) throw new FalloApi("no hay cuentas", 1);
        const ruta = String(a.carpeta ?? "").trim();
        if (!ruta) throw new FalloApi("falta la carpeta", 2);
        const r = await escribir(cuenta, "borrar_carpeta", { carpeta: ruta }, async () => {
            const abierto = await abrir(cuenta);
            try {
                if (abierto.gmail) await abierto.gmail.borrarEtiqueta(ruta);
                else await abierto.imap.borrarCarpeta?.(ruta);
            } finally {
                await abierto.cerrar();
            }
        });
        if (r?.pendiente) return { hechos: [], errores: [], pendientes: [ruta] };
        almacen.borrarCarpeta(cuenta.id, ruta);
        return { hechos: [ruta], errores: [] };
    }

    // --- enviar y borradores -----------------------------------------------------------------------------------------

    /** Las direcciones a las que se puede enviar desde una cuenta (sus remitentes), y la elegida. */
    function remitenteDe(cuenta, pedido) {
        const lista = (cuenta.remitentes ?? []).length ? cuenta.remitentes : [{ name: "", address: cuenta.correo }];
        const normal = lista.map(r => (typeof r === "string" ? partirDe(r) : { nombre: r.name ?? null, correo: r.address ?? r.correo }));
        if (!pedido) return normal[0];
        const r = normal.find(x => String(x.correo).toLowerCase() === String(pedido).toLowerCase());
        if (!r) throw new FalloApi(`no se puede enviar como ${pedido} desde ${cuenta.correo}. Remitentes: ${normal.map(x => x.correo).join(", ")}`, 2);
        return r;
    }

    /** Los adjuntos que llegan por la API ({ nombre, tipo, base64 }) a lo que espera el compositor de MIME. */
    const adjuntosDe = lista => (lista ?? []).map(a => ({
        nombre: a.nombre ?? "adjunto", tipo: a.tipo ?? "application/octet-stream",
        contenido: Buffer.from(a.base64 ?? a.bytes ?? "", "base64")
    }));

    /**
     * Los adjuntos de una petición, con sus bytes. Cada uno es `{ nombre, tipo, base64 }` (lo de siempre) o una **referencia**
     * `{ de, indice }` al adjunto de un correo que ya está en la copia (`nombre` y `tipo` son opcionales y mandan sobre los del
     * original): así reenviar no obliga a bajar los bytes y volver a subirlos, y el servidor es quien lee el adjunto, no quien llama.
     * Una referencia a algo que no hay es un error claro **antes** de mandar nada.
     */
    async function resolverAdjuntos(adjuntos) {
        if (adjuntos === undefined || adjuntos === null) return [];
        if (!Array.isArray(adjuntos)) throw new FalloApi("`adjuntos` es una lista de { nombre, tipo, base64 } o de { de, indice }", 2);
        const salida = [];
        for (const a of adjuntos) {
            if (a === null || typeof a !== "object") throw new FalloApi("cada adjunto es un objeto: { nombre, tipo, base64 } o { de, indice }", 2);
            if (a.de === undefined || a.de === null || a.de === "") {
                salida.push(a);
                continue;
            }
            const indice = Number(a.indice);
            if (!Number.isInteger(indice) || indice < 0) throw new FalloApi(`el adjunto de «${a.de}» necesita su «indice» (0, 1, 2…)`, 2);
            const original = exigirMensaje(a.de);
            const { ficha, contenido } = await contenidoAdjunto(original, indice);
            salida.push({ nombre: a.nombre ?? ficha.nombre, tipo: a.tipo ?? ficha.tipo, base64: contenido.toString("base64") });
        }
        return salida;
    }

    /** Las direcciones de una petición al `{ nombre, correo }` del compositor de MIME; lo que no es una dirección es un error. */
    function paraMime(valor, campo) {
        const malas = [];
        const direcciones = comoDirecciones(valor, malas);
        if (malas.length) throw new FalloApi(`«${malas[0]}» no es una dirección de correo (en «${campo}»)`, 2);
        return direcciones.map(d => ({ nombre: d.name, correo: d.address }));
    }

    /** Compone el mensaje (MIME) con el permiso de la cuenta. */
    async function componer(cuenta, { de, para, cc, cco, asunto, texto, html, adjuntos, enRespuestaA, referencias, messageId }) {
        const { construir } = await mime();
        const remitente = typeof de === "object" ? de : remitenteDe(cuenta, de);
        return construir({
            de: { nombre: remitente.nombre, correo: remitente.correo },
            para: paraMime(para, "para"), cc: paraMime(cc, "cc"), cco: paraMime(cco, "cco"),
            asunto: asunto ?? "", texto: texto ?? "", html,
            adjuntos: adjuntosDe(await resolverAdjuntos(adjuntos)),
            enRespuestaA, referencias, messageId
        });
    }

    /** El `Message-ID` de un envío: se genera aquí para poder buscarlo después en Enviados si el envío se queda dudoso. */
    const messageIdDe = (de, pedido) => {
        const normal = normalizarMessageId(pedido);
        return normal ? `<${normal}>` : `<${randomHex(12)}@${String(de).split("@")[1] || "localhost"}>`;
    };

    /**
     * El envío de verdad: por la API de Gmail o por SMTP (y, en IMAP, se guarda la copia en Enviados, que un IMAP no hace solo).
     *
     * - **A Gmail se le manda con la Cco puesta**: es él quien reparte a los destinatarios ocultos, así que quitarle el `Bcc:` hacía
     *   que la copia oculta no llegara a nadie (auditoría del 2026-11-30, punto 8). Al SMTP sí se le quita (nadie la ve); la copia
     *   que se guarda en Enviados la conserva, que está en el buzón de la persona y no en el de los destinatarios.
     * - **Un rechazo parcial no pierde nada**: si el servidor acepta el mensaje y rechaza a algún destinatario, se guarda la copia
     *   en Enviados y se dice quién no lo recibió; antes se lanzaba el error después de enviar y **sin** guardar la copia (punto
     *   11).
     * - **`alAceptar` se llama en cuanto el proveedor dice que sí** (el `250` del SMTP, el 200 de la API): la fila del envío lo
     *   apunta antes de seguir, así que un corte después de ese punto —hasta un `kill -9`— no deja un envío que se crea que no
     *   salió. La copia en Enviados va **después** del `250`, así que no sirve como prueba de que salió (comprobación del PR #2,
     *   2.1 y 2.2).
     */
    async function enviarPorProveedor(cuenta, { fuente, de, para, hilo, alAceptar = null }) {
        if (cuenta.tipo === "gmail") {
            const r = await conectores.gmail(cuenta).enviarMime(fuente, hilo);
            await alAceptar?.();
            return { proveedorId: r?.id ?? null, rechazados: [] };
        }
        const smtp = await conectores.smtp(cuenta);
        let rechazados = [];
        try {
            const r = await smtp.enviar({ de, para, fuente: sinCco(fuente), alAceptar });
            rechazados = (r?.rechazados ?? []).map(x => x?.correo ?? x).filter(Boolean);
        } finally {
            await smtp.cerrar?.();
        }
        // La copia en Enviados, con la Cco, como hace cualquier cliente con un IMAP que no la guarda solo (`copia` en la cuenta).
        const enviados = almacen.rutaDeUso(cuenta.id, "enviados");
        if (enviados && cuenta.config?.copia !== false) {
            const imap = await conectores.imap(cuenta);
            try {
                await imap.anadir(enviados, fuente, ["\\Seen"]);
            } catch (e) {
                log("no pude guardar el enviado en Enviados", { cuenta: cuenta.id, error: e.message });
            } finally {
                await imap.cerrar();
            }
        }
        return { proveedorId: null, rechazados };
    }

    /** La retención de un envío, en milisegundos: lo que pida la petición (0 a 300 s) o, si no, lo que diga la configuración. */
    const retencionDe = a => {
        const pedido = a.retener_segundos ?? a.retenir_segundos;
        if (pedido !== undefined && pedido !== null && pedido !== "") {
            const segundos = Number(pedido);
            if (!Number.isFinite(segundos) || segundos < 0) throw new FalloApi("retener_segundos tiene que ser un número de segundos", 2);
            return Math.min(segundos, 300) * 1000;
        }
        return Math.max(0, Number(retencionMs) || 0);
    };

    /** Los destinatarios de un envío, como `{ nombre, correo }` (lo que espera el compositor y lo que se guarda). */
    const destinatariosDe = a => [...paraMime(a.para, "para"), ...paraMime(a.cc, "cc"), ...paraMime(a.cco, "cco")];

    /** `mime.mjs` ya cargado para lo que tiene que ser síncrono (indexar un enviado no puede esperar a un `import`). */
    let mimeListo = null;
    const mimeSincrono = () => mimeListo;
    mime().then(m => {
        mimeListo = m;
    }).catch(() => {});

    /**
     * Indexa en la copia el mensaje que acaba de salir, para poder leerlo y buscarlo sin esperar a la pasada siguiente. Se adopta
     * sola: cuando el proveedor lo devuelva con su id de dentro, `guardarMensaje` se queda con una sola fila (mismo `c_`).
     */
    function indexarEnviado(cuenta, { idC, messageId, fuente, destinatarios }) {
        try {
            const analizar = mimeSincrono()?.analizar;
            if (!analizar) return;
            const enviados = almacen.rutaDeUso(cuenta.id, "enviados");
            const analizado = analizar(fuente);
            almacen.guardarMensaje({
                id: `${cuenta.id}.e.${idC.slice(2)}`, cuenta: cuenta.id, hilo: analizado.messageId ?? messageId,
                message_id: messageId, asunto: analizado.asunto ?? "", de_nombre: analizado.de?.nombre ?? null,
                de_correo: analizado.de?.correo ?? cuenta.correo, para: analizado.para ?? destinatarios, cc: analizado.cc ?? [],
                fecha: analizado.fecha ? analizado.fecha.getTime() : ahora(), cuerpo_texto: analizado.texto ?? "",
                cuerpo_html: analizado.html ?? null, cuerpo_ok: 1,
                adjuntos: JSON.stringify((analizado.adjuntos ?? []).map(x => ({ indice: x.indice, nombre: x.nombre, tipo: x.tipo, tamano: x.tamano }))),
                carpetas: JSON.stringify(enviados ? [enviados] : []), usos: ["enviados"], leido: true,
                id_c: idC, referencias: analizado.referencias ?? [], en_respuesta: analizado.enRespuestaA ?? null
            });
        } catch (e) {
            log("no pude dejar el enviado en la copia local (llegará con la próxima pasada)", { cuenta: cuenta.id, error: e.message });
        }
    }

    /**
     * Busca en Enviados, en el proveedor, un mensaje por su `Message-ID`. Es lo que decide si un envío dudoso salió de verdad, en
     * vez de dejarlo «sin confirmar» para siempre (decisión del encargo).
     *
     * Devuelve `true` si está, `false` si no, y `null` si no se pudo comprobar (el proveedor no contesta): entonces el envío se
     * queda dudoso y se vuelve a mirar, nunca se reenvía a ciegas.
     */
    async function buscarEnEnviadosPorMessageId(cuenta, messageId) {
        const id = normalizarMessageId(messageId);
        if (!id) return null;
        try {
            if (cuenta.tipo === "gmail") {
                const r = await conectores.gmail(cuenta).buscar({ q: `rfc822msgid:${id}`, maxResults: 5 });
                return (r?.messages ?? []).length > 0;
            }
            const enviados = almacen.rutaDeUso(cuenta.id, "enviados");
            if (!enviados) return null;
            const imap = await conectores.imap(cuenta);
            try {
                await imap.abrir(enviados, { escritura: false });
                const uids = await imap.buscar({ criterio: `HEADER Message-ID "<${id}>"` });
                return uids.length > 0;
            } finally {
                await imap.cerrar();
            }
        } catch (e) {
            log("no pude comprobar con el proveedor si un envío salió", { cuenta: cuenta.id, error: e.message });
            return null;
        }
    }

    /**
     * Manda un envío retenido. Nada de reintentos a ciegas: si el proveedor pudo aceptarlo y la respuesta se perdió, el envío
     * pasa a **dudoso** y ya no se manda solo nunca más; se busca en Enviados por su `Message-ID` y, si no aparece, espera a que
     * su dueño decida (`reenviar_envio` o `descartar_envio`).
     *
     * Antes de hablar con el proveedor se mira **la fila de la base** (no la copia que traía la lista) y se **reserva** con una
     * operación atómica: si otra pasada, otro proceso o el dueño (un deshacer) ya la tenían, este no manda nada. Es lo que hace
     * que un correo no salga dos veces (comprobación del PR #2, 3.1, 3.2, 3.3 y 3.6).
     *
     * Mientras habla con el proveedor, un latido refresca la fila: así el reloj de los envíos no confunde «el proveedor tarda»
     * con «el proceso se murió» (comprobación del PR #2, 2.2).
     */
    async function mandarDeVerdad(pedido) {
        // Lo que diga la base ahora, no lo que dijera la lista de la pasada anterior.
        const fila = almacen.envio(pedido?.id);
        if (!fila) return { estado: "fallido", error: "no hay ese envío" };
        const cuenta = almacen.cuentas().find(c => c.id === fila.cuenta) ?? null;
        if (!cuenta) {
            almacen.guardarEnvio({ ...fila, estado: "fallido", error: "no hay esa cuenta" });
            return { estado: "fallido", error: "no hay esa cuenta" };
        }
        if (fila.estado === "dudoso") {
            // Un dudoso no se manda: se mira en Enviados. Nunca se reenvía solo, aunque no aparezca (comprobación del PR #2, 2.1).
            return mirarDudoso(fila);
        }
        // Ni `enviando` (lo tiene otra pasada), ni `enviado`, ni `deshecho`, ni `descartado`: nada que mandar.
        if (fila.estado !== "retenido") return { estado: "omitido", estado_anterior: fila.estado };
        // La reserva: atómica y **antes de leer los bytes** (si no, dos pasadas se reparten el mismo mensaje).
        if (!almacen.reservarEnvio(fila.id, { ahora: ahora() })) return { estado: "omitido", estado_anterior: "enviando" };
        const envio = almacen.envio(fila.id) ?? fila;
        const fuente = almacen.leerMimeEnvio(envio.id);
        if (!fuente) {
            almacen.guardarEnvio({ ...envio, estado: "fallido", error: "no está el mensaje retenido (¿se borró la carpeta de envíos?)" });
            return { estado: "fallido", error: "no está el mensaje retenido" };
        }
        const datos = envio.datos ?? {};
        // Se apunta «enviando» **antes** de hablar con el proveedor (lo acaba de hacer la reserva), y se late mientras se habla: si
        // el proceso se muere aquí, la fila deja de latir y el reloj la rescata como dudoso (o como enviado, si el proveedor llegó a
        // aceptarla).
        const actual = envio;
        const latido = setInterval(() => {
            try {
                almacen.tocarEnvio(envio.id, { ahora: ahora() });
            } catch {
                // Un latido que falla no puede tumbar el envío: el reloj tiene margen de sobra.
            }
        }, Math.max(Number(latidoMs) || 15_000, 50));
        latido.unref?.();
        try {
            const r = await enviarPorProveedor(cuenta, {
                fuente, de: datos.de ?? cuenta.correo, para: datos.para ?? [], hilo: datos.hilo ?? null,
                // El proveedor **ya lo tiene**: se apunta antes de la copia en Enviados y antes de volver. Si el proceso se muere
                // justo aquí, al rescatarlo se da por enviado y no se manda otra vez.
                alAceptar: async () => {
                    try {
                        almacen.guardarEnvio({ ...actual, estado: "enviando", aceptado: true });
                    } catch (e) {
                        // Si no se puede apuntar, el envío es dudoso: mejor buscarlo en Enviados que mandarlo dos veces.
                        log("no pude apuntar que el proveedor aceptó un envío", { cuenta: cuenta.id, envio: envio.id, error: e.message });
                    }
                }
            });
            almacen.guardarEnvio({ ...actual, estado: "enviado", aceptado: true, error: null, comprobado: false });
            almacen.borrarMimeEnvio(envio.id);
            indexarEnviado(cuenta, { idC: actual.id_c, messageId: actual.message_id, fuente, destinatarios: datos.para ?? [] });
            log("envío mandado", { cuenta: cuenta.id, envio: actual.id, ...(r.rechazados.length ? { rechazados: r.rechazados.length } : {}) });
            return { estado: "enviado", rechazados: r.rechazados };
        } catch (e) {
            const noSalio = seguroQueNoSalio(e);
            const intentos = (actual.intentos ?? 0) + 1;
            // Lo que se sabe de la fila: si el proveedor llegó a aceptarla, es que salió, diga lo que diga el error de después.
            const aceptado = Boolean(almacen.envio(envio.id)?.aceptado);
            if (aceptado) {
                almacen.guardarEnvio({ ...actual, estado: "enviado", aceptado: true, error: null });
                almacen.borrarMimeEnvio(envio.id);
                indexarEnviado(cuenta, { idC: actual.id_c, messageId: actual.message_id, fuente, destinatarios: datos.para ?? [] });
                log("el proveedor aceptó el envío y falló lo de después: se da por enviado", {
                    cuenta: cuenta.id, envio: envio.id, error: String(e.message || e)
                });
                return { estado: "enviado" };
            }
            if (noSalio && intentos < MAX_INTENTOS) {
                // No salió y se puede reintentar: se queda retenido con espera creciente.
                almacen.guardarEnvio({
                    ...actual, estado: "retenido", error: String(e.message || e), intentos,
                    retiene_hasta: ahora() + Math.min(2 ** intentos, 300) * 1000
                });
                log("un envío no salió; se reintenta", { cuenta: cuenta.id, envio: actual.id, intentos, error: e.message });
                return { estado: "retenido", error: String(e.message || e) };
            }
            if (noSalio) {
                almacen.guardarEnvio({ ...actual, estado: "fallido", error: String(e.message || e), intentos });
                almacen.borrarMimeEnvio(actual.id);
                return { estado: "fallido", error: String(e.message || e) };
            }
            // Pudo salir: **dudoso**, y la comprobación con el proveedor solo sirve para darlo por enviado. Si no está, se queda
            // esperando a su dueño: un envío que pudo llegar al proveedor no se reenvía nunca solo.
            almacen.guardarEnvio({
                ...actual, estado: "dudoso", error: String(e.message || e), intentos, retiene_hasta: ahora(), miradas: 0
            });
            log("un envío quedó dudoso: se comprueba en Enviados por su Message-ID", {
                cuenta: cuenta.id, envio: actual.id, error: e.message
            });
            return mirarDudoso(almacen.envio(envio.id));
        } finally {
            clearInterval(latido);
        }
    }

    /**
     * Mira un envío dudoso en Enviados, por su `Message-ID`, **varias veces**: la copia tarda en aparecer (en IMAP la escribe este
     * mismo servidor después del `250`, y en Gmail su índice va por detrás). Si aparece, salió y se da por enviado. Si no aparece
     * tras varias miradas, se queda **dudoso esperando a su dueño**, con dos acciones para decidir: `reenviar_envio` y
     * `descartar_envio`. Nunca se manda solo (comprobación del PR #2, punto 3).
     *
     * Si el proveedor no deja comprobarlo (un IMAP sin `HEADER`, una red caída), se reintenta unas cuantas veces y se deja de
     * insistir: la fila se queda dudosa y se cuenta en `/salud`, en vez de dar vueltas para siempre (2.5).
     */
    async function mirarDudoso(envio) {
        const cuenta = almacen.cuentas().find(c => c.id === envio.cuenta) ?? null;
        if (!cuenta) return { estado: "dudoso", error: "no hay esa cuenta" };
        const miradasHechas = Number(envio.miradas ?? 0) + 1;
        const esta = await buscarEnEnviadosPorMessageId(cuenta, envio.message_id);
        /**
         * Se apunta **solo si la fila sigue siendo la que se leyó**: mientras se hablaba con el proveedor, el dueño pudo reenviarlo
         * y el correo salir, y escribir con la copia vieja dejaba «dudoso» un correo ya entregado (comprobación del PR #2, 3.3).
         * Si no se escribe, se contesta lo que hay ahora, que es lo que hay.
         */
        const apuntar = cambios => {
            if (almacen.guardarEnvioSi(envio, cambios)) return true;
            log("una mirada de un dudoso llegó tarde: la fila ya no era la que se leyó y no se toca", { cuenta: cuenta.id, envio: envio.id });
            return false;
        };
        if (esta === true) {
            if (!apuntar({ estado: "enviado", error: null, comprobado: true, miradas: miradasHechas, retiene_hasta: 0 })) {
                return { estado: almacen.envio(envio.id)?.estado ?? "enviado" };
            }
            almacen.borrarMimeEnvio(envio.id);
            log("un envío dudoso sí había salido: se da por enviado", { cuenta: cuenta.id, envio: envio.id });
            return { estado: "enviado", comprobado: true };
        }
        // `null` = no se pudo comprobar; `false` = se miró y no está. Las dos cosas se reintentan, con topes distintos: no
        // encontrarlo puede ser que Enviados aún no lo tenga, y no poder mirarlo puede ser un proveedor que no sabe buscar.
        const horma = esta === null ? miradasSinPoder : miradas;
        if (miradasHechas < horma) {
            apuntar({
                estado: "dudoso", miradas: miradasHechas, retiene_hasta: ahora() + esperaMiradasMs,
                error: esta === null
                    ? "no se pudo comprobar con el proveedor si salió: se vuelve a mirar"
                    : "aún no está en Enviados: se vuelve a mirar"
            });
            return { estado: "dudoso" };
        }
        // Ya está mirado lo que se podía: **no se manda**. Espera a que su dueño decida, y así se queda (retiene_hasta lejos).
        apuntar({
            estado: "dudoso", miradas: miradasHechas, retiene_hasta: ESPERA_AL_DUENO,
            error: esta === null
                ? `no se pudo comprobar con el proveedor si salió (${miradasHechas} intentos): decide si reenviarlo o descartarlo`
                : `no está en Enviados (${miradasHechas} miradas): decide si reenviarlo o descartarlo`,
            datos: { ...(envio.datos ?? {}), espera_al_dueno: true }
        });
        log("un envío dudoso espera a su dueño: no se reenvía solo", { cuenta: cuenta.id, envio: envio.id, miradas: miradasHechas });
        return { estado: "dudoso" };
    }

    /**
     * `reenviar_envio`: lo que decide el dueño cuando ya sabe que el correo no salió (o quiere asumir la copia de más). Solo vale
     * sobre un envío **dudoso**, y es la única forma de que un envío dudoso se vuelva a mandar. Si el mensaje ya no está en la
     * carpeta de envíos, se dice: no se inventa un envío vacío.
     */
    async function reenviarEnvio(a = {}) {
        const id = String(a.id ?? a.envio ?? "").trim();
        if (!id) throw new FalloApi("falta el id del envío dudoso", 2);
        const envio = almacen.envio(id);
        if (!envio) throw new FalloApi(`no hay el envío ${id}`, 1, { http: 404, codigoTexto: "no_esta" });
        if (envio.estado !== "dudoso") {
            throw new FalloApi(`ese envío no está dudoso (está ${envio.estado}): no hay nada que decidir`, 1, { http: 409, codigoTexto: "no_esta_dudoso" });
        }
        if (!almacen.leerMimeEnvio(envio.id)) {
            throw new FalloApi(
                `no está el mensaje del envío ${id} (¿se borró la carpeta de envíos?): no se puede reenviar, solo descartarlo`,
                1, { http: 409, codigoTexto: "sin_mensaje" }
            );
        }
        // Vuelve a la cola como recién hecho: se manda ahora, con su `aceptado` a cero (esta vez el proveedor no lo ha visto) y sin la
        // marca de «esperando al dueño», que ya no tiene sentido.
        const listo = almacen.guardarEnvio({
            ...envio, estado: "retenido", retiene_hasta: 0, aceptado: false, miradas: 0, error: null, intentos: 0,
            datos: { ...(envio.datos ?? {}), espera_al_dueno: false }
        });
        log("el dueño decidió reenviar un envío dudoso", { cuenta: envio.cuenta, envio: envio.id });
        const r = await mandarDeVerdad(listo);
        // Otra petición se lo llevó en el mismo instante (dos «reenviar» a la vez): se contesta lo que hay, una sola vez.
        if (r.estado === "omitido") return respuestaDeEnvio(envio.id) ?? { envio: envio.id, id: envio.id_c ?? null, estado: almacen.envio(envio.id)?.estado ?? "retenido" };
        return {
            envio: envio.id, id: envio.id_c ?? null, estado: r.estado,
            ...(r.estado === "dudoso" ? { aviso: "el proveedor vuelve a no confirmar: se comprueba en Enviados y, si no está, se queda esperando otra decisión" } : {}),
            ...(r.estado === "retenido" ? { aviso: "se reintenta solo: el proveedor no llegó a aceptarlo" } : {}),
            ...(r.estado === "fallido" ? { error: r.error } : {})
        };
    }

    /** `descartar_envio`: lo que decide el dueño cuando el correo sí salió (o ya no le importa). Se apunta y se tira el mensaje
     *  guardado; la fila se queda para saber qué pasó con él. */
    function descartarEnvio(a = {}) {
        const id = String(a.id ?? a.envio ?? "").trim();
        if (!id) throw new FalloApi("falta el id del envío dudoso", 2);
        const envio = almacen.envio(id);
        if (!envio) throw new FalloApi(`no hay el envío ${id}`, 1, { http: 404, codigoTexto: "no_esta" });
        if (envio.estado !== "dudoso") {
            throw new FalloApi(`ese envío no está dudoso (está ${envio.estado}): no hay nada que descartar`, 1, { http: 409, codigoTexto: "no_esta_dudoso" });
        }
        almacen.guardarEnvio({ ...envio, estado: "descartado", error: null, retiene_hasta: 0 });
        almacen.borrarMimeEnvio(envio.id);
        log("el dueño decidió descartar un envío dudoso", { cuenta: envio.cuenta, envio: envio.id });
        return { descartado: true, envio: envio.id, id: envio.id_c ?? null, estado: "descartado" };
    }

    /** `enviar`: manda un correo nuevo. Si la instalación retiene los envíos, se queda unos segundos y se puede deshacer. */
    async function enviar(a = {}, contexto = null) {
        const cuenta = cuentaPedida(a.cuenta) ?? almacen.cuentas()[0];
        if (!cuenta) throw new FalloApi("no hay cuentas de correo", 1);
        const destinatarios = destinatariosDe(a);
        if (!destinatarios.length) throw new FalloApi("falta a quién enviarlo", 2);
        const { construir } = await mime();
        const remitente = remitenteDe(cuenta, a.de);
        const messageId = messageIdDe(remitente.correo, a.message_id);
        // Los adjuntos por referencia se leen **antes** de crear nada: una referencia mala no deja un envío a medias.
        const adjuntosEnviar = await resolverAdjuntos(a.adjuntos);
        /**
         * La `Idempotency-Key` de esta petición: el envío se crea **con** ella, en la misma transacción, así que o quedan las dos
         * cosas o ninguna (`guardarEnvioConClave`). Si el proceso se muere, el reintento con la misma clave devuelve este envío y
         * no crea otro (comprobación del PR #2, 3.4), y ya no hay ventana entre las dos escrituras (3.2).
         */
        const clave = contexto?.claveIdem ?? null;
        /** Crea el envío (y ata su clave, si la trae). Si no se puede crear con su clave, el mensaje compuesto tampoco sirve. */
        const nuevoEnvio = fila => {
            if (!clave) return almacen.guardarEnvio(fila);
            try {
                return almacen.guardarEnvioConClave({ envio: fila, clave });
            } catch (e) {
                almacen.borrarMimeEnvio(fila.id);
                throw e;
            }
        };
        const fuente = construir({
            de: { nombre: remitente.nombre, correo: remitente.correo },
            para: paraMime(a.para, "para"), cc: paraMime(a.cc, "cc"), cco: paraMime(a.cco, "cco"),
            asunto: a.asunto ?? "", texto: a.texto ?? "", html: a.html, adjuntos: adjuntosDe(adjuntosEnviar),
            enRespuestaA: a.en_respuesta_a, referencias: a.referencias, messageId
        });
        const idC = idDeCorreo({ messageId });
        const hilo = a.hilo ?? a.en_respuesta_a ?? null;
        const retener = retencionDe(a);
        const datos = { de: remitente.correo, para: destinatarios, hilo, asunto: String(a.asunto ?? "") };
        const para = destinatarios.map(d => (d.nombre ? `${d.nombre} <${d.correo}>` : d.correo));
        if (retener > 0) {
            // Retenido: el mensaje compuesto (con su Cco) se guarda en un fichero y se manda cuando pase el plazo, o se deshace.
            const id = randomHex(8);
            almacen.guardarMimeEnvio(id, fuente);
            const envio = nuevoEnvio({
                id, cuenta: cuenta.id, id_c: idC, message_id: messageId, estado: "retenido",
                retiene_hasta: ahora() + retener, datos
            });
            log("envío retenido", { cuenta: cuenta.id, envio: id, retieneMs: retener });
            return {
                id: idC, id_c: idC, envio: id, estado: "retenido", de: remitente.correo, para,
                retiene_hasta: new Date(envio.retiene_hasta).toISOString(),
                deshacer: `/api/v1/correo/envios/${id}/deshacer`,
                aviso: `se manda en ${Math.round(retener / 1000)} s; hasta entonces se puede deshacer`
            };
        }
        const id = randomHex(8);
        almacen.guardarMimeEnvio(id, fuente);
        const envio = nuevoEnvio({
            id, cuenta: cuenta.id, id_c: idC, message_id: messageId, estado: "retenido", retiene_hasta: ahora(), datos
        });
        const r = await mandarDeVerdad(envio);
        if (r.estado === "enviado") {
            return {
                id: idC, id_c: idC, envio: id, estado: "enviado", de: remitente.correo, para,
                ...(r.rechazados?.length ? { rechazados: r.rechazados } : {}),
                ...(r.comprobado ? { comprobado: true } : {})
            };
        }
        if (r.estado === "retenido") {
            // El envío **está guardado** y saldrá solo: se contesta 200 y se dice, en vez de un 5xx. Un 503 aquí dejaba al cliente
            // con un error de un envío que sí existía, y su reintento con la misma clave creaba otro (auditoría del PR #2, 1.1b).
            const guardado = almacen.envio(id);
            return {
                id: idC, id_c: idC, envio: id, estado: "en_espera", de: remitente.correo, para,
                ...(guardado?.retiene_hasta ? { retiene_hasta: new Date(guardado.retiene_hasta).toISOString() } : {}),
                deshacer: `/api/v1/correo/envios/${id}/deshacer`,
                aviso: `el servidor de ${cuenta.correo} no respondió y el envío queda guardado: se reintenta solo; con la misma Idempotency-Key no se manda dos veces (${r.error})`
            };
        }
        if (r.estado === "dudoso") {
            return {
                id: idC, id_c: idC, envio: id, estado: "dudoso", de: remitente.correo, para,
                // Un envío dudoso **no se reenvía nunca solo**: se busca en Enviados para saber si salió y, si no aparece, espera la
                // decisión de su dueño (comprobación del PR #2, punto 3).
                aviso: "el proveedor no confirmó si lo recibió: se busca en Enviados por su Message-ID y, si no está, se queda dudoso hasta que decidas reenviarlo o descartarlo",
                reenviar: `/api/v1/correo/envios/${id}/reenviar`,
                descartar: `/api/v1/correo/envios/${id}/descartar`
            };
        }
        // Otra cosa se lo llevó por el camino (no debería: el envío es nuevo): se contesta lo que hay, que es lo que hay.
        if (r.estado === "omitido") return respuestaDeEnvio(id) ?? { id: idC, id_c: idC, envio: id, estado: "en_espera", de: remitente.correo, para };
        throw new FalloApi(`no se pudo enviar: ${r.error ?? "el proveedor lo rechazó"}`, 1, { http: 502, codigoTexto: "envio_fallido" });
    }

    /**
     * La respuesta de un envío que ya existe, con la forma de `enviar`. Es lo que se contesta a un reintento con la misma
     * `Idempotency-Key` cuya reserva se dio por abandonada (el proceso se murió) pero cuyo envío ya estaba creado: **aquel**
     * envío, y no otro (comprobación del PR #2, 3.4).
     */
    function respuestaDeEnvio(id) {
        const envio = almacen.envio(id);
        if (!envio) return null;
        const datos = envio.datos ?? {};
        const para = (datos.para ?? []).map(d => (d.nombre ? `${d.nombre} <${d.correo}>` : d.correo));
        const base = { id: envio.id_c ?? null, id_c: envio.id_c ?? null, envio: envio.id, de: datos.de ?? null, para };
        // `retiene_hasta` solo tiene sentido para lo que aún se puede deshacer: el que espera al dueño lleva un número enorme.
        const retiene = envio.retiene_hasta && envio.retiene_hasta < ESPERA_AL_DUENO
            ? { retiene_hasta: new Date(envio.retiene_hasta).toISOString() } : {};
        if (envio.estado === "enviado") return { ...base, estado: "enviado", ...(envio.comprobado ? { comprobado: true } : {}) };
        if (envio.estado === "retenido") {
            return {
                ...base, estado: "retenido", ...retiene,
                deshacer: `/api/v1/correo/envios/${envio.id}/deshacer`,
                aviso: "repetiste la misma Idempotency-Key: no se manda otra vez; este es el envío que ya estaba"
            };
        }
        if (envio.estado === "enviando") {
            return {
                ...base, estado: "en_espera",
                aviso: "repetiste la misma Idempotency-Key: este envío ya estaba creado y está saliendo; no se manda otra vez"
            };
        }
        if (envio.estado === "dudoso") {
            return {
                ...base, estado: "dudoso",
                aviso: "repetiste la misma Idempotency-Key: este es el envío que ya estaba; no se sabe si salió, se busca en Enviados por su Message-ID",
                reenviar: `/api/v1/correo/envios/${envio.id}/reenviar`,
                descartar: `/api/v1/correo/envios/${envio.id}/descartar`
            };
        }
        return { ...base, estado: envio.estado, ...(envio.error ? { error: envio.error } : {}) };
    }

    /** `deshacer_envio`: cancela un envío retenido (si ya salió, o ya lo tiene el reloj, no se puede: se dice). */
    function deshacerEnvio(a = {}) {
        const id = String(a.id ?? a.envio ?? "").trim();
        if (!id) throw new FalloApi("falta el id del envío retenido", 2);
        const envio = almacen.envio(id);
        if (!envio) throw new FalloApi(`no hay el envío ${id}`, 1, { http: 404, codigoTexto: "no_esta" });
        // Solo si sigue retenido, en una sola operación: si el reloj ya lo reservó, el correo está saliendo y no se puede parar. Antes
        // se pisaba la fila de una pasada en marcha y el envío acababa `fallido` con el correo fuera (comprobación del PR #2, 3.6).
        if (envio.estado !== "retenido" || !almacen.deshacerEnvio(envio.id, { ahora: ahora() })) {
            const ahoraEsta = almacen.envio(envio.id)?.estado ?? envio.estado;
            throw new FalloApi(`ese envío ya no se puede deshacer (está ${ahoraEsta})`, 1, { http: 409, codigoTexto: "no_se_puede_deshacer" });
        }
        almacen.borrarMimeEnvio(envio.id);
        log("envío deshecho", { cuenta: envio.cuenta, envio: envio.id });
        return { deshecho: true, envio: envio.id, id: envio.id_c, estado: "deshecho" };
    }

    /** `envios`: los envíos con su estado (retenido, enviado, dudoso, deshecho, fallido). */
    const envios = (a = {}) => {
        const filas = almacen.enviosDe({
            estado: a.estado ?? null,
            cuenta: cuentaPedida(a.cuenta)?.id ?? null,
            limite: a.limite ?? 50
        });
        return filas.map(f => ({
            envio: f.id, id: f.id_c ?? null, estado: f.estado, cuenta: f.cuenta,
            creado: new Date(f.creado).toISOString(),
            ...(f.estado === "retenido" && f.retiene_hasta ? { retiene_hasta: new Date(f.retiene_hasta).toISOString() } : {}),
            de: f.datos?.de ?? null, para: (f.datos?.para ?? []).map(d => (d.nombre ? `${d.nombre} <${d.correo}>` : d.correo)),
            asunto: f.datos?.asunto ?? null, intentos: f.intentos, ...(f.error ? { error: f.error } : {})
        }));
    };

    /**
     * El reloj de los envíos: manda los retenidos a los que se les acabó la espera y mira en Enviados los dudosos. Lo llama el
     * servicio cada pocos segundos.
     *
     * **Una sola pasada a la vez en este proceso**: si el reloj vuelve a llamar mientras la anterior está hablando con un proveedor
     * lento, la nueva no arranca (devuelve `saltada`). Con la reserva de cada envío, ni dos pasadas ni dos procesos pueden mandar
     * el mismo correo dos veces (comprobación del PR #2, 3.1 y 3.3).
     */
    async function procesarEnvios(opciones = {}) {
        if (soloLectura) return { mandados: 0, mirados: 0 };
        if (pasadaEnMarcha) return { saltada: true, mandados: 0, mirados: 0 };
        pasadaEnMarcha = true;
        try {
            return await pasadaDeEnvios(opciones);
        } finally {
            pasadaEnMarcha = false;
        }
    }

    /** La pasada, con el cerrojo ya tomado. */
    async function pasadaDeEnvios({ limite = 10 } = {}) {
        // Los que se quedaron en «enviando» sin latir (el proceso se murió ahí). Si el proveedor ya los había aceptado, **salieron**
        // y se dan por enviados (nunca se vuelven a mandar); si no, pasan a dudoso, que solo se mira, nunca se reenvía solo
        // (comprobación del PR #2, 2.1 y 2.2).
        const rescatados = await rescatarEnviosSinLatido();
        const tocan = almacen.enviosQueTocan(ahora(), limite);
        let mandados = 0;
        let saltados = 0;
        for (const e of tocan) {
            try {
                // `mandarDeVerdad` vuelve a mirar la fila y la reserva: la lista puede ser vieja (otra pasada, otro proceso, un
                // deshacer o un dudoso desde que se hizo).
                const r = await mandarDeVerdad(e);
                if (r.estado === "enviado") mandados += 1;
                if (r.estado === "omitido") saltados += 1;
            } catch (err) {
                log("un envío retenido falló al mandarse", { envio: e.id, error: err.message });
            }
        }
        const dudosos = almacen.enviosDudososQueTocan(ahora(), limite);
        for (const e of dudosos) {
            try {
                await mirarDudoso(e);
            } catch (err) {
                log("no pude mirar un envío dudoso en Enviados", { envio: e.id, error: err.message });
            }
        }
        return {
            mandados, mirados: tocan.length + dudosos.length, dudosos: dudosos.length,
            ...(saltados ? { saltados } : {}), ...rescatados
        };
    }

    /**
     * Los envíos que dejaron de latir. El que el proveedor ya había aceptado es un correo que **salió**: se da por enviado, se
     * intenta dejar la copia en Enviados (que es lo que se quedó a medias) y no se manda nunca más. El que no, es dudoso.
     */
    async function rescatarEnviosSinLatido() {
        const sinLatido = almacen.enviosSinLatido({ ahora: ahora(), margenMs: Math.max(Number(margenAtascoMs) || 60_000, 2 * latidoMs) });
        let enviados = 0;
        let dudosos = 0;
        for (const e of sinLatido) {
            // Cada rescate se apunta **solo si la fila sigue como al leerla**: otro proceso pudo rescatarla a la vez, o el dueño
            // pudo moverla mientras tanto, y escribir con la copia que traíamos la pisaba (comprobación del PR #2, 3.5).
            if (e.aceptado) {
                if (!almacen.guardarEnvioSi(e, { estado: "enviado", error: null })) continue;
                await completarCopiaEnEnviados(e);
                almacen.borrarMimeEnvio(e.id);
                enviados += 1;
                log("un envío que el proveedor había aceptado se quedó sin terminar: se da por enviado", { envio: e.id, cuenta: e.cuenta });
                continue;
            }
            if (!almacen.guardarEnvioSi(e, {
                estado: "dudoso", retiene_hasta: ahora(), miradas: 0,
                error: e.error ?? "se quedó en «enviando»: no se sabe si salió"
            })) continue;
            dudosos += 1;
            log("un envío se quedó en «enviando» sin decir si salió: se busca en Enviados", { envio: e.id, cuenta: e.cuenta });
        }
        if (sinLatido.length) log("envíos rescatados de «enviando»", { enviados, dudosos });
        return { rescatados: sinLatido.length, recuperados: enviados, rescatadosDudosos: dudosos };
    }

    /**
     * Deja en Enviados la copia del envío que se quedó a medias, si no está ya. No manda nada: es solo la copia, que en IMAP escribe
     * este servidor y que un `kill -9` justo después del `250` dejó sin escribir. Si ya está, o si el proveedor no deja mirarlo, no
     * se toca nada (una copia de más en el propio buzón es inofensiva; un correo de más, no).
     */
    async function completarCopiaEnEnviados(envio) {
        const cuenta = almacen.cuentas().find(c => c.id === envio.cuenta) ?? null;
        const fuente = almacen.leerMimeEnvio(envio.id);
        const enviados = cuenta && almacen.rutaDeUso(cuenta.id, "enviados");
        if (!cuenta || !fuente || !enviados || cuenta.config?.copia === false) return false;
        try {
            if (await buscarEnEnviadosPorMessageId(cuenta, envio.message_id)) return true;
            const imap = await conectores.imap(cuenta);
            try {
                await imap.anadir(enviados, fuente, ["\\Seen"]);
            } finally {
                await imap.cerrar();
            }
            indexarEnviado(cuenta, {
                idC: envio.id_c, messageId: envio.message_id, fuente, destinatarios: envio.datos?.para ?? []
            });
            return true;
        } catch (e) {
            log("no pude dejar la copia en Enviados de un envío que ya había salido", { envio: envio.id, error: e.message });
            return false;
        }
    }

    /** Lo que el servicio cuenta de los envíos en `/salud`: los retenidos, los dudosos y los que están «enviando» ahora. */
    const saludEnvios = () => ({
        retenidos: almacen.enviosDe({ estado: "retenido", limite: 200 }).length,
        dudosos: almacen.enviosDe({ estado: "dudoso", limite: 200 }).length,
        enviando: almacen.enviosDe({ estado: "enviando", limite: 200 }).length
    });

    /**
     * Guarda un borrador. **Con versiones**: si se edita uno que ya existe hay que decir su `version`, y una edición vieja no pisa
     * una nueva; si mientras tanto se editó, se envió o se borró en otro sitio, se avisa en vez de machacarlo (decisión del
     * encargo).
     */
    async function guardarBorrador(a = {}) {
        const cuenta = cuentaPedida(a.cuenta) ?? almacen.cuentas()[0];
        if (!cuenta) throw new FalloApi("no hay cuentas de correo", 1);
        const para = lista(a.para);
        const remitente = remitenteDe(cuenta, a.de);
        const existente = a.id ? exigirMensaje(a.id) : null;
        // Solo se edita un borrador: con el `c_` de un correo recibido (o enviado), guardar encima se llevaba por delante la copia
        // del recibido, porque el id nuevo se quedaba con el mismo `c_` (auditoría del PR #2, punto 2.5).
        if (existente && !existente.en_borradores) {
            throw new FalloApi(
                `«${a.id}» no es un borrador (es un correo de la carpeta ${existente.ruta ?? existente.carpetas?.[0] ?? "?"}): no se guarda encima`,
                1, { http: 409, codigoTexto: "no_es_borrador" }
            );
        }
        let version = 1;
        // La versión se **reserva antes** de hablar con el proveedor (y en una transacción): dos ediciones a la vez con la misma
        // versión no pueden pasar las dos (auditoría del PR #2, punto 2.3).
        let reservada = null;
        if (existente) {
            const idC = existente.id_c ?? existente.id;
            const reserva = almacen.reservarVersionBorrador({
                idC, versionEsperada: a.version ?? null, versionInicial: existente.version ?? 0, cuenta: existente.cuenta,
                id: existente.id, asunto: String(a.asunto ?? existente.asunto ?? ""), dato: { asunto: a.asunto ?? "", para }
            });
            if (!reserva.ok) {
                const detalle = { version_actual: reserva.version_actual };
                if (reserva.motivo === "enviado") {
                    throw new FalloApi("ese borrador ya se envió en otro sitio: no se guarda encima", 1, { http: 409, codigoTexto: "borrador_enviado", detalle });
                }
                if (reserva.motivo === "borrado") {
                    throw new FalloApi("ese borrador se borró en otro sitio: no se guarda encima", 1, { http: 409, codigoTexto: "borrador_borrado", detalle });
                }
                if (reserva.motivo === "falta_version") {
                    throw new FalloApi("para editar un borrador hace falta su «version» (la que devolvió al leerlo): así una edición vieja no pisa una nueva", 2, { http: 400, codigoTexto: "falta_version", detalle });
                }
                throw new FalloApi(`el borrador se editó en otro sitio (versión ${reserva.version_actual}; has mandado la ${a.version}): vuelve a leerlo antes de guardarlo`, 1, { http: 409, codigoTexto: "conflicto_de_version", detalle });
            }
            version = reserva.version;
            reservada = { idC, version: reserva.version, anterior: reserva.anterior };
        }
        const messageId = existente?.message_id ?? messageIdDe(remitente.correo, a.message_id);
        try {
            return await guardarBorradorDeVerdad({ ...a, cuenta, existente, version, reservada, messageId, remitente, para });
        } catch (e) {
            // El proveedor no lo guardó: la versión reservada no se queda gastada.
            if (reservada) almacen.soltarVersionBorrador(reservada);
            throw e;
        }
    }

    /**
     * Los adjuntos que ya tenía un mensaje, con sus bytes, en la forma que espera la API (`{ nombre, tipo, base64 }`). Se usan al
     * guardar un borrador que no los manda: lo que no llega en el guardado no se pierde.
     */
    async function adjuntosQueYaTenia(f) {
        const salida = [];
        for (const ficha of (f.adjuntos ?? []).filter(x => !x.enLinea)) {
            try {
                const { contenido } = await contenidoAdjunto(f, ficha.indice);
                salida.push({ nombre: ficha.nombre, tipo: ficha.tipo, base64: contenido.toString("base64") });
            } catch (e) {
                // Un adjunto que ya no se puede sacar del proveedor no puede tumbar el guardado del resto del borrador.
                log("no pude conservar un adjunto del borrador que se guarda", { id: f.id, adjunto: ficha.nombre, error: e.message });
            }
        }
        return salida;
    }

    /** El resto de `guardar_borrador`: componer, hablar con el proveedor y dejar la copia (con la versión ya reservada). */
    async function guardarBorradorDeVerdad({ cuenta, existente, version, messageId, remitente, para, ...a }) {
        // Si el guardado no trae `adjuntos`, se **conservan** los que ya tenía el borrador: la web solo manda un adjunto cuando
        // cambia, así que rehacerlo con lo que llega le quitaba los de antes (comprobación de la web de Correo, hallazgo 4). Uno que
        // se quiere quitar se dice mandando `adjuntos: []`, que no es lo mismo que no mandarlo.
        let adjuntos = a.adjuntos;
        if (adjuntos === undefined && existente) adjuntos = await adjuntosQueYaTenia(existente);
        const fuente = await componer(cuenta, {
            de: remitente, para, cc: lista(a.cc), cco: lista(a.cco), asunto: a.asunto ?? "", texto: a.texto ?? "", html: a.html,
            adjuntos, enRespuestaA: a.en_respuesta_a, referencias: a.referencias, messageId
        });
        const idC = existente?.id_c ?? idDeCorreo({ messageId });
        let id = existente?.id ?? null;
        if (cuenta.tipo === "gmail") {
            const gmail = conectores.gmail(cuenta);
            const r = existente?.gid
                ? await gmail.actualizarBorrador(await borradorDeGmail(gmail, existente.gid), fuente, a.hilo)
                : await gmail.guardarBorrador(fuente, a.hilo);
            id = idGmail(cuenta.id, r?.message?.id ?? existente?.gid ?? "");
        } else {
            const imap = await conectores.imap(cuenta);
            try {
                const borradores = almacen.rutaDeUso(cuenta.id, "borradores");
                if (!borradores) throw new FalloApi(`la cuenta ${cuenta.correo} no tiene carpeta de Borradores`, 2);
                await imap.abrir(borradores);
                const uid = await imap.anadir(borradores, fuente, ["\\Draft", "\\Seen"]);
                // El borrador anterior de este mismo mensaje (el UID viejo) se va: si no, se queda con el mismo `Message-ID` y la
                // carpeta del dueño se llena de copias (auditoría del PR #2, punto 2.6).
                if (existente?.uid && existente.ruta === borradores) {
                    try {
                        await imap.borrar([existente.uid]);
                    } catch (e) {
                        log("no pude quitar el borrador anterior del proveedor", { cuenta: cuenta.id, uid: existente.uid, error: e.message });
                    }
                }
                id = uid ? `${cuenta.id}.${corto(borradores)}.${uid}` : (id ?? `${cuenta.id}.${corto(borradores)}.0`);
            } finally {
                await imap.cerrar();
            }
        }
        // La copia local, para poder leerlo y mandarlo sin esperar a la pasada siguiente.
        const { analizar } = await mime();
        const analizado = analizar(fuente);
        almacen.guardarMensaje({
            id, cuenta: cuenta.id, hilo: analizado.messageId ?? idC, message_id: messageId,
            ruta: almacen.rutaDeUso(cuenta.id, "borradores"), uid: Number(String(id).split(".").pop()) || null,
            asunto: analizado.asunto ?? "", de_nombre: analizado.de?.nombre ?? null, de_correo: analizado.de?.correo ?? remitente.correo,
            para: analizado.para ?? [], cc: analizado.cc ?? [], cco: analizado.cco ?? [],
            fecha: analizado.fecha ? analizado.fecha.getTime() : ahora(),
            cuerpo_texto: analizado.texto ?? "", cuerpo_html: analizado.html ?? null, cuerpo_ok: 1,
            adjuntos: JSON.stringify((analizado.adjuntos ?? []).map(x => ({ indice: x.indice, nombre: x.nombre, tipo: x.tipo, tamano: x.tamano }))),
            carpetas: JSON.stringify([almacen.rutaDeUso(cuenta.id, "borradores")].filter(Boolean)), usos: ["borradores"], leido: true,
            id_c: idC, version, referencias: analizado.referencias ?? [], en_respuesta: analizado.enRespuestaA ?? null
        });
        almacen.guardarBorradorVersion({
            idC, version, cuenta: cuenta.id, id, estado: "borrador", asunto: analizado.asunto ?? "",
            dato: { asunto: a.asunto ?? "", para, cc: lista(a.cc), cco: lista(a.cco) }
        });
        return { id: idC, id_c: idC, version, borrador: id, de: remitente.correo, para };
    }

    /** `leer_borrador`: el borrador entero, con la Cco (que no viaja en el mensaje pero sí en la copia) y su versión. */
    async function leerBorrador(a = {}) {
        const f = exigirMensaje(a.id);
        const conCuerpo = await asegurarCuerpo(f);
        const cuenta = cuentaDeMensaje(conCuerpo);
        const idC = conCuerpo.id_c ?? conCuerpo.id;
        return {
            id: idC,
            id_c: idC,
            version: almacen.borrador(idC)?.version ?? Number(conCuerpo.version ?? 0),
            cuenta: cuenta?.correo ?? conCuerpo.cuenta,
            de: conCuerpo.de_nombre ? `${conCuerpo.de_nombre} <${conCuerpo.de_correo}>` : conCuerpo.de_correo,
            para: direccionesDe(conCuerpo.para), cc: conCuerpo.cc ? direccionesDe(conCuerpo.cc) : undefined,
            cco: conCuerpo.cco ? direccionesDe(conCuerpo.cco) : undefined,
            asunto: conCuerpo.asunto,
            texto: conCuerpo.cuerpo_texto ?? "",
            adjuntos: (conCuerpo.adjuntos ?? []).filter(x => !x.enLinea).map(x => ({ nombre: x.nombre, tipo: x.tipo, tamano: x.tamano }))
        };
    }

    /** En Gmail, el id del borrador (el que piden `drafts/*`) a partir del id de su mensaje. */
    async function borradorDeGmail(gmail, gid) {
        const { drafts = [] } = (await gmail.borradores({ limite: 100 })) ?? {};
        const d = drafts.find(x => (x.message?.id ?? "") === gid);
        if (!d) throw new FalloApi("Gmail ya no tiene ese borrador (¿se envió o se borró desde otro sitio?)", 1, { http: 409, codigoTexto: "borrador_ya_no_esta" });
        return d.id;
    }

    /** `enviar_borrador`: mandar de verdad el borrador (y el borrador deja de existir en la carpeta). */
    async function enviarBorrador(a = {}) {
        const f = exigirMensaje(a.id);
        const cuenta = cuentaDeMensaje(f);
        const idC = f.id_c ?? f.id;
        if (cuenta.tipo === "gmail") {
            const gmail = conectores.gmail(cuenta);
            const borrador = await borradorDeGmail(gmail, f.gid);
            const r = await gmail.enviarBorrador(borrador);
            almacen.actualizarMensaje(f.id, { carpetas: JSON.stringify((f.carpetas ?? []).filter(l => l !== "DRAFT" && l !== "Drafts").concat("SENT")) });
            almacen.marcarBorrador(idC, "enviado");
            return { id: r?.id ? (almacen.mensaje(idGmail(cuenta.id, r.id))?.id_c ?? idC) : idC, id_c: idC, estado: "enviado" };
        }
        throw new FalloApi("enviar un borrador por IMAP no está soportado todavía: mándalo con «enviar» (el borrador se queda donde está)", 2);
    }

    /** `borrar_borrador`: quita el borrador para siempre (y avisa si ya no estaba). */
    async function borrarBorrador(a = {}) {
        const f = exigirMensaje(a.id);
        const cuenta = cuentaDeMensaje(f);
        const idC = f.id_c ?? f.id;
        if (cuenta.tipo === "gmail") {
            const gmail = conectores.gmail(cuenta);
            const borrador = await borradorDeGmail(gmail, f.gid);
            await gmail.borrarBorrador(borrador);
        } else {
            const abierto = await abrir(cuenta);
            try {
                if (f.ruta) await abierto.imap.abrir(f.ruta);
                await abierto.imap.borrar([f.uid]);
                await abierto.imap.expurgar([f.uid]).catch(() => {});
            } finally {
                await abierto.cerrar();
            }
        }
        almacen.borrarMensaje(f.id);
        almacen.marcarBorrador(idC, "borrado");
        return { hechos: [idC], errores: [] };
    }

    /** Todas las direcciones propias, en minúsculas: las de **todas** las cuentas y las de sus remitentes (alias). */
    function direccionesPropias() {
        const propias = new Set();
        for (const c of almacen.cuentas()) {
            for (const x of [c.correo, ...(c.remitentes ?? []).map(r => r?.address ?? r?.correo ?? r)]) {
                if (typeof x === "string" && x.trim()) propias.add(x.trim().toLowerCase());
            }
        }
        return propias;
    }

    /**
     * La copia de antes no guardaba el `Reply-To` (`responder_a` a `NULL`: «no se sabe»): la primera vez que hace falta se lo pregunta
     * al proveedor y se queda apuntado. Si no se puede (sin conexión), se contesta como si no lo trajera: se responde a quien lo
     * escribió, que es lo que pasaba antes y nunca es a un tercero.
     */
    async function asegurarResponderA(f) {
        if (f.responder_a !== null && f.responder_a !== undefined) return f;
        const cuenta = cuentaDeMensaje(f);
        if (!cuenta) return f;
        try {
            const fuente = await fuenteDeMensaje(cuenta, f);
            if (!fuente?.length) return f;
            const { analizar } = await mime();
            almacen.actualizarMensaje(f.id, { responder_a: analizar(fuente).cabeceras["reply-to"] ?? "" });
            return almacen.mensaje(f.id) ?? f;
        } catch (e) {
            log("no pude saber el Reply-To de un correo", { id: f.id, error: e.message });
            return f;
        }
    }

    /**
     * `preparar`: lo que hace falta para contestar o reenviar (a quién, con qué asunto, el original citado y el hilo), sacado de la
     * copia. La ventana compone el texto; aquí no se envía nada.
     *
     * A quién va, con `para` y `cc` **siempre** como `[{ name, address }]` (también vacíos) y `cco` siempre vacío:
     *  - **Responder**: a `Reply-To` si lo hay (y no es una dirección tuya) y, si no, a `From`; a nadie más. Si el correo lo mandaste
     *    tú (su `From` es una de tus direcciones, de cualquier cuenta), a quien se lo mandaste (su `Para`).
     *  - **Responder a todos** (`a_todos`): además, los demás de `Para` y `Cc`. Nunca una dirección tuya (de **ninguna** cuenta ni
     *    alias), sin repetir (sin mirar mayúsculas) y quien ya está en `Para` no sale otra vez en `Cc`.
     *  - **Reenviar**: sin nadie; lo pone el dueño.
     * `deSugerido` es **tu** dirección con la que contestar (la que recibió el correo, o desde la que lo mandaste), no la del remitente.
     */
    async function preparar(a = {}) {
        const f = await asegurarResponderA(await asegurarCuerpo(exigirMensaje(a.id)));
        const cuenta = cuentaDeMensaje(f);
        const modo = a.modo === "reenviar" ? "reenviar" : "responder";
        const propias = direccionesPropias();
        const esPropia = d => propias.has(String(d.address).toLowerCase());
        const ajenas = valor => comoDirecciones(valor).filter(d => !esPropia(d));
        // `de_correo` es la dirección sola; si alguna copia guardó «Nombre <a@x>» entero, también se entiende.
        const de = f.de_correo
            ? (/[<\s]/.test(String(f.de_correo)) ? comoDirecciones(f.de_correo)[0] : comoDirecciones({ name: f.de_nombre ?? "", address: f.de_correo })[0]) ?? null
            : null;
        const loMandeYo = Boolean(de && esPropia(de));
        const paraOriginal = comoDirecciones(f.para);
        const ccOriginal = comoDirecciones(f.cc);
        // Sin remitente (`From` ausente o ilegible) y sin `Reply-To` no hay a quién contestar: la lista va vacía (que lo ponga el
        // dueño), no con un `null` dentro (en `enviar` acababa en «falta a quién enviarlo» y en la web, en «null»).
        const aQuien = loMandeYo ? ajenas(paraOriginal) : (() => {
            const respuesta = ajenas(f.responder_a);
            return respuesta.length ? respuesta : (de ? [de] : []);
        })();
        const todos = modo === "responder" && Boolean(a.a_todos);
        const para = modo === "reenviar" ? [] : sinRepetir([...aQuien, ...(todos ? ajenas(paraOriginal) : [])]);
        const enPara = new Set(para.map(d => d.address.toLowerCase()));
        const cc = modo === "reenviar" || !todos ? [] : sinRepetir(ajenas(ccOriginal)).filter(d => !enPara.has(d.address.toLowerCase()));
        // Tu dirección para contestar: si lo mandaste tú, la tuya; si no, la primera tuya a la que iba dirigido, y si te llegó por
        // copia oculta o por una lista, la de la cuenta.
        const deSugerido = loMandeYo
            ? de.address
            : ([...paraOriginal, ...ccOriginal].find(esPropia)?.address ?? cuenta?.correo ?? null);
        const fecha = new Date(f.fecha).toUTCString();
        const quien = de ? (de.name || de.address) : "alguien";
        const cuerpoCitado = String(f.cuerpo_texto ?? "").split("\n").map(l => `> ${l}`).join("\n");
        const nombreCompleto = d => (d.name ? `${d.name} <${d.address}>` : d.address);
        const citado = modo === "reenviar"
            ? [
                "---------- Mensaje reenviado ----------",
                `De: ${de ? nombreCompleto(de) : "(sin remitente)"}`,
                `Fecha: ${fecha}`,
                `Asunto: ${f.asunto ?? ""}`,
                ...(paraOriginal.length ? [`Para: ${paraOriginal.map(nombreCompleto).join(", ")}`] : []),
                ...(ccOriginal.length ? [`Cc: ${ccOriginal.map(nombreCompleto).join(", ")}`] : []),
                "",
                cuerpoCitado
            ].join("\n")
            : `El ${fecha}, ${quien} escribió:\n${cuerpoCitado}`;
        return {
            modo,
            para,
            cc,
            cco: [],
            asunto: modo === "reenviar" ? (String(f.asunto).toLowerCase().startsWith("rv:") ? f.asunto : `RV: ${f.asunto}`) : (String(f.asunto).toLowerCase().startsWith("re:") ? f.asunto : `RE: ${f.asunto}`),
            citado,
            enRespuestaA: f.message_id ?? null,
            referencias: [...(f.referencias ?? []), f.message_id].filter(Boolean),
            hilo: f.hilo,
            deSugerido,
            cuenta: cuenta?.correo ?? null,
            adjuntos: (f.adjuntos ?? []).filter(x => !x.enLinea).map(x => ({ indice: x.indice, nombre: x.nombre, tipo: x.tipo, tamano: x.tamano }))
        };
    }

    /** ¿Trae la petición este campo? (una lista vacía **cuenta**: quien la manda sabe lo que hace). */
    const trae = valor => valor !== undefined && valor !== null && !(typeof valor === "string" && valor.trim() === "");

    /**
     * `responder`: `enviar` con lo que saca `preparar`. Con solo `id` y `texto` se arma solo (a quién, `RE:`, `In-Reply-To`,
     * `References` y el hilo, desde la cuenta que recibió el correo); `a_todos` contesta a todos. Lo que la petición trae
     * (`para`, `cc`, `asunto`…, que es lo que hace la web al enviar lo que compuso) manda sobre lo calculado.
     */
    async function responder(a = {}, contexto = null) {
        const p = await preparar({ id: a.id, modo: "responder", a_todos: a.a_todos });
        return enviar({
            ...a,
            cuenta: a.cuenta ?? p.cuenta,
            de: a.de ?? p.deSugerido ?? undefined,
            para: trae(a.para) ? a.para : p.para,
            cc: a.cc !== undefined ? a.cc : p.cc,
            asunto: trae(a.asunto) ? a.asunto : p.asunto,
            en_respuesta_a: a.en_respuesta_a ?? p.enRespuestaA,
            referencias: a.referencias ?? p.referencias,
            hilo: a.hilo ?? p.hilo
        }, contexto);
    }

    /**
     * `reenviar`: `enviar` con el correo original **dentro** y con **sus adjuntos**. El texto es lo que escribe quien reenvía; el
     * original va detrás (con quién lo escribió, cuándo y de qué iba), salvo que el texto ya lo traiga (la web lo compone en su
     * ventana y lo manda entero: no se mete dos veces). Los adjuntos son los del original, salvo que se pida `sin_adjuntos` o la
     * petición traiga su propia lista (`adjuntos`, aunque sea vacía), que es la que vale.
     */
    async function reenviar(a = {}, contexto = null) {
        const p = await preparar({ id: a.id, modo: "reenviar" });
        const escrito = String(a.texto ?? "");
        const texto = escrito.includes(p.citado.trim()) ? escrito : `${escrito}${escrito.trim() ? "\n\n" : ""}${p.citado}`;
        const adjuntos = a.sin_adjuntos ? [] : a.adjuntos !== undefined ? a.adjuntos : p.adjuntos.map(x => ({ de: a.id, indice: x.indice }));
        return enviar({
            ...a,
            cuenta: a.cuenta ?? p.cuenta,
            de: a.de ?? p.deSugerido ?? undefined,
            asunto: trae(a.asunto) ? a.asunto : p.asunto,
            texto, adjuntos
        }, contexto);
    }

    // --- reglas ------------------------------------------------------------------------------------------------------

    /** Las reglas con la dirección de su cuenta (`cuenta_correo`, como las daba la API de antes, para las ventanas). */
    const reglas = () => almacen.reglas().map(r => ({
        ...r,
        si: r.si ?? {},
        hacer: r.hacer ?? {},
        cuenta_correo: r.cuenta ? (cuentaDe(r.cuenta)?.correo ?? null) : null
    }));

    /** Limpia las condiciones y acciones de una regla (lo que no viene se queda como estaba). */
    function limpiarRegla(datos, previa) {
        const si = { ...(previa?.si ?? {}) };
        const hacer = { ...(previa?.hacer ?? {}) };
        for (const k of ["de", "para", "asunto", "texto"]) {
            if (datos.si && k in datos.si) {
                const v = String(datos.si[k] ?? "").trim();
                if (v) si[k] = v;
                else delete si[k];
            }
            if (k in datos) {
                const v = String(datos[k] ?? "").trim();
                if (v) si[k] = v;
            }
        }
        if (datos.si?.con_adjuntos || datos.con_adjuntos) si.con_adjuntos = true;
        if (datos.si?.sin_adjuntos || datos.sin_adjuntos) delete si.con_adjuntos;
        for (const k of ["mover", "categoria"]) {
            if (datos.hacer && k in datos.hacer) {
                const v = String(datos.hacer[k] ?? "").trim();
                if (v) hacer[k] = v;
                else delete hacer[k];
            }
            if (k in datos) {
                const v = String(datos[k] ?? "").trim();
                if (v) hacer[k] = v;
            }
        }
        for (const [k, campo] of [["leido", "leido"], ["destacado", "destacado"]]) {
            if (datos.hacer && k in datos.hacer) hacer[campo] = !!datos.hacer[k];
            if (datos[k] === true) hacer[campo] = true;
            if (datos[k] === false) hacer[campo] = false;
            if (datos[`no_${k}`] === true) hacer[campo] = false;
        }
        return { si, hacer };
    }

    function crearRegla(a = {}) {
        const { si, hacer } = limpiarRegla(a, null);
        if (!Object.keys(si).length) throw new FalloApi("una regla necesita al menos una condición (--de, --para, --asunto, --texto…)", 2);
        if (!Object.keys(hacer).length) throw new FalloApi("una regla necesita al menos una acción (--mover, --leido, --destacar…)", 2);
        return almacen.guardarRegla({ nombre: a.nombre ?? "Regla", cuenta: cuentaPedida(a.cuenta)?.id ?? null, si, hacer, activa: !a.desactivar });
    }

    function editarRegla(a = {}) {
        const previa = reglas().find(r => r.id === a.id);
        if (!previa) throw new FalloApi(`no hay la regla ${a.id}`, 2);
        const { si, hacer } = limpiarRegla(a, previa);
        return almacen.guardarRegla({
            ...previa, nombre: a.nombre ?? previa.nombre, si, hacer,
            cuenta: cuentaPedida(a.cuenta)?.id ?? previa.cuenta,
            activa: a.activar ? true : a.desactivar ? false : previa.activa
        });
    }

    function borrarRegla(a = {}) {
        if (!almacen.borrarRegla(a.id)) throw new FalloApi(`no hay la regla ${a.id}`, 2);
        return { borrada: a.id };
    }

    /** ¿Cumple la regla este mensaje? (todas las condiciones, «contiene»). */
    function cumple(f, si) {
        const texto = `${f.asunto ?? ""}\n${f.cuerpo_texto ?? ""}\n${f.extracto ?? ""}`.toLowerCase();
        const contiene = (campo, valor) => String(campo ?? "").toLowerCase().includes(String(valor).toLowerCase());
        if (si.de && !contiene(`${f.de_nombre ?? ""} ${f.de_correo ?? ""}`, si.de)) return false;
        if (si.para && !contiene(`${lista(f.para).join(" ")} ${lista(f.cc).join(" ")}`, si.para)) return false;
        if (si.asunto && !contiene(f.asunto, si.asunto)) return false;
        if (si.texto && !texto.includes(String(si.texto).toLowerCase())) return false;
        if (si.con_adjuntos && !(f.adjuntos ?? []).some(a => !a.enLinea)) return false;
        return true;
    }

    /**
     * Aplica una regla a un mensaje (la acción va al proveedor, como `correo marcar/mover`). Devuelve lo que ha pasado de verdad:
     * `{ hechos, errores, pendientes }`. Antes no devolvía nada y quien la llamaba contaba el mensaje como aplicado aunque
     * `escribir()` hubiera rechazado la escritura (revisión del PR #82, punto 2).
     */
    async function aplicarReglaAMensaje(regla, f) {
        const hacer = regla.hacer ?? {};
        const cuenta = cuentaDeMensaje(f);
        const hechos = [];
        const errores = [];
        const pendientes = [];
        if (!cuenta) return { hechos, errores: [{ id: f.id, error: `no hay la cuenta del correo ${f.id}` }], pendientes };
        // Las dos acciones devuelven `{ hechos, errores, pendientes }`; se juntan sin tragárselas.
        const sumar = r => {
            if (!r) return;
            hechos.push(...(r.hechos ?? []));
            errores.push(...(r.errores ?? []));
            pendientes.push(...(r.pendientes ?? []));
        };
        if (hacer.mover) {
            const uso = USOS_MOVER[String(hacer.mover).toLowerCase()];
            sumar(await accionAccion([f.id], cuenta.id, uso ? { accion: uso } : { accion: "mover", destino: hacer.mover }));
        }
        if (hacer.leido !== undefined || hacer.destacado !== undefined) {
            sumar(await marcar({ ids: [f.id], leido: hacer.leido, destacado: hacer.destacado }));
        }
        return { hechos, errores, pendientes };
    }

    /**
     * `true` si la regla se aplicó de verdad: algo se hizo, nada falló y nada quedó pendiente. Lo pendiente es una escritura que
     * el proveedor no ha aceptado todavía (está en la cola): no está aplicada, y decir que sí sería mentir.
     */
    const aplicadaDeVerdad = r => r.hechos.length > 0 && r.errores.length === 0 && r.pendientes.length === 0;

    /** El motivo de que una regla no se aplicara del todo, para devolverlo con la cuenta. */
    const motivoDeNoAplicada = r => {
        if (r.errores.length) return r.errores.map(e => e.error).join("; ");
        if (r.pendientes.length) return `quedó en la cola (el proveedor no respondió): ${r.pendientes.join(", ")}`;
        return "no hubo nada que hacer";
    };

    /** Las reglas que casan con un correo nuevo, aplicadas en orden. */
    async function aplicarReglasANuevos(cuenta, ids) {
        const activas = reglas().filter(r => r.activa && (!r.cuenta || r.cuenta === cuenta.id));
        if (!activas.length) return { aplicadas: 0 };
        let aplicadas = 0;
        const errores = [];
        for (const id of ids) {
            const f = almacen.mensaje(id);
            if (!f) continue;
            for (const regla of activas) {
                if (!cumple(f, regla.si)) continue;
                try {
                    const r = await aplicarReglaAMensaje(regla, f);
                    if (aplicadaDeVerdad(r)) aplicadas += 1;
                    else {
                        const motivo = motivoDeNoAplicada(r);
                        log("una regla no se aplicó", { regla: regla.id, id, error: motivo });
                        errores.push({ id, regla: regla.id, error: motivo });
                    }
                } catch (e) {
                    log("una regla no se pudo aplicar", { regla: regla.id, id, error: e.message });
                    errores.push({ id, regla: regla.id, error: String(e.message || e) });
                }
            }
        }
        return { aplicadas, ...(errores.length ? { errores } : {}) };
    }

    /** La regla y la ventana de correos que mira `aplicar_regla`: la misma para aplicarla y para simularla. */
    function prepararAplicacionDeRegla(a = {}) {
        const regla = reglas().find(r => r.id === a.id);
        if (!regla) throw new FalloApi(`no hay la regla ${a.id}`, 2);
        const limite = Math.min(Number(a.limite ?? 300), 2000);
        const cuentas = regla.cuenta ? [cuentaDe(regla.cuenta)].filter(Boolean) : almacen.cuentas();
        return { regla, limite, cuentas };
    }

    /** Lo máximo que devuelve la vista previa de una regla: cuenta todas las coincidencias, pero enseña esta muestra. */
    const MAX_VISTA_PREVIA = 50;

    /** Una fila de la vista previa: lo justo para reconocer el correo, con el `c_` del contrato. */
    function filaDeVistaPrevia(f) {
        const id = f.id_c ?? f.id;
        const cuenta = cuentaDeMensaje(f);
        return {
            id,
            id_c: id,
            cuenta: cuenta?.correo ?? f.cuenta,
            fecha: new Date(f.fecha).toISOString(),
            de: f.de_nombre ? `${f.de_nombre} <${f.de_correo}>` : f.de_correo,
            asunto: f.asunto
        };
    }

    /**
     * `aplicar_regla`: pasar una regla por lo que ya hay en Recibidos. Con `simular: true`, la misma regla, la misma ventana y el
     * mismo predicado (`cumple`), pero sin tocar nada: ni el proveedor, ni la copia, ni la cola, ni las reglas. La vista previa está
     * acotada a `MAX_VISTA_PREVIA` coincidencias (en `coincidencias`); `total` dice cuántas casan en toda la ventana mirada.
     */
    async function aplicarRegla(a = {}) {
        const { regla, limite, cuentas } = prepararAplicacionDeRegla(a);
        let mirados = 0;
        if (pideSimulacion("aplicar_regla", a)) {
            const coincidencias = [];
            let total = 0;
            for (const c of cuentas) {
                const filas = almacen.listar({ cuenta: c.id, carpeta: "entrada", n: limite });
                for (const f of filas) {
                    mirados += 1;
                    if (!cumple(f, regla.si)) continue;
                    total += 1;
                    if (coincidencias.length < MAX_VISTA_PREVIA) coincidencias.push(filaDeVistaPrevia(f));
                }
            }
            return {
                simulado: true, revisados: mirados, mirados,
                coincidencias, mostrando: coincidencias.length, total
            };
        }
        let aplicados = 0;
        const errores = [];
        for (const c of cuentas) {
            const filas = almacen.listar({ cuenta: c.id, carpeta: "entrada", n: limite });
            for (const f of filas) {
                mirados += 1;
                if (!cumple(f, regla.si)) continue;
                // Se cuenta solo lo que de verdad se aplicó. `errores` dice lo demás (un rechazo del modo solo lectura, un fallo
                // del proveedor o una escritura que se quedó en la cola).
                const r = await aplicarReglaAMensaje(regla, f);
                if (aplicadaDeVerdad(r)) aplicados += 1;
                else errores.push({ id: f.id, error: motivoDeNoAplicada(r) });
            }
        }
        return { revisados: mirados, aplicada_a: aplicados, mirados, aplicados, ...(errores.length ? { errores } : {}) };
    }

    /**
     * `previsualizar_regla`: la vista previa exclusiva de una regla existente. Mismos argumentos (`id`, `limite`) y misma
     * salida que `aplicar_regla` con `simular: true`, pero **siempre** simula: aunque llegue `simular: false`, no aplica nada.
     * Una regla que no existe es `404 no_esta` (no `400 peticion_mal`): así el cliente distingue «no está» y le da el código 6
     * del contrato. Un `id` omitido o malformado sigue siendo `400 peticion_mal` (lo primero lo corta `llamar`; lo segundo, aquí).
     */
    function previsualizarRegla(a = {}) {
        const id = a.id;
        if (typeof id !== "string" || !id || /\s/.test(id)) throw new FalloApi("el id de la regla no es válido: tiene que ser un texto sin espacios", 2);
        if (!reglas().some(r => r.id === id)) throw new FalloApi(`no hay la regla ${id}`, 1, { http: 404, codigoTexto: "no_esta" });
        return aplicarRegla({ ...a, id, simular: true });
    }

    // --- resolver y usos (contrato, §6) ------------------------------------------------------------------------------

    /**
     * `resolver <id>`: de un `c_` a lo que hace falta para citarlo y para abrirlo. Es lo que pide la memoria cuando se encuentra
     * una cita `[correo: c_…]` en una nota y quiere saber de qué correo habla (contrato §6).
     */
    function resolver(a = {}) {
        const id = String(a.id ?? "").trim();
        if (!id) throw new FalloApi("falta el id", 2);
        const f = almacen.mensaje(id, { ...(a.cuenta ? { cuenta: cuentaPedida(a.cuenta).id } : {}), ...(a.copia ? { copia: a.copia } : {}) });
        if (!f) throw new FalloApi(`no hay el correo ${id} en esta instalación`, 1, { http: 404, codigoTexto: "no_esta" });
        const cuenta = cuentaDeMensaje(f);
        const idC = f.id_c ?? f.id;
        return {
            id: idC, id_c: idC, tipo: "correo",
            titulo: f.asunto ?? "",
            resumen: f.extracto ?? "",
            fecha: new Date(f.fecha).toISOString(),
            de: f.de_nombre ? `${f.de_nombre} <${f.de_correo}>` : f.de_correo,
            cuenta: cuenta?.correo ?? f.cuenta,
            cita: citaDe({ id: idC, fecha: f.fecha, asunto: f.asunto }),
            ruta_web: `/correo/correo/${idC}`,
            carpetas: f.carpetas ?? []
        };
    }

    /**
     * `usos <id>`: qué notas de la memoria citan este correo. La memoria no es de este servidor: si la instalación no le da su
     * carpeta (`ATENEA_MEMORIA`), se contesta que no hay ninguna y se dice por qué (nunca se inventa una lista).
     */
    function usos(a = {}) {
        const id = String(a.id ?? "").trim();
        if (!id) throw new FalloApi("falta el id", 2);
        const f = almacen.mensaje(id, { ...(a.cuenta ? { cuenta: cuentaPedida(a.cuenta).id } : {}), ...(a.copia ? { copia: a.copia } : {}) });
        if (!f) throw new FalloApi(`no hay el correo ${id} en esta instalación`, 1, { http: 404, codigoTexto: "no_esta" });
        const idC = f.id_c ?? f.id;
        if (!memoria) {
            return { id: idC, cita: citaDe({ id: idC, fecha: f.fecha, asunto: f.asunto }), total: 0, usos: [], aviso: "esta instalación no tiene la memoria conectada (ATENEA_MEMORIA): no se puede decir qué notas lo citan" };
        }
        const notas = memoria.usosDe(idC);
        return { id: idC, cita: citaDe({ id: idC, fecha: f.fecha, asunto: f.asunto }), total: notas.length, usos: notas };
    }

    // --- la cola de escrituras ---------------------------------------------------------------------------------------

    /** Reintenta las escrituras pendientes. Lo llama un reloj del servicio (y las pruebas a mano). */
    async function procesarCola({ limite = 20 } = {}) {
        // En modo solo lectura la cola no corre: ni se reclaman filas (reclamarlas las dejaría esperando el doble para el día que
        // el modo se apague) ni se habla con el proveedor. Lo que hubiera pendiente sigue pendiente, con su motivo.
        if (soloLectura) return { hechas: 0, miradas: 0 };
        // `pendientes` reclama las filas: dos pasadas a la vez (la del reloj y la de una petición) no se pisan.
        const pendientes = almacen.pendientes(ahora(), limite);
        let hechas = 0;
        await colaEnCurso.run(true, async () => {
            for (const p of pendientes) {
                const cuenta = almacen.cuentas().find(c => c.id === p.cuenta);
                if (!cuenta) {
                    almacen.cerrarCola(p.id);
                    continue;
                }
                try {
                    let r;
                    if (p.accion === "marcar") r = await marcar(p.argumentos);
                    else if (p.accion === "accion" || p.accion === "mover") r = await accionAccion(lista(p.argumentos.ids), p.cuenta, { accion: p.argumentos.accion, destino: p.argumentos.destino, quitar: p.argumentos.quitar });
                    else if (p.accion === "enviar") r = await enviar(p.argumentos);
                    else throw new FalloApi(`no sé reintentar «${p.accion}»`);
                    // Las acciones devuelven sus fallos en `errores`: si no se miran, la cola daría por hecha una que no lo está.
                    if (r?.errores?.length) throw new Error(r.errores.map(e => e.error).join("; "));
                    almacen.cerrarCola(p.id);
                    hechas += 1;
                } catch (e) {
                    const intentos = (p.intentos ?? 0) + 1;
                    // Un envío que vuelve a fallar sin saberse si salió se queda sin confirmar, no se reintenta solo.
                    const sinConfirmar = p.accion === "enviar" && !seguroQueNoSalio(e);
                    if (intentos >= MAX_INTENTOS || sinConfirmar) {
                        log("una escritura se rinde tras varios intentos", { cola: p.id, accion: p.accion, error: e.message, sin_confirmar: sinConfirmar });
                        if (sinConfirmar) almacen.reintentarCola(p.id, { error: String(e.message || e), cuando: Number.MAX_SAFE_INTEGER, sinConfirmar: true });
                        else almacen.cerrarCola(p.id);
                    } else {
                        almacen.reintentarCola(p.id, { error: String(e.message || e), cuando: ahora() + Math.min(2 ** intentos, 300) * 1000 });
                    }
                }
            }
        });
        return { hechas, miradas: pendientes.length };
    }

    // --- el despacho -------------------------------------------------------------------------------------------------

    const ACCIONES = {
        cuentas, buscar, correos, leer, hilo, adjunto, guardar_adjunto: guardarAdjunto, mover, etiquetar, marcar,
        carpetas, crear_carpeta: crearCarpeta, renombrar_carpeta: renombrarCarpeta, borrar_carpeta: borrarCarpeta,
        enviar, guardar_borrador: guardarBorrador, leer_borrador: leerBorrador, enviar_borrador: enviarBorrador,
        borrar_borrador: borrarBorrador, preparar,
        /** `sin_confirmar`: los envíos que pudieron salir y no se reintentan solos, para mirarlos. */
        sin_confirmar: () => {
            const envios = almacen.colaSinConfirmarFilas();
            return { cuantos: envios.length, envios };
        },
        /** `descartar_sin_confirmar`: quita ese aviso una vez mirado (no manda ni reintenta nada). */
        descartar_sin_confirmar: (a = {}) => ({
            descartados: almacen.descartarSinConfirmar({ id: a.id ?? null, todas: a.todas === true })
        }),
        reglas, crear_regla: crearRegla, editar_regla: editarRegla, borrar_regla: borrarRegla, aplicar_regla: aplicarRegla,
        previsualizar_regla: previsualizarRegla,
        /** `resolver` y `usos`: los del contrato (§6), para citar y para saber quién cita. */
        resolver, usos,
        /** `envios`: los envíos con su estado (retenidos, enviados, dudosos…). */
        envios,
        /** `deshacer_envio`: deshace un envío que todavía está retenido. */
        deshacer_envio: deshacerEnvio,
        /** `reenviar_envio` y `descartar_envio`: las dos decisiones del dueño sobre un envío **dudoso** (si salió o no se sabe, no
         *  se manda solo: lo decide él). */
        reenviar_envio: reenviarEnvio,
        descartar_envio: descartarEnvio,
        /** `borradores`: los que hay en la carpeta de borradores. */
        borradores: (a = {}) => {
            const pedida = cuentaPedida(a.cuenta);
            const cuentas = pedida ? [pedida] : almacen.cuentas();
            const salida = [];
            for (const c of cuentas) salida.push(...almacen.listar({ cuenta: c.id, carpeta: "borradores", n: Math.min(Number(a.limite ?? 20), 100) }));
            return salida.map(f => ({ ...filaParaAgente(f), borrador: true }));
        },
        /** `responder` y `reenviar` son `enviar` con lo que saca `preparar` (a quién, el original dentro, sus adjuntos). */
        responder,
        reenviar,
        /** `al_dia`: sincronizar ahora (la web lo pide al volver, y la CLI al empezar). */
        al_dia: async (a = {}) => {
            // La cuenta se comprueba antes que nada: una que no existe es un 404, no «sincronizar todas» (lo que salió al probar
            // la app contra el servidor de verdad).
            const pedida = cuentaPedida(a.cuenta);
            return sincronizador ? await sincronizador.alDia(pedida?.id ?? null) : { aviso: "este motor no tiene sincronizador" };
        },
        /** `salud`: lo que cuenta `/salud` de la API. */
        salud: () => ({
            ok: true,
            cuentas: cuentas().map(c => ({ id: c.id, correo: c.correo, tipo: c.tipo, estado: c.estado, error: c.error })),
            cola: almacen.colaPendiente(),
            envios_sin_confirmar: almacen.colaSinConfirmar(),
            eventos: almacen.eventos({ limite: 1 }).at(-1)?.id ?? 0
        })
    };

    /** Lo que una ventana puede llamar; el socket y el TCP filtran además por las reglas del panel. */
    const accionesDe = () => Object.keys(ACCIONES).filter(a => a !== "salud");

    /** Llama a una acción de la API: `{ resultado }` o un `FalloApi` con su código. */
    async function llamar(accion, argumentos = {}, contexto = null) {
        // `Object.hasOwn`: `constructor`, `toString` o `__proto__` no son acciones (antes reventaban con un TypeError).
        if (!Object.hasOwn(ACCIONES, accion)) throw new FalloApi(`acción desconocida: ${accion}`, 2);
        const fn = ACCIONES[accion];
        if (!esObjeto(argumentos)) throw new FalloApi("los argumentos tienen que ser un objeto", 2);
        // `al_dia` y `buscar --servidor` no escriben nada, pero fuerzan una pasada contra el proveedor. En solo lectura tampoco:
        // el criterio es el mismo para los dos (antes `al_dia` se rechazaba y `buscar --servidor`, que hace lo mismo, pasaba;
        // revisión del PR #82, punto 4).
        if (soloLectura && (accion === "al_dia" || (accion === "buscar" && argumentos.servidor))) throw noSeFuerzaLaSincronizacion();
        // El modo solo lectura va antes de todo: no se mira el argumento que falta ni se toca el almacén. Un `enviar` sin
        // destinatario contesta «modo solo lectura», no «falta para»: lo que hay que saber es que aquí no se escribe.
        if (prohibido(accion, argumentos)) throw noSePuedeEscribir(accion);
        const faltan = (OBLIGATORIO[accion] ?? []).filter(k => argumentos[k] === undefined || argumentos[k] === null || argumentos[k] === "");
        if (faltan.length) throw new FalloApi(`falta ${faltan.map(k => `«${k}»`).join(" y ")}`, 2);
        return algoHecho(accion, await fn(argumentos, contexto));
    }

    /**
     * Una escritura sobre varios correos (`mover`, `marcar`, `etiquetar` y lo que va por ellas: archivar, borrar, destacar…) que no
     * hizo **ninguno** no es un éxito: contestaba 200 con `{ hechos: [], errores: [...] }` y quien no miraba `errores` lo daba por
     * hecho (lo que salió al probar la app). Ahora es un error del §5 con el detalle por correo en `detalle`: **404 `no_esta`** si
     * ninguno estaba en la copia, y **422 `no_se_hizo`** si estaban y el proveedor (o el servidor) no pudo. Si se hizo una parte, o
     * lo que no se hizo se quedó en la cola (`pendientes`), sigue siendo 200 con `hechos` y `errores` como siempre.
     *
     * Va aquí, a la salida de la acción, y no dentro de `marcar` ni de `accionAccion`: las reglas las llaman por dentro y miran
     * `hechos` y `errores` ellas mismas. Y al lanzar, la `Idempotency-Key` se suelta (`api.mjs`): no se hizo nada, así que el
     * reintento lo vuelve a intentar de verdad.
     */
    function algoHecho(accion, r) {
        if (!esObjeto(r) || !Array.isArray(r.hechos) || !Array.isArray(r.errores)) return r;
        if (r.hechos.length || r.pendientes?.length || !r.errores.length) return r;
        const noEsta = r.errores.every(e => e?.codigo === "no_esta");
        const cuantos = r.errores.length;
        const primero = r.errores[0]?.error ?? "sin motivo";
        throw new FalloApi(
            cuantos === 1 ? `«${accion}» no se hizo: ${primero}` : `«${accion}» no se hizo en ninguno de los ${cuantos} correos (el primero: ${primero})`,
            1,
            { http: noEsta ? 404 : 422, codigoTexto: noEsta ? "no_esta" : "no_se_hizo", detalle: { hechos: [], errores: r.errores } }
        );
    }

    /** El enganche del sincronizador: correo nuevo en Recibidos → reglas (y después, aquí, lo que venga). */
    async function alLlegarCorreo(cuenta, ids) {
        const enEntrada = ids.filter(id => almacen.mensaje(id)?.en_bandeja);
        // Las reglas mueven y marcan: en modo solo lectura no se aplican (el correo nuevo se ve igual, sin tocar el buzón).
        if (soloLectura || !enEntrada.length) return { reglas: 0 };
        await aplicarReglasANuevos(cuenta, enEntrada);
        // Los enganches que faltan (webhooks, análisis con la memoria, aviso por ntfy) se colgarán de aquí: el flujo de eventos ya
        // los avisa uno a uno.
        return { reglas: enEntrada.length };
    }

    return {
        llamar, accionesDe, motor: ACCIONES, alLlegarCorreo, procesarCola, procesarEnvios, saludEnvios, reglas, cuentas, preparar,
        respuestaDeEnvio,
        /** Le da al motor lo que llega después (la memoria, para `usos`): lo monta el servicio al arrancar. */
        ponerMemoria: m => { memoria = m; },
        cerrar: () => {}
    };
}

export { interpretarConsulta, randomHex };
