// Las pruebas de la revisión de sincronización, datos y compatibilidad: una por fallo, antes de los arreglos.
//
//   · la cola no manda un correo dos veces (respuesta perdida ni dos pasadas a la vez) y cuenta los intentos;
//   · Gmail no pierde la ventana inicial ni los mensajes cuyos metadatos fallan una vez;
//   · `leer` devuelve Para/Cc, y `buscar` los adjuntos;
//   · `mover` por IMAP deja la fila en la carpeta nueva (COPYUID);
//   · una carpeta renombrada no duplica el correo ni deja carpetas fantasma;
//   · un correo sin asunto guarda el cuerpo;
//   · el IDLE se apaga con CORREO_IDLE=0 y no se reintenta contra un servidor que no lo da;
//   · la caché de adjuntos acierta;
//   · `--carpeta` por nombre encuentra el correo en Gmail;
//   · la conversión desde la web entiende su correo.json;
//   · `parar()` para la sincronización;
//   · y la salida de la CLI no cambia (carpetas, límite de 200, `para`).

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DatabaseSync } from "node:sqlite";

import { abrirAlmacen, VERSION_ESQUEMA } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { clienteGmail } from "../gmail.mjs";
import { escribirCuentas, leerCuentas, normalizarCuenta } from "../cuentas.mjs";
import { AMBITO_MICROSOFT, permisosOAuth } from "../credenciales.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { levantarGmailJuguete } from "./gmail-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));

function almacenTemporal() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-datos-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    return { carpeta, almacen, cerrar: () => { almacen.cerrar(); rmSync(carpeta, { recursive: true, force: true }); } };
}

const IMAP = { id: "aaaa111122", correo: "ana@imap.example", tipo: "imap", nombre: "IMAP", remitentes: [{ name: "", address: "ana@imap.example" }], config: {} };
const GMAIL = { id: "bbbb222233", correo: "ana@gmail.example", tipo: "gmail", nombre: "Gmail", remitentes: [{ name: "", address: "ana@gmail.example" }], config: {} };

/** Un motor con conectores de mentira: `imap(cuenta)` y `gmail(cuenta)` los pone la prueba. */
function motorDePrueba(almacen, { imap = null, gmail = null, smtp = null } = {}) {
    const conectores = {
        imap: async cuenta => (typeof imap === "function" ? imap(cuenta) : imap),
        gmail: cuenta => (typeof gmail === "function" ? gmail(cuenta) : gmail),
        smtp: async cuenta => (typeof smtp === "function" ? smtp(cuenta) : smtp)
    };
    return crearMotor({ almacen, conectores, sincronizador: null, log: () => {} });
}

function sincronizadorDePrueba(almacen, conectores, extra = {}) {
    return crearSincronizador({
        almacen, conectores, log: () => {},
        ventanaDias: 180, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9,
        ...extra
    });
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* 2 y 14. La cola: ni dos envíos, ni dos pasadas, ni filas de más                                                    */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Un SMTP que entrega el mensaje y después falla «por la red»: el caso de la respuesta perdida. */
function smtpQueEntregaYFalla(registro) {
    return {
        async conectar() {},
        async enviar() {
            registro.entregados += 1;
            const e = new Error("se cortó la conexión después de aceptar el mensaje");
            e.temporal = true;
            e.code = "ECONNRESET";
            throw e;
        },
        async cerrar() {}
    };
}

test("un envío que el proveedor acepta y la respuesta se pierde se comprueba en Enviados y no se manda dos veces", async () => {
    const { almacen, cerrar } = almacenTemporal();
    const registro = { entregados: 0 };
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarCarpeta(IMAP.id, { ruta: "Enviados", nombre: "Enviados", uso: "enviados" });
        // El IMAP de juguete de la comprobación: en Enviados está el mensaje, así que el envío **sí** salió.
        const enviados = [];
        const imap = {
            async abrir() {},
            async buscar({ criterio }) {
                return enviados.filter(x => criterio.includes(x)).map((_, i) => i + 1);
            },
            async anadir() { return 1; },
            async cerrar() {}
        };
        const motor = motorDePrueba(almacen, { smtp: smtpQueEntregaYFalla(registro), imap });
        const r = await motor.llamar("enviar", { cuenta: IMAP.id, para: "ana@example.org", asunto: "Hola", texto: "Cuerpo" });
        // El proveedor lo aceptó y la respuesta se perdió: el envío queda **dudoso**, con su Message-ID, para comprobarlo.
        assert.equal(r?.estado, "dudoso", `el envío tenía que quedar dudoso: ${JSON.stringify(r)}`);
        assert.equal(registro.entregados, 1);
        const envio = almacen.envio(r.envio);
        assert.equal(envio.estado, "dudoso");
        // Se busca en Enviados por su Message-ID, que es lo que dice si salió: el juguete ya lo tiene. (En el servicio, la
        // comprobación la vuelve a mirar el reloj a los 30 s; en la prueba se adelanta para no esperar.)
        enviados.push(envio.message_id.replace(/^<|>$/g, ""));
        almacen.guardarEnvio({ ...envio, retiene_hasta: 0 });
        await motor.procesarEnvios();
        assert.equal(registro.entregados, 1, "se volvió a mandar el mismo correo");
        assert.equal(almacen.envio(r.envio).estado, "enviado", "la comprobación no lo dio por enviado");
        assert.equal(almacen.envio(r.envio).comprobado, true, "el envío queda comprobado con el proveedor");
        // Y una vuelta más no lo vuelve a mandar.
        await motor.procesarEnvios();
        assert.equal(registro.entregados, 1);
    } finally {
        cerrar();
    }
});

