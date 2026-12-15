// La cuota de Gmail: el cubo que separa las peticiones, la espera cuando Google dice que no, y el servidor de verdad contra un
// Gmail de juguete que limita por ventana.
//
//   · `costeDeGmail` cobra lo que dice la tabla de la API;
//   · `crearCupo` no deja pasar más de la ventana ni del segundo (con reloj de mentira, sin esperar);
//   · `esperaCreciente` crece, tiene azar acotado y un tope;
//   · sincronizar contra un juguete con su ventana no se pasa del ritmo y no recibe un solo 403;
//   · y si el juguete aprieta, el servidor espera cada vez más (no vuelve a los 15 s), no insiste mientras espera, y se recupera
//     en cuanto la ventana se suelta.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { costeDeGmail, crearCupo, esperaCreciente, esperaDeCabecera } from "../cuota.mjs";
import { levantarGmailJuguete } from "./gmail-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));
const CUENTA = "bbbb222233";

/** Un mensaje de juguete (RFC 822) con lo justo para guardarlo y bajar su cuerpo. */
function mensaje({ asunto = "Un correo", texto = "Hola, esto es una prueba.", id = "<m1@example.org>" } = {}) {
    return `From: Ana <ana@example.org>\r\nTo: Ana <ana@example.org>\r\nSubject: ${asunto}\r\n`
        + `Date: Mon, 02 Nov 2026 10:00:00 +0100\r\nMessage-ID: ${id}\r\nContent-Type: text/plain; charset=utf-8\r\n`
        + `Content-Transfer-Encoding: 8bit\r\n\r\n${texto}\r\n`;
}

/** La suma máxima en cualquier ventana deslizante de `ventanaMs`: lo que de verdad se gastó, no lo que se creía. */
function picoEnVentana(marcas, ventanaMs) {
    let pico = 0;
    for (let i = 0; i < marcas.length; i += 1) {
        let suma = 0;
        for (let j = i; j < marcas.length && marcas[j].t < marcas[i].t + ventanaMs; j += 1) suma += marcas[j].unidades;
        pico = Math.max(pico, suma);
    }
    return pico;
}

/**
 * El servidor de Gmail contra el juguete: una cuenta, su almacén y su sincronizador, con el cupo y el ritmo que diga la prueba.
 * `cuotaJuguete` es lo que limita el juguete; `cupo` es lo que se cree el servidor que puede gastar.
 */
