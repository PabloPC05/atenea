// La API de Archivos de punta a punta: por HTTP, en un puerto libre de 127.0.0.1, con la firma de la puerta de verdad.
//
// Aquí se prueba lo que el contrato pide en cada sección: la firma (§4.4), los permisos (§4.4), los IDs (§6), la
// búsqueda (§7), los eventos (§8), la idempotencia y la paginación (§5), los enlaces y lo público.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ahoraIso, msAIso } from "../src/tiempo.mjs";
import { cabecerasAnonimas, cabecerasDeLaPuerta, conServidor, docxConTexto, escribir, pdfConTexto, zipConEntradas } from "./apoyo.mjs";

test("sin la firma de la puerta no se hace nada: 401 con el error del contrato", async () => {
  await conServidor(async ({ base, pedir }) => {
    const sinFirma = await fetch(`${base}/archivos`);
    assert.equal(sinFirma.status, 401);
    const cuerpo = await sinFirma.json();
    assert.equal(cuerpo.error.codigo, "sin_firma");
    assert.ok(cuerpo.error.mensaje.length > 0, "el error lleva una frase en español");

    const ajena = await pedir({ ruta: "/archivos", firmaMal: true });
    assert.equal(ajena.estado, 401, "una firma con otra clave no vale");

    const tarde = await pedir({ ruta: "/archivos", hora: Date.now() - 120_000 });
    assert.equal(tarde.estado, 401, "una firma de hace dos minutos no vale");

    const bien = await pedir({ ruta: "/archivos" });
    assert.equal(bien.estado, 200);
    assert.equal(bien.datos.carpeta, "");
  });
});

test("/salud no pide firma y no dice nada de nadie", async () => {
  // El sistema que vigila el servicio no tiene sesión ni firma: `/salud` contesta, y solo dice que está vivo. Antes
  // contaba el índice (`total`, `enPapelera`, `sinHash`, `ultimoEscaneo`): cosas de la instalación que cambian solas y
  // que su propia documentación decía que no salían de aquí (contrato §3).
  await conServidor(async ({ base, pedir, config, indice }) => {
    escribir(config.raiz, "Universidad/tasa.pdf", "%PDF-1.4\nuna tasa\n");
    await indice.escanear();

    const respuesta = await fetch(`${base}/salud`);
    assert.equal(respuesta.status, 200);
    const datos = await respuesta.json();
    assert.deepEqual(Object.keys(datos).sort(), ["app", "estado", "version"], "solo dice que está vivo");
    assert.equal(datos.estado, "bien");
    assert.equal(datos.app, "archivos");
    assert.ok(!JSON.stringify(datos).includes("archivos/"), "no cuenta rutas de nadie");

    // Y no se inmuta cuando el índice cambia: mover algo a la papelera no se nota desde fuera.
    const documento = await pedir({ ruta: "/id?ruta=Universidad/tasa.pdf" });
    await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { id: documento.datos.id } });
    assert.deepEqual(await (await fetch(`${base}/salud`)).json(), datos, "ni el total ni la papelera salen por aquí");
  });
});

test("/salud solo se mira con GET o HEAD: otro método es un 405", async () => {
  // `docs/API.md` dice «Solo `GET /salud`» y, sin embargo, un `POST` contestaba 200 con el mismo JSON. Se mira el método
  // como en `/ver/<id>`: lo que no sea una lectura es un 405 del contrato, y sin decir nada del índice.
  await conServidor(async ({ base }) => {
    for (const metodo of ["POST", "PUT", "PATCH", "DELETE"]) {
      const respuesta = await fetch(`${base}/salud`, { method: metodo });
      assert.equal(respuesta.status, 405, `${metodo} /salud no es una lectura de la salud`);
      const cuerpo = await respuesta.json();
      assert.equal(cuerpo.error.codigo, "metodo_no_vale");
    }

    // Y las lecturas siguen como estaban: `GET` con su JSON y `HEAD` con su código y sin cuerpo.
    const leida = await fetch(`${base}/salud`);
    assert.equal(leida.status, 200);
    assert.deepEqual(Object.keys((await leida.json()) ?? {}).sort(), ["app", "estado", "version"]);
    const cabeza = await fetch(`${base}/salud`, { method: "HEAD" });
    assert.equal(cabeza.status, 200);
    assert.equal(await cabeza.text(), "");
  });
});

test("la web también va firmada: sin firma, 401, y con la de lo anónimo, se sirve (§3)", async () => {
  // El §3 dice que los servidores de las apps **solo aceptan peticiones firmadas por la puerta**, y que la única
  // excepción es `/salud`. Las rutas de la web no estaban en esa lista: se servían sin firma y era
  // `X-Atenea-Ruta-Original` (que no va firmada) la que decidía «esto es la web». La puerta firma también lo anónimo
  // —sujeto `anonimo`, sin permisos—, así que la página de un enlace y su hoja llegan firmadas como todo lo demás.
  const carpetaWeb = mkdtempSync(join(tmpdir(), "atenea-web-firma-"));
  escribir(carpetaWeb, "index.html", '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Archivos</title></head><body><div id="raiz"></div></body></html>');
  escribir(carpetaWeb, "estaticos/index-abc123.js", "console.log('web');");
  escribir(carpetaWeb, "compartido.css", ":root { --acento: #2d5f4f; }");
  try {
    await conServidor(
      async ({ base, pedir, config }) => {
        const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=tasa.pdf", cuerpo: pdfConTexto("la tasa") });
        const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id: subida.datos.id, usos: 3, caduca: 3600 } });
        assert.equal(enlace.estado, 200);
        const token = enlace.datos.token;

        /** Lo que pide un navegador detrás de la puerta: la ruta de la web y la cabecera con la que se entró. */
        const deLaWeb = [
          ["/", "/archivos/"],
          ["/index.html", "/archivos/index.html"],
          ["/estaticos/index-abc123.js", "/archivos/estaticos/index-abc123.js"],
          ["/compartido.css", "/archivos/compartido.css"],
          ["/tasa.pdf", "/archivos/tasa.pdf"],
          [`/compartido/${token}`, `/archivos/compartido/${token}`],
          [`/compartido/${token}`, `/api/v1/archivos/compartido/${token}`],
          ["/compartido/compartido.css", `/archivos/compartido/compartido.css`],
        ];

        // Sin firma, ni un byte de la web: 401 con el error del contrato.
        for (const [ruta, original] of deLaWeb) {
          const sinFirma = await fetch(`${base}${ruta}`, { headers: { accept: "text/html", "x-atenea-ruta-original": original } });
          assert.equal(sinFirma.status, 401, `«${original}» sin firma no se sirve`);
          assert.equal((await sinFirma.json()).error.codigo, "sin_firma");
        }

        // Con la firma de la sesión (lo que hace la puerta con la web), todo se sirve como siempre.
        for (const [ruta, original] of deLaWeb) {
          const conSesion = await pedir({ ruta, cabeceras: { accept: "text/html", "x-atenea-ruta-original": original } });
          assert.equal(conSesion.estado, 200, `«${original}» con firma sí`);
        }
        assert.match((await pedir({ ruta: "/", cabeceras: { "x-atenea-ruta-original": "/archivos/" } })).texto, /<base href="\/archivos\/">/);
        const estatico = await pedir({ ruta: "/estaticos/index-abc123.js", cabeceras: { accept: "text/javascript", "x-atenea-ruta-original": "/archivos/estaticos/index-abc123.js" } });
        assert.equal(estatico.cabeceras.get("content-type"), "text/javascript; charset=utf-8", "el estático, con su tipo");

        // Y con la firma de lo anónimo —sujeto `anonimo`, sin permisos, que es lo que manda la puerta en una ruta
        // pública— el enlace se ve igual, que es lo que hace falta para abrirlo sin sesión.
        const anonima = await pedir({ ruta: `/compartido/${token}`, sujeto: "anonimo", permisos: "", cabeceras: { accept: "text/html" } });
        assert.equal(anonima.estado, 200, "la puerta firma lo público con `anonimo` y hay que aceptarlo");
        assert.match(anonima.texto, /tasa\.pdf/);
        const hojaAnonima = await pedir({ ruta: "/compartido/compartido.css", sujeto: "anonimo", permisos: "", cabeceras: { accept: "text/css" } });
        assert.equal(hojaAnonima.estado, 200);
        assert.equal(hojaAnonima.cabeceras.get("content-type"), "text/css; charset=utf-8");

        // Pero lo anónimo no lee nada: sin permisos, la API y la vista previa son un 403.
        for (const ruta of ["/archivos", `/ver/${enlace.datos.documento}`]) {
          const sinPermiso = await pedir({ ruta, sujeto: "anonimo", permisos: "" });
          assert.equal(sinPermiso.estado, 403, `«${ruta}» no se le enseña a lo anónimo`);
          assert.equal(sinPermiso.datos.error.codigo, "sin_permiso");
        }

        // Y una firma de `anonimo` **con** permisos no se acepta: la puerta no le da ninguno a lo anónimo.
        const regalada = await pedir({ ruta: `/compartido/${token}`, sujeto: "anonimo", permisos: "leer" });
        assert.equal(regalada.estado, 401);
        assert.equal(regalada.datos.error.codigo, "sin_firma");
      },
      { config: { web: carpetaWeb } },
    );
  } finally {
    rmSync(carpetaWeb, { recursive: true, force: true });
  }
});

