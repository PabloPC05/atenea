// La carrera entre comprobar y abrir: el archivo se cambia por un enlace simbólico, sin parar, mientras se pide.
//
// Antes se comprobaba la ruta (`lstat` + `realpath`) y se abría después, en otra llamada, y entre las dos cabía un
// enlace: con un proceso que alterna el archivo de dentro y un enlace a uno de fuera, se servía el de fuera —
// **también por la ruta pública, sin sesión y sin firma**. Medido con este mismo ataque antes del arreglo: 11 de 300
// en `/descargar`, 82 de 300 en `/leer` y 39 de 300 en `/compartido/<token>`.
//
// Ahora se abre con `O_NOFOLLOW` y lo que se sirve es el descriptor comprobado, así que no puede pasar ni una.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { cabecerasAnonimas, conServidor, escribir } from "./apoyo.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));

/** Lo que hay fuera de la raíz y no puede salir de ninguna manera. */
const SECRETO = "ESTO-ESTA-FUERA-DE-LA-RAIZ";
/** Lo que hay dentro, con una palabra que también está en el secreto («raiz»), para que la búsqueda lo note. */
const DE_DENTRO = "esto esta dentro de la raiz, y no es lo de fuera";

/** Arranca el atacante sobre un nombre de la raíz y devuelve cómo pararlo. */
async function atacar(raiz) {
  const objetivo = join(raiz, "carrera.txt");
  const plantillas = [join(raiz, ".plantilla-enlace"), join(raiz, ".plantilla-dentro")];
  const proceso = spawn(process.execPath, [join(AQUI, "atacante.mjs"), objetivo, ...plantillas], { stdio: "ignore" });
  // Un momento para que empiece a alternar antes de la primera petición.
  await new Promise((listo) => setTimeout(listo, 250));
  return () => proceso.kill("SIGKILL");
}

/**
 * Insiste muchas veces con la misma petición. Falla en la primera respuesta que traiga el secreto y devuelve lo que
 * salió bien (para mirar que sea lo de dentro) con el recuento de estados. Una petición que se corta (el servidor cierra
 * la conexión a medias) se cuenta como «cortada»: tampoco vale.
 */
async function insistir(hacer, cuantas) {
  const buenas = [];
  const estados = new Map();
  for (let i = 0; i < cuantas; i++) {
    let respuesta;
    try {
      respuesta = await hacer();
    } catch (error) {
      estados.set("cortada", (estados.get("cortada") ?? 0) + 1);
      continue;
    }
    estados.set(respuesta.estado, (estados.get(respuesta.estado) ?? 0) + 1);
    if (respuesta.texto.includes(SECRETO)) {
      assert.fail(`se ha servido el archivo de fuera (${respuesta.estado}): ${respuesta.texto.slice(0, 160)}`);
    }
    if (respuesta.estado === 200) buenas.push(respuesta);
  }
  return { buenas, estados: [...estados].map(([estado, n]) => `${n}×${estado}`).join(" ") };
}

