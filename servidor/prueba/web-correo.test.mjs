// Lo que la comprobación de la web de Correo encontró del lado del servidor (hallazgos 4, 5, 6, 7 y el `html` que no mandaba
// `leer`):
//
//   · la bandeja unificada de dos cuentas **pagina sin saltarse correos** (65 de 66 antes);
//   · `responder` no pone tu propia dirección en «Para»;
//   · un borrador guardado **conserva los adjuntos** que no le llegan en el guardado;
//   · `leer` devuelve el `html` del correo **tal cual**, sin limpiarlo;
//   · las rutas `/correos…` llegan al motor, y `buscar` pagina con `siguiente` (§5 y §7).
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
import { idDeCorreo } from "../ids.mjs";
import { partirDe } from "../sincronizador.mjs";
import { levantarApiDeJuguete } from "./api-juguete.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";

const CUENTA = { id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Ana" };
const OTRA = { id: "bbbb333344", correo: "bea@ejemplo.com", tipo: "imap", nombre: "Bea" };

/** Un almacén con dos cuentas y sus carpetas; sin proveedor, que aquí solo se lee la copia. */
function montar(heder = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-web-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    for (const c of [CUENTA, OTRA]) {
        almacen.guardarCuenta({ ...c, config: { copia: true, ...(heder.config ?? {}) } });
        for (const [ruta, nombre, uso] of [["INBOX", "Recibidos", "entrada"], ["Enviados", "Enviados", "enviados"], ["Borradores", "Borradores", "borradores"], ["Papelera", "Papelera", "papelera"]]) {
            almacen.guardarCarpeta(c.id, { ruta, nombre, uso });
        }
    }
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0 });
    return {
        carpeta, almacen, motor, conectores,
        cerrar: () => {
            almacen.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/** Un correo en la copia de una cuenta, con su `c_` del contrato. */
function sembrar(almacen, cuenta, n, { fecha = Date.now(), asunto = `Correo ${n}`, de = "luis@ejemplo.com", para = [cuenta.correo], cuerpoHtml = null } = {}) {
    const messageId = `<${n}-${cuenta.id}@ejemplo.com>`;
    const id = `${cuenta.id}.INBOX.${n}`;
    almacen.guardarMensaje({
        id, cuenta: cuenta.id, message_id: messageId, asunto, de_correo: de,
        para: JSON.stringify(para.map(direccion => ({ name: "", address: direccion }))),
        fecha, cuerpo_texto: `Cuerpo del ${n}.`, cuerpo_html: cuerpoHtml, cuerpo_ok: 1,
        id_c: idDeCorreo({ messageId }), carpetas: JSON.stringify(["INBOX"]), en_bandeja: 1
    });
    return { id, idC: idDeCorreo({ messageId }) };
}

test("hallazgo 7: la bandeja unificada de dos cuentas pagina sin saltarse ningún correo", { timeout: 60_000 }, async () => {
    const s = montar();
    const api = await levantarApiDeJuguete({ llamar: s.motor.llamar });
    try {
        // 66 correos entre las dos cuentas, con fechas que se intercalan (lo normal en una bandeja unificada).
        for (let i = 0; i < 66; i += 1) {
            const cuenta = i % 2 ? CUENTA : OTRA;
            sembrar(s.almacen, cuenta, i, { fecha: Date.now() - i * 60_000 });
        }
        const vistas = [];
        const paginas = [];
        let ruta = "/api/v1/correo/correos?limite=10";
        for (let pagina = 0; pagina < 20; pagina += 1) {
            const r = await api.pedir("GET", ruta, { permisos: ["leer"] });
            assert.equal(r.estado, 200, r.texto);
            paginas.push(r.json.correos.length);
            vistas.push(...r.json.correos.map(c => c.id));
            if (!r.json.siguiente) break;
            ruta = `/api/v1/correo/correos?limite=10&despues=${encodeURIComponent(r.json.siguiente)}`;
        }
        assert.equal(vistas.length, 66, `la bandeja dio ${vistas.length} de 66 correos (páginas ${JSON.stringify(paginas)})`);
        assert.equal(new Set(vistas).size, 66, `hay correos repetidos: ${vistas.length - new Set(vistas).size}`);
        assert.deepEqual(paginas.slice(0, -1), [10, 10, 10, 10, 10, 10], `las páginas no son de 10: ${JSON.stringify(paginas)}`);
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

/** Las direcciones de un `para`/`cc` de `preparar`, vengan como cadena o como `{ name, address }`. */
const direcciones = valor => (valor ?? [])
    .map(x => (typeof x === "string" ? partirDe(x).correo : (x?.address ?? x?.correo ?? null)))
    .filter(Boolean);

test("hallazgo 5: responder no pone tu propia dirección en «Para»", { timeout: 60_000 }, async () => {
    const s = montar();
    try {
        // Un correo de Marta a Ana: se responde a Marta. (Bea es otra cuenta de Ana: desde el encargo de responder, también es «propia».)
        const deBea = sembrar(s.almacen, CUENTA, 1, { de: "Marta <marta@ejemplo.com>", para: [CUENTA.correo] });
        const uno = await s.motor.llamar("preparar", { id: deBea.idC });
        assert.deepEqual(direcciones(uno.para), ["marta@ejemplo.com"], `se responde a ${JSON.stringify(uno.para)}`);
        // Uno que salió de tu propio buzón (o te lo mandaste a ti misma): no hay a quién responderse a uno mismo.
        const propio = sembrar(s.almacen, CUENTA, 2, { de: CUENTA.correo, para: [CUENTA.correo] });
        const dos = await s.motor.llamar("preparar", { id: propio.idC });
        assert.deepEqual(direcciones(dos.para), [], `responder a un correo tuyo te pone a ti: ${JSON.stringify(dos.para)}`);
        assert.equal(dos.deSugerido, CUENTA.correo);
        // Con «a todos», la propia dirección tampoco está en el `cc`.
        const conCopia = sembrar(s.almacen, CUENTA, 3, { de: "Marta <marta@ejemplo.com>", para: [CUENTA.correo], cc: [CUENTA.correo] });
        const tres = await s.motor.llamar("preparar", { id: conCopia.idC, a_todos: true });
        assert.deepEqual(direcciones(tres.para), ["marta@ejemplo.com"], JSON.stringify(tres.para));
        assert.deepEqual(direcciones(tres.cc), [], `el cc lleva tu propia dirección: ${JSON.stringify(tres.cc)}`);
    } finally {
        s.cerrar();
    }
});

test("hallazgo 4: un borrador guardado conserva los adjuntos que no le llegan en el guardado", { timeout: 60_000 }, async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-web-borrador-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    try {
        almacen.guardarCuenta({
            ...CUENTA,
            config: {
                imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@ejemplo.com", clave: { valor: "clave-de-juguete" } },
                smtp: { host: "127.0.0.1", puerto: 1, tls: false, exigirTls: false }
            }
        });
        almacen.guardarCarpeta(CUENTA.id, { ruta: "Borradores", nombre: "Borradores", uso: "borradores" });
        const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
        const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0 });
        const contenido = Buffer.from("Esto es el adjunto del borrador.\n", "utf8").toString("base64");

        // Primero se guarda con el adjunto; después, como hace la web, se guarda el texto **sin** `adjuntos`.
        const creado = await motor.llamar("guardar_borrador", {
            cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Con adjunto", texto: "Primera.",
            adjuntos: [{ nombre: "nota.txt", tipo: "text/plain", base64: contenido }]
        });
        const conAdjunto = await motor.llamar("leer_borrador", { id: creado.id });
        assert.equal(conAdjunto.adjuntos?.length, 1, `el borrador nació sin su adjunto: ${JSON.stringify(conAdjunto.adjuntos)}`);

        const editado = await motor.llamar("guardar_borrador", {
            id: creado.id, version: 1, cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Con adjunto", texto: "Segunda, sin mandar adjuntos."
        });
        assert.equal(editado.version, 2, JSON.stringify(editado));
        const despues = await motor.llamar("leer_borrador", { id: creado.id });
        assert.equal(despues.adjuntos?.length, 1, `el guardado se llevó por delante el adjunto: ${JSON.stringify(despues.adjuntos)}`);
        assert.equal(despues.adjuntos[0].nombre, "nota.txt");
        assert.equal(despues.adjuntos[0].tamano, Buffer.from(contenido, "base64").length, "el adjunto tiene que ser el mismo, con sus bytes");

        // Quitarlo sí se puede: `adjuntos: []` es «no lleva ninguno», distinto de no mandarlo.
        await motor.llamar("guardar_borrador", {
            id: creado.id, version: 2, cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Con adjunto", texto: "Sin adjuntos.", adjuntos: []
        });
        const sinNada = await motor.llamar("leer_borrador", { id: creado.id });
        assert.equal((sinNada.adjuntos ?? []).length, 0, `no se pudo quitar el adjunto: ${JSON.stringify(sinNada.adjuntos)}`);
    } finally {
        almacen.cerrar();
        await imap.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("«la API no manda el html»: `leer` devuelve el html del correo tal cual, sin limpiarlo", { timeout: 60_000 }, async () => {
    const s = montar();
    const api = await levantarApiDeJuguete({ llamar: s.motor.llamar });
    try {
        // Un html «sucio» a propósito: el servidor no lo toca (lo aísla quien lo pinta).
        const html = '<html><body><p style="color:red">Hola <b>mundo</b> &amp; adiós</p><script>alert("x")</script></body></html>';
        const sembrado = sembrar(s.almacen, CUENTA, 1, { cuerpoHtml: html });
        const r = await api.pedir("POST", "/api/v1/correo/leer", { cuerpo: { id: sembrado.idC }, permisos: ["leer"] });
        assert.equal(r.estado, 200, r.texto);
        assert.equal(r.json.html, html, "el html tiene que llegar byte a byte, sin limpiarlo");
        // Y sigue estando ahí cuando el html no lo tiene: `null`, no ausente, para que se vea que se miró.
        const sinHtml = sembrar(s.almacen, CUENTA, 2);
        const r2 = await api.pedir("POST", "/api/v1/correo/leer", { cuerpo: { id: sinHtml.idC }, permisos: ["leer"] });
        assert.equal(r2.estado, 200, r2.texto);
        assert.equal(r2.json.html, null, JSON.stringify(r2.json.html));
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("hallazgo 6: las rutas `/correos…` llegan al motor en vez de dar 404", { timeout: 60_000 }, async () => {
    const s = montar();
    let llamadas = 0;
    const api = await levantarApiDeJuguete({
        llamar: (accion, argumentos, contexto) => {
            llamadas += 1;
            return s.motor.llamar(accion, argumentos, contexto);
        }
    });
    try {
        const sembrado = sembrar(s.almacen, CUENTA, 1);
        const lista = await api.pedir("GET", "/api/v1/correo/correos", { permisos: ["leer"] });
        assert.equal(lista.estado, 200, `GET /correos dio ${lista.estado}: ${lista.texto}`);
        assert.equal(lista.json.correos.length, 1);
        const uno = await api.pedir("GET", `/api/v1/correo/correos/${sembrado.idC}`, { permisos: ["leer"] });
        assert.equal(uno.estado, 200, `GET /correos/<c_> dio ${uno.estado}: ${uno.texto}`);
        assert.equal(uno.json.id, sembrado.idC);
        const hilo = await api.pedir("GET", `/api/v1/correo/correos/${sembrado.idC}/hilo`, { permisos: ["leer"] });
        assert.equal(hilo.estado, 200, `GET /correos/<c_>/hilo dio ${hilo.estado}: ${hilo.texto}`);
        // Y por la forma corta que reparte la puerta.
        const corta = await api.pedir("GET", "/correos", { permisos: ["leer"] });
        assert.equal(corta.estado, 200, `GET /correos (sin prefijo) dio ${corta.estado}: ${corta.texto}`);
        assert.ok(llamadas >= 4, `el motor se llamó ${llamadas} veces: alguna ruta no llegó`);
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

test("§7: `buscar` pagina con `siguiente`, como cualquier lista del contrato", { timeout: 60_000 }, async () => {
    const s = montar();
    const api = await levantarApiDeJuguete({ llamar: s.motor.llamar });
    try {
        for (let i = 0; i < 3; i += 1) sembrar(s.almacen, CUENTA, i, { fecha: Date.now() - i * 60_000, asunto: `Café ${i}` });
        const primera = await api.pedir("GET", "/api/v1/correo/buscar?q=cafe&limite=1", { permisos: ["leer"] });
        assert.equal(primera.estado, 200, primera.texto);
        assert.equal(primera.json.total, 3);
        assert.equal(primera.json.resultados.length, 1);
        assert.ok(primera.json.siguiente, `la búsqueda no trae «siguiente»: ${primera.texto}`);
        const segunda = await api.pedir("GET", `/api/v1/correo/buscar?q=cafe&limite=1&despues=${encodeURIComponent(primera.json.siguiente)}`, { permisos: ["leer"] });
        assert.equal(segunda.estado, 200, segunda.texto);
        assert.equal(segunda.json.resultados.length, 1);
        assert.notEqual(segunda.json.resultados[0].id, primera.json.resultados[0].id, "la segunda página repite el de la primera");
    } finally {
        api.cerrar();
        s.cerrar();
    }
});
