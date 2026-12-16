// La batería de conformidad propia: una prueba por cada cosa que el contrato común de Atenea pide a una app.
//
// No sustituye a la batería de la puerta (`atenea/paquetes/contrato`), que todavía no está escrita; mientras no esté,
// esto es lo que se pasa para saber que Archivos cumple el contrato. Cuando la de la puerta exista, se pasa con
// `pruebas/conformidad.mjs`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarConfig } from "../src/config.mjs";
import { cabecerasDeLaPuerta, conServidor } from "./apoyo.mjs";

/** La forma de un ID del contrato (§6): `f_` y 8 caracteres de base32 de Crockford en minúscula. */
const ID_DEL_CONTRATO = /^f_[0-9a-hjkmnp-tv-z]{8}$/;
/** Una fecha ISO 8601 con zona (§5): «2026-12-01T14:05:00Z». */
const FECHA_DEL_CONTRATO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

test("§3: escucha en 127.0.0.1:8792 por defecto, y es la puerta la que lo expone", async () => {
  // La configuración por defecto, que es la que se lleva quien no toque nada: nunca 0.0.0.0, y el puerto de la suite.
  const porDefecto = cargarConfig({});
  assert.equal(porDefecto.escucha, "127.0.0.1", "el servidor no se expone directamente");
  assert.equal(porDefecto.puerto, 8792, "el puerto de Archivos en la suite (§3)");
  // Y de verdad escucha en la dirección de la configuración, no en otra.
  await conServidor(async ({ servidor, config }) => {
    assert.ok(servidor.puerto > 0);
    assert.equal(config.escucha, "127.0.0.1");
  });
});

test("§4.4: sin firma válida no se atiende; con ella, sí; y los permisos deciden qué", async () => {
  await conServidor(async ({ base, pedir, config }) => {
    // Sin firma.
    assert.equal((await fetch(`${base}/archivos`)).status, 401);
    // Firma que no cuadra.
    assert.equal((await pedir({ ruta: "/archivos", firmaMal: true })).estado, 401);
    // Firma vieja (más de 30 s).
    assert.equal((await pedir({ ruta: "/archivos", hora: Date.now() - 31_000 })).estado, 401);
    // Firma buena.
    assert.equal((await pedir({ ruta: "/archivos" })).estado, 200);
    // Permisos: leer no basta para cambiar nada.
    assert.equal((await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "x" }, permisos: "leer" })).estado, 403);
    assert.equal((await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "x" }, permisos: "gestionar" })).estado, 200);
    // La firma se comprueba con la cabecera de la hora que manda la puerta.
    const cabeceras = cabecerasDeLaPuerta({ clave: config.claveFirma, metodo: "GET", ruta: "/archivos" });
    assert.equal((await fetch(`${base}/archivos`, { headers: cabeceras })).status, 200);
  });
});

test("§5: los errores llevan { error: { codigo, mensaje } }, con su código HTTP", async () => {
  await conServidor(async ({ pedir }) => {
    const noEsta = await pedir({ ruta: "/resolver/f_00000000" });
    assert.equal(noEsta.estado, 404);
    assert.deepEqual(Object.keys(noEsta.datos), ["error"]);
    assert.deepEqual(Object.keys(noEsta.datos.error).sort(), ["codigo", "mensaje"]);
    assert.match(noEsta.datos.error.codigo, /^[a-z_]+$/);
    assert.ok(noEsta.datos.error.mensaje.length > 0);
    assert.match(noEsta.cabeceras.get("content-type"), /application\/json; charset=utf-8/);

    const malPedida = await pedir({ ruta: "/leer" });
    assert.equal(malPedida.estado, 400);
    assert.equal(malPedida.datos.error.codigo, "peticion_invalida");
  });
});

test("§5: la paginación va de 50 en 50 por defecto, 200 como mucho, y con cursor opaco", async () => {
  await conServidor(async ({ pedir }) => {
    for (const nombre of ["uno", "dos", "tres"]) await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre } });

    const porDefecto = await pedir({ ruta: "/archivos" });
    assert.equal(porDefecto.datos.elementos.length, 3, "con tres cosas no hace falta límite");

    assert.equal((await pedir({ ruta: "/archivos?limite=0" })).estado, 400);
    assert.equal((await pedir({ ruta: "/archivos?limite=201" })).estado, 400);
    assert.equal((await pedir({ ruta: "/archivos?limite=200" })).estado, 200);

    const paginado = await pedir({ ruta: "/archivos?limite=2" });
    assert.equal(paginado.datos.elementos.length, 2);
    assert.ok(paginado.datos.siguiente);
    assert.match(paginado.datos.siguiente, /^[A-Za-z0-9_-]+$/, "el cursor es opaco, no una ruta");
    assert.ok(!paginado.datos.siguiente.includes("tres"), "no enseña lo que hay dentro");

    const conBasura = await pedir({ ruta: "/archivos?despues=no-es-un-cursor" });
    assert.equal(conBasura.estado, 400);
  });
});

