// Un correo sale **una sola vez**, aunque el reloj arranque dos pasadas mientras el proveedor tarda (comprobación del PR #2, 3.1,
// 3.2, 3.3 y 3.6):
//
//   · la fila del envío se **reserva** con una operación atómica antes de hablar con el proveedor: la pasada que llega tarde no
//     manda (y dos servicios sobre la misma base tampoco pueden coger el mismo);
//   · `mandarDeVerdad` vuelve a mirar la fila: lo que se deshizo, se puso dudoso o ya salió en el ínterin no se manda;
//   · y el reloj no arranca una pasada mientras la anterior sigue (`saltada`).
//
// Nada real: juguetes en 127.0.0.1 y carpetas temporales.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));

const CUENTA = {
    id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: "ana@ejemplo.com" }],
    config: { copia: true, smtp: { exigirTls: false } }
};

/** El `Message-ID` de lo que llegó al juguete de SMTP. */
const messageIdDe = recibido => (/^message-id:[ \t]*(<[^>]+>)/im.exec(recibido.fuente.toString("utf8")) ?? [])[1] ?? null;

/**
 * Un almacén con su cuenta, sus carpetas y un juguete de IMAP y otro de SMTP. `esperaFinalMs` es lo que tarda el proveedor en
 * contestar al punto final con el mensaje ya recibido: el «proveedor más lento que el reloj» de la comprobación.
 */
