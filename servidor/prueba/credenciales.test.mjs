// El `refresh_token` que rota: Microsoft (y a veces Google) devuelven uno NUEVO en cada renovación del permiso. Si el servidor
// se queda con el del archivo, el día que el viejo caduque la cuenta deja de renovar y no hay forma de arreglarlo sin volver a
// autorizar a mano. Atenea web (`correo.js`, `tokenMicrosoft`) y el avisador (`avisador.mjs`) ya lo guardan; aquí se hace igual.
//
//   · un refresh que devuelve token nuevo → el fichero de secreto cambia (0600, sin temporales) y la siguiente renovación usa
//     el nuevo;
//   · uno que no lo devuelve (o devuelve el mismo) → el fichero no se toca;
//   · si no se puede escribir → se dice en el journal, el valor no sale en el aviso y el token nuevo no se pierde: la
//     renovación siguiente usa el de memoria.
//
// `node --test hosts/servidor/correo-servidor/prueba/`.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AMBITO_MICROSOFT, permisosOAuth } from "../credenciales.mjs";

const FICHERO = "0000000001.refresco";
const CUENTA = {
    id: "0000000001",
    correo: "ana@ejemplo.com",
    config: {
        oauth: {
            proveedor: "microsoft",
            inquilino: "00000000-0000-0000-0000-000000000000",
            cliente: "11111111-1111-1111-1111-111111111111",
            refresco: { fichero: FICHERO }
        }
    }
};

/** Un servicio de tokens de juguete: contesta lo que le digan, en orden, y apunta los cuerpos que recibe. */
function servicioDeTokens(respuestas) {
    const llamadas = [];
    globalThis.fetch = async (url, opciones) => {
        llamadas.push({ url, cuerpo: Object.fromEntries(opciones.body) });
        const siguiente = respuestas.shift() ?? { access_token: "tok-de-mas", expires_in: 3600 };
        return { ok: true, status: 200, text: async () => JSON.stringify(siguiente) };
    };
    return llamadas;
}

/** Una carpeta de secretos con el fichero de refresco ya puesto. */
function conSecreto(valor = "refresco-viejo") {
    const carpeta = mkdtempSync(join(tmpdir(), "credenciales-"));
    writeFileSync(join(carpeta, FICHERO), `${valor}\n`, { mode: 0o600 });
    return carpeta;
}

/** Una cuenta de permisos que se puede olvidar, para forzar la renovación sin esperar una hora. */
function conReloj() {
    const real = Date.now;
    let ahora = real();
    Date.now = () => ahora;
    return {
        avanzar: ms => { ahora += ms; },
        soltar: () => { Date.now = real; }
    };
}

