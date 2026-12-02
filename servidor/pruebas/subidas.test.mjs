// Las subidas de verdad: un archivo grande en flujo, y otro por trozos que se corta y se reanuda.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { borrarCarpeta, carpetaTemporal, conServidor, docxConTexto } from "./apoyo.mjs";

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

test("un enlace plantado en la parte a medias no escribe fuera, y cerrar no deja basura en la raíz", async () => {
  // §2.1 de la comprobación 3, tal cual: se borra `.atenea/subidas/<id>.parte` y se pone en su sitio un enlace al
  // archivo de fuera; `añadirTrozo` abría la parte con `"r+"`, que sigue el último tramo, así que el `PUT` del trozo
  // escribía *fuera* de la raíz por el descriptor del servidor (200, «hecho»), y el `cerrar` de esa misma subida
  // dejaba el enlace enlazado en la raíz con el nombre del documento. Ahora: 400 en los dos y nada de fuera cambia.
  const fuera = carpetaTemporal("atenea-fuera-");
  try {
    const objetivo = join(fuera, "objetivo.bin");
    const contenidoDeFuera = "lo de fuera: no se toca ni se lee";
    writeFileSync(objetivo, contenidoDeFuera);
    const antes = statSync(objetivo);

    await conServidor(async ({ pedir, indice }) => {
      const subidas = join(indice.raiz, ".atenea", "subidas");

      // 1. La subida de la comprobación: 100 bytes en un solo trozo.
      const sesion = await pedir({ metodo: "POST", ruta: "/subidas", cuerpo: { nombre: "entra.txt", bytes: 100 } });
      assert.equal(sesion.estado, 200);
      const id = sesion.datos.id;
      const parte = join(subidas, `${id}.parte`);
      unlinkSync(parte);
      symlinkSync(objetivo, parte);

      const trozo = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=0`, cuerpo: Buffer.alloc(100, 0x58) });
      assert.equal(trozo.estado, 400, "la parte a medias es un enlace simbólico: no se escribe por él");
      assert.match(trozo.datos.error.mensaje, /enlace simbólico/);
      assert.equal(readFileSync(objetivo, "utf8"), contenidoDeFuera, "el archivo de fuera no ha cambiado");
      assert.equal(statSync(objetivo).size, antes.size);
      assert.equal(statSync(objetivo).mtimeMs, antes.mtimeMs);
      assert.ok(lstatSync(parte).isSymbolicLink(), "el enlace sigue siendo un enlace: no se ha seguido");

      // 2. La otra mitad: la parte se cambia por un enlace *después* de haber recibido bytes, y se cierra. El `cerrar`
      //    contesta 400 (bien) pero antes enlazaba el enlace en la raíz con el nombre del documento.
      const otra = await pedir({ metodo: "POST", ruta: "/subidas", cuerpo: { nombre: "entra.txt" } });
      const idOtra = otra.datos.id;
      const parteOtra = join(subidas, `${idOtra}.parte`);
      assert.equal((await pedir({ metodo: "PUT", ruta: `/subidas/${idOtra}/trozos?desde=0`, cuerpo: Buffer.alloc(100, 0x58) })).estado, 200);
      unlinkSync(parteOtra);
      symlinkSync(objetivo, parteOtra);

      const cerrada = await pedir({ metodo: "POST", ruta: `/subidas/${idOtra}/cerrar` });
      assert.equal(cerrada.estado, 400, "no se pone en su sitio lo que es un enlace");
      assert.match(cerrada.datos.error.mensaje, /enlace simbólico/);
      assert.deepEqual(readdirSync(indice.raiz).filter((nombre) => nombre !== ".atenea"), [], "la raíz no se queda con basura");
      assert.equal(readFileSync(objetivo, "utf8"), contenidoDeFuera);
    });
  } finally {
    borrarCarpeta(fuera);
  }
});

test("las carpetas privadas del servicio son 0700, también las que ya estaban", async () => {
  // La carpeta de los metadatos y sus tres de dentro se creaban con el modo por defecto (0777 menos el `umask`, o sea
  // 0755 o 0770 con el del módulo): un miembro del grupo compartido, o un sincronizador que corriera con otro usuario,
  // podía escribir en `.atenea/subidas` y plantar el enlace de §2.1. Es del servicio y de nadie más.
  await conServidor(
    async ({ pedir, indice }) => {
      // Las tres carpetas de los metadatos, usadas de verdad: papelera, subidas y las copias para leer documentos.
      await pedir({ metodo: "POST", ruta: "/subir?nombre=uno.txt", cuerpo: Buffer.from("hola") });
      await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { ruta: "uno.txt" } });
      await pedir({ metodo: "POST", ruta: "/subidas", cuerpo: { nombre: "a-medias.bin" } });
      await pedir({ metodo: "POST", ruta: "/subir?nombre=memoria.docx", cuerpo: docxConTexto("La memoria") });
      assert.equal((await pedir({ ruta: "/leer?ruta=memoria.docx" })).estado, 200);

      for (const rel of [".atenea", ".atenea/subidas", ".atenea/papelera", ".atenea/lectura"]) {
        const modo = statSync(join(indice.raiz, rel)).mode & 0o7777;
        assert.equal(modo, 0o700, `${rel} es del servicio: 0700, no ${modo.toString(8)}`);
      }
    },
    {
      preparar: ({ indice }) => {
        // Como en una instalación que ya estaba: `.atenea` creada a mano y con los permisos de antes.
        mkdirSync(join(indice.raiz, ".atenea"), { mode: 0o755 });
      },
    },
  );
});
