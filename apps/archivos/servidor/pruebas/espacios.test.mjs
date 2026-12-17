// Espacios de trabajo (raíces adicionales) y perfiles de sincronización selectiva por dispositivo.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { leerEspacios } from "../src/config.mjs";
import { conServidor, escribir, borrarCarpeta, carpetaTemporal } from "./apoyo.mjs";

test("leerEspacios valida el JSON inline y el archivo, y rellena los valores por defecto", () => {
  const base = carpetaTemporal("atenea-espacios-config-");
  try {
    const raiz = join(base, "proyectos");
    const lista = leerEspacios(JSON.stringify([{ id: "proyectos", nombre: "Proyectos", raiz, exclusiones: ["*.tmp"] }]));
    assert.equal(lista.length, 1);
    assert.equal(lista[0].indexarIds, false);
    assert.equal(lista[0].soloLectura, false);
    assert.deepEqual(lista[0].exclusiones.patrones, ["*.tmp"]);
    assert.ok(existsSync(raiz), "la raíz creable se crea al validar");

    const archivo = join(base, "espacios.json");
    writeFileSync(archivo, JSON.stringify({ espacios: [{ id: "trabajo", nombre: "Trabajo", raiz: join(base, "trabajo"), indexarIds: true, soloLectura: true, exclusiones: { nombres: ["node_modules"], prefijos: [".oculto-"] } }] }));
    const otra = leerEspacios(archivo);
    assert.equal(otra[0].indexarIds, true);
    assert.equal(otra[0].soloLectura, true);
    assert.deepEqual(otra[0].exclusiones.nombres, ["node_modules"]);
  } finally {
    borrarCarpeta(base);
  }
});

test("leerEspacios rechaza configuraciones malformadas al arrancar", () => {
  const base = carpetaTemporal("atenea-espacios-mal-");
  try {
    const raiz = join(base, "x");
    assert.throws(() => leerEspacios("{ roto"), /no pude leer los espacios/);
    assert.throws(() => leerEspacios(JSON.stringify({})), /lista JSON/);
    assert.throws(() => leerEspacios(JSON.stringify([{ id: "Mayus", nombre: "X", raiz }])), /id que no vale/);
    assert.throws(() => leerEspacios(JSON.stringify([{ id: "boveda", nombre: "X", raiz }])), /reservado/);
    assert.throws(() => leerEspacios(JSON.stringify([{ id: "a", nombre: "A", raiz }, { id: "a", nombre: "B", raiz }])), /repetido/);
    assert.throws(() => leerEspacios(JSON.stringify([{ id: "a", nombre: "A", raiz: "relativa" }])), /ruta absoluta/);
    assert.throws(() => leerEspacios(JSON.stringify([{ id: "a", nombre: "A", raiz, indexarIds: "si" }])), /indexarIds/);
    assert.throws(() => leerEspacios(JSON.stringify([{ id: "a", nombre: "A", raiz, exclusiones: [1] }])), /lista de textos/);
    const archivo = join(base, "no-es-carpeta");
    writeFileSync(archivo, "hola");
    assert.throws(() => leerEspacios(JSON.stringify([{ id: "a", nombre: "A", raiz: archivo }])), /no es una carpeta/);
    assert.throws(() => leerEspacios(join(base, "no-existe.json")), /no pude leer los espacios/);
  } finally {
    borrarCarpeta(base);
  }
});

