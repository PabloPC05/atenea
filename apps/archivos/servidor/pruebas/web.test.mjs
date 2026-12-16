// La web que sirve el servidor: el index.html con su `<base>`, los estáticos, la vista previa de un documento y la
// página de un enlace para compartir.
//
// No hay índice de verdad aquí: se le pasa uno de mentira con lo justo (un documento y un enlace), para probar esta
// parte sola. Lo demás de la API se prueba en `api.test.mjs`.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { CSP, CSP_MISMO_ORIGEN, CSP_VISTA_PREVIA, crearWeb, fechaLegible, portadaValida, tamanoLegible } from "../src/web.mjs";
import { conServidor, pdfConTexto } from "./apoyo.mjs";

/** Una carpeta temporal propia de la prueba (se borra al terminar). */
function temporal(prefijo = "atenea-web-") {
  return mkdtempSync(join(tmpdir(), prefijo));
}

/** Escribe un archivo (creando sus carpetas) y devuelve su ruta absoluta. */
function escribir(raiz, rel, contenido) {
  const absoluta = join(raiz, rel);
  mkdirSync(dirname(absoluta), { recursive: true });
  writeFileSync(absoluta, contenido);
  return absoluta;
}

/** La carpeta raíz de los documentos de las pruebas (fuera de la web) y la de la web construida. */
const raizDocumentos = temporal("atenea-web-docs-");
const carpetaWeb = temporal("atenea-web-dist-");

escribir(carpetaWeb, "index.html", '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Archivos</title></head><body><div id="raiz"></div><script type="module" src="./estaticos/index-abc123.js"></script></body></html>');
escribir(carpetaWeb, "estaticos/index-abc123.js", "console.log('web');");
escribir(carpetaWeb, "icono.svg", "<svg xmlns='http://www.w3.org/2000/svg'></svg>");
escribir(carpetaWeb, "compartido.css", ":root { --fondo: #fbfbfa; --texto: #1d1d1b; --acento: #2d5f4f; } body { background: var(--fondo); }");
escribir(raizDocumentos, "Universidad/tasa.pdf", "%PDF-1.4\nuna tasa\n");
escribir(raizDocumentos, "Universidad/acta.html", "<script>alert(1)</script>");
escribir(raizDocumentos, "secreto.txt", "no se puede servir esto");

/** El índice de mentira: los documentos con su ID y su tamaño, como los daría el de verdad. */
const documentos = new Map([
  ["f_7k2m9xqa", { id: "f_7k2m9xqa", ruta: "Universidad/tasa.pdf", tamano: 18_233, borrado: null }],
  ["f_tasa0pdf", { id: "f_tasa0pdf", ruta: "Universidad/acta.html", tamano: 26, borrado: null }],
  ["f_papelera", { id: "f_papelera", ruta: "Universidad/tasa.pdf", tamano: 18_233, borrado: "2026-11-30T10:00:00Z" }],
  // El documento de `tok-renombrado`, ya en otra ruta, y el que ocupa la ruta que se guardó al crear el enlace.
  ["f_renombra", { id: "f_renombra", ruta: "Universidad/nueva.pdf", tamano: 4096, borrado: null }],
  ["f_ocupante", { id: "f_ocupante", ruta: "Universidad/vieja.pdf", tamano: 48, borrado: null }],
]);