test("dos pasadas de la cola a la vez no ejecutan la misma orden dos veces", async () => {
    const { almacen, cerrar } = almacenTemporal();
    let ejecutadas = 0;
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarMensaje({
            id: `${IMAP.id}.0123456789.1`, cuenta: IMAP.id, hilo: "h", ruta: "INBOX", uid: 1, asunto: "x", fecha: Date.now(),
            leido: false, carpetas: ["INBOX"], usos: ["entrada"]
        });
        const imap = {
            async abrir() {}, async cerrar() {},
            async marcar() { ejecutadas += 1; await esperar(60); }
        };
        const motor = motorDePrueba(almacen, { imap });
        almacen.encolar({ cuenta: IMAP.id, accion: "marcar", argumentos: { ids: [`${IMAP.id}.0123456789.1`], leido: true }, cuando: 0 });
        await Promise.all([motor.procesarCola(), motor.procesarCola()]);
        assert.equal(ejecutadas, 1, `la orden se ejecutó ${ejecutadas} veces`);
    } finally {
        cerrar();
    }
});

test("la cola cuenta los intentos en la misma fila y no deja filas cerradas", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarMensaje({
            id: `${IMAP.id}.0123456789.1`, cuenta: IMAP.id, hilo: "h", ruta: "INBOX", uid: 1, asunto: "x", fecha: Date.now(),
            leido: false, carpetas: ["INBOX"], usos: ["entrada"]
        });
        const imap = {
            async abrir() {}, async cerrar() {},
            async marcar() {
                const e = new Error("red");
                e.temporal = true;
                throw e;
            }
        };
        const motor = motorDePrueba(almacen, { imap });
        almacen.encolar({ cuenta: IMAP.id, accion: "marcar", argumentos: { ids: [`${IMAP.id}.0123456789.1`], leido: true }, cuando: 0 });
        for (let i = 0; i < 3; i += 1) {
            await motor.procesarCola();
            // El reintento espera un rato: se adelanta el reloj de la fila para volver a pasarla ya.
            almacen.db.prepare("UPDATE cola SET cuando = 0").run();
        }
        const todas = almacen.db.prepare("SELECT * FROM cola").all();
        assert.equal(todas.length, 1, `quedan ${todas.length} filas de una sola orden`);
        assert.equal(todas[0].hecha, null, "la orden se dio por hecha sin conseguirse");
        assert.ok(todas[0].intentos >= 2, `los intentos no suben: ${todas[0].intentos}`);
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* 3 y 4. Gmail: la ventana y los metadatos que fallan                                                                */
/* ---------------------------------------------------------------------------------------------------------------- */

function gmailDeMentira({ ids = ["g1", "g2", "g3"], fallarLista = 0, fallarMetadatos = new Set() } = {}) {
    const estado = { lista: 0, metadatos: 0, historial: 0 };
    return {
        estado,
        api: {
            perfil: async () => ({ historyId: 100, emailAddress: "ana@gmail.example" }),
            etiquetas: async () => [],
            buscar: async () => {
                estado.lista += 1;
                if (estado.lista <= fallarLista) {
                    const e = new Error("500 del proveedor");
                    e.estado = 500;
                    throw e;
                }
                return { messages: ids.map(id => ({ id })) };
            },
            metadatos: async gid => {
                estado.metadatos += 1;
                if (fallarMetadatos.has(gid)) {
                    fallarMetadatos.delete(gid);
                    throw new Error("metadatos caídos");
                }
                return {
                    id: gid, threadId: gid, labelIds: ["INBOX"], internalDate: String(Date.now()),
                    payload: { headers: [{ name: "Subject", value: `Asunto ${gid}` }, { name: "From", value: "Ana <ana@example.org>" }, { name: "To", value: "Ana <ana@example.org>" }] }
                };
            },
            historial: async () => {
                estado.historial += 1;
                return { history: [], historyId: 200 };
            }
        }
    };
}

test("Gmail: si la primera pasada falla, la ventana inicial no se da por traída", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        const { api } = gmailDeMentira({ fallarLista: 1 });
        const conectores = { gmail: () => api, imap: async () => { throw new Error("no"); } };
        const sincro = sincronizadorDePrueba(almacen, conectores);
        await assert.rejects(sincro.sincronizar(GMAIL.id));
        assert.equal(almacen.estado(`gmail:historial:${GMAIL.id}`), null, "el historyId se apuntó sin traer la ventana");
        await sincro.sincronizar(GMAIL.id);
        const filas = almacen.listar({ cuenta: GMAIL.id, n: 50 });
        assert.equal(filas.length, 3, `tras el fallo, la ventana no se recupera: ${filas.length}`);
    } finally {
        cerrar();
    }
});

