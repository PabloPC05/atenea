// Las cuentas por la API (contrato §4.4 y §9, y el encargo con nombre propio): alta, prueba, baja y autorización OAuth.
//
//   · el alta con contraseña de aplicación deja el secreto en un fichero (0600) y **no lo devuelve**;
//   · la prueba abre IMAP y SMTP de verdad y cuenta lo que pasa, sin escribir nada;
//   · la baja quita la cuenta y sus secretos, y **no toca el buzón del proveedor**;
//   · la autorización OAuth da la URL del consentimiento con el cliente de la instalación y guarda el `refresh_token` que vuelve;
//     un testigo (`state`) que no vale se rechaza, y no se puede canjear dos veces el mismo.
//
// Nada real: juguetes en 127.0.0.1 y el servicio de tokens, uno de juguete.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearCuentasApi } from "../cuentas-api.mjs";
import { guardarSecretoDeCuenta, normalizarCuenta } from "../cuentas.mjs";
import { urlDeAutorizacion } from "../oauth.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const PUBLICO = "https://atenea.ejemplo.com";

/** El servidor de tokens de juguete: dice que sí a un código bueno y que no al resto. */
async function levantarTokens() {
    const pedidas = [];
    const servidor = createServer((req, res) => {
        let cuerpo = "";
        req.on("data", d => { cuerpo += d; });
        req.on("end", () => {
            pedidas.push({ url: req.url, cuerpo });
            const datos = new URLSearchParams(cuerpo);
            res.setHeader("Content-Type", "application/json");
            if (datos.get("code") === "codigo-bueno") {
                res.end(JSON.stringify({ access_token: "token-de-acceso", refresh_token: "refresco-de-juguete", expires_in: 3600 }));
            } else {
                res.statusCode = 400;
                res.end(JSON.stringify({ error: "invalid_grant", error_description: "el código no vale" }));
            }
        });
    });
    await new Promise(r => servidor.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${servidor.address().port}`, pedidas, cerrar: () => new Promise(r => servidor.close(r)) };
}

async function montar() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-cuentas-"));
    const secretos = join(carpeta, "secretos");
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{ usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete", carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] } } }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true } });
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: secretos }, log: () => {} });
    const cuentas = crearCuentasApi({
        almacen, conectores, secretos, publica: PUBLICO, log: () => {},
        clientes: { google: { cliente: "cliente-de-la-instalacion.apps.googleusercontent.com" } }
    });
    return {
        carpeta, secretos, almacen, cuentas, imap, smtp,
        cerrar: async () => {
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("el alta con contraseña de aplicación deja el secreto en un fichero 0600 y no lo devuelve", async () => {
    const s = await montar();
    try {
        const r = s.cuentas.alta({
            correo: "ana@ejemplo.com", tipo: "imap", nombre: "La de Ana",
            servidores: { imap: { host: "127.0.0.1", puerto: s.imap.puerto, tls: false }, smtp: { host: "127.0.0.1", puerto: s.smtp.puerto, tls: false } },
            contrasena: "clave-de-juguete"
        });
        assert.match(r.cuenta.id, /^[0-9a-f]{10}$/, "la cuenta tiene id");
        assert.equal(r.cuenta.correo, "ana@ejemplo.com");
        assert.equal(JSON.stringify(r).includes("clave-de-juguete"), false, "el secreto no puede volver en la respuesta");
        // El fichero del secreto: existe, es del usuario del servicio y solo lo lee él.
        const ruta = join(s.secretos, `${r.cuenta.id}.clave`);
        assert.equal(existsSync(ruta), true, "no se escribió el fichero de la contraseña");
        assert.equal(statSync(ruta).mode & 0o777, 0o600, "el fichero del secreto tiene que ser 0600");
        assert.equal(readFileSync(ruta, "utf8").trim(), "clave-de-juguete");

        // Y la cuenta queda en el almacén con la declaración del secreto, sin el valor.
        const guardada = s.almacen.cuentas()[0];
        assert.deepEqual(guardada.config.imap.clave, { fichero: `${r.cuenta.id}.clave` });

        // Dos veces la misma dirección no: 409.
        assert.throws(
            () => s.cuentas.alta({ correo: "ana@ejemplo.com", tipo: "imap", contrasena: "otra", servidores: { imap: { host: "127.0.0.1" } } }),
            e => e.http === 409 && e.codigoTexto === "cuenta_repetida"
        );
        // Y sin servidor ni preset, se dice qué falta.
        assert.throws(
            () => s.cuentas.alta({ correo: "otra@ejemplo.com", tipo: "imap", contrasena: "x" }),
            e => e.codigoTexto === "falta_servidor"
        );
        // Gmail sin OAuth no vale.
        assert.throws(
            () => s.cuentas.alta({ correo: "tres@ejemplo.com", tipo: "gmail" }),
            e => e.codigoTexto === "falta_oauth"
        );
    } finally {
        await s.cerrar();
    }
});

test("la prueba de la cuenta abre IMAP y SMTP de verdad y no escribe nada", async () => {
    const s = await montar();
    try {
        // El SMTP de juguete no habla TLS: sin `exigirTls: false` el cliente se para antes de autenticar (ahora que `probar`
        // conecta de verdad, se nota).
        const { cuenta } = s.cuentas.alta({
            correo: "ana@ejemplo.com", tipo: "imap",
            servidores: { imap: { host: "127.0.0.1", puerto: s.imap.puerto, tls: false }, smtp: { host: "127.0.0.1", puerto: s.smtp.puerto, tls: false, exigirTls: false } },
            contrasena: "clave-de-juguete"
        });
        const bien = await s.cuentas.probar(cuenta.id);
        assert.equal(bien.ok, true, JSON.stringify(bien));
        assert.equal(bien.imap.ok, true);
        assert.ok(bien.imap.carpetas >= 2, "tiene que contar las carpetas");
        assert.equal(bien.smtp.ok, true);
        assert.equal(s.smtp.recibidos.length, 0, "la prueba no manda nada");

        // Con una contraseña que no es, la prueba lo dice (y no revienta).
        guardarSecretoDeCuenta({ base: s.secretos, nombre: `${cuenta.id}.clave`, valor: "mala" });
        const mal = await s.cuentas.probar(cuenta.id);
        assert.equal(mal.ok, false);
        assert.equal(mal.imap.ok, false);
        assert.match(String(mal.imap.error), /LOGIN|autentic/i);
    } finally {
        await s.cerrar();
    }
});

test("la baja quita la cuenta y sus secretos, y no toca el buzón del proveedor", async () => {
    const s = await montar();
    try {
        const { cuenta } = s.cuentas.alta({
            correo: "ana@ejemplo.com", tipo: "imap",
            servidores: { imap: { host: "127.0.0.1", puerto: s.imap.puerto, tls: false }, smtp: { host: "127.0.0.1", puerto: s.smtp.puerto, tls: false } },
            contrasena: "clave-de-juguete"
        });
        s.almacen.guardarMensaje({
            id: `${cuenta.id}.aaaabbbbcc.1`, cuenta: cuenta.id, message_id: "<uno@ejemplo.com>", asunto: "Uno",
            de_correo: "luis@ejemplo.com", fecha: Date.now(), ruta: "INBOX", uid: 1, carpetas: ["INBOX"]
        });
        const r = s.cuentas.baja(cuenta.id);
        assert.equal(r.quitada, cuenta.id);
        assert.match(r.aviso, /siguen en el buzón del proveedor/);
        assert.equal(s.almacen.cuentas().length, 0);
        assert.equal(s.almacen.listar({ cuenta: cuenta.id, n: 10 }).length, 0, "los correos de la copia también se van");
        assert.equal(existsSync(join(s.secretos, `${cuenta.id}.clave`)), false, "el secreto de la cuenta se tiene que ir");
        // El buzón del proveedor sigue igual (el juguete no recibió un EXPUNGE ni un DELETE de nada).
        const borrados = s.imap.estado.comandos.filter(c => ["DELETE", "EXPUNGE"].includes(String(c.nombre).toUpperCase()));
        assert.deepEqual(borrados, [], "la baja no puede tocar el buzón del proveedor");
        // Y una baja de una cuenta que no está: 404.
        assert.throws(() => s.cuentas.baja(cuenta.id), e => e.http === 404 && e.codigoTexto === "no_esta");
    } finally {
        await s.cerrar();
    }
});

test("la autorización OAuth: la URL del consentimiento, el testigo de un solo uso y el refresco guardado", async () => {
    const s = await montar();
    const tokens = await levantarTokens();
    try {
        const cuentas = crearCuentasApi({
            almacen: s.almacen, conectores: { imap: async () => { throw new Error("no"); }, gmail: () => { throw new Error("no"); }, smtp: async () => { throw new Error("no"); }, olvidar: () => {} },
            secretos: s.secretos, publica: PUBLICO, log: () => {},
            clientes: { google: { cliente: "cliente-de-la-instalacion.apps.googleusercontent.com" } },
            urls: { google: tokens.url }
        });
        const { cuenta } = cuentas.alta({ correo: "ana@gmail.ejemplo.com", tipo: "gmail", oauth: { proveedor: "google" } });
        assert.equal(cuenta.permiso.proveedor, "google");
        assert.equal(cuenta.permiso.autorizada, false, "todavía no está autorizada");

        const autorizacion = cuentas.autorizar(cuenta.id);
        assert.equal(autorizacion.proveedor, "google");
        assert.match(autorizacion.url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
        const u = new URL(autorizacion.url);
        assert.equal(u.searchParams.get("client_id"), "cliente-de-la-instalacion.apps.googleusercontent.com");
        assert.equal(u.searchParams.get("redirect_uri"), `${PUBLICO}/api/v1/correo/oauth/volver?proveedor=google`);
        assert.equal(u.searchParams.get("access_type"), "offline", "sin offline no hay refresh_token");
        assert.equal(u.searchParams.get("prompt"), "consent");
        assert.match(u.searchParams.get("scope"), /mail\.google\.com/);
        assert.equal(u.searchParams.get("state"), autorizacion.estado, "el testigo va en el consentimiento");

        // Un testigo que no vale: 400.
        await assert.rejects(
            () => cuentas.volver({ code: "codigo-bueno", state: "inventado" }),
            e => e.codigoTexto === "estado_mal"
        );
        // Con el bueno, se canjea y se guarda el refresco (y el testigo no se puede volver a usar).
        const vuelta = await cuentas.volver({ code: "codigo-bueno", state: autorizacion.estado, proveedor: "google" });
        assert.equal(vuelta.autorizada, true);
        const fichero = join(s.secretos, `${cuenta.id}.refresco`);
        assert.equal(readFileSync(fichero, "utf8").trim(), "refresco-de-juguete");
        assert.equal(statSync(fichero).mode & 0o777, 0o600);
        await assert.rejects(() => cuentas.volver({ code: "codigo-bueno", state: autorizacion.estado }), e => e.codigoTexto === "estado_mal");

        // Un código que el proveedor rechaza: se dice, y no se guarda nada.
        const otra = cuentas.autorizar(cuenta.id);
        await assert.rejects(
            () => cuentas.volver({ code: "codigo-malo", state: otra.estado }),
            e => e.codigo === "rechazado" && /el código no vale/.test(e.message)
        );
    } finally {
        await tokens.cerrar();
        await s.cerrar();
    }
});

test("el ámbito de Microsoft va en la autorización y en el canje (si no, el token no vale para IMAP)", () => {
    const url = urlDeAutorizacion({
        proveedor: "microsoft", cliente: "00000000-0000-0000-0000-000000000000",
        publica: PUBLICO, estado: "e", inquilino: "organizations"
    });
    const u = new URL(url);
    assert.match(u.pathname, /\/organizations\/oauth2\/v2\.0\/authorize$/);
    const ambito = u.searchParams.get("scope");
    assert.match(ambito, /outlook\.office365\.com\/IMAP\.AccessAsUser\.All/);
    assert.match(ambito, /outlook\.office365\.com\/SMTP\.Send/);
    assert.match(ambito, /offline_access/);
    assert.equal(u.searchParams.get("response_mode"), "query");
});

test("un catálogo con una cuenta de Gmail sin autorización avisa (y no la da por buena)", () => {
    const { cuenta, avisos } = normalizarCuenta({ id: "aa11bb22cc", correo: "ana@gmail.ejemplo.com", tipo: "gmail" });
    assert.equal(cuenta.tipo, "gmail");
    assert.ok(avisos.some(a => /sin permiso OAuth/.test(a)), JSON.stringify(avisos));
    // Y una cuenta OAuth sin decir dónde está su autorización es un error (no se puede adivinar).
    assert.throws(
        () => normalizarCuenta({ id: "aa11bb22cc", correo: "ana@ejemplo.com", tipo: "imap", config: { oauth: { proveedor: "google" } } }),
        /sin decir dónde está su autorización/
    );
    // Lo que no es una dirección, no vale.
    assert.throws(() => normalizarCuenta({ id: "aa11bb22cc", correo: "ana", tipo: "imap" }), /no tiene una dirección/);
    // Y un tipo que el servidor no sabe.
    assert.throws(() => normalizarCuenta({ id: "aa11bb22cc", correo: "ana@ejemplo.com", tipo: "exchange" }), /tipo «exchange»/);
});

test("Microsoft 365 con cliente, inquilino y secreto de la instalación: autoriza y canjea con ese secreto", async () => {
    const s = await montar();
    const tokens = await levantarTokens();
    try {
        guardarSecretoDeCuenta({ base: s.secretos, nombre: "microsoft-secreto", valor: "secreto-de-la-instalacion" });
        const cuentas = crearCuentasApi({
            almacen: s.almacen,
            conectores: { imap: async () => { throw new Error("no"); }, gmail: () => { throw new Error("no"); }, smtp: async () => { throw new Error("no"); }, olvidar: () => {} },
            secretos: s.secretos, publica: PUBLICO, log: () => {},
            clientes: {
                microsoft: {
                    cliente: "11111111-1111-1111-1111-111111111111",
                    inquilino: "organizations",
                    secreto: { fichero: "microsoft-secreto" }
                }
            },
            urls: { microsoft: tokens.url }
        });
        const alta = cuentas.alta({ correo: "ana@uni.ejemplo", tipo: "imap", oauth: { proveedor: "microsoft" } });
        assert.equal(alta.cuenta.permiso.proveedor, "microsoft");
        const guardada = s.almacen.cuentas().find(c => c.id === alta.cuenta.id);
        assert.equal(guardada.config.oauth.cliente, "11111111-1111-1111-1111-111111111111");
        assert.equal(guardada.config.oauth.inquilino, "organizations");
        assert.deepEqual(guardada.config.oauth.secreto, { fichero: "microsoft-secreto" });

        const autorizacion = cuentas.autorizar(alta.cuenta.id);
        const u = new URL(autorizacion.url);
        assert.match(u.pathname, /\/organizations\/oauth2\/v2\.0\/authorize$/);
        assert.equal(u.searchParams.get("client_id"), "11111111-1111-1111-1111-111111111111");
        assert.match(u.searchParams.get("scope"), /outlook\.office365\.com\/IMAP\.AccessAsUser\.All/);
        assert.match(u.searchParams.get("scope"), /offline_access/);

        const vuelta = await cuentas.volver({ code: "codigo-bueno", state: autorizacion.estado, proveedor: "microsoft" });
        assert.equal(vuelta.autorizada, true);
        const pedida = tokens.pedidas.at(-1);
        const cuerpo = new URLSearchParams(pedida.cuerpo);
        assert.equal(cuerpo.get("client_secret"), "secreto-de-la-instalacion");
        assert.match(cuerpo.get("scope"), /outlook\.office365\.com\/IMAP\.AccessAsUser\.All/);
        assert.match(cuerpo.get("scope"), /offline_access/);
        assert.equal(readFileSync(join(s.secretos, `${alta.cuenta.id}.refresco`), "utf8").trim(), "refresco-de-juguete");
    } finally {
        await tokens.cerrar();
        await s.cerrar();
    }
});

test("un secreto OAuth de la petición se guarda en 0600, no queda en la base y la baja lo quita", async () => {
    const s = await montar();
    try {
        const cuentas = crearCuentasApi({
            almacen: s.almacen,
            conectores: { imap: async () => { throw new Error("no"); }, gmail: () => { throw new Error("no"); }, smtp: async () => { throw new Error("no"); }, olvidar: () => {} },
            secretos: s.secretos, publica: PUBLICO, log: () => {},
            clientes: { microsoft: { cliente: "22222222-2222-2222-2222-222222222222" } }
        });
        // Cliente vacío: vale el de la instalación; el secreto escrito se guarda en su fichero de la cuenta.
        const { cuenta } = cuentas.alta({
            correo: "bea@uni.ejemplo", tipo: "imap",
            oauth: { proveedor: "microsoft", cliente: "", secreto: "secreto-de-la-web" }
        });
        const guardada = s.almacen.cuentas().find(c => c.id === cuenta.id);
        assert.equal(guardada.config.oauth.cliente, "22222222-2222-2222-2222-222222222222");
        assert.deepEqual(guardada.config.oauth.secreto, { fichero: `${cuenta.id}.oauth-secreto` });
        const ruta = join(s.secretos, `${cuenta.id}.oauth-secreto`);
        assert.equal(existsSync(ruta), true);
        assert.equal(statSync(ruta).mode & 0o777, 0o600);
        assert.equal(readFileSync(ruta, "utf8").trim(), "secreto-de-la-web");
        assert.equal(JSON.stringify(guardada).includes("secreto-de-la-web"), false, "el secreto no puede quedar en el catálogo");
        cuentas.baja(cuenta.id);
        assert.equal(existsSync(ruta), false, "la baja se lleva también ese secreto");
    } finally {
        await s.cerrar();
    }
});
