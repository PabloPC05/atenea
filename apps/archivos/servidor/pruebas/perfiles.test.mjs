// Regresiones de la API de perfiles de sincronización: aislamiento entre dos dispositivos, exclusiones, solo
// lectura y persistencia tras reiniciar el servidor.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { montar } from "../src/principal.mjs";
import { CLAVE_DE_PRUEBA, borrarCarpeta, carpetaTemporal, configDePrueba, conServidor, escribir, pedirFirmada } from "./apoyo.mjs";

test("dos dispositivos con reglas distintas no se contaminan y cada manifiesto aplica solo su perfil", async () => {
  const espacio = carpetaTemporal("atenea-perfiles-dos-");
  try {
    escribir(espacio, "alfa/codigo/main.js", "uno");
    escribir(espacio, "alfa/documentacion/guia.md", "guia");
    escribir(espacio, "beta/codigo/x.js", "x");
    escribir(espacio, "node_modules/paquete/index.js", "dep");

    await conServidor(
      async ({ pedir }) => {
        // Cada dispositivo guarda su perfil: movil ignora el codigo y es de solo lectura; portatil ignora la documentacion.
        const movil = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacios: [{ espacio: "proyectos", activo: true, ignorar: ["/*/codigo/*", "node_modules"], solo_lectura: true }] },
        });
        assert.equal(movil.estado, 200);
        assert.equal(movil.datos.perfiles.length, 1);
        assert.equal(movil.datos.perfiles[0].dispositivo_id, "movil");
        assert.equal(movil.datos.perfiles[0].activo, true);
        assert.equal(movil.datos.perfiles[0].solo_lectura, true);
        assert.deepEqual(movil.datos.perfiles[0].ignorar, ["/*/codigo/*", "node_modules"]);

        const portatil = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/portatil",
          cuerpo: { espacios: [{ espacio: "proyectos", activo: true, ignorar: ["/*/documentacion/*"], solo_lectura: false }] },
        });
        assert.equal(portatil.estado, 200);
        assert.equal(portatil.datos.perfiles[0].dispositivo_id, "portatil");
        assert.equal(portatil.datos.perfiles[0].solo_lectura, false);
        assert.deepEqual(portatil.datos.perfiles[0].ignorar, ["/*/documentacion/*"]);

        // El gestor ve los dos; cada dispositivo solo ve el suyo aunque pida otro por la consulta.
        const todos = await pedir({ ruta: "/sync/perfiles" });
        assert.equal(todos.estado, 200);
        assert.deepEqual(todos.datos.perfiles.map((p) => p.dispositivo_id), ["movil", "portatil"]);

        const soloMovil = await pedir({ ruta: "/sync/perfiles?dispositivo=portatil", sujeto: "dispositivo:movil", permisos: "leer" });
        assert.equal(soloMovil.estado, 200);
        assert.deepEqual(soloMovil.datos.perfiles.map((p) => p.dispositivo_id), ["movil"]);

        const sinGestionar = await pedir({ ruta: "/sync/perfiles", sujeto: "agente:x", permisos: "leer" });
        assert.equal(sinGestionar.estado, 403);
        const guardarSinGestionar = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacios: ["proyectos"] },
          permisos: "leer",
        });
        assert.equal(guardarSinGestionar.estado, 403);

        // Manifiesto de movil: sin codigo ni node_modules, con la documentacion.
        const manifiestoMovil = await pedir({ ruta: "/espacios/proyectos/manifiesto?dispositivo=movil" });
        assert.equal(manifiestoMovil.estado, 200);
        const rutasMovil = manifiestoMovil.datos.entradas.map((e) => e.ruta);
        assert.ok(rutasMovil.includes("alfa/documentacion/guia.md"));
        assert.ok(rutasMovil.includes("alfa/codigo"), "la carpeta padre de lo ignorado se conserva");
        assert.ok(!rutasMovil.some((r) => r.startsWith("alfa/codigo/")));
        assert.ok(!rutasMovil.some((r) => r === "node_modules" || r.startsWith("node_modules/")));

        // Manifiesto de portatil: el codigo sí, la documentacion no.
        const manifiestoPortatil = await pedir({ ruta: "/espacios/proyectos/manifiesto?dispositivo=portatil" });
        assert.equal(manifiestoPortatil.estado, 200);
        const rutasPortatil = manifiestoPortatil.datos.entradas.map((e) => e.ruta);
        assert.ok(rutasPortatil.includes("alfa/codigo/main.js"));
        assert.ok(rutasPortatil.includes("beta/codigo/x.js"));
        assert.ok(rutasPortatil.includes("alfa/documentacion"), "la carpeta padre de lo ignorado se conserva");
        assert.ok(!rutasPortatil.some((r) => r.startsWith("alfa/documentacion/")));

        // Un dispositivo usa siempre su propio perfil para su manifiesto, aunque pida otro en la consulta.
        const propioMovil = await pedir({ ruta: "/espacios/proyectos/manifiesto", sujeto: "dispositivo:movil", permisos: "leer" });
        assert.deepEqual(propioMovil.datos.entradas.map((e) => e.ruta), rutasMovil);
        const movilPidiendoPortatil = await pedir({
          ruta: "/espacios/proyectos/manifiesto?dispositivo=portatil",
          sujeto: "dispositivo:movil",
          permisos: "leer",
        });
        assert.deepEqual(movilPidiendoPortatil.datos.entradas.map((e) => e.ruta), rutasMovil);
        const portatilPidiendoMovil = await pedir({
          ruta: "/espacios/proyectos/manifiesto?dispositivo=movil",
          sujeto: "dispositivo:portatil",
          permisos: "leer",
        });
        assert.deepEqual(portatilPidiendoMovil.datos.entradas.map((e) => e.ruta), rutasPortatil);

        // Actualizar un espacio de movil conserva solo_lectura y no toca a portatil.
        const actualizado = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacio: "proyectos", ignorar: ["/*/codigo/*", "node_modules", "*.tmp"] },
        });
        assert.equal(actualizado.estado, 200);
        assert.equal(actualizado.datos.perfiles[0].solo_lectura, true);
        assert.equal(actualizado.datos.perfiles[0].activo, true);
        assert.deepEqual(actualizado.datos.perfiles[0].ignorar, ["/*/codigo/*", "node_modules", "*.tmp"]);

        const portatilIntacto = await pedir({ ruta: "/sync/perfiles?dispositivo=portatil" });
        assert.equal(portatilIntacto.datos.perfiles.length, 1);
        assert.equal(portatilIntacto.datos.perfiles[0].dispositivo_id, "portatil");
        assert.deepEqual(portatilIntacto.datos.perfiles[0].ignorar, ["/*/documentacion/*"]);
        assert.equal(portatilIntacto.datos.perfiles[0].solo_lectura, false);

        // Un dispositivo inactivo no recibe inventario; el otro sigue como estaba.
        const apagado = await pedir({ metodo: "PUT", ruta: "/sync/perfiles/movil", cuerpo: { espacio: "proyectos", activo: false } });
        assert.equal(apagado.estado, 200);
        assert.equal(apagado.datos.perfiles[0].activo, false);
        assert.equal(apagado.datos.perfiles[0].solo_lectura, true);
        const vacio = await pedir({ ruta: "/espacios/proyectos/manifiesto", sujeto: "dispositivo:movil", permisos: "leer" });
        assert.deepEqual(vacio.datos.entradas, []);
        const siguePortatil = await pedir({ ruta: "/espacios/proyectos/manifiesto", sujeto: "dispositivo:portatil", permisos: "leer" });
        assert.deepEqual(siguePortatil.datos.entradas.map((e) => e.ruta), rutasPortatil);

        // Al reactivarlo vuelven sus reglas, sin heredar las del otro.
        const reactivado = await pedir({ metodo: "PUT", ruta: "/sync/perfiles/movil", cuerpo: { espacio: "proyectos", activo: true } });
        assert.equal(reactivado.estado, 200);
        assert.equal(reactivado.datos.perfiles[0].activo, true);
        assert.deepEqual(reactivado.datos.perfiles[0].ignorar, ["/*/codigo/*", "node_modules", "*.tmp"]);
        const deNuevo = await pedir({ ruta: "/espacios/proyectos/manifiesto", sujeto: "dispositivo:movil", permisos: "leer" });
        assert.deepEqual(deNuevo.datos.entradas.map((e) => e.ruta), rutasMovil);
      },
      { config: { espacios: [{ id: "proyectos", nombre: "Proyectos", raiz: espacio }] } },
    );
  } finally {
    borrarCarpeta(espacio);
  }
});

