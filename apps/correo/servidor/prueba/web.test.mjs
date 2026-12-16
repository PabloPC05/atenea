// La web de la app, servida por el servidor de la API: qué se sirve, con qué cabeceras y qué no se sirve nunca.
//
//   node --test prueba/web.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { CABECERAS_SEGURIDAD, PREFIJO, cabecerasDeSeguridad, conBase, crearWeb, pideArchivo, portadaValida, rutaAdmitida, rutaSinConsulta } from "../web.mjs";

/** Un `res` de mentira que apunta lo que se le manda. */
function respuestaFalsa() {
    const apuntes = { codigo: null, cabeceras: null, cuerpo: null, terminada: false };
    return {
        apuntes,
        writeHead(codigo, cabeceras) {
            apuntes.codigo = codigo;
            apuntes.cabeceras = cabeceras;
        },
        end(cuerpo) {
            apuntes.cuerpo = cuerpo;
            apuntes.terminada = true;
        }
    };
}

const atender = (web, { metodo = "GET", rutaOriginal, res }) => web.atender(
    { method: metodo, headers: rutaOriginal === undefined ? {} : { "x-atenea-ruta-original": rutaOriginal } },
    res,
    { rutaOriginal }
);

describe("la web de la app", () => {
    let carpeta;
    let fuera;
    let carpetaEnlazada;

    before(() => {
        carpeta = mkdtempSync(join(tmpdir(), "atenea-web-"));
        fuera = mkdtempSync(join(tmpdir(), "atenea-fuera-"));
        writeFileSync(join(carpeta, "index.html"), "<!doctype html><html><head><meta charset=\"utf-8\"><title>Correo</title></head><body><div id=\"app\"></div></body></html>");
        mkdirSync(join(carpeta, "assets"));
        writeFileSync(join(carpeta, "assets", "index-abc12345.js"), "console.log('la web')");
        writeFileSync(join(carpeta, "correo-email.css"), "body { color: #000 }");
        writeFileSync(join(fuera, "secreto.txt"), "SECRETO-FUERA-DE-LA-WEB");
        writeFileSync(join(fuera, "otro.txt"), "SECRETO-FUERA-EN-UNA-CARPETA");
        // Enlaces simbólicos que se salen de la carpeta: tampoco se sirven (auditoría del PR #3, punto 3).
        symlinkSync(join(fuera, "secreto.txt"), join(carpeta, "assets", "colado.txt"));
        symlinkSync(join(fuera, "secreto.txt"), join(carpeta, "avisado.txt"));
        symlinkSync(fuera, join(carpeta, "dirfuera"));
        // Y una carpeta entera cuya `index.html` es un enlace: no es una web que se pueda servir.
        carpetaEnlazada = mkdtempSync(join(tmpdir(), "atenea-web-enlazada-"));
        symlinkSync(join(carpeta, "index.html"), join(carpetaEnlazada, "index.html"));
    });

    after(() => {
        rmSync(carpeta, { recursive: true, force: true });
        rmSync(fuera, { recursive: true, force: true });
        rmSync(carpetaEnlazada, { recursive: true, force: true });
    });

    const web = () => crearWeb({ carpeta });

    it("sirve el index con su <base> delante", () => {
        const res = respuestaFalsa();
        assert.equal(atender(web(), { rutaOriginal: `${PREFIJO}/`, res }), true);
        assert.equal(res.apuntes.codigo, 200);
        assert.match(String(res.apuntes.cuerpo), /<head><base href="\/correo\/">/);
        assert.equal(res.apuntes.cabeceras["Content-Type"], "text/html; charset=utf-8");
        // Un despliegue nuevo se ve sin reiniciar: el índice no se guarda.
        assert.equal(res.apuntes.cabeceras["Cache-Control"], "no-store");
    });

    it("sirve el index también sin la barra del final", () => {
        const res = respuestaFalsa();
        assert.equal(atender(web(), { rutaOriginal: PREFIJO, res }), true);
        assert.equal(res.apuntes.codigo, 200);
        assert.match(String(res.apuntes.cuerpo), /<base href="\/correo\/">/);
    });

    it("un enlace directo (una bandeja, un correo) es la web, no un 404", () => {
        for (const ruta of ["/correo/c_3hq8z0v2k1ma", "/cuenta/cuenta2/recibidos", "/buscar"]) {
            const res = respuestaFalsa();
            assert.equal(atender(web(), { rutaOriginal: `${PREFIJO}${ruta}`, res }), true, ruta);
            assert.equal(res.apuntes.codigo, 200, ruta);
            assert.match(String(res.apuntes.cuerpo), /<base href="\/correo\/">/, ruta);
        }
    });

    it("manda las cabeceras de la suite en todo lo de la web", () => {
        const res = respuestaFalsa();
        atender(web(), { rutaOriginal: `${PREFIJO}/assets/index-abc12345.js`, res });
        for (const [nombre, valor] of Object.entries(CABECERAS_SEGURIDAD)) {
            assert.equal(res.apuntes.cabeceras[nombre], valor, nombre);
        }
        // Nada de `<script>` en línea ni de `eval`: la CSP no lleva 'unsafe-inline' ni 'unsafe-eval'.
        const csp = res.apuntes.cabeceras["Content-Security-Policy"];
        assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
        assert.match(csp, /frame-ancestors 'none'/);
    });

    it("la CSP de Correo, y solo la de Correo, deja las imágenes por https (para «mostrar imágenes»)", () => {
        const csp = CABECERAS_SEGURIDAD["Content-Security-Policy"];
        // Es la de la suite con una sola diferencia: `https:` en `img-src` (auditoría del PR #3, punto 2).
        assert.equal(
            csp,
            [
                "default-src 'self'",
                "script-src 'self'",
                "style-src 'self'",
                "img-src 'self' data: blob: https:",
                "connect-src 'self'",
                "frame-ancestors 'none'"
            ].join("; ")
        );
        // Y nada de `http:` desnudo, ni de abrir nada más que las imágenes.
        assert.doesNotMatch(csp, /http:/);
        assert.match(csp, /script-src 'self'; style-src 'self';/);
    });

    it("con permitirMarcoMismoOrigen, la CSP abre el marco solo al mismo origen y no pone X-Frame-Options", () => {
        const res = respuestaFalsa();
        atender(crearWeb({ carpeta, permitirMarcoMismoOrigen: true }), { rutaOriginal: `${PREFIJO}/`, res });
        assert.equal(res.apuntes.codigo, 200);
        const csp = res.apuntes.cabeceras["Content-Security-Policy"];
        assert.match(csp, /frame-ancestors 'self'/);
        assert.doesNotMatch(csp, /frame-ancestors 'none'/);
        assert.equal(res.apuntes.cabeceras["X-Frame-Options"], undefined);
        // Lo demás de la política sigue igual.
        assert.equal(cabecerasDeSeguridad(true)["Content-Security-Policy"].replace("frame-ancestors 'self'", "frame-ancestors 'none'"), CABECERAS_SEGURIDAD["Content-Security-Policy"]);
        assert.equal(cabecerasDeSeguridad(false), CABECERAS_SEGURIDAD);
    });

    it("sirve los estáticos con su tipo y los de `assets/` para guardar", () => {
        const res = respuestaFalsa();
        assert.equal(atender(web(), { rutaOriginal: `${PREFIJO}/assets/index-abc12345.js`, res }), true);
        assert.equal(res.apuntes.codigo, 200);
        assert.equal(res.apuntes.cabeceras["Content-Type"], "text/javascript; charset=utf-8");
        assert.match(String(res.apuntes.cabeceras["Cache-Control"]), /immutable/);

        const css = respuestaFalsa();
        atender(web(), { rutaOriginal: `${PREFIJO}/correo-email.css`, res: css });
        assert.equal(css.apuntes.cabeceras["Content-Type"], "text/css; charset=utf-8");
        assert.equal(css.apuntes.cabeceras["Cache-Control"], "no-cache");
    });

    it("HEAD contesta las cabeceras y no el cuerpo", () => {
        const res = respuestaFalsa();
        assert.equal(atender(web(), { metodo: "HEAD", rutaOriginal: `${PREFIJO}/assets/index-abc12345.js`, res }), true);
        assert.equal(res.apuntes.codigo, 200);
        assert.equal(res.apuntes.cuerpo, undefined);
        assert.equal(res.apuntes.terminada, true);
    });

    it("no sirve nada que se salga de la carpeta de la web", () => {
        for (const ruta of [
            "/../servidor/api.mjs",
            "/%2e%2e/servidor/api.mjs",
            "/assets/..%2f..%2fservidor%2fapi.mjs",
            "//etc/passwd",
            "/%00.json"
        ]) {
            const res = respuestaFalsa();
            const atendido = atender(web(), { rutaOriginal: `${PREFIJO}${ruta}`, res });
            assert.equal(atendido, true, ruta);
            assert.equal(res.apuntes.codigo, 404, ruta);
            assert.doesNotMatch(String(res.apuntes.cuerpo), /export function|SECRETO-FUERA/, ruta);
        }
    });

    it("un enlace simbólico dentro de la carpeta no sirve lo de fuera", () => {
        // Un enlace a un archivo, otro a un archivo en una carpeta enlazada y otro a la carpeta entera: los tres, fuera.
        for (const ruta of ["/assets/colado.txt", "/avisado.txt", "/dirfuera/otro.txt", "/dirfuera/secreto.txt"]) {
            const res = respuestaFalsa();
            assert.equal(atender(web(), { rutaOriginal: `${PREFIJO}${ruta}`, res }), true, ruta);
            assert.equal(res.apuntes.codigo, 404, ruta);
            assert.doesNotMatch(String(res.apuntes.cuerpo), /SECRETO-FUERA/, ruta);
        }
        // Y el que no se sale de la carpeta se sigue sirviendo: la cerradura no rompe lo normal.
        const res = respuestaFalsa();
        atender(web(), { rutaOriginal: `${PREFIJO}/assets/index-abc12345.js`, res });
        assert.equal(res.apuntes.codigo, 200);
        assert.equal(String(res.apuntes.cuerpo), "console.log('la web')");
    });

    it("una index.html que es un enlace simbólico no es una web que se pueda servir", () => {
        assert.equal(crearWeb({ carpeta: carpetaEnlazada }).hay(), false);
        const res = respuestaFalsa();
        assert.equal(atender(crearWeb({ carpeta: carpetaEnlazada }), { rutaOriginal: `${PREFIJO}/`, res }), false);
        assert.equal(res.apuntes.codigo, null);
    });

    it("la consulta no es parte de la ruta: una cuenta o un correo con `?` es la web (auditoría 1 y 8)", () => {
        for (const ruta of [
            "/cuenta/ana%40ejemplo.com",
            "/cuenta/ana%40ejemplo.com?c=recibidos",
            "/cuenta/ana%40ejemplo.com/c/enviados",
            "/cuenta/ana%40ejemplo.com/etiqueta/v1.2",
            "/correo/c_3hq8z0v2k1ma",
            "/correo/c_3hq8z0v2k1ma?c=recibidos&cta=ana%40ejemplo.com",
            "/correo/c_3hq8z0v2k1ma?c=Notas%2Fv1.2"
        ]) {
            const res = respuestaFalsa();
            assert.equal(atender(web(), { rutaOriginal: `${PREFIJO}${ruta}`, res }), true, ruta);
            assert.equal(res.apuntes.codigo, 200, ruta);
            assert.match(String(res.apuntes.cuerpo), /<base href="\/correo\/">/, ruta);
        }
    });

    it("un estático con consulta (`?v=1`) se sirve como estático, no como el index", () => {
        const res = respuestaFalsa();
        atender(web(), { rutaOriginal: `${PREFIJO}/assets/index-abc12345.js?v=1`, res });
        assert.equal(res.apuntes.codigo, 200);
        assert.equal(res.apuntes.cabeceras["Content-Type"], "text/javascript; charset=utf-8");
        assert.equal(String(res.apuntes.cuerpo), "console.log('la web')");
    });

    it("qué es un archivo y qué es una página se decide por la ruta, sin consulta", () => {
        assert.equal(rutaSinConsulta("/correo/correo/c_1?c=recibidos"), "/correo/correo/c_1");
        assert.equal(rutaSinConsulta("/correo/correo/c_1"), "/correo/correo/c_1");
        assert.equal(rutaSinConsulta(undefined), "");
        // Lo que pide un archivo de la web…
        for (const ruta of ["/assets/index-abc.js", "/assets/x", "/favicon.ico", "/correo-email.css", "/robots.txt"]) {
            assert.equal(pideArchivo(ruta), true, ruta);
        }
        // …y lo que es una página, aunque acabe en punto: una dirección o una etiqueta.
        for (const ruta of ["/cuenta/ana@ejemplo.com", "/cuenta/ana@ejemplo.com/recibidos", "/cuenta/x/etiqueta/v1.2", "/", "/buscar"]) {
            assert.equal(pideArchivo(ruta), false, ruta);
        }
    });

    it("un archivo que no está es un 404, no el index", () => {
        const res = respuestaFalsa();
        atender(web(), { rutaOriginal: `${PREFIJO}/assets/no-existe-12345678.js`, res });
        assert.equal(res.apuntes.codigo, 404);
        assert.match(String(res.apuntes.cuerpo), /no hay ese archivo/);
    });

    it("la API no es suya", () => {
        for (const ruta of ["/api/v1/correo/correos", "/api/v1/correo/eventos", "/", undefined]) {
            const res = respuestaFalsa();
            assert.equal(atender(web(), { rutaOriginal: ruta, res }), false, String(ruta));
            assert.equal(res.apuntes.codigo, null, String(ruta));
        }
        // Otra app (la de Archivos) tampoco.
        assert.equal(atender(web(), { rutaOriginal: "/archivos/", res: respuestaFalsa() }), false);
        // Y `correoX` no es la web de `correo`.
        assert.equal(atender(web(), { rutaOriginal: "/correos/", res: respuestaFalsa() }), false);
    });

    it("solo se pide con GET o HEAD", () => {
        const res = respuestaFalsa();
        assert.equal(atender(web(), { metodo: "POST", rutaOriginal: `${PREFIJO}/`, res }), true);
        assert.equal(res.apuntes.codigo, 405);
        assert.equal(JSON.parse(String(res.apuntes.cuerpo)).error.codigo, "metodo_no_permitido");
    });

    it("sin web construida no contesta nada (la API sigue igual)", () => {
        const res = respuestaFalsa();
        const vacia = crearWeb({ carpeta: "/no/existe/nada" });
        assert.equal(atender(vacia, { rutaOriginal: `${PREFIJO}/`, res }), false);
        assert.equal(res.apuntes.codigo, null);
        assert.equal(vacia.hay(), false);
        assert.equal(crearWeb({}).hay(), false);
    });

    it("las rutas raras se reconocen", () => {
        for (const buena of ["/", "/assets/index-abc.js", "/correo-email.css", "/correo/c_1"]) {
            assert.equal(rutaAdmitida(buena), true, buena);
        }
        for (const mala of ["", "sin-barra", "/a/../b", "/a//b", "/a/%2fb", "/a/%5Cb", "/a/%00b", "/a/./b"]) {
            assert.equal(rutaAdmitida(mala), false, mala);
        }
    });

    it("el <base> se mete dentro de <head>", () => {
        assert.equal(
            conBase("<html><HEAD lang=\"es\"><title>x</title></HEAD></html>"),
            "<html><HEAD lang=\"es\"><base href=\"/correo/\"><title>x</title></HEAD></html>"
        );
        // Sin `<head>`, delante (nunca se rompe el documento).
        assert.equal(conBase("<div>x</div>"), "<base href=\"/correo/\"><div>x</div>");
    });
});

