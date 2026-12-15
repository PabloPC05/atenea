// El servidor no puede decir que todo fue bien cuando no hizo nada (lo que salió al probar la app contra el servidor de verdad).
//
//   1. una `cuenta` que no existe es un 404 (`no_esta`), en `al_dia` y en cualquier acción que la acepte: nunca «todas las
//      cuentas» ni «la primera» en su lugar (`al_dia` sincronizaba todas; `enviar` mandaba desde la primera);
//   2. una escritura sobre varios correos que no hizo **ninguno** es un error del §5 con el detalle por correo, no un 200 con
//      `hechos: []`; si hizo una parte, 200 con `hechos` y `errores` como siempre;
//   3. `probar` una cuenta dice `smtp.ok: false` si el SMTP no deja entrar (antes no llegaba ni a conectar);
//   4. una cuenta dada de alta por la API entra en el reloj y en el IDLE sin reiniciar, y la que se da de baja sale de ellos.
//      (Que el IDLE traiga lo nuevo **al momento** es otra cosa: la vigilancia del sincronizador solo sincroniza cuando se acaba
//      su ventana de IDLE, 25 minutos; está apuntado en el PR. Aquí se comprueba que la cuenta nueva tiene su IDLE y su reloj.)
//
// Nada real: juguetes de IMAP y de SMTP en 127.0.0.1.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearCuentasApi } from "../cuentas-api.mjs";
import { crearMotor } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { crearServicio, configuracion } from "../servidor.mjs";
import { levantarApiDeJuguete } from "./api-juguete.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));

/** Espera a que `condicion()` se cumpla (con un tope), para lo que llega por su lado: el IDLE, una pasada del reloj. */
async function hasta(condicion, { maxMs = 5_000, pasoMs = 25 } = {}) {
    for (let t = 0; t < maxMs; t += pasoMs) {
        if (await condicion()) return true;
        await esperar(pasoMs);
    }
    return Boolean(await condicion());
}

/** Un mensaje de juguete (RFC 822) con su `Message-ID`. */
const mensaje = ({ asunto, id, de = "Luis <luis@ejemplo.com>", para = "Ana <ana@ejemplo.com>" }) =>
    `From: ${de}\r\nTo: ${para}\r\nSubject: ${asunto}\r\nDate: Mon, 02 Nov 2026 10:00:00 +0100\r\nMessage-ID: <${id}@ejemplo.com>\r\n` +
    "Content-Type: text/plain; charset=utf-8\r\n\r\nHola.\r\n";

const ANA = "ana@ejemplo.com";
const BEA = "bea@ejemplo.com";

/**
 * Dos cuentas IMAP (Ana y Bea) en un juguete, con su copia sincronizada, el motor y la API de juguete. `alDia` apunta qué cuentas
 * se pidió sincronizar, para saber si una petición con una cuenta que no existe sincronizó alguna.
 */