test("la vista previa se mira con GET o HEAD: otro método es un 405", async () => {
  // El bloque de `/ver/<id>` no miraba el método: `POST /ver/<id>` firmado y con «leer» devolvía los bytes del
  // documento. Un documento se lee con GET (o se pregunta por él con HEAD), y lo demás se dice.
  await conServidor(async ({ pedir }) => {
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=tasa.pdf", cuerpo: pdfConTexto("la tasa") });
    const id = subida.datos.id;

    for (const metodo of ["POST", "PUT", "DELETE", "PATCH"]) {
      const respuesta = await pedir({ metodo, ruta: `/ver/${id}` });
      assert.equal(respuesta.estado, 405, `${metodo} /ver/<id> no es una lectura`);
      assert.equal(respuesta.datos.error.codigo, "metodo_no_vale");
      assert.ok(!respuesta.texto.includes("%PDF-"), "y no se lleva el documento");
    }

    for (const metodo of ["GET", "HEAD"]) {
      const respuesta = await pedir({ metodo, ruta: `/ver/${id}` });
      assert.equal(respuesta.estado, 200, `${metodo} /ver/<id> sí`);
    }
  });
});

test("los permisos: con «leer» no se escribe, y «gestionar» incluye los otros dos", async () => {
  await conServidor(async ({ pedir }) => {
    const soloLectura = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Nueva" }, permisos: "leer" });
    assert.equal(soloLectura.estado, 403);
    assert.equal(soloLectura.datos.error.codigo, "sin_permiso");

    const lector = await pedir({ ruta: "/archivos", permisos: "leer" });
    assert.equal(lector.estado, 200);

    const soloEnviar = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Otra" }, permisos: "enviar" });
    assert.equal(soloEnviar.estado, 403, "«enviar» no lleva escribir");

    const jefe = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Sí" }, permisos: "gestionar" });
    assert.equal(jefe.estado, 200);
    assert.equal(jefe.datos.ruta, "Sí");

    // Compartir necesita «enviar».
    const enlacesConLeer = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { ruta: "Sí" }, permisos: "leer" });
    assert.equal(enlacesConLeer.estado, 403);
  });
});

test("subir, listar, encontrar, leer y descargar un archivo de texto", async () => {
  await conServidor(async ({ pedir, indice }) => {
    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Universidad" } });
    const subida = await pedir({
      metodo: "POST",
      ruta: "/subir?carpeta=Universidad&nombre=apuntes.txt",
      cuerpo: Buffer.from("Los apuntes de la asignatura", "utf8"),
    });
    assert.equal(subida.estado, 200);
    assert.match(subida.datos.id, /^f_[0-9a-hjkmnp-tv-z]{8}$/);
    assert.equal(subida.datos.ruta, "Universidad/apuntes.txt");

    const lista = await pedir({ ruta: "/archivos?carpeta=Universidad" });
    assert.equal(lista.estado, 200);
    assert.equal(lista.datos.total, 1);
    assert.equal(lista.datos.elementos[0].id, subida.datos.id);
    assert.equal(lista.datos.elementos[0].tipo, "archivo");

    const encontrado = await pedir({ ruta: `/buscar?q=apuntes` });
    assert.equal(encontrado.estado, 200);
    assert.equal(encontrado.datos.total, 1);
    assert.equal(encontrado.datos.resultados[0].id, subida.datos.id);
    assert.equal(encontrado.datos.resultados[0].tipo, "archivo");
    assert.equal(encontrado.datos.resultados[0].ruta_web, "/archivos/Universidad/apuntes.txt");
    assert.ok(encontrado.datos.resultados[0].fecha.includes("T"));

    const leido = await pedir({ ruta: `/leer?id=${subida.datos.id}` });
    assert.equal(leido.estado, 200);
    assert.equal(leido.datos.texto, "Los apuntes de la asignatura");
    assert.equal(leido.datos.total, 28);

    await indice.escanear();
    const descarga = await pedir({ ruta: "/descargar?id=" + subida.datos.id });
    assert.equal(descarga.estado, 200);
    assert.equal(descarga.texto, "Los apuntes de la asignatura");
    assert.match(descarga.cabeceras.get("content-disposition"), /attachment; filename="apuntes.txt"/);
    assert.match(descarga.cabeceras.get("content-type"), /text\/plain/);
  });
});

test("la búsqueda mira dentro del texto de los documentos, y dice en qué acertó", async () => {
  await conServidor(async ({ pedir }) => {
    const texto = await pedir({ metodo: "POST", ruta: "/subir?nombre=carta.txt", cuerpo: Buffer.from("Querida Ana: el torneo de ajedrez empieza el martes.", "utf8") });
    assert.equal(texto.estado, 200);
    await pedir({ metodo: "POST", ruta: "/subir?nombre=otra.txt", cuerpo: Buffer.from("Esto no habla de nada parecido.", "utf8") });

    const porNombre = await pedir({ ruta: "/buscar?q=carta" });
    assert.equal(porNombre.datos.total, 1);
    assert.equal(porNombre.datos.resultados[0].en, "nombre");
    // El `resumen` es siempre una cadena: por el nombre no hay texto que resumir y va vacío. Con `null`, la puerta y la
    // batería de conformidad descartan el resultado entero como `respuesta_mala` (§7).
    assert.equal(typeof porNombre.datos.resultados[0].resumen, "string");
    assert.equal(porNombre.datos.resultados[0].resumen, "");

    const porTexto = await pedir({ ruta: "/buscar?q=ajedrez" });
    assert.equal(porTexto.datos.total, 1, "la palabra solo está dentro del documento");
    assert.equal(porTexto.datos.resultados[0].id, texto.datos.id);
    assert.equal(porTexto.datos.resultados[0].en, "texto");
    assert.match(porTexto.datos.resultados[0].resumen, /ajedrez/);

    const sinContenido = await pedir({ ruta: "/buscar?q=ajedrez&contenido=0" });
    assert.equal(sinContenido.datos.total, 0, "con contenido=0 solo se mira el nombre");

    // La búsqueda no distingue mayúsculas ni acentos: «ÁNA» encuentra «Ana» dentro del texto.
    const acentos = await pedir({ ruta: "/buscar?q=%C3%81NA" });
    assert.equal(acentos.datos.total, 1);
    assert.equal(acentos.datos.resultados[0].en, "texto");
  });
});

test("la búsqueda quita acentos y mayúsculas, como se escribe", async () => {
  await conServidor(async ({ pedir }) => {
    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Universidad" } });
    await pedir({ metodo: "POST", ruta: "/subir?carpeta=Universidad&nombre=Matrícula.pdf", cuerpo: pdfConTexto("tasa") });
    const sinAcento = await pedir({ ruta: "/buscar?q=matricula" });
    assert.equal(sinAcento.datos.total, 1);
    const conAcentoMayuscula = await pedir({ ruta: "/buscar?q=MATRÍCULA" });
    assert.equal(conAcentoMayuscula.datos.total, 1);
  });
});

test("el texto de un PDF y de un Word (con pdftotext y unzip)", async (t) => {
  await conServidor(async ({ pedir, indice, config }) => {
    const pdf = await pedir({ metodo: "POST", ruta: "/subir?nombre=tramite.pdf", cuerpo: pdfConTexto("Certificado de notas") });
    assert.equal(pdf.estado, 200);
    const leidoPdf = await pedir({ ruta: `/leer?id=${pdf.datos.id}` });
    if (leidoPdf.estado === 422) {
      t.diagnostic("sin pdftotext en esta máquina: la respuesta es 422 y no se comprueba el texto del PDF");
      assert.match(leidoPdf.datos.error.mensaje, /pdftotext|poppler/);
    } else {
      assert.equal(leidoPdf.estado, 200);
      assert.match(leidoPdf.datos.texto, /Certificado de notas/);
      const buscado = await pedir({ ruta: "/buscar?q=certificado" });
      assert.ok(buscado.datos.resultados.some((r) => r.id === pdf.datos.id));
    }

    const docx = await pedir({ metodo: "POST", ruta: "/subir?nombre=memoria.docx", cuerpo: docxConTexto("La memoria del proyecto") });
    assert.equal(docx.estado, 200);
    const leidoDocx = await pedir({ ruta: `/leer?id=${docx.datos.id}` });
    assert.equal(leidoDocx.estado, 200, JSON.stringify(leidoDocx.datos));
    assert.match(leidoDocx.datos.texto, /La memoria del proyecto/);
    assert.ok(indice.porId(docx.datos.id));
    // El Word se lee de una copia (el descriptor no lo puede abrir `unzip`), y la copia se borra al terminar.
    const copias = join(config.raiz, ".atenea", "lectura");
    assert.deepEqual(existsSync(copias) ? readdirSync(copias) : [], [], "no se queda ninguna copia a medias");
  });
});

