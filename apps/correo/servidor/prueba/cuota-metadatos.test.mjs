// Los dos fallos de la sincronización de Gmail que pararon el prototipo el 2026-11-30, tal como se vieron en la comprobación:
//
//   · un 403 de cuota mientras se leen los **metadatos** de la ventana inicial se lo tragaba `metadatosDeGmail` (lo daba por «este
//     correo no se puede leer», pendiente), así que la cuenta no se paraba, se seguía pidiendo a ritmo de cupo, la ventana se daba
//     por terminada y se apuntaba el `historyId` con la copia a medias. Ahora el 403 sale de ahí y `sincronizar` hace lo que ya
//     sabe: espera creciente, `cuotaHasta`, la cuenta parada y **sin** `historyId`, que es lo que hace que la próxima pasada vuelva
//     a empezar la ventana en vez de saltarse lo que faltaba para siempre;
//   · la lista de metadatos pendientes tenía un tope de 500 y lo que no cabía **se tiraba en silencio** (los correos seguían en
//     Gmail, la copia se quedaba a medias y nada lo decía). Ahora la lista es de 2000 y, cuando se llena, la pasada **se para**
//     sin apuntar el `historyId` y lo que había pendiente sigue pendiente: nada se pierde y `/salud` lo cuenta.
//
// Todo en 127.0.0.1 y en juguetes: ninguna cuenta de verdad.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { levantarGmailJuguete } from "./gmail-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));
const CUENTA = "cccc333344";
/** El tope de la lista de pendientes del sincronizador (`MAX_PENDIENTES`, 2000): lo que se siembra para llenarla. */
const LLENA = 2000;

/** Un mensaje de juguete (RFC 822) con lo justo para guardarlo. */
function mensaje({ asunto = "Un correo", id = "<m1@example.org>" } = {}) {
    return `From: Ana <ana@example.org>\r\nTo: Ana <ana@example.org>\r\nSubject: ${asunto}\r\n`
        + `Date: Mon, 02 Nov 2026 10:00:00 +0100\r\nMessage-ID: ${id}\r\nContent-Type: text/plain; charset=utf-8\r\n`
        + `Content-Transfer-Encoding: 8bit\r\n\r\nHola, esto es una prueba.\r\n`;
}

