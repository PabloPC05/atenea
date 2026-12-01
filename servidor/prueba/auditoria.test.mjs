// Las pruebas de lo que encontró la auditoría del PR #2: una por hallazgo, y escritas **antes** del arreglo (así que fallaban
// sin él y pasan con él).
//
//   1.1  dos envíos con la misma `Idempotency-Key` (a la vez y con el proveedor caído) → un solo correo;
//   1.2  `GET /correos/<c_>?marcar_leido=1` con solo `leer` → 403;
//   1.3  `GET /oauth/volver` (ruta pública, contrato §3) canjea el código con su `state` de un solo uso y PKCE;
//   v0.2 una firma que ya se aceptó, repetida dentro de la ventana → 401;
//   2.1  el mismo `Message-ID` en dos cuentas: dos filas y un solo aviso;
//   2.2  un envío atascado en `enviando` se pasa a `dudoso` y se cuenta;
//   2.3  dos ediciones simultáneas del mismo borrador con la misma versión → una sola;
//   2.4  el flujo de eventos no repite lo que ya pasó y `Last-Event-ID` sirve;
//   2.5  `guardar_borrador` con el id de un correo recibido → 409 y la copia intacta;
//   2.6  editar un borrador por IMAP no deja el anterior en la carpeta.
//
// Nada real: juguetes en 127.0.0.1 y carpetas temporales.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearCuentasApi } from "../cuentas-api.mjs";
import { crearMotor } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import * as puerta from "../puerta.mjs";
import { firmar } from "../puerta.mjs";
import { levantarApiDeJuguete, CLAVE_PUERTA } from "./api-juguete.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));
const temporal = prefijo => mkdtempSync(join(tmpdir(), prefijo));

const CUENTA = {
    id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: "ana@ejemplo.com" }],
    config: { copia: true, smtp: { exigirTls: false } }
};

function almacenTemporal(prefijo = "correo-auditoria-") {
    const carpeta = temporal(prefijo);
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    return { carpeta, almacen, cerrar: () => { almacen.cerrar(); rmSync(carpeta, { recursive: true, force: true }); } };
}

/**
 * Un almacén con su cuenta de IMAP y un juguete de IMAP y otro de SMTP levantados. `tarda` retrasa el saludo del SMTP: es lo que
 * hace que dos peticiones se pisen.
 */
