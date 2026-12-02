// Lo que la integración de Atenea encontró entre este servidor y las otras piezas (auditoría transversal, encargo de integración):
// dos desajustes que se ven desde fuera, cada uno con su prueba (fallan sin el arreglo).
//
//   1. `leer` no devolvía `destacado`: la vista de lectura de la app de Apple y de la web siempre lo veía como no destacado y
//      ofrecía «Destacar» en vez de «Quitar de destacados` (encargo de integración, punto 5).
//   2. `correo_nuevo` no llevaba `datos.aviso`, que es lo único que mira el centinela de la puerta (`puerta/src/avisos/centinela.ts`)
//      para mandar el aviso al iPhone: sin él, la puerta no avisa de nada (contrato §8).
//
// Nada real: juguetes en 127.0.0.1 y carpetas temporales.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { esIdCorreo } from "../ids.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));
const temporal = prefijo => mkdtempSync(join(tmpdir(), prefijo));

const CUENTA = {
    id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: "ana@ejemplo.com" }],
    config: { copia: true }
};

/** Un mensaje de juguete (RFC 822). */
const mensaje = ({ de = "Luis <luis@ejemplo.com>", asunto = "Un correo", fecha = "Mon, 02 Nov 2026 10:00:00 +0100", id = null, texto = "Hola." } = {}) =>
    `From: ${de}\r\nTo: Ana <ana@ejemplo.com>\r\nSubject: ${asunto}\r\nDate: ${fecha}\r\n${id ? `Message-ID: ${id}\r\n` : ""}Content-Type: text/plain; charset=utf-8\r\n\r\n${texto}\r\n`;