/** Los enlaces de mentira: uno vivo, uno caducado y uno ya gastado. */
const enlaces = new Map([
  ["tok-vivo", { id: "e_uno", tipo: "descarga", archivo_id: "f_7k2m9xqa", ruta: "Universidad/tasa.pdf", carpeta: null, nombre: null, caduca: new Date(Date.now() + 3600_000).toISOString(), usos: 1, usos_hechos: 0, revocado: null }],
  ["tok-caducado", { id: "e_dos", tipo: "descarga", archivo_id: "f_7k2m9xqa", ruta: "Universidad/tasa.pdf", carpeta: null, nombre: null, caduca: "2020-01-01T00:00:00Z", usos: 1, usos_hechos: 0, revocado: null }],
  ["tok-gastado", { id: "e_tres", tipo: "descarga", archivo_id: "f_7k2m9xqa", ruta: "Universidad/tasa.pdf", carpeta: null, nombre: null, caduca: new Date(Date.now() + 3600_000).toISOString(), usos: 1, usos_hechos: 1, revocado: null }],
  ["tok-revocado", { id: "e_cuatro", tipo: "descarga", archivo_id: "f_7k2m9xqa", ruta: "Universidad/tasa.pdf", carpeta: null, nombre: null, caduca: new Date(Date.now() + 3600_000).toISOString(), usos: 1, usos_hechos: 0, revocado: "2026-11-30T10:00:00Z" }],
  ["tok-subida", { id: "e_cinco", tipo: "subida", archivo_id: null, ruta: null, carpeta: "Universidad", nombre: "matricula.pdf", caduca: new Date(Date.now() + 3600_000).toISOString(), usos: 5, usos_hechos: 0, revocado: null }],
  // El documento del enlace está en la papelera: la página se enseña, pero sin tamaño.
  ["tok-papelera", { id: "e_siete", tipo: "descarga", archivo_id: "f_papelera", ruta: "Universidad/tasa.pdf", carpeta: null, nombre: null, caduca: new Date(Date.now() + 3600_000).toISOString(), usos: 1, usos_hechos: 0, revocado: null }],
  // El enlace se creó sobre `Universidad/vieja.pdf`; el documento se renombró y otro archivo ocupa esa ruta.
  ["tok-renombrado", { id: "e_seis", tipo: "descarga", archivo_id: "f_renombra", ruta: "Universidad/vieja.pdf", carpeta: null, nombre: null, caduca: new Date(Date.now() + 3600_000).toISOString(), usos: 1, usos_hechos: 0, revocado: null }],
]);

const indiceFalso = { porId: (id) => documentos.get(id) ?? null };
const enlacesFalsos = { porToken: (token) => enlaces.get(token) ?? null };

/**
 * Un servidor de verdad con la web delante: si `atender` no la atiende, contesta 404 como haría el de la app cuando no
 * hay ninguna ruta. Así se ve también lo que **no** es de la web.
 */
async function montarServidor() {
  const web = crearWeb({ carpeta: carpetaWeb, config: { raiz: raizDocumentos }, indice: indiceFalso, enlaces: enlacesFalsos });
  const servidor = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const metodo = (req.method ?? "GET").toUpperCase();
    web
      .atender(req, res, { metodo, ruta: url.pathname, url })
      .then((atendida) => {
        if (atendida) return;
        res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: { codigo: "ruta_desconocida", mensaje: "No existe la ruta." } }));
      })
      .catch((error) => {
        res.writeHead(error.estado ?? 500, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(error.cuerpo ? error.cuerpo() : { error: { codigo: "error_interno", mensaje: "Algo ha fallado." } }));
      });
  });
  await new Promise((listo) => servidor.listen(0, "127.0.0.1", listo));
  const { port } = servidor.address();
  return {
    base: `http://127.0.0.1:${port}`,
    cerrar: () => new Promise((listo) => servidor.close(listo)),
  };
}

const servidor = await montarServidor();

after(() => {
  servidor.cerrar();
  rmSync(raizDocumentos, { recursive: true, force: true });
  rmSync(carpetaWeb, { recursive: true, force: true });
});

/** Pide algo como lo haría el navegador detrás de la puerta, con la ruta pública original. */
function pedir(ruta, { rutaOriginal = `/archivos${ruta === "/" ? "/" : ruta}`, metodo = "GET", acepta = "text/html", portada } = {}) {
  return fetch(`${servidor.base}${ruta}`, {
    method: metodo,
    headers: { accept: acepta, "x-atenea-ruta-original": rutaOriginal, ...(portada === undefined ? {} : { "x-atenea-portada": portada }) },
    redirect: "manual",
  });
}

test("el index.html va con su <base>, la política de la suite y sin caché", async () => {
  const respuesta = await pedir("/");
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(respuesta.headers.get("content-security-policy"), CSP);
  assert.equal(respuesta.headers.get("x-content-type-options"), "nosniff");
  assert.equal(respuesta.headers.get("referrer-policy"), "same-origin");
  assert.equal(respuesta.headers.get("cache-control"), "no-store");

  const html = await respuesta.text();
  assert.match(html, /<base href="\/archivos\/">/, "los estáticos relativos tienen que cuadrar bajo /archivos/");
  assert.match(html, /index-abc123\.js/, "y el index de la web es el de la construcción");
  assert.ok(html.indexOf("<base") < html.indexOf("index-abc123.js"), "el <base> va antes de los estáticos");
  assert.equal((html.match(/<base /g) ?? []).length, 1, "un solo <base>");
});

