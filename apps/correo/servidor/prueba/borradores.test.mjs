// Los borradores con versiones (decisión del encargo): una edición vieja **no pisa** una nueva, y se avisa si mientras tanto se
// editó, se borró o se envió en otro sitio.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";

const CUENTA = { id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Juguete" };

async function montar() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-borradores-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: {
                INBOX: { mensajes: [] }, Enviados: { mensajes: [] },
                Borradores: { mensajes: [] }, Papelera: { mensajes: [] }
            }
        }]
    });
    almacen.guardarCuenta({
        ...CUENTA,
        config: {
            imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@ejemplo.com", clave: { valor: "clave-de-juguete" } },
            smtp: { host: "127.0.0.1", puerto: 1, tls: false, exigirTls: false }
        }
    });
    for (const [ruta, nombre, uso] of [["Borradores", "Borradores", "borradores"], ["Enviados", "Enviados", "enviados"]]) {
        almacen.guardarCarpeta(CUENTA.id, { ruta, nombre, uso });
    }
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const motor = crearMotor({ almacen, conectores, log: () => {} });
    return {
        almacen, motor, imap,
        cerrar: async () => {
            almacen.cerrar();
            await imap.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("un borrador nace en la versión 1 y se puede leer y editar con su versión", async () => {
    const s = await montar();
    try {
        const creado = await s.motor.llamar("guardar_borrador", {
            cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Borrador", texto: "Primera versión."
        });
        assert.match(creado.id, /^c_[0-9a-hjkmnp-tv-z]{12}$/, "el id es el c_ del contrato");
        assert.equal(creado.version, 1);

        const leido = await s.motor.llamar("leer_borrador", { id: creado.id });
        assert.equal(leido.id, creado.id);
        assert.equal(leido.version, 1, "al leerlo dice su versión (lo que hay que mandar al guardarlo)");
        assert.match(leido.texto, /Primera versión/);

        // Editar con la versión buena: sube a la 2.
        const editado = await s.motor.llamar("guardar_borrador", {
            id: creado.id, version: 1, cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Borrador", texto: "Segunda versión."
        });
        assert.equal(editado.version, 2, JSON.stringify(editado));
        assert.equal(editado.id, creado.id, "el `c_` no cambia al editar");
        const releido = await s.motor.llamar("leer_borrador", { id: creado.id });
        assert.equal(releido.version, 2);
        assert.match(releido.texto, /Segunda versión/);
    } finally {
        await s.cerrar();
    }
});

test("una edición vieja no pisa una nueva: se avisa con 409 y no se guarda nada", async () => {
    const s = await montar();
    try {
        const creado = await s.motor.llamar("guardar_borrador", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Carrera", texto: "Base." });
        const primera = await s.motor.llamar("guardar_borrador", { id: creado.id, version: 1, cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Carrera", texto: "Desde el Mac." });
        assert.equal(primera.version, 2);

        // La ventana que tenía la versión 1 (la del móvil) guarda después: no puede machacar la 2.
        await assert.rejects(
            () => s.motor.llamar("guardar_borrador", { id: creado.id, version: 1, cuenta: CUENTA.id, asunto: "Carrera", texto: "Desde el móvil, tarde." }),
            e => {
                assert.equal(e.http, 409);
                assert.equal(e.codigoTexto, "conflicto_de_version");
                assert.equal(e.detalle.version_actual, 2, "tiene que decir la versión que hay");
                assert.match(e.message, /se editó en otro sitio/);
                return true;
            }
        );
        // Y el texto del borrador sigue siendo el de la versión 2.
        assert.match((await s.motor.llamar("leer_borrador", { id: creado.id })).texto, /Desde el Mac/);
    } finally {
        await s.cerrar();
    }
});

test("editar sin decir la versión no se admite (así nadie pisa sin querer)", async () => {
    const s = await montar();
    try {
        const creado = await s.motor.llamar("guardar_borrador", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Sin versión", texto: "Base." });
        await assert.rejects(
            () => s.motor.llamar("guardar_borrador", { id: creado.id, cuenta: CUENTA.id, asunto: "Sin versión", texto: "Otra." }),
            e => e.http === 400 && e.codigoTexto === "falta_version" && e.detalle.version_actual === 1
        );
    } finally {
        await s.cerrar();
    }
});

test("si el borrador se borró o se envió en otro sitio, guardarlo encima avisa", async () => {
    const s = await montar();
    try {
        const borrado = await s.motor.llamar("guardar_borrador", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Se borra", texto: "Base." });
        await s.motor.llamar("borrar_borrador", { id: borrado.id });
        await assert.rejects(
            () => s.motor.llamar("guardar_borrador", { id: borrado.id, version: 1, cuenta: CUENTA.id, asunto: "Se borra", texto: "Tarde." }),
            e => {
                // Ya no está en la copia: se dice (no se resucita).
                assert.equal(e.http, 400);
                assert.match(e.message, /no hay el correo/);
                return true;
            }
        );

        // Y el que se envió en otro sitio se cuenta con su estado.
        const enviado = await s.motor.llamar("guardar_borrador", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Se envía", texto: "Base." });
        s.almacen.marcarBorrador(enviado.id, "enviado");
        await assert.rejects(
            () => s.motor.llamar("guardar_borrador", { id: enviado.id, version: 1, cuenta: CUENTA.id, asunto: "Se envía", texto: "Tarde." }),
            e => e.http === 409 && e.codigoTexto === "borrador_enviado"
        );
    } finally {
        await s.cerrar();
    }
});
