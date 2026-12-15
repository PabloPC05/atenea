// El índice: IDs fijos, renombrados, movimientos, borrado suave y papelera.
//
// Cada prueba trabaja en su propia carpeta temporal, así que se pueden pasar todas a la vez.

import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { abrirIndice } from "../src/indice/indice.mjs";
import { borrarCarpeta, carpetaTemporal, escribir, idsPorRuta } from "./apoyo.mjs";

/** Monta un índice sobre una carpeta temporal y lo cierra al terminar, pase lo que pase. */
async function conIndice(cuerpo, { esperaHashS = 0, papeleraDias = 30 } = {}) {
  const carpeta = carpetaTemporal();
  const raiz = join(carpeta, "archivos");
  const indice = abrirIndice({
    rutaBd: join(carpeta, "indice", "index.sqlite"),
    raiz,
    papeleraDias,
    esperaHashS,
  });
  try {
    await cuerpo({ indice, raiz, carpeta });
  } finally {
    indice.cerrar();
    borrarCarpeta(carpeta);
  }
}

test("el escaneo da un ID a cada archivo y no lo cambia al repetirlo", async () => {
  await conIndice(async ({ indice, raiz }) => {
    escribir(raiz, "Universidad/Matricula/tasa.pdf", "la tasa");
    escribir(raiz, "notas.txt", "unas notas");

    const primero = await indice.escanear();
    assert.equal(primero.nuevos, 2);
    assert.equal(primero.total, 2);

    const antes = idsPorRuta(indice);
    assert.equal(antes.size, 2);
    for (const id of antes.values()) assert.match(id, /^f_[0-9a-hjkmnp-tv-z]{8}$/);

    const segundo = await indice.escanear();
    assert.equal(segundo.nuevos, 0);
    assert.deepEqual(idsPorRuta(indice), antes, "un escaneo sin cambios no puede tocar ningún ID");
  });
});

test("renombrar un archivo conserva el ID", async () => {
  await conIndice(async ({ indice, raiz }) => {
    const viejo = escribir(raiz, "carta.txt", "querido diario");
    await indice.escanear();
    const id = indice.porRuta("carta.txt").id;

    renameSync(viejo, join(raiz, "carta-definitiva.txt"));
    const resumen = await indice.escanear();

    assert.equal(resumen.movidos, 1);
    assert.equal(resumen.nuevos, 0, "un renombrado no es un archivo nuevo");
    assert.equal(resumen.borrados, 0, "un renombrado no es un borrado");
    assert.equal(indice.porRuta("carta-definitiva.txt").id, id);
    assert.equal(indice.porRuta("carta.txt"), null);
    assert.equal(indice.porId(id).ruta, "carta-definitiva.txt");
  });
});

test("mover a otra carpeta conserva el ID", async () => {
  await conIndice(async ({ indice, raiz }) => {
    escribir(raiz, "borradores/tema1.docx", "tema uno");
    await indice.escanear();
    const id = indice.porRuta("borradores/tema1.docx").id;

    mkdirSync(join(raiz, "Universidad"), { recursive: true });
    renameSync(join(raiz, "borradores/tema1.docx"), join(raiz, "Universidad/tema1.docx"));
    await indice.escanear();

    assert.equal(indice.porRuta("Universidad/tema1.docx").id, id);
  });
});

test("editar un archivo en su sitio conserva el ID y avisa del cambio", async () => {
  await conIndice(async ({ indice, raiz }) => {
    escribir(raiz, "diario.md", "lunes");
    await indice.escanear();
    const id = indice.porRuta("diario.md").id;
    const shaViejo = indice.porId(id).sha256;
    assert.notEqual(shaViejo, null);

    escribir(raiz, "diario.md", "lunes y martes");
    // Sin hashear: el hash viejo ya no vale y la fila lo deja claro hasta la pasada siguiente.
    const resumen = await indice.escanear({ hashear: false });

    assert.equal(resumen.cambiados, 1);
    assert.equal(resumen.nuevos, 0);
    assert.equal(resumen.borrados, 0);
    assert.equal(indice.porRuta("diario.md").id, id);
    assert.equal(indice.porId(id).sha256, null, "el sha256 viejo ya no vale: se vuelve a calcular");

    // La pasada siguiente lo calcula, y es otro: el contenido ha cambiado.
    await indice.escanear();
    const shaNuevo = indice.porId(id).sha256;
    assert.notEqual(shaNuevo, null);
    assert.notEqual(shaNuevo, shaViejo);
  });
});