test("una ruta honda vuelve a servir la web, para poder recargar el enlace", async () => {
  for (const ruta of ["/Universidad/tasa.pdf", "/Universidad", "/recientes", "/papelera"]) {
    const respuesta = await pedir(ruta);
    assert.equal(respuesta.status, 200, `«${ruta}» tiene que ser la web`);
    const html = await respuesta.text();
    assert.match(html, /<base href="\/archivos\/">/);
  }
});

test("los estáticos se sirven con su tipo, y los de Vite con caché de un año", async () => {
  const js = await pedir("/estaticos/index-abc123.js");
  assert.equal(js.status, 200);
  assert.equal(js.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(js.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(await js.text(), "console.log('web');");

  const icono = await pedir("/icono.svg");
  assert.equal(icono.headers.get("content-type"), "image/svg+xml");
  assert.equal(icono.headers.get("cache-control"), "no-store", "lo que no lleva huella no se guarda");

  // El HEAD dice lo mismo que el GET, sin cuerpo.
  const cabeza = await pedir("/estaticos/index-abc123.js", { metodo: "HEAD" });
  assert.equal(cabeza.status, 200);
  assert.equal(cabeza.headers.get("content-length"), String("console.log('web');".length));
  assert.equal(await cabeza.text(), "");
});

test("no se sale de la carpeta de la web", async () => {
  // `..%2f` se decodifica a `../`: la ruta se rechaza y se sirve la web, nunca el archivo de al lado.
  const respuesta = await pedir("/..%2Fsecreto.txt");
  const cuerpo = await respuesta.text();
  assert.ok(!cuerpo.includes("no se puede servir esto"), "el archivo de fuera de la web no se sirve");
  assert.equal(respuesta.status, 200, "cae en la web (la ruta no existe como página, la decide la web)");
  assert.match(cuerpo, /<base href="\/archivos\/">/);

  const absolutas = await pedir("/estaticos/..%2F..%2Fsecreto.txt");
  assert.ok(!(await absolutas.text()).includes("no se puede servir esto"));
});

test("los estáticos no siguen enlaces simbólicos", async () => {
  // Un enlace simbólico dentro de `web/dist` se servía tal cual (`ln -s /etc/hostname web/dist/fuga.txt` devolvía el
  // archivo de fuera). Ahora lo abre `abrirDentro`, el mismo ayudante que abre un documento: `O_NOFOLLOW` y el
  // descriptor comprobado.
  const deFuera = escribir(raizDocumentos, "de-fuera.txt", "esto no se sirve desde la web");
  const carpetaDeFuera = join(raizDocumentos, "Universidad");
  symlinkSync(deFuera, join(carpetaWeb, "fuga.txt"));
  symlinkSync(carpetaDeFuera, join(carpetaWeb, "carpeta-enlazada"));
  try {
    for (const ruta of ["/fuga.txt", "/carpeta-enlazada/tasa.pdf"]) {
      const cuerpo = await (await pedir(ruta)).text();
      assert.ok(!cuerpo.includes("esto no se sirve desde la web"), `«${ruta}» no puede servir el archivo de fuera`);
      assert.ok(!cuerpo.includes("%PDF-"), `«${ruta}» ni un documento de la carpeta de archivos`);
    }
  } finally {
    rmSync(join(carpetaWeb, "fuga.txt"), { force: true });
    rmSync(join(carpetaWeb, "carpeta-enlazada"), { force: true });
  }

  // Lo que de verdad está en la carpeta se sigue sirviendo.
  const icono = await pedir("/icono.svg");
  assert.equal(icono.status, 200);
  assert.equal(icono.headers.get("content-type"), "image/svg+xml");
});

test("la vista previa y lo que se sabe de la ruta abren por el descriptor, sin seguir un enlace", async () => {
  // `web.mjs` resolvía el archivo de la vista previa y el tipo de una ruta con `absolutaDe`, que la fase 1 quitó de
  // `rutas.mjs` (y sin él el servidor ni arrancaba). Ahora usa las de allí (`abrirDentro`, `lstatDentro`), que comprueban
  // el descriptor y no la ruta: un enlace simbólico donde estaba el documento no sirve el de fuera, ni en la vista
  // previa ni en el `<meta>` del index.html.
  await conServidor(
    async ({ pedir, config }) => {
      const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=tasa.pdf", cuerpo: pdfConTexto("la tasa de matrícula") });
      assert.equal(subida.estado, 200);
      const id = subida.datos.id;

      // Antes, el documento se ve: el PDF en línea y la ruta es un archivo.
      const antes = await pedir({ ruta: `/ver/${id}`, permisos: "leer" });
      assert.equal(antes.estado, 200);
      assert.match(antes.texto, /^%PDF-/);
      const meta = async () =>
        (
          await pedir({
            ruta: "/tasa.pdf",
            cabeceras: { "x-atenea-ruta-original": "/archivos/tasa.pdf", accept: "text/html" },
          })
        ).texto;
      assert.match(await meta(), /<meta name="atenea-que-es" content="archivo">/);

      // Ahora ese nombre es un enlace a un archivo de fuera de la raíz.
      const deFuera = join(config.raiz, "..", "de-fuera.txt");
      writeFileSync(deFuera, "esto no se ve desde la vista previa");
      const suRuta = join(config.raiz, subida.datos.ruta);
      rmSync(suRuta, { force: true });
      symlinkSync(deFuera, suRuta);
      try {
        const despues = await pedir({ ruta: `/ver/${id}`, permisos: "leer" });
        assert.equal(despues.estado, 404, "un enlace no es un documento de la carpeta");
        assert.ok(!despues.texto.includes("esto no se ve"), "ni un byte del archivo de fuera");
        assert.match(await meta(), /<meta name="atenea-que-es" content="nada">/, "y la ruta ya no es un archivo");
      } finally {
        rmSync(suRuta, { force: true });
        rmSync(deFuera, { force: true });
      }
    },
    // La web construida de la prueba, para que el index.html exista y se le pueda poner el `<meta>`.
    { config: { web: carpetaWeb } },
  );
});

test("permitirMarcoMismoOrigen cambia la CSP de las páginas HTML a frame-ancestors self y solo con la opción", async () => {
  // Por defecto la app no se deja enmarcar por nadie.
  assert.match(CSP, /; frame-ancestors 'none'$/);
  assert.match(CSP_MISMO_ORIGEN, /; frame-ancestors 'self'$/);
  assert.equal(CSP_MISMO_ORIGEN, CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));

  const web = crearWeb({
    carpeta: carpetaWeb,
    config: { raiz: raizDocumentos, permitirMarcoMismoOrigen: true },
    indice: indiceFalso,
    enlaces: enlacesFalsos,
  });
  const servidor = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    web.atender(req, res, { metodo: "GET", ruta: url.pathname, url }).then((atendida) => {
      if (!atendida) res.writeHead(404).end();
    });
  });
  await new Promise((listo) => servidor.listen(0, "127.0.0.1", listo));
  const { port } = servidor.address();
  try {
    const respuesta = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { "x-atenea-ruta-original": "/archivos/", accept: "text/html" },
    });
    assert.equal(respuesta.status, 200);
    assert.equal(respuesta.headers.get("content-security-policy"), CSP_MISMO_ORIGEN);
    assert.match(respuesta.headers.get("content-security-policy"), /frame-ancestors 'self'/);
    assert.equal(respuesta.headers.get("x-frame-options"), null);
  } finally {
    await new Promise((listo) => servidor.close(listo));
  }
});

