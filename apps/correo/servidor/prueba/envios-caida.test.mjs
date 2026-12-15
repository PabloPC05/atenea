// El caso de verdad: procesos de verdad, `kill -9` de verdad y dos servicios sobre la misma base (comprobación del PR #2, 3.1 y 3.3).
//
// Cada vuelta deja `n` envíos en la cola, levanta uno o dos procesos que corren el reloj de los envíos como `servidor.mjs` con un
// proveedor lento, los mata a mitad con `kill -9` (en un momento distinto cada vuelta) y después deja que el reloj de la vuelta
// siguiente termine lo que quedó. Lo que tiene que pasar **siempre**: ningún `Message-ID` se entrega dos veces, y ningún envío se
// pierde (queda enviado, o dudoso esperando a su dueño si el proveedor pudo tenerlo).
//
// Nada real: juguetes en 127.0.0.1 y carpetas temporales.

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

/** El `Message-ID` de lo que llegó al juguete de SMTP. */
const messageIdDe = recibido => (/^message-id:[ \t]*(<[^>]+>)/im.exec(recibido.fuente.toString("utf8")) ?? [])[1] ?? null;

/** Un IMAP y un SMTP de juguete y una cuenta que los usa, todo en una carpeta temporal. */
async function montar() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-envios-caida-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    // 120 ms por mensaje: bastante más que el reloj de los hijos (10 ms), que es lo que solapaba las pasadas.
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true }, esperaFinalMs: 120 });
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
    almacen.cerrar();
    return {
        carpeta, imap, smtp,
        motorEn: (extra = {}) => {
            const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
            const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
            return { almacen, motor: crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0, ...extra }) };
        },
        cerrar: async () => {
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/** Un proceso que corre el reloj de los envíos sobre la misma base; se mata con `kill -9`. */
async function lanzarReloj(carpeta) {
    const hijo = spawn(process.execPath, [join(aqui, "hijos", "reloj-de-envios.mjs"), carpeta, "10"], { stdio: ["ignore", "pipe", "pipe"] });
    let salida = "";
    let errores = "";
    hijo.stdout.on("data", trozo => { salida += trozo.toString("utf8"); });
    hijo.stderr.on("data", trozo => { errores += trozo.toString("utf8"); });
    for (let i = 0; i < 500 && !salida.includes("listo"); i += 1) {
        if (hijo.exitCode !== null) break;
        await esperar(10);
    }
    assert.match(salida, /listo/, `el hijo no arrancó: ${errores}`);
    return hijo;
}

/** Una vuelta: `n` envíos en la cola, `procesos` relojes, un `kill -9` a los `corteMs`, y el reloj de después hasta acabar. */
async function vuelta({ n, procesos, corteMs }) {
    const s = await montar();
    const hijos = [];
    try {
        // La cola: `n` envíos que ya toca mandar (retenidos y con el plazo cumplido).
        const { almacen, motor } = s.motorEn();
        const envios = [];
        try {
            for (let i = 0; i < n; i += 1) {
                const r = await motor.llamar("enviar", {
                    cuenta: CUENTA.id, para: [`luis${i}@ejemplo.com`], asunto: `Vuelta ${i}`, texto: `Cuerpo ${i}.`, retener_segundos: 60
                });
                assert.equal(r.estado, "retenido", JSON.stringify(r));
                almacen.guardarEnvio({ ...almacen.envio(r.envio), retiene_hasta: 0 });
                envios.push(r.envio);
            }
        } finally {
            almacen.cerrar();
        }

        // Los relojes, y el `kill -9` a mitad.
        for (let i = 0; i < procesos; i += 1) hijos.push(await lanzarReloj(s.carpeta));
        await esperar(corteMs);
        for (const hijo of hijos) {
            if (hijo.exitCode === null) hijo.kill("SIGKILL");
        }
        await Promise.all(hijos.map(hijo => (hijo.exitCode !== null ? null : new Promise(r => hijo.once("exit", r)))));
        hijos.length = 0;

        // El reloj que se queda (una caída no deja nada colgado): margen corto para no esperar el minuto del de verdad.
        const recupera = s.motorEn({ latidoMs: 20, margenAtascoMs: 200 });
        try {
            for (let i = 0; i < 120; i += 1) {
                await recupera.motor.procesarEnvios();
                const filas = recupera.almacen.enviosDe({});
                if (filas.every(f => f.estado !== "retenido" && f.estado !== "enviando")) break;
                await esperar(50);
            }
            const filas = recupera.almacen.enviosDe({});
            // Ningún envío se pierde: o salió, o quedó dudoso esperando a su dueño (el proveedor pudo tenerlo y la caída se comió
            // la respuesta: eso **no** se reenvía solo).
            for (const f of filas) {
                assert.ok(["enviado", "dudoso"].includes(f.estado), `un envío quedó en ${f.estado}: ${JSON.stringify({ id: f.id, error: f.error })}`);
            }
            // Y ningún `Message-ID` se entregó dos veces.
            const entregados = s.smtp.recibidos.map(messageIdDe);
            const repetidos = entregados.filter((id, i) => entregados.indexOf(id) !== i);
            assert.deepEqual(repetidos, [], `un correo salió dos veces: ${JSON.stringify(repetidos)} · entregas ${entregados.length} para ${n} envíos`);
            // Lo que quedó `enviado` salió exactamente una vez; lo dudoso, ninguna o una.
            for (const f of filas) {
                const veces = entregados.filter(id => id === f.message_id).length;
                if (f.estado === "enviado") assert.equal(veces, 1, `un envío dado por enviado no tiene su entrega: ${f.id} (${veces})`);
                assert.ok(veces <= 1, `el envío ${f.id} salió ${veces} veces`);
            }
            return { entregas: entregados.length, dudosos: filas.filter(f => f.estado === "dudoso").length };
        } finally {
            recupera.almacen.cerrar();
        }
    } finally {
        for (const hijo of hijos) if (hijo.exitCode === null) hijo.kill("SIGKILL");
        await s.cerrar();
    }
}

test("3.1 y 3.3: dos envíos en cola, un reloj y un kill -9 a mitad: ninguno sale dos veces (seis vueltas)", { timeout: 180_000 }, async () => {
    const vueltas = [];
    // Cortes cortos (el proceso se muere con el correo a medias) y largos (le da tiempo a que el reloj arranque otra pasada
    // encima de la que está esperando al proveedor, que es la fuga de la comprobación).
    for (const corteMs of [30, 200, 400, 600, 800, 1000]) vueltas.push(await vuelta({ n: 2, procesos: 1, corteMs }));
    assert.equal(vueltas.length, 6);
});

test("3.1 y 3.3: cinco envíos en cola, un reloj y un kill -9 a mitad: ninguno sale dos veces (cuatro vueltas)", { timeout: 180_000 }, async () => {
    for (const corteMs of [150, 450, 750, 1050]) await vuelta({ n: 5, procesos: 1, corteMs });
});

test("3.1 y 3.3: dos procesos sobre la misma base, cinco envíos y un kill -9: ninguno sale dos veces (cuatro vueltas)", { timeout: 180_000 }, async () => {
    for (const corteMs of [150, 300, 500, 800]) await vuelta({ n: 5, procesos: 2, corteMs });
});

test("3.1 y 3.3: dos procesos sobre la misma base, dos envíos y un kill -9: ninguno sale dos veces (cuatro vueltas)", { timeout: 180_000 }, async () => {
    for (const corteMs of [150, 300, 500, 800]) await vuelta({ n: 2, procesos: 2, corteMs });
});