async function montar({ retencionMs = 60_000, esperaFinalMs = 0 } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-una-vez-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true }, esperaFinalMs });
    almacen.guardarCuenta({
        ...CUENTA,
        config: {
            ...CUENTA.config,
            imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@ejemplo.com", clave: { valor: "clave-de-juguete" } },
            smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
        }
    });
    for (const [ruta, nombre, uso] of [["INBOX", "Recibidos", "entrada"], ["Enviados", "Enviados", "enviados"], ["Borradores", "Borradores", "borradores"], ["Papelera", "Papelera", "papelera"]]) {
        almacen.guardarCarpeta(CUENTA.id, { ruta, nombre, uso });
    }
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs });
    return {
        almacen, motor, imap, smtp, conectores, carpeta,
        /** Un motor con otros conectores (para meter una trampa en el SMTP sin tocar el resto). */
        motorCon: (otros, opciones = {}) => crearMotor({ almacen, conectores: { ...conectores, ...otros }, log: () => {}, retencionMs: 0, ...opciones }),
        cerrar: async () => {
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/** Deja `n` envíos retenidos que ya toca mandar, y devuelve sus ids. */
async function enCola(s, n) {
    const ids = [];
    for (let i = 0; i < n; i += 1) {
        const r = await s.motor.llamar("enviar", {
            cuenta: CUENTA.id, para: [`luis${i}@ejemplo.com`], asunto: `En cola ${i}`, texto: `Cuerpo ${i}.`, retener_segundos: 60
        });
        assert.equal(r.estado, "retenido", JSON.stringify(r));
        s.almacen.guardarEnvio({ ...s.almacen.envio(r.envio), retiene_hasta: 0 });
        ids.push(r.envio);
    }
    return ids;
}

/** Que no haya dos entregas con el mismo `Message-ID`. */
function sinRepetidos(recibidos) {
    const ids = recibidos.map(messageIdDe);
    const unicos = new Set(ids);
    assert.equal(ids.length, unicos.size, `el mismo Message-ID se entregó más de una vez: ${JSON.stringify(ids)}`);
    return ids;
}

test("3.1: dos pasadas solapadas con dos envíos y un proveedor lento: dos entregas y ninguna repetida", { timeout: 60_000 }, async () => {
    // 250 ms por envío: más que el reloj de la prueba, que es lo que hacía que la segunda pasada se llevara el segundo envío.
    const s = await montar({ esperaFinalMs: 250 });
    try {
        await enCola(s, 2);
        const [una, otra] = await Promise.all([s.motor.procesarEnvios(), s.motor.procesarEnvios()]);
        assert.equal(s.smtp.recibidos.length, 2, `entregas para 2 envíos: ${s.smtp.recibidos.length}`);
        sinRepetidos(s.smtp.recibidos);
        // La que llega con la otra en marcha no arranca.
        const pasadas = [una, otra];
        assert.equal(pasadas.filter(p => p.saltada).length, 1, `no hay una sola pasada: ${JSON.stringify(pasadas)}`);
        for (const id of s.almacen.enviosDe({}).map(e => e.id)) assert.equal(s.almacen.envio(id).estado, "enviado");
    } finally {
        await s.cerrar();
    }
});

test("3.1: cinco envíos en cola y el proveedor lento: cinco entregas y ninguna repetida", { timeout: 90_000 }, async () => {
    const s = await montar({ esperaFinalMs: 120 });
    try {
        await enCola(s, 5);
        // Tres pasadas a la vez, como el reloj de verdad cuando el proveedor tarda más que el intervalo.
        const pasadas = await Promise.all([s.motor.procesarEnvios(), s.motor.procesarEnvios(), s.motor.procesarEnvios()]);
        assert.equal(pasadas.filter(p => p.saltada).length, 2, `tres pasadas a la vez no se pueden solapar: ${JSON.stringify(pasadas)}`);
        assert.equal(s.smtp.recibidos.length, 5, `entregas para 5 envíos: ${s.smtp.recibidos.length}`);
        sinRepetidos(s.smtp.recibidos);
        // Y las cinco, por su envío, quedan enviadas.
        const porEstado = s.almacen.enviosDe({}).reduce((m, e) => ({ ...m, [e.estado]: (m[e.estado] ?? 0) + 1 }), {});
        assert.deepEqual(porEstado, { enviado: 5 }, JSON.stringify(porEstado));
    } finally {
        await s.cerrar();
    }
});

test("3.1: el reloj no arranca una pasada mientras la anterior sigue con el proveedor", { timeout: 60_000 }, async () => {
    const s = await montar({ esperaFinalMs: 200 });
    try {
        await enCola(s, 1);
        const primera = s.motor.procesarEnvios();
        // La segunda llega con la primera en marcha (es lo que hacía el `setInterval`).
        const segunda = await s.motor.procesarEnvios();
        assert.equal(segunda.saltada, true, `la segunda pasada no debía arrancar: ${JSON.stringify(segunda)}`);
        assert.equal(segunda.mandados, 0);
        await primera;
        assert.equal(s.smtp.recibidos.length, 1, `el correo salió ${s.smtp.recibidos.length} veces`);
    } finally {
        await s.cerrar();
    }
});

test("3.2: un envío que ya está dudoso no se manda aunque estuviera en la lista de la pasada", { timeout: 60_000 }, async () => {
    const s = await montar({ esperaFinalMs: 0 });
    const [primero, segundo] = await enCola(s, 2);
    // Una trampa en el SMTP: avisa de que el primero está saliendo y, mientras, el segundo pasa a dudoso (como haría otra pasada
    // con un fallo ambiguo del proveedor). La lista de esta pasada lleva los dos; el segundo **no** se puede mandar.
    let avisado = false;
    const conTrampa = {
        smtp: async cuenta => {
            const cliente = await s.conectores.smtp(cuenta);
            const enviar = cliente.enviar.bind(cliente);
            return {
                ...cliente,
                enviar: async argumentos => {
                    if (!avisado) {
                        avisado = true;
                        s.almacen.guardarEnvio({
                            ...s.almacen.envio(segundo), estado: "dudoso", retiene_hasta: 0, miradas: 0,
                            datos: { ...s.almacen.envio(segundo).datos }
                        });
                    }
                    return enviar(argumentos);
                }
            };
        }
    };
    try {
        const motor = crearMotor({ almacen: s.almacen, conectores: { ...s.conectores, ...conTrampa }, log: () => {}, retencionMs: 0, miradas: 1, esperaMiradasMs: 0 });
        const pasada = await motor.procesarEnvios();
        assert.ok(avisado, "el primer envío no llegó a salir");
        const entregados = sinRepetidos(s.smtp.recibidos);
        assert.equal(entregados.length, 1, `un envío dudoso se mandó solo: ${JSON.stringify(entregados)}`);
        assert.equal(s.almacen.envio(primero).estado, "enviado");
        // El segundo no se manda: se queda dudoso (se mira en Enviados, y si no está, espera a su dueño).
        assert.equal(s.almacen.envio(segundo).estado, "dudoso", JSON.stringify(s.almacen.envio(segundo)));
        assert.ok(pasada.mirados >= 1);
    } finally {
        await s.cerrar();
    }
});

test("3.6: deshacer un envío en mitad de la pasada no lo manda y no lo deja fallido", { timeout: 60_000 }, async () => {
    const s = await montar({ esperaFinalMs: 0 });
    const [primero, segundo] = await enCola(s, 2);
    let deshecho = null;
    const conTrampa = {
        smtp: async cuenta => {
            const cliente = await s.conectores.smtp(cuenta);
            const enviar = cliente.enviar.bind(cliente);
            return {
                ...cliente,
                enviar: async argumentos => {
                    // El dueño deshace el segundo justo mientras sale el primero: la pasada ya lo tenía en la lista.
                    if (!deshecho) deshecho = await s.motor.llamar("deshacer_envio", { id: segundo });
                    return enviar(argumentos);
                }
            };
        }
    };
    try {
        const motor = crearMotor({ almacen: s.almacen, conectores: { ...s.conectores, ...conTrampa }, log: () => {}, retencionMs: 0 });
        await motor.procesarEnvios();
        assert.equal(deshecho?.deshecho, true, `no se pudo deshacer: ${JSON.stringify(deshecho)}`);
        assert.equal(s.smtp.recibidos.length, 1, `un envío deshecho salió: ${s.smtp.recibidos.length} entregas`);
        // La fila del deshecho **no** acaba `fallido` (que es lo que hacía la pasada con la lista vieja).
        assert.equal(s.almacen.envio(segundo).estado, "deshecho", JSON.stringify(s.almacen.envio(segundo)));
        assert.equal(s.almacen.envio(primero).estado, "enviado");
    } finally {
        await s.cerrar();
    }
});

test("3.6: deshacer cuando el reloj ya lo tiene en la mano dice que no, y el correo sale una sola vez", { timeout: 60_000 }, async () => {
    const s = await montar({ esperaFinalMs: 0 });
    const [unico] = await enCola(s, 1);
    let respuesta = null;
    const conTrampa = {
        smtp: async cuenta => {
            const cliente = await s.conectores.smtp(cuenta);
            const enviar = cliente.enviar.bind(cliente);
            return {
                ...cliente,
                enviar: async argumentos => {
                    respuesta = await s.motor.llamar("deshacer_envio", { id: unico }).then(() => "deshecho", e => e.codigoTexto ?? e.message);
                    return enviar(argumentos);
                }
            };
        }
    };
    try {
        const motor = crearMotor({ almacen: s.almacen, conectores: { ...s.conectores, ...conTrampa }, log: () => {}, retencionMs: 0 });
        await motor.procesarEnvios();
        assert.equal(respuesta, "no_se_puede_deshacer", `deshacer contestó ${JSON.stringify(respuesta)} con el correo saliendo`);
        assert.equal(s.smtp.recibidos.length, 1, "el correo no puede salir dos veces");
        assert.equal(s.almacen.envio(unico).estado, "enviado");
    } finally {
        await s.cerrar();
    }
});

test("3.4: la reserva abandonada de una Idempotency-Key atada a un envío devuelve aquel envío, no otro", { timeout: 60_000 }, async () => {
    const s = await montar();
    try {
        const clave = { clave: "clave-de-juguete-1", sujeto: "ana", ruta: "POST /enviar" };
        const t0 = Date.now();
        assert.equal(s.almacen.reservarIdempotencia({ ...clave, ahora: t0 }).estado, "nueva");
        const r = await s.motor.llamar("enviar", {
            cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Con clave", texto: "Solo una vez.", retener_segundos: 60
        });
        assert.equal(r.estado, "retenido");
        assert.equal(s.almacen.atarIdempotencia({ ...clave, envio: r.envio }), true, "no se pudo atar la clave a su envío");

        // El proceso se muere y pasan seis minutos: la reserva se da por abandonada, pero tiene su envío.
        const despues = s.almacen.reservarIdempotencia({ ...clave, ahora: t0 + 6 * 60_000 });
        assert.equal(despues.estado, "atada", `la reserva no devolvió su envío: ${JSON.stringify(despues)}`);
        assert.equal(despues.envio, r.envio);
        const respuesta = s.motor.respuestaDeEnvio(despues.envio);
        assert.equal(respuesta.envio, r.envio);
        assert.equal(respuesta.id, r.id, "la respuesta tiene que ser la del mismo correo (el mismo c_)");
        assert.equal(respuesta.estado, "retenido");
        assert.equal(s.smtp.recibidos.length, 0, "nada de esto manda nada");

        // Sin atar (lo de antes), la reserva abandonada se tiraba y el reintento hacía el efecto otra vez: 2 entregas.
        const otra = { clave: "clave-de-juguete-2", sujeto: "ana", ruta: "POST /enviar" };
        assert.equal(s.almacen.reservarIdempotencia({ ...otra, ahora: t0 }).estado, "nueva");
        assert.equal(s.almacen.reservarIdempotencia({ ...otra, ahora: t0 + 6 * 60_000 }).estado, "nueva");
    } finally {
        await s.cerrar();
    }
});

test("3.4: la misma clave con su envío ya hecho devuelve la misma respuesta, sin mandar otra vez", { timeout: 60_000 }, async () => {
    const s = await montar({ retencionMs: 0 });
    try {
        const clave = { clave: "clave-de-juguete-3", sujeto: "ana", ruta: "POST /enviar" };
        const t0 = Date.now();
        assert.equal(s.almacen.reservarIdempotencia({ ...clave, ahora: t0 }).estado, "nueva");
        const r = await s.motor.llamar("enviar", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "De verdad", texto: "Ya." });
        assert.equal(r.estado, "enviado");
        s.almacen.atarIdempotencia({ ...clave, envio: r.envio });
        s.almacen.guardarIdempotencia({ ...clave, codigo: 200, respuesta: r, creada: t0 });
        const repetida = s.almacen.reservarIdempotencia({ ...clave, ahora: t0 + 60_000 });
        assert.equal(repetida.estado, "hecha");
        assert.equal(repetida.respuesta.envio, r.envio);
        assert.equal(s.smtp.recibidos.length, 1, `se mandó ${s.smtp.recibidos.length} veces`);
    } finally {
        await s.cerrar();
    }
});