test("Gmail: un correo cuyos metadatos fallan una vez se recupera en la pasada siguiente", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        const { api } = gmailDeMentira({ fallarMetadatos: new Set(["g2"]) });
        const conectores = { gmail: () => api, imap: async () => { throw new Error("no"); } };
        const sincro = sincronizadorDePrueba(almacen, conectores);
        await sincro.sincronizar(GMAIL.id);
        const primera = almacen.listar({ cuenta: GMAIL.id, n: 50 }).map(f => f.id).sort();
        assert.deepEqual(primera, [`${GMAIL.id}.g.g1`, `${GMAIL.id}.g.g3`], `antes: ${primera}`);
        await sincro.sincronizar(GMAIL.id);
        const segunda = almacen.listar({ cuenta: GMAIL.id, n: 50 }).map(f => f.id).sort();
        assert.deepEqual(segunda, [`${GMAIL.id}.g.g1`, `${GMAIL.id}.g.g2`, `${GMAIL.id}.g.g3`], `después: ${segunda}`);
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* 5 y 6. Para/Cc y adjuntos en la copia                                                                              */
/* ---------------------------------------------------------------------------------------------------------------- */

test("leer devuelve Para y Cc, de IMAP y de Gmail", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarCuenta(GMAIL);
        const motor = motorDePrueba(almacen, {
            imap: {
                async abrir() {}, async cerrar() {},
                async fuente() {
                    return Buffer.from("From: Ana <ana@example.org>\r\nTo: Ana <ana@imap.example>\r\nCc: Luis <luis@example.org>\r\nSubject: Hola\r\nDate: Mon, 02 Nov 2026 10:00:00 +0100\r\nMessage-ID: <m1@x>\r\nContent-Type: text/plain\r\n\r\nCuerpo\r\n");
                }
            },
            gmail: { async fuente() { return Buffer.from("From: Ana <ana@example.org>\r\nTo: Ana <ana@gmail.example>\r\nSubject: Hola\r\nContent-Type: text/plain\r\n\r\nCuerpo\r\n"); } }
        });
        // Las filas, como las guarda el sincronizador: la cabecera cruda.
        almacen.guardarMensaje({
            id: `${IMAP.id}.0123456789.1`, cuenta: IMAP.id, hilo: "h", ruta: "INBOX", uid: 1, asunto: "Hola", fecha: Date.now(),
            para: "Ana <ana@imap.example>", cc: "Luis <luis@example.org>", carpetas: ["INBOX"], usos: ["entrada"]
        });
        almacen.guardarMensaje({
            id: `${GMAIL.id}.g.g1`, cuenta: GMAIL.id, hilo: "g1", gid: "g1", asunto: "Hola", fecha: Date.now(),
            para: "Ana <ana@gmail.example>", carpetas: ["INBOX"], usos: ["entrada"]
        });
        const imap = await motor.llamar("leer", { id: `${IMAP.id}.0123456789.1` });
        assert.match(String(imap.para), /ana@imap\.example/, `Para de IMAP: ${JSON.stringify(imap.para)}`);
        assert.match(String(imap.cc), /luis@example\.org/, `Cc de IMAP: ${JSON.stringify(imap.cc)}`);
        const gmail = await motor.llamar("leer", { id: `${GMAIL.id}.g.g1` });
        assert.match(String(gmail.para), /ana@gmail\.example/, `Para de Gmail: ${JSON.stringify(gmail.para)}`);
    } finally {
        cerrar();
    }
});

test("buscar dice qué adjuntos tiene un correo", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        almacen.guardarMensaje({
            id: `${GMAIL.id}.g.g4`, cuenta: GMAIL.id, hilo: "g4", gid: "g4", asunto: "Boletín", fecha: Date.now(),
            carpetas: ["INBOX"], usos: ["entrada"], con_adjuntos: 1,
            adjuntos: [{ indice: 0, nombre: "octubre.pdf", tipo: "application/pdf", tamano: 1200 }]
        });
        const motor = motorDePrueba(almacen, {});
        const r = await motor.llamar("buscar", {});
        assert.equal(r[0].adjuntos?.length, 1, `sin adjuntos en la búsqueda: ${JSON.stringify(r[0])}`);
        assert.equal(r[0].adjuntos[0].nombre, "octubre.pdf");
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* 7 y 8. IMAP: mover y carpetas que cambian                                                                          */
/* ---------------------------------------------------------------------------------------------------------------- */

test("mover por IMAP deja la fila apuntando a la carpeta nueva", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarCarpeta(IMAP.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada", uid_validez: 1, uid_next: 3 });
        almacen.guardarCarpeta(IMAP.id, { ruta: "Archivo", nombre: "Archivo", uso: "archivo", uid_validez: 2, uid_next: 10 });
        almacen.guardarMensaje({
            id: `${IMAP.id}.0123456789.1`, cuenta: IMAP.id, hilo: "h", ruta: "INBOX", uid: 1, asunto: "x", fecha: Date.now(),
            leido: true, carpetas: ["INBOX"], usos: ["entrada"]
        });
        const imap = {
            async abrir() {}, async cerrar() {},
            async mover(uids, destino) {
                assert.deepEqual(uids, [1]);
                assert.equal(destino, "Archivo");
                return { uidValidez: 2, origen: [1], destino: [7] };
            }
        };
        const motor = motorDePrueba(almacen, { imap });
        const r = await motor.llamar("mover", { ids: [`${IMAP.id}.0123456789.1`], destino: "Archivo" });
        assert.deepEqual(r.errores, [], JSON.stringify(r));
        const f = almacen.mensaje(`${IMAP.id}.0123456789.1`);
        assert.equal(f.ruta, "Archivo", `la fila sigue en ${f.ruta}`);
        assert.equal(f.uid, 7, `la fila sigue con uid ${f.uid}`);
        assert.deepEqual(f.carpetas, ["Archivo"]);
    } finally {
        cerrar();
    }
});