test("la carrera entre comprobar y abrir no deja servir nada de fuera, tampoco por la ruta pública", async () => {
  await conServidor(async ({ base, pedir, config, indice }) => {
    // El archivo de fuera, al lado de la raíz (fuera de ella).
    const fuera = join(dirname(config.raiz), "secreto.txt");
    writeFileSync(fuera, SECRETO);
    // El de dentro y las dos plantillas con las que el atacante alterna: un archivo igual y un enlace al de fuera.
    escribir(config.raiz, "carrera.txt", DE_DENTRO);
    escribir(config.raiz, ".plantilla-dentro", DE_DENTRO);
    symlinkSync(fuera, join(config.raiz, ".plantilla-enlace"));

    await indice.escanear();
    const fila = indice.porRuta("carrera.txt");
    assert.ok(fila, "el documento de dentro tiene que existir para que la prueba tenga sentido");
    const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id: fila.id, usos: 1000, caduca: 3600 } });
    assert.equal(enlace.estado, 200);
    const token = enlace.datos.token;

    // Si algo se rompe dentro, el servidor lo apunta: la prueba mira que no haya nada.
    const trazas = [];
    const errorOriginal = console.error;
    console.error = (...cosas) => {
      trazas.push(cosas.map(String).join(" "));
      errorOriginal(...cosas);
    };
    const parar = await atacar(config.raiz);
    try {
      const cuantas = 250;

      const descarga = await insistir(() => pedir({ ruta: "/descargar?ruta=carrera.txt" }), cuantas);
      for (const { texto } of descarga.buenas) assert.equal(texto, DE_DENTRO, "lo que se descarga es el de dentro");
      assert.ok(descarga.buenas.length > 0, "alguna descarga tiene que salir bien, o no se está probando nada");

      const lectura = await insistir(() => pedir({ ruta: "/leer?ruta=carrera.txt" }), cuantas);
      for (const { texto } of lectura.buenas) assert.match(texto, /dentro de la raiz/, "lo que se lee es el de dentro");

      // La que importa: la ruta pública, con la firma de lo anónimo. Cualquiera con el enlace.
      const publica = await insistir(async () => {
        const ruta = `/compartido/${token}`;
        const respuesta = await fetch(`${base}${ruta}`, { headers: cabecerasAnonimas({ clave: config.claveFirma, ruta }) });
        return { estado: respuesta.status, texto: await respuesta.text() };
      }, cuantas);
      for (const { texto } of publica.buenas) assert.equal(texto, DE_DENTRO, "el enlace sirve el de dentro");

      // El HEAD no gasta el uso, pero tampoco puede decir «aquí hay documento» (ni su tamaño) cuando hay un enlace.
      const cabeceras = await insistir(async () => {
        const ruta = `/compartido/${token}`;
        const respuesta = await fetch(`${base}${ruta}`, {
          method: "HEAD",
          headers: cabecerasAnonimas({ clave: config.claveFirma, metodo: "HEAD", ruta }),
        });
        return { estado: respuesta.status, texto: "", tamano: respuesta.headers.get("content-length") };
      }, 60);
      for (const { tamano } of cabeceras.buenas) {
        assert.equal(tamano, String(Buffer.byteLength(DE_DENTRO)), "el HEAD dice el tamaño del de dentro");
      }

      // La búsqueda, que también abre documentos por su texto: sale el de dentro o no sale nada, pero nunca el de fuera.
      const busqueda = await insistir(() => pedir({ ruta: "/buscar?q=raiz" }), cuantas);
      assert.ok(busqueda.buenas.length > 0, "la búsqueda contesta");

      // Y nada de esto puede dejar un 500 con su traza en el registro (N.4), ni cortar la conexión a medias.
      assert.deepEqual(trazas, [], `el registro tiene que quedar limpio: ${trazas.slice(0, 3).join(" · ")}`);
      for (const { estados } of [descarga, lectura, publica, busqueda, cabeceras]) {
        assert.ok(!estados.includes("×500"), `ninguna petición puede dar un 500 (${estados})`);
        assert.ok(!estados.includes("cortada"), `ninguna petición puede cortarse a medias (${estados})`);
      }
    } finally {
      parar();
      console.error = errorOriginal;
    }
  });
});

test("un archivo que se va entre comprobar y usar es un 404 del contrato, no un 500, también por la ruta pública", async () => {
  await conServidor(async ({ base, pedir, config, indice }) => {
    escribir(config.raiz, "efimero.txt", "estaba aquí");
    await indice.escanear();
    const fila = indice.porRuta("efimero.txt");
    const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id: fila.id, usos: 5, caduca: 3600 } });

    // Se lo llevan, y el índice todavía no lo sabe (como cuando alguien lo mueve por fuera sin escanear).
    rmSync(join(config.raiz, "efimero.txt"));

    const leido = await pedir({ ruta: `/leer?id=${fila.id}` });
    assert.equal(leido.estado, 404);
    assert.equal(leido.datos.error.codigo, "no_encontrado");

    const descargado = await pedir({ ruta: `/descargar?id=${fila.id}` });
    assert.equal(descargado.estado, 404);

    const rutaPublica = `/compartido/${enlace.datos.token}`;
    const publico = await pedir({ ruta: rutaPublica, sujeto: "anonimo", permisos: "" });
    assert.equal(publico.estado, 404);
    assert.equal(publico.datos.error.codigo, "no_encontrado", "la ruta pública dice lo mismo, sin traza");

    const cabecera = await pedir({ metodo: "HEAD", ruta: rutaPublica, sujeto: "anonimo", permisos: "" });
    assert.equal(cabecera.estado, 404);

    // Y el uso del enlace no se ha gastado con lo que no se sirvió: sigue valiendo.
    const enlaces = await pedir({ ruta: "/compartir" });
    assert.equal(enlaces.datos.elementos[0].usos_hechos, 0);
  });
});