async function montar({ mensajes = [], cuotaJuguete = null, cupo = null, retrasoMs = 0, loteGmail = 4, cuotaBaseMs = 150, cuotaMaxMs = 4000 } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-cuota-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const gmail = await levantarGmailJuguete({
        cuota: cuotaJuguete,
        retrasoMs,
        cuentas: [{ token: "tok-1", correo: "ana@gmail.example", mensajes }]
    });
    almacen.guardarCuenta({
        id: CUENTA, correo: "ana@gmail.example", tipo: "gmail", nombre: "Gmail de juguete",
        remitentes: [{ name: "", address: "ana@gmail.example" }],
        config: { oauth: { proveedor: "google", cliente: "c", secreto: { valor: "s" }, refresco: { valor: "r" } } }
    });
    const permisos = { tokenDe: async () => "tok-1", olvidar: () => {} };
    const conectores = crearConectores({
        permisos,
        opciones: { base: carpeta, gmailUrl: `${gmail.url}/gmail/v1/users/me`, ...(cupo ? { cuota: cupo } : {}) },
        log: () => {}
    });
    const sincronizador = crearSincronizador({
        almacen, conectores, log: () => {}, ventanaDias: 400, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9,
        loteGmail, cuerposGmailPorPasada: 5, cuotaBaseMs, cuotaMaxMs, azar: () => 0
    });
    const motor = crearMotor({ almacen, conectores, sincronizador, log: () => {} });
    sincronizador.ponerMotor(motor);
    return {
        carpeta, almacen, conectores, sincronizador, gmail,
        cerrar: async () => {
            sincronizador.parar();
            almacen.cerrar();
            await gmail.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* La tabla de costes y el cubo                                                                                       */
/* ---------------------------------------------------------------------------------------------------------------- */

test("costeDeGmail cobra lo que dice la tabla de la API de Gmail", () => {
    // Los números caros son los que de verdad cuestan: mandar (100), batchModify (50) y las listas y las lecturas (5).
    assert.equal(costeDeGmail("GET", "/profile"), 1);
    assert.equal(costeDeGmail("GET", "/labels"), 1);
    assert.equal(costeDeGmail("GET", "/messages"), 5);
    assert.equal(costeDeGmail("GET", "/messages/abc"), 5, "leer un mensaje son 5 unidades, con o sin metadatos");
    assert.equal(costeDeGmail("GET", "/messages/abc?format=full"), 5, "la barra de consulta no cambia el coste");
    assert.equal(costeDeGmail("GET", "/history"), 2);
    assert.equal(costeDeGmail("POST", "/messages/send"), 100);
    assert.equal(costeDeGmail("POST", "/messages/batchModify"), 50);
    assert.equal(costeDeGmail("DELETE", "/messages/abc"), 10);
    assert.equal(costeDeGmail("GET", "/algo-que-no-existe"), 5, "lo que no está en la tabla se cuenta como una lectura");
    // Y una petición de las caras vale por veinte de las baratas: por eso el cupo se mide en unidades y no en peticiones.
    assert.ok(costeDeGmail("POST", "/messages/send") >= 20 * costeDeGmail("GET", "/messages/abc"));
});

test("el cupo no deja pasar más de la ventana ni del segundo", async () => {
    let t = 0;
    const dormir = async ms => { t += ms; };
    // El del segundo, ancho, para mirar solo la ventana; y al revés en el de abajo.
    const cupo = crearCupo({ unidadesPorVentana: 100, ventanaMs: 60_000, unidadesPorSegundo: 10_000, ahora: () => t, dormir });
    const tras = [];
    for (let i = 0; i < 12; i += 1) {
        await cupo.gastar(10);
        tras.push(t);
        assert.ok(cupo.gastado() <= 100, `el cupo se pasó de la ventana: ${cupo.gastado()} de 100`);
    }
    // Las diez primeras caben de golpe; la undécima espera a que la ventana suelte las de la primera (60 s).
    assert.deepEqual(tras.slice(0, 10), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(tras[10], 60_000, "la unidad que no cabía tenía que esperar a que la ventana se soltara");
    assert.equal(tras[11], 60_000, "con la ventana suelta, las siguientes caben sin esperar");

    // Y el segundo: dos peticiones de 20 no caben en el mismo segundo si solo se dan 30 por segundo.
    let s = 0;
    const cupoSegundo = crearCupo({ unidadesPorVentana: 10_000, ventanaMs: 60_000, unidadesPorSegundo: 30, ahora: () => s, dormir: async ms => { s += ms; } });
    await cupoSegundo.gastar(20);
    assert.equal(s, 0);
    await cupoSegundo.gastar(20);
    assert.equal(s, 1000, "la segunda espera a que pase el segundo");

    // Una petición que cuesta más que el cupo entero gasta el cupo entero (y no deja el cubo roto para siempre).
    let u = 0;
    const pequeno = crearCupo({ unidadesPorVentana: 50, ventanaMs: 1000, unidadesPorSegundo: 1000, ahora: () => u, dormir: async ms => { u += ms; } });
    await pequeno.gastar(500);
    assert.equal(pequeno.gastado(), 50);
    await pequeno.gastar(1);
    assert.equal(u, 1000, "y la siguiente espera a la ventana, en vez de colgarse para siempre");

    assert.throws(() => crearCupo({ unidadesPorVentana: 0 }), /mayor que cero/);
});

test("la espera por cuota crece, tiene azar acotado y un tope", () => {
    const creciente = (intento, azar, extra = {}) => esperaCreciente({ intento, baseMs: 1000, maxMs: 10_000, minimoMs: 1, azar: () => azar, ...extra });
    const esperas = [0, 1, 2, 3].map(i => creciente(i, 0));
    assert.deepEqual(esperas, [750, 1500, 3000, 6000], `las esperas no se doblan: ${esperas}`);
    // El azar mueve la espera entre el 75% y el 125%, pero nunca la saca de ahí.
    assert.equal(creciente(1, 0), 1500);
    assert.equal(creciente(1, 1), 2500);
    assert.equal(creciente(1, 0.5), 2000, "con el azar a la mitad, la espera es la del tope, sin mover");
    // Y el tope: ni con veinte intentos ni con el azar a favor se pasa del máximo.
    for (const azar of [0, 0.5, 1]) {
        assert.ok(creciente(20, azar) <= 10_000, `la espera se pasó del tope: ${creciente(20, azar)}`);
        assert.ok(esperaCreciente({ intento: 20, baseMs: 1000, maxMs: 10_000, azar: () => azar }) <= 10_000);
    }
    // El mínimo manda sobre lo pequeño.
    assert.equal(esperaCreciente({ intento: 0, baseMs: 10, minimoMs: 1000, azar: () => 0 }), 1000);
    // Y el `Retry-After` de Google, si lo manda, en milisegundos y con su tope.
    assert.equal(esperaDeCabecera("3"), 3000);
    assert.equal(esperaDeCabecera("99999"), 15 * 60_000);
    assert.equal(esperaDeCabecera(""), null);
    assert.equal(esperaDeCabecera(null), null);
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* El servidor contra un Gmail que limita                                                                             */
/* ---------------------------------------------------------------------------------------------------------------- */

test("con un Gmail que limita por ventana, el servidor no se pasa de su ritmo ni recibe un 403", async () => {
    const mensajes = Array.from({ length: 6 }, (_, i) => ({
        gid: `g${i + 1}`, hilo: `h${i + 1}`, etiquetas: ["INBOX", "UNREAD"],
        fecha: Date.parse("2026-11-02T09:00:00Z"), fuente: mensaje({ asunto: `Correo ${i + 1}`, id: `<m${i + 1}@example.org>` })
    }));
    // El servidor se cree con derecho a 40 unidades cada 200 ms; el juguete da 60, así que nunca debería decir que no.
    const s = await montar({
        mensajes,
        cupo: { unidadesPorVentana: 40, ventanaMs: 200, unidadesPorSegundo: 100 },
        cuotaJuguete: { unidadesPorVentana: 60, ventanaMs: 200 },
        retrasoMs: 10
    });
    try {
        const r = await s.sincronizador.sincronizar(CUENTA);
        assert.equal(r.nuevos.length, 6, `no llegaron los seis correos: ${JSON.stringify(r)}`);
        const { cuota, concurrencia, llamadas } = s.gmail.estado;
        assert.equal(cuota.rechazos, 0, `el juguete tuvo que decir que no ${cuota.rechazos} veces: el servidor iba por encima`);
        // Lo que de verdad se gastó en cualquier ventana de 200 ms, contado por el juguete (no por el cupo del servidor).
        const pico = picoEnVentana(cuota.marcas, 200);
        assert.ok(pico <= 40, `en una ventana de 200 ms se gastaron ${pico} unidades y el cupo era 40`);
        assert.ok(cuota.aceptadas >= 10, `el juguete vio muy poco: ${cuota.aceptadas} peticiones`);
        // Y pocas a la vez: el sincronizador no puede lanzar veinte peticiones de golpe.
        assert.ok(concurrencia.pico <= 4, `hubo ${concurrencia.pico} peticiones a la vez; el lote es 4`);
        assert.ok(concurrencia.pico >= 2, `el juguete no llegó a ver dos a la vez (${concurrencia.pico}): la prueba no mira lo que cree`);
        // Primero los metadatos (la lista y un `messages.get` por correo) y los cuerpos poco a poco: `format=raw` son los cuerpos,
        // y en una pasada no se bajan los seis (es la petición más cara de todas).
        const metadatos = llamadas.filter(l => /\/messages\/[^/]+$/.test(l.ruta) && !/format=raw/.test(l.consulta)).length;
        const cuerpos = llamadas.filter(l => /\/messages\/[^/]+$/.test(l.ruta) && /format=raw/.test(l.consulta)).length;
        assert.equal(metadatos, 6, `los metadatos de los seis correos, una petición cada uno: ${metadatos}`);
        assert.ok(cuerpos <= 5, `se bajaron ${cuerpos} cuerpos en una pasada; el tope es 5`);
        assert.ok(s.almacen.sinCuerpo({ cuenta: CUENTA, limite: 10 }).length >= 1, "los cuerpos tenían que ir poco a poco, no todos de una");
    } finally {
        await s.cerrar();
    }
});

test("ante un 403 de cuota, la cuenta espera cada vez más, no insiste y se recupera", async () => {
    const s = await montar({
        mensajes: [{ gid: "g1", hilo: "h1", etiquetas: ["INBOX"], fecha: Date.parse("2026-11-02T09:00:00Z"), fuente: mensaje() }],
        // Primero con cuota de sobra: la primera sincronización pasa entera y apunta su `historyId`.
        cuotaJuguete: { unidadesPorVentana: 10_000, ventanaMs: 200 },
        cupo: { unidadesPorVentana: 10_000, ventanaMs: 200, unidadesPorSegundo: 10_000 }
    });
    try {
        const primera = await s.sincronizador.sincronizar(CUENTA);
        assert.equal(primera.nuevos.length, 1);
        // Ahora la cuota está gastada por lo de siempre: el juguete no da ni para una petición de las caras.
        s.gmail.ponerCuota({ unidadesPorVentana: 1, ventanaMs: 300 });
        const esperas = [];
        for (let intento = 0; intento < 4; intento += 1) {
            const salida = await s.sincronizador.alDia(CUENTA);
            assert.match(String(salida[CUENTA].error ?? ""), /cuota|403|Quota/i, `la pasada tenía que fallar por cuota: ${JSON.stringify(salida)}`);
            const salud = s.sincronizador.salud()[CUENTA];
            assert.ok(salud.esperandoCuotaMs > 0, `la cuenta no está esperando por cuota: ${JSON.stringify(salud)}`);
            esperas.push(salud.esperandoCuotaMs);
            // Mientras espera, no se llama a Gmail: es lo que hacía el reloj de 15 s (155 rechazos en cinco minutos).
            const antes = s.gmail.estado.llamadas.length;
            const mientras = await s.sincronizador.sincronizar(CUENTA);
            assert.equal(mientras.esperando, true, `no dijo que estaba esperando: ${JSON.stringify(mientras)}`);
            assert.ok(mientras.esperaMs > 0);
            assert.equal(s.gmail.estado.llamadas.length, antes, "volvió a llamar a Gmail mientras esperaba por cuota");
            await esperar(mientras.esperaMs + 20);
        }
        assert.ok(esperas[3] >= 2 * esperas[0], `las esperas no crecen: ${esperas}`);
        assert.ok(esperas.every(e => e <= 4000), `alguna espera se pasó del tope: ${esperas}`);
        assert.ok(s.gmail.estado.cuota.rechazos <= 8, `el juguete rechazó ${s.gmail.estado.cuota.rechazos} veces: se insistía demasiado`);

        // La ventana se suelta (lo de siempre ha dejado de gastar): la pasada siguiente acaba y el correo está en la copia.
        s.gmail.ponerCuota({ unidadesPorVentana: 10_000, ventanaMs: 300 });
        s.gmail.nuevo({ token: "tok-1", gid: "g2", hilo: "h2", etiquetas: ["INBOX"], fuente: mensaje({ asunto: "Mientras esperaba", id: "<m2@example.org>" }) });
        let salida;
        for (let intento = 0; intento < 6; intento += 1) {
            salida = await s.sincronizador.alDia(CUENTA);
            if (salida[CUENTA].nuevos) break;
            await esperar(salida[CUENTA].esperaMs ?? 100);
        }
        assert.ok(salida[CUENTA].nuevos >= 1, `no se recuperó: ${JSON.stringify(salida)}`);
        assert.ok(s.almacen.mensaje(`${CUENTA}.g.g2`), "el correo que llegó mientras esperaba no está en la copia");
        const salud = s.sincronizador.salud()[CUENTA];
        assert.equal(salud.error, null, `la cuenta quedó con error: ${salud.error}`);
        assert.equal(salud.esperandoCuotaMs, undefined, "la cuenta sigue esperando después de recuperarse");
        assert.equal(salud.intentosCuota, undefined, "los intentos de cuota no se reiniciaron al ir bien");
    } finally {
        await s.cerrar();
    }
});

test("el reloj de Gmail no insiste mientras la cuenta espera por cuota", async () => {
    // El juguete no da ni para el `profile`: el sincronizador se topa con el 403 en la primera petición.
    const s = await montar({
        mensajes: [{ gid: "g1", hilo: "h1", etiquetas: ["INBOX"], fecha: Date.parse("2026-11-02T09:00:00Z"), fuente: mensaje() }],
        cuotaJuguete: { unidadesPorVentana: 1, ventanaMs: 60_000, conRetryAfter: true },
        cupo: { unidadesPorVentana: 10_000, ventanaMs: 200, unidadesPorSegundo: 10_000 },
        cuotaBaseMs: 200, cuotaMaxMs: 900_000
    });
    try {
        const salida = await s.sincronizador.alDia(CUENTA);
        assert.match(String(salida[CUENTA].error ?? ""), /Quota exceeded/, JSON.stringify(salida));
        // Google dijo `Retry-After` (60 s): se respeta tal cual, y no la espera de 200 ms de la base.
        const salud = s.sincronizador.salud()[CUENTA];
        assert.ok(salud.esperandoCuotaMs > 50_000, `no se respetó el Retry-After: ${JSON.stringify(salud)}`);
        const antes = s.gmail.estado.llamadas.length;
        for (let i = 0; i < 3; i += 1) {
            await s.sincronizador.alDia(CUENTA);
            await esperar(20);
        }
        assert.equal(s.gmail.estado.llamadas.length, antes, "el reloj volvió a llamar a Gmail con la cuenta esperando");
    } finally {
        await s.cerrar();
    }
});