test("las exclusiones del espacio y del perfil ocultan y protegen datos sin borrarlos ni cambiarlos", async () => {
  const espacio = carpetaTemporal("atenea-perfiles-exclusiones-");
  try {
    escribir(espacio, "publico/nota.txt", "nota");
    escribir(espacio, "publico/cache.tmp", "temporal original");
    escribir(espacio, "publico/oculto-old.txt", "prefijo original");
    escribir(espacio, "publico/borrador-visible.md", "visible");
    escribir(espacio, "publico/borrador/dentro.md", "borrador");
    escribir(espacio, "publico/borrador/sub/nota.txt", "borrador hondo");
    escribir(espacio, "secretos/clave.txt", "clave original");
    escribir(espacio, "privado/contrato.txt", "contrato original");

    await conServidor(
      async ({ pedir }) => {
        const guardado = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacio: "proyectos", activo: true, ignorar: ["/*/borrador/*"] },
        });
        assert.equal(guardado.estado, 200);
        assert.deepEqual(guardado.datos.perfiles[0].ignorar, ["/*/borrador/*"]);

        const manifiesto = await pedir({ ruta: "/espacios/proyectos/manifiesto?dispositivo=movil" });
        assert.equal(manifiesto.estado, 200);
        const rutas = manifiesto.datos.entradas.map((e) => e.ruta);
        assert.ok(rutas.includes("publico/nota.txt"));
        assert.ok(rutas.includes("publico/borrador-visible.md"));
        assert.ok(rutas.includes("publico/borrador"), "la carpeta padre del perfil se conserva vacía");
        assert.ok(!rutas.some((r) => r.startsWith("publico/borrador/")), "el perfil ignora el contenido de borrador");
        assert.ok(!rutas.includes("publico/cache.tmp"), "el patrón *.tmp del espacio se aplica");
        assert.ok(!rutas.includes("publico/oculto-old.txt"), "el prefijo del espacio se aplica");
        assert.ok(!rutas.some((r) => r === "secretos" || r.startsWith("secretos/")), "el nombre excluido se aplica");
        assert.ok(!rutas.some((r) => r === "privado" || r.startsWith("privado/")), "la carpeta excluida se aplica");

        // Sin perfil, las exclusiones del espacio siguen valiendo y el borrador sí aparece.
        const sinPerfil = await pedir({ ruta: "/espacios/proyectos/manifiesto" });
        const rutasSinPerfil = sinPerfil.datos.entradas.map((e) => e.ruta);
        assert.ok(rutasSinPerfil.includes("publico/borrador/sub/nota.txt"));
        assert.ok(!rutasSinPerfil.includes("publico/cache.tmp"));
        assert.ok(!rutasSinPerfil.some((r) => r.startsWith("secretos")));

        // Lo excluido no se descarga ni se sobrescribe, mueve, crea o borra por la API.
        for (const rutaExcluida of ["publico/cache.tmp", "secretos/clave.txt", "privado/contrato.txt"]) {
          const descarga = await pedir({ ruta: `/espacios/proyectos/descargar?ruta=${rutaExcluida}` });
          assert.equal(descarga.estado, 404, `no se descarga ${rutaExcluida}`);
        }
        const subirTmp = await pedir({ metodo: "PUT", ruta: "/espacios/proyectos/subir?ruta=publico/cache.tmp", cuerpo: "pisado" });
        assert.equal(subirTmp.estado, 400);
        const subirPrivado = await pedir({ metodo: "PUT", ruta: "/espacios/proyectos/subir?ruta=privado/contrato.txt", cuerpo: "pisado" });
        assert.equal(subirPrivado.estado, 400);
        const subirSecreto = await pedir({ metodo: "PUT", ruta: "/espacios/proyectos/subir?ruta=secretos/nuevo.txt", cuerpo: "nuevo" });
        assert.equal(subirSecreto.estado, 400);
        const carpetaPrivada = await pedir({ metodo: "POST", ruta: "/espacios/proyectos/carpeta", cuerpo: { ruta: "privado/nueva" } });
        assert.equal(carpetaPrivada.estado, 400);
        const borrarSecreto = await pedir({ metodo: "DELETE", ruta: "/espacios/proyectos/borrar?ruta=secretos/clave.txt" });
        assert.equal(borrarSecreto.estado, 404);
        const borrarTmp = await pedir({ metodo: "DELETE", ruta: "/espacios/proyectos/borrar?ruta=publico/cache.tmp" });
        assert.equal(borrarTmp.estado, 404);
        const moverDesdeExcluido = await pedir({
          metodo: "POST",
          ruta: "/espacios/proyectos/mover",
          cuerpo: { de: "secretos/clave.txt", a: "publico/clave.txt" },
        });
        assert.equal(moverDesdeExcluido.estado, 404);
        const moverHaciaExcluido = await pedir({
          metodo: "POST",
          ruta: "/espacios/proyectos/mover",
          cuerpo: { de: "publico/nota.txt", a: "privado/nota.txt" },
        });
        assert.equal(moverHaciaExcluido.estado, 400);

        // Nada de lo excluido se ha tocado en el disco.
        assert.equal(readFileSync(join(espacio, "publico/cache.tmp"), "utf8"), "temporal original");
        assert.equal(readFileSync(join(espacio, "publico/oculto-old.txt"), "utf8"), "prefijo original");
        assert.equal(readFileSync(join(espacio, "publico/borrador/dentro.md"), "utf8"), "borrador");
        assert.equal(readFileSync(join(espacio, "publico/borrador/sub/nota.txt"), "utf8"), "borrador hondo");
        assert.equal(readFileSync(join(espacio, "secretos/clave.txt"), "utf8"), "clave original");
        assert.equal(readFileSync(join(espacio, "privado/contrato.txt"), "utf8"), "contrato original");
        assert.equal(readFileSync(join(espacio, "publico/nota.txt"), "utf8"), "nota");
        assert.ok(!existsSync(join(espacio, "secretos/nuevo.txt")));
        assert.ok(!existsSync(join(espacio, "privado/nueva")));
        assert.ok(!existsSync(join(espacio, "publico/clave.txt")));
        assert.ok(!existsSync(join(espacio, "privado/nota.txt")));
      },
      {
        config: {
          espacios: [
            {
              id: "proyectos",
              nombre: "Proyectos",
              raiz: espacio,
              exclusiones: { carpetas: ["privado"], nombres: ["secretos"], prefijos: ["oculto-"], patrones: ["*.tmp"] },
            },
          ],
        },
      },
    );
  } finally {
    borrarCarpeta(espacio);
  }
});