test("lo que no viene por la web no se toca: la API sigue a lo suyo", async () => {
  // La API lista una carpeta en `/archivos` (sin prefijo). Con la cabecera de la puerta de la API, no es de la web.
  const api = await fetch(`${servidor.base}/archivos?carpeta=Universidad`, { headers: { "x-atenea-ruta-original": "/api/v1/archivos/archivos?carpeta=Universidad" } });
  assert.equal(api.status, 404, "sin la cabecera de la web, la web no contesta");
  assert.equal((await api.json()).error.codigo, "ruta_desconocida");

  // Y `/archivos` a pelo tampoco: es la ruta de la API que lista una carpeta.
  const pelo = await fetch(`${servidor.base}/archivos`);
  assert.equal(pelo.status, 404);

  // Una escritura no es de la web, aunque llegue por su prefijo.
  const escritura = await pedir("/Universidad", { metodo: "POST" });
  assert.equal(escritura.status, 404);
});

test("la página de un enlace se enseña en su ruta canónica, /compartido/<token>", async () => {
  // La canónica es la que da la API al crear el enlace (`/api/v1/archivos/compartido/<token>`), así que el navegador
  // llega aquí por `/compartido/<token>` y, entrada por la web, por `/archivos/compartido/<token>`.
  for (const [ruta, original] of [
    ["/compartido/tok-vivo", "/api/v1/archivos/compartido/tok-vivo"],
    ["/compartido/tok-vivo", "/archivos/compartido/tok-vivo"],
  ]) {
    const pagina = await pedir(ruta, { rutaOriginal: original, acepta: "text/html,application/xhtml+xml" });
    assert.equal(pagina.status, 200, `${original} tiene que dar la página`);
    assert.equal(pagina.headers.get("content-disposition"), null, "la página no es la descarga");
    const html = await pagina.text();
    assert.match(html, /<h1>tasa\.pdf<\/h1>/, `el nombre del documento (${original})`);
    assert.match(html, /B · un archivo compartido contigo/, "el tamaño");
    assert.match(html, /href="\?descargar=1"/, "el botón de descargar");
    assert.match(html, /href="\.\/compartido\.css"/, "la hoja de la suite, que también se ve sin sesión");
    assert.ok(!html.includes("<base href"), "la página pública no es el index.html de la web");
  }

  // El alias de la primera versión sigue valiendo.
  const alias = await pedir("/publico/tok-vivo", { rutaOriginal: "/api/v1/archivos/publico/tok-vivo", acepta: "text/html" });
  assert.equal(alias.status, 200);
  assert.match(await alias.text(), /<h1>tasa\.pdf<\/h1>/);
});