async function montar() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-respuestas-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const carpetas = asunto => ({
        INBOX: { mensajes: [1, 2].map(n => ({ fuente: mensaje({ asunto: `${asunto} ${n}`, id: `${asunto.toLowerCase()}-${n}` }), flags: [] })) },
        Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] }
    });
    const imap = await levantarImapJuguete({
        cuentas: [
            { usuario: ANA, contrasena: "clave-de-juguete", carpetas: carpetas("Ana") },
            { usuario: BEA, contrasena: "clave-de-juguete", carpetas: carpetas("Bea") }
        ]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { [`${ANA}:clave-de-juguete`]: true, [`${BEA}:clave-de-juguete`]: true } });
    for (const [id, correo] of [["aaaa111122", ANA], ["bbbb222233", BEA]]) {
        almacen.guardarCuenta({
            id, correo, tipo: "imap", nombre: correo.split("@")[0], remitentes: [{ name: "", address: correo }],
            config: {
                imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: correo, clave: { valor: "clave-de-juguete" } },
                smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
            }
        });
    }
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const sincro = crearSincronizador({ almacen, conectores, log: () => {}, ventanaDias: 4000, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9 });
    for (const c of almacen.cuentas()) await sincro.sincronizar(c.id);
    const pedidas = [];
    const sincronizador = { ...sincro, alDia: async (id = null) => { pedidas.push(id); return sincro.alDia(id); } };
    const motor = crearMotor({ almacen, conectores, sincronizador, log: () => {} });
    const api = await levantarApiDeJuguete({
        llamar: (accion, argumentos, contexto) => motor.llamar(accion, argumentos, contexto),
        idempotencia: almacen.idempotencia,
        guardarIdempotencia: almacen.guardarIdempotencia,
        reservarIdempotencia: almacen.reservarIdempotencia,
        liberarIdempotencia: almacen.liberarIdempotencia
    });
    const idDe = asunto => almacen.listar({ n: 100 }).find(f => f.asunto === asunto)?.id_c;
    return {
        almacen, motor, imap, smtp, api, pedidas, idDe,
        pedir: (metodo, ruta, opciones = {}) => api.pedir(metodo, ruta, { permisos: ["gestionar"], ...opciones }),
        cerrar: async () => {
            api.cerrar();
            await sincro.parar();
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* 1. Una cuenta que no existe                                                                                          */
/* ------------------------------------------------------------------------------------------------------------------ */

test("al_dia con una cuenta que no existe contesta 404 y no sincroniza ninguna", async () => {
    const s = await montar();
    try {
        const r = await s.pedir("POST", "/api/v1/correo/acciones/al_dia", { cuerpo: { cuenta: "nadie@ejemplo.com" } });
        assert.equal(r.estado, 404, `contestó ${r.estado}: ${r.texto}`);
        assert.equal(r.json?.error?.codigo, "no_esta", r.texto);
        assert.match(r.json.error.mensaje, /nadie@ejemplo\.com/);
        assert.deepEqual(s.pedidas, [], `se pidió sincronizar ${JSON.stringify(s.pedidas)}`);

        // La forma del prototipo (`POST /al_dia`) es la misma acción.
        const otra = await s.pedir("POST", "/api/v1/correo/al_dia", { cuerpo: { cuenta: "nadie" } });
        assert.equal(otra.estado, 404, otra.texto);
        assert.deepEqual(s.pedidas, []);

        // Con una que sí está, solo esa; sin `cuenta`, todas.
        const una = await s.pedir("POST", "/api/v1/correo/acciones/al_dia", { cuerpo: { cuenta: BEA } });
        assert.equal(una.estado, 200, una.texto);
        assert.deepEqual(Object.keys(una.json), ["bbbb222233"], una.texto);
        const todas = await s.pedir("POST", "/api/v1/correo/acciones/al_dia", { cuerpo: {} });
        assert.equal(todas.estado, 200, todas.texto);
        assert.deepEqual(Object.keys(todas.json).sort(), ["aaaa111122", "bbbb222233"], todas.texto);
    } finally {
        await s.cerrar();
    }
});

test("cualquier acción con una cuenta que no existe contesta 404, y no la cambia por todas ni por la primera", async () => {
    const s = await montar();
    try {
        const id = s.idDe("Ana 1");
        assert.ok(id, "la copia tenía que tener el correo de Ana");
        s.motor.llamar("crear_regla", { nombre: "Una", de: "luis@ejemplo.com", leido: true });
        const regla = s.motor.reglas()[0];
        const nada = "nadie@ejemplo.com";
        const acciones = [
            ["correos", {}], ["buscar", { consulta: "Ana" }], ["carpetas", {}], ["borradores", {}], ["envios", {}],
            ["leer", { id }], ["leer", { ids: [id] }], ["hilo", { id }], ["adjunto", { id, indice: 0 }], ["guardar_adjunto", { id, indice: 0 }],
            ["resolver", { id }], ["usos", { id }],
            ["marcar", { ids: [id], leido: true }], ["mover", { ids: [id], destino: "Papelera" }], ["mover", { ids: [id], destino: "archivo" }],
            ["etiquetar", { ids: [id], carpeta: "Papelera" }],
            ["enviar", { para: "luis@ejemplo.com", asunto: "No tenía que salir" }],
            ["responder", { id, para: "luis@ejemplo.com", asunto: "Re: no" }],
            ["guardar_borrador", { para: "luis@ejemplo.com", asunto: "Borrador" }],
            ["crear_carpeta", { nombre: "Nueva" }], ["renombrar_carpeta", { carpeta: "Papelera", nombre: "Otra" }],
            ["borrar_carpeta", { carpeta: "Papelera" }],
            ["crear_regla", { de: "luis@ejemplo.com", leido: true }], ["editar_regla", { id: regla.id }]
        ];
        for (const [accion, argumentos] of acciones) {
            const r = await s.pedir("POST", `/api/v1/correo/acciones/${accion}`, { cuerpo: { ...argumentos, cuenta: nada } });
            assert.equal(r.estado, 404, `«${accion}» con una cuenta que no existe contestó ${r.estado}: ${r.texto}`);
            assert.equal(r.json?.error?.codigo, "no_esta", `«${accion}»: ${r.texto}`);
        }
        // Las rutas de recurso que aceptan `?cuenta=`.
        for (const ruta of [
            `/api/v1/correo/correos?cuenta=${nada}`, `/api/v1/correo/buscar?q=Ana&cuenta=${nada}`, `/api/v1/correo/envios?cuenta=${nada}`,
            `/api/v1/correo/carpetas?cuenta=${nada}`, `/api/v1/correo/correos/${id}?cuenta=${nada}`,
            `/api/v1/correo/correos/${id}/hilo?cuenta=${nada}`, `/api/v1/correo/resolver/${id}?cuenta=${nada}`
        ]) {
            const r = await s.pedir("GET", ruta);
            assert.equal(r.estado, 404, `GET ${ruta} contestó ${r.estado}: ${r.texto}`);
            assert.equal(r.json?.error?.codigo, "no_esta", `GET ${ruta}: ${r.texto}`);
        }

        // Nada de lo de arriba tocó nada: ni salió un correo, ni se movió, ni se creó una carpeta, ni se guardó una regla.
        assert.equal(s.smtp.recibidos.length, 0, "salió un correo desde otra cuenta");
        assert.equal(s.almacen.enviosDe({ limite: 50 }).length, 0, "quedó un envío apuntado");
        assert.equal(s.motor.reglas().length, 1, "se guardó una regla para todas las cuentas");
        const deAna = s.imap.estado.cuentas.find(c => c.usuario === ANA).carpetas;
        assert.equal(deAna.get("INBOX").mensajes.length, 2, "se movió el correo de Ana");
        assert.ok(!deAna.has("Nueva") && deAna.has("Papelera"), `cambiaron las carpetas de Ana: ${[...deAna.keys()]}`);
        assert.equal(s.almacen.mensaje(id).leido, false, "se marcó como leído");

        // Con la cuenta buena, lo de siempre.
        const bien = await s.pedir("POST", "/api/v1/correo/acciones/correos", { cuerpo: { cuenta: ANA } });
        assert.equal(bien.estado, 200, bien.texto);
        assert.deepEqual(bien.json.correos.map(c => c.asunto).sort(), ["Ana 1", "Ana 2"]);
    } finally {
        await s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2. Una escritura que no hizo nada                                                                                    */
/* ------------------------------------------------------------------------------------------------------------------ */

test("mover a una carpeta que no existe no es un 200: es un error con el detalle de cada correo", async () => {
    const s = await montar();
    try {
        const ids = [s.idDe("Ana 1"), s.idDe("Ana 2")];
        const r = await s.pedir("POST", "/api/v1/correo/acciones/mover", { cuerpo: { ids, destino: "No existe" }, idempotencia: "mover-1" });
        assert.equal(r.estado, 422, `contestó ${r.estado}: ${r.texto}`);
        assert.equal(r.json?.error?.codigo, "no_se_hizo", r.texto);
        assert.match(r.json.error.mensaje, /No existe/, "el mensaje dice por qué");
        assert.deepEqual(r.json.error.detalle?.hechos, [], r.texto);
        assert.deepEqual(r.json.error.detalle.errores.map(e => e.id), ids, "el detalle va por correo");
        for (const e of r.json.error.detalle.errores) assert.match(e.error, /No existe la carpeta/, JSON.stringify(e));

        // No se hizo nada, así que la clave no se queda con el error: el reintento lo vuelve a intentar de verdad.
        const otra = await s.pedir("POST", "/api/v1/correo/acciones/mover", { cuerpo: { ids, destino: "Papelera" }, idempotencia: "mover-1" });
        assert.equal(otra.estado, 200, otra.texto);
        assert.deepEqual(otra.json.hechos, ids, otra.texto);
    } finally {
        await s.cerrar();
    }
});

test("mover, archivar, borrar y etiquetar: ningún correo encontrado es un 404 con el detalle; una parte, 200 con lo que no", async () => {
    const s = await montar();
    try {
        const falsos = ["c_aaaaaaaaaaaa", "c_bbbbbbbbbbbb"];
        for (const [accion, argumentos] of [
            ["mover", { destino: "Papelera" }], ["mover", { destino: "papelera" }], ["mover", { destino: "archivo" }],
            ["etiquetar", { carpeta: "Papelera" }], ["marcar", { leido: true }], ["marcar", { destacado: true }]
        ]) {
            const r = await s.pedir("POST", `/api/v1/correo/acciones/${accion}`, { cuerpo: { ids: falsos, ...argumentos } });
            assert.equal(r.estado, 404, `«${accion}» sin ningún correo contestó ${r.estado}: ${r.texto}`);
            assert.equal(r.json?.error?.codigo, "no_esta", r.texto);
            assert.deepEqual(r.json.error.detalle?.errores?.map(e => e.id), falsos, r.texto);
            assert.deepEqual(r.json.error.detalle.errores.map(e => e.codigo), ["no_esta", "no_esta"], r.texto);
        }

        // Una parte sí: 200, con lo hecho y lo que no (también en `marcar`, que antes tiraba la petición entera por uno que faltara).
        const bueno = s.idDe("Ana 1");
        const marcado = await s.pedir("POST", "/api/v1/correo/acciones/marcar", { cuerpo: { ids: [bueno, falsos[0]], destacado: true } });
        assert.equal(marcado.estado, 200, marcado.texto);
        assert.deepEqual(marcado.json.hechos, [bueno]);
        assert.deepEqual(marcado.json.errores.map(e => e.id), [falsos[0]]);
        assert.equal(s.almacen.mensaje(bueno).destacado, true);

        const movido = await s.pedir("POST", "/api/v1/correo/acciones/mover", { cuerpo: { ids: [bueno, falsos[0]], destino: "papelera" } });
        assert.equal(movido.estado, 200, movido.texto);
        assert.deepEqual(movido.json.hechos, [bueno]);
        assert.deepEqual(movido.json.errores.map(e => e.id), [falsos[0]]);
    } finally {
        await s.cerrar();
    }
});

test("lo que se queda en la cola no es un fallo: `pendientes` sin `hechos` sigue siendo 200", async () => {
    const s = await montar();
    try {
        const id = s.idDe("Bea 1");
        // El IMAP se cae: la escritura se apunta para después.
        await s.imap.cerrar();
        const r = await s.pedir("POST", "/api/v1/correo/acciones/marcar", { cuerpo: { ids: [id], leido: true } });
        assert.equal(r.estado, 200, r.texto);
        assert.deepEqual(r.json.hechos, []);
        assert.deepEqual(r.json.pendientes, [id], r.texto);
    } finally {
        await s.cerrar().catch(() => {});
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 3. probar: el SMTP de verdad                                                                                         */
/* ------------------------------------------------------------------------------------------------------------------ */

test("probar una cuenta dice smtp.ok: false si el SMTP no deja entrar o no contesta", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-probar-"));
    const secretos = join(carpeta, "secretos");
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({ cuentas: [{ usuario: ANA, contrasena: "clave-de-juguete", carpetas: { INBOX: { mensajes: [] } } }] });
    // El SMTP no conoce esa contraseña: no deja entrar.
    const smtp = await levantarSmtpJuguete({ usuarios: { [`${ANA}:otra-clave`]: true } });
    try {
        const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: secretos }, log: () => {} });
        const cuentas = crearCuentasApi({ almacen, conectores, secretos, publica: "https://atenea.ejemplo.com", log: () => {} });
        const { cuenta } = cuentas.alta({
            correo: ANA, tipo: "imap", contrasena: "clave-de-juguete",
            servidores: {
                imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false },
                smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
            }
        });
        const mal = await cuentas.probar(cuenta.id);
        assert.equal(mal.imap.ok, true, JSON.stringify(mal));
        assert.equal(mal.smtp.ok, false, `el SMTP no deja entrar y la prueba dice que sí: ${JSON.stringify(mal)}`);
        assert.match(String(mal.smtp.error), /auten|AUTH|535/i, JSON.stringify(mal));
        assert.equal(mal.ok, false);

        // Un SMTP que no está (el puerto cerrado) tampoco es un sí.
        const puerto = smtp.puerto;
        await smtp.cerrar();
        const caido = await cuentas.probar(cuenta.id);
        assert.equal(caido.smtp.ok, false, `con el SMTP apagado (${puerto}) la prueba dice que sí: ${JSON.stringify(caido)}`);
        assert.equal(caido.ok, false);
    } finally {
        almacen.cerrar();
        await imap.cerrar();
        await smtp.cerrar().catch(() => {});
        rmSync(carpeta, { recursive: true, force: true });
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 4. Una cuenta dada de alta por la API, con su reloj y su IDLE                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

test("una cuenta dada de alta por la API se sincroniza y se vigila (IDLE) sin reiniciar, y la baja la suelta", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-alta-viva-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: ANA, contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [{ fuente: mensaje({ asunto: "Ya estaba", id: "ya-estaba" }), flags: [] }] }, Enviados: { mensajes: [] } }
        }]
    });
    const secretos = join(carpeta, "secretos");
    mkdirSync(secretos, { recursive: true, mode: 0o700 });
    const config = {
        ...configuracion({}),
        datos: carpeta, cuentas: "", base: join(carpeta, "correo.db"), secretos, clavePuerta: join(secretos, "clave-puerta"),
        host: "127.0.0.1", puerto: 0, soloLectura: false, ventanaDias: 4000,
        // El reloj de IMAP, corto: lo que llegue después tiene que llegar por él sin reiniciar nada.
        cadaMs: 300, cadaGmailMs: 1e9, conIdle: true
    };
    const servicio = await crearServicio({ config, log: () => {}, arrancarSincronizacion: true });
    try {
        await servicio.arrancar();
        assert.equal(servicio.almacen.cuentas().length, 0);
        const { cuenta } = servicio.cuentas.alta({
            correo: ANA, tipo: "imap", contrasena: "clave-de-juguete",
            servidores: { imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false }, smtp: { host: "127.0.0.1", puerto: 1, tls: false } }
        });
        const asuntos = () => servicio.almacen.listar({ cuenta: cuenta.id, n: 50 }).map(f => f.asunto);

        // La pasada del alta: lo que ya había llega sin pedir `al_dia`.
        assert.ok(await hasta(() => asuntos().includes("Ya estaba")), `no se sincronizó al darla de alta: ${JSON.stringify(asuntos())}`);
        // Su IDLE: una sesión de la cuenta nueva vigilando Recibidos.
        const enIdle = () => [...imap.estado.sesiones].some(x => x.idle === true);
        assert.ok(await hasta(enIdle), "la cuenta nueva no se vigila con IDLE");
        // Y su reloj: lo que llega después entra solo, sin `al_dia`.
        imap.nuevo({ cuenta: ANA, carpeta: "INBOX", fuente: mensaje({ asunto: "Llega después", id: "llega-despues" }) });
        assert.ok(await hasta(() => asuntos().includes("Llega después")), `el reloj de la cuenta nueva no trajo lo nuevo: ${JSON.stringify(asuntos())}`);

        // La baja suelta el IDLE y para el reloj: nadie se queda vigilando ni preguntando por una cuenta que ya no está.
        servicio.cuentas.baja(cuenta.id);
        assert.ok(await hasta(() => imap.estado.sesiones.size === 0), "la cuenta dada de baja sigue con sesiones abiertas");
        const comandos = imap.estado.comandos.length;
        await esperar(1_000);
        assert.equal(imap.estado.sesiones.size, 0, "la cuenta dada de baja se sigue vigilando");
        assert.equal(imap.estado.comandos.length, comandos, "el reloj de la cuenta dada de baja sigue preguntando al proveedor");
    } finally {
        await servicio.parar();
        await imap.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});