test("un espacio de solo lectura rechaza toda escritura sin modificar datos y conserva su perfil", async () => {
  const espacio = carpetaTemporal("atenea-perfiles-solo-lectura-");
  try {
    escribir(espacio, "fijo.txt", "no se toca");
    escribir(espacio, "temporal.tmp", "tampoco");
    escribir(espacio, "sub/nota.txt", "nota fija");

    await conServidor(
      async ({ pedir }) => {
        const espacios = await pedir({ ruta: "/espacios" });
        assert.equal(espacios.datos.espacios.find((e) => e.id === "fijo").soloLectura, true);

        const guardado = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacio: "fijo", activo: true, ignorar: ["*.tmp"], solo_lectura: true },
        });
        assert.equal(guardado.estado, 200);
        assert.equal(guardado.datos.perfiles[0].solo_lectura, true);
        assert.equal(guardado.datos.perfiles[0].activo, true);
        assert.deepEqual(guardado.datos.perfiles[0].ignorar, ["*.tmp"]);

        const manifiesto = await pedir({ ruta: "/espacios/fijo/manifiesto?dispositivo=movil" });
        assert.equal(manifiesto.estado, 200);
        const rutas = manifiesto.datos.entradas.map((e) => e.ruta);
        assert.ok(rutas.includes("fijo.txt"));
        assert.ok(rutas.includes("sub/nota.txt"));
        assert.ok(!rutas.includes("temporal.tmp"));

        const escrituras = [
          { metodo: "PUT", ruta: "/espacios/fijo/subir?ruta=nuevo.txt", cuerpo: "x" },
          { metodo: "PUT", ruta: "/espacios/fijo/subir?ruta=fijo.txt", cuerpo: "pisado" },
          { metodo: "POST", ruta: "/espacios/fijo/carpeta", cuerpo: { ruta: "nueva/carpeta" } },
          { metodo: "POST", ruta: "/espacios/fijo/mover", cuerpo: { de: "fijo.txt", a: "otro.txt" } },
          { metodo: "DELETE", ruta: "/espacios/fijo/borrar?ruta=fijo.txt" },
          { metodo: "DELETE", ruta: "/espacios/fijo/borrar?ruta=sub" },
        ];
        for (const peticion of escrituras) {
          const respuesta = await pedir(peticion);
          assert.equal(respuesta.estado, 403, peticion.ruta);
          assert.equal(respuesta.datos.error.codigo, "sin_permiso");
        }

        assert.equal(readFileSync(join(espacio, "fijo.txt"), "utf8"), "no se toca");
        assert.equal(readFileSync(join(espacio, "temporal.tmp"), "utf8"), "tampoco");
        assert.equal(readFileSync(join(espacio, "sub/nota.txt"), "utf8"), "nota fija");
        assert.ok(!existsSync(join(espacio, "nuevo.txt")));
        assert.ok(!existsSync(join(espacio, "otro.txt")));
        assert.ok(!existsSync(join(espacio, "nueva")));

        // La lectura sí funciona y actualizar el perfil conserva la marca de solo lectura.
        const descarga = await pedir({ ruta: "/espacios/fijo/descargar?ruta=fijo.txt" });
        assert.equal(descarga.estado, 200);
        assert.equal(descarga.texto, "no se toca");
        const actualizado = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacio: "fijo", ignorar: ["*.tmp", "*.bak"] },
        });
        assert.equal(actualizado.estado, 200);
        assert.equal(actualizado.datos.perfiles[0].solo_lectura, true);
        assert.deepEqual(actualizado.datos.perfiles[0].ignorar, ["*.tmp", "*.bak"]);
      },
      { config: { espacios: [{ id: "fijo", nombre: "Archivo fijo", raiz: espacio, soloLectura: true }] } },
    );
  } finally {
    borrarCarpeta(espacio);
  }
});

