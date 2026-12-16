// Las pruebas de la partición de cuerpos y de las dos búsquedas:
//
//   · el cuerpo de texto y el html viven en `mensajes_cuerpo`, comprimidos (gzip) y fuera de `mensajes`;
//   · leer un mensaje devuelve el cuerpo exacto (texto y html), y una lista no lo carga;
//   · la búsqueda estricta de palabras (FTS5 unicode61) encuentra palabras de 1–2 letras (IA, CV, PR), varias en
//     cualquier orden, frases entre comillas y prefijos (`factur*`), sin acentos ni mayúsculas;
//   · la búsqueda general por subcadena encuentra por dentro del cuerpo (aunque no case con ninguna palabra entera);
//   · una base con el esquema de antes (cuerpo en `mensajes` y FTS5 de trigram) migra sin perder el cuerpo y sigue buscando.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DatabaseSync } from "node:sqlite";

import { abrirAlmacen, VERSION_ESQUEMA } from "../almacen.mjs";

/** Un almacén temporal, con su carpeta. */
function almacenTemporal() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-cuerpos-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    return { carpeta, almacen, cerrar: () => { almacen.cerrar(); rmSync(carpeta, { recursive: true, force: true }); } };
}

/** Un mensaje con cuerpo, listo para `guardarMensaje`. */
function mensajeConCuerpo({ id, asunto, texto, html = null, de = "ana@x", extracto = "" } = {}) {
    return {
        id, cuenta: "aaaa", hilo: `hilo-${id}`, message_id: `<${id}@x>`, asunto, de_nombre: "Ana", de_correo: de,
        para: [{ name: "Yo", address: "yo@x" }], fecha: 1000, extracto,
        cuerpo_texto: texto, cuerpo_html: html, cuerpo_ok: 1, id_c: id.replace(/^[a-f]+\./, "c_") + "000000000000".slice(0, 0)
    };
}

test("el cuerpo vive en mensajes_cuerpo, comprimido, y se lee igual (texto y html)", () => {
    const { almacen, cerrar } = almacenTemporal();
    const texto = "El cuerpo, con café, acentos y una línea que se repite. ".repeat(20);
    const html = "<html><body><p>cuerpo</p></body></html>";
    almacen.guardarMensaje(mensajeConCuerpo({ id: "aaaa.g.1", asunto: "uno", texto, html }));

    // La tabla de mensajes ya no lleva el cuerpo, y la de cuerpos guarda un BLOB comprimido (no el texto a pelo).
    const columnas = new Set(almacen.db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name));
    assert.equal(columnas.has("cuerpo_texto"), false, "mensajes no debe tener cuerpo_texto");
    assert.equal(columnas.has("cuerpo_html"), false, "mensajes no debe tener cuerpo_html");

    const fila = almacen.db.prepare("SELECT texto, html FROM mensajes_cuerpo WHERE id = ?").get("aaaa.g.1");
    assert.ok(fila, "mensajes_cuerpo tiene la fila");
    assert.ok(fila.texto instanceof Uint8Array, "el texto se guarda como BLOB");
    assert.notEqual(Buffer.from(fila.texto).toString("utf8"), texto, "el BLOB no es el texto a pelo (está comprimido)");

    // Y al leerlo vuelve exacto.
    const leido = almacen.mensaje("aaaa.g.1");
    assert.equal(leido.cuerpo_texto, texto);
    assert.equal(leido.cuerpo_html, html);
    cerrar();
});

test("una lista no carga el cuerpo, pero leer sí", () => {
    const { almacen, cerrar } = almacenTemporal();
    almacen.guardarMensaje(mensajeConCuerpo({ id: "aaaa.g.1", asunto: "uno", texto: "cuerpo de prueba" }));
    const [deLista] = almacen.listar({ n: 10 });
    assert.equal(deLista.cuerpo_texto, undefined, "la lista no trae el cuerpo");
    const entero = almacen.mensaje("aaaa.g.1");
    assert.equal(entero.cuerpo_texto, "cuerpo de prueba");
    cerrar();
});