test("las carpetas: crear, listar antes las carpetas, y paginar de dos en dos", async () => {
  await conServidor(async ({ pedir }) => {
    for (const nombre of ["alfa", "beta", "gamma"]) {
      const creada = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre } });
      assert.equal(creada.estado, 200);
      assert.equal(creada.datos.ruta, nombre);
    }
    const repetida = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "alfa" } });
    assert.equal(repetida.estado, 409);
    assert.equal(repetida.datos.error.codigo, "conflicto");

    const primera = await pedir({ ruta: "/archivos?limite=2" });
    assert.equal(primera.datos.total, 3);
    assert.equal(primera.datos.elementos.length, 2);
    assert.ok(primera.datos.siguiente, "dice por dónde seguir");
    assert.deepEqual(
      primera.datos.elementos.map((e) => e.titulo),
      ["alfa", "beta"],
    );

    const segunda = await pedir({ ruta: `/archivos?limite=2&despues=${encodeURIComponent(primera.datos.siguiente)}` });
    assert.equal(segunda.datos.elementos.length, 1);
    assert.equal(segunda.datos.elementos[0].titulo, "gamma");
    assert.equal(segunda.datos.siguiente, null);
  });
});

test("mover conserva el ID, copiar da uno nuevo, y la papelera lo devuelve con su ID", async () => {
  await conServidor(async ({ pedir }) => {
    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Universidad" } });
    const subida = await pedir({ metodo: "POST", ruta: "/subir?carpeta=Universidad&nombre=tema1.txt", cuerpo: Buffer.from("tema uno") });
    const id = subida.datos.id;
    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { carpeta: "Universidad", nombre: "Archivados" } });

    const movido = await pedir({ metodo: "POST", ruta: "/mover", cuerpo: { id, carpeta: "Universidad/Archivados", nombre: "tema-uno.txt" } });
    assert.equal(movido.estado, 200);
    assert.equal(movido.datos.ruta, "Universidad/Archivados/tema-uno.txt");
    assert.equal(movido.datos.id, id, "mover no cambia el ID");

    const copiado = await pedir({ metodo: "POST", ruta: "/copiar", cuerpo: { id, nombre: "copia.txt" } });
    assert.equal(copiado.estado, 200);
    assert.notEqual(copiado.datos.id, id);

    const aLaPapelera = await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { id } });
    assert.equal(aLaPapelera.estado, 200);
    assert.equal(aLaPapelera.datos.id, id);

    const lista = await pedir({ ruta: "/papelera" });
    assert.equal(lista.datos.total, 1);
    assert.equal(lista.datos.elementos[0].ruta, "Universidad/Archivados/tema-uno.txt");
    assert.ok(Date.parse(lista.datos.elementos[0].caduca) > Date.now());

    const leidoMuerto = await pedir({ ruta: `/leer?id=${id}` });
    assert.equal(leidoMuerto.estado, 409, "lo que está en la papelera no se lee");

    const vuelto = await pedir({ metodo: "POST", ruta: "/recuperar", cuerpo: { id } });
    assert.equal(vuelto.estado, 200);
    assert.equal(vuelto.datos.ruta, "Universidad/Archivados/tema-uno.txt");

    const leido = await pedir({ ruta: `/leer?id=${id}` });
    assert.equal(leido.estado, 200);
    assert.equal(leido.datos.texto, "tema uno");
  });
});

test("recientes: los vivos por fecha de modificación, paginados y sin lo excluido ni la papelera", async () => {
  await conServidor(async ({ pedir, config, indice }) => {
    const viejo = await pedir({ metodo: "POST", ruta: "/subir?nombre=viejo.txt", cuerpo: Buffer.from("viejo") });
    const nuevo = await pedir({ metodo: "POST", ruta: "/subir?nombre=nuevo.txt", cuerpo: Buffer.from("nuevo") });
    const borrado = await pedir({ metodo: "POST", ruta: "/subir?nombre=borrado.txt", cuerpo: Buffer.from("borrado") });
    assert.equal(viejo.estado, 200);
    assert.equal(nuevo.estado, 200);
    assert.equal(borrado.estado, 200);
    // Fechas a mano, para que el orden no dependa del reloj de la prueba.
    utimesSync(join(config.raiz, "viejo.txt"), new Date("2026-11-01T10:00:00Z"), new Date("2026-11-01T10:00:00Z"));
    utimesSync(join(config.raiz, "nuevo.txt"), new Date("2026-11-03T10:00:00Z"), new Date("2026-11-03T10:00:00Z"));
    utimesSync(join(config.raiz, "borrado.txt"), new Date("2026-11-02T10:00:00Z"), new Date("2026-11-02T10:00:00Z"));
    // Lo excluido no entra, y un enlace tampoco.
    escribir(config.raiz, "node_modules/ignorado.txt", "no");
    symlinkSync(join(config.raiz, "nuevo.txt"), join(config.raiz, "enlace.txt"));
    await indice.escanear();
    await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { id: borrado.datos.id } });

    const primera = await pedir({ ruta: "/recientes?limite=1" });
    assert.equal(primera.estado, 200);
    assert.equal(primera.datos.total, 2);
    assert.deepEqual(primera.datos.elementos.map((e) => e.ruta), ["nuevo.txt"]);
    assert.match(primera.datos.elementos[0].id, /^f_[0-9a-hjkmnp-tv-z]{8}$/);
    assert.equal(primera.datos.elementos[0].ruta_web, "/archivos/nuevo.txt");
    assert.ok(primera.datos.siguiente, "debe decir por dónde seguir");

    const segunda = await pedir({ ruta: `/recientes?limite=1&despues=${encodeURIComponent(primera.datos.siguiente)}` });
    assert.equal(segunda.estado, 200);
    assert.deepEqual(segunda.datos.elementos.map((e) => e.ruta), ["viejo.txt"]);
    assert.equal(segunda.datos.siguiente, null);

    const soloLeer = await pedir({ ruta: "/recientes", permisos: "leer" });
    assert.equal(soloLeer.estado, 200);
    const sinPermiso = await pedir({ ruta: "/recientes", permisos: "otro" });
    assert.equal(sinPermiso.estado, 403);
  });
});

test("recientes: con el mismo mtimeNs desempata por ruta en un orden estable al paginar", async () => {
  await conServidor(async ({ pedir, config, indice }) => {
    // Nombres que ordenan distinto con `localeCompare("es")` que por código Unicode: mayúsculas, minúsculas y tildes.
    const nombres = ["a.txt", "A.txt", "Á.txt", "á.txt", "Z.txt"];
    const fecha = new Date("2026-12-01T12:00:00Z");
    for (const nombre of nombres) {
      escribir(config.raiz, nombre, "x");
      utimesSync(join(config.raiz, nombre), fecha, fecha);
    }
    await indice.escanear();
    assert.equal(new Set(indice.vivos().map((f) => f.mtimeNs)).size, 1, "la prueba necesita el mismo mtimeNs");

    const vistos = [];
    let despues = null;
    for (let vueltas = 0; vueltas < 10; vueltas++) {
      const ruta = `/recientes?limite=1${despues === null ? "" : `&despues=${encodeURIComponent(despues)}`}`;
      const respuesta = await pedir({ ruta });
      assert.equal(respuesta.estado, 200);
      assert.equal(respuesta.datos.total, nombres.length);
      assert.equal(respuesta.datos.elementos.length, 1, `la página ${vueltas} tiene que traer un solo elemento`);
      vistos.push(respuesta.datos.elementos[0].ruta);
      despues = respuesta.datos.siguiente;
      if (despues === null) break;
    }
    assert.deepEqual(vistos, ["A.txt", "Z.txt", "a.txt", "Á.txt", "á.txt"]);
    assert.equal(new Set(vistos).size, nombres.length, "no se repite ni se salta ninguno");
  });
});