test("un dispositivo no puede mutar lo que su perfil ignora, oculta o deja inactivo o de solo lectura", async () => {
  const espacio = carpetaTemporal("atenea-perfiles-limites-");
  try {
    escribir(espacio, "publico/nota.txt", "nota");
    escribir(espacio, "publico/.oculto", "oculto anidado");
    escribir(espacio, ".git/config", "ORIGINAL-SERVER-GIT");
    escribir(espacio, ".env", "SECRETO=original");
    escribir(espacio, "privado.txt", "ORIGINAL-PRIVADO");
    escribir(espacio, "ignorado/existente.txt", "ignorado original");
    escribir(espacio, "carpeta-protegida/ignorado.txt", "hijo ignorado");
    escribir(espacio, "carpeta-protegida/visible.txt", "hijo visible");

    await conServidor(
      async ({ pedir }) => {
        const movil = { sujeto: "dispositivo:movil", permisos: "leer,enviar,gestionar" };
        const guardado = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacio: "proyectos", activo: true, ignorar: ["privado.txt", "ignorado", "carpeta-protegida/ignorado.txt"], solo_lectura: false },
        });
        assert.equal(guardado.estado, 200);

        // Ocultos: ni se pisan, ni se crean, ni se renombran a un nombre visible, ni se borran.
        for (const [metodo, ruta, cuerpo] of [
          ["PUT", "/espacios/proyectos/subir?ruta=.git/config", "LOCAL-PISA"],
          ["PUT", "/espacios/proyectos/subir?ruta=.env.local", "nuevo"],
          ["PUT", "/espacios/proyectos/subir?ruta=.git/nuevo.txt", "nuevo"],
          ["POST", "/espacios/proyectos/carpeta", { ruta: ".config" }],
          ["POST", "/espacios/proyectos/carpeta", { carpeta: "publico", nombre: ".oculto2" }],
          ["DELETE", "/espacios/proyectos/borrar?ruta=.env", null],
          ["DELETE", "/espacios/proyectos/borrar?ruta=.git", null],
          ["POST", "/espacios/proyectos/mover", { de: ".env", a: "publico/env.txt" }],
          ["POST", "/espacios/proyectos/mover", { de: "publico/nota.txt", a: "publico/.nota" }],
        ]) {
          const respuesta = await pedir({ metodo, ruta, cuerpo, ...movil });
          assert.equal(respuesta.estado, 400, `${metodo} ${ruta}`);
        }
        assert.equal(readFileSync(join(espacio, ".git/config"), "utf8"), "ORIGINAL-SERVER-GIT");
        assert.equal(readFileSync(join(espacio, ".env"), "utf8"), "SECRETO=original");
        assert.equal((await pedir({ ruta: "/espacios/proyectos/listar?ruta=.git" })).estado, 400);
        assert.equal((await pedir({ ruta: "/espacios/proyectos/descargar?ruta=.env" })).estado, 400);
        assert.equal(readFileSync(join(espacio, "publico/nota.txt"), "utf8"), "nota");
        assert.ok(!existsSync(join(espacio, ".env.local")));
        assert.ok(!existsSync(join(espacio, ".git/nuevo.txt")));
        assert.ok(!existsSync(join(espacio, ".config")));
        assert.ok(!existsSync(join(espacio, "config")), "no se renombra a config");
        assert.ok(!existsSync(join(espacio, "publico/.oculto2")));
        assert.ok(!existsSync(join(espacio, "publico/oculto2")), "no se renombra el nombre oculto");
        assert.ok(!existsSync(join(espacio, "publico/env.txt")));
        assert.ok(!existsSync(join(espacio, "publico/.nota")));

        // Rutas ignoradas por el perfil, y sus ancestros y destinos, tampoco se mutan.
        const ignorados = [
          { metodo: "PUT", ruta: "/espacios/proyectos/subir?ruta=privado.txt", cuerpo: "PISADO", esperado: 400 },
          { metodo: "PUT", ruta: "/espacios/proyectos/subir?ruta=ignorado/nuevo.txt", cuerpo: "nuevo", esperado: 400 },
          { metodo: "POST", ruta: "/espacios/proyectos/carpeta", cuerpo: { ruta: "ignorado/nueva" }, esperado: 400 },
          { metodo: "DELETE", ruta: "/espacios/proyectos/borrar?ruta=privado.txt", cuerpo: null, esperado: 404 },
          { metodo: "POST", ruta: "/espacios/proyectos/mover", cuerpo: { de: "ignorado/existente.txt", a: "publico/movido.txt" }, esperado: 404 },
          { metodo: "POST", ruta: "/espacios/proyectos/mover", cuerpo: { de: "publico/nota.txt", a: "ignorado/nota.txt" }, esperado: 400 },
        ];
        for (const { metodo, ruta, cuerpo, esperado } of ignorados) {
          const respuesta = await pedir({ metodo, ruta, cuerpo, ...movil });
          assert.equal(respuesta.estado, esperado, `${metodo} ${ruta}`);
        }
        assert.equal(readFileSync(join(espacio, "privado.txt"), "utf8"), "ORIGINAL-PRIVADO");
        assert.equal(readFileSync(join(espacio, "ignorado/existente.txt"), "utf8"), "ignorado original");
        assert.equal(readFileSync(join(espacio, "publico/nota.txt"), "utf8"), "nota");
        assert.ok(!existsSync(join(espacio, "ignorado/nuevo.txt")));
        assert.ok(!existsSync(join(espacio, "ignorado/nueva")));
        assert.ok(!existsSync(join(espacio, "publico/movido.txt")));
        assert.ok(!existsSync(join(espacio, "ignorado/nota.txt")));

        // Borrar o mover una carpeta no puede arrastrar ocultos ni descendientes ignorados.
        for (const peticion of [
          { metodo: "DELETE", ruta: "/espacios/proyectos/borrar?ruta=publico" },
          { metodo: "POST", ruta: "/espacios/proyectos/mover", cuerpo: { de: "publico", a: "publico2" } },
          { metodo: "DELETE", ruta: "/espacios/proyectos/borrar?ruta=carpeta-protegida" },
          { metodo: "POST", ruta: "/espacios/proyectos/mover", cuerpo: { de: "carpeta-protegida", a: "carpeta-otra" } },
        ]) {
          const respuesta = await pedir({ ...peticion, ...movil });
          assert.equal(respuesta.estado, 400, `${peticion.metodo} ${peticion.ruta}`);
        }
        assert.equal(readFileSync(join(espacio, "publico/.oculto"), "utf8"), "oculto anidado");
        assert.equal(readFileSync(join(espacio, "publico/nota.txt"), "utf8"), "nota");
        assert.equal(readFileSync(join(espacio, "carpeta-protegida/ignorado.txt"), "utf8"), "hijo ignorado");
        assert.equal(readFileSync(join(espacio, "carpeta-protegida/visible.txt"), "utf8"), "hijo visible");
        assert.ok(!existsSync(join(espacio, "publico2")));
        assert.ok(!existsSync(join(espacio, "carpeta-otra")));

        // Perfil de solo lectura: toda escritura es 403, aunque la ruta sea visible.
        const soloLectura = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacio: "proyectos", solo_lectura: true },
        });
        assert.equal(soloLectura.estado, 200);
        const escrituras = [
          { metodo: "PUT", ruta: "/espacios/proyectos/subir?ruta=publico/nuevo.txt", cuerpo: "x" },
          { metodo: "POST", ruta: "/espacios/proyectos/carpeta", cuerpo: { ruta: "publico/nueva" } },
          { metodo: "POST", ruta: "/espacios/proyectos/mover", cuerpo: { de: "publico/nota.txt", a: "publico/otra.txt" } },
          { metodo: "DELETE", ruta: "/espacios/proyectos/borrar?ruta=publico/nota.txt" },
        ];
        for (const peticion of escrituras) {
          const respuesta = await pedir({ ...peticion, ...movil });
          assert.equal(respuesta.estado, 403, `${peticion.metodo} ${peticion.ruta}`);
          assert.equal(respuesta.datos.error.codigo, "sin_permiso");
        }

        // Perfil inactivo: toda escritura es 403 y el manifiesto queda vacío.
        const inactivo = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacio: "proyectos", activo: false, solo_lectura: false },
        });
        assert.equal(inactivo.estado, 200);
        for (const peticion of escrituras) {
          const respuesta = await pedir({ ...peticion, ...movil });
          assert.equal(respuesta.estado, 403, `${peticion.metodo} ${peticion.ruta}`);
        }
        const manifiesto = await pedir({ ruta: "/espacios/proyectos/manifiesto", sujeto: "dispositivo:movil", permisos: "leer" });
        assert.deepEqual(manifiesto.datos.entradas, []);
        assert.equal(readFileSync(join(espacio, "publico/nota.txt"), "utf8"), "nota");
        assert.ok(!existsSync(join(espacio, "publico/nuevo.txt")));
        assert.ok(!existsSync(join(espacio, "publico/nueva")));
        assert.ok(!existsSync(join(espacio, "publico/otra.txt")));

        // Otro dispositivo sin perfil no hereda los límites del anterior.
        const otro = await pedir({
          metodo: "PUT",
          ruta: "/espacios/proyectos/subir?ruta=publico/nota.txt",
          cuerpo: "desde-portatil",
          sujeto: "dispositivo:portatil",
          permisos: "leer,enviar,gestionar",
        });
        assert.equal(otro.estado, 200);
        assert.equal(readFileSync(join(espacio, "publico/nota.txt"), "utf8"), "desde-portatil");
      },
      { config: { espacios: [{ id: "proyectos", nombre: "Proyectos", raiz: espacio }] } },
    );
  } finally {
    borrarCarpeta(espacio);
  }
});

