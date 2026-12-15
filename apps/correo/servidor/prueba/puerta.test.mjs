// La puerta y su firma (contrato §4.4): el servidor de correo **solo** acepta peticiones firmadas por ella, de ahora y con los
// permisos que diga. Es la segunda cerradura de un servicio que escucha en 127.0.0.1 y no se expone (§3).

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claveDePuerta, DERIVA_MAXIMA_MS, firmar, leerPermisos, textoFirmado, verificarPeticion } from "../puerta.mjs";
import { alcanza, permisoDe, permisoNecesario, pideGestionar, pideMarcarLeido, tienePermiso } from "../permisos.mjs";
import { CLAVE_PUERTA, levantarApiDeJuguete } from "./api-juguete.mjs";

const CLAVE = "clave-de-la-puerta-de-pruebas-0123456789abcdef";
const cabeceras = (extra = {}) => ({
    "x-atenea-sujeto": "agente:pruebas",
    "x-atenea-permisos": "leer",
    "x-atenea-hora": "1764000000000",
    ...extra
});

/** Una petición firmada de verdad, con el texto que manda el contrato. */
function peticion({ metodo = "POST", ruta = "/buscar", cuerpo = Buffer.from("{}"), ...extra } = {}) {
    const hora = String(extra.hora ?? 1764000000000);
    const sujeto = extra.sujeto ?? "agente:pruebas";
    const permisos = extra.permisos ?? "leer";
    const firma = extra.firma ?? firmar(CLAVE, { metodo, ruta, sujeto, permisos, hora, cuerpo });
    return {
        metodo, ruta, cuerpo,
        cabeceras: cabeceras({ "x-atenea-sujeto": sujeto, "x-atenea-permisos": permisos, "x-atenea-hora": hora, "x-atenea-firma": firma })
    };
}

const verificar = (p, { clave = CLAVE, ahora = () => 1764000000000 } = {}) =>
    verificarPeticion({ cabeceras: p.cabeceras, metodo: p.metodo, ruta: p.ruta, cuerpo: p.cuerpo, clave, ahora });

test("el texto que se firma es el del contrato, línea a línea", () => {
    // <método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>
    const texto = textoFirmado({
        metodo: "post", ruta: "/api/v1/correo/buscar?q=café", sujeto: "dispositivo:mac",
        permisos: "leer,enviar", hora: 1764000000000, cuerpo: Buffer.from("{\"a\":1}")
    });
    const lineas = texto.split("\n");
    assert.equal(lineas.length, 6);
    assert.equal(lineas[0], "POST", "el método va en mayúsculas");
    assert.equal(lineas[1], "/api/v1/correo/buscar?q=café", "la ruta va con su consulta");
    assert.equal(lineas[2], "dispositivo:mac");
    assert.equal(lineas[3], "leer,enviar");
    assert.equal(lineas[4], "1764000000000");
    assert.match(lineas[5], /^[0-9a-f]{64}$/, "la última línea es el sha256 del cuerpo, en hex");
});

test("una petición bien firmada entra, y dice quién llama y con qué permisos", () => {
    const quien = verificar(peticion());
    assert.deepEqual(quien, { sujeto: "agente:pruebas", permisos: ["leer"] });
    assert.deepEqual(verificar(peticion({ permisos: "gestionar, leer" })).permisos, ["gestionar", "leer"]);
});

test("sin firma, con otra clave, con otra ruta, con otro cuerpo o con otra hora: 401", () => {
    const casos = {
        "sin la cabecera de la firma": (() => {
            const p = peticion();
            delete p.cabeceras["x-atenea-firma"];
            return p;
        })(),
        "firmada con otra clave": peticion({ firma: firmar("otra-clave-cualquiera-0123456789abcdef", { metodo: "POST", ruta: "/buscar", sujeto: "agente:pruebas", permisos: "leer", hora: "1764000000000", cuerpo: Buffer.from("{}") }) }),
        "la firma de otra ruta": peticion({ firma: firmar(CLAVE, { metodo: "POST", ruta: "/leer", sujeto: "agente:pruebas", permisos: "leer", hora: "1764000000000", cuerpo: Buffer.from("{}") }) }),
        "la firma de otro cuerpo": peticion({ firma: firmar(CLAVE, { metodo: "POST", ruta: "/buscar", sujeto: "agente:pruebas", permisos: "leer", hora: "1764000000000", cuerpo: Buffer.from("{\"a\":2}") }) }),
        "la firma de otro método": peticion({ firma: firmar(CLAVE, { metodo: "GET", ruta: "/buscar", sujeto: "agente:pruebas", permisos: "leer", hora: "1764000000000", cuerpo: Buffer.from("{}") }) }),
        "sin la cabecera de la hora": (() => {
            const p = peticion();
            delete p.cabeceras["x-atenea-hora"];
            return p;
        })()
    };
    for (const [caso, p] of Object.entries(casos)) {
        assert.throws(() => verificar(p), e => e.name === "FalloPuerta" && e.http === 401, `pasó una petición ${caso}`);
    }
});