test("los espacios por HTTP: lista, listar con exclusiones, descargar, subir, mover, borrar y solo lectura", async () => {
  const espacio = carpetaTemporal("atenea-espacio-api-");
  const soloLectura = carpetaTemporal("atenea-espacio-ro-");
  try {
    escribir(espacio, "codigo/app.js", "console.log('hola');");
    escribir(espacio, "codigo/app.tmp", "temporal");
    escribir(espacio, "docs/nota.txt", "una nota");
    escribir(espacio, "node_modules/paquete/index.js", "dependencia");
    escribir(soloLectura, "fijo.txt", "no se toca");
    await conServidor(
      async ({ pedir, config, indice }) => {
        const espacios = await pedir({ ruta: "/espacios" });
        assert.equal(espacios.estado, 200);
        assert.deepEqual(espacios.datos.espacios[0], { id: "boveda", nombre: "Bóveda", indexarIds: true, soloLectura: false });
        assert.deepEqual(espacios.datos.espacios.find((e) => e.id === "proyectos"), { id: "proyectos", nombre: "Proyectos", indexarIds: false, soloLectura: false });
        assert.equal(espacios.datos.espacios.find((e) => e.id === "fijo").soloLectura, true);

        const listado = await pedir({ ruta: "/espacios/proyectos/listar" });
        assert.equal(listado.estado, 200);
        assert.equal(listado.datos.espacio, "proyectos");
        const nombres = listado.datos.entradas.map((e) => e.nombre);
        assert.ok(nombres.includes("codigo"));
        assert.ok(nombres.includes("docs"));
        assert.ok(!nombres.includes("node_modules"), "las exclusiones del espacio quitan node_modules");
        const codigo = listado.datos.entradas.find((e) => e.nombre === "codigo");
        assert.equal(codigo.tipo, "carpeta");
        assert.equal(codigo.tamano, null);
        assert.equal(typeof codigo.modificado, "string");
        assert.equal(codigo.ruta, "codigo");

        const dentro = await pedir({ ruta: "/espacios/proyectos/listar?ruta=codigo" });
        assert.deepEqual(dentro.datos.entradas.map((e) => e.nombre), ["app.js"], "el patrón *.tmp también se excluye");

        // Anti-traversal y enlaces simbólicos.
        const fuera = join(espacio, "..", "fuera-secreto.txt");
        writeFileSync(fuera, "secreto");
        try {
          symlinkSync(fuera, join(espacio, "enlace.txt"));
          const mal = await pedir({ ruta: "/espacios/proyectos/listar?ruta=../" });
          assert.equal(mal.estado, 400);
          const enlace = await pedir({ ruta: "/espacios/proyectos/descargar?ruta=enlace.txt" });
          assert.ok([400, 404].includes(enlace.estado), "no se sigue un enlace simbólico");
          const lista = await pedir({ ruta: "/espacios/proyectos/listar" });
          assert.ok(!lista.datos.entradas.some((e) => e.nombre === "enlace.txt"));
        } finally {
          try {
            (await import("node:fs")).rmSync(fuera, { force: true });
            (await import("node:fs")).rmSync(join(espacio, "enlace.txt"), { force: true });
          } catch {
            /* nada */
          }
        }

        const descarga = await pedir({ ruta: "/espacios/proyectos/descargar?ruta=codigo/app.js" });
        assert.equal(descarga.estado, 200);
        assert.equal(descarga.texto, "console.log('hola');");
        assert.ok(descarga.cabeceras.get("etag"));
        assert.ok(descarga.cabeceras.get("last-modified"));
        const otra = await pedir({ ruta: "/espacios/proyectos/descargar?ruta=codigo/app.js", cabeceras: { "if-none-match": descarga.cabeceras.get("etag") } });
        assert.equal(otra.estado, 304);

        // Sin permiso de gestión no se escribe; con él sí, creando padres y heredando modo/grupo.
        const prohibido = await pedir({ metodo: "PUT", ruta: "/espacios/proyectos/subir?ruta=nuevo/a.txt", cuerpo: "hola", permisos: "leer" });
        assert.equal(prohibido.estado, 403);
        const subida = await pedir({ metodo: "PUT", ruta: "/espacios/proyectos/subir?ruta=nuevo/sub/a.txt", cuerpo: "contenido nuevo" });
        assert.equal(subida.estado, 200);
        assert.equal(subida.datos.ruta, "nuevo/sub/a.txt");
        assert.equal(readFileSync(join(espacio, "nuevo/sub/a.txt"), "utf8"), "contenido nuevo");
        assert.equal(statSync(join(espacio, "nuevo/sub/a.txt")).mode & 0o777, 0o660);
        const reemplazo = await pedir({ metodo: "PUT", ruta: "/espacios/proyectos/subir?ruta=nuevo/sub/a.txt", cuerpo: "otro" });
        assert.equal(reemplazo.estado, 200);
        assert.equal(readFileSync(join(espacio, "nuevo/sub/a.txt"), "utf8"), "otro");

        const carpeta = await pedir({ metodo: "POST", ruta: "/espacios/proyectos/carpeta", cuerpo: { ruta: "nueva/carpeta" } });
        assert.equal(carpeta.estado, 200);
        assert.ok(statSync(join(espacio, "nueva/carpeta")).isDirectory());

        const movido = await pedir({ metodo: "POST", ruta: "/espacios/proyectos/mover", cuerpo: { de: "nuevo/sub/a.txt", a: "docs/a.txt" } });
        assert.equal(movido.estado, 200);
        assert.equal(readFileSync(join(espacio, "docs/a.txt"), "utf8"), "otro");
        assert.ok(!existsSync(join(espacio, "nuevo/sub/a.txt")));

        const borrado = await pedir({ metodo: "DELETE", ruta: "/espacios/proyectos/borrar?ruta=nueva" });
        assert.equal(borrado.estado, 200);
        assert.ok(!existsSync(join(espacio, "nueva")));

        // Solo lectura: cualquier escritura es 403 y no deja restos.
        for (const peticion of [
          { metodo: "PUT", ruta: "/espacios/fijo/subir?ruta=x.txt", cuerpo: "x" },
          { metodo: "POST", ruta: "/espacios/fijo/carpeta", cuerpo: { ruta: "carpeta" } },
          { metodo: "POST", ruta: "/espacios/fijo/mover", cuerpo: { de: "fijo.txt", a: "otro.txt" } },
          { metodo: "DELETE", ruta: "/espacios/fijo/borrar?ruta=fijo.txt" },
        ]) {
          const respuesta = await pedir(peticion);
          assert.equal(respuesta.estado, 403, peticion.ruta);
          assert.equal(respuesta.datos.error.codigo, "sin_permiso");
        }
        assert.equal(readFileSync(join(soloLectura, "fijo.txt"), "utf8"), "no se toca");
        assert.ok(!existsSync(join(soloLectura, "x.txt")));

        // indexarIds: false no contamina la base de IDs f_… de la bóveda.
        const ids = indice.vivos().map((f) => f.ruta);
        assert.ok(!ids.some((ruta) => ruta.includes("codigo/app.js") || ruta.includes("docs/nota.txt")));
        const manifiesto = await pedir({ ruta: "/espacios/proyectos/manifiesto" });
        assert.equal(manifiesto.estado, 200);
        assert.ok(!JSON.stringify(manifiesto.datos).includes("[doc: f_"), "el manifiesto no inventa citas f_…");
        void config;
      },
      {
        config: {
          espacios: [
            { id: "proyectos", nombre: "Proyectos", raiz: espacio, exclusiones: ["*.tmp", "node_modules"] },
            { id: "fijo", nombre: "Archivo fijo", raiz: soloLectura, soloLectura: true },
          ],
        },
      },
    );
  } finally {
    borrarCarpeta(espacio);
    borrarCarpeta(soloLectura);
  }
});