test("la página del enlace mira el documento por su ID, no por la ruta que se guardó", async () => {
  // El enlace es del documento (§6), no de su ruta: si se renombra, la página tiene que seguir enseñando el nombre y el
  // tamaño del suyo, y si otro archivo ocupa la ruta vieja, no puede enseñar el del otro (que es lo que hacía: 48 B con
  // el nombre del enlace). La descarga ya iba por el ID (`documentoDelEnlace`); la página se había quedado con la ruta.
  const pagina = await pedir("/compartido/tok-renombrado", { rutaOriginal: "/archivos/compartido/tok-renombrado", acepta: "text/html" });
  assert.equal(pagina.status, 200);
  const html = await pagina.text();
  assert.match(html, /<h1>nueva\.pdf<\/h1>/, "el nombre del documento, el de ahora");
  assert.match(html, /4 KB · un archivo compartido contigo/, "y su tamaño, el del índice");
  assert.ok(!html.includes("vieja.pdf"), "la ruta que se guardó no se enseña");
  assert.ok(!html.includes("48 B"), "ni el tamaño del archivo que ocupa esa ruta ahora");

  // Un documento en la papelera no tiene tamaño que enseñar (la descarga dirá que no está).
  const enPapelera = await pedir("/compartido/tok-papelera", { rutaOriginal: "/archivos/compartido/tok-papelera", acepta: "text/html" });
  assert.equal(enPapelera.status, 200);
  assert.match(await enPapelera.text(), /Un archivo compartido contigo\./);
});

test("el index.html dice lo que ya se sabe de la ruta, y un estático que falta es un 404", async () => {
  // Una dirección (`/archivos/<ruta>`) no distingue una carpeta de un archivo, y preguntarlo por la API deja un 422 en
  // la consola cada vez que se recarga una carpeta. El servidor ya lo sabe: lo dice en un `<meta>` del `index.html`.
  for (const [ruta, tipo] of [
    ["/", "carpeta"],
    ["/Universidad", "carpeta"],
    ["/Universidad/tasa.pdf", "archivo"],
    ["/no-existe", "nada"],
  ]) {
    const html = await (await pedir(ruta)).text();
    assert.match(html, new RegExp(`<meta name="atenea-que-es" content="${tipo}">`), `«${ruta}» es ${tipo}`);
  }

  // Un estático que no está es un 404 (hallazgo G): un módulo a medias desplegado no puede llegar como HTML.
  const falta = await pedir("/estaticos/no-existe.js");
  assert.equal(falta.status, 404);
  assert.equal((await falta.json()).error.codigo, "no_encontrado");

  // Y uno que sí está, se sirve aunque su nombre venga codificado (`%20`): antes se buscaba el nombre crudo en el disco.
  escribir(carpetaWeb, "con espacio.js", "console.log('con espacios');");
  try {
    for (const ruta of ["/con espacio.js", "/con%20espacio.js"]) {
      const respuesta = await pedir(ruta, { acepta: "text/javascript" });
      assert.equal(respuesta.status, 200, `«${ruta}» es un estático`);
      assert.equal(respuesta.headers.get("content-type"), "text/javascript; charset=utf-8");
      assert.equal(await respuesta.text(), "console.log('con espacios');");
    }
  } finally {
    rmSync(join(carpetaWeb, "con espacio.js"), { force: true });
  }
});

