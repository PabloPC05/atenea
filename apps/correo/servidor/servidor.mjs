// `atenea-correo`: el servicio del correo de Atenea. Es el dueño de las cuentas y de la copia local, y da una sola API; la puerta,
// las apps de Apple y los agentes son ventanas suyas.
//
//   la puerta (firma §4.4) ──►  atenea-correo (127.0.0.1:8791)  ──►  copia local (SQLite)  ◄──  sincronización  ◄──  Gmail / IMAP
//                                      │
//                                      └── flujo de eventos (correo nuevo, con su aviso) ───►
//
// Escucha **solo en 127.0.0.1** (contrato §3): la única dirección pública es la de la puerta, y ninguna app se expone. No acepta
// una petición sin la firma de la puerta (ver `puerta.mjs`).
//
// Lo que hace al arrancar:
//   1. abre el almacén (`/var/lib/atenea-correo/correo.db`) y, si hay un catálogo de cuentas montado, lo carga;
//   2. monta los conectores con sus permisos (Google y Microsoft por OAuth; IMAP/SMTP por contraseña de aplicación o XOAUTH2);
//   3. arranca la sincronización (Gmail por `historyId`, IMAP por `UIDNEXT`/IDLE), la cola de escrituras y el reloj de los envíos;
//   4. escucha la API.
//
// Variables (contrato §9: configuración por `ATENEA_*` y **los secretos en archivos**):
//   ATENEA_CORREO_DATOS      /var/lib/atenea-correo             la carpeta de la base, los adjuntos y los envíos
//   ATENEA_CORREO_BASE       <DATOS>/correo.db                  la base
//   ATENEA_CORREO_CUENTAS    (opcional) <DATOS>/cuentas.json    catálogo de cuentas de la instalación (0600); el alta por la API
//                                                               manda y no hace falta tenerlo
//   ATENEA_CORREO_SECRETOS   <DATOS>/secretos                   los secretos (0600): contraseñas de aplicación y `refresh_token`
//   ATENEA_CLAVE_PUERTA      <SECRETOS>/clave-puerta            la clave compartida con la puerta (32+ caracteres)
//   ATENEA_CORREO_HOST       127.0.0.1 · ATENEA_CORREO_PUERTO 8791
//   ATENEA_CORREO_SOLO_LECTURA  «1» = no deja escribir nada (opción de configuración; ver `SOLO_LEER` en motor.mjs)
//   ATENEA_CORREO_RETENCION   5                                 los segundos que se retiene un envío (0 = mandarlo ya)
//   ATENEA_CORREO_CUOTA_GMAIL 1500                              unidades por minuto y cuenta (la cuenta entera de Google son 15.000
//                                                               y la comparten todos sus clientes: ver cuota.mjs)
//   ATENEA_CORREO_VENTANA_DIAS 180 · ATENEA_CORREO_MAX_INICIAL 3000 · ATENEA_CORREO_CADA_GMAIL 15000
//   ATENEA_CORREO_CADA_IMAP   300000 · ATENEA_CORREO_IDLE 1 · ATENEA_CORREO_CADA_SIN_IDLE 60000 · ATENEA_CORREO_COLA 30000 · ATENEA_CORREO_ENVIOS 5000
//   ATENEA_URL                la dirección pública de la instalación (vuelta del consentimiento OAuth)
//   ATENEA_MEMORIA            (opcional) la carpeta de la memoria, solo para leer qué notas citan un correo (`usos`)
//   ATENEA_GOOGLE_CLIENTE · ATENEA_GOOGLE_SECRETO · ATENEA_MICROSOFT_CLIENTE · ATENEA_MICROSOFT_SECRETO · ATENEA_MICROSOFT_INQUILINO
//                             el cliente OAuth de la instalación (el secreto, una ruta a su archivo)
//   ATENEA_CORREO_WEB         <repo>/web/dist                    lo construido de la web (la sirve este mismo servidor en
//                                                               `/correo/`, contrato §3; sin ella, solo la API). Vacía a
//                                                               propósito = esta instalación no sirve la web
//   ATENEA_PERMITIR_MARCO_MISMO_ORIGEN «1» = la web se deja enmarcar en un iframe del mismo origen
//   ATENEA_CORREO_SILENCIO    «1» = sin registro (pruebas)
//
// Sin dependencias. Ver `docs/API.md` y `docs/INSTALACION.md`.

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { abrirAlmacen } from "./almacen.mjs";
import { crearApi } from "./api.mjs";
import { crearConectores } from "./conectores.mjs";
import { permisosOAuth } from "./credenciales.mjs";
import { crearCuentasApi } from "./cuentas-api.mjs";
import { leerCuentas } from "./cuentas.mjs";
import { crearMemoria } from "./memoria.mjs";
import { crearMotor } from "./motor.mjs";
import { claveDePuerta } from "./puerta.mjs";
import { crearSincronizador } from "./sincronizador.mjs";
import { crearWeb } from "./web.mjs";