test("vaciar la papelera: borrado definitivo, conteo, idempotencia y sin permiso no hace nada", async () => {
  await conServidor(async ({ pedir, config }) => {
    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Vieja" } });
    const uno = await pedir({ metodo: "POST", ruta: "/subir?nombre=uno.txt", cuerpo: Buffer.from("uno") });
    const dos = await pedir({ metodo: "POST", ruta: "/subir?nombre=dos.txt", cuerpo: Buffer.from("dos") });
    await pedir({ metodo: "POST", ruta: "/subir?carpeta=Vieja&nombre=dentro.txt", cuerpo: Buffer.from("dentro") });
    await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { id: uno.datos.id } });
    await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { id: dos.datos.id } });
    await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { ruta: "Vieja" } });
    assert.equal((await pedir({ ruta: "/papelera" })).datos.total, 3);

    const sinPermiso = await pedir({ metodo: "DELETE", ruta: "/papelera", permisos: "leer" });
    assert.equal(sinPermiso.estado, 403);
    assert.equal((await pedir({ ruta: "/papelera" })).datos.total, 3, "sin permiso no se borra nada");

    const vaciado = await pedir({ metodo: "DELETE", ruta: "/papelera" });
    assert.equal(vaciado.estado, 200);
    assert.equal(vaciado.datos.eliminados, 3);
    assert.equal((await pedir({ ruta: "/papelera" })).datos.total, 0);
    assert.deepEqual(readdirSync(join(config.raiz, ".atenea", "papelera")), [], "la carpeta de la papelera queda vacía");
    for (const doc of [uno, dos]) {
      assert.equal((await pedir({ ruta: `/resolver/${doc.datos.id}` })).estado, 404, "la fila del archivo se va del índice");
      assert.equal(existsSync(join(config.raiz, doc.datos.ruta)), false);
    }
    assert.equal(existsSync(join(config.raiz, "Vieja")), false, "lo de la carpeta tirada no vuelve");

    // Idempotencia: la misma clave devuelve el mismo conteo y no vacía lo que se tiró después.
    const tercero = await pedir({ metodo: "POST", ruta: "/subir?nombre=tres.txt", cuerpo: Buffer.from("tres") });
    await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { id: tercero.datos.id } });
    const conClave = await pedir({ metodo: "DELETE", ruta: "/papelera", cabeceras: { "idempotency-key": "vaciar-1" } });
    assert.equal(conClave.estado, 200);
    assert.equal(conClave.datos.eliminados, 1);
    const cuarto = await pedir({ metodo: "POST", ruta: "/subir?nombre=cuatro.txt", cuerpo: Buffer.from("cuatro") });
    await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { id: cuarto.datos.id } });
    const repetida = await pedir({ metodo: "DELETE", ruta: "/papelera", cabeceras: { "idempotency-key": "vaciar-1" } });
    assert.equal(repetida.estado, 200);
    assert.equal(repetida.datos.eliminados, 1);
    assert.equal(repetida.cabeceras.get("idempotent-replayed"), "true");
    assert.equal((await pedir({ ruta: "/papelera" })).datos.total, 1, "lo tirado después sigue en la papelera");
  });
});

test("id, ruta, resolver y usos (§6)", async () => {
  await conServidor(async ({ pedir }) => {
    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Carpeta" } });
    const subida = await pedir({ metodo: "POST", ruta: "/subir?carpeta=Carpeta&nombre=archivo.pdf", cuerpo: Buffer.from("%PDF-1.4 falso") });
    const id = subida.datos.id;

    const porRuta = await pedir({ ruta: "/id?ruta=Carpeta/archivo.pdf" });
    assert.equal(porRuta.estado, 200);
    assert.equal(porRuta.datos.id, id);

    const porId = await pedir({ ruta: `/ruta?id=${id}` });
    assert.equal(porId.datos.ruta, "Carpeta/archivo.pdf");

    const resuelto = await pedir({ ruta: `/resolver/${id}` });
    assert.equal(resuelto.estado, 200);
    assert.equal(resuelto.datos.id, id);
    assert.equal(resuelto.datos.cita, `[doc: ${id} · Carpeta/archivo.pdf]`);
    assert.equal(resuelto.datos.titulo, "archivo.pdf");

    const usos = await pedir({ ruta: `/usos/${id}` });
    assert.equal(usos.estado, 200);
    assert.deepEqual(usos.datos.usos, [], "de momento vacío: lo dará la memoria");

    const carpeta = await pedir({ ruta: "/id?ruta=Carpeta" });
    assert.equal(carpeta.estado, 422, "las carpetas no tienen ID");
    assert.match(carpeta.datos.error.mensaje, /carpeta/i);

    const noEsta = await pedir({ ruta: "/resolver/f_00000000" });
    assert.equal(noEsta.estado, 404);
    assert.equal(noEsta.datos.error.codigo, "no_encontrado");
  });
});

test("los enlaces: se gastan una vez, caducan, se revocan y se sirven con la firma de lo anónimo", async () => {
  await conServidor(async ({ pedir }) => {
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=compartido.txt", cuerpo: Buffer.from("solo para quien tenga el enlace") });
    const id = subida.datos.id;

    const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id } });
    assert.equal(enlace.estado, 200);
    assert.equal(enlace.datos.usos, 1, "de un solo uso por defecto");
    assert.match(enlace.datos.url, /^https:\/\/atenea\.ejemplo\.com\/api\/v1\/archivos\/compartido\/[A-Za-z0-9_-]{43}$/);
    const rutaPublica = new URL(enlace.datos.url).pathname;

    // Firmada como lo anónimo, que es lo que manda la puerta: el token es la credencial.
    const descarga = await pedir({ ruta: rutaPublica, sujeto: "anonimo", permisos: "" });
    assert.equal(descarga.estado, 200);
    assert.equal(descarga.texto, "solo para quien tenga el enlace");

    const segunda = await pedir({ ruta: rutaPublica, sujeto: "anonimo", permisos: "" });
    assert.equal(segunda.estado, 404, "un enlace de un solo uso no vale dos veces");

    // Un HEAD no gasta el uso.
    const otro = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id } });
    const rutaOtro = new URL(otro.datos.url).pathname;
    const cabeza = await pedir({ metodo: "HEAD", ruta: rutaOtro, sujeto: "anonimo", permisos: "" });
    assert.equal(cabeza.estado, 200);
    const despuesDelHead = await pedir({ ruta: rutaOtro, sujeto: "anonimo", permisos: "" });
    assert.equal(despuesDelHead.estado, 200, "el HEAD no se lo ha gastado");

    // Revocar: la siguiente ya no vale.
    const tercero = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id } });
    const revocado = await pedir({ metodo: "DELETE", ruta: `/compartir/${tercero.datos.id}` });
    assert.equal(revocado.estado, 200);
    assert.notEqual(revocado.datos.revocado, null);
    const yaNo = await pedir({ ruta: new URL(tercero.datos.url).pathname, sujeto: "anonimo", permisos: "" });
    assert.equal(yaNo.estado, 404);

    // Uno corto (un minuto) sigue valiendo: el que caduca se prueba en su propio caso.
    const corto = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id, caduca: 60 } });
    const todaviaVale = await pedir({ ruta: new URL(corto.datos.url).pathname, sujeto: "anonimo", permisos: "" });
    assert.equal(todaviaVale.estado, 200, "todavía le queda tiempo");

    // El token no se puede inventar.
    const inventado = await pedir({ ruta: `/api/v1/archivos/compartido/${"a".repeat(43)}`, sujeto: "anonimo", permisos: "" });
    assert.equal(inventado.estado, 404);
  });
});

test("un enlace que caduca de verdad deja de valer", async () => {
  await conServidor(async ({ pedir, base, indice }) => {
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=caduca.txt", cuerpo: Buffer.from("x") });
    const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id: subida.datos.id, caduca: 60 } });
    // Se hace pasar el tiempo: el enlace caducó hace un minuto.
    indice.bd.prepare("UPDATE enlaces SET caduca = ? WHERE id = ?").run(new Date(Date.now() - 60_000).toISOString(), enlace.datos.id);
    const respuesta = await pedir({ ruta: new URL(enlace.datos.url).pathname, sujeto: "anonimo", permisos: "" });
    assert.equal(respuesta.estado, 404);
    assert.match(respuesta.datos.error.mensaje, /caducado/);
  });
});

test("un enlace de subida recibe el archivo firmado como lo anónimo, y se gasta", async () => {
  await conServidor(async ({ pedir }) => {
    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Recibidos" } });
    const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { tipo: "subida", carpeta: "Recibidos", nombre: "desde-fuera.txt" } });
    assert.equal(enlace.estado, 200);
    const rutaPublica = new URL(enlace.datos.url).pathname;

    const subida = await pedir({ metodo: "PUT", ruta: rutaPublica, cuerpo: Buffer.from("lo que llega de fuera"), sujeto: "anonimo", permisos: "" });
    assert.equal(subida.estado, 201);
    assert.equal(subida.datos.ruta, "Recibidos/desde-fuera.txt");

    const leido = await pedir({ ruta: "/leer?ruta=Recibidos/desde-fuera.txt" });
    assert.equal(leido.datos.texto, "lo que llega de fuera");

    const otraVez = await pedir({ metodo: "PUT", ruta: rutaPublica, cuerpo: Buffer.from("otra cosa"), sujeto: "anonimo", permisos: "" });
    assert.equal(otraVez.estado, 404, "un enlace de subida de un solo uso");
  });
});