test("una carpeta renombrada no duplica el correo ni deja la carpeta vieja", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarCarpeta(IMAP.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada", uid_validez: 1, uid_next: 2 });
        almacen.guardarCarpeta(IMAP.id, { ruta: "Archivo", nombre: "Archivo", uso: "archivo", uid_validez: 2, uid_next: 5 });
        almacen.guardarMensaje({
            id: `${IMAP.id}.aaaa111111.1`, cuenta: IMAP.id, hilo: "h", ruta: "Archivo", uid: 1, asunto: "x", fecha: Date.now(),
            leido: true, carpetas: ["Archivo"], usos: ["archivo"]
        });
        const carpetas = [
            { ruta: "INBOX", nombre: "INBOX", separador: "/", atributos: ["\\Inbox"] },
            { ruta: "Archivo", nombre: "Archivo", separador: "/", atributos: ["\\Archive"] }
        ];
        const imap = {
            async carpetas() { return carpetas; },
            async abrir(ruta) { return { uidValidez: ruta === "INBOX" ? 1 : 3, uidNext: ruta === "INBOX" ? 2 : 5, existencias: 1 }; },
            async buscar() { return []; },
            async traer() { return []; },
            async cerrar() {}
        };
        const sincro = sincronizadorDePrueba(almacen, { imap: async () => imap, gmail: () => { throw new Error("no"); } });
        await sincro.sincronizar(IMAP.id);
        // El servidor renombra «Archivo» → «Archivo viejo» (misma numeración, otro nombre).
        carpetas[1] = { ruta: "Archivo viejo", nombre: "Archivo viejo", separador: "/", atributos: ["\\Archive"] };
        await sincro.sincronizar(IMAP.id);
        const filas = almacen.listar({ cuenta: IMAP.id, n: 50 });
        const deArchivo = filas.filter(f => f.carpetas?.includes("Archivo"));
        assert.equal(deArchivo.length, 0, `queda la carpeta vieja: ${JSON.stringify(filas.map(f => f.carpetas))}`);
        const rutas = almacen.carpetas(IMAP.id).map(c => c.ruta);
        assert.equal(rutas.includes("Archivo"), false, `carpeta fantasma: ${JSON.stringify(rutas)}`);
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* 9, 10, 11 y 15. Detalles de la sincronización                                                                      */
/* ---------------------------------------------------------------------------------------------------------------- */

test("un correo sin asunto guarda el cuerpo (y no se reintenta para siempre)", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarCarpeta(IMAP.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada", uid_validez: 1, uid_next: 2 });
        almacen.guardarMensaje({
            id: `${IMAP.id}.0123456789.1`, cuenta: IMAP.id, hilo: "h", ruta: "INBOX", uid: 1, asunto: "", fecha: Date.now(),
            leido: true, carpetas: ["INBOX"], usos: ["entrada"]
        });
        const imap = {
            async abrir() {}, async cerrar() {},
            async fuente() { return Buffer.from("From: Ana <ana@example.org>\r\nTo: ana@imap.example\r\nContent-Type: text/plain\r\n\r\nSin asunto, con cuerpo\r\n"); }
        };
        const sincro = sincronizadorDePrueba(almacen, { imap: async () => imap, gmail: () => { throw new Error("no"); } });
        await sincro.bajarCuerpos(IMAP);
        const f = almacen.mensaje(`${IMAP.id}.0123456789.1`);
        assert.equal(f.cuerpo_ok, true, "el cuerpo no se guardó");
        assert.match(String(f.cuerpo_texto), /Sin asunto/);
    } finally {
        cerrar();
    }
});

test("con CORREO_IDLE=0 no se vigila ninguna cuenta, y sin IDLE no se reintenta", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        let conexiones = 0;
        const imap = {
            capacidades: new Set(),
            async abrir() {}, async cerrar() {},
            async vigilar() {
                conexiones += 1;
                throw new Error("El servidor IMAP no anuncia IDLE");
            },
            async buscar() { return []; },
            async traer() { return []; },
            async carpetas() { return []; }
        };
        const sincro = sincronizadorDePrueba(almacen, { imap: async () => imap, gmail: () => { throw new Error("no"); } }, { conIdle: false, cadaMs: 1e9 });
        await sincro.arrancar();
        await esperar(120);
        sincro.parar();
        assert.equal(conexiones, 0, "con conIdle:false se vigiló igual");
    } finally {
        cerrar();
    }
});

test("la caché de adjuntos acierta al segundo intento", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        const contenido = Buffer.from("soy un PDF");
        const ruta = almacen.guardarContenido(contenido);
        const nombre = ruta.split("/").pop();
        const leido = almacen.leerContenido(nombre);
        assert.ok(leido, "la caché no devuelve lo guardado");
        assert.equal(leido.toString(), "soy un PDF");
    } finally {
        cerrar();
    }
});

