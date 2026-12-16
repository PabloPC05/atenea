// La idempotencia de verdad, con una caída de verdad (comprobación del PR #2, 3.4): el servicio manda un correo con una
// `Idempotency-Key`, el proveedor lo acepta y el proceso se muere con `kill -9` antes de guardar la respuesta. Cuando la reserva de
// la clave se da por abandonada (a los cinco minutos, aquí sin esperarlos), **repetir la misma clave devuelve aquel envío** y no
// manda el correo otra vez (el §5: «repetir la misma clave en 24 h devuelve la misma respuesta sin repetir el efecto»).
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
import { crearApi } from "../api.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { firmar } from "../puerta.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
const esperar = ms => new Promise(r => setTimeout(r, ms));
const CLAVE_PUERTA = "clave-de-la-puerta-de-juguete-0123456789abcdef";
const CLAVE_IDEM = "envio-que-se-cae-1";

const CUENTA = {
    id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: "ana@ejemplo.com" }],
    config: { copia: true, smtp: { exigirTls: false } }
};

/** Firma y manda una petición a la API como lo haría la puerta (§4.4). */
async function pedir(puerto, metodo, ruta, { cuerpo = null, claveIdem = null, hora = Date.now() } = {}) {
    const crudo = cuerpo === null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(cuerpo));
    const permisos = "leer,enviar,gestionar";
    const cabeceras = {
        "X-Atenea-Sujeto": "agente:pruebas", "X-Atenea-Permisos": permisos, "X-Atenea-Hora": String(hora),
        "X-Atenea-Firma": firmar(CLAVE_PUERTA, { metodo, ruta, sujeto: "agente:pruebas", permisos, hora, cuerpo: crudo })
    };
    if (crudo.length) cabeceras["Content-Type"] = "application/json";
    if (claveIdem) cabeceras["Idempotency-Key"] = claveIdem;
    const r = await fetch(`http://127.0.0.1:${puerto}${ruta}`, { method: metodo, headers: cabeceras, ...(crudo.length ? { body: crudo } : {}) });
    const texto = await r.text();
    let json = null;
    try {
        json = JSON.parse(texto);
    } catch {
        /* no era JSON */
    }
    return { estado: r.status, json, texto };
}

test("3.4: kill -9 con el correo entregado y reintento con la misma Idempotency-Key pasados los cinco minutos: no sale otra vez", { timeout: 120_000 }, async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-idem-caida-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true } });
    let hijo = null;
    try {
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

        // El servicio de verdad, en otro proceso: manda el correo y se muere en cuanto el proveedor dice que sí.
        hijo = spawn(process.execPath, [join(aqui, "hijos", "api-que-muere.mjs"), carpeta, CLAVE_PUERTA], { stdio: ["ignore", "pipe", "pipe"] });
        let salida = "";
        let errores = "";
        hijo.stdout.on("data", trozo => { salida += trozo.toString("utf8"); });
        hijo.stderr.on("data", trozo => { errores += trozo.toString("utf8"); });
        for (let i = 0; i < 600 && !/puerto \d+/.test(salida); i += 1) {
            if (hijo.exitCode !== null) break;
            await esperar(20);
        }
        const puerto = Number(/puerto (\d+)/.exec(salida)?.[1]);
        assert.ok(Number.isFinite(puerto) && puerto > 0, `el hijo no arrancó la API: ${errores}`);

        const cuerpo = { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Con clave y con caída", texto: "Una sola vez." };
        // No se espera a la respuesta: el hijo se cuelga en cuanto el proveedor acepta, y lo que se mata es un proceso que está
        // esperando la respuesta del SMTP (nunca llega a contestar la API).
        const primera = pedir(puerto, "POST", "/api/v1/correo/enviar", { cuerpo, claveIdem: CLAVE_IDEM }).catch(e => ({ error: e.message }));
        for (let i = 0; i < 600 && !salida.includes("aceptado"); i += 1) {
            if (hijo.exitCode !== null) break;
            await esperar(20);
        }
        assert.match(salida, /aceptado/, `el correo no llegó al proveedor: ${errores}`);
        hijo.kill("SIGKILL");
        await new Promise(r => hijo.once("exit", r));
        hijo = null;
        await primera;
        assert.equal(smtp.recibidos.length, 1, "el proveedor tenía que tener el correo una vez");

        // Lo que quedó: la reserva de la clave en «en curso», pero **atada a su envío**.
        almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
        let envio = null;
        try {
            const reserva = almacen.db.prepare("SELECT * FROM idempotencia WHERE clave = ?").get(CLAVE_IDEM);
            assert.ok(reserva, "no quedó la reserva de la Idempotency-Key");
            assert.equal(reserva.estado, "en_curso", `la reserva quedó ${reserva.estado}`);
            assert.ok(reserva.envio, "la reserva no se ató a su envío: el reintento crearía otro");
            envio = reserva.envio;
            const fila = almacen.envio(envio);
            assert.equal(fila.aceptado, true, `el envío no apuntó que el proveedor lo aceptó: ${JSON.stringify(fila)}`);
        } finally {
            almacen.cerrar();
        }

        // El reintento, con la misma clave y con la reserva ya dada por abandonada (los cinco minutos, sin esperarlos).
        almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
        const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
        const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0, latidoMs: 20, margenAtascoMs: 200 });
        const api = crearApi({
            host: "127.0.0.1", puerto: 0,
            llamar: (accion, argumentos, contexto) => motor.llamar(accion, argumentos, contexto),
            respuestaDeEnvio: motor.respuestaDeEnvio,
            clave: () => CLAVE_PUERTA,
            idempotencia: almacen.idempotencia,
            guardarIdempotencia: almacen.guardarIdempotencia,
            // El paso de los cinco minutos, sin esperarlos: una reserva de hace un segundo ya está «abandonada».
            reservarIdempotencia: argumentos => almacen.reservarIdempotencia({ ...argumentos, abandonadaMs: 0 }),
            liberarIdempotencia: almacen.liberarIdempotencia,
            log: () => {}
        });
        try {
            api.arrancar();
            for (let i = 0; i < 200 && !api.direccion(); i += 1) await esperar(10);
            const puerto2 = api.direccion().port;
            // El reloj del rescate: el envío quedó «enviando» y el proveedor ya lo tenía, así que sale de ahí como **enviado** sin
            // mandar nada.
            await motor.procesarEnvios();
            const reintento = await pedir(puerto2, "POST", "/api/v1/correo/enviar", { cuerpo, claveIdem: CLAVE_IDEM });
            assert.equal(reintento.estado, 200, `el reintento contestó ${reintento.estado}: ${reintento.texto}`);
            assert.equal(reintento.json.envio, envio, `el reintento devolvió otro envío: ${JSON.stringify(reintento.json)}`);
            assert.equal(reintento.json.idempotente, true, `el reintento no se marcó como idempotente: ${JSON.stringify(reintento.json)}`);
            assert.equal(smtp.recibidos.length, 1, `el correo salió ${smtp.recibidos.length} veces`);
            assert.equal(almacen.enviosDe({}).length, 1, "el reintento creó otro envío");
        } finally {
            api.cerrar();
            almacen.cerrar();
        }
    } finally {
        if (hijo) hijo.kill("SIGKILL");
        await imap.cerrar();
        await smtp.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});
