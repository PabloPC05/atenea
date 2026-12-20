// Regresión de sincronización IMAP al perder y recuperar la conexión, contra el juguete local.
//
// `idle.test.mjs` ya cubre que la vigilancia (IDLE) reconecta sola, que lo llegado durante la caída se ve, que los avisos no se
// repiten y que los reintentos esperan de forma creciente. Aquí se cubren los huecos que faltaban para el objetivo del roadmap:
//
//   · la escritura encolada durante la caída (marcar como leído) no toca la copia hasta que el proveedor la acepta, y el
//     reintento de la cola la aplica al volver sin duplicar ni avisar dos veces;
//   · lo leído en la copia y lo marcado en el servidor durante la caída sobreviven a la reconexión y a un reinicio del
//     sincronizador (cerrar y reabrir la base);
//   · ni al reconectar ni al arrancar de nuevo se duplican filas ni se vuelve a anunciar lo que ya estaba.
//
// Nada real: juguetes en 127.0.0.1 y una carpeta temporal.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));

/** Espera a que `condicion()` sea verdad (hasta `ms`); devuelve si lo fue. */
async function hasta(condicion, ms = 5_000) {
    const limite = Date.now() + ms;
    while (Date.now() < limite) {
        if (condicion()) return true;
        await esperar(15);
    }
    return Boolean(condicion());
}

const USUARIO = "ana@ejemplo.com";
const CUENTA = {
    id: "aaaa111122", correo: USUARIO, tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: USUARIO }], config: { copia: true }
};

const mensaje = ({ n, asunto = `Correo ${n}` } = {}) =>
    `From: Luis <luis@ejemplo.com>\r\nTo: Ana <${USUARIO}>\r\nSubject: ${asunto}\r\nDate: Mon, 02 Nov 2026 10:00:00 +0100\r\nMessage-ID: <reconexion-${n}@ejemplo.com>\r\n` +
    "Content-Type: text/plain; charset=utf-8\r\n\r\nHola.\r\n";

/**
 * Un buzón de juguete, su copia local y el sincronizador con IDLE ya en marcha. La red se puede cortar con `estadoRed.caida`:
 * mientras esté caída, `conectores.imap` falla como una conexión rechazada y apunta cada intento.
 */