test("parar() para la sincronización de verdad", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        let pasadas = 0;
        const imap = {
            async carpetas() { pasadas += 1; return []; },
            async abrir() { return { uidValidez: 1, uidNext: 1 }; },
            async buscar() { return []; },
            async traer() { return []; },
            async cerrar() {}
        };
        const sincro = sincronizadorDePrueba(almacen, { imap: async () => imap, gmail: () => { throw new Error("no"); } }, { cadaMs: 25 });
        await sincro.arrancar();
        await esperar(80);
        sincro.parar();
        const antes = pasadas;
        await esperar(120);
        assert.equal(pasadas, antes, `siguió sincronizando tras parar: ${antes} → ${pasadas}`);
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* 12 y 13. Búsqueda por nombre de carpeta y conversión desde la web                                                    */
/* ---------------------------------------------------------------------------------------------------------------- */

test("buscar por el nombre de una etiqueta encuentra el correo", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        almacen.guardarCarpeta(GMAIL.id, { ruta: "Label_1", nombre: "Facturas", separador: "/" });
        almacen.guardarMensaje({
            id: `${GMAIL.id}.g.g1`, cuenta: GMAIL.id, hilo: "g1", gid: "g1", asunto: "Banco", fecha: Date.now(),
            carpetas: ["INBOX", "Label_1"], usos: ["entrada"]
        });
        const motor = motorDePrueba(almacen, {});
        const porNombre = await motor.llamar("buscar", { carpeta: "Facturas" });
        assert.equal(porNombre.length, 1, `por nombre de etiqueta: ${JSON.stringify(porNombre)}`);
        const porUso = await motor.llamar("buscar", { carpeta: "Recibidos" });
        assert.equal(porUso.length, 1, `por «Recibidos»: ${JSON.stringify(porUso)}`);
    } finally {
        cerrar();
    }
});