test("un dispositivo solo puede modificar su propio perfil de sincronización", async () => {
  const espacio = carpetaTemporal("atenea-perfiles-ajenos-");
  try {
    escribir(espacio, "nota.txt", "nota");
    await conServidor(
      async ({ pedir }) => {
        const portatil = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/portatil",
          cuerpo: { espacio: "proyectos", activo: true, ignorar: ["original.txt"] },
        });
        assert.equal(portatil.estado, 200);

        const ajeno = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/portatil",
          cuerpo: { espacio: "proyectos", activo: false, ignorar: ["pisado.txt"] },
          sujeto: "dispositivo:movil",
          permisos: "leer,enviar,gestionar",
        });
        assert.equal(ajeno.estado, 403);
        assert.equal(ajeno.datos.error.codigo, "sin_permiso");

        const intacto = await pedir({ ruta: "/sync/perfiles?dispositivo=portatil" });
        assert.equal(intacto.estado, 200);
        assert.equal(intacto.datos.perfiles.length, 1);
        assert.equal(intacto.datos.perfiles[0].activo, true);
        assert.deepEqual(intacto.datos.perfiles[0].ignorar, ["original.txt"]);

        const propio = await pedir({
          metodo: "PUT",
          ruta: "/sync/perfiles/movil",
          cuerpo: { espacio: "proyectos", activo: true, ignorar: ["suyo.txt"] },
          sujeto: "dispositivo:movil",
          permisos: "leer,enviar,gestionar",
        });
        assert.equal(propio.estado, 200);
        assert.deepEqual(propio.datos.perfiles.map((p) => p.dispositivo_id), ["movil"]);
        assert.deepEqual(propio.datos.perfiles[0].ignorar, ["suyo.txt"]);
      },
      { config: { espacios: [{ id: "proyectos", nombre: "Proyectos", raiz: espacio }] } },
    );
  } finally {
    borrarCarpeta(espacio);
  }
});