const env = process.env;
const linea = (mensaje, extra = {}) => console.log(JSON.stringify({ hora: new Date().toISOString(), mensaje, ...extra }));

/** El sí/no de una variable de entorno (por defecto, `porDefecto`). */
const si = (valor, porDefecto = false) => (valor === undefined || valor === "" ? porDefecto : ["1", "true", "si", "sí", "yes", "on"].includes(String(valor).trim().toLowerCase()));

/** La configuración del servicio, con lo de una instalación por defecto y lo de las pruebas por variables. */
export function configuracion(entorno = env) {
    const datos = entorno.ATENEA_CORREO_DATOS || "/var/lib/atenea-correo";
    const secretos = entorno.ATENEA_CORREO_SECRETOS || join(datos, "secretos");
    const cuota = Number(String(entorno.ATENEA_CORREO_CUOTA_GMAIL ?? "").trim() || 1500);
    const oauth = {};
    if (entorno.ATENEA_GOOGLE_CLIENTE) {
        oauth.google = {
            cliente: entorno.ATENEA_GOOGLE_CLIENTE,
            ...(entorno.ATENEA_GOOGLE_SECRETO ? { secreto: { fichero: entorno.ATENEA_GOOGLE_SECRETO } } : {})
        };
    }
    if (entorno.ATENEA_MICROSOFT_CLIENTE) {
        oauth.microsoft = {
            cliente: entorno.ATENEA_MICROSOFT_CLIENTE,
            ...(entorno.ATENEA_MICROSOFT_SECRETO ? { secreto: { fichero: entorno.ATENEA_MICROSOFT_SECRETO } } : {}),
            ...(entorno.ATENEA_MICROSOFT_INQUILINO ? { inquilino: entorno.ATENEA_MICROSOFT_INQUILINO } : {})
        };
    }
    return {
        datos,
        base: entorno.ATENEA_CORREO_BASE || join(datos, "correo.db"),
        cuentas: entorno.ATENEA_CORREO_CUENTAS || "",
        secretos,
        clavePuerta: entorno.ATENEA_CLAVE_PUERTA || join(secretos, "clave-puerta"),
        host: (entorno.ATENEA_CORREO_HOST || "127.0.0.1").trim(),
        puerto: Number(entorno.ATENEA_CORREO_PUERTO ?? 8791),
        publica: (entorno.ATENEA_URL || "").replace(/\/+$/, ""),
        memoria: (entorno.ATENEA_MEMORIA || "").trim() || null,
        soloLectura: si(entorno.ATENEA_CORREO_SOLO_LECTURA),
        // La retención de los envíos: unos segundos para poder deshacerlos (0 o vacío, sin retención).
        retencionMs: Math.max(0, Number(entorno.ATENEA_CORREO_RETENCION ?? 5)) * 1000,
        // La web construida, junto al servidor en el repo (`web/dist`), en la imagen (`/app/web/dist`) y en el paquete de NixOS
        // (donde el envoltorio la deja puesta). **Vacía** no es lo mismo que sin poner: el módulo de NixOS la pone vacía cuando
        // `services.atenea-correo.web = null` para que esta instalación no sirva la web, solo la API.
        permitirMarcoMismoOrigen: si(entorno.ATENEA_PERMITIR_MARCO_MISMO_ORIGEN),
        web: entorno.ATENEA_CORREO_WEB === undefined
            ? join(dirname(fileURLToPath(import.meta.url)), "..", "web", "dist")
            : String(entorno.ATENEA_CORREO_WEB).trim(),
        cuotaGmail: { unidadesPorVentana: Number.isFinite(cuota) && cuota > 0 ? cuota : 1500 },
        ventanaDias: Number(entorno.ATENEA_CORREO_VENTANA_DIAS ?? 180),
        maxInicial: Number(entorno.ATENEA_CORREO_MAX_INICIAL ?? 3000),
        cadaGmailMs: Number(entorno.ATENEA_CORREO_CADA_GMAIL ?? 15_000),
        cadaMs: Number(entorno.ATENEA_CORREO_CADA_IMAP ?? 5 * 60_000),
        conIdle: si(entorno.ATENEA_CORREO_IDLE, true),
        cadaSinIdleMs: Number(entorno.ATENEA_CORREO_CADA_SIN_IDLE ?? 60_000),
        colaMs: Number(entorno.ATENEA_CORREO_COLA ?? 30_000),
        enviosMs: Number(entorno.ATENEA_CORREO_ENVIOS ?? 5_000),
        gmailUrl: entorno.ATENEA_CORREO_GMAIL_URL || undefined,
        oauth,
        log: si(entorno.ATENEA_CORREO_SILENCIO) ? () => {} : linea
    };
}

