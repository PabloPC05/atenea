// Las rutas de la raíz de punta a punta: lo que se pregunta al disco se pregunta **por el descriptor de la carpeta
// abierta**, así que un enlace simbólico no se sigue ni se le ve el tamaño ni la fecha de lo que hay detrás. Y cuando un
// nombre tiene dos formas en el mismo disco (NFC y NFD, que en Linux son dos archivos), la elección es siempre la misma.

import assert from "node:assert/strict";
import { closeSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { abrirCarpetaDentro, abrirDentro, lstatDentro, rutaEnDisco } from "../src/rutas.mjs";
import { borrarCarpeta, carpetaTemporal, escribir } from "./apoyo.mjs";

/** Una raíz vacía y, al lado (fuera), un archivo que no se puede ver desde dentro. */
function conRaiz(cuerpo) {
  const carpeta = carpetaTemporal();
  const raiz = join(carpeta, "archivos");
  mkdirSync(raiz, { recursive: true });
  const fuera = join(carpeta, "fuera");
  mkdirSync(fuera, { recursive: true });
  writeFileSync(join(fuera, "secreto.txt"), "ESTO-ESTA-FUERA-DE-LA-RAIZ");
  try {
    return cuerpo({ raiz, fuera, carpeta });
  } finally {
    borrarCarpeta(carpeta);
  }
}

test("lstatDentro mira el nombre, no a dónde apunta: un enlace no da el tamaño ni la fecha de fuera", async () => {
  await conRaiz(async ({ raiz, fuera }) => {
    symlinkSync(join(fuera, "secreto.txt"), join(raiz, "enlace.txt"));
    const info = lstatDentro(raiz, "enlace.txt");
    assert.equal(info.esEnlace, true);
    assert.equal(info.esArchivo, false);
    assert.notEqual(info.tamano, Buffer.byteLength("ESTO-ESTA-FUERA-DE-LA-RAIZ"), "el tamaño es el del enlace, no el de fuera");

    // Y abrirlo es un 400 del contrato: no se sigue.
    assert.throws(() => abrirDentro(raiz, "enlace.txt"), /enlace simbólico/);
    assert.equal(lstatDentro(raiz, "no-existe.txt"), null);
  });
});

test("un enlace en un tramo de en medio no se sigue, ni para abrir ni para mirar", async () => {
  await conRaiz(async ({ raiz, fuera }) => {
    symlinkSync(fuera, join(raiz, "carpeta-enlazada"));
    assert.throws(() => abrirCarpetaDentro(raiz, "carpeta-enlazada"), /enlace simbólico/);
    assert.throws(() => abrirCarpetaDentro(raiz, "carpeta-enlazada/secreto.txt"), /enlace simbólico/);
    assert.throws(() => lstatDentro(raiz, "carpeta-enlazada/secreto.txt"), /enlace simbólico/);
    assert.equal(rutaEnDisco(raiz, "carpeta-enlazada/secreto.txt"), null, "tampoco se resuelve el nombre por ahí");
  });
});

test("dos formas del mismo nombre en una carpeta: la pedida tal cual gana, y la otra es siempre la misma", async () => {
  // «ạ́» se puede escribir de dos maneras (el punto debajo y el acento en distinto orden, que la forma canónica reordena)
  // y las dos tienen la misma forma NFC. En Linux son dos archivos distintos. Se crean en el orden que NO es el de la
  // respuesta, para que la prueba no pase por casualidad con el orden en que el disco devuelve las entradas.
  await conRaiz(async ({ raiz }) => {
    const conAcentoPrimero = "a\u0301\u0323.txt";
    const conPuntoPrimero = "a\u0323\u0301.txt";
    const enNfc = conPuntoPrimero.normalize("NFC");
    assert.equal(conAcentoPrimero.normalize("NFC"), enNfc, "las dos formas son el mismo nombre en NFC");

    escribir(raiz, conPuntoPrimero, "el del punto primero");
    escribir(raiz, conAcentoPrimero, "el del acento primero");

    // Lo pedido con sus mismos bytes se encuentra tal cual (las dos).
    assert.equal(rutaEnDisco(raiz, conPuntoPrimero).relativa, conPuntoPrimero);
    assert.equal(rutaEnDisco(raiz, conAcentoPrimero).relativa, conAcentoPrimero);

    // Y pedido en NFC (que no es ninguno de los dos) se queda siempre con el primero por orden, no con el que salga del
    // disco en cada llamada.
    const primera = rutaEnDisco(raiz, enNfc).relativa;
    assert.equal(primera, conAcentoPrimero, "entre dos formas, la primera por orden");
    for (let i = 0; i < 20; i++) assert.equal(rutaEnDisco(raiz, enNfc).relativa, primera, "y siempre la misma");
  });
});

test("abrir una carpeta tramo a tramo se cierra al terminar y no deja descriptores abiertos", async () => {
  await conRaiz(async ({ raiz }) => {
    escribir(raiz, "a/b/c/dentro.txt", "lo de dentro");
    // Si se abriera mal (o no se cerrara), esto acabaría en un `EMFILE` al de mil veces.
    for (let i = 0; i < 1000; i++) {
      const abierta = abrirCarpetaDentro(raiz, "a/b/c");
      try {
        assert.equal(abierta.entradas().length, 1);
      } finally {
        closeSync(abierta.fd);
      }
    }
    const abierta = abrirDentro(raiz, "a/b/c/dentro.txt");
    closeSync(abierta.fd);
  });
});
