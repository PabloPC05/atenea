// Un envío de verdad que tarda **más de cinco minutos** (el fallo 2.2 de la comprobación del PR #2): con un servidor SMTP de 50 s
// por respuesta y siete destinatarios, la transacción pasa de los cinco minutos. El reloj de los envíos sigue corriendo cada 5 s,
// como en el servicio, y no puede dar por muerto un envío que está vivo.
//
// Es lento a propósito (seis minutos), así que no corre con las demás: se lanza con `ATENEA_PRUEBA_LENTA=1`.
//
//   cd servidor && ATENEA_PRUEBA_LENTA=1 node --test prueba/lento.test.mjs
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
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));
const lento = process.env.ATENEA_PRUEBA_LENTA ? false : "lento: seis minutos contra un SMTP de juguete que tarda 50 s por respuesta (ATENEA_PRUEBA_LENTA=1 para lanzarlo)";

const CUENTA = {
    id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: "ana@ejemplo.com" }],
    config: { copia: true, smtp: { exigirTls: false } }
};

test("2.2: un envío de más de cinco minutos no se duplica y termina bien", { skip: lento, timeout: 12 * 60_000 }, async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-lento-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    // 50 s por `RCPT TO` (por debajo de los 60 s que espera el cliente, que es lo que hace un servidor lento de verdad).
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true }, esperaRcptMs: 50_000 });
    try {
        const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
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
        // Los tiempos de verdad: el latido cada 15 s y un minuto de silencio para dar un envío por muerto.
        const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0 });

        const empezado = Date.now();
        const enMarcha = motor.llamar("enviar", {
            cuenta: CUENTA.id, asunto: "Lento de verdad",
            para: ["uno@ejemplo.com", "dos@ejemplo.com", "tres@ejemplo.com", "cuatro@ejemplo.com", "cinco@ejemplo.com", "seis@ejemplo.com", "siete@ejemplo.com"],
            texto: "Siete destinatarios, 50 s cada uno."
        });
        // El reloj del servicio: cada 5 s, todo el rato que dure el envío.
        const rescatados = [];
        let termino = false;
        enMarcha.then(() => { termino = true; }, () => { termino = true; });
        while (!termino) {
            await esperar(5_000);
            const r = await motor.procesarEnvios();
            if (r.rescatados) rescatados.push(r.rescatados);
        }
        const r = await enMarcha;
        const segundos = Math.round((Date.now() - empezado) / 1000);
        assert.ok(segundos > 300, `la prueba tenía que pasar de cinco minutos y tardó ${segundos} s`);
        assert.equal(smtp.recibidos.length, 1, `el envío lento salió ${smtp.recibidos.length} veces (${segundos} s)`);
        assert.equal(r.estado, "enviado", JSON.stringify(r));
        assert.equal(almacen.envio(r.envio).estado, "enviado");
        assert.deepEqual(rescatados, [], `el reloj dio por muerto un envío que estaba vivo: ${JSON.stringify(rescatados)}`);
        // Y la copia en Enviados está, con su Cco, como cualquier envío.
        assert.equal((imap.estado.cuentas[0].carpetas.get("Enviados")?.mensajes ?? []).length, 1);
        almacen.cerrar();
    } finally {
        await imap.cerrar();
        await smtp.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

// Lo que la comprobación del PR #2 midió en pequeño (3.1) y aquí se mide con los tiempos de verdad: **dos envíos en la cola** y un
// proveedor más lento que el reloj. Es lo normal: dos correos escritos seguidos. El primero tarda más de cinco minutos (siete
// destinatarios, 50 s cada uno) y el segundo espera en la misma lista de la pasada: con el reloj arrancando otra pasada encima (el
// `setInterval` del servicio, cada 5 s), antes salía dos veces.
test("3.1: dos envíos en la cola con el proveedor más lento que el reloj: cada uno sale una vez", { skip: lento, timeout: 12 * 60_000 }, async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-lento-dos-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true }, esperaRcptMs: 50_000 });
    try {
        const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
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
        const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0 });

        // Los dos envíos, retenidos y ya con el plazo cumplido: los manda el reloj, como en el servicio.
        const primero = await motor.llamar("enviar", {
            cuenta: CUENTA.id, asunto: "Lento, el primero",
            para: ["uno@ejemplo.com", "dos@ejemplo.com", "tres@ejemplo.com", "cuatro@ejemplo.com", "cinco@ejemplo.com", "seis@ejemplo.com", "siete@ejemplo.com"],
            texto: "Siete destinatarios, 50 s cada uno.", retener_segundos: 60
        });
        const segundo = await motor.llamar("enviar", {
            cuenta: CUENTA.id, asunto: "Lento, el segundo", para: ["ocho@ejemplo.com"], texto: "Detrás del lento.", retener_segundos: 60
        });
        for (const r of [primero, segundo]) almacen.guardarEnvio({ ...almacen.envio(r.envio), retiene_hasta: 0 });

        // El reloj del servicio: cada 5 s y **sin esperar** a la pasada anterior (el `setInterval` de `servidor.mjs`).
        const rescatados = [];
        let saltadas = 0;
        let parado = false;
        const empezado = Date.now();
        const reloj = (async () => {
            while (!parado) {
                await esperar(5_000);
                if (parado) break;
                motor.procesarEnvios().then(r => {
                    if (r?.saltada) saltadas += 1;
                    if (r?.rescatados) rescatados.push(r.rescatados);
                }).catch(() => {});
            }
        })();
        // Se espera a que los dos terminen (o a que se pase del tope de la prueba).
        const ids = [primero.envio, segundo.envio];
        while (Date.now() - empezado < 11 * 60_000) {
            const filas = ids.map(id => almacen.envio(id));
            if (filas.every(f => f.estado !== "retenido" && f.estado !== "enviando")) break;
            await esperar(1_000);
        }
        parado = true;
        await reloj;

        const segundos = Math.round((Date.now() - empezado) / 1000);
        const ids_recibidos = smtp.recibidos.map(r => (/^message-id:[ \t]*(<[^>]+>)/im.exec(r.fuente.toString("utf8")) ?? [])[1] ?? null);
        assert.ok(segundos > 300, `la pasada tenía que pasar de cinco minutos y tardó ${segundos} s`);
        assert.equal(smtp.recibidos.length, 2, `entregas para 2 envíos: ${smtp.recibidos.length} (${segundos} s)`);
        assert.equal(new Set(ids_recibidos).size, 2, `el mismo Message-ID se entregó más de una vez: ${JSON.stringify(ids_recibidos)}`);
        for (const id of ids) assert.equal(almacen.envio(id).estado, "enviado", `el envío ${id} quedó en ${almacen.envio(id).estado}`);
        assert.deepEqual(rescatados, [], `el reloj dio por muerto un envío que estaba vivo: ${JSON.stringify(rescatados)}`);
        // Las dos copias en Enviados.
        assert.equal((imap.estado.cuentas[0].carpetas.get("Enviados")?.mensajes ?? []).length, 2);
        assert.ok(saltadas > 0, "el reloj arrancó pasadas encima de la que estaba con el proveedor y no las saltó");
        almacen.cerrar();
    } finally {
        await imap.cerrar();
        await smtp.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});