test("la subida por un enlace público va con la firma de lo anónimo y con su propio tope", async () => {
  // Dos cosas de la mezcla con la fase 1: el cuerpo de una subida pública se lee **antes** de comprobar la firma (su
  // sha256 va en la firma, así que hay que tenerlo), y su tope es el del enlace (`maxEnlace`), no el de la API
  // (`maxSubida`). Con los dos números cambiados, un cuerpo que la API acepta no lo acepta un enlace; y sin firma no se
  // escribe nada, aunque el cuerpo se haya leído.
  await conServidor(
    async ({ pedir, base, config }) => {
      const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { tipo: "subida", carpeta: "", nombre: "desde-fuera.bin" } });
      assert.equal(enlace.estado, 200);
      const rutaPublica = new URL(enlace.datos.url).pathname;
      const enSuSitio = () => existsSync(join(config.raiz, "desde-fuera.bin"));

      // Sin la firma de la puerta (lo público llega firmado como `anonimo`, §3) no se escribe nada.
      const cuerpo = Buffer.alloc(2 * 1024 * 1024, 7);
      const sinFirma = await fetch(`${base}${rutaPublica}`, { method: "PUT", body: cuerpo });
      assert.equal(sinFirma.status, 401);
      assert.equal((await sinFirma.json()).error.codigo, "sin_firma");
      assert.equal(enSuSitio(), false, "y no queda nada escrito en la raíz");

      // Firmada, pero por encima del tope del enlace (y por debajo del de la API): 413 sin gastar el uso.
      const grande = await pedir({ metodo: "PUT", ruta: rutaPublica, cuerpo, sujeto: "anonimo", permisos: "" });
      assert.equal(grande.estado, 413);
      assert.equal(grande.datos.error.codigo, "demasiado_grande");
      assert.equal(enSuSitio(), false, "ni un archivo a medias en la raíz");

      // Lo que cabe en el tope del enlace entra, y el enlace sigue valiendo (el 413 no se lo gastó).
      const bien = await pedir({ metodo: "PUT", ruta: rutaPublica, cuerpo: Buffer.from("lo que sí cabe"), sujeto: "anonimo", permisos: "" });
      assert.equal(bien.estado, 201);
      assert.equal(bien.datos.ruta, "desde-fuera.bin");
      assert.equal(readFileSync(join(config.raiz, "desde-fuera.bin"), "utf8"), "lo que sí cabe");
    },
    { config: { maxEnlace: 1024 * 1024, maxSubida: 8 * 1024 * 1024 } },
  );
});

test("la subida por trozos se puede cortar y seguir, y no admite un trozo fuera de sitio", async () => {
  await conServidor(async ({ pedir }) => {
    const parte1 = "Los primeros bytes. ".repeat(40);
    const parte2 = "Y los últimos. ".repeat(40);
    const total = Buffer.byteLength(parte1) + Buffer.byteLength(parte2);

    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Grande" } });
    const preparada = await pedir({ metodo: "POST", ruta: "/subidas", cuerpo: { carpeta: "Grande", nombre: "varios.txt", bytes: total } });
    assert.equal(preparada.estado, 200);
    assert.equal(preparada.datos.recibidos, 0);
    const id = preparada.datos.id;

    const uno = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=0`, cuerpo: Buffer.from(parte1) });
    assert.equal(uno.estado, 200);
    assert.equal(uno.datos.recibidos, Buffer.byteLength(parte1));
    assert.equal(uno.datos.completo, false);

    const fueraDeSitio = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=${Buffer.byteLength(parte1) + 10}`, cuerpo: Buffer.from("x") });
    assert.equal(fueraDeSitio.estado, 409, "un trozo que no va donde toca no se escribe");
    assert.match(fueraDeSitio.datos.error.mensaje, /desde=/);

    const dos = await pedir({ metodo: "PUT", ruta: `/subidas/${id}/trozos?desde=${Buffer.byteLength(parte1)}`, cuerpo: Buffer.from(parte2) });
    assert.equal(dos.estado, 200);
    assert.equal(dos.datos.completo, true);

    const cerrada = await pedir({ metodo: "POST", ruta: `/subidas/${id}/cerrar` });
    assert.equal(cerrada.estado, 200);
    assert.equal(cerrada.datos.ruta, "Grande/varios.txt");
    assert.equal(cerrada.datos.tamano, total);

    const leido = await pedir({ ruta: `/leer?ruta=Grande/varios.txt` });
    assert.equal(leido.datos.texto, parte1 + parte2);
  });
});

test("lo que pasa del límite se rechaza con 413, y lo que no cabe en JSON también", async () => {
  await conServidor(
    async ({ pedir }) => {
      const grande = await pedir({ metodo: "POST", ruta: "/subir?nombre=demasiado.txt", cuerpo: Buffer.alloc(64 * 1024) });
      assert.equal(grande.estado, 413);
      assert.equal(grande.datos.error.codigo, "demasiado_grande");

      const json = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "x".repeat(2 * 1024 * 1024) } });
      assert.equal(json.estado, 413);
    },
    { config: { maxSubida: 32 * 1024 } },
  );
});

test("la idempotencia: la misma clave no repite el efecto, y la misma clave con otra petición no vale", async () => {
  await conServidor(async ({ pedir }) => {
    const primera = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Una" }, cabeceras: { "idempotency-key": "clave-1" } });
    assert.equal(primera.estado, 200);

    const repetida = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Una" }, cabeceras: { "idempotency-key": "clave-1" } });
    assert.equal(repetida.estado, 200);
    assert.deepEqual(repetida.datos, primera.datos, "la misma respuesta");
    assert.equal(repetida.cabeceras.get("idempotent-replayed"), "true");

    const lista = await pedir({ ruta: "/archivos" });
    assert.equal(lista.datos.total, 1, "no se ha creado dos veces");

    const otraCosa = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Dos" }, cabeceras: { "idempotency-key": "clave-1" } });
    assert.equal(otraCosa.estado, 409, "la misma clave con otra petición es un error, no la respuesta de la otra");
    assert.match(otraCosa.datos.error.mensaje, /Idempotency-Key/);
  });
});

test("la idempotencia también vale para una subida: reintentar no sube el archivo dos veces", async () => {
  await conServidor(async ({ pedir }) => {
    const cuerpo = Buffer.from("una sola vez");
    const primera = await pedir({ metodo: "POST", ruta: "/subir?nombre=unico.txt", cuerpo, cabeceras: { "idempotency-key": "subida-1" } });
    assert.equal(primera.estado, 200);
    const segunda = await pedir({ metodo: "POST", ruta: "/subir?nombre=unico.txt", cuerpo, cabeceras: { "idempotency-key": "subida-1" } });
    assert.equal(segunda.estado, 200);
    assert.equal(segunda.datos.ruta, primera.datos.ruta);
    const lista = await pedir({ ruta: "/archivos" });
    assert.equal(lista.datos.total, 1);
  });
});

test("las dos formas de la ruta valen: con el prefijo de la app y sin él", async () => {
  await conServidor(async ({ pedir }) => {
    const sinPrefijo = await pedir({ ruta: "/archivos" });
    assert.equal(sinPrefijo.estado, 200);
    const conPrefijo = await pedir({ ruta: "/api/v1/archivos/archivos" });
    assert.equal(conPrefijo.estado, 200);
    assert.equal(conPrefijo.datos.carpeta, "");
    const laRaiz = await pedir({ ruta: "/api/v1/archivos" });
    assert.equal(laRaiz.estado, 200);
    assert.equal(laRaiz.datos.app, "archivos");
  });
});

test("una ruta que no existe da 404 con la forma del contrato, y un método que no vale también se dice", async () => {
  await conServidor(async ({ pedir }) => {
    const noExiste = await pedir({ ruta: "/no-existe" });
    assert.equal(noExiste.estado, 404);
    assert.equal(noExiste.datos.error.codigo, "ruta_desconocida");

    const malMetodo = await pedir({ metodo: "DELETE", ruta: "/archivos" });
    assert.equal(malMetodo.estado, 404);
  });
});

