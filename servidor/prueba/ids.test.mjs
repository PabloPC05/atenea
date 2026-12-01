// Los ids del contrato (§6): `c_` + 12 base32 en minúscula, derivados del `Message-ID` normalizado, fijos aunque el correo se
// mueva. Es lo que cita la memoria (`[correo: c_… · 2026-11-26 · «Asunto»]`) y lo que usan las apps.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { base32De, citaDe, esIdCorreo, idDeCorreo, idDeSemilla, LARGO_ID, normalizarMessageId, textoCitaId } from "../ids.mjs";

test("el c_ tiene la forma del contrato y es estable entre llamadas", () => {
    const uno = idDeCorreo({ messageId: "<Cafeteria-1@Ejemplo.Example>" });
    const otro = idDeCorreo({ messageId: "<Cafeteria-1@Ejemplo.Example>" });
    assert.equal(uno, otro, "el mismo Message-ID da el mismo id");
    assert.match(uno, /^c_[0-9a-hjkmnp-tv-z]{12}$/, `no tiene la forma del contrato: ${uno}`);
    assert.equal(esIdCorreo(uno), true);
    assert.equal(uno.length, 2 + LARGO_ID);
});

test("el Message-ID se normaliza: espacios, ángulos y mayúsculas no cambian el id", () => {
    // Un `Message-ID` es insensible a mayúsculas (RFC 5322) y puede venir con la cabecera entera o con espacios alrededor.
    const formas = [
        "<abc@example.org>", " <ABC@example.org> ", "ABC@example.org", "Message-ID: <abc@example.org>", "< abc @ example.org >"
    ];
    const ids = new Set(formas.map(f => idDeCorreo({ messageId: f })));
    assert.equal(ids.size, 1, `las formas del mismo Message-ID dan ids distintos: ${[...ids].join(", ")}`);
    assert.equal(normalizarMessageId("Message-ID: <A@B>"), "a@b");
    assert.equal(normalizarMessageId(""), "");
    assert.equal(normalizarMessageId(null), "");
});

test("dos correos distintos (dos Message-ID) no comparten c_", () => {
    const ids = new Set();
    for (let i = 0; i < 200; i += 1) ids.add(idDeCorreo({ messageId: `<mensaje-${i}@example.org>` }));
    assert.equal(ids.size, 200, "hay ids repetidos");
});

test("sin Message-ID manda el sustituto del contrato: cuenta + fecha + remitente + asunto", () => {
    const datos = { cuenta: "aaaa111122", fecha: Date.parse("2026-11-26T10:00:00Z"), de: "Ana <ana@example.org>", asunto: "Sin cabecera" };
    const uno = idDeCorreo(datos);
    const otro = idDeCorreo({ ...datos, fecha: datos.fecha + 300 });   // el mismo segundo
    assert.equal(uno, otro, "el mismo correo bajado con 300 ms de diferencia tiene que dar el mismo id");
    assert.match(uno, /^c_[0-9a-hjkmnp-tv-z]{12}$/);
    // Y cambia si cambia uno de los cuatro datos.
    assert.notEqual(uno, idDeCorreo({ ...datos, asunto: "Otra cosa" }));
    assert.notEqual(uno, idDeCorreo({ ...datos, cuenta: "bbbb222233" }));
    assert.notEqual(uno, idDeCorreo({ ...datos, de: "Luis <luis@example.org>" }));
});

test("el id de un correo no cambia cuando se mueve de carpeta ni al volver a bajarlo", () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-ids-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    try {
        almacen.guardarCuenta({ id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap" });
        almacen.guardarMensaje({
            id: "aaaa111122.aaaabbbbcc.1", cuenta: "aaaa111122", message_id: "<estable-1@ejemplo.com>",
            asunto: "Estable", de_correo: "luis@ejemplo.com", fecha: 1_764_000_000_000,
            ruta: "INBOX", uid: 1, carpetas: ["INBOX"], usos: ["entrada"]
        });
        const antes = almacen.mensaje("aaaa111122.aaaabbbbcc.1").id_c;
        // Mover: otra carpeta, otro UID, la misma fila.
        almacen.actualizarMensaje("aaaa111122.aaaabbbbcc.1", { ruta: "Archivo", uid: 90, carpetas: ["Archivo"] });
        assert.equal(almacen.mensaje("aaaa111122.aaaabbbbcc.1").id_c, antes, "el id cambió al mover el correo");
        // Y volver a bajarlo con el mismo `Message-ID` es la misma fila, con el mismo id.
        almacen.guardarMensaje({
            id: "aaaa111122.ddddeeee11.7", cuenta: "aaaa111122", message_id: "<estable-1@ejemplo.com>",
            asunto: "Estable", de_correo: "luis@ejemplo.com", fecha: 1_764_000_000_000, ruta: "INBOX", uid: 7
        });
        assert.equal(almacen.mensaje(antes).id, "aaaa111122.ddddeeee11.7", "el mismo correo tiene que ser una sola fila");
        assert.equal(almacen.listar({ cuenta: "aaaa111122", n: 10 }).length, 1, "se duplicó el correo");
    } finally {
        almacen.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("la cita de la memoria es la del contrato, y se reconoce en un texto", () => {
    const id = idDeCorreo({ messageId: "<cita-1@ejemplo.com>" });
    const cita = citaDe({ id, fecha: Date.parse("2026-11-26T14:05:00Z"), asunto: "  Hola   mundo " });
    assert.equal(cita, `[correo: ${id} · 2026-11-26 · «Hola mundo»]`);
    assert.equal(textoCitaId(`Una nota que habla de esto ${cita} y sigue.`, id), true);
    assert.equal(textoCitaId(`Sin cita, solo ${id} suelto.`, id), true);
    // Un id que solo comparte prefijo no es una cita de ese correo.
    const otro = idDeSemilla("otra-cosa");
    assert.equal(textoCitaId(`[correo: ${otro} · 2026-11-26 · «Otra»]`, id), false);
});

test("base32 en minúscula: el alfabeto del contrato y sin relleno", () => {
    const cinco = base32De("x", 5);
    assert.equal(cinco.length, 5);
    assert.match(cinco, /^[0-9a-hjkmnp-tv-z]+$/, `fuera del alfabeto: ${cinco}`);
    // Determinista y distinto para entradas distintas.
    assert.equal(base32De("x", 12), base32De("x", 12));
    assert.notEqual(base32De("x", 12), base32De("y", 12));
});
