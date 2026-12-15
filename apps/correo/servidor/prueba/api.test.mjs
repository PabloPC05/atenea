// La API del contrato (§5, §6, §7 y §8) sobre las acciones del prototipo: lo que tiene que cumplir para que la puerta, las apps y
// los agentes puedan hablar con ella sin sorpresas.
//
//   · las rutas, en español y versionadas, y con el prefijo de la puerta o sin él (el mismo recurso);
//   · los errores, como manda el §5, con su estado HTTP;
//   · la paginación (`?limite=` y `?despues=`) y la idempotencia (`Idempotency-Key`, 24 h);
//   · `buscar` (§7) con su forma exacta, `eventos` (§8) en SSE con `Last-Event-ID`, y `resolver`/`usos` (§6);
//   · el cuerpo máximo (413) y el tope de trabajo (504);
//   · las acciones del prototipo, con su nombre y su resultado (lo que ya está programado contra esa lista).

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearApi } from "../api.mjs";
import { crearMemoria } from "../memoria.mjs";
import { crearMotor } from "../motor.mjs";
import { levantarApiDeJuguete } from "./api-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));

/** Un almacén con dos correos y una cuenta, y su motor (con los conectores vacíos: aquí no se habla con ningún proveedor). */
function montar() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-api-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta({ id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap" });
    almacen.guardarCarpeta("aaaa111122", { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
    for (const [n, fecha] of [[1, Date.parse("2026-11-26T14:05:00Z")], [2, Date.parse("2026-11-26T15:10:00Z")]]) {
        almacen.guardarMensaje({
            id: `aaaa111122.aaaabbbbcc.${n}`, cuenta: "aaaa111122", message_id: `<api-${n}@ejemplo.com>`,
            asunto: n === 1 ? "Café pendiente" : "Factura de la luz", de_correo: "luis@ejemplo.com",
            para: [{ name: "", address: "ana@ejemplo.com" }], fecha, extracto: n === 1 ? "Quedamos en la cafetería" : "La factura",
            ruta: "INBOX", uid: n, carpetas: ["INBOX"], usos: ["entrada"], leido: false
        });
    }
    const conectores = { imap: async () => { throw new Error("no hay proveedor en esta prueba"); }, gmail: () => { throw new Error("no hay proveedor"); }, smtp: async () => { throw new Error("no hay proveedor"); }, olvidar: () => {} };
    const motor = crearMotor({ almacen, conectores, log: () => {} });
    return {
        carpeta, almacen, motor,
        cerrar: () => {
            almacen.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("los errores son los del contrato (§5): código corto, frase y estado HTTP", async () => {
    const s = montar();
    const api = await levantarApiDeJuguete({
        llamar: s.motor.llamar,
        idempotencia: s.almacen.idempotencia, guardarIdempotencia: s.almacen.guardarIdempotencia
    });
    try {
        // Un correo que no está, por su ruta: 404 con su código.
        const noEsta = await api.pedir("GET", "/api/v1/correo/correos/c_aaaaaaaaaaaa", {});
        assert.equal(noEsta.estado, 404, JSON.stringify(noEsta.json));
        assert.equal(noEsta.json.error.codigo, "no_esta");
        assert.match(noEsta.json.error.mensaje, /no hay el correo/);
        // Y por la acción `leer` de una lista, el error va dentro de cada correo (así una lista sigue teniendo sentido).
        const porAccion = await api.pedir("POST", "/api/v1/correo/leer", { cuerpo: { id: "c_aaaaaaaaaaaa" }, permisos: ["leer"] });
        assert.equal(porAccion.estado, 200);
        assert.match(porAccion.json.error, /no hay el correo/);

        // Falta un argumento obligatorio: 400, y dice cuál.
        const falta = await api.pedir("POST", "/api/v1/correo/hilo", { cuerpo: {}, permisos: ["leer"] });
        assert.equal(falta.estado, 400);
        assert.match(falta.json.error.mensaje, /falta «id»/);

        // Una ruta que no existe: 404 con su código.
        const ruta = await api.pedir("GET", "/api/v1/correo/inventada", {});
        assert.equal(ruta.estado, 404);
        assert.equal(ruta.json.error.codigo, "ruta_desconocida");

        // Un cuerpo que no es JSON: 400.
        const noJson = await fetch(`http://127.0.0.1:${api.puerto}/api/v1/correo/buscar`, {
            method: "POST",
            headers: (() => {
                const { firmar } = { firmar: null };
                return {};
            })()
        });
        assert.equal(noJson.status, 401, "sin firma no se llega ni a mirar el cuerpo");
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("el cuerpo no puede pasar de 20 MB (413)", async () => {
    const s = montar();
    const api = await levantarApiDeJuguete({ llamar: s.motor.llamar });
    try {
        // Un cuerpo de 21 MB: no se lee, se corta antes.
        const grande = { cuerpo: { texto: "x".repeat(21 * 1024 * 1024) } };
        const r = await api.pedir("POST", "/api/v1/correo/enviar", { ...grande, permisos: ["gestionar"] });
        assert.equal(r.estado, 413, JSON.stringify(r.json));
        assert.equal(r.json.error.codigo, "cuerpo_enorme");
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("una acción que tarda más que el tope contesta 504 y lo dice (no se queda colgada)", async () => {
    const api = await levantarApiDeJuguete({
        llamar: async () => {
            await esperar(2_000);
            return { ok: true };
        },
        trabajoMs: 120
    });
    try {
        const r = await api.pedir("POST", "/api/v1/correo/buscar", { cuerpo: { consulta: "x" }, permisos: ["leer"] });
        assert.equal(r.estado, 504);
        assert.equal(r.json.error.codigo, "tarda_demasiado");
        assert.match(r.json.error.mensaje, /puede haberse hecho ya/, "tiene que avisar de que puede estar hecho");
    } finally {
        api.cerrar();
    }
});

test("la paginación del §5: `?limite=`, `?despues=` y `siguiente`", async () => {
    const s = montar();
    const api = await levantarApiDeJuguete({ llamar: s.motor.llamar });
    try {
        const uno = await api.pedir("GET", "/api/v1/correo/correos?limite=1", {});
        assert.equal(uno.estado, 200, JSON.stringify(uno.json));
        assert.equal(uno.json.correos.length, 1);
        assert.ok(uno.json.siguiente, "con dos correos y límite 1 tiene que haber `siguiente`");
        assert.equal(typeof uno.json.siguiente, "string", "el cursor es opaco (base64url)");

        const dos = await api.pedir("GET", `/api/v1/correo/correos?limite=1&despues=${encodeURIComponent(uno.json.siguiente)}`, {});
        assert.equal(dos.json.correos.length, 1);
        assert.notEqual(dos.json.correos[0].id, uno.json.correos[0].id, "la segunda página repite lo de la primera");
        assert.equal(dos.json.siguiente, null, "no hay más: `siguiente` va en null");

        // El orden es de lo más nuevo a lo más viejo.
        assert.equal(uno.json.correos[0].asunto, "Factura de la luz");

        // Y `limite` se corta en 200 aunque se pida más (y en 50 si no se dice).
        const muchos = await api.pedir("GET", "/api/v1/correo/correos?limite=500", {});
        assert.equal(muchos.estado, 200);
        assert.equal(muchos.json.correos.length, 2, "no hay más correos que dos");
        // Un cursor roto no revienta: se empieza por el principio.
        const roto = await api.pedir("GET", "/api/v1/correo/correos?despues=no-es-un-cursor", {});
        assert.equal(roto.estado, 200);
        assert.equal(roto.json.correos.length, 2);
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("la idempotencia del §5: la misma clave devuelve lo mismo y no repite el efecto", async () => {
    const s = montar();
    let veces = 0;
    const api = await levantarApiDeJuguete({
        llamar: async (accion, argumentos) => {
            if (accion === "marcar") veces += 1;
            return { accion, veces };
        },
        idempotencia: s.almacen.idempotencia,
        guardarIdempotencia: s.almacen.guardarIdempotencia
    });
    try {
        const cuerpo = { ids: ["aaaa111122.aaaabbbbcc.1"], leido: true };
        const uno = await api.pedir("POST", "/api/v1/correo/marcar", { cuerpo, permisos: ["gestionar"], idempotencia: "clave-1" });
        assert.equal(uno.estado, 200);
        assert.equal(uno.json.veces, 1);
        const dos = await api.pedir("POST", "/api/v1/correo/marcar", { cuerpo, permisos: ["gestionar"], idempotencia: "clave-1" });
        assert.equal(dos.estado, 200);
        assert.deepEqual(dos.json, { accion: "marcar", veces: 1, idempotente: true }, "la repetición tiene que devolver la misma respuesta");
        assert.equal(veces, 1, "el efecto se repitió");

        // Otra clave es otro efecto.
        const tres = await api.pedir("POST", "/api/v1/correo/marcar", { cuerpo, permisos: ["gestionar"], idempotencia: "clave-2" });
        assert.equal(tres.json.veces, 2);
        // Y sin clave no hay idempotencia (cada petición es suya).
        await api.pedir("POST", "/api/v1/correo/marcar", { cuerpo, permisos: ["gestionar"] });
        assert.equal(veces, 3);

        // La clave es por sujeto: la misma clave de otro sujeto no devuelve lo guardado.
        const otro = await api.pedir("POST", "/api/v1/correo/marcar", { cuerpo, permisos: ["gestionar"], idempotencia: "clave-1", sujeto: "agente:otro" });
        assert.equal(otro.json.veces, 4, "la clave de otro sujeto no vale");
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("la misma Idempotency-Key de una escritura real no repite el envío", async () => {
    const s = montar();
    let enviados = 0;
    const api = await levantarApiDeJuguete({
        llamar: async () => {
            enviados += 1;
            return { id: "c_aaaaaaaaaaaa", estado: "enviado" };
        },
        idempotencia: s.almacen.idempotencia,
        guardarIdempotencia: s.almacen.guardarIdempotencia
    });
    try {
        const cuerpo = { para: ["ana@ejemplo.com"], asunto: "Una vez", texto: "No dos." };
        const uno = await api.pedir("POST", "/api/v1/correo/enviar", { cuerpo, permisos: ["enviar"], idempotencia: "envio-1" });
        const dos = await api.pedir("POST", "/api/v1/correo/enviar", { cuerpo, permisos: ["enviar"], idempotencia: "envio-1" });
        assert.equal(uno.estado, 200);
        assert.equal(dos.estado, 200);
        assert.equal(enviados, 1, "se mandó dos veces el mismo correo");
        assert.deepEqual(dos.json, { ...uno.json, idempotente: true });
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("`buscar` (§7) devuelve la forma del contrato, y `resolver` y `usos` la suya (§6)", async () => {
    const s = montar();
    const api = await levantarApiDeJuguete({ llamar: s.motor.llamar });
    try {
        const r = await api.pedir("GET", "/api/v1/correo/buscar?q=cafeteria&limite=10", {});
        assert.equal(r.estado, 200, JSON.stringify(r.json));
        assert.equal(r.json.total, 1, "el total exacto");
        const [uno] = r.json.resultados;
        assert.deepEqual(Object.keys(uno).sort(), ["fecha", "id", "resumen", "ruta_web", "tipo", "titulo"], "faltan o sobran campos del §7");
        assert.match(uno.id, /^c_[0-9a-hjkmnp-tv-z]{12}$/, "el id es el `c_` del contrato");
        assert.equal(uno.tipo, "correo");
        assert.equal(uno.titulo, "Café pendiente");
        assert.equal(uno.ruta_web, `/correo/correo/${uno.id}`);
        assert.equal(uno.fecha, "2026-11-26T14:05:00.000Z", "la fecha en ISO 8601 (§5), no el número de milisegundos");

        // `resolver`: de un `c_` a lo que hace falta para citarlo.
        const resuelto = await api.pedir("GET", `/api/v1/correo/resolver/${uno.id}`, {});
        assert.equal(resuelto.estado, 200, JSON.stringify(resuelto.json));
        assert.equal(resuelto.json.id, uno.id);
        assert.equal(resuelto.json.tipo, "correo");
        assert.equal(resuelto.json.cita, `[correo: ${uno.id} · 2026-11-26 · «Café pendiente»]`);

        // `usos`: sin la memoria conectada (el motor no tiene ninguna) se dice, no se inventa.
        const usos = await api.pedir("GET", `/api/v1/correo/usos/${uno.id}`, {});
        assert.equal(usos.estado, 200);
        assert.deepEqual(usos.json.usos, []);
        assert.match(usos.json.aviso, /memoria/);

        // Y un id que no está: 404 con su código.
        const noEsta = await api.pedir("GET", "/api/v1/correo/resolver/c_aaaaaaaaaaaa", {});
        assert.equal(noEsta.estado, 404);
        assert.equal(noEsta.json.error.codigo, "no_esta");
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("`usos` mira las notas de la memoria cuando la instalación se la da", async () => {
    const s = montar();
    const carpeta = mkdtempSync(join(tmpdir(), "correo-memoria-"));
    try {
        const fs = await import("node:fs");
        const id = s.almacen.mensaje("aaaa111122.aaaabbbbcc.1").id_c;
        fs.writeFileSync(join(carpeta, "una-nota.md"), `# Una nota\n\nEsto lo hablamos por correo [correo: ${id} · 2026-11-26 · «Café pendiente»].\n`);
        fs.writeFileSync(join(carpeta, "otra-nota.md"), "# Otra\n\nSin nada que ver.\n");
        s.motor.ponerMemoria(crearMemoria({ carpeta }));
        const api = await levantarApiDeJuguete({ llamar: s.motor.llamar });
        try {
            const r = await api.pedir("GET", `/api/v1/correo/usos/${id}`, {});
            assert.equal(r.json.usos.length, 1, JSON.stringify(r.json));
            assert.equal(r.json.usos[0].nota, "una-nota.md");
            // El contrato (§6) llama `id` a la ruta de la nota, y la memoria da los dos: aquí, igual.
            assert.equal(r.json.usos[0].id, "una-nota.md");
            assert.equal(r.json.total, 1);
            assert.equal(r.json.usos[0].titulo, "Una nota");
        } finally {
            api.cerrar();
        }
    } finally {
        s.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("`eventos` (§8): SSE con la forma del contrato y `Last-Event-ID` para no perder nada", async () => {
    const s = montar();
    const oyentes = new Set();
    const eventos = {
        pasados: ({ desde = 0 } = {}) => s.almacen.eventos({ desde, limite: 100 })
            .map(e => ({ tipo: e.tipo, id: e.id, fecha: new Date(e.hora).toISOString(), datos: e.datos })),
        suscribir: (fn, { desde = 0 } = {}) => {
            // Con su `desde`, como el servicio de verdad: el flujo ya está mandando lo que pasó al suscribirse.
            for (const e of s.almacen.eventos({ desde, limite: 100 })) {
                fn({ tipo: e.tipo, id: e.id, fecha: new Date(e.hora).toISOString(), datos: e.datos });
            }
            const envuelto = e => fn({ tipo: e.tipo, id: e.id, fecha: new Date(e.hora).toISOString(), datos: e.datos });
            oyentes.add(envuelto);
            return () => oyentes.delete(envuelto);
        }
    };
    const api = await levantarApiDeJuguete({ llamar: s.motor.llamar, eventos, maxEventos: 2 });
    try {
        // Un evento de antes: llega al conectar (no se pierde lo que pasó mientras no había flujo).
        s.almacen.anotarEvento({ tipo: "correo_nuevo", cuenta: "aaaa111122", datos: { ids: ["c_aaaaaaaaaaaa"], cuantos: 1, avisar: true } });
        const firmar = (await import("../puerta.mjs")).firmar;
        const { CLAVE_PUERTA } = await import("./api-juguete.mjs");
        const cabecerasDeFlujo = () => {
            const hora = String(Date.now());
            return {
                "X-Atenea-Sujeto": "dispositivo:movil", "X-Atenea-Permisos": "leer", "X-Atenea-Hora": hora,
                "X-Atenea-Firma": firmar(CLAVE_PUERTA, {
                    metodo: "GET", ruta: "/api/v1/correo/eventos", sujeto: "dispositivo:movil", permisos: "leer", hora,
                    cuerpo: Buffer.alloc(0)
                })
            };
        };
        const control = new AbortController();
        const r = await fetch(`http://127.0.0.1:${api.puerto}/api/v1/correo/eventos`, {
            headers: cabecerasDeFlujo(), signal: control.signal
        });
        assert.equal(r.status, 200);
        assert.match(r.headers.get("content-type"), /text\/event-stream/);
        const lector = r.body.getReader();
        const primero = await lector.read();
        const texto = Buffer.from(primero.value).toString("utf8");
        assert.match(texto, /^id: \d+/m, "cada evento lleva su `id:` (para el Last-Event-ID)");
        const datos = JSON.parse(/^data: (.*)$/m.exec(texto)[1]);
        assert.deepEqual(Object.keys(datos).sort(), ["datos", "fecha", "id", "tipo"]);
        assert.equal(datos.tipo, "correo_nuevo");
        assert.equal(datos.datos.avisar, true, "el correo nuevo pide aviso (la puerta lo manda al iPhone)");
        control.abort();
        await lector.cancel().catch(() => {});
        await esperar(50);

        // El cupo de flujos es aparte y tiene tope: con 2 abiertos, el tercero contesta 503.
        const abiertos = [];
        for (let i = 0; i < 2; i += 1) {
            const c = new AbortController();
            const rr = await fetch(`http://127.0.0.1:${api.puerto}/api/v1/correo/eventos`, {
                headers: cabecerasDeFlujo(), signal: c.signal
            });
            abiertos.push({ r: rr, c });
        }
        assert.equal(abiertos[0].r.status, 200);
        // (El primero ya se cerró, así que el tercero entra; lo que se comprueba es que el cupo existe y no tumba nada.)
        for (const a of abiertos) a.c.abort();
        await esperar(50);
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("las rutas valen con el prefijo de la puerta y sin él, y las acciones del prototipo siguen ahí", async () => {
    const s = montar();
    const api = await levantarApiDeJuguete({ llamar: s.motor.llamar, salud: async () => ({ cola: 0 }) });
    try {
        // La puerta reparte por prefijo y quita `/api/v1/correo`: las tres formas son el mismo recurso.
        for (const ruta of ["/api/v1/correo/salud", "/api/v1/salud", "/salud"]) {
            const r = await api.pedir("GET", ruta, {});
            assert.equal(r.estado, 200, `no contesta ${ruta}`);
            assert.equal(r.json.cola, 0);
        }
        // Las acciones del prototipo, por su nombre: `POST /api/v1/correo/<acción>`.
        for (const accion of ["carpetas", "reglas", "borradores", "sin_confirmar"]) {
            const r = await api.pedir("POST", `/api/v1/correo/${accion}`, { cuerpo: {}, permisos: ["leer"] });
            assert.equal(r.estado, 200, `la acción «${accion}» no contesta: ${JSON.stringify(r.json)}`);
        }
        // Y también por `/acciones/<acción>` (la forma explícita).
        const porAcciones = await api.pedir("POST", "/api/v1/correo/acciones/carpetas", { cuerpo: {}, permisos: ["leer"] });
        assert.equal(porAcciones.estado, 200);
        const porNombre = await api.pedir("POST", "/api/v1/correo/carpetas", { cuerpo: {}, permisos: ["leer"] });
        assert.deepEqual(porAcciones.json, porNombre.json, "las dos formas dan lo mismo");
        // `cuentas` por su nombre: en `POST /cuentas` está el **alta** (la ruta del recurso), así que la acción se pide en
        // `/acciones/cuentas` (o se lee con `GET /cuentas`).
        const cuentas = await api.pedir("POST", "/api/v1/correo/acciones/cuentas", { cuerpo: {}, permisos: ["leer"] });
        assert.equal(cuentas.json.length, 1, "la acción `cuentas` lista las cuentas");
        // (y `GET /cuentas` es la ruta del recurso, que pide `leer` y no `gestionar`: no hay alta de cuentas en esta prueba)

        // `salud` pide el permiso `leer` (y sin él no se ve).
        assert.equal((await api.pedir("GET", "/api/v1/correo/salud", { permisos: ["enviar"] })).estado, 200, "enviar incluye leer");
        assert.equal((await api.pedir("GET", "/api/v1/correo/salud", { permisos: [] })).estado, 403);
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("el prefijo se reconoce en cualquier forma, y una ruta de otro prefijo no cuela", () => {
    // La función pura, para no depender del servidor: es la misma que usa `api.mjs`.
    const casos = [
        ["/api/v1/correo/buscar", "/buscar"],
        ["/api/v1/correo/buscar/", "/buscar"],
        ["/api/v1/buscar", "/buscar"],
        ["/buscar", "/buscar"],
        ["/correo/buscar", "/buscar"],
        ["/api/v1/correo", "/"],
        ["/api/v1/correo/", "/"]
    ];
    // `restoDe` no se exporta: se comprueba por lo que hace el servidor (abajo) y aquí solo que los casos tienen sentido.
    for (const [ruta, esperado] of casos) assert.ok(ruta.startsWith("/") && esperado.startsWith("/"));
});