/** Un almacén con una cuenta y un correo en la copia, sin proveedor (para `leer`). */
function montarCopia({ destacado = false } = {}) {
    const carpeta = temporal("correo-integracion-");
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta(CUENTA);
    almacen.guardarCarpeta(CUENTA.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
    almacen.guardarMensaje({
        id: `${CUENTA.id}.aaaabbbbcc.1`, cuenta: CUENTA.id, message_id: "<integracion@ejemplo.com>",
        asunto: "Factura de la luz", de_nombre: "Luis", de_correo: "luis@ejemplo.com",
        para: [{ name: "", address: "ana@ejemplo.com" }], fecha: Date.parse("2026-11-26T14:05:00Z"),
        cuerpo_texto: "La factura de este mes.", cuerpo_ok: 1, extracto: "La factura de este mes.",
        ruta: "INBOX", uid: 1, carpetas: ["INBOX"], usos: ["entrada"], leido: false, destacado
    });
    const conectores = {
        imap: async () => { throw new Error("no hay proveedor en esta prueba"); },
        gmail: () => { throw new Error("no hay proveedor en esta prueba"); },
        smtp: async () => { throw new Error("no hay proveedor en esta prueba"); },
        olvidar: () => {}
    };
    const motor = crearMotor({ almacen, conectores, log: () => {} });
    return {
        carpeta, almacen, motor,
        cerrar: () => {
            almacen.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* 1. `leer` con `destacado`                                                                                           */
/* ------------------------------------------------------------------------------------------------------------------ */

test("leer devuelve `destacado`, como la lista: la vista de lectura sabe si ofrecer «Destacar» o «Quitar»", async () => {
    const s = montarCopia({ destacado: true });
    try {
        const c = s.almacen.listar({ n: 1 })[0].id_c;
        const leido = await s.motor.llamar("leer", { id: c });
        assert.equal(leido.id, c);
        assert.equal(leido.destacado, true, `«leer» no dice que esté destacado: ${JSON.stringify(Object.keys(leido))}`);
        // Igual que en la lista: es el mismo dato, con el mismo nombre.
        const lista = await s.motor.llamar("buscar", { consulta: "", limite: 5 });
        assert.equal(lista[0].destacado, true);
        // Y al quitarlo (en la copia; el proveedor está de juguete para esto), `leer` lo dice también: false, no `undefined`.
        s.almacen.actualizarMensaje(c, { destacado: false });
        const otraVez = await s.motor.llamar("leer", { id: c });
        assert.equal(otraVez.destacado, false, "«leer» sigue diciendo que está destacado después de quitarlo");
        assert.equal(typeof otraVez.destacado, "boolean");
    } finally {
        s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2. El aviso de `correo_nuevo`                                                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Una cuenta IMAP de juguete con sus mensajes y el sincronizador, para mirar el evento que sale. */
async function montarAviso({ mensajes = [] } = {}) {
    const carpeta = temporal("correo-integracion-aviso-");
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: mensajes.map(fuente => ({ fuente, flags: [] })) } }
        }]
    });
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta({
        ...CUENTA,
        config: { imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@ejemplo.com", clave: { valor: "clave-de-juguete" } } }
    });
    almacen.guardarCarpeta(CUENTA.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const sincro = crearSincronizador({
        almacen, conectores, log: () => {}, ventanaDias: 180, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9
    });
    return {
        carpeta, almacen, imap, sincro,
        eventos: () => almacen.eventos({ limite: 50 }).filter(e => e.tipo === "correo_nuevo"),
        cerrar: async () => {
            almacen.cerrar();
            await imap.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("correo_nuevo lleva `datos.aviso` con el remitente y el asunto: la puerta ya puede avisar al iPhone", async () => {
    const s = await montarAviso({ mensajes: [mensaje({ de: "Luis <luis@ejemplo.com>", asunto: "Factura de la luz", id: "<uno@ejemplo.com>" })] });
    try {
        await s.sincro.sincronizar(CUENTA.id);
        const eventos = s.eventos();
        assert.equal(eventos.length, 1, JSON.stringify(eventos.map(e => e.datos)));
        const datos = eventos[0].datos;
        // Lo de siempre sigue: los ids del contrato y `avisar` (compatibilidad).
        assert.ok(datos.avisar, "se perdió «avisar: true»");
        assert.deepEqual(datos.ids, [s.almacen.listar({ n: 1 })[0].id_c]);
        assert.ok(datos.ids.every(esIdCorreo));
        // Y lo nuevo: lo que mira el centinela de la puerta.
        assert.ok(datos.aviso, `el evento no lleva «aviso»: ${JSON.stringify(datos)}`);
        assert.equal(datos.aviso.titulo, "Luis", `el título tiene que ser el remitente: ${JSON.stringify(datos.aviso)}`);
        assert.equal(datos.aviso.cuerpo, "Factura de la luz", `el cuerpo tiene que ser el asunto: ${JSON.stringify(datos.aviso)}`);
    } finally {
        await s.cerrar();
    }
});

test("con varios correos nuevos, el aviso dice cuántos y el asunto del más reciente", async () => {
    const s = await montarAviso({
        mensajes: [
            mensaje({ de: "Luis <luis@ejemplo.com>", asunto: "El viejo", fecha: "Mon, 02 Nov 2026 09:00:00 +0100", id: "<viejo@ejemplo.com>" }),
            mensaje({ de: "Marta <marta@ejemplo.com>", asunto: "El nuevo", fecha: "Mon, 02 Nov 2026 11:00:00 +0100", id: "<nuevo@ejemplo.com>" })
        ]
    });
    try {
        await s.sincro.sincronizar(CUENTA.id);
        const eventos = s.eventos();
        assert.equal(eventos.length, 1, JSON.stringify(eventos.map(e => e.datos)));
        const datos = eventos[0].datos;
        assert.equal(datos.cuantos, 2);
        assert.equal(datos.aviso.titulo, "2 correos nuevos", JSON.stringify(datos.aviso));
        assert.equal(datos.aviso.cuerpo, "El nuevo", `el cuerpo tiene que ser el asunto del más reciente: ${JSON.stringify(datos.aviso)}`);
        assert.ok(datos.avisar);
    } finally {
        await s.cerrar();
    }
});

test("un correo sin nombre ni asunto no rompe el aviso: el título es la dirección y no se inventa un cuerpo", async () => {
    const s = await montarAviso({ mensajes: [mensaje({ de: "luis@ejemplo.com", asunto: "", id: "<sinasunto@ejemplo.com>", texto: "Solo el cuerpo." })] });
    try {
        await s.sincro.sincronizar(CUENTA.id);
        const datos = s.eventos()[0].datos;
        // Sin nombre, el título es la dirección. El cuerpo es el asunto (aquí no hay) o el extracto, y el extracto todavía no está:
        // el aviso sale antes de bajar los cuerpos, a propósito (no se puede retrasar la interrupción por una descarga). Lo que no
        // puede pasar es que el aviso salga sin título o con un texto inventado.
        assert.equal(datos.aviso.titulo, "luis@ejemplo.com", JSON.stringify(datos.aviso));
        assert.equal(datos.aviso.cuerpo, undefined, `no hay asunto ni extracto: no se inventa un cuerpo (${JSON.stringify(datos.aviso)})`);
        // Y con la firma que pide la puerta: un `titulo` que no está vacío.
        assert.equal(typeof datos.aviso.titulo, "string");
        assert.ok(datos.aviso.titulo.trim().length > 0);
    } finally {
        await s.cerrar();
    }
});