test("perfiles de sincronización por dispositivo y manifiesto con reglas ignorar", async () => {
  const espacio = carpetaTemporal("atenea-espacio-sync-");
  try {
    escribir(espacio, "alfa/codigo/main.js", "uno");
    escribir(espacio, "alfa/codigo/paquete/a.js", "dos");
    escribir(espacio, "alfa/documentacion/guia.md", "guia");
    escribir(espacio, "alfa/notas.txt", "notas");
    escribir(espacio, "beta/codigo/x.js", "x");
    escribir(espacio, "node_modules/paquete/index.js", "dep");
    escribir(espacio, "trabajo/informe.txt", "informe");

    await conServidor(
      async ({ pedir }) => {
        const malo = await pedir({ metodo: "PUT", ruta: "/sync/perfiles/movil", cuerpo: { espacios: ["proyectos"], ignorar: ["/*/codigo/*", "node_modules"] }, permisos: "leer" });
        assert.equal(malo.estado, 403);

        const guardado = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacios: [{ espacio: "proyectos", activo: true, ignorar: ["/*/codigo/*", "node_modules"], solo_lectura: false }] },
        });
        assert.equal(guardado.estado, 200);
        assert.equal(guardado.datos.perfiles.length, 1);
        assert.deepEqual(guardado.datos.perfiles[0].ignorar, ["/*/codigo/*", "node_modules"]);

        const todos = await pedir({ ruta: "/sync/perfiles" });
        assert.equal(todos.estado, 200);
        assert.equal(todos.datos.perfiles[0].dispositivo_id, "movil");

        const propio = await pedir({ ruta: "/sync/perfiles", sujeto: "dispositivo:movil", permisos: "leer" });
        assert.equal(propio.estado, 200);
        assert.equal(propio.datos.perfiles.length, 1);

        const ajeno = await pedir({ ruta: "/sync/perfiles?dispositivo=otro", sujeto: "dispositivo:movil", permisos: "leer" });
        assert.equal(ajeno.datos.perfiles.length, 1);
        assert.equal(ajeno.datos.perfiles[0].dispositivo_id, "movil");

        const sinGestionar = await pedir({ ruta: "/sync/perfiles", sujeto: "agente:x", permisos: "leer" });
        assert.equal(sinGestionar.estado, 403);

        // El manifiesto del dispositivo aplica sus reglas: se ignora el contenido de codigo (con * no cruza / y se poda)
        // pero la carpeta padre se conserva vacía para no dar falsos borrados al sincronizar.
        const manifiesto = await pedir({ ruta: "/espacios/proyectos/manifiesto?dispositivo=movil" });
        assert.equal(manifiesto.estado, 200);
        assert.equal(manifiesto.datos.espacio, "proyectos");
        const rutas = manifiesto.datos.entradas.map((e) => e.ruta);
        assert.ok(rutas.includes("alfa/codigo"), "la carpeta padre de lo ignorado se conserva");
        assert.ok(!rutas.some((r) => r.startsWith("alfa/codigo/")), "lo de dentro de codigo no sale");
        assert.ok(!rutas.some((r) => r.startsWith("node_modules")), "node_modules se ignora");
        assert.ok(rutas.includes("alfa/documentacion/guia.md"));
        assert.ok(rutas.includes("alfa/notas.txt"));
        const carpetaCodigo = manifiesto.datos.entradas.find((e) => e.ruta === "alfa/codigo");
        assert.equal(carpetaCodigo.tipo, "carpeta");

        // Otro dispositivo con el patrón contrario: ignora documentacion y deja el código.
        await pedir({ metodo: "PUT", ruta: "/sync/perfiles/portatil", cuerpo: { espacios: ["proyectos"], ignorar: ["/*/documentacion/*"] } });
        const otro = await pedir({ ruta: "/espacios/proyectos/manifiesto?dispositivo=portatil" });
        const rutasOtro = otro.datos.entradas.map((e) => e.ruta);
        assert.ok(rutasOtro.includes("alfa/codigo/main.js"));
        assert.ok(rutasOtro.includes("alfa/documentacion"), "el padre de documentacion se conserva");
        assert.ok(!rutasOtro.some((r) => r.startsWith("alfa/documentacion/")));

        // El propio sujeto dispositivo: si no se pasa ?dispositivo= se usa el suyo.
        const propioManifiesto = await pedir({ ruta: "/espacios/proyectos/manifiesto", sujeto: "dispositivo:movil", permisos: "leer" });
        assert.ok(!propioManifiesto.datos.entradas.some((e) => e.ruta === "alfa/codigo/main.js"));

        // Perfil inactivo: no recibe inventario.
        await pedir({ metodo: "PUT", ruta: "/sync/perfiles/apagado", cuerpo: { espacio: "proyectos", activo: false, ignorar: [] } });
        const apagado = await pedir({ ruta: "/espacios/proyectos/manifiesto?dispositivo=apagado" });
        assert.deepEqual(apagado.datos.entradas, []);

        // desde filtra por fecha de modificación.
        const viejo = join(espacio, "alfa/notas.txt");
        const antiguo = new Date("2020-01-01T00:00:00Z");
        utimesSync(viejo, antiguo, antiguo);
        const desde = Date.now() - 60_000;
        const reciente = await pedir({ ruta: `/espacios/proyectos/manifiesto?desde=${desde}` });
        assert.ok(!reciente.datos.entradas.some((e) => e.ruta === "alfa/notas.txt"));
        assert.ok(reciente.datos.entradas.some((e) => e.ruta === "alfa/codigo/main.js"));

        // La bóveda principal sigue exactamente como estaba: GET /espacios solo anuncia espacios.
        const espacios = await pedir({ ruta: "/espacios" });
        assert.ok(espacios.datos.espacios.every((e) => ["boveda", "proyectos"].includes(e.id)));
      },
      { config: { espacios: [{ id: "proyectos", nombre: "Proyectos", raiz: espacio }] } },
    );
  } finally {
    borrarCarpeta(espacio);
  }
});
