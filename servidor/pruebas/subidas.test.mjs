// Las subidas de verdad: un archivo grande en flujo, y otro por trozos que se corta y se reanuda.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { conServidor } from "./apoyo.mjs";

const sha256 = (datos) => createHash("sha256").update(datos).digest("hex");

test("una subida grande en flujo llega entera y con su mismo sha256", async () => {
  await conServidor(
    async ({ pedir, indice }) => {
      const contenido = randomBytes(5 * 1024 * 1024); // 5 MB
      const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=grande.bin", cuerpo: contenido });
      assert.equal(subida.estado, 200);
      assert.equal(subida.datos.tamano, contenido.length);

      // Se comprueba por dentro: el archivo en disco y su hash en el índice.
      const { readFileSync } = await import("node:fs");
      const enDisco = readFileSync(`${indice.raiz}/grande.bin`);
      assert.equal(enDisco.length, contenido.length);
      assert.equal(sha256(enDisco), sha256(contenido));

      await indice.escanear();
      assert.equal(indice.porId(subida.datos.id).sha256, sha256(contenido));
      assert.equal(indice.porId(subida.datos.id).tamano, contenido.length);
    },
    { config: { maxSubida: 16 * 1024 * 1024 } },
  );
});

test("una subida por trozos se corta a la mitad, se reanuda donde estaba y queda idéntica", async () => {
  await conServidor(
    async ({ pedir, indice }) => {
      const contenido = randomBytes(3 * 1024 * 1024); // 3 MB, en tres trozos de 1 MB
      const tamano = 1024 * 1024;
      await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Grandes" } });

      const sesion = await pedir({ metodo: "POST", ruta: "/subidas", cuerpo: { carpeta: "Grandes", nombre: "partes.bin", bytes: contenido.length } });
      assert.equal(sesion.estado, 200);
      const id = sesion.datos.id;

      // Trozo 1.
      const uno = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=0`, cuerpo: contenido.subarray(0, tamano) });
      assert.equal(uno.datos.recibidos, tamano);

      // «Se corta»: se vuelve a mandar el trozo 1 desde el mismo sitio (lo que haría un reintento) y sigue.
      const reintento = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=0`, cuerpo: contenido.subarray(0, tamano) });
      assert.equal(reintento.estado, 200);
      assert.equal(reintento.datos.recibidos, tamano, "reescribir el mismo trozo no lo alarga");

      // Trozo 2 y 3.
      const dos = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=${tamano}`, cuerpo: contenido.subarray(tamano, 2 * tamano) });
      assert.equal(dos.datos.recibidos, 2 * tamano);
      const tres = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=${2 * tamano}`, cuerpo: contenido.subarray(2 * tamano) });
      assert.equal(tres.datos.completo, true);

      const cerrada = await pedir({ metodo: "POST", ruta: `/subidas/${id}/cerrar` });
      assert.equal(cerrada.estado, 200);
      assert.equal(cerrada.datos.tamano, contenido.length);

      const { readFileSync } = await import("node:fs");
      const enDisco = readFileSync(`${indice.raiz}/Grandes/partes.bin`);
      assert.equal(enDisco.length, contenido.length);
      assert.equal(sha256(enDisco), sha256(contenido), "los bytes son los mismos, en el mismo orden");

      await indice.escanear();
      assert.equal(indice.porId(cerrada.datos.id).sha256, sha256(contenido));
    },
    { config: { maxSubida: 16 * 1024 * 1024, maxTrozo: 2 * 1024 * 1024 } },
  );
});

test("un trozo que pasa del límite se rechaza, y no se puede cerrar una subida a la que le faltan bytes", async () => {
  await conServidor(
    async ({ pedir }) => {
      await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Limites" } });
      const sesion = await pedir({ metodo: "POST", ruta: "/subidas", cuerpo: { carpeta: "Limites", nombre: "x.bin", bytes: 4096 } });
      const id = sesion.datos.id;

      const grande = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=0`, cuerpo: randomBytes(2048) });
      assert.equal(grande.estado, 413, "el trozo pasa del límite por trozo");

      const poco = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=0`, cuerpo: Buffer.alloc(1000) });
      assert.equal(poco.estado, 200);
      const cerrada = await pedir({ metodo: "POST", ruta: `/subidas/${id}/cerrar` });
      assert.equal(cerrada.estado, 409, "faltan bytes: no se cierra");
      assert.match(cerrada.datos.error.mensaje, /Faltan bytes/);

      const cancelada = await pedir({ metodo: "DELETE", ruta: `/subidas/${id}` });
      assert.equal(cancelada.estado, 200);
      assert.equal((await pedir({ metodo: "POST", ruta: `/subidas/${id}/cerrar` })).estado, 404);
    },
    { config: { maxTrozo: 1024 } },
  );
});

test("una subida que anuncia más bytes de los que caben se dice al prepararla", async () => {
  await conServidor(
    async ({ pedir }) => {
      const demasiado = await pedir({ metodo: "POST", ruta: "/subidas", cuerpo: { nombre: "enorme.bin", bytes: 100 * 1024 * 1024 } });
      assert.equal(demasiado.estado, 422);
      assert.match(demasiado.datos.error.mensaje, /límite/);

      const negativo = await pedir({ metodo: "POST", ruta: "/subidas", cuerpo: { nombre: "raro.bin", bytes: -5 } });
      assert.equal(negativo.estado, 400);
    },
    { config: { maxSubida: 8 * 1024 * 1024 } },
  );
});

test("un cuerpo mucho más grande que el límite recibe su 413, no una conexión cortada", async () => {
  // El 413 cortaba la conexión (`req.destroy`) cuando el cuerpo pasaba de `2 · límite + 8 MB`. Con un límite de 3 MB
  // eso eran 14 MB: un cuerpo de 30 MB se quedaba sin respuesta y el cliente veía «fetch failed». Y con los 10 GB por
  // defecto, el margen de cortesía eran ~28 GB que alguien sin firma podía meter por el socket.
  const maximo = 3 * 1024 * 1024;
  await conServidor(
    async ({ pedir, base }) => {
      const cuerpo = Buffer.alloc(30 * 1024 * 1024, 0x61);
      const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=enorme.bin", cuerpo });
      assert.equal(subida.estado, 413, "a 30 MB de un límite de 3 MB también se contesta");
      assert.equal(subida.datos.error.codigo, "demasiado_grande");

      // Y el servidor sigue entero: ni se ha quedado a medias ni se ha caído.
      assert.equal((await fetch(`${base}/salud`)).status, 200);
    },
    { config: { maxSubida: maximo } },
  );
});