test("editar y renombrar a la vez da un archivo nuevo, y está escrito por qué", async () => {
  // Es la consecuencia documentada de la regla: se reconoce por (inodo, tamaño y fecha) o por el hash, y aquí no
  // encaja ninguna de las dos: el inodo es el mismo pero la fecha no, y el contenido es otro.
  await conIndice(async ({ indice, raiz }) => {
    escribir(raiz, "propuesta.txt", "borrador uno");
    await indice.escanear();
    const idViejo = indice.porRuta("propuesta.txt").id;

    escribir(raiz, "propuesta.txt", "borrador dos, cambiado");
    renameSync(join(raiz, "propuesta.txt"), join(raiz, "propuesta-final.txt"));
    const resumen = await indice.escanear();

    assert.equal(resumen.movidos, 0);
    assert.equal(resumen.nuevos, 1);
    assert.equal(resumen.borrados, 1);
    const nuevo = indice.porRuta("propuesta-final.txt").id;
    assert.notEqual(nuevo, idViejo);
    assert.equal(indice.porId(idViejo).borrado !== null, true, "el viejo queda en la papelera, recuperable");
  });
});

test("un archivo que ya no está queda borrado suave y vuelve con el mismo ID", async () => {
  await conIndice(async ({ indice, raiz, carpeta }) => {
    escribir(raiz, "importante.txt", "no perder esto");
    await indice.escanear();
    const id = indice.porRuta("importante.txt").id;

    unlinkSync(join(raiz, "importante.txt"));
    const resumen = await indice.escanear();
    assert.equal(resumen.borrados, 1);

    const borrado = indice.porId(id);
    assert.notEqual(borrado.borrado, null);
    assert.equal(borrado.borradoRuta, "importante.txt");
    assert.equal(indice.porRuta("importante.txt"), null, "un borrado no es una ruta viva");
    assert.equal(indice.porId(id).ruta, "importante.txt", "el ID sigue resolviendo, aunque esté en la papelera");

    // Recuperar: se pone el archivo donde estaba y la fila vuelve a estar viva con el mismo ID.
    escribir(carpeta, "contenido", "no perder esto");
    copyFileSync(join(carpeta, "contenido"), join(raiz, "importante.txt"));
    indice.devolverAVivo(id, "importante.txt");

    assert.equal(indice.porRuta("importante.txt").id, id);
    assert.equal(indice.porId(id).borrado, null);

    const despues = await indice.escanear();
    assert.equal(despues.nuevos, 0, "recuperar no puede dar un ID nuevo");
    assert.equal(indice.porRuta("importante.txt").id, id);
  });
});

test("lo que lleva más días que la papelera se purga, con su copia", async () => {
  await conIndice(
    async ({ indice, raiz }) => {
      escribir(raiz, "viejo.txt", "se va a purgar");
      await indice.escanear();
      const id = indice.porRuta("viejo.txt").id;

      // La copia que guarda la papelera del servidor.
      mkdirSync(indice.carpetaPapelera, { recursive: true });
      escribir(raiz, ".atenea/papelera/" + id, "se va a purgar");
      unlinkSync(join(raiz, "viejo.txt"));
      await indice.escanear();
      assert.notEqual(indice.porId(id).borrado, null);

      // Se hace pasar el tiempo: el borrado fue hace 31 días.
      const hace31 = new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString();
      indice.bd.prepare("UPDATE archivos SET borrado = ? WHERE id = ?").run(hace31, id);

      const purgados = indice.purgar();
      assert.equal(purgados, 1);
      assert.equal(indice.porId(id), null, "pasados los días, la fila se va");
      assert.equal(existsSync(join(raiz, ".atenea/papelera", id)), false, "y la copia también");
    },
    { papeleraDias: 30 },
  );
});

test("reconoce un renombrado por el contenido aunque el inodo cambie", async () => {
  // Es como renombra un editor que guarda en un temporal y luego lo pone en su sitio.
  await conIndice(async ({ indice, raiz, carpeta }) => {
    const original = escribir(raiz, "informe.txt", "el contenido de verdad");
    await indice.escanear();
    const id = indice.porRuta("informe.txt").id;
    assert.notEqual(indice.porId(id).sha256, null, "hace falta el hash para reconocerlo");

    copyFileSync(original, join(carpeta, "temporal"));
    unlinkSync(original);
    renameSync(join(carpeta, "temporal"), join(raiz, "informe-bueno.txt"));

    const resumen = await indice.escanear();
    assert.equal(resumen.movidos, 1);
    assert.equal(resumen.nuevos, 0, "el contenido es el mismo: es el mismo documento");
    assert.equal(indice.porRuta("informe-bueno.txt").id, id);
  });
});