/**
 * Monta el servicio entero (sin arrancar la API): almacén, cuentas, conectores, motor, sincronizador y las operaciones de cuentas.
 * Es lo que usan las pruebas de conjunto y `arrancar()`.
 */
export async function crearServicio({ config = configuracion(), log = config.log, arrancarSincronizacion = false } = {}) {
    mkdirSync(config.datos, { recursive: true, mode: 0o700 });
    mkdirSync(config.secretos, { recursive: true, mode: 0o700 });
    const almacen = abrirAlmacen({ ruta: config.base, log });

    // El catálogo de cuentas de la instalación, si se montó uno: es una semilla (no pisa lo que ya está y no trae secretos).
    if (config.cuentas) {
        try {
            const { cuentas, avisos } = leerCuentas(config.cuentas);
            for (const aviso of avisos) log("cuentas: " + aviso);
            for (const c of cuentas) if (!almacen.cuentas().some(x => x.id === c.id)) almacen.guardarCuenta(c);
        } catch (e) {
            log("no pude leer el catálogo de cuentas: se arranca con las que haya en el almacén", { error: e.message });
        }
    }

    const permisos = permisosOAuth({ base: config.secretos, log });
    const conectores = crearConectores({
        permisos,
        opciones: {
            base: config.secretos,
            ...(config.gmailUrl ? { gmailUrl: config.gmailUrl } : {}),
            ...(config.cuotaGmail ? { cuota: config.cuotaGmail } : {})
        },
        log
    });

    const sincronizador = crearSincronizador({
        almacen, conectores, log,
        ventanaDias: config.ventanaDias, maxInicial: config.maxInicial,
        cadaGmailMs: config.cadaGmailMs, cadaMs: config.cadaMs, conIdle: config.conIdle, cadaSinIdleMs: config.cadaSinIdleMs
    });
    const memoria = crearMemoria({ carpeta: config.memoria, log });
    const motor = crearMotor({
        almacen, conectores, sincronizador, log, memoria,
        soloLectura: config.soloLectura, retencionMs: config.retencionMs
    });
    sincronizador.ponerMotor(motor);

    // El flujo de eventos: suscribir una función (SSE) y los que ya pasaron (una ventana que vuelve).
    const eventos = {
        suscribir: (fn, { desde = 0 } = {}) => {
            for (const e of almacen.eventos({ desde, limite: 100 })) {
                try {
                    fn(contrato(e));
                } catch {
                    /* la ventana se fue */
                }
            }
            return almacen.escuchar(e => {
                try {
                    fn(contrato(e));
                } catch {
                    /* la ventana se fue */
                }
            });
        },
        pasados: ({ desde = 0 } = {}) => almacen.eventos({ desde, limite: 100 }).map(contrato)
    };

    const cuentasApi = crearCuentasApi({
        almacen, conectores, secretos: config.secretos, clientes: config.oauth ?? {},
        publica: config.publica, sincronizador, log
    });

    const clave = claveDePuerta(config.clavePuerta, log);
    const web = crearWeb({ carpeta: config.web, log, permitirMarcoMismoOrigen: config.permitirMarcoMismoOrigen });

    const api = crearApi({
        host: config.host,
        puerto: config.puerto,
        llamar: (accion, argumentos, contexto) => motor.llamar(accion, argumentos, contexto),
        // Lo que se contesta a un reintento con la misma `Idempotency-Key` cuyo envío ya existe (§5).
        respuestaDeEnvio: motor.respuestaDeEnvio,
        cuentas: cuentasApi,
        eventos,
        clave,
        web,
        idempotencia: almacen.idempotencia,
        guardarIdempotencia: almacen.guardarIdempotencia,
        reservarIdempotencia: almacen.reservarIdempotencia,
        liberarIdempotencia: almacen.liberarIdempotencia,
        log,
        salud: async () => ({
            servicio: "atenea-correo",
            version: "1",
            // La versión del contrato que cumple esta compilación. La v0.6 es la de `main`: el aviso de un evento va en
            // `datos.aviso: { titulo, cuerpo }` (§8), la `Idempotency-Key` sobrevive a una caída (§5), la bandeja unificada pagina
            // sin saltarse correos (§5) y `buscar` lleva su `siguiente` (§7). Estaba en «0.3», que era la de `main` cuando se
            // escribió: la cifra se quedaba corta de tres versiones (comprobación del PR #2, 2.6 y 3.5).
            contrato: "0.6",
            solo_lectura: config.soloLectura,
            clave_puerta: Boolean(clave()),
            cuentas: sincronizador.salud(),
            cola: almacen.colaPendiente(),
            // Los envíos, con lo que de verdad cuenta: los retenidos, los dudosos y los que están hablando con el proveedor. El
            // «sin confirmar» de la cola es código muerto desde el arreglo del 3.8 y siempre valía 0: no se cuenta.
            envios: motor.saludEnvios(),
            eventos: almacen.eventos({ limite: 1 }).at(-1)?.id ?? 0
        })
    });

    let relojCola = null;
    let relojEnvios = null;
    let relojLimpieza = null;

    /** Arranca todo: la sincronización, los relojes y la API. */
    async function arrancar() {
        if (arrancarSincronizacion) await sincronizador.arrancar();
        if (!config.soloLectura) {
            relojCola = setInterval(async () => {
                try {
                    const r = await motor.procesarCola();
                    if (r.hechas) log("escrituras pendientes hechas", r);
                } catch (e) {
                    log("la cola de escrituras falló", { error: e.message });
                }
            }, config.colaMs);
            relojCola.unref?.();
            // Los envíos retenidos se mandan en cuanto se acaba su plazo: el reloj es corto a propósito.
            relojEnvios = setInterval(async () => {
                try {
                    const r = await motor.procesarEnvios();
                    if (r.mirados) log("envíos retenidos mirados", r);
                } catch (e) {
                    log("el reloj de los envíos falló", { error: e.message });
                }
            }, config.enviosMs);
            relojEnvios.unref?.();
        }
        relojLimpieza = setInterval(() => {
            try {
                const podado = almacen.mantenimiento();
                if (podado.eventos || podado.cola || podado.idempotencia) log("mantenimiento del almacén", podado);
            } catch (e) {
                log("el mantenimiento del almacén falló", { error: e.message });
            }
        }, 24 * 60 * 60_000);
        relojLimpieza.unref?.();
        api.arrancar();
        log("atenea-correo en marcha", {
            host: config.host, puerto: config.puerto,
            solo_lectura: config.soloLectura,
            retencion_ms: config.retencionMs,
            clave_puerta: Boolean(clave()),
            cuentas: almacen.cuentas().length
        });
    }

    /** Para los relojes y la sincronización, y cierra la base. */
    async function parar() {
        if (relojCola) clearInterval(relojCola);
        if (relojEnvios) clearInterval(relojEnvios);
        if (relojLimpieza) clearInterval(relojLimpieza);
        api.cerrar();
        await sincronizador.parar().catch(() => {});
        try {
            almacen.compactar();
        } catch (e) {
            log("no pude compactar la base al parar", { error: e.message });
        }
        almacen.cerrar();
        log("atenea-correo parado");
    }

    return { almacen, motor, sincronizador, conectores, cuentas: cuentasApi, api, eventos, arrancar, parar, config };
}

/** Un evento del almacén en la forma del contrato (§8): `{ tipo, id, fecha, datos }`. */
function contrato(e) {
    return {
        tipo: e.tipo,
        id: e.id,
        fecha: new Date(e.hora).toISOString(),
        datos: { ...(e.cuenta ? { cuenta: e.cuenta } : {}), ...(e.datos ?? {}) }
    };
}

/** El punto de entrada del servicio: monta, arranca y espera a que lo paren. */
async function principal() {
    const config = configuracion();
    const servicio = await crearServicio({ config, log: config.log, arrancarSincronizacion: true });
    await servicio.arrancar();
    let parado = false;
    const parar = async () => {
        if (parado) return;
        parado = true;
        try {
            await servicio.parar();
        } finally {
            process.exit(0);
        }
    };
    process.on("SIGTERM", parar);
    process.on("SIGINT", parar);
}

if (process.argv[1] && process.argv[1].endsWith("servidor.mjs")) {
    principal().catch(e => {
        console.error(JSON.stringify({ hora: new Date().toISOString(), mensaje: "atenea-correo no pudo arrancar", error: e.message }));
        process.exit(1);
    });
}

export { principal };
