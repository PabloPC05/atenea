// Las pruebas de la revisión de seguridad: una por fallo, para que se vea el fallo antes del arreglo.
//
//   · la contraseña del IMAP no sale en el mensaje de error (ni al rechazar el LOGIN ni al no contestar);
//   · el nombre de un adjunto que llega por correo no puede traer una ruta;
//   · un secreto puesto como `{ valor }` avisa (y no se imprime);
//   · `motor.llamar` con `__proto__`/`constructor` contesta «acción desconocida»;
//   · el conector SMTP exige TLS por defecto.
//
// La puerta y la firma tienen su propia batería (`puerta.test.mjs`), y la API la suya (`api.test.mjs`).
//
// Nada real: juguetes en 127.0.0.1 y carpetas temporales.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { leerSecreto } from "../credenciales.mjs";
import { crearMotor, nombreSeguro } from "../motor.mjs";
import { ClienteImap } from "../imap.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";

/** La contraseña de verdad de la cuenta de juguete (la que NO tiene que salir en ningún mensaje de error). */
const CLAVE_BUENA = "clave-de-juguete-para-el-registro";

const esperar = ms => new Promise(r => setTimeout(r, ms));
const temporal = prefijo => mkdtempSync(join(tmpdir(), prefijo));

/** Una petición al socket del correo, con una línea de ida y otra de vuelta. */
function pedirSocket(ruta, peticion) {
    return new Promise((resolver, rechazar) => {
        const s = connect(ruta);
        let datos = "";
        s.setEncoding("utf8");
        s.setTimeout(5000, () => rechazar(new Error("el socket de juguete no contestó")));
        s.on("error", rechazar);
        s.on("connect", () => s.write(`${JSON.stringify(peticion)}\n`));
        s.on("data", trozo => {
            datos += trozo;
            if (!datos.includes("\n")) return;
            s.destroy();
            try {
                resolver(JSON.parse(datos.slice(0, datos.indexOf("\n"))));
            } catch (e) {
                rechazar(new Error(`respuesta ilegible: ${datos}`));
            }
        });
        s.on("close", () => {
            if (!datos.includes("\n")) rechazar(new Error(`el socket cerró sin contestar: ${datos}`));
        });
    });
}