test("los eventos (§8): llegan al flujo y el Last-Event-ID no pierde ninguno", async () => {
  await conServidor(async ({ pedir, base, config }) => {
    // Primero se apunta lo que pasa, para poder reconectar después con Last-Event-ID.
    await pedir({ metodo: "POST", ruta: "/subir?nombre=antes.txt", cuerpo: Buffer.from("uno") });
    await pedir({ metodo: "POST", ruta: "/subir?nombre=antes-2.txt", cuerpo: Buffer.from("dos") });

    const cabeceras = cabecerasDeLaPuerta({ clave: config.claveFirma, metodo: "GET", ruta: "/eventos" });
    const respuesta = await fetch(`${base}/eventos`, { headers: cabeceras });
    assert.equal(respuesta.status, 200);
    assert.match(respuesta.headers.get("content-type"), /text\/event-stream/);

    const lector = respuesta.body.getReader();
    const decodificador = new TextDecoder();
    let recibido = "";
    const leerHasta = async (trozo) => {
      for (let intento = 0; intento < 100; intento++) {
        const { value, done } = await lector.read();
        if (done) break;
        recibido += decodificador.decode(value, { stream: true });
        if (recibido.includes(trozo)) return true;
      }
      return false;
    };
    assert.ok(await leerHasta("archivo_nuevo"), "el flujo repite lo que ya había");
    assert.ok(recibido.includes("antes.txt"));

    const ids = [...recibido.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    const ultimo = Math.max(...ids);
    assert.ok(ultimo > 0);

    await lector.cancel();

    // Reconectar con Last-Event-ID: solo lo que vino después.
    const otra = await fetch(`${base}/eventos`, { headers: { ...cabecerasDeLaPuerta({ clave: config.claveFirma, metodo: "GET", ruta: "/eventos" }), "last-event-id": String(ultimo) } });
    const lector2 = otra.body.getReader();
    let despues = "";
    setTimeout(() => {}, 10);
    // Se pide un archivo nuevo mientras el flujo está abierto.
    await pedir({ metodo: "POST", ruta: "/subir?nombre=despues.txt", cuerpo: Buffer.from("tres") });
    for (let intento = 0; intento < 100; intento++) {
      const { value, done } = await lector2.read();
      if (done) break;
      despues += decodificador.decode(value, { stream: true });
      if (despues.includes("despues.txt")) break;
    }
    assert.ok(despues.includes("despues.txt"), "el evento nuevo llega por el flujo abierto");
    assert.ok(!despues.includes("antes.txt"), "lo que ya se había contado no se repite");
    await lector2.cancel();
  });
});

test("el mismo archivo se llama igual en la base y en el disco, y su sha256 es el del contenido", async () => {
  await conServidor(async ({ pedir, indice, config }) => {
    const contenido = Buffer.from("contenido para el hash");
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=hash.txt", cuerpo: contenido });
    await indice.escanear();
    const fila = indice.porId(subida.datos.id);
    assert.equal(fila.sha256, createHash("sha256").update(contenido).digest("hex"));
    assert.equal(fila.ruta, "hash.txt");
    void config;
  });
});

test("un enlace simbólico a un archivo no saca el servidor de la carpeta raíz", async () => {
  // El confinement de la raíz se hacía comprobando la carpeta padre y luego uniendo el nombre: el último tramo de la
  // ruta nunca pasaba por la comprobación, y `statSync` sigue los enlaces. Con un enlace a un archivo de fuera, `/leer`,
  // `/descargar` y la ruta pública (sin firma) servían el archivo de fuera.
  await conServidor(async ({ pedir, base, indice, enlaces, config }) => {
    const SECRETO = "ESTO-ESTA-FUERA-DE-LA-RAIZ";
    const fuera = join(dirname(config.raiz), "secreto.txt");
    writeFileSync(fuera, SECRETO);
    const enlace = join(config.raiz, "enlace.txt");
    symlinkSync(fuera, enlace);
    // Un enlace a una carpeta de fuera: ese ya se rechazaba, y tiene que seguir rechazándose.
    const fueraDir = join(dirname(config.raiz), "carpeta-de-fuera");
    mkdirSync(fueraDir, { recursive: true });
    writeFileSync(join(fueraDir, "dentro.txt"), SECRETO);
    symlinkSync(fueraDir, join(config.raiz, "carpeta-enlazada"));

    // Las tres rutas que iban de la ruta del usuario al disco.
    for (const ruta of ["/leer?ruta=enlace.txt", "/descargar?ruta=enlace.txt", "/id?ruta=enlace.txt"]) {
      const respuesta = await pedir({ ruta });
      assert.equal(respuesta.estado, 400, `${ruta} no puede seguir un enlace simbólico`);
      assert.ok(!respuesta.texto.includes(SECRETO), `${ruta} no puede devolver el archivo de fuera`);
    }
    const carpeta = await pedir({ ruta: "/archivos?carpeta=carpeta-enlazada" });
    assert.equal(carpeta.estado, 400, "una carpeta enlazada tampoco se lista");

    // La búsqueda por el texto tampoco puede abrir un documento de fuera, aunque el índice tenga su fila.
    indice.bd
      .prepare("INSERT INTO archivos (id, ruta, inodo, tamano, mtime_ns, sha256, creado, visto, borrado, borrado_ruta) VALUES (?, ?, NULL, ?, NULL, NULL, ?, ?, NULL, NULL)")
      .run("f_00000001", "enlace.txt", SECRETO.length, ahoraIso(), ahoraIso());
    const buscado = await pedir({ ruta: "/buscar?q=fuera" });
    assert.equal(buscado.estado, 200);
    assert.equal(buscado.datos.total, 0, "la búsqueda no puede leer lo que hay fuera de la raíz");

    // Y la ruta pública tampoco: con un enlace creado a mano sobre esa ruta, da 404 sin el archivo.
    const token = "t".repeat(43);
    indice.bd
      .prepare("INSERT INTO enlaces (id, token_sha256, tipo, archivo_id, ruta, carpeta, nombre, creado, caduca, usos, usos_hechos) VALUES (?, ?, 'descarga', ?, ?, NULL, ?, ?, ?, 1, 0)")
      .run("e_00000001", enlaces.hashToken(token), "f_00000001", "enlace.txt", "enlace.txt", ahoraIso(), msAIso(Date.now() + 3600 * 1000));
    const publica = await pedir({ ruta: `/compartido/${token}`, sujeto: "anonimo", permisos: "" });
    assert.equal(publica.estado, 404);
    assert.ok(!publica.texto.includes(SECRETO));
  });
});

test("un nombre en NFD (macOS, rsync, Syncthing) se puede leer, descargar y compartir", async () => {
  // `limpiarRuta` pasaba la ruta a NFC y con eso se armaba la del disco. En un disco que no normaliza (Linux, el
  // /var/lib/atenea-archivos de verdad) un nombre en NFD no está en esa ruta: el documento tenía ID —el índice guarda
  // los bytes del disco— pero `/leer`, `/descargar` y el enlace público daban 404. Justo lo que el arreglo de B.2
  // venía a salvar, quedándose a medias.
  await conServidor(async ({ base, pedir, config, indice }) => {
    const enNfd = "cafe\u0301-nfd.txt";
    const enNfc = enNfd.normalize("NFC");
    assert.notEqual(enNfd, enNfc, "el nombre de la prueba tiene que ser otro en NFC (si no, no prueba nada)");
    const contenido = "el café del documento con el nombre en NFD";
    escribir(config.raiz, enNfd, contenido);
    escribir(config.raiz, `${enNfd}-carpeta/dentro.txt`, "lo de dentro");
    await indice.escanear();

    // La búsqueda lo encuentra y da la ruta con los bytes que tiene en el disco.
    const buscado = await pedir({ ruta: `/buscar?q=${encodeURIComponent("café")}` });
    assert.equal(buscado.estado, 200);
    const resultado = buscado.datos.resultados.find((r) => r.ruta === enNfd);
    assert.ok(resultado, "el documento con el nombre en NFD sale en la búsqueda, con su ruta del disco");
    const id = resultado.id;

    // Por la ruta: tal como está en el disco y tal como la teclea una persona (en NFC).
    for (const ruta of [enNfd, enNfc]) {
      const porRuta = await pedir({ ruta: `/id?ruta=${encodeURIComponent(ruta)}` });
      assert.equal(porRuta.estado, 200, `/id con «${ruta}»`);
      assert.equal(porRuta.datos.id, id, `/id con «${ruta}» da el mismo ID`);
      const leido = await pedir({ ruta: `/leer?ruta=${encodeURIComponent(ruta)}` });
      assert.equal(leido.estado, 200, `/leer con «${ruta}»`);
      assert.equal(leido.datos.texto, contenido);
    }

    // Y por el ID: leer, descargar, resolver y compartir.
    const leido = await pedir({ ruta: `/leer?id=${id}` });
    assert.equal(leido.estado, 200, "un documento con ID se tiene que poder leer");
    assert.equal(leido.datos.ruta, enNfd, "y su ruta es la del disco");
    assert.equal(leido.datos.texto, contenido);

    const descargado = await pedir({ ruta: `/descargar?id=${id}` });
    assert.equal(descargado.estado, 200, "y descargar");
    assert.equal(descargado.texto, contenido);
    assert.match(descargado.cabeceras.get("content-disposition"), /caf/);

    const resuelto = await pedir({ ruta: `/resolver/${id}` });
    assert.equal(resuelto.estado, 200);
    assert.equal(resuelto.datos.ruta, enNfd);

    const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id, usos: 2, caduca: 3600 } });
    assert.equal(enlace.estado, 200);
    const publico = await pedir({ ruta: `/compartido/${enlace.datos.token}`, sujeto: "anonimo", permisos: "" });
    assert.equal(publico.estado, 200, "y el enlace público, que es lo que más duele si no");
    assert.equal(publico.texto, contenido);

    // Compartir también por la ruta, y con cualquiera de las dos formas del nombre: era la única ruta que se había
    // quedado sin resolver la del disco, y `docs/API.md` ya decía que pedir en NFC «también vale».
    for (const ruta of [enNfd, enNfc]) {
      const porRuta = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { ruta, usos: 1, caduca: 3600 } });
      assert.equal(porRuta.estado, 200, `compartir por «${ruta}»`);
      assert.equal(porRuta.datos.ruta, enNfd, "el enlace apunta al nombre del disco");
      // Lo público llega **firmado** por la puerta, con sujeto `anonimo` y sin permisos (§3): el servidor no atiende
      // nada sin firma, y el token sigue siendo la credencial. Por eso va por `pedir` y no por un `fetch` a pelo.
      const publicado = await pedir({ ruta: `/compartido/${porRuta.datos.token}`, sujeto: "anonimo", permisos: "" });
      assert.equal(publicado.estado, 200, `y su enlace público, pedido por «${ruta}»`);
      assert.equal(publicado.texto, contenido);
    }

    // Y subir con el nombre en la otra forma no crea un gemelo que se ve igual: se le pone «(1)», como a cualquier
    // nombre ocupado (el residuo 2.5: dos nombres indistinguibles a la vista en la misma carpeta).
    const gemelo = `${enNfc.replace(/\.txt$/, "")} (1).txt`;
    const subida = await pedir({ metodo: "POST", ruta: `/subir?nombre=${encodeURIComponent(enNfc)}`, cuerpo: Buffer.from("otra cosa") });
    assert.equal(subida.estado, 200);
    assert.equal(subida.datos.ruta, gemelo, "no se crea un segundo nombre que se ve igual que el del disco");
    assert.equal(readFileSync(join(config.raiz, enNfd), "utf8"), contenido, "y el del disco no se toca");

    // La carpeta en NFD también se lista y se entra con su nombre en NFC.
    const carpeta = await pedir({ ruta: `/archivos?carpeta=${encodeURIComponent(`${enNfc}-carpeta`)}` });
    assert.equal(carpeta.estado, 200);
    assert.equal(carpeta.datos.carpeta, `${enNfd}-carpeta`, "la carpeta se dice con los bytes del disco");
    assert.equal(carpeta.datos.elementos[0].ruta, `${enNfd}-carpeta/dentro.txt`);
    const dentro = await pedir({ ruta: `/leer?ruta=${encodeURIComponent(`${enNfc}-carpeta/dentro.txt`)}` });
    assert.equal(dentro.estado, 200, "un tramo en NFC y otro en NFD se resuelven por separado");
    assert.equal(dentro.datos.texto, "lo de dentro");
  });
});