describe("la web y la API en el mismo servidor", () => {
    let juguete;
    let carpeta;

    before(async () => {
        const { levantarApiDeJuguete } = await import("./api-juguete.mjs");
        carpeta = mkdtempSync(join(tmpdir(), "atenea-web-api-"));
        writeFileSync(join(carpeta, "index.html"), "<!doctype html><html><head><title>Correo</title></head><body><div id=\"app\"></div></body></html>");
        juguete = await levantarApiDeJuguete({
            llamar: (accion) => ({ accion }),
            // La salud sin firma no pasa por aquí; el resto de rutas de la API, tampoco.
            web: crearWeb({ carpeta })
        });
    });

    after(() => {
        juguete?.cerrar();
        if (carpeta) rmSync(carpeta, { recursive: true, force: true });
    });

    it("sirve la web cuando la ruta pública es la suya", async () => {
        const r = await juguete.pedir("GET", "/correo/correo/c_3hq8z0v2k1ma", {
            permisos: ["leer"], cabeceras: { "X-Atenea-Ruta-Original": "/correo/correo/c_3hq8z0v2k1ma" }
        });
        assert.equal(r.estado, 200);
        assert.match(r.texto, /<base href="\/correo\/">/);
    });

    it("la API sigue siendo la API", async () => {
        const r = await juguete.pedir("POST", "/acciones/cuentas", {
            cuerpo: {}, permisos: ["leer"], cabeceras: { "X-Atenea-Ruta-Original": "/api/v1/correo/acciones/cuentas" }
        });
        assert.equal(r.estado, 200);
        assert.deepEqual(r.json, { accion: "cuentas" });
    });

    it("la web también se pide por la puerta: sin firma, 401", async () => {
        const r = await fetch(`http://127.0.0.1:${juguete.puerto}/correo/`, {
            headers: { "X-Atenea-Ruta-Original": "/correo/", "X-Atenea-Sujeto": "sesion:1", "X-Atenea-Permisos": "leer" }
        });
        assert.equal(r.status, 401);
        const cuerpo = await r.json();
        assert.equal(cuerpo.error.codigo, "sin_firma");
    });
});

