// Lo que se hace con los archivos: crear, mover, copiar, tirar y recuperar, y el grupo que se hereda.
//
// La prueba del grupo es de verdad: se busca un grupo del usuario distinto del principal, se le pone a una carpeta (sin
// setgid, para que no lo haga el sistema por su cuenta) y se comprueba que lo que se crea dentro acaba con ese grupo.
// Es el fallo que se colaba con `copyFileSync` en el sistema anterior.

import assert from "node:assert/strict";
import { chmodSync, chownSync, closeSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { abrirIndice } from "../src/indice/indice.mjs";
import { crearOperaciones, MODO_ARCHIVO, MODO_CARPETA, nombreLibre } from "../src/operaciones.mjs";
import { abrirCarpetaDentro } from "../src/rutas.mjs";
import { borrarCarpeta, carpetaTemporal, escribir } from "./apoyo.mjs";

async function conOperaciones(cuerpo) {
  const carpeta = carpetaTemporal();
  const raiz = join(carpeta, "archivos");
  const indice = abrirIndice({ rutaBd: join(carpeta, "indice", "index.sqlite"), raiz, papeleraDias: 30, esperaHashS: 60 });
  const operaciones = crearOperaciones({ indice });
  try {
    await cuerpo({ indice, operaciones, raiz, carpeta });
  } finally {
    indice.cerrar();
    borrarCarpeta(carpeta);
  }
}

const gid = (ruta) => Number(statSync(ruta, { bigint: true }).gid);
const modo = (ruta) => statSync(ruta).mode & 0o7777;

test("lo que se crea hereda el grupo de su carpeta, no el del proceso", async (t) => {
  const principal = process.getgid();
  const otro = process.getgroups().find((g) => g !== principal);
  if (otro === undefined) {
    t.skip("hace falta un grupo más que el principal para probar esto");
    return;
  }

  await conOperaciones(async ({ indice, operaciones, raiz }) => {
    // Una carpeta compartida con otro grupo y sin setgid: así lo que se cree dentro solo hereda el grupo si el
    // servidor se lo pone, que es lo que hay que probar.
    const compartida = join(raiz, "Compartida");
    mkdirSync(compartida, { recursive: true });
    chownSync(compartida, -1, otro);
    chmodSync(compartida, 0o770);
    assert.equal(gid(compartida), otro);

    // 1. Un archivo que se copia (lo que hacía `copyFileSync` y se dejaba el grupo del proceso).
    escribir(raiz, "original.txt", "el contenido");
    const copia = operaciones.copiar("original.txt", { carpeta: "Compartida", nombre: "copia.txt" });
    assert.equal(copia.ruta, "Compartida/copia.txt");
    assert.equal(gid(join(raiz, copia.ruta)), otro, "el archivo copiado tiene que ser del grupo de su carpeta");
    assert.equal(modo(join(raiz, copia.ruta)), MODO_ARCHIVO);

    // 2. Un archivo que se sube: llega en un temporal del servidor y `guardar` lo pone en su sitio.
    const temporal = join(indice.carpetaSubidas, "subiendo-de-prueba");
    mkdirSync(indice.carpetaSubidas, { recursive: true });
    writeFileSync(temporal, "recién subido");
    const subido = operaciones.guardar("Compartida", "subido.txt", temporal);
    assert.equal(gid(join(raiz, subido.ruta)), otro);
    assert.match(subido.id, /^f_/);
    assert.equal(existsSync(temporal), false, "el temporal no se queda por ahí");

    // 3. Una carpeta nueva: con setgid, para que lo que se cree dentro sea del mismo grupo sin depender del proceso.
    operaciones.crearCarpeta("Compartida", "Nueva");
    assert.equal(gid(join(raiz, "Compartida/Nueva")), otro);
    assert.equal(modo(join(raiz, "Compartida/Nueva")), MODO_CARPETA);
    assert.ok((modo(join(raiz, "Compartida/Nueva")) & 0o2000) !== 0, "la carpeta nueva tiene setgid");
  });
});

test("mover y renombrar conserva el ID; copiar da uno nuevo", async () => {
  await conOperaciones(async ({ indice, operaciones, raiz }) => {
    escribir(raiz, "Universidad/tema1.pdf", "tema uno");
    await indice.escanear();
    const id = indice.porRuta("Universidad/tema1.pdf").id;

    operaciones.mover("Universidad/tema1.pdf", { nombre: "tema-uno.pdf" });
    assert.equal(indice.porRuta("Universidad/tema-uno.pdf").id, id, "renombrar no cambia el ID, y se ve en el acto");

    operaciones.mover("Universidad/tema-uno.pdf", { carpeta: "" });
    assert.equal(indice.porRuta("tema-uno.pdf").id, id);
    assert.equal(existsSync(join(raiz, "Universidad/tema-uno.pdf")), false);

    const copia = operaciones.copiar("tema-uno.pdf", { carpeta: "Universidad" });
    assert.notEqual(copia.id, id, "una copia es otro documento");
    assert.equal(indice.porRuta("Universidad/tema-uno.pdf").id, copia.id);
    assert.equal(readFileSync(join(raiz, copia.ruta), "utf8"), "tema uno");
  });
});

test("mover una carpeta reubica todo lo que lleva dentro", async () => {
  await conOperaciones(async ({ indice, operaciones, raiz }) => {
    escribir(raiz, "Curso/a.txt", "a");
    escribir(raiz, "Curso/sub/b.txt", "b");
    await indice.escanear();
    const idA = indice.porRuta("Curso/a.txt").id;
    const idB = indice.porRuta("Curso/sub/b.txt").id;

    operaciones.mover("Curso", { carpeta: "", nombre: "Curso-2026" });
    assert.equal(indice.porRuta("Curso-2026/a.txt").id, idA);
    assert.equal(indice.porRuta("Curso-2026/sub/b.txt").id, idB);
  });
});

test("no se pisa nada: un nombre ocupado no se sobrescribe", async () => {
  await conOperaciones(async ({ indice, operaciones, raiz }) => {
    escribir(raiz, "informe.pdf", "el mío");
    escribir(raiz, "otro/informe.pdf", "el de otro");
    await indice.escanear();

    assert.throws(() => operaciones.mover("informe.pdf", { carpeta: "otro" }), /Ya hay algo que se llama/);
    assert.throws(() => operaciones.crearCarpeta("", "otro"), /Ya hay algo/);

    const destino = operaciones.prepararDestino("otro", "informe.pdf");
    assert.equal(destino.nombre, "informe (1).pdf", "subir con un nombre que ya está pone «(1)», no pisa");

    // `nombreLibre` pregunta a la carpeta abierta (por su descriptor), no a una ruta.
    const carpeta = abrirCarpetaDentro(raiz, "otro");
    try {
      assert.equal(nombreLibre(carpeta, "informe.pdf"), "informe (1).pdf");
      assert.equal(nombreLibre(carpeta, "otra-cosa.pdf"), "otra-cosa.pdf");
    } finally {
      closeSync(carpeta.fd);
    }
    assert.equal(readFileSync(join(raiz, "otro", "informe.pdf"), "utf8"), "el de otro", "lo que había no se toca");
  });
});

test("la papelera guarda, la lista dice dónde estaba y la recuperación lo devuelve con su ID", async () => {
  await conOperaciones(async ({ indice, operaciones, raiz }) => {
    escribir(raiz, "Universidad/Matricula/tasa.pdf", "la tasa");
    await indice.escanear();
    const id = indice.porRuta("Universidad/Matricula/tasa.pdf").id;

    const tirado = operaciones.aLaPapelera({ id });
    assert.equal(tirado.id, id);
    assert.equal(tirado.ruta, "Universidad/Matricula/tasa.pdf");
    assert.equal(existsSync(join(raiz, "Universidad/Matricula/tasa.pdf")), false, "ya no está en su sitio");

    const lista = operaciones.listaPapelera();
    assert.equal(lista.total, 1);
    assert.equal(lista.elementos[0].ruta, "Universidad/Matricula/tasa.pdf");
    assert.equal(lista.elementos[0].tipo, "archivo");
    assert.ok(Date.parse(lista.elementos[0].caduca) > Date.now(), "dice cuándo se purga");

    const vuelto = operaciones.recuperar({ id });
    assert.equal(vuelto.ruta, "Universidad/Matricula/tasa.pdf");
    assert.equal(indice.porId(id).ruta, "Universidad/Matricula/tasa.pdf");
    assert.equal(indice.porId(id).borrado, null);
    assert.equal(readFileSync(join(raiz, "Universidad/Matricula/tasa.pdf"), "utf8"), "la tasa");
    assert.equal(operaciones.listaPapelera().total, 0);
  });
});

test("la papelera devuelve al lado si su sitio está ocupado, y rehace las carpetas que falten", async () => {
  await conOperaciones(async ({ indice, operaciones, raiz }) => {
    escribir(raiz, "carpeta/viejo.txt", "el viejo");
    await indice.escanear();
    const id = indice.porRuta("carpeta/viejo.txt").id;
    operaciones.aLaPapelera({ id });

    // 1. Mientras estaba en la papelera, su carpeta desapareció del todo: al recuperarlo se vuelve a crear.
    rmSync(join(raiz, "carpeta"), { recursive: true });
    assert.equal(existsSync(join(raiz, "carpeta")), false);
    const primeraVuelta = operaciones.recuperar({ id });
    assert.equal(primeraVuelta.ruta, "carpeta/viejo.txt");
    assert.equal(readFileSync(join(raiz, "carpeta/viejo.txt"), "utf8"), "el viejo");

    // 2. Y si su sitio está ocupado por otro archivo con el mismo nombre, se pone al lado y no se pisa nada.
    operaciones.aLaPapelera({ id });
    escribir(raiz, "carpeta/viejo.txt", "lo nuevo");
    const segundaVuelta = operaciones.recuperar({ id });
    assert.equal(segundaVuelta.ruta, "carpeta/viejo (1).txt");
    assert.equal(readFileSync(join(raiz, "carpeta/viejo (1).txt"), "utf8"), "el viejo");
    assert.equal(readFileSync(join(raiz, "carpeta/viejo.txt"), "utf8"), "lo nuevo", "lo que había no se toca");
    assert.equal(indice.porId(id).ruta, "carpeta/viejo (1).txt");
  });
});

test("una carpeta entera se tira y se recupera, con los IDs de lo que llevaba", async () => {
  await conOperaciones(async ({ indice, operaciones, raiz }) => {
    escribir(raiz, "Proyecto/nota.md", "una nota");
    escribir(raiz, "Proyecto/sub/dato.csv", "1,2,3");
    await indice.escanear();
    const idNota = indice.porRuta("Proyecto/nota.md").id;
    const idDato = indice.porRuta("Proyecto/sub/dato.csv").id;

    const tirada = operaciones.aLaPapelera({ ruta: "Proyecto" });
    assert.equal(tirada.tipo, "carpeta");
    assert.equal(existsSync(join(raiz, "Proyecto")), false);
    assert.equal(indice.porId(idNota).borrado !== null, true, "lo de dentro también queda borrado");
    assert.equal(indice.porId(idDato).borrado !== null, true);

    const vuelta = operaciones.recuperar({ id: tirada.id });
    assert.equal(vuelta.ruta, "Proyecto");
    assert.equal(indice.porId(idNota).ruta, "Proyecto/nota.md");
    assert.equal(indice.porId(idNota).borrado, null);
    assert.equal(indice.porId(idDato).ruta, "Proyecto/sub/dato.csv");
    assert.equal(readFileSync(join(raiz, "Proyecto/sub/dato.csv"), "utf8"), "1,2,3");
  });
});

test("tirar a la papelera algo cuya carpeta es hoy un enlace no mueve el archivo de fuera", async () => {
  // `aLaPapelera` armaba la ruta con `join(raiz, rel)`, sin pasar por `absolutaDe`: si una fila del índice apunta
  // debajo de una carpeta que hoy es un enlace simbólico (la dejó la adopción, o el escaneo la vio antes de que alguien
  // la cambiara), tirarla movía a la papelera un archivo de fuera de la raíz. Es el mismo defecto que tenía
  // `crearPadres`, y era una escritura fuera de la raíz, y destructiva.
  await conOperaciones(async ({ indice, operaciones, raiz, carpeta }) => {
    const fuera = join(carpeta, "de-fuera");
    mkdirSync(fuera, { recursive: true });
    const victima = join(fuera, "otro.txt");
    writeFileSync(victima, "no es de la carpeta de archivos");
    // La fila, como la dejaría un escaneo de antes: viva, con su ID, apuntando debajo de «fuga».
    indice.bd
      .prepare("INSERT INTO archivos (id, ruta, inodo, tamano, mtime_ns, sha256, creado, visto, borrado, borrado_ruta) VALUES (?, ?, NULL, 5, NULL, NULL, ?, ?, NULL, NULL)")
      .run("f_fugafuga", "fuga/otro.txt", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
    // Y ahora «fuga» es un enlace a una carpeta de fuera.
    symlinkSync(fuera, join(raiz, "fuga"));

    assert.throws(() => operaciones.aLaPapelera({ id: "f_fugafuga" }), /enlace simbólico/);
    assert.equal(existsSync(victima), true, "el archivo de fuera sigue donde estaba");
    assert.equal(readFileSync(victima, "utf8"), "no es de la carpeta de archivos");
    assert.equal(existsSync(join(raiz, ".atenea", "papelera", "f_fugafuga")), false, "no se ha movido nada a la papelera");
    assert.equal(indice.porId("f_fugafuga").borrado, null, "la fila no se ha dado de baja");
    assert.equal(operaciones.listaPapelera().total, 0);
  });
});

test("tirar algo que no está y recuperar algo que no está en la papelera dicen que no", async () => {
  await conOperaciones(async ({ operaciones }) => {
    assert.throws(() => operaciones.aLaPapelera({ ruta: "no-existe.txt" }), /No existe/);
    assert.throws(() => operaciones.recuperar({ id: "f_00000000" }), /no hay nada en la papelera/i);
  });
});