test("la web no se come lo público: sin querer la página, los bytes los da el servidor", async () => {
  // Quien pide bytes (curl, la app, el previsualizador de un enlace) sigue recibiendo los bytes: la web se aparta y
  // contesta la API. Aquí el que hace de servidor es el 404 de `montarServidor`, y lo que se mira es que **no** sea el
  // index.html de la web (que es lo que pasaba con el prefijo canónico).
  for (const [ruta, original] of [
    ["/compartido/tok-vivo", "/api/v1/archivos/compartido/tok-vivo"],
    ["/compartido/tok-vivo", "/archivos/compartido/tok-vivo"],
    ["/publico/tok-vivo", "/api/v1/archivos/publico/tok-vivo"],
  ]) {
    const bytes = await pedir(ruta, { rutaOriginal: original, acepta: "*/*" });
    assert.equal(bytes.status, 404, `«${original}» no la contesta la web`);
    assert.equal((await bytes.json()).error.codigo, "ruta_desconocida");
  }

  // Y con `?descargar=1` (el botón, desde el navegador) tampoco es la página: la descarga la hace la API.
  const descarga = await pedir("/compartido/tok-vivo?descargar=1", { rutaOriginal: "/api/v1/archivos/compartido/tok-vivo", acepta: "text/html" });
  assert.equal(descarga.status, 404);
});

test("un enlace que no vale es un 404 con su página, sin contar nada de más", async () => {
  for (const token of ["tok-caducado", "tok-gastado", "tok-revocado", "tok-que-no-existe"]) {
    const respuesta = await pedir(`/compartido/${token}`, { rutaOriginal: `/api/v1/archivos/compartido/${token}`, acepta: "text/html" });
    assert.equal(respuesta.status, 404, `«${token}» no vale`);
    const html = await respuesta.text();
    assert.match(html, /Este enlace no vale/);
    assert.ok(!html.includes("tasa.pdf"), "no se le cuenta el nombre a quien prueba tokens");
  }
});

test("un enlace de subida lo dice, y no promete un formulario que no hay", async () => {
  const respuesta = await pedir("/compartido/tok-subida", { rutaOriginal: "/api/v1/archivos/compartido/tok-subida", acepta: "text/html" });
  assert.equal(respuesta.status, 200);
  const html = await respuesta.text();
  assert.match(html, /matricula\.pdf/);
  assert.match(html, /Universidad/);
  assert.match(html, /PUT/);
});

test("la vista previa no la contesta la web: va firmada como el resto de la API", async () => {
  // La web solo pinta lo que el servidor le pide después de comprobar la firma. Aquí, con un índice de mentira, lo que
  // se mira es que `atender` no contesta `/ver/<id>` ni con la cabecera que dice que la petición es de la web.
  const vista = await pedir("/ver/f_7k2m9xqa");
  assert.equal(vista.status, 404, "la web se aparta: la firma la mira el servidor");
  assert.equal((await vista.json()).error.codigo, "ruta_desconocida");
});

test("la vista previa lleva la CSP de la suite, con `frame-ancestors 'self'` para que la web la enseñe", async () => {
  // La vista previa se enseña dentro de un `<iframe>` de la misma web. Con la política de la suite tal cual
  // (`frame-ancestors 'none'`) Chromium se niega a pintar el documento en el marco: el PDF se queda en blanco. Así que
  // lleva la misma política, salvo esa directiva, que pasa de «nadie» a «el mismo origen»: nada de fuera ni en línea se
  // sigue permitiendo, y otra web no la puede enmarcar.
  const sinLoDelMarco = (politica) => politica.replace(/; frame-ancestors [^;]+$/, "");
  assert.equal(sinLoDelMarco(CSP_VISTA_PREVIA), sinLoDelMarco(CSP), "la misma política, sin contar el marco");
  assert.match(CSP_VISTA_PREVIA, /; frame-ancestors 'self'$/, "la web la puede enseñar en su <iframe>");
  assert.match(CSP, /; frame-ancestors 'none'$/, "y la app no se deja enmarcar por nadie");
});