/** El almacén, los conectores, el motor y el sincronizador de una cuenta de Gmail que apunta a `gmailUrl`. */
async function montar({ gmailUrl, base = null, cuotaBaseMs = 200, cuotaMaxMs = 4000 } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-cuota-metadatos-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta({
        id: CUENTA, correo: "ana@gmail.example", tipo: "gmail", nombre: "Gmail de juguete",
        remitentes: [{ name: "", address: "ana@gmail.example" }],
        config: { oauth: { proveedor: "google", cliente: "c", secreto: { valor: "s" }, refresco: { valor: "r" } } }
    });
    const conectores = crearConectores({
        permisos: { tokenDe: async () => "tok-1", olvidar: () => {} },
        // El cupo de este lado, ancho: lo que se mira en estas pruebas es el 403 del juguete y la lista de pendientes, no el ritmo.
        opciones: { base: base ?? carpeta, gmailUrl, cuota: { unidadesPorVentana: 1_000_000, ventanaMs: 60_000, unidadesPorSegundo: 1_000_000 } },
        log: () => {}
    });
    const sincronizador = crearSincronizador({
        almacen, conectores, log: () => {}, ventanaDias: 400, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9,
        loteGmail: 4, cuerposGmailPorPasada: 5, cuotaBaseMs, cuotaMaxMs, azar: () => 0
    });
    sincronizador.ponerMotor(crearMotor({ almacen, conectores, sincronizador, log: () => {} }));
    return {
        carpeta, almacen, sincronizador,
        cerrar: ({ gmail = null, servidor = null } = {}) => {
            sincronizador.parar();
            almacen.cerrar();
            if (gmail) return gmail.cerrar().then(() => rmSync(carpeta, { recursive: true, force: true }));
            if (servidor) return new Promise(r => servidor.close(() => { rmSync(carpeta, { recursive: true, force: true }); r(); }));
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/** El `historyId` apuntado de una cuenta (`null` si no se apuntó: lo que quiere decir «vuelve a empezar la ventana»). */
const historialDe = (almacen, cuenta = CUENTA) => almacen.estado(`gmail:historial:${cuenta}`);

/* ---------------------------------------------------------------------------------------------------------------- */
/* Un 403 de cuota en los metadatos de la ventana inicial: la cuenta se para y no se apunta el historyId              */
/* ---------------------------------------------------------------------------------------------------------------- */

test("un 403 de cuota al leer los metadatos de la ventana inicial para la cuenta sin apuntar el historyId", async () => {
    // El juguete da para `profile` (1) + `labels` (1) + la lista (5) + **un** `messages.get` (5): el segundo ya no cabe y
    // contesta el 403 de cuota de Google. Es el caso que el prototipo se tragaba como «pendiente».
    const gmail = await levantarGmailJuguete({
        cuota: { unidadesPorVentana: 12, ventanaMs: 3_600_000 },
        cuentas: [{
            token: "tok-1", correo: "ana@gmail.example",
            mensajes: [
                { gid: "g1", hilo: "h1", etiquetas: ["INBOX"], fecha: Date.parse("2026-11-02T09:00:00Z"), fuente: mensaje({ id: "<m1@example.org>" }) },
                { gid: "g2", hilo: "h2", etiquetas: ["INBOX"], fecha: Date.parse("2026-11-02T10:00:00Z"), fuente: mensaje({ asunto: "El segundo", id: "<m2@example.org>" }) }
            ]
        }]
    });
    const s = await montar({ gmailUrl: `${gmail.url}/gmail/v1/users/me` });
    try {
        const salida = await s.sincronizador.alDia(CUENTA);
        assert.match(String(salida[CUENTA].error ?? ""), /cuota|Quota/i, `la pasada tenía que fallar por cuota: ${JSON.stringify(salida)}`);
        assert.ok(gmail.estado.cuota.rechazos >= 1, "el juguete no llegó a rechazar nada: la prueba no está midiendo la cuota");

        const salud = s.sincronizador.salud()[CUENTA];
        assert.ok(salud.esperandoCuotaMs > 0, `la cuenta no se paró por cuota: ${JSON.stringify(salud)}`);
        // Lo que de verdad importa: **sin** `historyId`. Con él, el incremental de la próxima pasada empezaría por delante de los
        // correos que no se bajaron y no se bajarían nunca, y sin aviso.
        assert.equal(historialDe(s.almacen), null, "se apuntó el historyId con la ventana a medias");
        assert.equal(salud.historyId, null, "la salud dice que hay historyId y no lo hay");
        // Y los metadatos que no se pudieron leer **no** se anotaron como pendientes: la cuota no es «este correo no se lee».
        assert.equal(salud.pendientes, 0, `se anotaron pendientes por un 403 de cuota: ${JSON.stringify(salud)}`);
        assert.equal(s.almacen.mensaje(`${CUENTA}.g.g1`), null, "se guardó un correo de una ventana que no se terminó");

        // Mientras espera, no se vuelve a llamar a Gmail: es lo que hacía el reloj de los 15 s (155 rechazos en cinco minutos).
        const antes = gmail.estado.llamadas.length;
        const mientras = await s.sincronizador.sincronizar(CUENTA);
        assert.equal(mientras.esperando, true, `no dijo que estaba esperando: ${JSON.stringify(mientras)}`);
        assert.ok(mientras.esperaMs > 0);
        assert.equal(gmail.estado.llamadas.length, antes, "volvió a llamar a Gmail mientras esperaba por cuota");

        // La ventana de cuota se suelta (lo de siempre deja de gastarla): la pasada siguiente baja la ventana entera y **ahí sí**
        // se apunta el `historyId`, con los dos correos en la copia y sin duplicar nada.
        gmail.ponerCuota({ unidadesPorVentana: 10_000, ventanaMs: 3_600_000 });
        let siguiente = await s.sincronizador.sincronizar(CUENTA);
        for (let intento = 0; intento < 5 && siguiente?.esperando; intento += 1) {
            await esperar(siguiente.esperaMs + 20);
            siguiente = await s.sincronizador.sincronizar(CUENTA);
        }
        assert.ok(!siguiente?.esperando, `sigue esperando después de soltarse la cuota: ${JSON.stringify(siguiente)}`);
        assert.ok(siguiente.nuevos.length >= 1, `no se recuperó: ${JSON.stringify(siguiente)}`);
        assert.ok(s.almacen.mensaje(`${CUENTA}.g.g1`), "el primer correo no está en la copia");
        assert.ok(s.almacen.mensaje(`${CUENTA}.g.g2`), "el segundo correo no está en la copia");
        assert.equal(historialDe(s.almacen), gmail.historyId(), "no se apuntó el historyId al terminar la ventana");
        const despues = s.sincronizador.salud()[CUENTA];
        assert.equal(despues.esperandoCuotaMs, undefined, "la cuenta sigue esperando después de recuperarse");
        assert.equal(despues.error, null, `la cuenta quedó con error: ${despues.error}`);
    } finally {
        await s.cerrar({ gmail });
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* La lista de pendientes llena: la pasada se para y no se pierde nada                                               */
/* ---------------------------------------------------------------------------------------------------------------- */

test("la lista de metadatos pendientes llena para la pasada sin perder nada y sin apuntar el historyId", async () => {
    // Un Gmail mínimo que contesta lo justo a `profile`, `labels` y la lista, y **403 sin cuota** a los metadatos de cada correo:
    // así `metadatosDeGmail` los da por pendientes (no por borrados ni por cuota) y `anotarPendiente` se ejecuta de verdad.
    const vistos = [];
    const servidor = createServer((req, res) => {
        const u = new URL(req.url, "http://127.0.0.1");
        const ruta = u.pathname.replace(/^\/gmail\/v1\/users\/me/, "");
        const responder = (codigo, datos) => {
            res.writeHead(codigo, { "content-type": "application/json" });
            res.end(JSON.stringify(datos));
        };
        if (ruta === "/profile") return responder(200, { emailAddress: "ana@gmail.example", historyId: "1000" });
        if (ruta === "/labels") return responder(200, { labels: [{ id: "INBOX", name: "INBOX", type: "system" }] });
        if (ruta === "/messages") {
            return responder(200, {
                messages: [
                    { id: "x1", threadId: "x1" }, { id: "x2", threadId: "x2" },
                    { id: "x3", threadId: "x3" }, { id: "x4", threadId: "x4" }
                ]
            });
        }
        if (/^\/messages\/[^/]+$/.test(ruta)) {
            vistos.push(ruta);
            // Un 403 de verdad: no es cuota (no se reintenta) y no es un 404 (no es un correo borrado).
            return responder(403, { error: { code: 403, message: "Forbidden", errors: [{ reason: "forbidden", domain: "global" }] } });
        }
        return responder(404, { error: { code: 404, message: "Not Found" } });
    });
    await new Promise(r => servidor.listen(0, "127.0.0.1", r));
    const gmailUrl = `http://127.0.0.1:${servidor.address().port}/gmail/v1/users/me`;
    const s = await montar({ gmailUrl });
    try {
        // La lista ya estaba llena de una pasada anterior: 2000 ids esperando sus metadatos.
        const esperando = Array.from({ length: LLENA }, (_, i) => `p${i}`);
        s.almacen.ponerEstado(`gmail:pendientes:${CUENTA}`, esperando);
        s.almacen.ponerEstado(`gmail:pendientes-desde:${CUENTA}`, Date.parse("2026-11-02T08:00:00Z"));

        // No se lanza: la pasada se corta, se apunta y se dice en el journal y en `/salud`.
        const salida = await s.sincronizador.sincronizar(CUENTA);
        assert.deepEqual(salida, { nuevos: [] }, `la pasada tenía que cortarse sin traer nada: ${JSON.stringify(salida)}`);
        assert.ok(vistos.length >= 1, "no se llegó a pedir ni un metadato: la prueba no está midiendo la lista");

        // Lo que había pendiente sigue ahí, entero y en el mismo orden: antes se tiraba lo que no cabía.
        const siguen = s.almacen.estado(`gmail:pendientes:${CUENTA}`, []);
        assert.equal(siguen.length, LLENA, `se perdieron pendientes: quedan ${siguen.length} de ${LLENA}`);
        assert.deepEqual(siguen, esperando, "los pendientes se cambiaron de orden o se duplicaron");
        assert.equal(historialDe(s.almacen), null, "se apuntó el historyId con la ventana sin terminar");

        // Y en `/salud` se ve: cuántos e inicialCortada con lo que se trajo y lo que quedó pendiente.
        const salud = s.sincronizador.salud()[CUENTA];
        assert.deepEqual(salud.pendientes, { cuantos: LLENA, desde: Date.parse("2026-11-02T08:00:00Z") }, JSON.stringify(salud));
        assert.ok(salud.inicialCortada, `la salud no dice que la ventana quedó cortada: ${JSON.stringify(salud)}`);
        assert.equal(salud.inicialCortada.traidos, 0, "se dio por traído algo que no se guardó");
        assert.equal(salud.inicialCortada.pendientes.cuantos, LLENA);
        // La marca de «ventana cortada» es lo que hace que la próxima pasada vuelva a empezar la ventana en vez de saltarse lo
        // que falta con el incremental.
        assert.ok(s.almacen.estado(`gmail:inicial-cortada:${CUENTA}`), "no se apuntó que la ventana quedó cortada");
    } finally {
        await s.cerrar({ servidor });
    }
});
