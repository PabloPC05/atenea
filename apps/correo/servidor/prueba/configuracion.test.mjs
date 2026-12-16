// La web en la configuración del servicio: sin `ATENEA_CORREO_WEB` se busca `web/dist` junto al servidor, y **puesta y vacía** es
// «esta instalación no sirve la web».
//
// Lo segundo no es un capricho: el módulo de NixOS le pasa la variable vacía cuando `services.atenea-correo.web = null`, y así se
// puede dejar una instalación sin web (por ejemplo, si la pone un servidor de estáticos delante) sin apagar la API. Antes una
// variable vacía se confundía con no tenerla y la web se servía igual.
//
//   node --test prueba/configuracion.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { configuracion } from "../servidor.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
/** Lo que hay junto al servidor en el repo: `web/dist`. */
const delRepo = join(aqui, "..", "..", "web", "dist");

test("sin ATENEA_CORREO_WEB, la web es la del repo (`web/dist`)", () => {
    assert.equal(configuracion({}).web, delRepo);
});

test("ATENEA_CORREO_WEB puesta manda, con o sin espacios alrededor", () => {
    assert.equal(configuracion({ ATENEA_CORREO_WEB: "/srv/otra-web" }).web, "/srv/otra-web");
    assert.equal(configuracion({ ATENEA_CORREO_WEB: "  /srv/otra-web\n" }).web, "/srv/otra-web");
});

test("ATENEA_CORREO_WEB vacía a propósito es «no sirvas la web»", () => {
    assert.equal(configuracion({ ATENEA_CORREO_WEB: "" }).web, "");
    assert.equal(configuracion({ ATENEA_CORREO_WEB: "   " }).web, "");
});

test("Microsoft OAuth en la configuración: cliente, inquilino y la ruta del secreto", () => {
    const c = configuracion({
        ATENEA_MICROSOFT_CLIENTE: "11111111-1111-1111-1111-111111111111",
        ATENEA_MICROSOFT_INQUILINO: "organizations",
        ATENEA_MICROSOFT_SECRETO: "/run/credentials/atenea-correo.service/microsoft-secreto"
    });
    assert.deepEqual(c.oauth.microsoft, {
        cliente: "11111111-1111-1111-1111-111111111111",
        inquilino: "organizations",
        secreto: { fichero: "/run/credentials/atenea-correo.service/microsoft-secreto" }
    });
});

test("ATENEA_PERMITIR_MARCO_MISMO_ORIGEN: apagado por defecto y verdadero con 1", () => {
    assert.equal(configuracion({}).permitirMarcoMismoOrigen, false);
    assert.equal(configuracion({ ATENEA_PERMITIR_MARCO_MISMO_ORIGEN: "1" }).permitirMarcoMismoOrigen, true);
    assert.equal(configuracion({ ATENEA_PERMITIR_MARCO_MISMO_ORIGEN: "0" }).permitirMarcoMismoOrigen, false);
});
