// Los fallos que no son del servidor: un archivo que se va entre comprobar y usar es un 404 del contrato (y no un 500
// con su traza en el registro), y al apagar el servicio con una descarga en vuelo, devolver el uso de un enlace no puede
// acabar en «statement has been finalized».

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { crearEnlaces } from "../src/enlaces.mjs";
import { responderFallo } from "../src/http.mjs";
import { abrirIndice } from "../src/indice/indice.mjs";
import { borrarCarpeta, carpetaTemporal, escribir } from "./apoyo.mjs";

/** Un `res` de mentira, que apunta lo que se le hace. */
function resDeMentira({ enviadas = false } = {}) {
  const apunte = { estado: null, cabeceras: null, cuerpo: null, cortada: false };
  return {
    apunte,
    headersSent: enviadas,
    writeHead(estado, cabeceras) {
      apunte.estado = estado;
      apunte.cabeceras = cabeceras;
      this.headersSent = true;
    },
    end(cuerpo) {
      apunte.cuerpo = cuerpo;
    },
    destroy() {
      apunte.cortada = true;
    },
  };
}

/** Lo que se apunta por `console.error` mientras corre `hacer`. */
function trazasDe(hacer) {
  const trazas = [];
  const original = console.error;
  console.error = (...cosas) => trazas.push(cosas.map(String).join(" "));
  try {
    hacer();
  } finally {
    console.error = original;
  }
  return trazas;
}

test("un archivo que se va entre comprobar y usar es un 404 del contrato, no un 500 con su traza", () => {
  // Pasaba con solo un borrado entre el `existsSync` y el `statSync`, o entre el `statSync` y el `open`: un `ENOENT`
  // suelto acababa en 500 con su traza, en la API y en la ruta pública.
  for (const codigo of ["ENOENT", "ENOTDIR"]) {
    const res = resDeMentira();
    const trazas = trazasDe(() =>
      responderFallo(
        res,
        Object.assign(new Error(`${codigo}: no such file or directory`), { code: codigo }),
      ),
    );
    assert.equal(res.apunte.estado, 404, `${codigo} tiene que ser un 404`);
    assert.equal(JSON.parse(res.apunte.cuerpo).error.codigo, "no_encontrado");
    assert.deepEqual(trazas, [], `${codigo} no puede dejar una traza de 500 en el registro`);
  }
});

test("lo que sí es un fallo del servidor sigue siendo un 500, y se apunta", () => {
  const res = resDeMentira();
  const trazas = trazasDe(() => responderFallo(res, Object.assign(new Error("no se pudo leer"), { code: "EIO" })));
  assert.equal(res.apunte.estado, 500);
  assert.equal(JSON.parse(res.apunte.cuerpo).error.codigo, "error_interno");
  assert.equal(trazas.length, 1, "un fallo de verdad tiene que quedar en el registro");
});

test("si ya se habían enviado las cabeceras, se corta en vez de dejar a quien llama esperando", () => {
  // Una descarga que falla a mitad: `writeHead` ya salió y no hay forma de contestar un error. Sin cerrar la conexión,
  // el cliente se queda esperando un cuerpo que no va a llegar (así se colgaban las peticiones de la carrera).
  const res = resDeMentira({ enviadas: true });
  responderFallo(res, Object.assign(new Error("se cortó"), { code: "ECONNRESET" }));
  assert.equal(res.apunte.cortada, true, "la conexión se cierra");
  assert.equal(res.apunte.cuerpo, null, "no se escribe un cuerpo encima de una respuesta ya empezada");
});

test("al apagar con una descarga en vuelo, devolver el uso del enlace no deja una traza", () => {
  // `enlaces.liberar` es lo último que se hace cuando una descarga se corta. Si el servicio se está apagando y el índice
  // ya está cerrado, la sentencia está «finalized» y salía `Error: statement has been finalized` en el registro.
  const carpeta = carpetaTemporal();
  const raiz = join(carpeta, "archivos");
  const indice = abrirIndice({ rutaBd: join(carpeta, "indice", "index.sqlite"), raiz, papeleraDias: 30, esperaHashS: 0 });
  try {
    escribir(raiz, "notas.txt", "unas notas");
    const fila = indice.registrar("notas.txt");
    const enlaces = crearEnlaces({ indice, config: { urlPublica: "https://atenea.ejemplo.com" } });
    const enlace = enlaces.crear({ archivoId: fila.id });
    enlaces.reclamar(enlace.token);

    indice.cerrar();
    assert.doesNotThrow(() => enlaces.liberar(enlace.id), "devolver el uso con el índice cerrado no puede romperse");
    assert.doesNotThrow(() => enlaces.anotarBytes(enlace.id, 10), "ni apuntar los bytes");
  } finally {
    borrarCarpeta(carpeta);
  }
});