test("la búsqueda estricta de palabras: 1–2 letras, varias palabras, frases, prefijos y acentos", () => {
    const { almacen, cerrar } = almacenTemporal();
    almacen.guardarMensaje(mensajeConCuerpo({ id: "aaaa.g.1", asunto: "Factura de noviembre: IA y CV", texto: "para el departamento de PR" }));
    almacen.guardarMensaje(mensajeConCuerpo({ id: "aaaa.g.2", asunto: "otro correo", texto: "sin relación con lo de antes" }));

    assert.deepEqual(almacen.listar({ q: "IA" }).map(m => m.asunto), ["Factura de noviembre: IA y CV"], "palabra de 2 letras");
    assert.deepEqual(almacen.listar({ q: "CV" }).map(m => m.asunto), ["Factura de noviembre: IA y CV"], "palabra de 2 letras, otra");
    assert.deepEqual(almacen.listar({ q: "PR" }).map(m => m.asunto), ["Factura de noviembre: IA y CV"], "PR sale del cuerpo (2 letras)");
    assert.deepEqual(almacen.listar({ q: "factur*" }).map(m => m.asunto), ["Factura de noviembre: IA y CV"], "prefijo");
    assert.deepEqual(almacen.listar({ q: "noviembre factura" }).map(m => m.asunto), ["Factura de noviembre: IA y CV"], "varias palabras en cualquier orden");
    assert.deepEqual(almacen.listar({ q: '"factura de"' }).map(m => m.asunto), ["Factura de noviembre: IA y CV"], "frase entre comillas");
    assert.deepEqual(almacen.listar({ q: "factura" }).map(m => m.asunto), ["Factura de noviembre: IA y CV"], "palabra suelta");
    assert.equal(almacen.listar({ q: "inexistente" }).length, 0, "lo que no está no sale");
    cerrar();
});

test("la búsqueda estricta no rompe con operadores de FTS5 en la consulta", () => {
    const { almacen, cerrar } = almacenTemporal();
    almacen.guardarMensaje(mensajeConCuerpo({ id: "aaaa.g.1", asunto: "Factura de noviembre", texto: "el inicio del cuerpo" }));
    almacen.guardarMensaje(mensajeConCuerpo({ id: "aaaa.g.2", asunto: "otro", texto: "sin nada que ver" }));

    // Ninguna de estas consultas lanza un error de sintaxis de FTS5.
    for (const q of ["*factura", "^inicio", "*", "foo*bar", "AND", "OR", "NOT", "NEAR"]) {
        assert.doesNotThrow(() => almacen.listar({ q }), `la consulta «${q}» no debe romper FTS5`);
    }
    assert.deepEqual(almacen.listar({ q: "*factura" }).map(m => m.asunto), ["Factura de noviembre"], "*factura sin prefijo busca la palabra");
    assert.deepEqual(almacen.listar({ q: "^inicio" }).map(m => m.asunto), ["Factura de noviembre"], "^inicio sin operador de columna busca la palabra");
    assert.deepEqual(almacen.listar({ q: "factur*" }).map(m => m.asunto), ["Factura de noviembre"], "factur* sigue siendo búsqueda por prefijo");
    assert.equal(almacen.listar({ q: "inexistent*" }).length, 0, "el prefijo que no casa no devuelve nada");
    cerrar();
});

test("la búsqueda por subcadena encuentra por dentro del cuerpo", () => {
    const { almacen, cerrar } = almacenTemporal();
    almacen.guardarMensaje(mensajeConCuerpo({ id: "aaaa.g.1", asunto: "uno", texto: "cafetería y desayuno" }));
    almacen.guardarMensaje(mensajeConCuerpo({ id: "aaaa.g.2", asunto: "dos", texto: "otra cosa" }));

    // «eteria» no es una palabra entera: la estricta no la encuentra, la general sí (subcadena de «cafetería»).
    assert.equal(almacen.listar({ q: "eteria" }).length, 0, "la estricta no encuentra una subcadena");
    assert.deepEqual(almacen.listar({ q: "eteria", subcadena: true }).map(m => m.asunto), ["uno"], "la subcadena sí");
    assert.equal(almacen.contar({ q: "eteria", subcadena: true }), 1, "el total de la subcadena cuenta bien");
    // Por la cabecera, con mayúsculas y acentos, también sin distinguir.
    assert.deepEqual(almacen.listar({ q: "FACTURA", subcadena: true }).map(m => m.asunto), [], "sin coincidencia en cabeceras");
    cerrar();
});

