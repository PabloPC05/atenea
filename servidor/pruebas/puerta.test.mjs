// La firma de la puerta y los permisos (§4.4), sin HTTP de por medio: el mensaje firmado, el desfase y la jerarquía.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, createHmac } from "node:crypto";
import { ALCANCE, comprobarFirma, crearGuardaDeFirmas, exigirCabecerasDeLaPuerta, exigirPermiso, firmar, permisosDe, sha256Hex } from "../src/puerta.mjs";
import { firmar as firmarDeApoyo } from "./apoyo.mjs";

const CLAVE = "clave-de-prueba";
const HORA = 1_800_000_000_000;

/** Las cabeceras de la puerta, con la firma que se le pase. */
const cabeceras = (firma, { sujeto = "agente:uno", permisos = "leer", hora = HORA } = {}) => ({
  "x-atenea-sujeto": sujeto,
  "x-atenea-permisos": permisos,
  "x-atenea-hora": String(hora),
  "x-atenea-firma": firma,
});

test("la firma es el HMAC-SHA256 de la cadena del contrato, en hex", () => {
  const cuerpo = Buffer.from('{"a":1}', "utf8");
  const sha = createHash("sha256").update(cuerpo).digest("hex");
  const esperado = createHmac("sha256", CLAVE).update(["POST", "/mover", "agente:uno", "leer,enviar", String(HORA), sha].join("\n")).digest("hex");

  assert.equal(firmar({ clave: CLAVE, metodo: "POST", ruta: "/mover", sujeto: "agente:uno", permisos: "leer,enviar", hora: HORA, sha256Cuerpo: sha }), esperado);
  assert.equal(sha256Hex(cuerpo), sha);
  assert.equal(sha256Hex(Buffer.alloc(0)), createHash("sha256").update("").digest("hex"), "un cuerpo vacío también se firma");
  // Y la de apoyo de las pruebas firma lo mismo (si no, las pruebas de la API no probarían nada).
  assert.equal(firmarDeApoyo({ clave: CLAVE, metodo: "POST", ruta: "/mover", sujeto: "agente:uno", permisos: "leer,enviar", hora: HORA, cuerpo }), esperado);
});

test("el método va en mayúsculas y la ruta lleva la consulta tal cual", () => {
  const sha = sha256Hex(Buffer.alloc(0));
  const conConsulta = firmar({ clave: CLAVE, metodo: "GET", ruta: "/buscar?q=tasa&limite=2", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha });
  const sinConsulta = firmar({ clave: CLAVE, metodo: "GET", ruta: "/buscar", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha });
  assert.notEqual(conConsulta, sinConsulta, "la consulta forma parte de lo firmado");

  const minusculas = firmar({ clave: CLAVE, metodo: "post", ruta: "/mover", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha });
  const mayusculas = firmar({ clave: CLAVE, metodo: "POST", ruta: "/mover", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha });
  assert.equal(minusculas, mayusculas);
});

test("una firma buena vale, y con las dos formas de la ruta", () => {
  const sha = sha256Hex(Buffer.alloc(0));
  const buena = firmar({ clave: CLAVE, metodo: "GET", ruta: "/buscar", sujeto: "agente:uno", permisos: "leer,enviar", hora: HORA, sha256Cuerpo: sha });

  const peticion = comprobarFirma({
    clave: CLAVE,
    cabeceras: cabeceras(buena, { permisos: "leer,enviar" }),
    metodo: "GET",
    rutas: ["/api/v1/archivos/buscar", "/buscar"],
    sha256Cuerpo: sha,
    ahora: HORA,
  });
  assert.equal(peticion.sujeto, "agente:uno");
  assert.ok(peticion.permisos.has("enviar"));
  assert.ok(peticion.permisos.has("leer"), "enviar incluye leer");

  // Firmada con la forma con prefijo: también vale, porque la puerta puede firmar la que ella ve.
  const conPrefijo = firmar({ clave: CLAVE, metodo: "GET", ruta: "/api/v1/archivos/buscar", sujeto: "agente:uno", permisos: "leer,enviar", hora: HORA, sha256Cuerpo: sha });
  assert.doesNotThrow(() =>
    comprobarFirma({ clave: CLAVE, cabeceras: cabeceras(conPrefijo, { permisos: "leer,enviar" }), metodo: "GET", rutas: ["/api/v1/archivos/buscar", "/buscar"], sha256Cuerpo: sha, ahora: HORA }),
  );
});