async function montar({ inicial = 3 } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-reconexion-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: USUARIO, contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: Array.from({ length: inicial }, (_, i) => ({ fuente: mensaje({ n: i + 1 }), flags: [] })) } }
        }]
    });
    let almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta({
        ...CUENTA,
        config: { imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: USUARIO, clave: { valor: "clave-de-juguete" } } }
    });
    almacen.guardarCarpeta(CUENTA.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });

    const estadoRed = { caida: false, intentos: [] };
    const real = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const conectores = {
        ...real,
        imap: async cuenta => {
            if (estadoRed.caida) {
                estadoRed.intentos.push(Date.now());
                const error = new Error("ECONNREFUSED (de juguete)");
                error.code = "ECONNREFUSED";
                error.temporal = true;
                throw error;
            }
            return real.imap(cuenta);
        }
    };

    const crear = () => {
        const sincro = crearSincronizador({
            almacen, conectores, log: () => {}, ventanaDias: 3650, maxInicial: 100,
            cadaMs: 1e9, cadaGmailMs: 1e9, conIdle: true, agruparMs: 30,
            reintentoBaseMs: 50, reintentoMaxMs: 250, azar: () => 0.5
        });
        const motor = crearMotor({ almacen, conectores, sincronizador: sincro, log: () => {} });
        sincro.ponerMotor(motor);
        return { sincro, motor };
    };
    let { sincro, motor } = crear();
    await sincro.arrancar();

    const enIdle = () => [...imap.estado.sesiones].filter(s => s.idle === true).length;
    assert.ok(await hasta(() => almacen.listar({ n: 50 }).length === inicial), "la primera pasada no trajo lo que había");
    assert.ok(await hasta(() => enIdle() === 1), "la vigilancia no llegó a entrar en IDLE");
    // Deja que la pasada que pide el IDLE al entrar termine, para mirar solo lo que pase desde ahora.
    await esperar(200);

    const fila = uid => almacen.porRutaUid(CUENTA.id, "INBOX", uid);
    const flagsDe = uid => imap.estado.cuentas[0].carpetas.get("INBOX").mensajes.find(m => m.uid === uid)?.flags ?? [];
    const desde = Math.max(0, ...almacen.eventos({ limite: 1000 }).map(e => e.id));
    const eventos = tipo => almacen.eventos({ desde, limite: 200 }).filter(e => tipo ? e.tipo === tipo : true);
    const nuevoDelEvento = () => eventos("correo_nuevo").flatMap(e => e.datos.ids);
    const mensajesUnicos = () => {
        const filas = almacen.listar({ n: 100 });
        assert.equal(new Set(filas.map(f => f.id)).size, filas.length, "hay filas con el mismo id interno");
        assert.equal(new Set(filas.map(f => f.id_c)).size, filas.length, "hay filas con el mismo c_");
        return filas;
    };

    return {
        carpeta, imap, estadoRed, conectores,
        get almacen() { return almacen; },
        get sincro() { return sincro; },
        get motor() { return motor; },
        enIdle, fila, flagsDe, eventos, nuevoDelEvento, mensajesUnicos,
        async detener() {
            await sincro.parar({ esperaMs: 1_500 });
            almacen.cerrar();
        },
        async reabrir() {
            almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
            ({ sincro, motor } = crear());
            await sincro.arrancar();
        },
        async cerrar() {
            await sincro.parar({ esperaMs: 1_500 });
            almacen.cerrar();
            await imap.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("caída y vuelta: reintenta, conserva la lectura, aplica lo encolado y no duplica", { timeout: 60_000 }, async () => {
    const s = await montar({ inicial: 3 });
    try {
        const id1 = s.fila(1).id_c;
        const id3 = s.fila(3).id_c;
        assert.equal(s.fila(1).leido, false);
        assert.equal(s.fila(3).leido, false);

        // Lo marcado desde la copia estando conectado va al proveedor y a la copia.
        const marcado = await s.motor.llamar("marcar", { ids: [id1], leido: true });
        assert.deepEqual(marcado.hechos, [id1]);
        assert.equal(s.fila(1).leido, true);
        assert.ok(s.flagsDe(1).includes("\\Seen"), "el proveedor no recibió el leído");

        // Se cae la red y el sincronizador reintenta solo, sin martillear.
        s.estadoRed.caida = true;
        assert.ok(s.imap.soltarSesiones() >= 1, "no había sesión en IDLE que soltar");
        assert.ok(await hasta(() => s.estadoRed.intentos.length >= 3, 3_000), "la vigilancia no reintentó tras la caída");
        assert.ok(s.estadoRed.intentos.length <= 12, `reintentó ${s.estadoRed.intentos.length} veces en la caída`);
        assert.equal(s.sincro.salud()[CUENTA.id].vigilancia, "reconectando");

        // Mientras no hay red: llega un correo, otro cliente marca el 2 como leído y aquí se pide marcar el 3.
        s.imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n: 4, asunto: "Llegó sin conexión" }), flags: [] });
        assert.equal(s.imap.ponerFlags({ cuenta: USUARIO, carpeta: "INBOX", uid: 2, flags: ["\\Seen"] }), true);
        const encolado = await s.motor.llamar("marcar", { ids: [id3], leido: true });
        assert.deepEqual(encolado.hechos, []);
        assert.equal(encolado.pendientes?.length, 1, `la marca no quedó encolada: ${JSON.stringify(encolado)}`);
        assert.equal(s.fila(3).leido, false, "la copia no puede decir leído antes de que el proveedor lo acepte");
        assert.equal(s.almacen.colaPendiente(), 1);

        // Vuelve la red: la vigilancia reconecta sin que nadie fuerce una pasada y trae lo pendiente.
        s.estadoRed.caida = false;
        assert.ok(await hasta(() => s.enIdle() === 1, 5_000), "no volvió a entrar en IDLE al volver la red");
        assert.ok(await hasta(() => Boolean(s.fila(4)) && s.fila(2).leido === true, 5_000), "no recuperó el correo ni el leído de la caída");
        assert.equal(s.fila(1).leido, true, "se perdió el leído de antes de la caída");
        assert.equal(s.fila(4).leido, false);
        assert.equal(s.mensajesUnicos().length, 4, "hay correos duplicados tras reconectar");

        // La cola de escritura se reintenta al volver y deja la copia y el proveedor de acuerdo.
        const cola = await s.motor.procesarCola();
        assert.equal(cola.hechas, 1, `la cola no aplicó la marca: ${JSON.stringify(cola)}`);
        assert.equal(s.almacen.colaPendiente(), 0);
        assert.equal(s.fila(3).leido, true);
        assert.ok(s.flagsDe(3).includes("\\Seen"), "el reintento de la cola no llegó al proveedor");

        // El correo que llegó con la red caída se anuncia una vez; lo demás no se vuelve a anunciar.
        await esperar(300);
        assert.deepEqual(s.nuevoDelEvento(), [s.fila(4).id_c], "se avisó de correo nuevo de más o dos veces");
    } finally {
        await s.cerrar();
    }
});

test("reinicio: persiste la copia y el estado de lectura, y al arrancar no duplica ni reanuncia", { timeout: 60_000 }, async () => {
    const s = await montar({ inicial: 2 });
    try {
        const id1 = s.fila(1).id_c;
        const marcado = await s.motor.llamar("marcar", { ids: [id1], leido: true });
        assert.deepEqual(marcado.hechos, [id1]);
        assert.equal(s.fila(1).leido, true);

        // Se para el servicio (cierra el sincronizador y la base). Con el servicio parado llega el 3 y otro cliente marca el 2.
        await s.detener();
        s.imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n: 3, asunto: "Llegó con el servicio parado" }), flags: [] });
        assert.equal(s.imap.ponerFlags({ cuenta: USUARIO, carpeta: "INBOX", uid: 2, flags: ["\\Seen"] }), true);

        // Al reabrir la base sigue la copia intacta, con su estado de lectura y sin duplicados.
        await s.reabrir();
        const copiaReabierta = s.mensajesUnicos();
        assert.ok(copiaReabierta.length >= 2, "la copia no sobrevivió al reinicio");
        assert.equal(s.fila(1).leido, true, "el leído no sobrevivió al reinicio");
        assert.equal(s.almacen.colaPendiente(), 0);

        // El sincronizador nuevo retoma desde el UID guardado: trae el 3, aplica el leído del 2 y no duplica ni reanuncia lo viejo.
        assert.ok(await hasta(() => Boolean(s.fila(3)) && s.fila(2).leido === true, 5_000), "tras reiniciar no recuperó lo que faltaba");
        assert.ok(await hasta(() => s.enIdle() === 1, 5_000), "tras reiniciar no volvió a vigilar en IDLE");
        await esperar(350);
        assert.equal(s.mensajesUnicos().length, 3, "tras reiniciar hay correos duplicados");
        assert.equal(s.fila(1).leido, true);
        assert.equal(s.fila(3).leido, false);
        assert.deepEqual(s.nuevoDelEvento(), [s.fila(3).id_c], "al arrancar se reanunció correo que ya estaba o se duplicó el aviso");
    } finally {
        await s.cerrar();
    }
});