test("el permiso de Google manda el cliente de la variable, no «[object Object]»", async () => {
    const antes = process.env.GOOGLE_OAUTH_CLIENT_ID;
    process.env.GOOGLE_OAUTH_CLIENT_ID = "cliente-de-la-variable";
    const original = globalThis.fetch;
    const cuerpos = [];
    globalThis.fetch = async (url, opciones) => {
        cuerpos.push(Object.fromEntries(opciones.body));
        return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: "tok-de-juguete", expires_in: 3600 }) };
    };
    try {
        const cuenta = {
            id: "aa11", correo: "ana@gmail.example",
            config: { oauth: {
                proveedor: "google", cliente: { variable: "GOOGLE_OAUTH_CLIENT_ID" },
                secreto: { valor: "secreto-de-juguete" }, refresco: { valor: "refresco-de-juguete" }
            } }
        };
        const permisos = permisosOAuth({ base: "/no/existe", log: () => {} });
        assert.equal(await permisos.tokenDe(cuenta), "tok-de-juguete");
        assert.equal(cuerpos[0].client_id, "cliente-de-la-variable", JSON.stringify(cuerpos[0]));
        assert.equal(cuerpos[0].client_secret, "secreto-de-juguete");
    } finally {
        globalThis.fetch = original;
        if (antes === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_ID;
        else process.env.GOOGLE_OAUTH_CLIENT_ID = antes;
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* 16. La salida de la CLI                                                                                            */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Un socket de juguete que contesta por acción (`respuestas[accion]`) y apunta lo que le piden. */
function socketDeJuguete(respuestas) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-cli-"));
    const ruta = join(carpeta, "correo.sock");
    const pedidas = [];
    const servidor = createServer(s => {
        s.setEncoding("utf8");
        s.on("data", datos => {
            if (!datos.includes("\n")) return;
            const peticion = JSON.parse(datos.slice(0, datos.indexOf("\n")));
            pedidas.push(peticion);
            const resultado = typeof respuestas === "function" ? respuestas(peticion) : (respuestas[peticion.accion] ?? null);
            s.end(`${JSON.stringify({ ok: true, resultado })}\n`);
        });
    });
    return {
        ruta,
        pedidas,
        cerrar: () => { servidor.close(); rmSync(carpeta, { recursive: true, force: true }); },
        escuchar: () => new Promise(r => servidor.listen(ruta, r))
    };
}

const CUENTA_DE_JUEGO = { id: "bbbb222233", correo: "ana@gmail.example", tipo: "gmail", estado: "al día", remitentes: [] };

const RAIZ = join(import.meta.dirname, "..", "..", "..", "..");
const CLI = join(RAIZ, "kit", "correo-cliente", "correo.mjs");

function corre(args, entorno) {
    return new Promise(resolver => {
        const p = spawn(process.execPath, [CLI, ...args], {
            env: { ...process.env, CORREO_FIRMA: "prueba.x", ...entorno },
            stdio: ["ignore", "pipe", "pipe"]
        });
        let salida = "";
        let error = "";
        p.stdout.on("data", d => (salida += d));
        p.stderr.on("data", d => (error += d));
        p.on("close", codigo => resolver({ codigo, salida, error }));
    });
}

test("un cuentas.json con la forma equivocada no pasa por «sin cuentas»: se avisa", () => {
    // Lo que mandaba instalar el paso 3 del despliegue: el array de la conversión, tal cual. El servidor leía
    // `datos?.cuentas` (que no está en un array) y se quedaba con cero cuentas y cero avisos (despliegue, problema 1).
    const carpeta = mkdtempSync(join(tmpdir(), "cuentas-"));
    const ruta = join(carpeta, "cuentas.json");
    try {
        writeFileSync(ruta, JSON.stringify([{ id: "abc123", correo: "ana@gmail.example", tipo: "imap" }], null, 2));
        const lista = leerCuentas(ruta);
        assert.equal(lista.cuentas.length, 0);
        assert.match(lista.avisos.join(" "), /lista de cuentas/);

        // Un objeto sin `cuentas` tampoco es «sin cuentas»: es un archivo que no vale.
        writeFileSync(ruta, JSON.stringify({ version: 1 }));
        const sinLista = leerCuentas(ruta);
        assert.equal(sinLista.cuentas.length, 0);
        assert.match(sinLista.avisos.join(" "), /«cuentas»/);

        // Y la forma buena, la que escribe `escribirCuentas` (la que tiene que usar el paso 3), se lee entera y callada.
        escribirCuentas(ruta, [{ id: "abc123", correo: "ana@gmail.example", tipo: "imap" }]);
        const bien = leerCuentas(ruta);
        assert.equal(bien.cuentas.length, 1);
        assert.deepEqual(bien.avisos, []);
    } finally {
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("buscar sin cuenta mezcla TODAS las cuentas: la primera no se come el límite", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarCuenta(GMAIL);
        // La cuenta IMAP tiene cinco correos y la de Gmail uno, el más nuevo de todos. Con límite 3, el de Gmail tiene que salir:
        // antes, la primera cuenta llenaba el límite y a la segunda se le pedían 0 filas, así que su correo no se veía nunca.
        const base = 1_700_000_000_000;
        for (let i = 0; i < 5; i++) {
            almacen.guardarMensaje({
                id: `${IMAP.id}.0123456789.${i + 1}`, cuenta: IMAP.id, hilo: `m${i}`, ruta: "INBOX", uid: i + 1,
                asunto: `IMAP ${i}`, fecha: base + i * 1000, carpetas: ["INBOX"], usos: ["entrada"]
            });
        }
        almacen.guardarMensaje({
            id: `${GMAIL.id}.g.gnuevo`, cuenta: GMAIL.id, hilo: "g", gid: "gnuevo", asunto: "Gmail nuevo",
            fecha: base + 60_000, carpetas: ["INBOX"], usos: ["entrada"]
        });
        const motor = motorDePrueba(almacen);
        const correos = await motor.llamar("buscar", { limite: 3 });
        assert.equal(correos.length, 3, JSON.stringify(correos));
        assert.equal(correos[0].asunto, "Gmail nuevo", `la cuenta de Gmail no se consultó: ${JSON.stringify(correos.map(c => c.asunto))}`);
        assert.deepEqual(correos.slice(1).map(c => c.asunto), ["IMAP 4", "IMAP 3"]);
        // Y el total cuenta las dos.
        const conTotal = await motor.llamar("buscar", { limite: 3, con_total: true });
        assert.equal(conTotal.total, 6, JSON.stringify(conTotal));
        // Con `--cuenta`, solo la que se pide (y ahí el límite es suyo).
        const soloImap = await motor.llamar("buscar", { cuenta: "ana@imap.example", limite: 3 });
        assert.deepEqual(soloImap.map(c => c.asunto), ["IMAP 4", "IMAP 3", "IMAP 2"]);
    } finally {
        cerrar();
    }
});

test("la base nace con `auto_vacuum` incremental y el esquema versionado", () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-esquema-"));
    const ruta = join(carpeta, "correo.db");
    let almacen = abrirAlmacen({ ruta, log: () => {} });
    try {
        // En una base nueva, `auto_vacuum = INCREMENTAL` (2) queda escrito en la cabecera desde el primer arranque.
        assert.equal(almacen.db.prepare("PRAGMA auto_vacuum").get().auto_vacuum, 2, "la base tiene que nacer con auto_vacuum incremental");
        assert.equal(VERSION_ESQUEMA, 12, "esta compilación escribe la versión 12 del esquema (los ids c_, la idempotencia por acción, los testigos OAuth, el c_ por cuenta, lo que el proveedor aceptó en los envíos, el alfabeto de los c_, la Idempotency-Key atada a su envío y la clave apuntada en el envío, el Reply-To de cada correo, las cabeceras ya guardadas en claro, y el cuerpo aparte en mensajes_cuerpo con el índice FTS5 de palabras)");
        assert.equal(almacen.db.prepare("PRAGMA user_version").get().user_version, VERSION_ESQUEMA, "el esquema se versiona");
    } finally {
        almacen.cerrar();
    }
    // Y al volver a abrirla no se migra nada (ya está al día) y el modo sigue siendo el mismo.
    const avisos = [];
    almacen = abrirAlmacen({ ruta, log: (mensaje, extra) => avisos.push({ mensaje, extra }) });
    try {
        assert.equal(almacen.db.prepare("PRAGMA user_version").get().user_version, VERSION_ESQUEMA);
        assert.equal(almacen.db.prepare("PRAGMA auto_vacuum").get().auto_vacuum, 2);
        assert.deepEqual(avisos, [], `una base al día no tiene nada que avisar: ${JSON.stringify(avisos)}`);
    } finally {
        almacen.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("una base de antes (sin versión y sin auto_vacuum) se migra una vez y avisa de lo del VACUUM", () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-esquema-viejo-"));
    const ruta = join(carpeta, "correo.db");
    // La base que dejó la primera prueba: tablas, versión 0 y sin auto_vacuum (como la creaba el código de antes).
    const vieja = new DatabaseSync(ruta);
    // Con las columnas que necesitan los índices del esquema, para que `CREATE INDEX IF NOT EXISTS` valga: la base vieja era la de
    // antes, con las mismas tablas pero sin versión ni `auto_vacuum`.
    vieja.exec(`
        CREATE TABLE cuentas (id TEXT PRIMARY KEY);
        CREATE TABLE mensajes (cuenta TEXT, fecha INTEGER, hilo TEXT, ruta TEXT, uid INTEGER, gid TEXT,
                               en_bandeja INTEGER, en_papelera INTEGER, en_spam INTEGER);
        INSERT INTO cuentas (id) VALUES ('aa11');
    `);
    vieja.close();
    const avisos = [];
    const log = (mensaje, extra) => avisos.push({ mensaje, extra });
    let almacen = abrirAlmacen({ ruta, log });
    try {
        assert.equal(almacen.db.prepare("PRAGMA user_version").get().user_version, VERSION_ESQUEMA, "la base vieja se queda en la versión del esquema");
        assert.ok(avisos.some(a => /esquema de la base migrado/.test(a.mensaje)), JSON.stringify(avisos));
        // Los datos siguen ahí y `auto_vacuum` no se puede cambiar sin `VACUUM`: se avisa, no se finge que está.
        assert.equal(almacen.db.prepare("SELECT COUNT(*) AS n FROM cuentas").get().n, 1);
        assert.ok(avisos.some(a => /auto_vacuum/.test(a.mensaje)), JSON.stringify(avisos));
    } finally {
        almacen.cerrar();
    }
    const segunda = [];
    almacen = abrirAlmacen({ ruta, log: (mensaje, extra) => segunda.push({ mensaje, extra }) });
    try {
        assert.ok(!segunda.some(a => /esquema de la base migrado/.test(a.mensaje)), `no se migra dos veces: ${JSON.stringify(segunda)}`);
    } finally {
        almacen.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* 12. La sincronización de Gmail: los 404, el corte por maxInicial y el 401                                           */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Un mensaje de Gmail con la forma que lee `filaDeGmail`. */
const MENSAJE_GMAIL = gid => ({
    id: gid, threadId: gid, labelIds: ["INBOX", "UNREAD"], internalDate: String(1_700_000_000_000), snippet: `cuerpo ${gid}`,
    payload: {
        headers: [
            { name: "From", value: "Ana <ana@example.org>" },
            { name: "To", value: "ana@gmail.example" },
            { name: "Subject", value: `Asunto ${gid}` },
            { name: "Date", value: "Mon, 02 Nov 2026 10:00:00 +0100" },
            { name: "Message-ID", value: `<${gid}@example.org>` }
        ]
    }
});

test("los metadatos que dan 404 (correo borrado) no se reencolan en gmail:pendientes; los demás, sí", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        const gmail = {
            perfiles: () => ({ emailAddress: GMAIL.correo, historyId: "500" }),
            perfil: async () => ({ emailAddress: GMAIL.correo, historyId: "500" }),
            etiquetas: async () => [],
            buscar: async () => ({ messages: [{ id: "a" }, { id: "b" }] }),
            metadatos: async gid => {
                if (gid === "a") throw Object.assign(new Error("Requested entity was not found."), { estado: 404 });
                if (gid === "b") throw Object.assign(new Error("backend error"), { estado: 503 });
                return MENSAJE_GMAIL(gid);
            }
        };
        const sincro = sincronizadorDePrueba(almacen, { gmail: () => gmail });
        try {
            await sincro.sincronizar(GMAIL.id);
            assert.deepEqual(almacen.estado(`gmail:pendientes:${GMAIL.id}`, []), ["b"],
                "un 404 (correo borrado) no se reencola; un 503 sí");
            // Sin corte: la pasada acaba y sí apunta el historyId.
            assert.equal(almacen.estado(`gmail:historial:${GMAIL.id}`), "500");
            assert.equal(almacen.estado(`gmail:inicial-cortada:${GMAIL.id}`), null);
        } finally {
            sincro.parar();
        }
    } finally {
        cerrar();
    }
});

test("los pendientes que ya no están (404) salen de la cola en la pasada siguiente", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        almacen.ponerEstado(`gmail:historial:${GMAIL.id}`, "400");
        almacen.ponerEstado(`gmail:pendientes:${GMAIL.id}`, ["x", "y"]);
        const gmail = {
            perfil: async () => ({ emailAddress: GMAIL.correo, historyId: "500" }),
            etiquetas: async () => [],
            historial: async () => ({ history: [], historyId: "500" }),
            metadatos: async gid => {
                if (gid === "x") throw Object.assign(new Error("Requested entity was not found."), { estado: 404 });
                return MENSAJE_GMAIL(gid);
            }
        };
        const sincro = sincronizadorDePrueba(almacen, { gmail: () => gmail });
        try {
            await sincro.sincronizar(GMAIL.id);
            assert.deepEqual(almacen.estado(`gmail:pendientes:${GMAIL.id}`, []), [],
                "el que dio 404 se queda en la cola para siempre");
            assert.ok(almacen.mensaje(`${GMAIL.id}.g.y`), "el que sí estaba no se guardó");
        } finally {
            sincro.parar();
        }
    } finally {
        cerrar();
    }
});

test("si la primera pasada de Gmail corta por maxInicial, no apunta el historyId y lo avisa", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        const gmail = {
            perfil: async () => ({ emailAddress: GMAIL.correo, historyId: "500" }),
            etiquetas: async () => [],
            buscar: async ({ pageToken }) => pageToken === undefined
                ? { messages: [{ id: "m1" }, { id: "m2" }], nextPageToken: "p2" }
                : { messages: [{ id: "m3" }, { id: "m4" }] },
            metadatos: async gid => MENSAJE_GMAIL(gid)
        };
        const avisos = [];
        const sincro = sincronizadorDePrueba(almacen, { gmail: () => gmail }, {
            maxInicial: 2,
            log: (mensaje, extra) => avisos.push({ mensaje, extra })
        });
        try {
            await sincro.sincronizar(GMAIL.id);
            // Se bajaron los dos de la primera página y quedaba más: el historyId NO se apunta (lo que falta no se perdería).
            assert.equal(almacen.estado(`gmail:historial:${GMAIL.id}`), null, "con la ventana a medias, el historyId no se apunta");
            const marca = almacen.estado(`gmail:inicial-cortada:${GMAIL.id}`);
            assert.deepEqual({ traidos: marca?.traidos, maxInicial: marca?.maxInicial }, { traidos: 2, maxInicial: 2 }, JSON.stringify(marca));
            assert.ok(avisos.some(a => /MAX_INICIAL/.test(a.mensaje) && a.extra?.correos === 2 && a.extra?.maxInicial === 2), JSON.stringify(avisos));
            assert.ok(sincro.salud()[GMAIL.id].inicialCortada, "no se ve en /salud");
            // La pasada siguiente vuelve a empezar la ventana (sin duplicar) y, cuando cabe entera, sí apunta el historyId y quita
            // la marca.
            gmail.buscar = async () => ({ messages: [{ id: "m1" }, { id: "m2" }] });
            await sincro.sincronizar(GMAIL.id);
            assert.equal(almacen.estado(`gmail:historial:${GMAIL.id}`), "500");
            assert.equal(almacen.estado(`gmail:inicial-cortada:${GMAIL.id}`), null, "la marca se queda puesta");
            assert.equal(almacen.listar({ cuenta: GMAIL.id, n: 50 }).length, 2, "se duplicaron los mensajes de la ventana");
        } finally {
            sincro.parar();
        }
    } finally {
        cerrar();
    }
});

