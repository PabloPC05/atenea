// Las pruebas de lo que abrieron los arreglos (comprobación del PR #80): una por fallo, antes del arreglo.
//
//   A1. `mover` por IMAP no deja el correo dos veces en la copia (la pasada siguiente lo adopta, no lo duplica);
//   A2. un envío que falla con la cola ocupada sí se apunta (sin_confirmar), no se lanza en crudo;
//   A3. el socket no se queda sin plazas con conexiones que no cierran ni con flujos de eventos;
//   A4. `leer` con `marcar_leido` por el socket pide lo mismo que `marcar` en el panel;
//   A5. el `Cc` de Gmail no se pierde;
//   A6. `correo adjunto --archivos` funciona con el entorno de la caja (sin `ARCHIVOS_DIR`);
//   B1. los envíos `sin_confirmar` se pueden ver y descartar (no solo contar);
//   B2. `correo carpetas` en Gmail da el nombre humano («Recibidos»), como en main;
//   B3. la caché de adjuntos se lee una vez, no dos;
//   C1. una respuesta grande no se corta si el que lee se atasca más que `colgarMs` (el reloj empieza cuando la respuesta ha
//       salido, y cada conexión tiene un tope duro).

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

import { abrirAlmacen } from "../almacen.mjs";
import { crearMotor } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";

const CLAVE = "clave-interna-de-juguete-para-los-arreglos-0123456789";
const esperar = ms => new Promise(r => setTimeout(r, ms));
const temporal = prefijo => mkdtempSync(join(tmpdir(), prefijo));

function almacenTemporal() {
    const carpeta = temporal("correo-arreglos-");
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    return { carpeta, almacen, cerrar: () => { almacen.cerrar(); rmSync(carpeta, { recursive: true, force: true }); } };
}

const IMAP = { id: "aaaa111122", correo: "ana@imap.example", tipo: "imap", nombre: "IMAP", remitentes: [{ name: "", address: "ana@imap.example" }], config: {} };
const GMAIL = { id: "bbbb222233", correo: "ana@gmail.example", tipo: "gmail", nombre: "Gmail", remitentes: [{ name: "", address: "ana@gmail.example" }], config: {} };