test("la vista previa, firmada: el PDF en línea, lo que ejecuta no, y sin permiso no hay documento", async () => {
  // Antes se servía antes de la firma: `GET /ver/<id>` con `X-Atenea-Ruta-Original: /archivos/ver/<id>` devolvía los
  // bytes de un documento sin sesión, sin firma y sin permisos. Ahora es una lectura más de la API.
  await conServidor(async ({ pedir, base }) => {
    const subida = await pedir({ metodo: "POST", ruta: "/subir?nombre=tasa.pdf", cuerpo: pdfConTexto("la tasa de matrícula") });
    assert.equal(subida.estado, 200, "200: la subida suelta de toda la vida");
    const id = subida.datos.id;

    // Sin firma, ni con la cabecera de la web: 401 y ni un byte del documento.
    const sinFirma = await fetch(`${base}/ver/${id}`, { headers: { accept: "text/html", "x-atenea-ruta-original": `/archivos/ver/${id}` } });
    assert.equal(sinFirma.status, 401, "un documento no se enseña por una cabecera que no va firmada");
    assert.equal((await sinFirma.json()).error.codigo, "sin_firma");

    // Firmada, pero sin el permiso que hace falta: 403.
    const sinLeer = await pedir({ ruta: `/ver/${id}`, permisos: "otro" });
    assert.equal(sinLeer.estado, 403);
    assert.equal(sinLeer.datos.error.codigo, "sin_permiso");

    // Firmada y con «leer»: el PDF en línea, por las dos formas de la ruta (la puerta quita el prefijo o no).
    for (const ruta of [`/ver/${id}`, `/api/v1/archivos/ver/${id}`]) {
      const bien = await pedir({ ruta, permisos: "leer", cabeceras: { accept: "text/html" } });
      assert.equal(bien.estado, 200, `«${ruta}» tiene que dar el PDF`);
      assert.equal(bien.cabeceras.get("content-type"), "application/pdf");
      assert.match(bien.cabeceras.get("content-disposition") ?? "", /^inline;/);
      assert.equal(bien.cabeceras.get("x-atenea-id"), id);
      assert.equal(bien.cabeceras.get("content-security-policy"), CSP_VISTA_PREVIA, "la política de la suite, sin el marco");
      assert.equal(bien.cabeceras.get("referrer-policy"), "same-origin");
      assert.match(bien.texto, /^%PDF-/);
    }

    // Y una firma vale una sola vez aquí también: repetir la misma es una petición capturada.
    const hora = Date.now();
    const primera = await pedir({ ruta: `/ver/${id}`, permisos: "leer", hora });
    assert.equal(primera.estado, 200);
    const repetida = await pedir({ ruta: `/ver/${id}`, permisos: "leer", hora });
    assert.equal(repetida.estado, 401);

    // Lo que se ejecuta no se sirve en línea, y lo que no está (o está en la papelera), 404.
    const html = await pedir({ metodo: "POST", ruta: "/subir?nombre=acta.html", cuerpo: Buffer.from("<script>alert(1)</script>") });
    const noSeVe = await pedir({ ruta: `/ver/${html.datos.id}`, permisos: "leer" });
    assert.equal(noSeVe.estado, 415);
    assert.ok(!noSeVe.texto.includes("<script>alert(1)</script>"), "el HTML no se sirve en línea");

    const noEsta = await pedir({ ruta: "/ver/f_00000000", permisos: "leer" });
    assert.equal(noEsta.estado, 404);
    assert.equal(noEsta.datos.error.codigo, "no_encontrado");

    await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { id } });
    const enPapelera = await pedir({ ruta: `/ver/${id}`, permisos: "leer" });
    assert.equal(enPapelera.estado, 404, "lo que está en la papelera se recupera antes de verlo");
  });
});

test("una dirección mal codificada es un 404, no un 500", async () => {
  // `%zz` no se puede decodificar. Antes se colaba hasta `decodeURIComponent` sin `try` y salía un 500 `error_interno`
  // con su traza en el registro, que cualquiera provoca sin credencial. Es lo mismo que ya hacía `servidor.mjs`.
  for (const ruta of ["/compartido/%zz", "/publico/%zz"]) {
    const respuesta = await pedir(ruta, { rutaOriginal: `/api/v1/archivos${ruta}`, acepta: "text/html" });
    assert.equal(respuesta.status, 404, `«${ruta}» no es un token`);
    assert.match(await respuesta.text(), /Este enlace no vale/);
    assert.equal(respuesta.headers.get("content-security-policy"), CSP);
  }

  // Y en una ruta estática tampoco se rompe: no es un estático, así que es un 404 (y no el index.html, que es lo que
  // pide el hallazgo G para todo lo que tiene pinta de estático).
  const estatico = await pedir("/estaticos/%zz.js");
  assert.equal(estatico.status, 404, "una ruta de estáticos que no es un estático es un 404");
  assert.equal((await estatico.json()).error.codigo, "no_encontrado");
});