describe("la portada de la puerta (contrato v0.7, X-Atenea-Portada)", () => {
    let carpeta;
    const html = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Correo</title></head><body></body></html>";

    before(() => {
        carpeta = mkdtempSync(join(tmpdir(), "atenea-web-portada-"));
        writeFileSync(join(carpeta, "index.html"), html);
    });
    after(() => rmSync(carpeta, { recursive: true, force: true }));

    const pedir = (portada, ruta = `${PREFIJO}/`) => {
        const res = respuestaFalsa();
        const cabeceras = { "x-atenea-ruta-original": ruta, ...(portada === undefined ? {} : { "x-atenea-portada": portada }) };
        crearWeb({ carpeta }).atender({ method: "GET", headers: cabeceras }, res, { rutaOriginal: ruta });
        return String(res.apuntes.cuerpo);
    };
    const meta = cuerpo => /<meta name="atenea-portada" content="([^"]*)">/.exec(cuerpo)?.[1] ?? "/";

    it("sin la cabecera, o con `/`, el index es el de siempre, sin ningún <meta> de más", () => {
        for (const portada of [undefined, "/"]) {
            assert.equal(pedir(portada), conBase(html));
            assert.doesNotMatch(pedir(portada), /atenea-portada/);
        }
    });

    it("la ruta que manda la puerta llega al index, en la raíz y en un enlace directo", () => {
        assert.equal(meta(pedir("/atenea/")), "/atenea/");
        assert.equal(meta(pedir("/atenea/", `${PREFIJO}/cuentas`)), "/atenea/");
        assert.equal(meta(pedir("/panel/entrar")), "/panel/entrar");
    });

    it("solo vale una ruta de este origen: lo demás se queda en `/`", () => {
        const malas = [
            "//otro.example", "/\\otro.example", "https://otro.example/", "javascript:alert(1)", "otra/ruta", "", "/a/../b", "/./a",
            "/a b", "/a\"><script>1</script>", "/a?x=1", "/a#x", "/%2f%2fotro.example", "/a\u0000b", "/" + "a".repeat(300)
        ];
        for (const mala of malas) {
            assert.equal(portadaValida(mala), "/", JSON.stringify(mala));
            assert.equal(meta(pedir(mala)), "/", JSON.stringify(mala));
        }
    });

    it("conBase pone la base y la portada, y la portada nunca se escribe sin validar", () => {
        const sirve = conBase(html, PREFIJO, "/atenea/");
        assert.match(sirve, /<head><base href="\/correo\/"><meta name="atenea-portada" content="\/atenea\/">/);
        assert.doesNotMatch(conBase(html, PREFIJO, "//malo.example"), /atenea-portada|malo/);
        assert.doesNotMatch(conBase(html), /atenea-portada/);
    });
});