/** Una petición HTTP a la API por TCP. */
async function pedirHttp(puerto, ruta, { metodo = "POST", clave = "", cuerpo = null } = {}) {
    const r = await fetch(`http://127.0.0.1:${puerto}${ruta}`, {
        method: metodo,
        headers: { "Content-Type": "application/json", ...(clave ? { Authorization: `Bearer ${clave}` } : {}) },
        body: cuerpo === null ? undefined : JSON.stringify(cuerpo)
    });
    const texto = await r.text();
    let json = null;
    try {
        json = JSON.parse(texto);
    } catch {
        json = texto;
    }
    return { estado: r.status, json };
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* 1. El socket, con 100 peticiones seguidas                                                                        */
/* ---------------------------------------------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------------------------------------------- */
/* 2. La contraseña del IMAP, nunca en el mensaje de error                                                           */
/* ---------------------------------------------------------------------------------------------------------------- */

test("si el IMAP rechaza el LOGIN, el error no lleva la contraseña", async () => {
    const juguete = await levantarImapJuguete({
        cuentas: [{ usuario: "ana@juguete.example", contrasena: CLAVE_BUENA, carpetas: { INBOX: { mensajes: [] } } }]
    });
    const cliente = new ClienteImap({
        host: "127.0.0.1", port: juguete.puerto, tls: false, usuario: "ana@juguete.example", contrasena: "UNA-CONTRASENA-MAL"
    });
    try {
        await assert.rejects(
            cliente.conectar(),
            e => {
                assert.doesNotMatch(e.message, /UNA-CONTRASENA-MAL/, `la contraseña sale en el error: ${e.message}`);
                assert.match(e.message, /LOGIN/);
                return true;
            }
        );
    } finally {
        await cliente.cerrar?.().catch?.(() => {});
        await juguete.cerrar();
    }
});

test("si el IMAP no contesta al LOGIN, el aviso del tiempo tampoco lleva la contraseña", async () => {
    // Un servidor que habla CAPABILITY y se calla en el LOGIN: así se llega al comando que lleva la contraseña.
    const callado = createServer(s => {
        s.setEncoding("utf8");
        s.write("* OK juguete listo\r\n");
        s.on("data", datos => {
            for (const linea of datos.split("\r\n").filter(Boolean)) {
                const etiqueta = linea.split(" ")[0];
                if (/LOGIN/i.test(linea)) continue;
                if (/CAPABILITY/i.test(linea)) s.write(`* CAPABILITY IMAP4rev1\r\n${etiqueta} OK CAPABILITY\r\n`);
                else s.write(`${etiqueta} OK\r\n`);
            }
        });
    });
    await new Promise(r => callado.listen(0, "127.0.0.1", r));
    const { port } = callado.address();
    const cliente = new ClienteImap({
        host: "127.0.0.1", port, tls: false, usuario: "ana@juguete.example", contrasena: "OTRA-CONTRASENA-MAL", tiempoMs: 120
    });
    try {
        await assert.rejects(
            cliente.conectar(),
            e => {
                assert.doesNotMatch(e.message, /OTRA-CONTRASENA-MAL/, `la contraseña sale en el error: ${e.message}`);
                return true;
            }
        );
    } finally {
        await new Promise(r => callado.close(r));
    }
});

test("el nombre de un adjunto que llega por correo no puede traer una ruta", () => {
    assert.equal(nombreSeguro("../../etc/passwd"), "passwd");
    assert.equal(nombreSeguro("/etc/passwd"), "passwd");
    assert.equal(nombreSeguro("C:\\Windows\\win.ini"), "win.ini");
    assert.equal(nombreSeguro(".."), "adjunto");
    assert.equal(nombreSeguro(""), "adjunto");
    assert.equal(nombreSeguro(null), "adjunto");
    assert.equal(nombreSeguro("acta\r\nBcc: a@b.pdf"), "actaBcc: a@b.pdf");
    assert.equal(nombreSeguro("notas.pdf"), "notas.pdf");
});

test("un secreto puesto como `valor` avisa, y el aviso no lleva el secreto", () => {
    const avisos = [];
    const valor = leerSecreto({ valor: "s3cr3to-de-juguete" }, { log: (mensaje, extra) => avisos.push({ mensaje, extra }) });
    assert.equal(valor, "s3cr3to-de-juguete");
    assert.equal(avisos.length, 1, `no avisó: ${JSON.stringify(avisos)}`);
    assert.doesNotMatch(JSON.stringify(avisos), /s3cr3to-de-juguete/);
});

test("una acción con nombre raro contesta «acción desconocida», no revienta", async () => {
    const carpeta = temporal("correo-motor-");
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db") });
    const motor = crearMotor({ almacen, conectores: {}, sincronizador: null, log: () => {} });
    try {
        for (const accion of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
            await assert.rejects(
                motor.llamar(accion, {}),
                e => {
                    assert.match(String(e.message), /acción desconocida/, `${accion}: ${e.message}`);
                    return true;
                }
            );
        }
    } finally {
        almacen.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("el conector SMTP exige TLS por defecto", async () => {
    let visto = null;
    class ClienteSmtpFalso {
        constructor(opciones) {
            visto = opciones;
        }
    }
    const conectores = crearConectores({ permisos: null, opciones: { tarjetas: { ClienteSmtp: ClienteSmtpFalso }, base: "/tmp" }, log: () => {} });
    const cuenta = {
        id: "aaaa111122", correo: "ana@juguete.example", tipo: "imap",
        config: { imap: { host: "127.0.0.1", puerto: 143, tls: false, clave: { valor: "x" } }, smtp: { host: "127.0.0.1", puerto: 587, tls: false } }
    };
    await conectores.smtp(cuenta);
    assert.equal(visto.exigirTls, true, "el cliente SMTP sale sin exigir TLS");
    // Y se puede apagar a propósito en la cuenta (solo para pruebas y servidores que no lo dan).
    await conectores.smtp({ ...cuenta, config: { ...cuenta.config, smtp: { ...cuenta.config.smtp, exigirTls: false } } });
    assert.equal(visto.exigirTls, false);
});