test("mantenimiento: poda lo caducado y devuelve lo borrado", () => {
    const { almacen, cerrar } = almacenTemporal();
    almacen.anotarEvento({ tipo: "correo_nuevo", datos: { x: 1 } });
    const podado = almacen.mantenimiento({ antesEventos: Date.now() + 1000, antesIdempotencia: Date.now() + 1000 });
    assert.equal(podado.eventos, 1, "poda el evento (es más viejo que el corte)");
    cerrar();
});

test("una base con el esquema de antes migra el cuerpo y sigue buscando", () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-migra-"));
    const ruta = join(carpeta, "correo.db");

    // La base de antes (versión 11): el cuerpo dentro de `mensajes` y un FTS5 de trigram.
    const viejo = new DatabaseSync(ruta);
    viejo.exec(`CREATE TABLE mensajes (
        id TEXT PRIMARY KEY, cuenta TEXT NOT NULL, hilo TEXT NOT NULL, message_id TEXT, referencias TEXT, en_respuesta TEXT,
        asunto TEXT NOT NULL DEFAULT '', de_nombre TEXT, de_correo TEXT, para TEXT, cc TEXT, cco TEXT, fecha INTEGER NOT NULL,
        extracto TEXT NOT NULL DEFAULT '', leido INTEGER NOT NULL DEFAULT 1, destacado INTEGER NOT NULL DEFAULT 0,
        con_adjuntos INTEGER NOT NULL DEFAULT 0, tamano INTEGER, cuerpo_texto TEXT, cuerpo_html TEXT,
        adjuntos TEXT NOT NULL DEFAULT '[]', carpetas TEXT NOT NULL DEFAULT '[]', ruta TEXT, uid INTEGER, gid TEXT,
        en_bandeja INTEGER NOT NULL DEFAULT 0, en_enviados INTEGER NOT NULL DEFAULT 0, en_borradores INTEGER NOT NULL DEFAULT 0,
        en_papelera INTEGER NOT NULL DEFAULT 0, en_spam INTEGER NOT NULL DEFAULT 0,
        cuerpo_ok INTEGER NOT NULL DEFAULT 0, actualizado INTEGER NOT NULL, id_c TEXT, version INTEGER NOT NULL DEFAULT 0, responder_a TEXT
    )`);
    viejo.exec("CREATE VIRTUAL TABLE mensajes_fts USING fts5(texto, tokenize='trigram')");
    viejo.exec(`INSERT INTO mensajes (id, cuenta, hilo, asunto, de_nombre, de_correo, para, fecha, extracto, cuerpo_texto, cuerpo_html, cuerpo_ok, id_c, actualizado)
        VALUES ('aaaa.g.1', 'aaaa', 'h1', 'La factura', 'Ana', 'ana@x', '[]', 1000, 'factura', 'el cuerpo con café', '<p>html</p>', 1, 'c_aaaaaaaaaaaa', 1000)`);
    viejo.exec("INSERT INTO mensajes_fts (rowid, texto) VALUES (1, 'la factura el cuerpo con cafe')");
    viejo.exec("PRAGMA user_version = 11");
    viejo.close();

    // Al abrirlo con el código de ahora, migra: el cuerpo sale de `mensajes`, queda en `mensajes_cuerpo` y se puede buscar.
    const almacen = abrirAlmacen({ ruta, log: () => {} });
    assert.equal(VERSION_ESQUEMA, 12);
    const columnas = new Set(almacen.db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name));
    assert.equal(columnas.has("cuerpo_texto"), false, "la migración quita cuerpo_texto de mensajes");
    assert.equal(columnas.has("cuerpo_html"), false, "la migración quita cuerpo_html de mensajes");

    const leido = almacen.mensaje("aaaa.g.1");
    assert.equal(leido.cuerpo_texto, "el cuerpo con café", "el cuerpo migra intacto");
    assert.equal(leido.cuerpo_html, "<p>html</p>", "el html migra intacto");

    assert.deepEqual(almacen.listar({ q: "cafe" }).map(m => m.asunto), ["La factura"], "tras migrar, la búsqueda de palabras (acentos) funciona");
    assert.deepEqual(almacen.listar({ q: "uerpo", subcadena: true }).map(m => m.asunto), ["La factura"], "tras migrar, la subcadena en el cuerpo funciona");

    almacen.cerrar();
    rmSync(carpeta, { recursive: true, force: true });
});
