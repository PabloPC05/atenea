// Los envíos con retención y la comprobación con el proveedor (decisiones del encargo):
//
//   · un envío se **retiene unos segundos** (configurable) y hasta entonces se puede **deshacer**;
//   · pasado el plazo, sale solo (el reloj de los envíos), una sola vez;
//   · un envío **dudoso** (el proveedor pudo aceptarlo y la respuesta se perdió) **no se reenvía nunca solo**: se busca en
//     Enviados por su `Message-ID` y, si no aparece, espera a que su dueño decida (comprobación del PR #2, punto 3);
//   · y todo lo que sale lleva la Cco como toca: a Gmail con `Bcc:` (es él quien reparte) y al SMTP sin ella (pero la copia en
//     Enviados la conserva).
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

/** Un almacén con su cuenta, sus carpetas y un juguete de IMAP y otro de SMTP ya levantados. */
async function montar({ retencionMs = 0 } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-envios-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true } });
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
        almacen, motor, imap, smtp,
        cerrar: async () => {
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("un envío se retiene, se puede deshacer y no llega a salir", async () => {
    const s = await montar({ retencionMs: 60_000 });
    try {
        const r = await s.motor.llamar("enviar", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Con retención", texto: "Esto se puede parar." });
        assert.equal(r.estado, "retenido", JSON.stringify(r));
        assert.match(r.id, /^c_[0-9a-hjkmnp-tv-z]{12}$/, "el id es el c_ del contrato");
        assert.ok(r.envio, "tiene que dar el id del envío para poder deshacerlo");
        assert.ok(r.retiene_hasta, "dice hasta cuándo se puede deshacer");
        assert.match(r.aviso, /deshacer/);
        assert.equal(s.smtp.recibidos.length, 0, "no puede haber salido todavía");
        assert.equal(s.almacen.envio(r.envio).estado, "retenido");

        // Deshacerlo: sale de la cola de los que se mandan y no se manda.
        const deshecho = await s.motor.llamar("deshacer_envio", { id: r.envio });
        assert.equal(deshecho.deshecho, true);
        assert.equal(deshecho.id, r.id);
        assert.equal(s.almacen.envio(r.envio).estado, "deshecho");
        // El mensaje compuesto ya no está en el disco.
        assert.equal(s.almacen.leerMimeEnvio(r.envio), null, "el mensaje retenido tenía que borrarse al deshacer");

        // Y el reloj de los envíos no lo manda (aunque le toque por hora).
        s.almacen.guardarEnvio({ ...s.almacen.envio(r.envio), retiene_hasta: 0 });
        const reloj = await s.motor.procesarEnvios();
        assert.equal(reloj.mandados, 0);
        assert.equal(s.smtp.recibidos.length, 0, "un envío deshecho no puede salir");

        // Deshacer dos veces, o uno que ya salió, se dice (409).
        await assert.rejects(
            () => s.motor.llamar("deshacer_envio", { id: r.envio }),
            e => e.http === 409 && e.codigoTexto === "no_se_puede_deshacer"
        );
    } finally {
        await s.cerrar();
    }
});

test("cuando pasa el plazo, el envío retenido sale solo y una sola vez", async () => {
    const s = await montar({ retencionMs: 60_000 });
    try {
        const r = await s.motor.llamar("enviar", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Sale en un rato", texto: "Ya." });
        assert.equal(r.estado, "retenido");
        // Se adelanta el plazo (en el servicio lo hace el reloj con el tiempo real).
        s.almacen.guardarEnvio({ ...s.almacen.envio(r.envio), retiene_hasta: 0 });
        const reloj = await s.motor.procesarEnvios();
        assert.equal(reloj.mandados, 1, "no salió al cumplirse el plazo");
        assert.equal(s.almacen.envio(r.envio).estado, "enviado");
        assert.equal(s.smtp.recibidos.length, 1, "tiene que salir una sola vez");
        assert.equal(s.almacen.leerMimeEnvio(r.envio), null, "el fichero del envío se limpia al salir");

        // Una vuelta más no manda nada.
        const otra = await s.motor.procesarEnvios();
        assert.equal(otra.mandados, 0);
        assert.equal(s.smtp.recibidos.length, 1);

        // Y `envios` cuenta el estado.
        const lista = await s.motor.llamar("envios", {});
        assert.equal(lista.length, 1);
        assert.equal(lista[0].estado, "enviado");
        assert.equal(lista[0].id, r.id);
    } finally {
        await s.cerrar();
    }
});

test("sin retención sale en el acto, y el resultado es el de siempre más el c_ del contrato", async () => {
    const s = await montar({ retencionMs: 0 });
    try {
        const r = await s.motor.llamar("enviar", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Ya", texto: "Sin espera." });
        assert.equal(r.estado, "enviado", JSON.stringify(r));
        assert.match(r.id, /^c_[0-9a-hjkmnp-tv-z]{12}$/);
        assert.equal(r.de, "ana@ejemplo.com");
        assert.equal(s.smtp.recibidos.length, 1);
        // Un `retener_segundos` a mano manda sobre la configuración.
        const conEspera = await s.motor.llamar("enviar", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Espera", texto: "Un rato.", retener_segundos: 30 });
        assert.equal(conEspera.estado, "retenido");
        assert.equal(s.smtp.recibidos.length, 1, "el retenido no sale todavía");
        // Y 0 lo manda ya, aunque la configuración diga otra cosa.
        const sinEspera = await s.motor.llamar("enviar", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Ya", texto: "Ahora.", retener_segundos: 0 });
        assert.equal(sinEspera.estado, "enviado");
    } finally {
        await s.cerrar();
    }
});

test("la Cco al SMTP no sale a la red, y la copia en Enviados la conserva", async () => {
    const s = await montar();
    try {
        const r = await s.motor.llamar("enviar", {
            cuenta: CUENTA.id, para: ["luis@ejemplo.com"], cco: ["oculto@ejemplo.com"], asunto: "Con copia oculta",
            texto: "Mira esto."
        });
        assert.equal(r.estado, "enviado", JSON.stringify(r));
        const recibido = s.smtp.recibidos[0];
        assert.equal(recibido.para.includes("oculto@ejemplo.com"), true, "el sobre lleva al destinatario oculto (si no, no le llega)");
        const fuente = recibido.fuente.toString("utf8");
        assert.equal(/^bcc:/im.test(fuente), false, "la cabecera Bcc no puede salir a la red");
        // La copia de Enviados (lo que se queda en el buzón) sí la lleva.
        await esperar(50);
        const enElBuzon = s.imap.estado.cuentas[0].carpetas.get("Enviados")?.mensajes ?? [];
        assert.equal(enElBuzon.length, 1, "no se guardó la copia en Enviados");
        assert.match(enElBuzon[0].fuente.toString("utf8"), /^Bcc: .*oculto@ejemplo\.com/im, "la copia tiene que conservar la Cco");
    } finally {
        await s.cerrar();
    }
});

test("un rechazo parcial de destinatarios no pierde la copia en Enviados ni miente", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-envios-parcial-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] } }
        }]
    });
    // El SMTP de juguete rechaza a uno de los dos destinatarios (`550`) y acepta al otro.
    const smtp = await levantarSmtpJuguete({
        usuarios: { "ana@ejemplo.com:clave-de-juguete": true },
        rechazarDestinatarios: ["malo@ejemplo.com"]
    });
    try {
        almacen.guardarCuenta({
            ...CUENTA,
            config: {
                copia: true,
                imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@ejemplo.com", clave: { valor: "clave-de-juguete" } },
                smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
            }
        });
        almacen.guardarCarpeta(CUENTA.id, { ruta: "Enviados", nombre: "Enviados", uso: "enviados" });
        const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
        const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0 });
        const r = await motor.llamar("enviar", { cuenta: CUENTA.id, para: ["bueno@ejemplo.com", "malo@ejemplo.com"], asunto: "Uno no llega", texto: "Cuerpo." });
        assert.equal(r.estado, "enviado", JSON.stringify(r));
        assert.deepEqual(r.rechazados, ["malo@ejemplo.com"], "tiene que decir quién no lo recibió");
        const enElBuzon = imap.estado.cuentas[0].carpetas.get("Enviados")?.mensajes ?? [];
        assert.equal(enElBuzon.length, 1, "con un rechazo parcial, la copia en Enviados no se puede perder");
    } finally {
        almacen.cerrar();
        await imap.cerrar();
        await smtp.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("un envío dudoso se comprueba en Enviados: si está, se da por enviado; si no, espera a su dueño", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-envios-dudoso-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    try {
        almacen.guardarCuenta({ ...CUENTA, config: { ...CUENTA.config, copia: true } });
        almacen.guardarCarpeta(CUENTA.id, { ruta: "Enviados", nombre: "Enviados", uso: "enviados" });
        // Los dos casos, con un IMAP de juguete que contesta a la búsqueda por `Message-ID`.
        const casos = [
            { nombre: "está en Enviados", esta: true, esperado: "enviado", entregas: 1 },
            // No está: no salió, pero **no se manda solo**. La fila se queda dudosa esperando a su dueño (`reenviar_envio` o
            // `descartar_envio`). Las entregas son el intento que falló, no un reenvío.
            { nombre: "no está", esta: false, esperado: "dudoso", entregas: 1 }
        ];
        for (const caso of casos) {
            let entregas = 0;
            const imap = {
                async abrir() {},
                async buscar() { return caso.esta ? [1] : []; },
                async anadir() { return 1; },
                async cerrar() {}
            };
            const smtp = {
                async conectar() {},
                async enviar() {
                    entregas += 1;
                    // El proveedor acepta el mensaje y la respuesta se pierde (un corte después de aceptar).
                    const e = new Error("se cortó la conexión después de aceptar");
                    e.temporal = true;
                    e.code = "ECONNRESET";
                    throw e;
                },
                async cerrar() {}
            };
            const conectores = { imap: async () => imap, gmail: () => { throw new Error("no"); }, smtp: async () => smtp, olvidar: () => {} };
            const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0, esperaMiradasMs: 0, miradas: 1 });
            const r = await motor.llamar("enviar", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: `Dudoso: ${caso.nombre}`, texto: "Cuerpo." });
            if (caso.esta) {
                assert.equal(r.estado, "enviado", `${caso.nombre}: ${JSON.stringify(r)}`);
                assert.equal(r.comprobado, true, "tiene que decir que se comprobó con el proveedor");
            } else {
                // No estaba: no salió, pero **no se reenvía**. Se queda dudoso y esperando a que su dueño decida, sin volver a
                // intentarlo (comprobación del PR #2, punto 3: un envío que pudo llegar al proveedor no se reenvía solo).
                assert.equal(r.estado, "dudoso", `${caso.nombre}: ${JSON.stringify(r)}`);
                assert.equal(almacen.envio(r.envio).datos?.espera_al_dueno, true, `${caso.nombre}: no espera a su dueño`);
                await motor.procesarEnvios();
                assert.equal(entregas, 1, `${caso.nombre}: el reloj lo volvió a mandar`);
            }
            assert.equal(entregas, 1, `${caso.nombre}: los intentos de entrega no cuadran`);
            // En los dos casos, la copia de la tabla de envíos queda con su Message-ID (para poder volver a comprobarlo).
            const envio = almacen.envio(r.envio);
            assert.match(envio.message_id, /^<[^@]+@[^>]+>$/);
        }
    } finally {
        almacen.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});