test("las carpetas no tienen ID (el contrato se lo da a los documentos)", async () => {
  await conIndice(async ({ indice, raiz }) => {
    mkdirSync(join(raiz, "Universidad/Matricula"), { recursive: true });
    escribir(raiz, "Universidad/Matricula/tasa.pdf", "x");
    await indice.escanear();

    assert.equal(indice.registrar("Universidad"), null);
    assert.equal(indice.porRuta("Universidad"), null);
    const rutas = [...idsPorRuta(indice).keys()];
    assert.deepEqual(rutas, ["Universidad/Matricula/tasa.pdf"]);
  });
});

test("no entran la papelera del servidor, node_modules ni los archivos de los sincronizadores", async () => {
  await conIndice(async ({ indice, raiz }) => {
    escribir(raiz, "documento.txt", "sí entra");
    escribir(raiz, ".atenea/papelera/f_abcdefgh", "no entra");
    escribir(raiz, "proyecto/node_modules/paquete/index.js", "no entra");
    escribir(raiz, "proyecto/.git/HEAD", "no entra");
    escribir(raiz, "notas.txt.sync-conflict-20260101-120000-ABCDEFG.txt", "un conflicto, no un documento");

    const resumen = await indice.escanear();
    assert.deepEqual([...idsPorRuta(indice).keys()], ["documento.txt"]);
    assert.equal(resumen.conflictos, 1, "el conflicto se cuenta, pero no tiene ID");
  });
});

test("las exclusiones de más: carpetas enteras, archivos sueltos de una carpeta, prefijos, nombres y patrones", async () => {
  const carpeta = carpetaTemporal();
  const raiz = join(carpeta, "archivos");
  const indice = abrirIndice({
    rutaBd: join(carpeta, "indice", "index.sqlite"),
    raiz,
    esperaHashS: 0,
    exclusiones: {
      carpetas: ["Universidad/Apuntes", "/Otra/"],
      archivosSueltos: ["Universidad"],
      prefijos: [".servidor-"],
      nombres: [".venv.nosync"],
      patrones: ["*.aux"],
    },
  });
  try {
    escribir(raiz, "documento.txt", "entra");
    escribir(raiz, "Universidad/Matricula/tasa.pdf", "entra: una subcarpeta de Universidad");
    escribir(raiz, "Universidad/suelto.pdf", "no entra: suelto en Universidad");
    escribir(raiz, "Universidad/Apuntes/Algebra/tema1.pdf", "no entra: carpeta fuera");
    escribir(raiz, "Universidad/ApuntesViejos/nota.txt", "entra: otro nombre que empieza igual");
    escribir(raiz, "Otra/cosa.txt", "no entra: carpeta fuera, escrita con barras");
    escribir(raiz, ".servidor-papelera/viejo.txt", "no entra: prefijo");
    escribir(raiz, "tesis/.venv.nosync/x.py", "no entra: nombre");
    escribir(raiz, "tesis/informe.aux", "no entra: patrón");
    escribir(raiz, "sueltos.txt", "entra: la regla es solo de Universidad");

    await indice.escanear();
    assert.deepEqual(
      [...idsPorRuta(indice).keys()].sort(),
      ["Universidad/ApuntesViejos/nota.txt", "Universidad/Matricula/tasa.pdf", "documento.txt", "sueltos.txt"],
    );
  } finally {
    indice.cerrar();
    borrarCarpeta(carpeta);
  }
});

test("registrar da un ID en el acto a un archivo recién escrito, sin esperar al escaneo", async () => {
  await conIndice(async ({ indice, raiz }) => {
    escribir(raiz, "recien-llegado.txt", "acabo de llegar");
    const fila = indice.registrar("recien-llegado.txt");
    assert.match(fila.id, /^f_/);
    assert.equal(indice.porRuta("recien-llegado.txt").id, fila.id);

    // Y el escaneo no se lo cambia ni lo duplica.
    const resumen = await indice.escanear();
    assert.equal(resumen.nuevos, 0);
    assert.equal(indice.porRuta("recien-llegado.txt").id, fila.id);
  });
});