test("se rechaza lo que no está firmado, lo que viene de otra clave y lo que es viejo", () => {
  const sha = sha256Hex(Buffer.alloc(0));
  const buena = firmar({ clave: CLAVE, metodo: "GET", ruta: "/archivos", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha });

  const casos = [
    ["sin firma", {}, /falta la firma/i],
    ["otra clave", cabeceras(firmar({ clave: "otra", metodo: "GET", ruta: "/archivos", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha })), /no cuadra/i],
    ["otra ruta", cabeceras(firmar({ clave: CLAVE, metodo: "GET", ruta: "/otra", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha })), /no cuadra/i],
    ["otro sujeto", cabeceras(firmar({ clave: CLAVE, metodo: "GET", ruta: "/archivos", sujeto: "agente:dos", permisos: "leer", hora: HORA, sha256Cuerpo: sha })), /no cuadra/i],
    ["otros permisos", cabeceras(firmar({ clave: CLAVE, metodo: "GET", ruta: "/archivos", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha }), { permisos: "gestionar" }), /no cuadra/i],
    ["otro cuerpo", cabeceras(firmar({ clave: CLAVE, metodo: "GET", ruta: "/archivos", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha256Hex(Buffer.from("otra cosa")) })), /no cuadra/i],
  ];
  for (const [que, cabecerasDelCaso, motivo] of casos) {
    assert.throws(
      () => comprobarFirma({ clave: CLAVE, cabeceras: cabecerasDelCaso, metodo: "GET", rutas: ["/archivos"], sha256Cuerpo: sha, ahora: HORA }),
      (error) => error.estado === 401 && motivo.test(error.message),
      que,
    );
  }

  // El reloj: 30 s vale, 31 no; y tampoco vale una firma del futuro.
  assert.doesNotThrow(() => comprobarFirma({ clave: CLAVE, cabeceras: cabeceras(buena), metodo: "GET", rutas: ["/archivos"], sha256Cuerpo: sha, ahora: HORA + 30_000 }));
  assert.throws(() => comprobarFirma({ clave: CLAVE, cabeceras: cabeceras(buena), metodo: "GET", rutas: ["/archivos"], sha256Cuerpo: sha, ahora: HORA + 31_000 }), /mira el reloj/);
  assert.throws(() => comprobarFirma({ clave: CLAVE, cabeceras: cabeceras(buena), metodo: "GET", rutas: ["/archivos"], sha256Cuerpo: sha, ahora: HORA - 31_000 }), /mira el reloj/);
});

test("un sujeto o una hora con otra forma se rechazan con 401", () => {
  const sha = sha256Hex(Buffer.alloc(0));
  const buena = firmar({ clave: CLAVE, metodo: "GET", ruta: "/archivos", sujeto: "agente:uno", permisos: "leer", hora: HORA, sha256Cuerpo: sha });
  const sujetoRaro = { ...cabeceras(buena), "x-atenea-sujeto": "yo" };
  assert.throws(() => comprobarFirma({ clave: CLAVE, cabeceras: sujetoRaro, metodo: "GET", rutas: ["/archivos"], sha256Cuerpo: sha, ahora: HORA }), /forma del contrato/);

  const horaRara = { ...cabeceras(buena), "x-atenea-hora": "ayer" };
  assert.throws(() => comprobarFirma({ clave: CLAVE, cabeceras: horaRara, metodo: "GET", rutas: ["/archivos"], sha256Cuerpo: sha, ahora: HORA }), /milisegundos/);

  assert.throws(() => comprobarFirma({ clave: null, cabeceras: cabeceras(buena), metodo: "GET", rutas: ["/archivos"], sha256Cuerpo: sha, ahora: HORA }), /clave de la puerta/);
});