async function arrancar(carpeta, extra) {
  const piezas = montar(configDePrueba(carpeta, extra));
  const direccion = await piezas.servidor.escuchar();
  const base = `http://127.0.0.1:${direccion.puerto}`;
  return {
    ...piezas,
    base,
    pedir: (opciones) => pedirFirmada(base, { clave: CLAVE_DE_PRUEBA, ...opciones }),
    cerrar: async () => {
      await piezas.servidor.cerrar();
      piezas.indice.cerrar();
    },
  };
}

test("los perfiles persisten al cerrar y volver a abrir el servidor sobre el mismo índice", async () => {
  const carpeta = carpetaTemporal("atenea-perfiles-persistencia-");
  const espacio = join(carpeta, "proyectos");
  try {
    escribir(espacio, "alfa/codigo/main.js", "uno");
    escribir(espacio, "alfa/documentacion/guia.md", "guia");
    escribir(espacio, "beta/codigo/x.js", "x");
    const extra = { espacios: [{ id: "proyectos", nombre: "Proyectos", raiz: espacio }] };

    let servidor = await arrancar(carpeta, extra);
    let antes;
    try {
      const movil = await servidor.pedir({
        metodo: "PUT",
        ruta: "/sync/perfiles/movil",
        cuerpo: { espacios: [{ espacio: "proyectos", activo: true, ignorar: ["/*/codigo/*"], solo_lectura: true }] },
      });
      assert.equal(movil.estado, 200);
      const portatil = await servidor.pedir({
        metodo: "PUT",
        ruta: "/sync/perfiles/portatil",
        cuerpo: { espacio: "proyectos", ignorar: ["/*/documentacion/*"], solo_lectura: false },
      });
      assert.equal(portatil.estado, 200);
      const todos = await servidor.pedir({ ruta: "/sync/perfiles" });
      assert.equal(todos.estado, 200);
      assert.equal(todos.datos.perfiles.length, 2);
      antes = todos.datos.perfiles;
    } finally {
      await servidor.cerrar();
    }

    servidor = await arrancar(carpeta, extra);
    try {
      const despues = await servidor.pedir({ ruta: "/sync/perfiles" });
      assert.equal(despues.estado, 200);
      assert.deepEqual(despues.datos.perfiles, antes);

      const movil = await servidor.pedir({ ruta: "/sync/perfiles", sujeto: "dispositivo:movil", permisos: "leer" });
      assert.equal(movil.estado, 200);
      assert.equal(movil.datos.perfiles.length, 1);
      assert.equal(movil.datos.perfiles[0].dispositivo_id, "movil");
      assert.equal(movil.datos.perfiles[0].solo_lectura, true);
      assert.deepEqual(movil.datos.perfiles[0].ignorar, ["/*/codigo/*"]);

      const manifiestoMovil = await servidor.pedir({
        ruta: "/espacios/proyectos/manifiesto",
        sujeto: "dispositivo:movil",
        permisos: "leer",
      });
      const rutasMovil = manifiestoMovil.datos.entradas.map((e) => e.ruta);
      assert.ok(rutasMovil.includes("alfa/documentacion/guia.md"));
      assert.ok(!rutasMovil.some((r) => r.startsWith("alfa/codigo/")));

      const manifiestoPortatil = await servidor.pedir({
        ruta: "/espacios/proyectos/manifiesto",
        sujeto: "dispositivo:portatil",
        permisos: "leer",
      });
      const rutasPortatil = manifiestoPortatil.datos.entradas.map((e) => e.ruta);
      assert.ok(rutasPortatil.includes("alfa/codigo/main.js"));
      assert.ok(!rutasPortatil.some((r) => r.startsWith("alfa/documentacion/")));
    } finally {
      await servidor.cerrar();
    }
  } finally {
    borrarCarpeta(carpeta);
  }
});