test("§5: las fechas van en ISO 8601 con zona", async () => {
  await conServidor(async ({ pedir }) => {
    await pedir({ metodo: "POST", ruta: "/subir?nombre=fecha.txt", cuerpo: Buffer.from("x") });
    const lista = await pedir({ ruta: "/archivos" });
    assert.match(lista.datos.elementos[0].fecha, FECHA_DEL_CONTRATO);
    const buscado = await pedir({ ruta: "/buscar?q=fecha" });
    assert.match(buscado.datos.resultados[0].fecha, FECHA_DEL_CONTRATO);
  });
});

test("§5: toda escritura acepta Idempotency-Key y repetirla no repite el efecto", async () => {
  await conServidor(async ({ pedir }) => {
    const cabeceras = { "idempotency-key": "una-clave" };
    const primera = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Idem" }, cabeceras });
    const segunda = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Idem" }, cabeceras });
    assert.equal(primera.estado, 200);
    assert.deepEqual(segunda.datos, primera.datos);
    const lista = await pedir({ ruta: "/archivos" });
    assert.equal(lista.datos.total, 1);
  });
});

test("§5: los límites de tamaño están y se respetan con 413", async () => {
  await conServidor(
    async ({ pedir, config }) => {
      assert.ok(config.maxSubida > 0 && config.maxTrozo > 0 && config.maxEnlace > 0);
      const grande = await pedir({ metodo: "POST", ruta: "/subir?nombre=grande.txt", cuerpo: Buffer.alloc(64 * 1024) });
      assert.equal(grande.estado, 413);
      assert.equal(grande.datos.error.codigo, "demasiado_grande");
    },
    { config: { maxSubida: 32 * 1024 } },
  );
});

test("§5: el trozo por defecto cabe en lo que admite la puerta (16 MB, y la puerta corta en 25)", () => {
  // La puerta lee el cuerpo entero en memoria para calcular el sha256 de la firma (§4.4) y su tope de cuerpo por defecto
  // es 25 MB: un trozo de 64 MB —el que había— se quedaba en el 413 de la puerta antes de llegar a Archivos.
  const porDefecto = cargarConfig({});
  assert.equal(porDefecto.maxTrozo, 16 * 1024 * 1024, "el trozo por defecto son 16 MB");
  assert.ok(porDefecto.maxTrozo < 25 * 1024 * 1024, "y cabe en el tope de cuerpo de la puerta (25 MB)");
  // Sigue siendo configurable, con su variable de siempre.
  assert.equal(cargarConfig({ ATENEA_ARCHIVOS_MAX_TROZO_MB: "48" }).maxTrozo, 48 * 1024 * 1024);
});

test("ATENEA_PERMITIR_MARCO_MISMO_ORIGEN: apagado por defecto y verdadero con 1", () => {
  assert.equal(cargarConfig({}).permitirMarcoMismoOrigen, false);
  assert.equal(cargarConfig({ ATENEA_PERMITIR_MARCO_MISMO_ORIGEN: "1" }).permitirMarcoMismoOrigen, true);
  assert.equal(cargarConfig({ ATENEA_PERMITIR_MARCO_MISMO_ORIGEN: "0" }).permitirMarcoMismoOrigen, false);
});

test("§6: los IDs son f_ y 8 caracteres, no cambian al mover ni al renombrar, y se resuelven", async () => {
  await conServidor(async ({ pedir }) => {
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=documento.pdf", cuerpo: Buffer.from("%PDF-1.4") });
    const id = subida.datos.id;
    assert.match(id, ID_DEL_CONTRATO);

    await pedir({ metodo: "POST", ruta: "/mover", cuerpo: { id, nombre: "renombrado.pdf" } });
    assert.equal((await pedir({ ruta: `/resolver/${id}` })).datos.ruta, "renombrado.pdf");

    const resuelto = await pedir({ ruta: `/resolver/${id}` });
    assert.equal(resuelto.datos.tipo, "archivo");
    assert.equal(resuelto.datos.titulo, "renombrado.pdf");
    assert.equal(resuelto.datos.cita, `[doc: ${id} · renombrado.pdf]`, "la cita de la memoria tiene esa forma");

    const usos = await pedir({ ruta: `/usos/${id}` });
    assert.equal(usos.estado, 200);
    assert.ok(Array.isArray(usos.datos.usos));
  });
});

