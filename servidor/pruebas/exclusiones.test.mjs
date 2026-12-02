// Las exclusiones de más (`ATENEA_ARCHIVOS_EXCLUSIONES`): el JSON se lee de verdad, y uno roto para el arranque.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { leerExclusiones } from "../src/config.mjs";
import { borrarCarpeta, carpetaTemporal } from "./apoyo.mjs";

function conJson(contenido, cuerpo) {
  const carpeta = carpetaTemporal();
  try {
    const ruta = join(carpeta, "exclusiones.json");
    writeFileSync(ruta, contenido);
    return cuerpo(ruta);
  } finally {
    borrarCarpeta(carpeta);
  }
}

test("sin ruta no hay exclusiones de más", () => {
  assert.deepEqual(leerExclusiones(""), {});
  assert.deepEqual(leerExclusiones(undefined), {});
});

test("lee las seis listas y se queda solo con las que dice", () => {
  conJson(JSON.stringify({ carpetas: ["Universidad/Apuntes"], archivosSueltos: ["Universidad"], prefijos: [".servidor-"], nombres: [".venv"], patrones: ["*.aux"], conflictos: ["*.sync-conflict-*"] }), (ruta) => {
    assert.deepEqual(leerExclusiones(ruta), {
      carpetas: ["Universidad/Apuntes"],
      archivosSueltos: ["Universidad"],
      prefijos: [".servidor-"],
      nombres: [".venv"],
      patrones: ["*.aux"],
      conflictos: ["*.sync-conflict-*"],
    });
  });
  conJson(JSON.stringify({ prefijos: [".x-"], otraCosa: ["se ignora"] }), (ruta) => {
    assert.deepEqual(leerExclusiones(ruta), { prefijos: [".x-"] });
  });
});

test("un JSON que falta, que está roto o que no es lo que se espera para el arranque", () => {
  assert.throws(() => leerExclusiones("/no/existe/exclusiones.json"), /no pude leer las exclusiones/);
  conJson("{ esto no es json", (ruta) => assert.throws(() => leerExclusiones(ruta), /no pude leer las exclusiones/));
  conJson("[]", (ruta) => assert.throws(() => leerExclusiones(ruta), /tienen que ser un objeto/));
  conJson(JSON.stringify({ carpetas: "Universidad" }), (ruta) => assert.throws(() => leerExclusiones(ruta), /«carpetas» tiene que ser una lista de textos/));
  conJson(JSON.stringify({ nombres: [1, 2] }), (ruta) => assert.throws(() => leerExclusiones(ruta), /«nombres» tiene que ser una lista de textos/));
});