test("la firma de lo anónimo vale: sujeto `anonimo` y los permisos vacíos (§3)", () => {
  // La puerta firma también las rutas públicas, con sujeto `anonimo` y **sin permisos**: la cabecera de permisos llega
  // vacía, y una cabecera vacía no es una cabecera que falte. Antes se trataba como si no viniera y la app contestaba
  // 401 a lo único que la puerta manda sin sesión.
  const sha = sha256Hex(Buffer.alloc(0));
  const buena = firmar({ clave: CLAVE, metodo: "GET", ruta: "/compartido/tok", sujeto: "anonimo", permisos: "", hora: HORA, sha256Cuerpo: sha });
  const anonimas = cabeceras(buena, { sujeto: "anonimo", permisos: "" });

  assert.doesNotThrow(() => exigirCabecerasDeLaPuerta(anonimas), "los permisos vacíos vienen, no faltan");
  const peticion = comprobarFirma({ clave: CLAVE, cabeceras: anonimas, metodo: "GET", rutas: ["/compartido/tok"], sha256Cuerpo: sha, ahora: HORA });
  assert.equal(peticion.sujeto, "anonimo");
  assert.deepEqual([...peticion.permisos], [], "y no dan nada: lo anónimo no lee documentos");
  assert.throws(() => exigirPermiso(peticion.permisos, "leer"), (error) => error.estado === 403);

  // La firma sigue siendo la de verdad: si no cuadra, 401.
  const mala = firmar({ clave: "otra", metodo: "GET", ruta: "/compartido/tok", sujeto: "anonimo", permisos: "", hora: HORA, sha256Cuerpo: sha });
  assert.throws(() => comprobarFirma({ clave: CLAVE, cabeceras: cabeceras(mala, { sujeto: "anonimo", permisos: "" }), metodo: "GET", rutas: ["/compartido/tok"], sha256Cuerpo: sha, ahora: HORA }), /no cuadra/);

  // Un `anonimo` con permisos es una puerta que regala: no se acepta aunque la firma cuadre.
  const conPermisos = firmar({ clave: CLAVE, metodo: "GET", ruta: "/compartido/tok", sujeto: "anonimo", permisos: "leer", hora: HORA, sha256Cuerpo: sha });
  assert.throws(
    () => comprobarFirma({ clave: CLAVE, cabeceras: cabeceras(conPermisos, { sujeto: "anonimo", permisos: "leer" }), metodo: "GET", rutas: ["/compartido/tok"], sha256Cuerpo: sha, ahora: HORA }),
    /anónimo llega sin permisos/,
  );

  // Un sujeto que no es del contrato (ni anónimo) sigue siendo un 401.
  const raro = firmar({ clave: CLAVE, metodo: "GET", ruta: "/compartido/tok", sujeto: "anonimos", permisos: "", hora: HORA, sha256Cuerpo: sha });
  assert.throws(() => comprobarFirma({ clave: CLAVE, cabeceras: cabeceras(raro, { sujeto: "anonimos", permisos: "" }), metodo: "GET", rutas: ["/compartido/tok"], sha256Cuerpo: sha, ahora: HORA }), /forma del contrato/);
});

test("los permisos: gestionar incluye los otros dos, enviar incluye leer, y lo inventado no da nada", () => {
  assert.deepEqual([...permisosDe("leer")].sort(), ["leer"]);
  assert.deepEqual([...permisosDe("enviar")].sort(), ["enviar", "leer"]);
  assert.deepEqual([...permisosDe("gestionar")].sort(), ["enviar", "gestionar", "leer"]);
  assert.deepEqual([...permisosDe(" LEER , Enviar ")].sort(), ["enviar", "leer"]);
  assert.deepEqual([...permisosDe("dios")], [], "un permiso que no existe no da nada");
  assert.deepEqual([...permisosDe("")], []);
  assert.deepEqual([...permisosDe(undefined)], []);
  assert.deepEqual(Object.keys(ALCANCE), ["leer", "enviar", "gestionar"]);

  assert.doesNotThrow(() => exigirPermiso(new Set(["gestionar", "enviar", "leer"]), "gestionar"));
  assert.throws(() => exigirPermiso(new Set(["leer"]), "gestionar"), (error) => error.estado === 403 && error.codigo === "sin_permiso");
  assert.throws(() => exigirPermiso(permisosDe("enviar"), "gestionar"), /gestionar/);
});

test("una firma vale una sola vez, y a los 60 s se puede volver a usar (§4.4)", () => {
  // La firma cubre método, ruta, sujeto, permisos, hora y cuerpo: la misma firma es la misma petición. Si ya se aceptó
  // dentro de la ventana, es una petición capturada que se repite, y se rechaza con 401.
  let ahora = 1_800_000_000_000;
  const guarda = crearGuardaDeFirmas({ ventanaMs: 60_000, ahora: () => ahora });

  assert.equal(guarda.apuntar("firma-uno"), true, "la primera vez se acepta");
  assert.equal(guarda.apuntar("firma-uno"), false, "repetida dentro de la ventana, no");
  assert.equal(guarda.cuantas(), 1);

  // Justo en el borde de la ventana todavía se acuerda.
  ahora += 60_000;
  assert.equal(guarda.apuntar("firma-uno"), false);
  // Pasada la ventana, ya no: la firma no valdría de todas formas (30 s de desfase).
  ahora += 1;
  assert.equal(guarda.apuntar("firma-uno"), true);
  assert.equal(guarda.cuantas(), 1);
});

test("la guarda de firmas tiene un tope y olvida las más viejas", () => {
  const guarda = crearGuardaDeFirmas({ ventanaMs: 60_000, tope: 3, ahora: () => 1_800_000_000_000 });
  assert.equal(guarda.apuntar("a"), true);
  assert.equal(guarda.apuntar("b"), true);
  assert.equal(guarda.apuntar("c"), true);
  assert.equal(guarda.cuantas(), 3);
  assert.equal(guarda.apuntar("d"), true, "con el tope, la más vieja se olvida y la nueva entra");
  assert.equal(guarda.cuantas(), 3);
  assert.equal(guarda.apuntar("d"), false);
});
