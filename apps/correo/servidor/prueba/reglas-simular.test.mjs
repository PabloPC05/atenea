// A6 · vista previa de reglas (`aplicar_regla` con `simular: true`): la misma regla, la misma ventana y el mismo criterio de
// coincidencia que la aplicación de verdad, con el mismo permiso (`gestionar`), pero sin ningún efecto: ni mensajes, ni cola,
// ni proveedor, ni reglas. La respuesta normal (sin `simular`) se conserva igual.
//
// Nada real: el IMAP y el SMTP de juguete, en 127.0.0.1.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { pideSimulacion } from "../permisos.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { levantarApiDeJuguete } from "./api-juguete.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const USUARIO = "ana@ejemplo.com";
const ESCRIBEN_EN_IMAP = new Set(["STORE", "COPY", "MOVE", "EXPUNGE", "APPEND", "CREATE", "RENAME", "DELETE", "SUBSCRIBE", "UNSUBSCRIBE"]);
const escriturasImap = estado => estado.comandos.filter(c => ESCRIBEN_EN_IMAP.has(String(c.nombre).toUpperCase())).length;

const mensaje = (n, { de = "Luis <luis@ejemplo.com>", asunto = `Factura ${n}`, fecha = `Mon, 02 Nov 2026 10:0${n}:00 +0100` } = {}) =>
    `From: ${de}\r\nTo: Ana <${USUARIO}>\r\nSubject: ${asunto}\r\nDate: ${fecha}\r\nMessage-ID: <sim-${n}@ejemplo.com>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHola ${n}.\r\n`;