test("la hora se va más de 30 s (antes o después): 401 y se dice la diferencia", () => {
    const dentro = peticion({ hora: 1764000000000 + DERIVA_MAXIMA_MS });
    assert.doesNotThrow(() => verificar(dentro, { ahora: () => 1764000000000 }), "30 s justos tiene que valer");
    const fuera = peticion({ hora: 1764000000000 + DERIVA_MAXIMA_MS + 1 });
    assert.throws(
        () => verificar(fuera, { ahora: () => 1764000000000 }),
        e => {
            assert.equal(e.codigo, "firma_caducada");
            assert.equal(e.http, 401);
            assert.match(e.message, /31 s|30 s/, `no dice la diferencia: ${e.message}`);
            return true;
        }
    );
    // Y también si el reloj de la puerta va por detrás del nuestro: la diferencia es la que cuenta, no el signo.
    const atras = peticion({ hora: 1764000000000 - DERIVA_MAXIMA_MS - 5_000 });
    assert.throws(() => verificar(atras, { ahora: () => 1764000000000 }), e => e.codigo === "firma_caducada");
});

test("un sujeto que no tiene la forma del contrato se rechaza (403), aunque la firma sea buena", () => {
    for (const sujeto of ["", "pruebas", "sesion:", "otro:1", "agente:con espacio"]) {
        const p = peticion({ sujeto });
        assert.throws(
            () => verificar(p),
            e => e.http === 401 || e.http === 403,
            `pasó un sujeto que no es del contrato: ${JSON.stringify(sujeto)}`
        );
    }
    // Los tres del contrato sí pasan.
    for (const sujeto of ["sesion:abc123", "dispositivo:mac-de-ana", "agente:cli-1"]) {
        assert.equal(verificar(peticion({ sujeto })).sujeto, sujeto);
    }
});

test("sin clave de la puerta no entra nada (falla cerrado, con 503 y su motivo)", () => {
    assert.throws(
        () => verificar(peticion(), { clave: null }),
        e => e.codigo === "sin_clave" && e.http === 503
    );
});