test("registrar no le da un ID a un enlace simbólico", async () => {
  await conIndice(async ({ indice, raiz, carpeta }) => {
    const secreto = join(carpeta, "secreto.txt");
    writeFileSync(secreto, "esto está fuera de la carpeta de archivos");
    symlinkSync(secreto, join(raiz, "enlace.txt"));

    // El escaneo no indexa enlaces; `registrar` (que usa `/id`) tampoco puede.
    assert.throws(() => indice.registrar("enlace.txt"), /enlace simbólico/);
    assert.equal(indice.porRuta("enlace.txt"), null);
    const resumen = await indice.escanear();
    assert.equal(resumen.total, 0);
    assert.equal(indice.vivos().length, 0);
  });
});

test("un archivo que se va y vuelve conserva su ID (el que sale y entra de la carpeta)", async () => {
  // `rsync`, una copia de seguridad que se restaura, un conflicto de Syncthing o un `mv` que el escaneo pilla en medio:
  // el archivo desaparece (el escaneo lo da de baja) y vuelve. El sistema anterior resucitaba la fila; aquí solo se
  // miraban las filas vivas, así que el archivo se quedaba con un ID nuevo y la cita vieja apuntaba a la papelera.
  await conIndice(async ({ indice, raiz, carpeta }) => {
    escribir(raiz, "a.txt", "el contenido de siempre");
    await indice.escanear();
    const id = indice.porRuta("a.txt").id;
    assert.notEqual(indice.porId(id).sha256, null, "hace falta el hash para reconocerlo por el contenido");

    // Se va: el escaneo lo da de baja.
    renameSync(join(raiz, "a.txt"), join(carpeta, "fuera.txt"));
    const fuera = await indice.escanear();
    assert.equal(fuera.borrados, 1);
    assert.notEqual(indice.porId(id).borrado, null);

    // Y vuelve con el mismo contenido pero otro inodo, que es lo que hace una copia.
    copyFileSync(join(carpeta, "fuera.txt"), join(raiz, "a.txt"));
    const vuelta = await indice.escanear();
    assert.equal(vuelta.nuevos, 0, "no puede ser un archivo nuevo: es el mismo documento");
    assert.equal(vuelta.borrados, 0);
    assert.equal(indice.porRuta("a.txt").id, id);
    assert.equal(indice.porId(id).borrado, null, "vuelve a estar vivo, no en la papelera");
  });
});

test("un archivo que se va y vuelve con el mismo inodo también conserva su ID", async () => {
  await conIndice(async ({ indice, raiz, carpeta }) => {
    escribir(raiz, "b.txt", "otro contenido");
    await indice.escanear();
    const id = indice.porRuta("b.txt").id;

    renameSync(join(raiz, "b.txt"), join(carpeta, "b.txt"));
    await indice.escanear();
    renameSync(join(carpeta, "b.txt"), join(raiz, "b.txt"));
    const vuelta = await indice.escanear();

    assert.equal(vuelta.nuevos, 0);
    assert.equal(indice.porRuta("b.txt").id, id);
    assert.equal(indice.porId(id).borrado, null);
    assert.equal(indice.porId(id).borradoRuta, null);
  });
});

test("lo que se tiró a la papelera a propósito no resucita solo al aparecer un archivo igual", async () => {
  // La papelera de `/papelera` guarda una copia del archivo: si un archivo nuevo idéntico resucitara esa fila, la copia
  // se quedaría huérfana y el documento estaría dos veces. Recuperarlo es cosa de `/recuperar`.
  await conIndice(async ({ indice, raiz, carpeta }) => {
    escribir(raiz, "c.txt", "contenido de la papelera");
    await indice.escanear();
    const id = indice.porRuta("c.txt").id;
    // Se tira a la papelera como lo hace el servidor: la copia a `.atenea/papelera/` y la fila en `papelera`.
    mkdirSync(indice.carpetaPapelera, { recursive: true });
    renameSync(join(raiz, "c.txt"), join(indice.carpetaPapelera, id));
    indice.anotarEnPapelera({ id, ruta: "c.txt", tipo: "archivo", nombre: "c.txt", copia: id });
    indice.borrarSuave(id, "c.txt");

    // Y alguien deja un archivo idéntico en la misma ruta.
    escribir(raiz, "c.txt", "contenido de la papelera");
    const resumen = await indice.escanear();
    assert.equal(resumen.nuevos, 1, "es otro documento: el de la papelera sigue donde estaba");
    assert.notEqual(indice.porRuta("c.txt").id, id);
    assert.notEqual(indice.porId(id).borrado, null);
    void carpeta;
  });
});