async function montar({ soloLectura = false } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-reglas-simular-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: USUARIO, contrasena: "c",
            carpetas: {
                INBOX: {
                    mensajes: [
                        { fuente: mensaje(1), flags: [] },
                        { fuente: mensaje(2), flags: [] },
                        { fuente: mensaje(3, { de: "Otra <otra@ejemplo.com>", asunto: "Café" }), flags: [] }
                    ]
                },
                Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] }, Archivo: { mensajes: [] }
            }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { [`${USUARIO}:c`]: true } });
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta({
        id: "aaaa111122", correo: USUARIO, tipo: "imap", nombre: "Juguete", remitentes: [{ name: "", address: USUARIO }],
        config: {
            copia: true,
            imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: USUARIO, clave: { valor: "c" } },
            smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
        }
    });
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const sincro = crearSincronizador({ almacen, conectores, log: () => {}, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9, ventanaDias: 3650 });
    const motor = crearMotor({ almacen, conectores, sincronizador: sincro, log: () => {}, retencionMs: 60_000, soloLectura });
    sincro.ponerMotor(motor);
    await sincro.sincronizar("aaaa111122");
    return {
        almacen, motor, sincro, imap, smtp,
        llamar: (accion, args = {}) => motor.llamar(accion, args, { permisos: ["gestionar"] }),
        foto: () => ({
            mensajes: almacen.db.prepare("SELECT * FROM mensajes ORDER BY id").all(),
            cola: almacen.db.prepare("SELECT * FROM cola ORDER BY id").all(),
            reglas: almacen.db.prepare("SELECT * FROM reglas ORDER BY id").all(),
            eventos: almacen.db.prepare("SELECT * FROM eventos ORDER BY id").all()
        }),
        cerrar: async () => {
            sincro.parar();
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("simular usar el mismo permiso, la misma ventana y el mismo predicado, y no deja rastro", async () => {
    const s = await montar();
    const api = await levantarApiDeJuguete({
        llamar: s.motor.llamar,
        idempotencia: s.almacen.idempotencia,
        guardarIdempotencia: s.almacen.guardarIdempotencia,
        reservarIdempotencia: s.almacen.reservarIdempotencia,
        liberarIdempotencia: s.almacen.liberarIdempotencia
    });
    try {
        const regla = await s.llamar("crear_regla", {
            nombre: "Facturas de Luis al archivo", de: "luis", asunto: "Factura",
            mover: "Archivo", leido: true, destacado: true
        });
        const correos = (await s.llamar("correos", { limite: 10 })).correos;
        const deLuis = correos.filter(c => c.de?.includes("luis@ejemplo.com")).map(c => c.id).sort();
        assert.equal(deLuis.length, 2, "hay dos correos de Luis que casan");
        const antes = s.foto();
        const escriturasAntes = escriturasImap(s.imap.estado);
        const enviadosAntes = s.smtp.recibidos.length;

        // Permisos: la simulación pide lo mismo que aplicar de verdad (`gestionar`), no `leer` ni `enviar`.
        for (const permisos of [["leer"], ["enviar"], []]) {
            const r = await api.pedir("POST", "/api/v1/correo/acciones/aplicar_regla", {
                cuerpo: { id: regla.id, simular: true }, permisos
            });
            assert.equal(r.estado, 403, `con ${JSON.stringify(permisos)} debió ser 403: ${JSON.stringify(r.json)}`);
            assert.equal(r.json.error.codigo, "sin_permiso");
        }
        assert.deepEqual(s.foto(), antes, "los 403 no tocaron nada");

        // Con `gestionar` sí, y con Idempotency-Key: la simulación no se guarda (no puede envenenar la aplicación real).
        const previa = await api.pedir("POST", "/api/v1/correo/acciones/aplicar_regla", {
            cuerpo: { id: regla.id, simular: true }, permisos: ["gestionar"], idempotencia: "misma-clave"
        });
        assert.equal(previa.estado, 200, JSON.stringify(previa.json));
        assert.equal(previa.json.simulado, true);
        assert.equal(previa.json.revisados, previa.json.mirados);
        assert.equal(previa.json.mirados, 3, "mira los tres correos de Recibidos");
        assert.equal(previa.json.total, 2);
        assert.equal(previa.json.mostrando, 2);
        assert.deepEqual(previa.json.coincidencias.map(c => c.id).sort(), deLuis);
        for (const c of previa.json.coincidencias) {
            for (const campo of ["id", "id_c", "cuenta", "fecha", "de", "asunto"]) assert.ok(campo in c, `falta «${campo}»`);
            assert.equal(c.cuenta, USUARIO);
        }
        assert.equal(s.almacen.idempotencia({ clave: "misma-clave", sujeto: "agente:pruebas", ruta: `aplicar_regla ${regla.id}`, ahora: Date.now() }), null, "la simulación no guardó idempotencia");
        assert.deepEqual(s.foto(), antes, "la simulación no tocó mensajes, cola, reglas ni eventos");
        assert.equal(escriturasImap(s.imap.estado), escriturasAntes, "no llegó ninguna escritura al IMAP");
        assert.equal(s.smtp.recibidos.length, enviadosAntes, "no se envió nada");

        // La ventana (`limite`) es la misma que en la aplicación normal.
        const acotada = await s.llamar("aplicar_regla", { id: regla.id, simular: true, limite: 2 });
        assert.equal(acotada.mirados, 2, "solo mira los dos más nuevos");
        assert.equal(acotada.revisados, 2);

        // Por dentro (sin pasar por `llamar`) tampoco hay efectos.
        const directa = await s.motor.motor.aplicar_regla({ id: regla.id, simular: true });
        assert.equal(directa.simulado, true);
        assert.equal(directa.total, 2);
        assert.deepEqual(s.foto(), antes);

        // Compatibilidad: la aplicación normal conserva su respuesta de siempre y se hace de verdad (la simulación no la cambió).
        const normal = await api.pedir("POST", "/api/v1/correo/acciones/aplicar_regla", {
            cuerpo: { id: regla.id }, permisos: ["gestionar"], idempotencia: "misma-clave"
        });
        assert.equal(normal.estado, 200, JSON.stringify(normal.json));
        assert.deepEqual(Object.keys(normal.json).sort(), ["aplicada_a", "aplicados", "mirados", "revisados"]);
        assert.equal(normal.json.aplicados, 2);
        assert.equal(normal.json.aplicada_a, 2);
        assert.equal(normal.json.mirados, 3);
        assert.equal(normal.json.revisados, 3);
        assert.equal(normal.json.simulado, undefined, "sin simular no sale `simulado`");
        for (const id of deLuis) {
            const f = s.almacen.mensaje(id);
            assert.equal(f.en_bandeja, false, "la regla real movió el correo");
            assert.equal(f.leido, true);
            assert.equal(f.destacado, true);
        }
        assert.ok(escriturasImap(s.imap.estado) > escriturasAntes, "y el proveedor recibió las escrituras");
        assert.deepEqual(s.almacen.db.prepare("SELECT * FROM reglas ORDER BY id").all(), antes.reglas, "las reglas no cambian ni al aplicar");
    } finally {
        api.cerrar();
        await s.cerrar();
    }
});

test("previsualizar_regla es exclusiva, siempre simula (aunque llegue simular:false), pide gestionar y no tiene efectos", async () => {
    const s = await montar();
    const api = await levantarApiDeJuguete({
        llamar: s.motor.llamar,
        idempotencia: s.almacen.idempotencia,
        guardarIdempotencia: s.almacen.guardarIdempotencia,
        reservarIdempotencia: s.almacen.reservarIdempotencia,
        liberarIdempotencia: s.almacen.liberarIdempotencia
    });
    try {
        const regla = await s.llamar("crear_regla", {
            nombre: "Facturas al archivo", de: "luis", asunto: "Factura",
            mover: "Archivo", leido: true, destacado: true
        });
        const antes = s.foto();
        const escriturasAntes = escriturasImap(s.imap.estado);
        const esperada = await s.llamar("aplicar_regla", { id: regla.id, simular: true, limite: 2 });

        // Permisos: la acción exclusiva pide `gestionar`, igual que aplicar o simular.
        for (const permisos of [["leer"], ["enviar"], []]) {
            const r = await api.pedir("POST", "/api/v1/correo/acciones/previsualizar_regla", {
                cuerpo: { id: regla.id }, permisos
            });
            assert.equal(r.estado, 403, `con ${JSON.stringify(permisos)} debió ser 403: ${JSON.stringify(r.json)}`);
            assert.equal(r.json.error.codigo, "sin_permiso");
        }
        assert.deepEqual(s.foto(), antes, "los 403 no tocaron nada");

        // Uso normal: misma salida que `aplicar_regla` con `simular: true`, aunque se mande `simular: false`.
        const previa = await api.pedir("POST", "/api/v1/correo/acciones/previsualizar_regla", {
            cuerpo: { id: regla.id, limite: 2, simular: false }, permisos: ["gestionar"], idempotencia: "previa-1"
        });
        assert.equal(previa.estado, 200, JSON.stringify(previa.json));
        assert.deepEqual(previa.json, esperada, "la salida es la misma que aplicar_regla con simular:true");
        assert.equal(previa.json.simulado, true);
        assert.equal(previa.json.mirados, 2);
        assert.equal(previa.json.revisados, 2);
        assert.equal(s.almacen.idempotencia({ clave: "previa-1", sujeto: "agente:pruebas", ruta: `previsualizar_regla ${regla.id}`, ahora: Date.now() }), null, "la vista previa no guarda idempotencia");
        assert.deepEqual(s.foto(), antes, "no tocó mensajes, cola, reglas ni eventos");
        assert.equal(escriturasImap(s.imap.estado), escriturasAntes, "no llegó ninguna escritura al IMAP");
        assert.equal(s.smtp.recibidos.length, 0, "no se envió nada");

        // También por dentro y en modo solo lectura (no escribe), siempre simulando.
        const directa = await s.motor.motor.previsualizar_regla({ id: regla.id, simular: false });
        assert.equal(directa.simulado, true);
        assert.deepEqual(s.foto(), antes);
    } finally {
        api.cerrar();
        await s.cerrar();
    }

    const solo = await montar({ soloLectura: true });
    try {
        const regla = solo.almacen.guardarRegla({ nombre: "Archivar", activa: true, si: { de: "luis" }, hacer: { mover: "Archivo", leido: true } });
        const antes = solo.foto();
        const previa = await solo.motor.llamar("previsualizar_regla", { id: regla.id, simular: false });
        assert.equal(previa.simulado, true);
        assert.equal(previa.total, 2);
        assert.deepEqual(solo.foto(), antes);
        assert.equal(escriturasImap(solo.imap.estado), 0);
    } finally {
        await solo.cerrar();
    }
});

test("regresión: previsualizar_regla distingue regla inexistente (404 no_esta), id omitido o malformado (400) y permisos (403)", async () => {
    const s = await montar();
    const api = await levantarApiDeJuguete({
        llamar: s.motor.llamar,
        idempotencia: s.almacen.idempotencia,
        guardarIdempotencia: s.almacen.guardarIdempotencia,
        reservarIdempotencia: s.almacen.reservarIdempotencia,
        liberarIdempotencia: s.almacen.liberarIdempotencia
    });
    try {
        const antes = s.foto();
        const escriturasAntes = escriturasImap(s.imap.estado);

        // Regla inexistente con id válido: 404 no_esta (el código 6 del contrato), también por dentro del motor.
        const noEsta = await api.pedir("POST", "/api/v1/correo/acciones/previsualizar_regla", {
            cuerpo: { id: "r_no_existe", simular: false }, permisos: ["gestionar"]
        });
        assert.equal(noEsta.estado, 404, JSON.stringify(noEsta.json));
        assert.equal(noEsta.json.error.codigo, "no_esta");
        assert.match(noEsta.json.error.mensaje, /no hay la regla r_no_existe/);
        await assert.rejects(
            () => s.motor.llamar("previsualizar_regla", { id: "r_no_existe", simular: false }),
            e => e.http === 404 && e.codigoTexto === "no_esta" && /no hay la regla r_no_existe/.test(e.message)
        );

        // id omitido o malformado: sigue siendo 400 peticion_mal.
        for (const cuerpo of [{}, { id: null }, { id: "" }, { id: "   " }, { id: "con espacio" }, { id: 12 }, { id: [] }, { id: {} }]) {
            const r = await api.pedir("POST", "/api/v1/correo/acciones/previsualizar_regla", {
                cuerpo, permisos: ["gestionar"]
            });
            assert.equal(r.estado, 400, `con ${JSON.stringify(cuerpo)}: ${JSON.stringify(r.json)}`);
            assert.equal(r.json.error.codigo, "peticion_mal", `con ${JSON.stringify(cuerpo)}: ${JSON.stringify(r.json)}`);
        }

        // Permisos: sin `gestionar` es 403 sin_permiso, aunque la regla no exista (no filtra existencia).
        for (const permisos of [["leer"], ["enviar"], []]) {
            const r = await api.pedir("POST", "/api/v1/correo/acciones/previsualizar_regla", {
                cuerpo: { id: "r_no_existe" }, permisos
            });
            assert.equal(r.estado, 403, `con ${JSON.stringify(permisos)}: ${JSON.stringify(r.json)}`);
            assert.equal(r.json.error.codigo, "sin_permiso");
        }

        assert.deepEqual(s.foto(), antes, "ningún rechazo tocó mensajes, cola, reglas ni eventos");
        assert.equal(escriturasImap(s.imap.estado), escriturasAntes);
    } finally {
        api.cerrar();
        await s.cerrar();
    }
});

test("simular está acotada: enseña como mucho 50 coincidencias aunque mire más correos", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-reglas-simular-acotada-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const conectores = {
        imap: async () => { throw new Error("la simulación no debe hablar con el proveedor"); },
        gmail: () => { throw new Error("la simulación no debe hablar con el proveedor"); },
        smtp: async () => { throw new Error("la simulación no debe hablar con el proveedor"); },
        olvidar: () => {}
    };
    const motor = crearMotor({ almacen, conectores, log: () => {} });
    try {
        almacen.guardarCuenta({ id: "aaaa111122", correo: USUARIO, tipo: "imap" });
        almacen.guardarCarpeta("aaaa111122", { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
        for (let n = 1; n <= 60; n += 1) {
            almacen.guardarMensaje({
                id: `aaaa111122.aaaabbbbcc.${n}`, cuenta: "aaaa111122", message_id: `<acotada-${n}@ejemplo.com>`,
                asunto: `Factura ${n}`, de_correo: "luis@ejemplo.com", para: [{ name: "", address: USUARIO }],
                fecha: Date.parse("2026-11-26T14:00:00Z") - n * 60_000, extracto: "La factura",
                ruta: "INBOX", uid: n, carpetas: ["INBOX"], usos: ["entrada"], leido: false
            });
        }
        const regla = almacen.guardarRegla({ nombre: "Facturas", activa: true, si: { asunto: "Factura" }, hacer: { leido: true, mover: "Archivo" } });
        const antes = almacen.db.prepare("SELECT * FROM mensajes ORDER BY id").all();
        const salida = await motor.motor.aplicar_regla({ id: regla.id, simular: true });
        assert.equal(salida.simulado, true);
        assert.equal(salida.revisados, 60);
        assert.equal(salida.mirados, 60);
        assert.equal(salida.total, 60, "cuenta todas las coincidencias de la ventana");
        assert.equal(salida.mostrando, 50);
        assert.equal(salida.coincidencias.length, 50, "pero solo enseña 50");
        assert.deepEqual(almacen.db.prepare("SELECT * FROM mensajes ORDER BY id").all(), antes);
        assert.equal(almacen.colaPendiente(), 0);
        assert.equal(almacen.reglas().length, 1);
        assert.deepEqual(almacen.reglas()[0], regla);
    } finally {
        almacen.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("simular se puede pedir en modo solo lectura (no escribe), y el permiso sigue siendo gestionar", async () => {
    const s = await montar({ soloLectura: true });
    const api = await levantarApiDeJuguete({ llamar: s.motor.llamar });
    try {
        const regla = s.almacen.guardarRegla({ nombre: "Archivar", activa: true, si: { de: "luis" }, hacer: { mover: "Archivo", leido: true } });
        const antes = s.foto();

        const previa = await s.motor.llamar("aplicar_regla", { id: regla.id, simular: true });
        assert.equal(previa.simulado, true);
        assert.equal(previa.total, 2);
        assert.deepEqual(s.foto(), antes, "en solo lectura tampoco toca nada");
        assert.equal(escriturasImap(s.imap.estado), 0, "ni una escritura al IMAP");

        // Sin `simular` sigue siendo una escritura y el modo solo lectura la rechaza.
        await assert.rejects(() => s.motor.llamar("aplicar_regla", { id: regla.id }), /modo solo lectura/);

        const sinPermiso = await api.pedir("POST", "/api/v1/correo/acciones/aplicar_regla", {
            cuerpo: { id: regla.id, simular: true }, permisos: ["leer"]
        });
        assert.equal(sinPermiso.estado, 403, JSON.stringify(sinPermiso.json));
        const conPermiso = await api.pedir("POST", "/api/v1/correo/acciones/aplicar_regla", {
            cuerpo: { id: regla.id, simular: true }, permisos: ["gestionar"]
        });
        assert.equal(conPermiso.estado, 200, JSON.stringify(conPermiso.json));
        assert.equal(conPermiso.json.simulado, true);
        assert.equal(conPermiso.json.total, 2);
        assert.deepEqual(s.foto(), antes);
    } finally {
        api.cerrar();
        await s.cerrar();
    }
});

test("pideSimulacion reconoce aplicar_regla con simular y siempre previsualizar_regla", () => {
    for (const valor of [true, "true", 1, "1", {}, []]) {
        assert.equal(pideSimulacion("aplicar_regla", { simular: valor }), true, JSON.stringify(valor));
    }
    for (const valor of [false, "", 0, null, undefined]) {
        assert.equal(pideSimulacion("aplicar_regla", { simular: valor }), false, JSON.stringify(valor));
    }
    assert.equal(pideSimulacion("aplicar_regla", {}), false);
    assert.equal(pideSimulacion("previsualizar_regla", { simular: false }), true, "previsualizar_regla siempre simula");
    assert.equal(pideSimulacion("previsualizar_regla", {}), true, "aunque no traiga simular");
    assert.equal(pideSimulacion("previsualizar_regla", null), true);
    assert.equal(pideSimulacion("crear_regla", { simular: true }), false);
    assert.equal(pideSimulacion("aplicar_regla", null), false);
});