test("la hoja de la página pública se sirve sin sesión y es la de la suite", async () => {
  // La página la pide en su mismo prefijo (`./compartido.css`): tiene que estar donde el navegador la va a buscar.
  for (const ruta of ["/compartido/compartido.css", "/publico/compartido.css"]) {
    const respuesta = await pedir(ruta, { rutaOriginal: `/api/v1/archivos${ruta}`, acepta: "text/css,*/*" });
    assert.equal(respuesta.status, 200, `«${ruta}» es la hoja`);
    assert.equal(respuesta.headers.get("content-type"), "text/css; charset=utf-8");
    const css = await respuesta.text();
    assert.match(css, /--acento: #2d5f4f/, "las variables de la puerta, tal cual");
  }
});

test("si la web no está construida, se dice, en vez de un 404 raro", async () => {
  const vacia = temporal("atenea-web-sin-construir-");
  const web = crearWeb({ carpeta: vacia, config: { raiz: raizDocumentos }, indice: indiceFalso, enlaces: enlacesFalsos });
  const servidor = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    web.atender(req, res, { metodo: "GET", ruta: url.pathname, url }).then((atendida) => {
      if (!atendida) res.writeHead(404).end();
    });
  });
  await new Promise((listo) => servidor.listen(0, "127.0.0.1", listo));
  const { port } = servidor.address();
  try {
    const respuesta = await fetch(`http://127.0.0.1:${port}/`, { headers: { "x-atenea-ruta-original": "/archivos/" } });
    assert.equal(respuesta.status, 503);
    assert.match(await respuesta.text(), /npm run build/);
  } finally {
    await new Promise((listo) => servidor.close(listo));
    rmSync(vacia, { recursive: true, force: true });
  }
});

test("los tamaños y las fechas se leen en español", () => {
  assert.equal(tamanoLegible(0), "0 B");
  assert.equal(tamanoLegible(999), "999 B");
  assert.equal(tamanoLegible(1024), "1 KB");
  assert.equal(tamanoLegible(1536), "1,5 KB");
  assert.equal(tamanoLegible(20 * 1024 * 1024), "20 MB");
  assert.equal(tamanoLegible(Number.NaN), "—");

  assert.match(fechaLegible("2026-12-08T14:05:00Z"), /8 de diciembre de 2026/);
  assert.match(fechaLegible("2026-12-08T14:05:00Z"), /UTC/);
  assert.equal(fechaLegible("no es una fecha"), "—");
});

test("la portada de la puerta (X-Atenea-Portada, v0.7) llega al index.html en un <meta>, y solo si es una ruta de este origen", async () => {
  const meta = (html) => /<meta name="atenea-portada" content="([^"]*)">/.exec(html)?.[1] ?? null;

  // Sin la cabecera, o con `/` (un solo origen): el index es el de siempre, sin ningún <meta> de más.
  for (const portada of [undefined, "/"]) {
    const html = await (await pedir("/", { portada })).text();
    assert.equal(meta(html), null, `portada ${JSON.stringify(portada)}`);
    assert.doesNotMatch(html, /atenea-portada/);
  }

  // La ruta que manda la puerta, en la raíz y en un enlace directo.
  for (const ruta of ["/", "/Universidad", "/Universidad/tasa.pdf"]) {
    assert.equal(meta(await (await pedir(ruta, { portada: "/atenea/" })).text()), "/atenea/", ruta);
  }

  // Lo que no es una ruta de este origen no llega nunca: se queda en `/` (sin <meta>).
  const malas = [
    "//otro.example", "/\\otro.example", "https://otro.example/", "javascript:alert(1)", "otra/ruta", "", "/a/../b", "/./a",
    "/a b", '/a"><script>1</script>', "/a?x=1", "/a#x", "/%2f%2fotro.example", "/" + "a".repeat(300),
  ];
  for (const mala of malas) {
    assert.equal(portadaValida(mala), "/", JSON.stringify(mala));
    const html = await (await pedir("/", { portada: mala })).text();
    assert.equal(meta(html), null, JSON.stringify(mala));
    assert.doesNotMatch(html, /otro\.example|<script>1/);
  }
});