test("un 401 de Gmail fuerza la renovación del token y se reintenta una vez", async () => {
    const gmail = await levantarGmailJuguete({ cuentas: [{ token: "bueno", correo: "juguete@example.org", mensajes: [] }] });
    try {
        const pedidos = [];
        // Como el de verdad: el token «vigente» cambia cuando se fuerza la renovación, y después `token()` da el nuevo.
        let vigente = "caducado";
        const cliente = clienteGmail({
            base: `http://127.0.0.1:${gmail.puerto}`,
            token: forzar => {
                pedidos.push(Boolean(forzar));
                if (forzar) vigente = "bueno";
                return vigente;
            },
            log: () => {}
        });
        const perfil = await cliente.perfil();
        assert.equal(perfil.emailAddress, "juguete@example.org");
        // Dos peticiones: la del token que teníamos (401) y la de después, con la renovación forzada en medio.
        assert.deepEqual(pedidos.slice(0, 2), [false, true], `no se forzó la renovación: ${JSON.stringify(pedidos)}`);
        const perfiles = gmail.estado.llamadas.filter(l => l.ruta.endsWith("/profile"));
        assert.equal(perfiles.length, 2, JSON.stringify(gmail.estado.llamadas));
        assert.deepEqual(perfiles.map(l => l.token), [false, true]);
    } finally {
        await gmail.cerrar();
    }
});