test("la clave se lee de su archivo, se relee al cambiarla y una corta no vale", () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-puerta-clave-"));
    const ruta = join(carpeta, "clave-puerta");
    const avisos = [];
    try {
        const leer = claveDePuerta(ruta, (mensaje, extra) => avisos.push({ mensaje, extra }));
        assert.equal(leer(), null, "sin archivo no hay clave");
        assert.ok(avisos.length === 0, "la primera vez no hay nada que avisar");

        writeFileSync(ruta, "corta");                                     // 5 caracteres: no es una clave
        assert.equal(leer(), null, "una clave corta no vale");

        writeFileSync(ruta, `${CLAVE}\n`);                                // con salto de línea, como la escribe systemd
        assert.equal(leer(), CLAVE, "la clave se lee sin el salto de línea");

        // Rotarla no obliga a reiniciar: se relee por `mtime`.
        const nueva = "otra-clave-de-la-puerta-0123456789abcdef0123";
        writeFileSync(ruta, nueva);
        assert.equal(leer(), nueva, "la clave nueva no se leyó");
        assert.equal(verificarPeticion({
            cabeceras: peticion({ firma: firmar(nueva, { metodo: "POST", ruta: "/buscar", sujeto: "agente:pruebas", permisos: "leer", hora: "1764000000000", cuerpo: Buffer.from("{}") }) }).cabeceras,
            metodo: "POST", ruta: "/buscar", cuerpo: Buffer.from("{}"), clave: leer(), ahora: () => 1764000000000
        }).sujeto, "agente:pruebas");

        // Y si el archivo desaparece, no vale ninguna (antes se quedaba la última en memoria).
        rmSync(ruta);
        assert.equal(leer(), null, "sin el archivo no puede seguir valiendo la de antes");
    } finally {
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("los permisos: leer, enviar y gestionar, con los de más incluyendo los de menos", () => {
    assert.equal(permisoDe("buscar"), "leer");
    assert.equal(permisoDe("enviar"), "enviar");
    assert.equal(permisoDe("marcar"), "gestionar");
    assert.equal(permisoDe("inventada"), null, "una acción que no existe no tiene permiso");

    assert.equal(tienePermiso(["leer"], "leer"), true);
    assert.equal(tienePermiso(["leer"], "enviar"), false);
    assert.equal(tienePermiso(["enviar"], "leer"), true, "enviar incluye leer");
    assert.equal(tienePermiso(["gestionar"], "enviar"), true, "gestionar incluye enviar");
    assert.equal(tienePermiso([], "leer"), false, "sin permisos no se lee nada");
    assert.equal(tienePermiso(["ler"], "leer"), false, "una errata no vale como permiso");
    assert.equal(tienePermiso("leer,enviar", "enviar"), true, "la cabecera llega como texto");

    assert.equal(alcanza(["leer"], "buscar"), true);
    assert.equal(alcanza(["leer"], "enviar"), false);
    assert.equal(alcanza(["enviar"], "marcar"), false);
    assert.equal(alcanza(["gestionar"], "marcar"), true);
});

test("marcar_leido pide gestionar: la misma función decide el permiso y lo que se hace", () => {
    for (const forma of [true, "true", "si", 1, {}, "false"]) {
        assert.equal(pideMarcarLeido({ marcar_leido: forma }), true, `no pidió permiso con ${JSON.stringify(forma)}`);
        assert.equal(pideGestionar("leer", { marcar_leido: forma }), true);
        assert.equal(permisoNecesario("leer", { marcar_leido: forma }), "gestionar");
    }
    for (const forma of [false, "", 0, null, undefined]) {
        assert.equal(pideMarcarLeido({ marcar_leido: forma }), false);
        assert.equal(permisoNecesario("leer", { marcar_leido: forma }), "leer");
    }
    assert.equal(permisoNecesario("leer", {}), "leer");
    // `leer` de una lista de ids sin `marcar_leido` no escribe nada.
    assert.equal(permisoNecesario("leer", { ids: ["a", "b"] }), "leer");
});

test("leerPermisos limpia la cabecera: espacios, mayúsculas y repetidos", () => {
    assert.deepEqual(leerPermisos("gestionar, leer, ,GESTIONAR"), ["gestionar", "leer"]);
    assert.deepEqual(leerPermisos("  enviar  "), ["enviar"]);
    assert.deepEqual(leerPermisos(""), []);
    assert.deepEqual(leerPermisos(undefined), []);
});

test("por HTTP: sin firma no se atiende nada; con firma, lo que dicen los permisos", async () => {
    const llamadas = [];
    const api = await levantarApiDeJuguete({
        llamar: async (accion, argumentos, contexto) => {
            llamadas.push({ accion, argumentos, permisos: contexto.permisos });
            return { accion, ok: true };
        },
        salud: async () => ({ cola: 0 })
    });
    try {
        // Sin ninguna cabecera de la puerta.
        const sin = await fetch(`http://127.0.0.1:${api.puerto}/api/v1/correo/buscar`);
        assert.equal(sin.status, 401);
        assert.equal((await sin.json()).error.codigo, "sin_firma");

        // Con una firma de otra clave.
        const mala = await api.pedir("POST", "/api/v1/correo/buscar", { cuerpo: { consulta: "x" }, clave: "no-es-la-clave-de-la-puerta-0123456789" });
        assert.equal(mala.estado, 401);
        assert.equal(mala.json.error.codigo, "firma_mal");

        // Con la firma de otra ruta (reutilizar una firma no vale).
        const robada = await api.pedir("POST", "/api/v1/correo/buscar", { cuerpo: { consulta: "x" }, permisos: ["leer"] });
        assert.equal(robada.estado, 200, "de control: así sí");
        const reutilizada = await api.pedir("POST", "/api/v1/correo/leer", { cuerpo: { id: "x" }, firma: firmar(CLAVE_PUERTA, { metodo: "POST", ruta: "/api/v1/correo/buscar", sujeto: "agente:pruebas", permisos: "leer", hora: String(Date.now()), cuerpo: Buffer.from("{\"consulta\":\"x\"}") }) });
        assert.equal(reutilizada.estado, 401, "una firma de otra ruta no vale");

        // Con la hora de hace un minuto.
        assert.equal((await api.pedir("GET", "/api/v1/correo/salud", { hora: Date.now() - 60_000 })).estado, 401);
        // Con la hora dentro del margen.
        assert.equal((await api.pedir("GET", "/api/v1/correo/salud", { hora: Date.now() - 20_000 })).estado, 200);

        // Y los permisos: `leer` no puede enviar, `enviar` sí y `gestionar` también.
        assert.equal((await api.pedir("POST", "/api/v1/correo/enviar", { cuerpo: { para: ["ana@example.org"], asunto: "x" }, permisos: ["leer"] })).estado, 403);
        assert.equal((await api.pedir("POST", "/api/v1/correo/enviar", { cuerpo: { para: ["ana@example.org"], asunto: "x" }, permisos: ["enviar"] })).estado, 200);
        assert.equal((await api.pedir("POST", "/api/v1/correo/enviar", { cuerpo: { para: ["ana@example.org"], asunto: "x" }, permisos: ["gestionar"] })).estado, 200);
        // Una acción que no existe no se adivina.
        assert.equal((await api.pedir("POST", "/api/v1/correo/inventada", { cuerpo: {}, permisos: ["gestionar"] })).estado, 404);
        assert.equal(llamadas.filter(l => l.accion === "inventada").length, 0, "el motor no vio la acción inventada");
    } finally {
        api.cerrar();
    }
});