test("el listado de un zip dice la ruta del documento, no la del servidor", async () => {
  // Para pasárselo a `unzip`, un zip se leía de una copia en `.atenea/lectura/lectura-…` hecha del descriptor. Su listado
  // enseñaba esa ruta, que además desaparece: lo que se enseña es el documento (el residuo 2.5). Pero se cambió por
  // `abierto.absoluta`, o sea por el camino del servidor (`GET /leer?ruta=paquete.zip` → `Archive: /var/lib/…/paquete.zip`):
  // lo que un cliente puede usar es la ruta del documento, que en la misma respuesta va como `ruta` (§2.2 de la
  // comprobación 3).
  await conServidor(async ({ pedir, config }) => {
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=paquete.zip", cuerpo: zipConEntradas({ "uno.txt": "uno" }) });
    assert.equal(subida.estado, 200);
    const leido = await pedir({ ruta: `/leer?ruta=paquete.zip` });
    assert.equal(leido.estado, 200);
    assert.equal(leido.datos.ruta, "paquete.zip");
    assert.match(leido.datos.texto, /^Archive:\s+paquete\.zip$/m, "el listado dice la ruta del documento");
    assert.ok(!leido.datos.texto.includes(config.raiz), "y ninguna ruta de la instalación del servidor");
    assert.ok(!leido.datos.texto.includes(".atenea"), "ni la carpeta de los metadatos");
    assert.ok(!leido.datos.texto.includes("lectura-"), "ni la copia temporal");
  });
});

test("mover y copiar también con carpetas enteras", async () => {
  // `/mover` y `/copiar` pasaban por `documentoDe`, que exige que la ruta sea un archivo: una carpeta daba 404 aunque
  // `operaciones.mover` y `operaciones.copiar` saben con ellas (y la papelera sí las acepta).
  await conServidor(async ({ pedir }) => {
    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Origen" } });
    await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { nombre: "Destino" } });
    const subida = await pedir({ metodo: "POST", ruta: "/subir?carpeta=Origen&nombre=dentro.txt", cuerpo: Buffer.from("lo de dentro") });
    const id = subida.datos.id;

    const movido = await pedir({ metodo: "POST", ruta: "/mover", cuerpo: { ruta: "Origen", carpeta: "Destino" } });
    assert.equal(movido.estado, 200);
    assert.equal(movido.datos.ruta, "Destino/Origen");
    assert.equal(movido.datos.id, null, "las carpetas no tienen ID");

    // Lo que llevaba dentro sigue vivo, con su ID, en la ruta nueva.
    const dentro = await pedir({ ruta: `/leer?id=${id}` });
    assert.equal(dentro.estado, 200);
    assert.equal(dentro.datos.ruta, "Destino/Origen/dentro.txt");
    assert.equal(dentro.datos.texto, "lo de dentro");

    const copiado = await pedir({ metodo: "POST", ruta: "/copiar", cuerpo: { ruta: "Destino/Origen", nombre: "Copia" } });
    assert.equal(copiado.estado, 200);
    assert.equal(copiado.datos.ruta, "Destino/Copia");
    assert.equal(copiado.datos.tipo, "carpeta");

    const copia = await pedir({ ruta: "/archivos?carpeta=Destino/Copia" });
    assert.equal(copia.datos.total, 1);
    assert.notEqual(copia.datos.elementos[0].id, id, "la copia es un documento nuevo");

    // Y una ruta que no existe sigue siendo un 404, no un 500.
    assert.equal((await pedir({ metodo: "POST", ruta: "/mover", cuerpo: { ruta: "no-existe", carpeta: "Destino" } })).estado, 404);
    assert.equal((await pedir({ metodo: "POST", ruta: "/copiar", cuerpo: {} })).estado, 400);
  });
});

test("el enlace público va por el ID del documento, no por su ruta", async () => {
  // La ruta pública hacía `join(raiz, fila.ruta)` con la ruta guardada al crear el enlace, así que un renombrado dejaba
  // el enlace muerto (aunque el ID no cambie, que es la gracia del ID) y, si otro archivo ocupaba esa ruta, el enlace
  // servía el otro. Tampoco miraba `borrado`: se salvaba porque el archivo ya no estaba en su ruta.
  await conServidor(async ({ pedir, base }) => {
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=original.txt", cuerpo: Buffer.from("el original") });
    const id = subida.datos.id;
    const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id, usos: 5 } });
    const rutaPublica = new URL(enlace.datos.url).pathname;

    // Se renombra: el enlace tiene que seguir valiendo.
    assert.equal((await pedir({ metodo: "POST", ruta: "/mover", cuerpo: { id, nombre: "renombrado.txt" } })).estado, 200);
    const porId = await pedir({ ruta: rutaPublica, sujeto: "anonimo", permisos: "" });
    assert.equal(porId.estado, 200, "el ID no ha cambiado: el enlace sigue siendo suyo");
    assert.equal(porId.texto, "el original");

    // A la papelera, y otro archivo ocupa la ruta vieja: el enlace no puede servir al otro.
    assert.equal((await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { id } })).estado, 200);
    const otro = await pedir({ metodo: "POST", ruta: "/subir?nombre=renombrado.txt", cuerpo: Buffer.from("otro archivo distinto") });
    assert.notEqual(otro.datos.id, id);
    const muerto = await pedir({ ruta: rutaPublica, sujeto: "anonimo", permisos: "" });
    assert.equal(muerto.estado, 404, "está en la papelera: el enlace no vale, aunque su ruta esté ocupada");
    assert.ok(!muerto.texto.includes("otro archivo"));
  });
});

/** Las cabeceras de la respuesta a una petición cruda por un socket (para poder mandar cabeceras sin cuerpo). */
function primeraRespuesta(puerto, texto, { limiteMs = 2500 } = {}) {
  return new Promise((terminar, mal) => {
    const socket = connect({ host: "127.0.0.1", port: puerto });
    let recibido = "";
    const acabar = (error) => {
      clearTimeout(temporizador);
      socket.destroy();
      if (error) mal(error);
      else terminar(recibido);
    };
    const temporizador = setTimeout(() => acabar(new Error("el servidor no contestó: se quedó esperando el cuerpo")), limiteMs);
    socket.on("connect", () => socket.write(texto));
    socket.on("data", (trozo) => {
      recibido += trozo.toString("latin1");
      if (recibido.includes("\r\n\r\n")) acabar();
    });
    socket.on("error", (error) => acabar(error));
  });
}

test("una subida sin firma se rechaza antes de leer el cuerpo, no después de escribirlo entero", async () => {
  // La firma se comprobaba después de volcar el cuerpo a un temporal: un `POST /subir` con `content-length` enorme y
  // una firma basura dejaba al servidor esperando (y escribiendo) el cuerpo entero para contestar 401 al final.
  await conServidor(async ({ servidor }) => {
    const empezado = Date.now();
    const respuesta = await primeraRespuesta(
      servidor.puerto,
      ["POST /subir?nombre=sin-firma.bin HTTP/1.1", "Host: 127.0.0.1", "Content-Length: 900000000", "Connection: close", "", ""].join("\r\n"),
    );
    const tardado = Date.now() - empezado;
    assert.match(respuesta, /^HTTP\/1\.1 401/, "sin las cabeceras de la puerta es un 401 en el acto");
    assert.ok(tardado < 1000, `contestó en ${tardado} ms: no puede esperar al cuerpo`);
  });
});

