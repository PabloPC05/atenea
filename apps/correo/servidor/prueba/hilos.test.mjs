// La lista dice de qué conversación es cada correo y cuántos mensajes tiene (para que la web enseñe una fila por conversación),
// solo si se le pide: sin `hilos` la lista queda como era.
//
// Nada real: la copia local en una carpeta temporal, sin proveedores.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearMotor } from "../motor.mjs";

const HORA = 3_600_000;

function montar() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-hilos-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    for (const id of ["aaaa11112222", "bbbb22223333"]) {
        almacen.guardarCuenta({ id, correo: `${id.slice(0, 4)}@ejemplo.com`, tipo: "imap", nombre: id.slice(0, 4), remitentes: [], config: {} });
        almacen.guardarCarpeta(id, { ruta: "INBOX", nombre: "INBOX", uso: "entrada", separador: "/" });
    }
    const ahora = Date.now();
    let n = 0;
    const guardar = ({ cuenta = "aaaa11112222", hilo, leido = true, hace }) => {
        const id = `c_hilos${String(++n).padStart(4, "0")}`;
        almacen.guardarMensaje({
            id, cuenta, id_c: id, hilo, message_id: `<${id}@ejemplo.com>`, asunto: `Asunto ${n}`, de_nombre: "Luis", de_correo: "luis@ejemplo.com",
            para: [{ name: "", address: "ana@ejemplo.com" }], cc: null, fecha: ahora - hace * HORA, extracto: "hola", cuerpo_texto: "hola", cuerpo_html: null,
            cuerpo_ok: 1, leido, destacado: false, con_adjuntos: 0, adjuntos: [], carpetas: JSON.stringify(["INBOX"]), usos: ["entrada"]
        });
        return id;
    };
    const motor = crearMotor({ almacen, conectores: {}, log: () => {} });
    return { almacen, motor, guardar, limpiar: () => { almacen.cerrar(); rmSync(carpeta, { recursive: true, force: true }); } };
}

test("con `hilos`, cada correo dice su conversación, cuántos mensajes tiene y cuántos sin leer", async () => {
    const { motor, guardar, limpiar } = montar();
    try {
        guardar({ hilo: "<h1@ejemplo.com>", hace: 5 });
        guardar({ hilo: "<h1@ejemplo.com>", hace: 4, leido: false });
        const nuevo = guardar({ hilo: "<h1@ejemplo.com>", hace: 3, leido: false });
        const suelto = guardar({ hilo: "<h2@ejemplo.com>", hace: 1 });
        const { correos } = await motor.llamar("correos", { hilos: true }, { permisos: ["leer"], sujeto: "prueba" });
        const fila = correos.find(c => c.id === nuevo);
        assert.equal(fila.hilo, "<h1@ejemplo.com>");
        assert.equal(fila.mensajes_en_hilo, 3);
        assert.equal(fila.sin_leer_en_hilo, 2);
        const otra = correos.find(c => c.id === suelto);
        assert.equal(otra.mensajes_en_hilo, 1);
        assert.equal(otra.sin_leer_en_hilo, 0);
    } finally {
        limpiar();
    }
});

test("una conversación se cuenta por cuenta: el mismo hilo en dos buzones no se suma", async () => {
    const { motor, guardar, limpiar } = montar();
    try {
        const ana = guardar({ cuenta: "aaaa11112222", hilo: "<mismo@ejemplo.com>", hace: 2 });
        guardar({ cuenta: "bbbb22223333", hilo: "<mismo@ejemplo.com>", hace: 1 });
        const { correos } = await motor.llamar("correos", { hilos: true, cuenta: "aaaa11112222" }, { permisos: ["leer"], sujeto: "prueba" });
        assert.equal(correos.find(c => c.id === ana).mensajes_en_hilo, 1);
    } finally {
        limpiar();
    }
});

test("sin `hilos`, la lista queda como era (sin `hilo` ni contadores)", async () => {
    const { motor, guardar, limpiar } = montar();
    try {
        guardar({ hilo: "<h1@ejemplo.com>", hace: 1 });
        const { correos } = await motor.llamar("correos", {}, { permisos: ["leer"], sujeto: "prueba" });
        assert.equal(correos.length, 1);
        assert.equal("hilo" in correos[0], false);
        assert.equal("mensajes_en_hilo" in correos[0], false);
    } finally {
        limpiar();
    }
});