async function montar({ retencionMs = 0, tarda = 0 } = {}) {
    const carpeta = temporal("correo-auditoria-envios-");
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true }, tarda });
    almacen.guardarCuenta({
        ...CUENTA,
        config: {
            ...CUENTA.config,
            imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@ejemplo.com", clave: { valor: "clave-de-juguete" } },
            smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
        }
    });
    for (const [ruta, nombre, uso] of [["INBOX", "Recibidos", "entrada"], ["Enviados", "Enviados", "enviados"], ["Borradores", "Borradores", "borradores"], ["Papelera", "Papelera", "papelera"]]) {
        almacen.guardarCarpeta(CUENTA.id, { ruta, nombre, uso });
    }
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs });
    const api = await levantarApiDeJuguete({
        llamar: (accion, argumentos, contexto) => motor.llamar(accion, argumentos, contexto),
        cuentas: null, eventos: null, salud: null,
        idempotencia: almacen.idempotencia,
        guardarIdempotencia: almacen.guardarIdempotencia,
        reservarIdempotencia: almacen.reservarIdempotencia,
        liberarIdempotencia: almacen.liberarIdempotencia
    });
    return {
        almacen, motor, imap, smtp, api,
        cerrar: async () => {
            api.cerrar();
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* 1.1. Dos envíos con la misma Idempotency-Key                                                                        */
/* ------------------------------------------------------------------------------------------------------------------ */

test("1.1: dos envíos a la vez con la misma Idempotency-Key mandan un solo correo", async () => {
    const s = await montar({ retencionMs: 0, tarda: 400 });
    try {
        const cuerpo = { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Una sola vez", texto: "No dos." };
        const [uno, dos] = await Promise.all([
            s.api.pedir("POST", "/api/v1/correo/enviar", { cuerpo, permisos: ["enviar"], idempotencia: "la-misma-clave" }),
            s.api.pedir("POST", "/api/v1/correo/enviar", { cuerpo, permisos: ["enviar"], idempotencia: "la-misma-clave" })
        ]);
        await esperar(100);
        assert.equal(s.smtp.recibidos.length, 1, `salieron ${s.smtp.recibidos.length} correos con la misma clave`);
        assert.equal(uno.estado, 200, JSON.stringify(uno.json));
        assert.equal(dos.estado, 200, JSON.stringify(dos.json));
        assert.equal(uno.json.envio, dos.json.envio, "las dos respuestas tienen que hablar del mismo envío");
    } finally {
        await s.cerrar();
    }
});

test("1.1: con el proveedor caído, el envío se queda guardado y el reintento no lo repite", async () => {
    const s = await montar({ retencionMs: 0 });
    try {
        const cuerpo = { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Con el SMTP caído", texto: "Se reintenta solo." };
        // Con el SMTP caído (el juguete cerrado) la primera petición no lanza: deja el envío guardado y lo dice.
        await s.smtp.cerrar();
        const uno = await s.api.pedir("POST", "/api/v1/correo/enviar", { cuerpo, permisos: ["enviar"], idempotencia: "con-el-smtp-caido" });
        assert.equal(uno.estado, 200, `el contrato no admite un 5xx de un envío que ya está guardado: ${JSON.stringify(uno.json)}`);
        assert.equal(uno.json.estado, "en_espera", JSON.stringify(uno.json));
        assert.ok(uno.json.envio, "dice qué envío es");
        // El cliente hace lo que manda el contrato: reintenta con la misma clave. La respuesta es la misma y no hay envío nuevo.
        const dos = await s.api.pedir("POST", "/api/v1/correo/enviar", { cuerpo, permisos: ["enviar"], idempotencia: "con-el-smtp-caido" });
        assert.equal(dos.estado, 200, JSON.stringify(dos.json));
        assert.equal(dos.json.envio, uno.json.envio, "el reintento creó otro envío");
        assert.equal(s.almacen.enviosDe({ limite: 50 }).length, 1, "hay más de un envío guardado");
    } finally {
        await s.cerrar();
    }
});

test("1.1/3.2: la misma Idempotency-Key en dos acciones distintas no devuelve la respuesta de la primera", async () => {
    const s = montarSencillo();
    try {
        const api = await levantarApiDeJuguete({
            llamar: (accion, argumentos, contexto) => s.motor.llamar(accion, argumentos, contexto),
            idempotencia: s.almacen.idempotencia,
            guardarIdempotencia: s.almacen.guardarIdempotencia,
            reservarIdempotencia: s.almacen.reservarIdempotencia,
            liberarIdempotencia: s.almacen.liberarIdempotencia
        });
        try {
            const uno = await api.pedir("POST", "/api/v1/correo/crear_regla", {
                cuerpo: { nombre: "Una", de: "luis@ejemplo.com", mover: "Archivo" }, permisos: ["gestionar"], idempotencia: "la-misma"
            });
            assert.equal(uno.estado, 200, JSON.stringify(uno.json));
            const dos = await api.pedir("POST", "/api/v1/correo/borrar_regla", {
                cuerpo: { id: uno.json.id }, permisos: ["gestionar"], idempotencia: "la-misma"
            });
            assert.notEqual(dos.json.idempotente, true, `la segunda acción devolvió la respuesta de la primera: ${JSON.stringify(dos.json)}`);
            assert.deepEqual(Object.keys(dos.json).sort(), ["borrada"], `no se borró la regla: ${JSON.stringify(dos.json)}`);
        } finally {
            api.cerrar();
        }
    } finally {
        s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 1.2. `?marcar_leido=1` con solo `leer`                                                                              */
/* ------------------------------------------------------------------------------------------------------------------ */

test("1.2: GET /correos/<c_>?marcar_leido=1 pide el permiso «gestionar» y no marca nada con «leer»", async () => {
    const s = montarSencillo();
    try {
        const id = "aaaa111122.0123456789.1";
        s.almacen.guardarMensaje({
            id: `aaaa111122.0123456789.1`, cuenta: "aaaa111122", message_id: "<sin-leer@ejemplo.com>", asunto: "Sin leer",
            de_correo: "luis@ejemplo.com", fecha: Date.now(), ruta: "INBOX", uid: 1, carpetas: ["INBOX"], usos: ["entrada"], leido: false
        });
        const c = s.almacen.mensaje(id).id_c;
        const api = await levantarApiDeJuguete({
            llamar: (accion, argumentos, contexto) => s.motor.llamar(accion, argumentos, contexto),
            idempotencia: s.almacen.idempotencia, guardarIdempotencia: s.almacen.guardarIdempotencia,
            reservarIdempotencia: s.almacen.reservarIdempotencia, liberarIdempotencia: s.almacen.liberarIdempotencia
        });
        try {
            const conLeer = await api.pedir("GET", `/api/v1/correo/correos/${c}?marcar_leido=1`, { permisos: ["leer"] });
            assert.equal(conLeer.estado, 403, `se marcó con solo «leer»: ${JSON.stringify(conLeer.json)}`);
            assert.equal(conLeer.json.error.codigo, "sin_permiso");
            assert.equal(s.almacen.mensaje(c).leido, false, "el correo se quedó marcado");
            // Sin `marcar_leido`, leer el correo sigue valiendo con `leer`.
            const soloLeer = await api.pedir("GET", `/api/v1/correo/correos/${c}`, { permisos: ["leer"] });
            assert.equal(soloLeer.estado, 200, JSON.stringify(soloLeer.json));
            assert.equal(s.almacen.mensaje(c).leido, false, "leerlo no puede marcarlo");
        } finally {
            api.cerrar();
        }
    } finally {
        s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* Un almacén con una cuenta y un motor sin conectores, para lo que no manda correo.                                   */
/* ------------------------------------------------------------------------------------------------------------------ */

function montarSencillo() {
    const { carpeta, almacen, cerrar } = almacenTemporal();
    almacen.guardarCuenta({ id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "IMAP", remitentes: [], config: {} });
    almacen.guardarCarpeta("aaaa111122", { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
    almacen.guardarCarpeta("aaaa111122", { ruta: "Borradores", nombre: "Borradores", uso: "borradores" });
    const conectores = {
        imap: async () => { throw new Error("no hay proveedor en esta prueba"); },
        gmail: () => { throw new Error("no hay proveedor en esta prueba"); },
        smtp: async () => { throw new Error("no hay proveedor en esta prueba"); },
        olvidar: () => {}
    };
    const motor = crearMotor({ almacen, conectores, log: () => {} });
    return {
        almacen, motor, carpeta,
        cerrar: () => { almacen.cerrar(); rmSync(carpeta, { recursive: true, force: true }); }
    };
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* 1.3. La vuelta del consentimiento OAuth                                                                             */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Un servicio de tokens de juguete: comprueba el `code_verifier` (PKCE) y devuelve un `refresh_token`. */
async function tokenJuguete({ verifica } = {}) {
    const tokens = [];
    const servidor = createServer((req, res) => {
        let cuerpo = "";
        req.on("data", d => { cuerpo += d; });
        req.on("end", () => {
            const p = new URLSearchParams(cuerpo);
            const datos = Object.fromEntries(p);
            tokens.push(datos);
            if (datos.code !== "codigo-bueno") {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "invalid_grant" }));
                return;
            }
            if (verifica && !verifica(datos)) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "invalid_grant", error_description: "PKCE no cuadra" }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ access_token: "token-de-juguete", refresh_token: "refresco-de-juguete", expires_in: 3600 }));
        });
    });
    await new Promise(r => servidor.listen(0, "127.0.0.1", r));
    return {
        puerto: servidor.address().port,
        tokens,
        cerrar: () => new Promise(r => servidor.close(r))
    };
}

/** El `S256` de un `code_verifier` (RFC 7636), para comprobar el PKCE como lo haría el proveedor. */
const retoCon = (createHash, verificador) => createHash("sha256").update(String(verificador)).digest("base64url");

test("1.3: GET /oauth/volver es pública, canjea el código con su state de un solo uso y no repite", async () => {
    const { createHash } = await import("node:crypto");
    /** El reto que se pidió al autorizar: el juguete de tokens comprueba que el verificador casa con él. */
    let retoPkcePedido = null;
    const tokens = await tokenJuguete({
        verifica: d => Boolean(d.code_verifier) && retoPkcePedido !== null && retoCon(createHash, d.code_verifier) === retoPkcePedido
    });
    const s = montarSencillo();
    let api = null;
    try {
        // El state guarda el reto de PKCE: el juguete de tokens lo comprueba buscando el que se pidió al autorizar.
        const cuentas = crearCuentasApi({
            almacen: s.almacen,
            conectores: { imap: async () => { throw new Error("no"); }, gmail: () => { throw new Error("no"); }, olvidar: () => {} },
            secretos: s.carpeta,
            clientes: { google: { cliente: "cliente-de-juguete" } },
            publica: "https://atenea.ejemplo.com",
            urls: { google: `http://127.0.0.1:${tokens.puerto}/token`, googleAutorizacion: "https://accounts.google.com/o/oauth2/v2/auth" },
            log: () => {}
        });
        const alta = cuentas.alta({ correo: "ana@ejemplo.org", tipo: "gmail", oauth: { proveedor: "google" } });
        assert.ok(alta.cuenta.id, JSON.stringify(alta));
        const autorizar = cuentas.autorizar(alta.cuenta.id);
        const url = new URL(autorizar.url);
        assert.equal(url.searchParams.get("state"), autorizar.estado, "la URL lleva el state");
        const retoPkce = url.searchParams.get("code_challenge");
        assert.ok(retoPkce, `la URL no lleva code_challenge (PKCE): ${autorizar.url}`);
        assert.equal(url.searchParams.get("code_challenge_method"), "S256");
        retoPkcePedido = retoPkce;

        api = await levantarApiDeJuguete({
            llamar: async () => { throw new Error("no"); },
            cuentas,
            idempotencia: s.almacen.idempotencia, guardarIdempotencia: s.almacen.guardarIdempotencia,
            reservarIdempotencia: s.almacen.reservarIdempotencia, liberarIdempotencia: s.almacen.liberarIdempotencia
        });
        // La vuelta llega del navegador: sin sesión y sin permisos, con el sujeto `anonimo` (contrato §3).
        const volver = await api.pedir("GET", `/api/v1/correo/oauth/volver?code=codigo-bueno&state=${encodeURIComponent(autorizar.estado)}`, {
            sujeto: "anonimo", permisos: []
        });
        assert.equal(volver.estado, 200, `la vuelta del consentimiento contesta ${volver.estado}: ${JSON.stringify(volver.json)}`);
        assert.equal(volver.json.autorizada, true, JSON.stringify(volver.json));
        // El código se canjeó con el verificador que casa con el reto.
        assert.equal(tokens.tokens.length, 1, "no se canjeó el código");
        assert.ok(tokens.tokens[0].code_verifier, "al canjear no se mandó el code_verifier");

        // Y el state no vale dos veces.
        const otra = await api.pedir("GET", `/api/v1/correo/oauth/volver?code=codigo-bueno&state=${encodeURIComponent(autorizar.estado)}`, {
            sujeto: "anonimo", permisos: []
        });
        assert.equal(otra.estado, 400, `el state valió dos veces: ${JSON.stringify(otra.json)}`);
        assert.equal(otra.json.error.codigo, "estado_mal");
        assert.equal(tokens.tokens.length, 1, "se canjeó el código dos veces");
    } finally {
        api?.cerrar();
        await tokens.cerrar();
        s.cerrar();
    }
});

test("1.3: un state caducado no vale, y el de una cuenta distinta tampoco", async () => {
    const tokens = await tokenJuguete();
    const s = montarSencillo();
    let api = null;
    try {
        const cuentas = crearCuentasApi({
            almacen: s.almacen,
            conectores: { imap: async () => { throw new Error("no"); }, gmail: () => { throw new Error("no"); }, olvidar: () => {} },
            secretos: s.carpeta,
            clientes: {},
            publica: "https://atenea.ejemplo.com",
            urls: { google: `http://127.0.0.1:${tokens.puerto}/token` },
            log: () => {}
        });
        const alta = cuentas.alta({ correo: "ana@ejemplo.org", tipo: "gmail", oauth: { proveedor: "google", cliente: "cliente-de-juguete" } });
        const autorizar = cuentas.autorizar(alta.cuenta.id);
        api = await levantarApiDeJuguete({
            llamar: async () => { throw new Error("no"); },
            cuentas,
            idempotencia: s.almacen.idempotencia, guardarIdempotencia: s.almacen.guardarIdempotencia,
            reservarIdempotencia: s.almacen.reservarIdempotencia, liberarIdempotencia: s.almacen.liberarIdempotencia
        });
        // Se envejece el state a mano: 10 minutos son la vida que se le da.
        s.almacen.db.prepare("UPDATE oauth_estados SET creado = ? WHERE estado = ?").run(Date.now() - 11 * 60_000, autorizar.estado);
        const viejo = await api.pedir("GET", `/api/v1/correo/oauth/volver?code=codigo-bueno&state=${encodeURIComponent(autorizar.estado)}`, {
            sujeto: "anonimo", permisos: []
        });
        assert.equal(viejo.estado, 400, JSON.stringify(viejo.json));
        assert.equal(viejo.json.error.codigo, "estado_caducado");
        // Un state que inventado tampoco.
        const inventado = await api.pedir("GET", "/api/v1/correo/oauth/volver?code=codigo-bueno&state=inventado", {
            sujeto: "anonimo", permisos: []
        });
        assert.equal(inventado.estado, 400, JSON.stringify(inventado.json));
        assert.equal(inventado.json.error.codigo, "estado_mal");
        assert.equal(tokens.tokens.length, 0, "se canjeó un código con un state que no valía");
    } finally {
        api?.cerrar();
        await tokens.cerrar();
        s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* Contrato v0.2 (§4.4): una firma que ya se aceptó no vale dos veces                                                  */
/* ------------------------------------------------------------------------------------------------------------------ */

test("v0.2: por HTTP, la misma firma dos veces contesta 401 la segunda", async () => {
    const llamadas = [];
    const api = await levantarApiDeJuguete({
        llamar: async (accion) => { llamadas.push(accion); return { ok: true }; },
        salud: async () => ({ cola: 0 })
    });
    try {
        const hora = Date.now();
        const una = await api.pedir("GET", "/api/v1/correo/salud", { hora });
        assert.equal(una.estado, 200, JSON.stringify(una.json));
        // La misma petición otra vez (misma firma: mismo método, ruta, sujeto, permisos, hora y cuerpo).
        const otra = await api.pedir("GET", "/api/v1/correo/salud", { hora });
        assert.equal(otra.estado, 401, `la misma firma se aceptó dos veces: ${JSON.stringify(otra.json)}`);
        assert.equal(otra.json.error.codigo, "firma_repetida");
        // Y una de al lado (1 ms después) sí vale: la firma es otra.
        assert.equal((await api.pedir("GET", "/api/v1/correo/salud", { hora: hora + 1 })).estado, 200);
    } finally {
        api.cerrar();
    }
});

test("v0.2: la memoria de firmas dura un minuto, tiene techo y solo apunta las que se aceptan", () => {
    const { FirmasVistas, RETENCION_FIRMAS_MS, firmar } = puerta;
    assert.equal(RETENCION_FIRMAS_MS, 60_000, "la ventana del contrato son 60 s");
    const base = 1764000000000;
    const una = { metodo: "GET", ruta: "/buscar", sujeto: "agente:pruebas", permisos: "leer", hora: base, cuerpo: Buffer.alloc(0) };
    const firma = firmar(CLAVE_PUERTA, una);
    const memoria = new FirmasVistas({ maximo: 3 });
    const verificar = (f, ahora) => {
        try {
            puerta.verificarPeticion({
                cabeceras: {
                    "x-atenea-sujeto": una.sujeto, "x-atenea-permisos": una.permisos,
                    "x-atenea-hora": String(una.hora), "x-atenea-firma": f
                },
                metodo: una.metodo, ruta: una.ruta, cuerpo: una.cuerpo, clave: CLAVE_PUERTA,
                ahora: () => ahora, repetidas: memoria
            });
            return "pasa";
        } catch (e) {
            return e.codigo;
        }
    };
    // Se acepta una vez y, dentro de la ventana, ya no vale otra vez.
    assert.equal(verificar(firma, base), "pasa");
    assert.equal(verificar(firma, base + 25_000), "firma_repetida");
    assert.equal(verificar(firma, base + 30_000), "firma_repetida");
    // Y la memoria la suelta pasada la retención (el doble de la ventana). Justo en el borde todavía se acuerda.
    assert.equal(memoria.repetida(firma, base + RETENCION_FIRMAS_MS), true, "en el borde todavía se recuerda");
    assert.equal(memoria.repetida(firma, base + RETENCION_FIRMAS_MS + 1), false, "pasada la retención, no");
    // Una firma mala no se apunta.
    const memoria2 = new FirmasVistas();
    assert.equal(verificarMala(memoria2), "firma_mal");
    assert.equal(memoria2.tamano, 0, "una firma mala no se apunta");
    // El techo: con tres plazas, la cuarta se lleva la más vieja.
    const memoria3 = new FirmasVistas({ maximo: 3 });
    for (let i = 0; i < 3; i += 1) memoria3.apuntar(`${i}`.padStart(64, "a"), base + i);
    memoria3.apuntar("f".repeat(64), base + 3);
    assert.equal(memoria3.tamano, 3, "la memoria no crece sin fin");
    assert.equal(memoria3.repetida(`${0}`.padStart(64, "a"), base + 4), false, "la primera se fue");
});

/** Una petición con una firma mala: la memoria no puede apuntarla (y devuelve el motivo). */
function verificarMala(memoria) {
    const base = 1764000000000;
    try {
        puerta.verificarPeticion({
            cabeceras: {
                "x-atenea-sujeto": "agente:pruebas", "x-atenea-permisos": "leer", "x-atenea-hora": String(base),
                "x-atenea-firma": "1".repeat(64)
            },
            metodo: "GET", ruta: "/buscar", cuerpo: Buffer.alloc(0), clave: CLAVE_PUERTA, ahora: () => base, repetidas: memoria
        });
        return "pasa";
    } catch (e) {
        return e.codigo;
    }
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.1. El mismo Message-ID en dos cuentas                                                                            */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Un mensaje de juguete (RFC 822) con su `Message-ID`: el mismo en las dos cuentas. */
const mensajeIgual = () => Buffer.from([
    "From: Luis <luis@ejemplo.com>",
    "To: Ana <ana@ejemplo.com>",
    "Cc: dos@ejemplo.com",
    "Subject: Para las dos cuentas",
    "Date: Mon, 02 Nov 2026 10:00:00 +0100",
    "Message-ID: <igual@ejemplo.com>",
    "",
    "El mismo correo, en dos buzones.",
    ""
].join("\r\n"), "utf8");

test("2.1: el mismo Message-ID en dos cuentas deja dos copias y un solo aviso", async () => {
    const carpeta = temporal("correo-auditoria-doscuentas-");
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [
            { usuario: "ana@ejemplo.com", contrasena: "clave", carpetas: { INBOX: { mensajes: [{ fuente: mensajeIgual(), flags: [] }] } } },
            { usuario: "ana@ejemplo.org", contrasena: "clave", carpetas: { INBOX: { mensajes: [{ fuente: mensajeIgual(), flags: [] }] } } }
        ]
    });
    try {
        const ids = [];
        const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
        for (const [id, correo] of [["aaaa111122", "ana@ejemplo.com"], ["bbbb222233", "ana@ejemplo.org"]]) {
            almacen.guardarCuenta({
                id, correo, tipo: "imap", nombre: correo, remitentes: [{ name: "", address: correo }],
                config: { imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: correo, clave: { valor: "clave" } } }
            });
            almacen.guardarCarpeta(id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
            ids.push(id);
        }
        const sincro = crearSincronizador({
            almacen, conectores, log: () => {}, ventanaDias: 180, maxInicial: 100, conIdle: false,
            cadaMs: 1e9, cadaGmailMs: 1e9
        });
        const uno = await sincro.sincronizar(ids[0]);
        assert.equal(uno.nuevos.length, 1, JSON.stringify(uno));
        const dos = await sincro.sincronizar(ids[1]);
        assert.equal(dos.nuevos.length, 1, JSON.stringify(dos));

        // Dos copias, una por cuenta (antes la segunda borraba la fila de la primera).
        const filas = almacen.listar({ n: 50 });
        assert.equal(filas.length, 2, `la copia tiene ${filas.length} correos: ${JSON.stringify(filas.map(f => `${f.cuenta} ${f.id_c}`))}`);
        assert.deepEqual([...new Set(filas.map(f => f.id_c))], [uno.nuevos[0]], "el c_ es el mismo en las dos cuentas");
        assert.deepEqual(filas.map(f => f.cuenta).sort(), ["aaaa111122", "bbbb222233"]);
        // Y el `c_` sigue resolviendo (con la cuenta, o con la primera de ellas).
        assert.ok(almacen.mensaje(uno.nuevos[0]), "el c_ dejó de resolver");
        assert.ok(almacen.mensaje(uno.nuevos[0], { cuenta: "bbbb222233" }), "el c_ no resuelve con su cuenta");
        // Un solo aviso para el mismo correo: la puerta no manda dos al iPhone.
        const eventos = almacen.eventos({ limite: 50 }).filter(e => e.tipo === "correo_nuevo");
        assert.equal(eventos.length, 1, `hay ${eventos.length} avisos de correo nuevo: ${JSON.stringify(eventos.map(e => e.datos))}`);
        assert.deepEqual(eventos[0].datos.ids, [uno.nuevos[0]]);
    } finally {
        almacen.cerrar();
        await imap.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.2. Un envío que se queda en «enviando»                                                                            */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.2: un envío atascado en «enviando» pasa a dudoso, se mira y se cuenta en /salud", async () => {
    const s = montarSencillo();
    try {
        // El proceso se murió justo después de apuntar «enviando»: la fila lleva diez minutos así.
        s.almacen.guardarEnvio({
            id: "abcd1234", cuenta: "aaaa111122", id_c: "c_aaaaaaaaaaaa", message_id: "<atascado@ejemplo.com>",
            estado: "enviando", retiene_hasta: 0, datos: { de: "ana@ejemplo.com", para: [{ correo: "luis@ejemplo.com" }] }
        });
        s.almacen.db.prepare("UPDATE envios SET actualizado = ?, creado = ? WHERE id = ?").run(Date.now() - 10 * 60_000, Date.now() - 10 * 60_000, "abcd1234");
        s.almacen.guardarMimeEnvio("abcd1234", Buffer.from("From: ana@ejemplo.com\r\n\r\nHola\r\n"));

        const r = await s.motor.procesarEnvios();
        assert.ok(r.mirados >= 1, `el envío atascado no se miró: ${JSON.stringify(r)}`);
        const envio = s.almacen.envio("abcd1234");
        assert.notEqual(envio.estado, "enviando", "el envío se quedó colgado en «enviando»");
        assert.equal(envio.estado, "dudoso", `tenía que pasar a dudoso (para comprobarlo con el proveedor): ${envio.estado}`);
        // Y se ve en lo que cuenta el servicio.
        assert.equal(typeof s.motor.saludEnvios?.().enviando, "number", "el motor no cuenta los que están enviando");
        assert.equal(s.motor.saludEnvios().enviando, 0, "después de la pasada no queda ninguno en «enviando»");
    } finally {
        s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.3. Dos ediciones a la vez con la misma versión                                                                    */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.3: dos ediciones simultáneas del mismo borrador con la misma versión: una sola", async () => {
    const s = await montar({ retencionMs: 0 });
    try {
        const alta = await s.motor.llamar("guardar_borrador", {
            cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Borrador", texto: "Primera versión."
        });
        assert.equal(alta.version, 1, JSON.stringify(alta));
        // Dos ediciones a la vez, las dos con la versión 1: la segunda tiene que dar 409.
        const [una, otra] = await Promise.allSettled([
            s.motor.llamar("guardar_borrador", { id: alta.id, cuenta: CUENTA.id, version: 1, para: ["luis@ejemplo.com"], asunto: "Una", texto: "Una." }),
            s.motor.llamar("guardar_borrador", { id: alta.id, cuenta: CUENTA.id, version: 1, para: ["luis@ejemplo.com"], asunto: "Otra", texto: "Otra." })
        ]);
        const bien = [una, otra].filter(r => r.status === "fulfilled");
        const mal = [una, otra].filter(r => r.status === "rejected");
        assert.equal(bien.length, 1, `se aceptaron ${bien.length} de dos ediciones con la misma versión`);
        assert.equal(mal.length, 1, "la que pierde tiene que contestar 409, no colarse");
        assert.equal(mal[0].reason?.http, 409, `la que pierde contestó ${mal[0].reason?.http}: ${mal[0].reason?.message}`);
        assert.equal(mal[0].reason?.codigoTexto, "conflicto_de_version");
        // Y la copia del borrador es la de la que ganó, con la versión 2.
        const guardado = s.almacen.mensaje(alta.id);
        assert.equal(s.almacen.borrador(alta.id).version, 2, "la versión del borrador no es la que se guardó");
        assert.ok(["Una", "Otra"].includes(guardado.asunto), JSON.stringify(guardado.asunto));
    } finally {
        await s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.4. El flujo de eventos no repite lo que ya pasó                                                                   */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Lee del flujo de eventos hasta ver `cuantos` eventos (o colgarse). Devuelve los `id:` que llegaron. */
async function leerIdsDelFlujo({ puerto, hora, lastEventId, cuantos, ruta = "/api/v1/correo/eventos" }) {
    const control = new AbortController();
    const firma = firmar(CLAVE_PUERTA, {
        metodo: "GET", ruta, sujeto: "agente:pruebas", permisos: "leer", hora, cuerpo: Buffer.alloc(0)
    });
    const cabeceras = {
        "X-Atenea-Sujeto": "agente:pruebas", "X-Atenea-Permisos": "leer", "X-Atenea-Hora": String(hora), "X-Atenea-Firma": firma
    };
    if (lastEventId !== undefined) cabeceras["Last-Event-ID"] = String(lastEventId);
    let texto = "";
    try {
        const r = await fetch(`http://127.0.0.1:${puerto}${ruta}`, { headers: cabeceras, signal: control.signal });
        assert.equal(r.status, 200);
        const lector = r.body.getReader();
        const limite = Date.now() + 3_000;
        while (Date.now() < limite) {
            const { value, done } = await Promise.race([
                lector.read(),
                new Promise(r2 => setTimeout(() => r2({ value: undefined, done: false }), 200))
            ]);
            if (value) texto += Buffer.from(value).toString("utf8");
            if ((texto.match(/^id: /gm) ?? []).length >= cuantos || done) break;
        }
    } catch {
        /* el corte del flujo es lo normal */
    } finally {
        control.abort();
    }
    return [...texto.matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1]));
}

test("2.4: el flujo de eventos no repite lo que ya pasó y Last-Event-ID sirve para no perder nada", async () => {
    const s = montarSencillo();
    // Los eventos, como los monta el servicio (servidor.mjs): el replay va **dentro** de `suscribir`, con su `desde`.
    const comoElServicio = e => ({ tipo: e.tipo, id: e.id, fecha: new Date(e.hora).toISOString(), datos: e.datos });
    const eventos = {
        suscribir: (fn, { desde = 0 } = {}) => {
            for (const e of s.almacen.eventos({ desde, limite: 100 })) fn(comoElServicio(e));
            return s.almacen.escuchar(e => fn(comoElServicio(e)));
        },
        pasados: ({ desde = 0 } = {}) => s.almacen.eventos({ desde, limite: 100 }).map(comoElServicio)
    };
    const api = await levantarApiDeJuguete({
        llamar: async () => ({}),
        eventos,
        idempotencia: s.almacen.idempotencia, guardarIdempotencia: s.almacen.guardarIdempotencia,
        reservarIdempotencia: s.almacen.reservarIdempotencia, liberarIdempotencia: s.almacen.liberarIdempotencia
    });
    try {
        for (let i = 0; i < 3; i += 1) s.almacen.anotarEvento({ tipo: "correo_nuevo", cuenta: "aaaa111122", datos: { ids: [`c_${i}`], cuantos: 1, avisar: true } });
        // Desde el principio: los tres, una vez cada uno.
        const todos = await leerIdsDelFlujo({ puerto: api.puerto, hora: Date.now(), lastEventId: 0, cuantos: 3 });
        assert.deepEqual(todos, [1, 2, 3], `el flujo mandó ${JSON.stringify(todos)}`);
        // Y con `Last-Event-ID: 2`, solo el que falta.
        const resto = await leerIdsDelFlujo({ puerto: api.puerto, hora: Date.now() + 1, lastEventId: 2, cuantos: 1 });
        assert.deepEqual(resto, [3], `con Last-Event-ID: 2 el flujo mandó ${JSON.stringify(resto)}`);
    } finally {
        api.cerrar();
        s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.5. Guardar un borrador con el id de un correo recibido                                                            */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.5: guardar_borrador con el id de un correo recibido contesta 409 y no toca la copia", async () => {
    const s = montarSencillo();
    try {
        const id = "aaaa111122.0123456789.7";
        s.almacen.guardarMensaje({
            id, cuenta: "aaaa111122", message_id: "<recibido@ejemplo.com>", asunto: "Recibido",
            de_correo: "luis@ejemplo.com", fecha: Date.now(), ruta: "INBOX", uid: 7, carpetas: ["INBOX"], usos: ["entrada"], leido: true
        });
        const c = s.almacen.mensaje(id).id_c;
        await assert.rejects(
            () => s.motor.llamar("guardar_borrador", { id: c, cuenta: "aaaa111122", version: 0, para: ["luis@ejemplo.com"], asunto: "No", texto: "No." }),
            e => {
                assert.equal(e.http, 409, `contestó ${e.http}: ${e.message}`);
                assert.equal(e.codigoTexto, "no_es_borrador");
                return true;
            }
        );
        const sigue = s.almacen.mensaje(c);
        assert.ok(sigue, "la fila del correo recibido desapareció");
        assert.equal(sigue.asunto, "Recibido");
        assert.equal(sigue.en_borradores, false);
    } finally {
        s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.6. Editar un borrador por IMAP no deja el anterior en la carpeta                                                   */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.6: editar un borrador por IMAP deja un solo borrador en la carpeta del proveedor", async () => {
    const s = await montar({ retencionMs: 0 });
    try {
        const alta = await s.motor.llamar("guardar_borrador", {
            cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Borrador", texto: "Primera versión."
        });
        assert.equal(alta.version, 1, JSON.stringify(alta));
        const edicion = await s.motor.llamar("guardar_borrador", {
            id: alta.id, cuenta: CUENTA.id, version: 1, para: ["luis@ejemplo.com"], asunto: "Borrador editado", texto: "Segunda versión."
        });
        assert.equal(edicion.version, 2, JSON.stringify(edicion));
        // En la carpeta Borradores del proveedor tiene que quedar **uno** (antes quedaban dos: el viejo con el mismo Message-ID).
        const cuenta = s.imap.estado.cuentas.find(c => c.usuario === "ana@ejemplo.com");
        const enBorradores = cuenta.carpetas.get("Borradores").mensajes;
        assert.equal(enBorradores.length, 1, `quedan ${enBorradores.length} mensajes en Borradores`);
        assert.match(enBorradores[0].fuente.toString("utf8"), /Borrador editado/, "el que queda es el bueno");
    } finally {
        await s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 3.3. El nombre del adjunto: `filename` manda sobre `name`                                                           */
/* ------------------------------------------------------------------------------------------------------------------ */

test("3.3: con `name` y `filename` distintos, el adjunto se queda con el `filename`", async () => {
    const { analizar } = await import("../mime.mjs");
    const fuente = [
        "From: Luis <luis@ejemplo.com>",
        "To: Ana <ana@ejemplo.com>",
        "Subject: Con dos nombres",
        "Date: Mon, 02 Nov 2026 10:00:00 +0100",
        "Message-ID: <dos-nombres@ejemplo.com>",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="b1"',
        "",
        "--b1",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "El cuerpo.",
        "--b1",
        "Content-Type: application/pdf; name=\"el-que-no-es.pdf\"",
        "Content-Disposition: attachment; filename=\"el-bueno.pdf\"",
        "Content-Transfer-Encoding: base64",
        "",
        "JVBERi0xLjQK",
        "--b1--",
        ""
    ].join("\r\n");
    const analizado = analizar(Buffer.from(fuente, "utf8"));
    const adjunto = (analizado.adjuntos ?? []).find(a => !a.enLinea);
    assert.ok(adjunto, JSON.stringify(analizado.adjuntos));
    assert.equal(adjunto.nombre, "el-bueno.pdf", `se guardó como «${adjunto.nombre}»`);
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 3.5. La base nace 0600 (ahí va la copia de todo el correo)                                                          */
/* ------------------------------------------------------------------------------------------------------------------ */

test("3.5: la base y sus ficheros del WAL nacen 0600, y su carpeta 0700", () => {
    const carpeta = temporal("correo-auditoria-permisos-");
    const ruta = join(carpeta, "correo.db");
    const almacen = abrirAlmacen({ ruta, log: () => {} });
    try {
        almacen.guardarCuenta({ id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "x", remitentes: [], config: {} });
        const modo = r => (statSync(r).mode & 0o777).toString(8);
        assert.equal(modo(ruta), "600", `la base nace ${modo(ruta)}`);
        for (const sufijo of ["-wal", "-shm"]) {
            if (existsSync(ruta + sufijo)) assert.equal(modo(ruta + sufijo), "600", `el ${sufijo} nace ${modo(ruta + sufijo)}`);
        }
        assert.equal((statSync(carpeta).mode & 0o777).toString(8), "700", "la carpeta de datos tiene que ser 0700");
    } finally {
        almacen.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 3.9. Los secretos declarados por la API se quedan dentro de `secretos/`                                             */
/* ------------------------------------------------------------------------------------------------------------------ */

test("3.9: un alta con un secreto fuera de la carpeta de secretos se rechaza", async () => {
    const s = montarSencillo();
    try {
        const cuentas = crearCuentasApi({
            almacen: s.almacen,
            conectores: { imap: async () => { throw new Error("no"); }, gmail: () => { throw new Error("no"); }, olvidar: () => {} },
            secretos: s.carpeta,
            clientes: {},
            publica: "https://atenea.ejemplo.com",
            urls: {},
            log: () => {}
        });
        // Un fichero de fuera de la carpeta de secretos: no se lee ni se manda a nadie.
        assert.throws(
            () => cuentas.alta({
                correo: "ana@ejemplo.org", tipo: "imap",
                config: { imap: { host: "imap.ejemplo.com", clave: { fichero: "/etc/passwd" } } }
            }),
            e => e.codigoTexto === "secreto_fuera",
            "se aceptó un secreto de fuera de la carpeta de secretos"
        );
        // Y con `..` tampoco.
        assert.throws(
            () => cuentas.alta({
                correo: "ana@ejemplo.org", tipo: "imap",
                config: { imap: { host: "imap.ejemplo.com", clave: { fichero: "../../etc/passwd" } } }
            }),
            e => e.codigoTexto === "secreto_fuera"
        );
        // Dentro sí: se guarda con su nombre, sin ruta.
        const bien = cuentas.alta({
            correo: "ana@ejemplo.org", tipo: "imap",
            config: { imap: { host: "imap.ejemplo.com", clave: { fichero: "ana.clave" } } }
        });
        assert.equal(almacenCuenta(s.almacen, bien.cuenta.id).config.imap.clave.fichero, "ana.clave");
    } finally {
        s.cerrar();
    }
});

/** La cuenta guardada, por su id. */
const almacenCuenta = (almacen, id) => almacen.cuentas().find(c => c.id === id);

/* ------------------------------------------------------------------------------------------------------------------ */
/* `/salud` sin firma: la señal de vida que pide la batería de la puerta                                               */
/* ------------------------------------------------------------------------------------------------------------------ */

test("/salud sin firma dice que está vivo y no cuenta nada; con firma, la salud de verdad", async () => {
    const api = await levantarApiDeJuguete({
        llamar: async () => ({}),
        salud: async () => ({ cola: 3, cuentas: { algo: "privado" } })
    });
    try {
        const sinFirma = await fetch(`http://127.0.0.1:${api.puerto}/api/v1/correo/salud`);
        assert.equal(sinFirma.status, 200, "la señal de vida no puede pedir firma (la batería de la puerta la pide sin ella)");
        const cuerpo = await sinFirma.json();
        assert.equal(cuerpo.ok, true);
        assert.equal(cuerpo.vivo, true);
        assert.equal("cola" in cuerpo, false, "sin firma no se cuenta nada de dentro");
        assert.equal("cuentas" in cuerpo, false);
        // Con la firma, lo de siempre.
        const conFirma = await api.pedir("GET", "/api/v1/correo/salud");
        assert.equal(conFirma.estado, 200, JSON.stringify(conFirma.json));
        assert.equal(conFirma.json.cola, 3);
        // Una firma que no vale sigue dando 401 (la señal de vida no abre nada).
        const mala = await api.pedir("GET", "/api/v1/correo/salud", { clave: "otra-clave-que-no-es-0123456789abcdef" });
        assert.equal(mala.estado, 401);
    } finally {
        api.cerrar();
    }
});