test("un refresh_token nuevo se guarda y la siguiente renovación usa el nuevo", async () => {
    const original = globalThis.fetch;
    const carpeta = conSecreto();
    const reloj = conReloj();
    try {
        const llamadas = servicioDeTokens([
            { access_token: "tok-1", expires_in: 3600, refresh_token: "refresco-nuevo" },
            { access_token: "tok-2", expires_in: 3600 }
        ]);
        const permisos = permisosOAuth({ base: carpeta, urls: { microsoft: "http://127.0.0.1:9/token" }, log: () => {} });
        assert.equal(await permisos.tokenDe(CUENTA), "tok-1");
        assert.equal(llamadas[0].cuerpo.refresh_token, "refresco-viejo");

        // El fichero cambió, quedó 0600 y no dejó temporales sueltos.
        assert.equal(readFileSync(join(carpeta, FICHERO), "utf8").trim(), "refresco-nuevo");
        assert.equal(statSync(join(carpeta, FICHERO)).mode & 0o777, 0o600);
        assert.deepEqual(readdirSync(carpeta), [FICHERO]);

        // Y la siguiente renovación (el permiso de acceso caducó) manda el NUEVO, no el del archivo.
        reloj.avanzar(2 * 60 * 60 * 1000);
        assert.equal(await permisos.tokenDe(CUENTA), "tok-2");
        assert.equal(llamadas[1].cuerpo.refresh_token, "refresco-nuevo", JSON.stringify(llamadas[1].cuerpo));
    } finally {
        reloj.soltar();
        globalThis.fetch = original;
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("si el refresh no trae refresh_token (o trae el mismo), el fichero no se toca", async () => {
    const original = globalThis.fetch;
    const carpeta = conSecreto();
    const reloj = conReloj();
    try {
        const ruta = join(carpeta, FICHERO);
        const antes = statSync(ruta);
        const llamadas = servicioDeTokens([
            { access_token: "tok-1", expires_in: 3600 },
            { access_token: "tok-2", expires_in: 3600, refresh_token: "refresco-viejo" }
        ]);
        const permisos = permisosOAuth({ base: carpeta, urls: { microsoft: "http://127.0.0.1:9/token" }, log: () => {} });
        assert.equal(await permisos.tokenDe(CUENTA), "tok-1");
        reloj.avanzar(2 * 60 * 60 * 1000);
        assert.equal(await permisos.tokenDe(CUENTA), "tok-2");
        // Ni se reescribe ni se le cambia el inodo (un rename lo cambiaría): el mismo archivo, con el mismo contenido.
        const despues = statSync(ruta);
        assert.equal(despues.ino, antes.ino);
        assert.equal(readFileSync(ruta, "utf8").trim(), "refresco-viejo");
        assert.deepEqual(readdirSync(carpeta), [FICHERO]);
        assert.equal(llamadas[1].cuerpo.refresh_token, "refresco-viejo");
    } finally {
        reloj.soltar();
        globalThis.fetch = original;
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("si no se puede escribir el token nuevo, se avisa sin enseñar el valor y no se pierde", async () => {
    const original = globalThis.fetch;
    const carpeta = conSecreto();
    const reloj = conReloj();
    // El temporal que usa el servidor, ocupado por una carpeta: escribir ahí falla con EISDIR, sea quien sea el que corre la
    // prueba (un `chmod` no pararía a root). El nombre lleva el pid del proceso, que es el mismo que el de este test.
    const estorbo = join(carpeta, `${FICHERO}.nuevo-${process.pid}`);
    mkdirSync(estorbo);
    try {
        const avisos = [];
        const llamadas = servicioDeTokens([
            { access_token: "tok-1", expires_in: 3600, refresh_token: "refresco-nuevo" },
            { access_token: "tok-2", expires_in: 3600 }
        ]);
        const permisos = permisosOAuth({
            base: carpeta,
            urls: { microsoft: "http://127.0.0.1:9/token" },
            log: (mensaje, extra) => avisos.push({ mensaje, extra })
        });
        // La renovación vale igual: el permiso de acceso llega y no se pierde por no poder escribir.
        assert.equal(await permisos.tokenDe(CUENTA), "tok-1");
        assert.ok(avisos.some(a => /no pude guardar el refresh_token/.test(a.mensaje)), JSON.stringify(avisos));
        // El valor no sale en el aviso, ni el token en claro.
        assert.ok(!JSON.stringify(avisos).includes("refresco-nuevo"), JSON.stringify(avisos));
        // El fichero se quedó como estaba (y el estorbo no se borró: no es suyo).
        assert.equal(readFileSync(join(carpeta, FICHERO), "utf8").trim(), "refresco-viejo");
        assert.ok(statSync(estorbo).isDirectory());
        // Y el token nuevo no se pierde: la siguiente renovación usa el de memoria, no el del archivo.
        reloj.avanzar(2 * 60 * 60 * 1000);
        assert.equal(await permisos.tokenDe(CUENTA), "tok-2");
        assert.equal(llamadas[1].cuerpo.refresh_token, "refresco-nuevo", JSON.stringify(llamadas[1].cuerpo));
    } finally {
        reloj.soltar();
        globalThis.fetch = original;
        rmSync(carpeta, { recursive: true, force: true });
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* Punto 1 y 2 de la auditoría del 2026-11-30: el ámbito de Microsoft y las renovaciones a la vez                     */
/* ---------------------------------------------------------------------------------------------------------------- */

test("Microsoft renueva con el ámbito de IMAP/SMTP aunque la cuenta no lo diga", async () => {
    const original = globalThis.fetch;
    const carpeta = conSecreto();
    try {
        const llamadas = servicioDeTokens([
            { access_token: "tok-1", expires_in: 3600 },
            { access_token: "tok-2", expires_in: 3600 }
        ]);
        // La cuenta tal como la dejan el correo.json de antes del arreglo y la conversión: sin `ambito`.
        const permisos = permisosOAuth({ base: carpeta, urls: { microsoft: "http://127.0.0.1:9/token" }, log: () => {} });
        assert.equal(await permisos.tokenDe(CUENTA), "tok-1");
        assert.equal(llamadas[0].cuerpo.scope, AMBITO_MICROSOFT, "sin scope, el token de Microsoft no vale para IMAP/SMTP");
        // Y si la cuenta dice su ámbito, manda ese.
        const propia = { ...CUENTA, config: { oauth: { ...CUENTA.config.oauth, ambito: "https://outlook.office365.com/IMAP.AccessAsUser.All" } } };
        const otra = permisosOAuth({ base: carpeta, urls: { microsoft: "http://127.0.0.1:9/token" }, log: () => {} });
        assert.equal(await otra.tokenDe(propia), "tok-2");
        assert.equal(llamadas[1].cuerpo.scope, "https://outlook.office365.com/IMAP.AccessAsUser.All");
    } finally {
        globalThis.fetch = original;
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("Google no manda `scope` al renovar si la cuenta no lo dice (se queda con el del consentimiento)", async () => {
    const original = globalThis.fetch;
    try {
        const llamadas = [];
        globalThis.fetch = async (url, opciones) => {
            llamadas.push(Object.fromEntries(opciones.body));
            return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: "tok-g", expires_in: 3600 }) };
        };
        const cuenta = {
            id: "331da2e3c4", correo: "ana@gmail.example",
            config: { oauth: { proveedor: "google", cliente: "cliente", secreto: { valor: "secreto" }, refresco: { valor: "refresco" } } }
        };
        await permisosOAuth({ base: "/no/existe", urls: { google: "http://127.0.0.1:9/token" }, log: () => {} }).tokenDe(cuenta);
        assert.equal(llamadas[0].scope, undefined, JSON.stringify(llamadas[0]));
    } finally {
        globalThis.fetch = original;
    }
});

test("varias ventanas piden token a la vez y sale una sola renovación (single-flight)", async () => {
    const original = globalThis.fetch;
    const carpeta = conSecreto();
    try {
        let peticiones = 0;
        globalThis.fetch = async () => {
            peticiones += 1;
            // Contesta despacio: si se pidiera otra renovación mientras esta está en el aire, también llegaría a grabar su refresh.
            await new Promise(r => setTimeout(r, 30));
            return {
                ok: true, status: 200,
                text: async () => JSON.stringify({ access_token: `tok-${peticiones}`, expires_in: 3600, refresh_token: `refresco-${peticiones}` })
            };
        };
        const permisos = permisosOAuth({ base: carpeta, urls: { microsoft: "http://127.0.0.1:9/token" }, log: () => {} });
        // Seis ventanas a la vez (el sincronizador, un `leer`, el flujo de eventos, tres más): todas esperan a la misma petición.
        const tokens = await Promise.all(Array.from({ length: 6 }, () => permisos.tokenDe(CUENTA)));
        assert.equal(peticiones, 1, `se pidieron ${peticiones} renovaciones con el mismo refresh_token`);
        assert.deepEqual(tokens, Array(6).fill("tok-1"));
        // Y el refresh que se guardó es el de esa única respuesta, no el de una respuesta que llegó tarde y por detrás.
        assert.equal(readFileSync(join(carpeta, FICHERO), "utf8").trim(), "refresco-1");
        assert.deepEqual(readdirSync(carpeta), [FICHERO]);
    } finally {
        globalThis.fetch = original;
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("una renovación que falla no deja la cuenta esperando para siempre a esa promesa", async () => {
    const original = globalThis.fetch;
    const carpeta = conSecreto();
    try {
        let peticiones = 0;
        globalThis.fetch = async () => {
            peticiones += 1;
            if (peticiones === 1) return { ok: false, status: 500, text: async () => JSON.stringify({ error: "caido" }) };
            return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: "tok-bueno", expires_in: 3600 }) };
        };
        const permisos = permisosOAuth({ base: carpeta, urls: { microsoft: "http://127.0.0.1:9/token" }, log: () => {} });
        await assert.rejects(() => permisos.tokenDe(CUENTA), /no renovó el permiso/);
        // La siguiente prueba otra vez, y ahora sí: el fallo no se queda pegado en la cuenta.
        assert.equal(await permisos.tokenDe(CUENTA), "tok-bueno");
        assert.equal(peticiones, 2);
    } finally {
        globalThis.fetch = original;
        rmSync(carpeta, { recursive: true, force: true });
    }
});