test("un cambio de UIDVALIDITY vuelve a traer la carpeta pero no anuncia cada correo como nuevo", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        let validez = 1;
        const imap = {
            async carpetas() { return [{ ruta: "INBOX", nombre: "INBOX", atributos: ["\\Inbox"], separador: "/" }]; },
            async abrir() { return { uidValidez: validez, uidNext: 100 }; },
            async buscar() { return [1, 2, 3]; },
            async traer(uids) {
                return uids.map(uid => ({
                    uid, flags: [], tamano: 10, fecha: 1_700_000_000_000 + uid,
                    cabeceras: { from: "Ana <ana@example.org>", to: "ana@imap.example", subject: `s${uid}`, message_id: `<${uid}@x>` }
                }));
            },
            async cerrar() { }
        };
        const sincro = sincronizadorDePrueba(almacen, { imap: async () => imap });
        try {
            await sincro.sincronizar(IMAP.id);
            const nuevos = () => almacen.eventos({ desde: 0, limite: 200 }).filter(e => e.tipo === "correo_nuevo").length;
            assert.equal(nuevos(), 1, "la primera vez sí es correo nuevo (un evento con los tres)");
            // El servidor cambia la numeración: los mismos tres correos, con UID nuevos. Se vuelven a traer (los de antes no valen),
            // pero no son «nuevo» otra vez: antes eran hasta 3.000 eventos de golpe.
            validez = 2;
            await sincro.sincronizar(IMAP.id);
            assert.equal(nuevos(), 1, "el cambio de numeración anunció los correos como nuevos otra vez");
            assert.equal(almacen.listar({ cuenta: IMAP.id, n: 50 }).length, 3, "la carpeta no se volvió a traer");
            assert.equal(almacen.carpetas(IMAP.id).find(c => c.ruta === "INBOX").uid_validez, 2);
        } finally {
            sincro.parar();
        }
    } finally {
        cerrar();
    }
});
