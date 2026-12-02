// La vuelta del OAuth de Correo en el origen de la web (contrato v0.7): al navegador se le manda a la web, con el resultado.
//
//   node --test prueba/origenes.test.mjs
//
// Nada real: la API de juguete en 127.0.0.1 y unas cuentas de mentira.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { levantarApiDeJuguete } from "./api-juguete.mjs";

const NAVEGADOR = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };
const ANONIMO = { sujeto: "anonimo", permisos: [] };

describe("la vuelta del consentimiento (/oauth/volver)", () => {
    let api;
    const llamadas = [];

    before(async () => {
        const cuentas = {
            volver: async datos => {
                llamadas.push(datos);
                if (datos.state === "malo") {
                    throw Object.assign(new Error("el consentimiento vuelve sin un testigo válido: dato-privado-de-ana@ejemplo.com"), { http: 400, codigoTexto: "estado_mal" });
                }
                return { cuenta: "aaaa111122", correo: "ana@ejemplo.com", autorizada: true, proveedor: "google" };
            }
        };
        api = await levantarApiDeJuguete({ llamar: async () => { throw new Error("no"); }, cuentas, web: { prefijo: "/correo", atender: () => false } });
    });
    after(() => api.cerrar());

    const volver = (consulta, cabeceras = {}) =>
        api.pedir("GET", `/api/v1/correo/oauth/volver?${consulta}`, { ...ANONIMO, cabeceras, seguir: false });

    it("a un navegador, bien: a la web de Correo con `?oauth=ok`, sin ningún dato", async () => {
        const r = await volver("code=c&state=bueno&proveedor=google", NAVEGADOR);
        assert.equal(r.estado, 303);
        assert.equal(r.ubicacion, "/correo/cuentas?oauth=ok");
        assert.equal(r.texto, "");
        assert.doesNotMatch(r.ubicacion, /ejemplo\.com|aaaa111122|bueno|google/);
    });

    it("a un navegador, mal: a la web con `?oauth=error` y solo el código corto, nunca el texto del fallo", async () => {
        const r = await volver("code=c&state=malo", NAVEGADOR);
        assert.equal(r.estado, 303);
        assert.equal(r.ubicacion, "/correo/cuentas?oauth=error&motivo=estado_mal");
        assert.doesNotMatch(r.ubicacion, /privado|ejemplo/);
    });

    it("la ruta es relativa: sin dominio ni esquema", async () => {
        for (const consulta of ["code=c&state=bueno", "code=c&state=malo"]) {
            const r = await volver(consulta, NAVEGADOR);
            assert.match(r.ubicacion, /^\/correo\/cuentas\?/);
            assert.doesNotMatch(r.ubicacion, /^[a-z]+:|\/\//i);
        }
    });

    it("quien no pide HTML (un script, una prueba) recibe el JSON de siempre", async () => {
        const bien = await volver("code=c&state=bueno");
        assert.equal(bien.estado, 200);
        assert.equal(bien.json.autorizada, true);
        const mal = await volver("code=c&state=malo", { accept: "application/json" });
        assert.equal(mal.estado, 400);
        assert.equal(mal.json.error.codigo, "estado_mal");
    });
});