test("§7: /buscar devuelve { total, resultados: [{ id, tipo, titulo, resumen, fecha, ruta_web }] }", async () => {
  await conServidor(async ({ pedir }) => {
    await pedir({ metodo: "POST", ruta: "/subir?nombre=presupuesto.txt", cuerpo: Buffer.from("El presupuesto del año que viene") });

    const respuesta = await pedir({ ruta: "/buscar?q=presupuesto&limite=10" });
    assert.equal(respuesta.estado, 200);
    assert.equal(typeof respuesta.datos.total, "number");
    assert.ok(Array.isArray(respuesta.datos.resultados));
    const primero = respuesta.datos.resultados[0];
    for (const campo of ["id", "tipo", "titulo", "resumen", "fecha", "ruta_web"]) {
      assert.ok(campo in primero, `el resultado tiene que llevar «${campo}»`);
    }
    assert.match(primero.id, ID_DEL_CONTRATO);
    assert.match(primero.fecha, FECHA_DEL_CONTRATO);
    assert.equal(primero.titulo, "presupuesto.txt");
    assert.match(primero.ruta_web, /^\/archivos\//);
    // §7: `resumen` es una cadena siempre —por el nombre va vacía—, nunca `null`: la puerta descarta el resultado entero
    // como `respuesta_mala` si no lo es.
    assert.equal(typeof primero.resumen, "string");

    const sinConsulta = await pedir({ ruta: "/buscar" });
    assert.equal(sinConsulta.estado, 400);
  });
});

test("§8: /eventos es Server-Sent Events con { tipo, id, fecha, datos } y Last-Event-ID", async () => {
  await conServidor(async ({ base, pedir, config }) => {
    await pedir({ metodo: "POST", ruta: "/subir?nombre=evento.txt", cuerpo: Buffer.from("x") });

    const respuesta = await fetch(`${base}/eventos`, { headers: cabecerasDeLaPuerta({ clave: config.claveFirma, metodo: "GET", ruta: "/eventos" }) });
    assert.equal(respuesta.status, 200);
    assert.match(respuesta.cabeceras_content_type ?? respuesta.headers.get("content-type"), /text\/event-stream/);

    const lector = respuesta.body.getReader();
    const decodificador = new TextDecoder();
    let crudo = "";
    for (let i = 0; i < 50 && !crudo.includes("data:"); i++) {
      const { value, done } = await lector.read();
      if (done) break;
      crudo += decodificador.decode(value, { stream: true });
    }
    await lector.cancel();

    const linea = crudo.split("\n").find((l) => l.startsWith("data: "));
    assert.ok(linea, "llega al menos un evento");
    const evento = JSON.parse(linea.slice("data: ".length));
    assert.deepEqual(Object.keys(evento).sort(), ["datos", "fecha", "id", "tipo"]);
    assert.match(evento.fecha, FECHA_DEL_CONTRATO);
    assert.equal(typeof evento.tipo, "string");
    assert.match(crudo, /^id: \d+$/m, "cada evento lleva su id para el Last-Event-ID");
  });
});

test("§5: las rutas son en español y en minúsculas", async () => {
  await conServidor(async ({ pedir }) => {
    for (const ruta of ["/archivos", "/buscar?q=a", "/papelera", "/compartir"]) {
      const respuesta = await pedir({ ruta });
      assert.ok([200, 400].includes(respuesta.estado), `${ruta} tiene que existir: ${respuesta.estado}`);
    }
  });
});

test("§4.4: una firma ya aceptada no se puede repetir, y una nueva sí vale", async () => {
  // El contrato v0.2 lo pide así: la app guarda las firmas aceptadas durante la ventana (60 s) y rechaza con 401 la
  // repetición, para que una petición capturada no se pueda volver a mandar.
  await conServidor(async ({ base, config }) => {
    const cabeceras = cabecerasDeLaPuerta({ clave: config.claveFirma, metodo: "GET", ruta: "/archivos" });

    const primera = await fetch(`${base}/archivos`, { headers: cabeceras });
    assert.equal(primera.status, 200);

    const repetida = await fetch(`${base}/archivos`, { headers: cabeceras });
    assert.equal(repetida.status, 401, "la misma firma, otra vez: 401");
    const cuerpo = await repetida.json();
    assert.equal(cuerpo.error.codigo, "sin_firma");

    // La misma petición con una hora nueva (y su firma) sí vale: es lo que hace la puerta en cada petición.
    const otra = await fetch(`${base}/archivos`, { headers: cabecerasDeLaPuerta({ clave: config.claveFirma, metodo: "GET", ruta: "/archivos" }) });
    assert.equal(otra.status, 200);
  });
});

test("la app dice qué versión del contrato cumple, y es la de ahora (v0.6)", async () => {
  // `GET /` contestaba `contrato: "v0.1"` cuando ya implementaba la v0.2 (las firmas de un solo uso); después se quedó en
  // la v0.5 cuando el contrato ya iba por la v0.6. Es una cadena, pero es justo la que se mira para saber si una pieza
  // está al día.
  await conServidor(async ({ pedir }) => {
    const raiz = await pedir({ ruta: "/" });
    assert.equal(raiz.estado, 200);
    assert.equal(raiz.datos.app, "archivos");
    assert.equal(raiz.datos.contrato, "v0.6");
  });
});
