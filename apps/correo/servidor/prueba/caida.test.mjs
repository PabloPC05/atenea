// La caída de verdad: un proceso aparte manda un correo, el proveedor dice `250`, y el padre lo mata con `kill -9` en ese mismo
// punto (antes de que se apunte el envío y antes de la copia en Enviados). Al volver, el correo **no se vuelve a mandar**.
//
// Es el fallo 2.1 de la comprobación del PR #2: el rescate de los envíos que se quedaron en «enviando» los daba por dudosos, no
// encontraba la copia en Enviados (en IMAP la escribe el propio servidor después del `250`) y los mandaba otra vez.
//
// Nada real: juguetes en 127.0.0.1 y una carpeta temporal.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
const esperar = ms => new Promise(r => setTimeout(r, ms));

const CUENTA = {
    id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: "ana@ejemplo.com" }],
    config: { copia: true, smtp: { exigirTls: false } }
};

test("2.1: con un kill -9 justo después del 250, el correo no se entrega dos veces", { timeout: 60_000 }, async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-caida-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true } });
    let hijo = null;
    try {
        // La cuenta y sus carpetas, en la base que van a compartir el hijo y el padre.
        let almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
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
        almacen.cerrar();

        // El hijo manda y se queda colgado en cuanto el SMTP dice `250`.
        hijo = spawn(process.execPath, [join(aqui, "hijos", "envio-que-muere.mjs"), carpeta, CUENTA.id, "luis@ejemplo.com"], {
            stdio: ["ignore", "pipe", "pipe"]
        });
        let salida = "";
        let errores = "";
        hijo.stdout.on("data", trozo => { salida += trozo.toString("utf8"); });
        hijo.stderr.on("data", trozo => { errores += trozo.toString("utf8"); });
        for (let i = 0; i < 600 && !salida.includes("aceptado"); i += 1) {
            if (hijo.exitCode !== null) break;
            await esperar(20);
        }
        assert.match(salida, /aceptado/, `el hijo no llegó a mandar el correo: ${errores}`);
        assert.equal(smtp.recibidos.length, 1, `el SMTP no tiene el correo: ${JSON.stringify(smtp.recibidos.length)}`);
        // El `kill -9`, sin darle tiempo a nada más.
        hijo.kill("SIGKILL");
        await new Promise(resolver => hijo.once("exit", resolver));
        hijo = null;

        // Lo que quedó: en «enviando», con el proveedor habiendo aceptado y sin copia en Enviados.
        almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
        try {
            const antes = almacen.enviosDe({}).map(e => ({ estado: e.estado, aceptado: e.aceptado }));
            assert.equal(antes.length, 1, `el hijo no dejó su envío apuntado: ${JSON.stringify(antes)}`);
            assert.equal(antes[0].aceptado, true, `el proveedor aceptó y no se apuntó: ${JSON.stringify(antes)}`);
            assert.equal((imap.estado.cuentas[0].carpetas.get("Enviados")?.mensajes ?? []).length, 0, "la copia en Enviados no tenía que estar");

            // Al volver el reloj: se da por enviado y **no se manda**. El margen del rescate se acorta para no esperar el minuto
            // que se espera de verdad: lo que se prueba es qué hace con la fila, no cuánto tarda en mirarla.
            const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
            const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0, latidoMs: 50, margenAtascoMs: 100 });
            await esperar(150);
            for (let vuelta = 0; vuelta < 4; vuelta += 1) await motor.procesarEnvios();

            assert.equal(smtp.recibidos.length, 1, `el correo se entregó ${smtp.recibidos.length} veces después del kill -9`);
            const envio = almacen.enviosDe({})[0];
            assert.equal(envio.estado, "enviado", `quedó en ${envio.estado} en vez de enviado`);
            // Y la copia que faltaba en Enviados se completa (no se manda nada: se escribe la copia).
            const enviados = imap.estado.cuentas[0].carpetas.get("Enviados")?.mensajes ?? [];
            assert.equal(enviados.length, 1, "no se completó la copia en Enviados del envío que sí salió");
        } finally {
            almacen.cerrar();
        }
    } finally {
        if (hijo) hijo.kill("SIGKILL");
        await imap.cerrar();
        await smtp.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});