function motorDePrueba(almacen, { imap = null, gmail = null, smtp = null } = {}) {
    const conectores = {
        imap: async () => (typeof imap === "function" ? imap() : imap),
        gmail: () => (typeof gmail === "function" ? gmail() : gmail),
        smtp: async () => (typeof smtp === "function" ? smtp() : smtp)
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
/* A1. Mover por IMAP no puede dejar el correo dos veces                                                              */
/* ---------------------------------------------------------------------------------------------------------------- */

test("A1: mover a una carpeta ya sincronizada no duplica el correo en la copia", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarCarpeta(IMAP.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada", uid_validez: 1, uid_next: 3 });
        almacen.guardarCarpeta(IMAP.id, { ruta: "Archivo", nombre: "Archivo", uso: "archivo", uid_validez: 2, uid_next: 1 });
        almacen.guardarMensaje({
            id: `${IMAP.id}.0123456789.1`, cuenta: IMAP.id, hilo: "<uno@x>", message_id: "<uno@x>", ruta: "INBOX", uid: 1,
            asunto: "Uno", fecha: Date.now(), leido: true, carpetas: ["INBOX"], usos: ["entrada"]
        });
        const imap = {
            async abrir() {}, async cerrar() {},
            async mover(uids, destino) {
                assert.deepEqual(uids, [1]);
                assert.equal(destino, "Archivo");
                return { uidValidez: 2, origen: [1], destino: [2] };
            }
        };
        const motor = motorDePrueba(almacen, { imap });
        const r = await motor.llamar("mover", { ids: [`${IMAP.id}.0123456789.1`], destino: "Archivo" });
        assert.deepEqual(r.errores, [], JSON.stringify(r));

        // La pasada siguiente ve el UID 2 en Archivo, que ya está en la copia con el id de antes.
        const sincro = sincronizadorDePrueba(almacen, {
            imap: async () => ({
                async carpetas() {
                    return [
                        { ruta: "INBOX", nombre: "INBOX", separador: "/", atributos: ["\\Inbox"] },
                        { ruta: "Archivo", nombre: "Archivo", separador: "/", atributos: ["\\Archive"] }
                    ];
                },
                async abrir(ruta) { return ruta === "INBOX" ? { uidValidez: 1, uidNext: 3 } : { uidValidez: 2, uidNext: 3 }; },
                async buscar(p) {
                    if (p?.criterio === "ALL") return [2];
                    return p?.uids ? [2] : [];
                },
                async traer(uids) {
                    return uids.map(uid => ({
                        uid, flags: ["\\Seen"], fecha: Date.now(),
                        cabeceras: { subject: "Uno", from: "Ana <ana@example.org>", "message-id": "<uno@x>" }
                    }));
                },
                async cerrar() {}
            }),
            gmail: () => { throw new Error("no"); }
        });
        await sincro.sincronizar(IMAP.id);
        const filas = almacen.listar({ cuenta: IMAP.id, n: 50 });
        const unos = filas.filter(f => f.asunto === "Uno");
        assert.equal(unos.length, 1, `el mismo correo está ${unos.length} veces: ${JSON.stringify(filas.map(f => `${f.id} ${f.asunto}`))}`);
        assert.equal(filas.length, 1, `la copia tiene ${filas.length} correos: ${JSON.stringify(filas.map(f => f.id))}`);
        const fila = almacen.mensaje(unos[0].id);
        assert.equal(fila.ruta, "Archivo", `la fila sigue en ${fila.ruta}`);
        assert.equal(fila.uid, 2, `la fila sigue con el uid ${fila.uid}`);
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* A2. Un envío con la cola pasando no puede quedarse sin apuntar                                                     */
/* ---------------------------------------------------------------------------------------------------------------- */

test("A2: un envío que falla mientras la cola está pasando se apunta como dudoso, con su Message-ID", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        almacen.guardarMensaje({
            id: `${IMAP.id}.0123456789.1`, cuenta: IMAP.id, hilo: "h", ruta: "INBOX", uid: 1, asunto: "x", fecha: Date.now(),
            leido: false, carpetas: ["INBOX"], usos: ["entrada"]
        });
        // Una orden en la cola que tarda: mientras, el usuario manda un correo y el SMTP se corta.
        const imapLento = { async abrir() {}, async cerrar() {}, async marcar() { await esperar(250); } };
        let entregas = 0;
        const smtp = {
            async conectar() {},
            async enviar() {
                entregas += 1;
                const e = new Error("el SMTP no contesta");
                e.temporal = true;
                e.code = "ETIMEDOUT";
                throw e;
            },
            async cerrar() {}
        };
        const motor = motorDePrueba(almacen, { imap: imapLento, smtp });
        almacen.encolar({ cuenta: IMAP.id, accion: "marcar", argumentos: { ids: [`${IMAP.id}.0123456789.1`], leido: true }, cuando: 0 });
        const pasada = motor.procesarCola();
        await esperar(30);
        const r = await motor.llamar("enviar", { cuenta: IMAP.id, para: "ana@example.org", asunto: "Con la cola ocupada", texto: "Cuerpo" })
            .catch(e => ({ error: e.message }));
        await pasada;
        assert.equal(entregas, 1);
        // Un envío que pudo salir ya no se queda «sin confirmar» en la cola: se apunta como **dudoso** con su `Message-ID`, y la
        // comprobación con el proveedor (buscar en Enviados) decide. Así no se manda dos veces ni se queda sin saber.
        assert.equal(r.estado, "dudoso", `no se apuntó como dudoso: ${JSON.stringify(r)}`);
        const envio = almacen.envio(r.envio);
        assert.ok(envio, "no quedó rastro del envío en la tabla de envíos");
        assert.equal(envio.estado, "dudoso");
        assert.match(envio.message_id, /^<[^@]+@[^>]+>$/, "el envío dudoso no guarda su Message-ID");
        assert.equal(almacen.colaSinConfirmar(), 0, "un envío no tiene que quedarse en la cola de escrituras");
        assert.equal(almacen.enviosDe({ estado: "dudoso" }).length, 1);
    } finally {
        cerrar();
    }
});

test("A5: un correo de Gmail con Cc guarda sus destinatarios", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        const gmail = {
            perfil: async () => ({ historyId: 100, emailAddress: GMAIL.correo }),
            etiquetas: async () => [{ id: "INBOX", name: "INBOX" }],
            buscar: async () => ({ messages: [{ id: "g1" }] }),
            metadatos: async gid => ({
                id: gid, threadId: gid, labelIds: ["INBOX"], internalDate: String(Date.now()),
                payload: {
                    headers: [
                        { name: "Subject", value: "Con copia" },
                        { name: "From", value: "Ana <ana@example.org>" },
                        { name: "To", value: "Ana <ana@gmail.example>" },
                        { name: "Cc", value: "\"Carla, la jefa\" <carla@example.org>, Luis <luis@example.org>" }
                    ]
                }
            }),
            historial: async () => ({ history: [], historyId: 200 })
        };
        const sincro = sincronizadorDePrueba(almacen, { gmail: () => gmail, imap: async () => { throw new Error("no"); } });
        await sincro.sincronizar(GMAIL.id);
        const f = almacen.mensaje(`${GMAIL.id}.g.g1`);
        assert.ok(f, "no se guardó el correo");
        const cc = (f.cc ?? []).map(x => x.address ?? x).join(", ");
        assert.match(String(cc), /carla@example\.org/, `el Cc se perdió: ${JSON.stringify(f.cc)}`);
        assert.match(String(cc), /luis@example\.org/, `el Cc se perdió: ${JSON.stringify(f.cc)}`);
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* A6. `correo adjunto --archivos` con el entorno de la caja                                                          */
/* ---------------------------------------------------------------------------------------------------------------- */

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

/* ---------------------------------------------------------------------------------------------------------------- */
/* B1. Los envíos sin confirmar: verlos y descartarlos                                                                */
/* ---------------------------------------------------------------------------------------------------------------- */

test("B1: los envíos sin confirmar se pueden listar y descartar", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(IMAP);
        const motor = motorDePrueba(almacen, {});
        almacen.encolar({
            cuenta: IMAP.id, accion: "enviar", error: "se perdió la respuesta",
            argumentos: { para: "ana@example.org", asunto: "Dudoso", texto: "…" }, sinConfirmar: true
        });
        const lista = await motor.llamar("sin_confirmar", {});
        assert.equal(lista.cuantos, 1, `la lista no lo dice: ${JSON.stringify(lista)}`);
        assert.equal(lista.envios[0].asunto, "Dudoso", JSON.stringify(lista.envios));
        const r = await motor.llamar("descartar_sin_confirmar", { id: lista.envios[0].id });
        assert.equal(r.descartados, 1, JSON.stringify(r));
        assert.equal(almacen.colaSinConfirmar(), 0, "sigue contando después de descartarlo");
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* B2. El nombre de las carpetas de Gmail                                                                              */
/* ---------------------------------------------------------------------------------------------------------------- */

test("B2: las etiquetas de sistema de Gmail salen con su nombre humano", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        const gmail = {
            perfil: async () => ({ historyId: 100, emailAddress: GMAIL.correo }),
            etiquetas: async () => [{ id: "INBOX", name: "INBOX" }, { id: "SENT", name: "SENT" }, { id: "Label_1", name: "Facturas" }],
            buscar: async () => ({ messages: [] }),
            metadatos: async () => null,
            historial: async () => ({ history: [], historyId: 200 })
        };
        const sincro = sincronizadorDePrueba(almacen, { gmail: () => gmail, imap: async () => { throw new Error("no"); } });
        await sincro.sincronizar(GMAIL.id);
        const porRuta = Object.fromEntries(almacen.carpetas(GMAIL.id).map(c => [c.ruta, c.nombre]));
        assert.equal(porRuta.INBOX, "Recibidos", `INBOX se llama ${porRuta.INBOX}`);
        assert.equal(porRuta.SENT, "Enviados", `SENT se llama ${porRuta.SENT}`);
        assert.equal(porRuta.Label_1, "Facturas", `la etiqueta de usuario se llama ${porRuta.Label_1}`);
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* B3. La caché de adjuntos, una sola lectura                                                                         */
/* ---------------------------------------------------------------------------------------------------------------- */

test("B3: un adjunto en caché se lee del disco una vez", async () => {
    const { almacen, cerrar } = almacenTemporal();
    try {
        almacen.guardarCuenta(GMAIL);
        const contenido = Buffer.from("soy un PDF");
        const ruta = almacen.guardarContenido(contenido);
        const nombre = ruta.split("/").pop();
        almacen.guardarMensaje({
            id: `${GMAIL.id}.g.g1`, cuenta: GMAIL.id, hilo: "g1", gid: "g1", asunto: "Con adjunto", fecha: Date.now(),
            carpetas: ["INBOX"], usos: ["entrada"], cuerpo_ok: 1, cuerpo_texto: "cuerpo",
            adjuntos: [{ indice: 0, nombre: "octubre.pdf", tipo: "application/pdf", tamano: contenido.length, cache: nombre }]
        });
        let lecturas = 0;
        const original = almacen.leerContenido;
        almacen.leerContenido = nombre2 => { lecturas += 1; return original(nombre2); };
        const motor = motorDePrueba(almacen, {});
        const a = await motor.llamar("adjunto", { id: `${GMAIL.id}.g.g1`, indice: 0 });
        assert.equal(a.nombre, "octubre.pdf");
        assert.equal(lecturas, 1, `la caché se leyó ${lecturas} veces`);
    } finally {
        cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* C1. Una respuesta grande con el lector atascado                                                                     */
/* ---------------------------------------------------------------------------------------------------------------- */