test("el token de un enlace no queda escrito en la base por la idempotencia", async () => {
  // `POST /compartir` devuelve `{…, url, token}` y la idempotencia guardaba la respuesta entera en la tabla
  // `idempotencia`: el token quedaba en claro 24 h en el fichero de la base, y un volcado daba enlaces vivos, que es
  // justo lo que el PR decía que no pasaba.
  await conServidor(async ({ pedir, indice, config }) => {
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=con-enlace.txt", cuerpo: Buffer.from("x") });
    const cabeceras = { "idempotency-key": "clave-del-enlace" };
    const primero = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id: subida.datos.id }, cabeceras });
    assert.equal(primero.estado, 200);
    const token = primero.datos.token;
    assert.ok(token && token.length >= 40);

    // Ni en la tabla de idempotencia…
    const guardada = indice.bd.prepare("SELECT respuesta FROM idempotencia WHERE clave = ?").get("clave-del-enlace");
    assert.ok(guardada, "la respuesta se sigue guardando");
    assert.ok(!guardada.respuesta.includes(token), "el token no puede estar en la respuesta guardada");
    assert.ok(!guardada.respuesta.includes(primero.datos.url), "ni la url con el token dentro");

    // …ni en el fichero de la base (con su -wal, que es donde va lo que aún no se ha volcado).
    const enDisco = [config.indice, `${config.indice}-wal`].filter((ruta) => existsSync(ruta)).map((ruta) => readFileSync(ruta).toString("latin1")).join("");
    assert.ok(!enDisco.includes(token), "el token no puede estar en el fichero de la base");

    // Y repetir la clave mientras el servidor sigue en marcha devuelve el mismo enlace, con su token.
    const segundo = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id: subida.datos.id }, cabeceras });
    assert.equal(segundo.estado, 200);
    assert.equal(segundo.datos.token, token, "el reintento recibe el mismo token");
    assert.equal(segundo.datos.id, primero.datos.id);
  });
});

test("una búsqueda dentro del texto deja contestar a /salud mientras trabaja", async () => {
  // `extraerTexto` es síncrono (`readFileSync`) y la búsqueda abría hasta 200 documentos de hasta 5 MB en el bucle del
  // proceso: con 240 MB de documentos, `/salud` (que no pide firma) esperaba ~750 ms, y con él las descargas, los
  // eventos y las subidas. Lo dispara `leer`, el permiso más bajo. Ahora se cede el bucle entre documento y documento.
  await conServidor(async ({ pedir, config, indice, base }) => {
    const relleno = "lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(18000); // ~1 MB
    for (let i = 0; i < 40; i++) escribir(config.raiz, `relleno/relleno-${i}.txt`, relleno);
    // El índice al día antes de medir: lo que se mide es la búsqueda, no el escaneo.
    await indice.escanear();

    let busquedaAcabada = false;
    const busqueda = pedir({ ruta: "/buscar?q=no-esta-en-ningun-documento" }).then((respuesta) => {
      busquedaAcabada = true;
      return respuesta;
    });

    // Con la búsqueda en marcha, /salud tiene que poder contestar (que es lo que no hacía).
    await new Promise((listo) => setTimeout(listo, 10));
    const salud = await fetch(`${base}/salud`);
    assert.equal(salud.status, 200);
    assert.equal(busquedaAcabada, false, "la búsqueda no puede quedarse con el proceso hasta terminar");

    const respuesta = await busqueda;
    assert.equal(respuesta.estado, 200);
    assert.equal(respuesta.datos.total, 0);
  });
});

test("la ruta pública se llama /compartido y /publico sigue valiendo; un token roto es 404, no 500", async () => {
  // §3 (v0.3): lo público de Archivos es `/compartido/<token>`. Se mantiene `/publico/` como alias para lo que ya
  // estuviera publicado. Y `/compartido/%zz` no es un token: un 404, no un 500 con su traza en el registro.
  await conServidor(async ({ pedir, base }) => {
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=alias.txt", cuerpo: Buffer.from("por los dos nombres") });
    const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id: subida.datos.id, usos: 2 } });
    const token = enlace.datos.token;

    const porCompartido = await pedir({ ruta: `/compartido/${token}`, sujeto: "anonimo", permisos: "" });
    assert.equal(porCompartido.estado, 200);
    const porPublico = await pedir({ ruta: `/publico/${token}`, sujeto: "anonimo", permisos: "" });
    assert.equal(porPublico.estado, 200, "el nombre viejo sigue valiendo");

    // Y con la cabecera que manda un navegador, que es la que hace que la web pinte la página del enlace: un `%zz` es
    // la página de «este enlace no vale», nunca un 500.
    for (const ruta of ["/compartido/%zz", "/publico/%zz"]) {
      const rota = await pedir({ ruta, sujeto: "anonimo", permisos: "" });
      assert.equal(rota.estado, 404, `${ruta} no es un token`);
      assert.equal(rota.datos.error.codigo, "no_encontrado");

      const navegador = await pedir({
        ruta,
        sujeto: "anonimo",
        permisos: "",
        cabeceras: { accept: "text/html,application/xhtml+xml", "x-atenea-ruta-original": `/api/v1/archivos${ruta}` },
      });
      assert.equal(navegador.estado, 404, `${ruta} en el navegador tampoco es un 500`);
      assert.match(navegador.texto, /Este enlace no vale/);
    }

    // La vista previa con un ID mal codificado, firmada: 404 y no un 500.
    const vistaRota = await pedir({ ruta: "/ver/%zz", permisos: "leer" });
    assert.equal(vistaRota.estado, 404);
    assert.equal(vistaRota.datos.error.codigo, "no_encontrado");
  });
});

test("una descarga cortada por el cliente no deja una traza de 500 en el registro", async () => {
  // El corte de una descarga a medias (`ERR_STREAM_PREMATURE_CLOSE`) se trataba como un fallo del servidor y cada corte
  // ensuciaba el registro. Y el uso del enlace se devuelve igual: un corte de red no gasta un enlace de un solo uso.
  const errores = [];
  const original = console.error;
  console.error = (...argumentos) => errores.push(argumentos.join(" "));
  try {
    await conServidor(async ({ pedir, base, config }) => {
      const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=corte.bin", cuerpo: Buffer.alloc(8 * 1024 * 1024, 0x61) });
      const enlace = await pedir({ metodo: "POST", ruta: "/compartir", cuerpo: { id: subida.datos.id } });
      const rutaPublica = new URL(enlace.datos.url).pathname;

      const respuesta = await fetch(`${base}${rutaPublica}`, { headers: cabecerasAnonimas({ clave: config.claveFirma, ruta: rutaPublica }) });
      const lector = respuesta.body.getReader();
      await lector.read(); // se lee un trozo y se corta, como un navegador que se cierra
      await lector.cancel();
      await new Promise((listo) => setTimeout(listo, 100));

      const trazadas = errores.filter((linea) => linea.includes("ERR_STREAM_PREMATURE_CLOSE") || linea.includes("Error ["));
      assert.deepEqual(trazadas, [], "un corte del cliente no es un 500 del servidor");

      // El enlace no se ha gastado con el corte.
      const entera = await fetch(`${base}${rutaPublica}`, { headers: cabecerasAnonimas({ clave: config.claveFirma, ruta: rutaPublica }) });
      assert.equal(entera.status, 200);
      await entera.arrayBuffer();
    });
  } finally {
    console.error = original;
  }
});

test("el listado de una carpeta dice si se ha truncado, y un nombre raro no rompe el Content-Disposition", async () => {
  await conServidor(async ({ pedir }) => {
    const subida = await pedir({ metodo: "POST", ruta: `/subir?nombre=${encodeURIComponent("informe' (1).txt")}`, cuerpo: Buffer.from("x") });
    assert.equal(subida.estado, 200);

    const lista = await pedir({ ruta: "/archivos" });
    assert.equal(lista.datos.truncado, false, "con pocas cosas no se trunca, y lo dice");

    const descarga = await pedir({ ruta: `/descargar?id=${subida.datos.id}` });
    const disposicion = descarga.cabeceras.get("content-disposition");
    // RFC 5987: `'`, `(`, `)` y `*` no son `attr-char` y tienen que ir escapados.
    assert.ok(!/[()']/.test(disposicion.split("filename*=UTF-8''")[1]), `el filename* va escapado: ${disposicion}`);
    assert.match(disposicion, /filename\*=UTF-8''informe%27%20%281%29\.txt/);
  });
});

test("los eventos tienen un tope de conexiones por sujeto", async () => {
  // `/eventos` es SSE: una conexión no se cierra sola. Sin tope, un cliente con un bucle deja al servidor con las que
  // quiera abiertas.
  await conServidor(
    async ({ base, config }) => {
      // Abrir es tener las cabeceras: no se espera a un evento (el primer latido tarda 25 s).
      const abrir = async () => {
        const respuesta = await fetch(`${base}/eventos`, { headers: cabecerasDeLaPuerta({ clave: config.claveFirma, metodo: "GET", ruta: "/eventos" }) });
        return { respuesta, cuerpo: respuesta.status === 200 ? respuesta.body : null };
      };

      const una = await abrir();
      const dos = await abrir();
      const tres = await abrir();
      assert.equal(una.respuesta.status, 200);
      assert.equal(dos.respuesta.status, 200);
      assert.equal(tres.respuesta.status, 429, "la tercera conexión del mismo sujeto no entra");
      assert.equal((await tres.respuesta.json()).error.codigo, "demasiadas_conexiones");

      // Al cerrar una, vuelve a haber sitio.
      await una.cuerpo.cancel();
      await dos.cuerpo.cancel();
      await new Promise((listo) => setTimeout(listo, 50));
      const otra = await abrir();
      assert.equal(otra.respuesta.status, 200);
      await otra.cuerpo.cancel();
    },
    { config: { eventosMaximos: 2 } },
  );
});
