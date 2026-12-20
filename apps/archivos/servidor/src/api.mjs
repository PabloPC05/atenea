// Atenea · Archivos — el servidor de archivos de Atenea.
// Copyright (C) 2026 los autores de Atenea.
// Licencia: AGPL-3.0 (ver LICENSE en la raíz del repositorio).
//
// La API de Archivos (§5, §6, §7 y §8 del contrato), en su prefijo: `/api/v1/archivos/…`.
//
// Las rutas de aquí están ya sin el prefijo (la puerta lo quita, §3): `/buscar`, `/leer`, `/descargar`… El servidor
// acepta las dos formas, con prefijo y sin él, para que valga detrás de la puerta y sola en las pruebas.

import { closeSync, constants, createReadStream, openSync, readSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Fallo, conflicto, demasiadasConexiones, malPeticion, noEsta, noSePuede, sinPermiso } from "./errores.mjs";
import { codificarCursor, descodificarCursor, disposicion, exigirParametro, limiteDe, parametroEntero, responderJson, tipoDe } from "./http.mjs";
import { exigirPermiso } from "./puerta.mjs";
import { METADATOS, O_NOFOLLOW, abrirDentro, limpiarRuta, lstatDentro, nombreDe, rutaEnDisco } from "./rutas.mjs";
import { SinTexto, extraerTexto, podeLeerTexto, trozoAlrededor } from "./texto.mjs";
import { ahoraIso, msAIso, plano } from "./tiempo.mjs";

/** Lo más que se lista de una carpeta de una vez; si hay más, la respuesta lo dice con `truncado: true`. */
const MAX_ENTRADAS_CARPETA = 20000;
/** Cuántos documentos se abren para buscar dentro de su texto en una búsqueda: es lo caro de la búsqueda. */
const MAX_DOCUMENTOS_CONTENIDO = 200;
/** Lo más grande que se abre para buscar dentro (un vídeo de 2 GB no se lee para buscar una palabra). */
const MAX_BYTES_CONTENIDO = 5 * 1024 * 1024;
/** Lo más que se lee en total en una búsqueda: 200 documentos de 5 MB son 1 GB, y eso no es una búsqueda. */
const MAX_BYTES_BUSQUEDA = 32 * 1024 * 1024;

/** Dejar que el proceso haga otras cosas (contestar `/salud`, servir una descarga) entre documento y documento. */
const cederBucle = () => new Promise((listo) => setImmediate(listo));

/** La ruta web de un documento (la usará la web de Archivos; está aquí para que la búsqueda del §7 la pueda dar). */
const rutaWeb = (rel) => `/archivos/${rel.split("/").map(encodeURIComponent).join("/")}`;

/** Un documento del índice, como lo ve la API. */
function documento(fila) {
  return {
    id: fila.id,
    tipo: "archivo",
    titulo: nombreDe(fila.ruta),
    ruta: fila.ruta,
    tamano: fila.tamano,
    fecha: fila.mtimeNs === null ? fila.visto : msAIso(Number(fila.mtimeNs) / 1_000_000),
    sha256: fila.sha256,
    en_papelera: fila.borrado !== null,
    ruta_web: rutaWeb(fila.ruta),
    cita: `[doc: ${fila.id} · ${fila.ruta}]`,
  };
}

/**
 * Pagina una lista ya ordenada con el cursor opaco del contrato. Si el cursor ya no está (se borró el elemento por el
 * que se iba), se sigue por el primero que vaya detrás en el orden, para no repetir ni perder la página entera.
 */
function paginar(elementos, { limite, despues, clave = (e) => e.ruta }) {
  let desde = 0;
  if (despues !== null && despues !== undefined) {
    const buscado = despues.r;
    const i = elementos.findIndex((e) => clave(e) === buscado);
    if (i >= 0) desde = i + 1;
    else {
      const j = elementos.findIndex((e) => String(clave(e)) > String(buscado));
      desde = j >= 0 ? j : elementos.length;
    }
  }
  const pagina = elementos.slice(desde, desde + limite);
  const ultimo = pagina[pagina.length - 1];
  return {
    elementos: pagina,
    siguiente: desde + limite < elementos.length && ultimo ? codificarCursor({ r: clave(ultimo) }) : null,
  };
}

/** La API: las rutas, con el permiso que pide cada una y lo que hace. */
export function crearApi({ config, indice, operaciones, espacios, enlaces, version }) {
  const rutas = [];
  const ruta = (metodo, patron, permiso, hacer, opciones = {}) => rutas.push({ metodo, patron, permiso, hacer, ...opciones });
  /** Los flujos de eventos abiertos de cada sujeto (para el tope de `ATENEA_ARCHIVOS_EVENTOS_MAXIMOS`). */
  const flujosAbiertos = new Map();
  const dispositivoDe = (sujeto) => {
    const propio = /^dispositivo:(.+)$/.exec(String(sujeto ?? ""));
    return propio ? propio[1] : null;
  };

  // --- ayudar ----------------------------------------------------------------------------------------------

  /**
   * La fila de una ruta: la del índice o, si el disco tiene ese nombre con la otra forma (NFC en la petición, NFD en
   * el archivo, como lo deja macOS), la del disco. Registrar aquí es lo que hacía `id`: se da de alta la primera vez.
   */
  const filaDeRuta = (rel) => {
    const directa = indice.porRuta(rel);
    if (directa) return directa;
    const enDisco = rutaEnDisco(indice.raiz, rel);
    if (!enDisco) return null;
    return indice.porRuta(enDisco.relativa) ?? indice.registrar(enDisco.relativa);
  };

  /**
   * El documento de la petición: por `id` o por `ruta`, vivo o (si se dice) también de la papelera.
   *
   * Devuelve la fila y el archivo **ya abierto y comprobado** (`abrirDentro`): comprobar y abrir es el mismo acto, así
   * que entre las dos cosas no hay sitio para cambiar el archivo por un enlace simbólico. Quien llama cierra el
   * descriptor.
   */
  const documentoDe = (url, { permitirPapelera = false } = {}) => {
    const id = url.searchParams.get("id");
    const rutaTexto = url.searchParams.get("ruta");
    let fila;
    if (id) {
      fila = indice.porId(id);
      if (!fila) throw noEsta(`No existe el documento ${id}.`);
      if (!permitirPapelera && fila.borrado !== null) throw conflicto(`El documento ${id} está en la papelera: recupéralo antes.`);
    } else if (rutaTexto) {
      const rel = limpiarRuta(rutaTexto);
      // Puede que el último escaneo no lo haya visto: se registra ahora si está en disco.
      fila = filaDeRuta(rel);
      if (!fila) throw noEsta(`No existe el archivo «${rel}».`);
    } else {
      throw malPeticion("Dime qué documento: `?id=f_…` o `?ruta=Carpeta/archivo.pdf`.");
    }
    return { fila, abierto: abrirDentro(indice.raiz, fila.ruta) };
  };

  // --- leer ------------------------------------------------------------------------------------------------

  /** GET /archivos: lo que hay en una carpeta (carpetas primero, luego por nombre). */
  function listar({ url }) {
    const pedida = limpiarRuta(url.searchParams.get("carpeta") ?? "");
    // El nombre de la carpeta, tal como está en el disco: `café` en NFC tiene que entrar en la carpeta que está en NFD.
    const carpeta = rutaEnDisco(indice.raiz, pedida)?.relativa ?? pedida;
    const limite = limiteDe(url);
    const despues = descodificarCursor(url.searchParams.get("despues"));
    // La carpeta, abierta y comprobada; y cada entrada se pregunta a ella: sin seguir un enlace, así que listar no
    // puede enseñar el tamaño ni la fecha de un archivo de fuera (ni un enlace cuenta como documento).
    const abierta = operaciones.carpetaExistente(carpeta);
    try {
      const ids = indice.idsEnCarpeta(carpeta);
      const elementos = [];
      let total = 0;
      for (const entrada of abierta.entradas()) {
        // Lo oculto no se lista: los archivos de control, la papelera del servidor… no son documentos de nadie.
        if (entrada.name.startsWith(".")) continue;
        if (entrada.name === METADATOS) continue;
        if (entrada.isSymbolicLink()) continue; // un enlace no es un documento
        const datos = abierta.info(entrada.name);
        if (datos === null) continue;
        const rel = carpeta ? `${carpeta}/${entrada.name}` : entrada.name;
        const esCarpeta = datos.esCarpeta;
        elementos.push({
          id: esCarpeta ? null : (ids.get(rel) ?? null),
          tipo: esCarpeta ? "carpeta" : "archivo",
          titulo: entrada.name,
          ruta: rel,
          tamano: esCarpeta ? null : datos.tamano,
          fecha: msAIso(datos.mtimeNs === null ? Date.now() : Number(datos.mtimeNs) / 1_000_000),
          ruta_web: rutaWeb(rel),
        });
        total++;
        if (total >= MAX_ENTRADAS_CARPETA) break;
      }
      // Un tope hay; lo que no puede es callarse.
      const truncado = total >= MAX_ENTRADAS_CARPETA;
      elementos.sort((a, b) => {
        if (a.tipo !== b.tipo) return a.tipo === "carpeta" ? -1 : 1;
        return a.titulo.localeCompare(b.titulo, "es", { numeric: true });
      });
      const pagina = paginar(elementos, { limite, despues });
      return { carpeta, total: elementos.length, truncado, elementos: pagina.elementos, siguiente: pagina.siguiente };
    } finally {
      closeSync(abierta.fd);
    }
  }

  /** GET /buscar: por nombre y por el texto de los documentos (§7). Devuelve la forma del contrato. */
  async function buscar({ url }) {
    const consulta = exigirParametro(url, "q");
    const limite = limiteDe(url);
    const despues = descodificarCursor(url.searchParams.get("despues"));
    const pedida = limpiarRuta(url.searchParams.get("en") ?? "");
    const en = rutaEnDisco(indice.raiz, pedida)?.relativa ?? pedida;
    const conContenido = url.searchParams.get("contenido") !== "0";
    const terminos = plano(consulta).split(/\s+/).filter(Boolean);
    if (terminos.length === 0) throw malPeticion("Dime qué buscas.");

    // El índice tiene que estar al día para que lo que se acaba de subir se encuentre.
    await indice.escanearSiHaceFalta({ maxAntiguedadMs: Math.max(config.escaneoMs, 30_000) });

    const filas = indice.vivos().filter((f) => (en ? f.ruta.startsWith(`${en}/`) : true));
    const encontrados = new Map(); // id → resultado

    for (const fila of filas) {
      const nombre = plano(fila.ruta);
      if (!terminos.every((t) => nombre.includes(t))) continue;
      // `resumen` es **siempre una cadena** (§7): una coincidencia por el nombre no tiene texto que resumir y va vacía.
      // Con `null`, la puerta y la batería de conformidad descartan el resultado entero como `respuesta_mala`.
      encontrados.set(fila.id, { ...documento(fila), resumen: "", en: "nombre" });
    }

    // Buscar dentro del texto: lo caro, así que con tope y solo en documentos de los que se puede sacar texto.
    if (conContenido) {
      let abiertos = 0;
      let bytes = 0;
      const candidatos = filas
        .filter((f) => !encontrados.has(f.id) && podeLeerTexto(f.ruta) && (f.tamano ?? 0) <= MAX_BYTES_CONTENIDO)
        .sort((a, b) => (BigInt(b.mtimeNs ?? 0) > BigInt(a.mtimeNs ?? 0) ? 1 : -1));
      // La carpeta de las copias para los programas de fuera, abierta: la copia se hace dentro de lo que se abrió, no
      // de lo que diga una ruta que alguien pueda cambiar por un enlace.
      const lectura = operaciones.abrirLectura();
      try {
        for (const fila of candidatos) {
          if (abiertos >= MAX_DOCUMENTOS_CONTENIDO) break;
          if (bytes + (fila.tamano ?? 0) > MAX_BYTES_BUSQUEDA) break;
          abiertos++;
          bytes += fila.tamano ?? 0;
          // `extraerTexto` es síncrono: se cede el bucle para que una búsqueda no pare el servidor entero.
          await cederBucle();
          let abierto;
          try {
            // por `abrirDentro`, no por la ruta: comprobar y abrir es el mismo acto, así que un enlace simbólico (o un
            // archivo que se cambia a mitad) no puede sacar la búsqueda de la raíz.
            abierto = abrirDentro(indice.raiz, fila.ruta);
          } catch {
            continue;
          }
          let texto;
          try {
            texto = extraerTexto(abierto.absoluta, { fd: abierto.fd, carpetaCopias: lectura.en(), relativa: fila.ruta });
          } catch {
            continue; // un escaneo, un PDF roto o falta el programa: no es un fallo de la búsqueda
          } finally {
            closeSync(abierto.fd);
          }
          const planoTexto = plano(texto);
          if (!terminos.every((t) => planoTexto.includes(t))) continue;
          encontrados.set(fila.id, { ...documento(fila), resumen: trozoAlrededor(texto, terminos), en: "texto" });
        }
      } finally {
        closeSync(lectura.fd);
      }
    }

    const resultados = [...encontrados.values()].sort((a, b) => {
      if (a.fecha !== b.fecha) return a.fecha < b.fecha ? 1 : -1;
      return a.ruta.localeCompare(b.ruta, "es");
    });
    const pagina = paginar(resultados, { limite, despues });
    return { total: resultados.length, resultados: pagina.elementos, siguiente: pagina.siguiente };
  }

  /** GET /leer: el texto de un documento, por trozos si es largo. */
  function leer({ url }) {
    const { fila, abierto } = documentoDe(url);
    try {
      const desde = parametroEntero(url, "desde", { defecto: 0, minimo: 0 });
      const maximo = parametroEntero(url, "max", { defecto: config.maxTexto, minimo: 1, maximo: config.maxTexto });
      const paginas = url.searchParams.get("paginas");
      let texto;
      // La copia para `pdftotext`/`unzip` se hace en la carpeta abierta de los metadatos (no por su ruta).
      const lectura = operaciones.abrirLectura();
      try {
        try {
          texto = extraerTexto(abierto.absoluta, { paginas, fd: abierto.fd, carpetaCopias: lectura.en(), relativa: fila.ruta });
        } catch (e) {
          if (e instanceof SinTexto) throw noSePuede(e.message);
          throw e;
        }
      } finally {
        closeSync(lectura.fd);
      }
      const trozo = texto.slice(desde, desde + maximo);
      const siguiente = desde + maximo < texto.length ? desde + maximo : null;
      return { id: fila.id, ruta: fila.ruta, texto: trozo, total: texto.length, desde, siguiente };
    } finally {
      closeSync(abierto.fd);
    }
  }

  /** GET /descargar: los bytes, con su tipo y su nombre. */
  async function descargar({ url, res }) {
    const { fila, abierto } = documentoDe(url);
    try {
      res.writeHead(200, {
        "content-type": tipoDe(fila.ruta),
        "content-length": abierto.tamano,
        "content-disposition": disposicion(nombreDe(fila.ruta)),
        "last-modified": new Date(abierto.mtimeMs).toUTCString(),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-atenea-id": fila.id,
      });
      // Se sirve desde el descriptor que se comprobó, no volviendo a abrir la ruta. El descriptor lo cierra el
      // `finally`: el flujo no es su dueño (`autoClose: false`).
      await pipeline(createReadStream(null, { fd: abierto.fd, autoClose: false }), res);
    } finally {
      closeSync(abierto.fd);
    }
    return undefined;
  }

  /** GET /id: el ID de una ruta (si no estaba en el índice, se registra en el acto). */
  function idDeRuta({ url }) {
    const rel = limpiarRuta(exigirParametro(url, "ruta"));
    if (rel === "") throw malPeticion("La carpeta raíz no tiene ID.");
    // El nombre tal como está en el disco (NFC o NFD); si no está, no hay ID que dar.
    const enDisco = rutaEnDisco(indice.raiz, rel);
    if (!enDisco) throw noEsta(`No existe «${rel}».`);
    // Lo que hay, preguntándole a la carpeta abierta y **sin seguir un enlace en el nombre**: así no se dan el tamaño ni
    // la fecha de un archivo de fuera, ni se le apunta en el índice el inodo (era el residuo 2.2: se miraba la ruta y se
    // hacía `statSync`, que sigue los enlaces).
    const info = lstatDentro(indice.raiz, enDisco.relativa);
    if (info === null) throw noEsta(`No existe «${rel}».`);
    if (info.esEnlace) throw malPeticion(`«${rel}» es un enlace simbólico: no es un documento de la carpeta.`);
    if (info.esCarpeta) throw noSePuede(`«${rel}» es una carpeta: el contrato da IDs a los documentos, no a las carpetas.`);
    const fila = indice.porRuta(enDisco.relativa) ?? indice.registrar(enDisco.relativa, info);
    if (!fila) throw noEsta(`No existe el archivo «${rel}».`);
    return documento(fila);
  }

  /** GET /ruta: dónde está ahora un documento (y sus datos). */
  function rutaDeId({ url }) {
    const id = exigirParametro(url, "id");
    const fila = indice.porId(id);
    if (!fila) throw noEsta(`No existe el documento ${id}.`);
    return documento(fila);
  }

  /** GET /resolver/<id> (§6): de un ID a su documento, con la cita de la memoria. */
  function resolver({ params }) {
    const id = params[0];
    const fila = indice.porId(id);
    if (!fila) throw noEsta(`No existe el documento ${id}.`);
    return documento(fila);
  }

  /**
   * GET /usos/<id> (§6): qué notas de la memoria lo citan. De momento vacío: lo dará la memoria, que es quien lleva las
   * citas. El sistema anterior sí las tenía, y la adopción las conserva (tabla `citas`), pero el contrato dice que esta
   * respuesta la llena la memoria; cuando esté, se conecta aquí.
   */
  function usos({ params }) {
    const id = params[0];
    const fila = indice.porId(id);
    if (!fila) throw noEsta(`No existe el documento ${id}.`);
    return { id, documento: documento(fila), usos: [], nota: "Las citas las lleva la memoria; esta respuesta estará vacía hasta que esté." };
  }

  // --- escribir ---------------------------------------------------------------------------------------------

  /** POST /carpetas: una carpeta nueva. */
  function crearCarpeta({ cuerpo }) {
    const { ruta: nueva } = operaciones.crearCarpeta(cuerpo.carpeta ?? "", cuerpo.nombre);
    return { ruta: nueva };
  }

  /**
   * La ruta de lo que se mueve o se copia. No vale `documentoDe`, que exige que sea un archivo: mover y copiar también
   * van con carpetas enteras (la papelera ya las aceptaba, y el encargo pide «mover, copiar»).
   */
  function rutaDeCuerpo(cuerpo) {
    if (cuerpo.id) {
      const fila = indice.porId(cuerpo.id);
      if (!fila) throw noEsta(`No existe el documento ${cuerpo.id}.`);
      if (fila.borrado !== null) throw conflicto(`El documento ${cuerpo.id} está en la papelera: recupéralo antes.`);
      return fila.ruta;
    }
    if (cuerpo.ruta) return limpiarRuta(cuerpo.ruta);
    throw malPeticion("Dime qué mover o copiar: el `id` de un documento o la `ruta` de un archivo o de una carpeta.");
  }

  /** POST /mover: mover o renombrar, un archivo o una carpeta. El ID no cambia. */
  function mover({ cuerpo }) {
    const resultado = operaciones.mover(rutaDeCuerpo(cuerpo), { carpeta: cuerpo.carpeta ?? null, nombre: cuerpo.nombre ?? null });
    const id = indice.porRuta(resultado.ruta)?.id ?? null;
    return { ...resultado, id };
  }

  /** POST /copiar: una copia nueva (con su ID nuevo), de un archivo o de una carpeta entera. */
  function copiar({ cuerpo }) {
    return operaciones.copiar(rutaDeCuerpo(cuerpo), { carpeta: cuerpo.carpeta ?? null, nombre: cuerpo.nombre ?? null });
  }

  /** POST /papelera: tirar a la papelera (30 días, recuperable). */
  function tirar({ cuerpo }) {
    if (!cuerpo.id && !cuerpo.ruta) throw malPeticion("Dime qué se tira a la papelera: `id` o `ruta`.");
    const tirado = operaciones.aLaPapelera({ id: cuerpo.id ?? null, ruta: cuerpo.ruta ?? null, sujeto: cuerpo.sujeto ?? null });
    return { ...tirado, caduca: msAIso(Date.now() + indice.papeleraDias * 24 * 3600 * 1000) };
  }

  /** POST /recuperar: sacar de la papelera, con su mismo ID. */
  function recuperar({ cuerpo }) {
    if (!cuerpo.id) throw malPeticion("Dime qué se recupera: el `id` de lo que está en la papelera.");
    return operaciones.recuperar({ id: cuerpo.id });
  }

  /**
   * GET /recientes: los documentos vivos, el que se tocó más recientemente primero. Respeta las exclusiones del índice
   * (solo salen documentos indexados y vivos) y pagina con el cursor opaco del contrato.
   */
  async function recientes({ url }) {
    const limite = limiteDe(url);
    const despues = descodificarCursor(url.searchParams.get("despues"));
    await indice.escanearSiHaceFalta({ maxAntiguedadMs: Math.max(config.escaneoMs, 30_000) });
    const nsDe = (fila) => (fila.mtimeNs === null ? BigInt(Date.parse(fila.visto) || 0) * 1_000_000n : BigInt(fila.mtimeNs));
    // El mismo orden por ruta que usa el cursor: comparación por código Unicode, no `localeCompare`, para que el
    // desempate del `sort` y el filtro de «después» digan exactamente lo mismo con mayúsculas, tildes o NFD.
    const porRuta = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const todos = indice
      .vivos()
      .map((fila) => ({ fila, ns: nsDe(fila) }))
      .sort((a, b) => {
        if (a.ns !== b.ns) return a.ns > b.ns ? -1 : 1;
        return porRuta(a.fila.ruta, b.fila.ruta);
      });
    let cursor = null;
    if (despues !== null && despues !== undefined) {
      if (typeof despues.n !== "string" || typeof despues.r !== "string" || !/^\d+$/.test(despues.n)) {
        throw malPeticion("El cursor «despues» no se entiende: usa el «siguiente» de la respuesta anterior.");
      }
      cursor = { n: BigInt(despues.n), r: despues.r };
    }
    const restantes = cursor === null ? todos : todos.filter(({ fila, ns }) => ns < cursor.n || (ns === cursor.n && porRuta(fila.ruta, cursor.r) > 0));
    const pagina = restantes.slice(0, limite);
    const ultimo = pagina[pagina.length - 1];
    return {
      total: todos.length,
      elementos: pagina.map(({ fila }) => documento(fila)),
      siguiente: pagina.length < restantes.length && ultimo ? codificarCursor({ n: String(ultimo.ns), r: ultimo.fila.ruta }) : null,
    };
  }

  /** DELETE /papelera: vacía la papelera de una vez (borrado definitivo de todo lo que hay en ella). */
  function vaciarPapelera() {
    return { eliminados: indice.vaciarPapelera() };
  }

  /** GET /papelera: lo que hay en la papelera, con cuándo se purga cada cosa. */
  function verPapelera({ url }) {
    const limite = limiteDe(url);
    const despues = descodificarCursor(url.searchParams.get("despues"));
    const lista = indice.listaPapelera({ limite, despues: despues?.r ?? null });
    return {
      total: lista.total,
      elementos: lista.elementos.map((e) => ({ ...e, ruta_web: rutaWeb(e.ruta) })),
      siguiente: lista.siguiente === null ? null : codificarCursor({ r: lista.siguiente }),
    };
  }

  /** POST /subir: el archivo llega en flujo y el servidor ya lo ha dejado en un temporal; aquí se pone en su sitio. */
  function terminarSubida({ url, temporal, sujeto }) {
    if (!temporal) throw malPeticion("No ha llegado ningún cuerpo que subir.");
    const carpeta = url.searchParams.get("carpeta") ?? "";
    const nombre = url.searchParams.get("nombre") ?? url.searchParams.get("archivo") ?? "archivo";
    // `guardar` lo pone en su sitio por el descriptor de la carpeta (no por una ruta comprobada antes): una carrera de
    // enlaces no puede dejar la subida fuera de la raíz.
    const fin = operaciones.guardar(carpeta, nombre, temporal);
    indice.anotarEvento("archivo_subido", fin.id, { ruta: fin.ruta, tamano: fin.tamano, sujeto });
    return { id: fin.id, ruta: fin.ruta, tamano: fin.tamano };
  }

  // Las subidas por trozos: se puede cortar y seguir donde se quedó.

  const unaSubida = (id) => {
    // La id viene de fuera: si no tiene la forma que se da (s_ y letras y números), no hay subida que mirar.
    if (!/^s_[a-z0-9]+$/.test(String(id ?? ""))) return null;
    const fila = indice.bd.prepare("SELECT id, carpeta, nombre, bytes, recibidos, creada, caduca, cerrada, archivo_id, sujeto FROM subidas WHERE id = ?").get(id);
    return fila ? { ...fila, recibidos: Number(fila.recibidos), bytes: fila.bytes === null ? null : Number(fila.bytes) } : null;
  };
  /** El nombre del archivo a medias de una subida (dentro de `.atenea/subidas`). */
  const nombreParte = (id) => `${id}.parte`;
  const parteDe = (id) => join(indice.carpetaSubidas, nombreParte(id));

  /** POST /subidas: preparar una subida por trozos. */
  function prepararSubida({ cuerpo, sujeto }) {
    const carpeta = cuerpo.carpeta ?? "";
    const nombre = cuerpo.nombre ?? "archivo";
    // Se comprueba la carpeta y el nombre antes de crear nada.
    const destino = operaciones.prepararDestino(carpeta, nombre);
    const bytes = cuerpo.bytes === undefined ? null : Number(cuerpo.bytes);
    if (bytes !== null && (!Number.isInteger(bytes) || bytes < 0)) throw malPeticion("«bytes» tiene que ser un número entero.");
    if (bytes !== null && bytes > config.maxSubida) {
      throw noSePuede(`Esa subida pasa del límite de ${Math.round(config.maxSubida / 1024 / 1024)} MB.`);
    }
    const id = `s_${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
    indice.bd.prepare("INSERT INTO subidas (id, carpeta, nombre, bytes, recibidos, creada, caduca, cerrada, archivo_id, sujeto) VALUES (?, ?, ?, ?, 0, ?, ?, NULL, NULL, ?)")
      .run(id, destino.carpeta, destino.nombre, bytes, ahoraIso(), msAIso(Date.now() + 24 * 3600 * 1000), sujeto ?? null);
    // La parte a medias se crea dentro de la carpeta abierta de las subidas, y sin pisar (`wx`): un `.atenea` que sea
    // un enlace, o algo plantado con ese nombre, no puede llevar la escritura fuera de la raíz.
    const subidas = operaciones.abrirSubidas();
    try {
      writeFileSync(subidas.en(nombreParte(id)), Buffer.alloc(0), { flag: "wx" });
    } finally {
      closeSync(subidas.fd);
    }
    return { id, carpeta: destino.carpeta, nombre: destino.nombre, bytes, recibidos: 0, caduca: unaSubida(id).caduca };
  }

  /**
   * PUT /subidas/<id>/trozos?desde=N: añadir un trozo en su sitio. El cuerpo son bytes tal cual.
   *
   * Se puede reenviar un trozo que ya estaba (lo que hace un reintento cuando se pierde la respuesta): si los bytes
   * coinciden, no pasa nada y no se alarga; si no coinciden, 409, porque no se puede saber cuál es el bueno. Si el
   * trozo empieza más allá de lo recibido, 409 y se dice por dónde va.
   */
  function añadirTrozo({ params, url, crudo }) {
    const cuerpo = crudo ?? Buffer.alloc(0);
    const subida = unaSubida(params[0]);
    if (!subida) throw noEsta("No existe esa subida.");
    if (subida.cerrada !== null) throw conflicto("Esa subida ya está cerrada.");
    if (cuerpo.length === 0) throw malPeticion("El trozo está vacío.");
    const desde = parametroEntero(url, "desde", { defecto: subida.recibidos, minimo: 0 });
    if (desde > subida.recibidos) {
      throw conflicto(`Esta subida va por ${subida.recibidos} bytes: el trozo tiene que empezar ahí («desde=${subida.recibidos}»).`);
    }
    const recibidosNuevos = Math.max(subida.recibidos, desde + cuerpo.length);
    if (recibidosNuevos > config.maxSubida) throw noSePuede(`Esa subida pasa del límite de ${Math.round(config.maxSubida / 1024 / 1024)} MB.`);

    const subidas = operaciones.abrirSubidas();
    let fd = null;
    try {
      try {
        // **Sin seguir un enlace en el último tramo** (`O_NOFOLLOW`), y por el descriptor de la carpeta: la parte a
        // medias la nombra el servidor dentro de `.atenea/subidas`, y con `"r+"` un enlace plantado ahí
        // (`ln -s …/fuera .atenea/subidas/<id>.parte`) hacía que el trozo se escribiera *fuera* de la raíz, con la
        // identidad del servicio. Ahora eso es un `ELOOP`, que se cuenta como 400.
        fd = openSync(subidas.en(nombreParte(subida.id)), constants.O_RDWR | O_NOFOLLOW);
      } catch (error) {
        if (error.code === "ENOENT") throw noEsta("La parte a medias de esa subida ya no está: empieza otra.");
        if (error.code === "ELOOP") {
          throw malPeticion("La parte a medias de esa subida es un enlace simbólico: no es un archivo del servidor.");
        }
        throw error;
      }
      // Lo que se solapa con lo ya recibido tiene que ser igual: si no, se está colando otro contenido a mitad.
      const solapado = Math.min(subida.recibidos - desde, cuerpo.length);
      if (solapado > 0) {
        const previo = Buffer.alloc(solapado);
        readSync(fd, previo, 0, solapado, desde);
        if (!previo.equals(cuerpo.subarray(0, solapado))) {
          throw conflicto(`Esos primeros ${solapado} bytes ya estaban recibidos y no son los mismos: no se puede seguir así.`);
        }
      }
      if (recibidosNuevos > subida.recibidos) {
        const desplazamiento = subida.recibidos - desde;
        writeSync(fd, cuerpo, desplazamiento, cuerpo.length - desplazamiento, subida.recibidos);
      }
    } finally {
      if (fd !== null) closeSync(fd);
      closeSync(subidas.fd);
    }
    indice.bd.prepare("UPDATE subidas SET recibidos = ? WHERE id = ?").run(recibidosNuevos, subida.id);
    return { id: subida.id, recibidos: recibidosNuevos, bytes: subida.bytes, completo: subida.bytes !== null && recibidosNuevos >= subida.bytes };
  }

  /** POST /subidas/<id>/cerrar: ya está entera, se pone en su sitio y se le da su ID. */
  function cerrarSubida({ params, sujeto }) {
    const subida = unaSubida(params[0]);
    if (!subida) throw noEsta("No existe esa subida.");
    if (subida.cerrada !== null) throw conflicto("Esa subida ya está cerrada.");
    if (subida.bytes !== null && subida.recibidos !== subida.bytes) {
      throw conflicto(`Faltan bytes: la subida va por ${subida.recibidos} de ${subida.bytes}.`);
    }
    const fin = operaciones.guardar(subida.carpeta, subida.nombre, parteDe(subida.id));
    indice.bd.prepare("UPDATE subidas SET cerrada = ?, archivo_id = ? WHERE id = ?").run(ahoraIso(), fin.id, subida.id);
    indice.anotarEvento("archivo_subido", fin.id, { ruta: fin.ruta, tamano: fin.tamano ?? subida.recibidos, sujeto });
    return { id: fin.id, ruta: fin.ruta, tamano: fin.tamano ?? subida.recibidos };
  }

  /** DELETE /subidas/<id>: dejarlo estar. */
  function cancelarSubida({ params }) {
    const subida = unaSubida(params[0]);
    if (!subida) throw noEsta("No existe esa subida.");
    const subidas = operaciones.abrirSubidas();
    try {
      rmSync(subidas.en(nombreParte(subida.id)), { force: true });
    } finally {
      closeSync(subidas.fd);
    }
    indice.bd.prepare("DELETE FROM subidas WHERE id = ?").run(subida.id);
    return { id: subida.id, cancelada: true };
  }

  // --- compartir (enviar) ----------------------------------------------------------------------------------

  /** POST /compartir: un enlace con caducidad y de un solo uso. */
  function compartir({ cuerpo, sujeto }) {
    // Un enlace de subida tiene que apuntar a una carpeta que exista: mejor decirlo ahora que cuando alguien suba.
    if ((cuerpo.tipo ?? "descarga") === "subida") {
      const carpeta = operaciones.carpetaExistente(cuerpo.carpeta ?? "");
      closeSync(carpeta.fd);
    }
    return enlaces.crear({
      archivoId: cuerpo.id ?? null,
      ruta: cuerpo.ruta ?? null,
      tipo: cuerpo.tipo ?? "descarga",
      carpeta: cuerpo.carpeta ?? null,
      nombre: cuerpo.nombre ?? null,
      caducaSegundos: cuerpo.caduca ?? null,
      usos: cuerpo.usos ?? 1,
      sujeto,
    });
  }

  /** GET /compartir: los enlaces que hay (sin el token, que solo se enseña al crearlos). */
  function verEnlaces({ url, sujeto }) {
    const limite = limiteDe(url);
    const despues = descodificarCursor(url.searchParams.get("despues"));
    const todos = url.searchParams.get("todos") === "1";
    const lista = enlaces.listar({ limite, despues: despues?.r ?? null, sujeto: todos ? null : sujeto });
    return {
      total: lista.total,
      elementos: lista.elementos,
      siguiente: lista.siguiente === null ? null : codificarCursor({ r: lista.siguiente }),
    };
  }

  /** DELETE /compartir/<id>: revocar. */
  function revocarEnlace({ params }) {
    return enlaces.revocar(params[0]);
  }


  // --- los espacios de trabajo -------------------------------------------------------------------------------

  /** GET /espacios: la bóveda principal y los espacios configurados. */
  function listarEspacios() {
    return { espacios: espacios.listaEspacios.map((e) => espacios.publica(e)) };
  }

  /** GET /espacios/:espacio/listar?ruta=…: lo que hay en una carpeta del espacio. */
  function listarEnEspacio({ params, url }) {
    return espacios.listar(params[0], url.searchParams.get("ruta") ?? "");
  }

  /** GET /espacios/:espacio/descargar?ruta=…: los bytes de un archivo, con ETag y Last-Modified. */
  async function descargarDeEspacio({ req, res, params, url }) {
    const rutaTexto = url.searchParams.get("ruta");
    if (rutaTexto === null || rutaTexto.trim() === "") throw malPeticion("Falta el parámetro «ruta».");
    const { abierto, relativa } = espacios.abrirArchivo(params[0], rutaTexto);
    try {
      const etag = `"${abierto.datos.inodo}-${abierto.tamano}-${abierto.datos.mtimeNs}"`;
      const ultimaModificacion = new Date(abierto.mtimeMs).toUTCString();
      const siNinguno = String(req.headers["if-none-match"] ?? "").split(",").map((v) => v.trim());
      if (siNinguno.includes(etag)) {
        res.writeHead(304, { etag, "last-modified": ultimaModificacion, "cache-control": "private, no-cache" });
        res.end();
        return undefined;
      }
      res.writeHead(200, {
        "content-type": tipoDe(relativa),
        "content-length": abierto.tamano,
        "content-disposition": disposicion(nombreDe(relativa)),
        "last-modified": ultimaModificacion,
        etag,
        "cache-control": "private, no-cache",
        "x-content-type-options": "nosniff",
      });
      await pipeline(createReadStream(null, { fd: abierto.fd, autoClose: false }), res);
    } finally {
      closeSync(abierto.fd);
    }
    return undefined;
  }

  /** PUT /espacios/:espacio/subir?ruta=…: guarda un archivo (el cuerpo ya está en el temporal). */
  function subirAEspacio({ params, url, temporal, sujeto }) {
    if (!temporal) throw malPeticion("No ha llegado ningún cuerpo que subir.");
    const rutaTexto = url.searchParams.get("ruta") ?? url.searchParams.get("archivo");
    const fin = espacios.subir(params[0], rutaTexto, temporal, { dispositivo: dispositivoDe(sujeto) });
    return { espacio: params[0], ruta: fin.ruta, tamano: fin.tamano };
  }

  /** POST /espacios/:espacio/carpeta: crea una carpeta (y sus padres si faltan). */
  function crearCarpetaEnEspacio({ params, cuerpo, sujeto }) {
    return espacios.crearCarpeta(params[0], cuerpo, { dispositivo: dispositivoDe(sujeto) });
  }

  /** POST /espacios/:espacio/mover: mueve o renombra dentro del espacio. */
  function moverEnEspacio({ params, cuerpo, sujeto }) {
    let de = cuerpo.de ?? cuerpo.ruta ?? cuerpo.origen;
    let a = cuerpo.a ?? cuerpo.destino ?? cuerpo.ruta_destino;
    if (de === undefined || de === null) throw malPeticion("Dime qué mover: «de» o «ruta».");
    if (a === undefined || a === null) {
      const carpeta = cuerpo.carpeta;
      const nombre = cuerpo.nombre;
      if (carpeta === undefined && nombre === undefined) throw malPeticion("Dime a dónde moverlo: «a» o «destino».");
      const partes = String(de).split("/").filter(Boolean);
      const base = nombre ?? partes.pop();
      const destino = carpeta === undefined || carpeta === null || String(carpeta) === "" ? base : `${String(carpeta).replace(/^\/+|\/+$/g, "")}/${base}`;
      a = destino;
    }
    return espacios.mover(params[0], { de, a }, { dispositivo: dispositivoDe(sujeto) });
  }

  /** DELETE /espacios/:espacio/borrar?ruta=…: borra un archivo o una carpeta entera. */
  function borrarEnEspacio({ params, url, sujeto }) {
    const rutaTexto = url.searchParams.get("ruta");
    if (rutaTexto === null || rutaTexto.trim() === "") throw malPeticion("Falta el parámetro «ruta».");
    return espacios.borrar(params[0], rutaTexto, { dispositivo: dispositivoDe(sujeto) });
  }

  // --- perfiles de sincronización selectiva -------------------------------------------------------------------

  /** GET /sync/perfiles: todos (con `gestionar`) o los del propio dispositivo. */
  function verPerfiles({ url, sujeto, permisos }) {
    const propio = dispositivoDe(sujeto);
    const tieneGestionar = permisos instanceof Set ? permisos.has("gestionar") : false;
    let filtro = url.searchParams.get("dispositivo");
    if (propio) {
      filtro = propio;
    } else if (!tieneGestionar) {
      throw sinPermiso("Ver todos los perfiles de sincronización necesita el permiso «gestionar».");
    }
    return { perfiles: espacios.perfilesDe(filtro || null) };
  }

  /** PUT /sync/perfiles/:dispositivoId: guarda qué espacios y qué patrones sincroniza ese dispositivo. */
  function guardarPerfil({ params, cuerpo, sujeto }) {
    const propio = dispositivoDe(sujeto);
    if (propio && params[0] !== propio) {
      throw sinPermiso(`El dispositivo «${propio}» solo puede modificar su propio perfil.`);
    }
    return { perfiles: espacios.guardarPerfiles(params[0], cuerpo) };
  }

  /** GET /espacios/:espacio/manifiesto?desde=…&dispositivo=…: inventario ligero con las reglas del perfil. */
  function manifiestoDeEspacio({ params, url, sujeto }) {
    const crudo = url.searchParams.get("desde");
    let desde = null;
    if (crudo !== null && crudo.trim() !== "") {
      const n = Number(crudo);
      if (!Number.isFinite(n) || n < 0) throw malPeticion("«desde» tiene que ser un número de milisegundos no negativo.");
      desde = n;
    }
    const propio = dispositivoDe(sujeto);
    // Un dispositivo no puede pedir el manifiesto con las reglas de otro: manda siempre su propio perfil.
    const dispositivo = propio ?? (url.searchParams.get("dispositivo") || null);
    return espacios.manifiesto(params[0], { desde, dispositivo });
  }

  // --- los eventos (§8) ------------------------------------------------------------------------------------

  /**
   * GET /eventos: los eventos en flujo (Server-Sent Events), con `Last-Event-ID` para no perder ninguno al reconectar.
   * Cada evento es `{ tipo, id, fecha, datos }`; el `id:` de SSE es la secuencia, que sirve de `Last-Event-ID`.
   */
  function eventos({ req, res, sujeto }) {
    // Un tope de flujos abiertos por sujeto: una conexión SSE no se cierra sola, y sin tope un cliente con un bucle
    // deja el servidor con las que quiera.
    const abiertos = flujosAbiertos.get(sujeto) ?? 0;
    if (abiertos >= config.eventosMaximos) {
      throw demasiadasConexiones(`Ya hay ${abiertos} conexiones de eventos abiertas para ${sujeto}: cierra alguna (o sube ATENEA_ARCHIVOS_EVENTOS_MAXIMOS).`);
    }
    flujosAbiertos.set(sujeto, abiertos + 1);

    const ultimo = Number(req.headers["last-event-id"] ?? 0);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.flushHeaders?.();

    const enviar = (evento) => {
      res.write(`id: ${evento.secuencia}\n`);
      res.write(`data: ${JSON.stringify({ tipo: evento.tipo, id: evento.id, fecha: evento.fecha, datos: evento.datos })}\n\n`);
    };

    // Primero lo que se perdió mientras no estaba (o lo que hay desde donde se quedó), y luego lo que vaya llegando.
    for (const evento of indice.eventosDesde(Number.isFinite(ultimo) && ultimo > 0 ? ultimo : 0)) enviar(evento);
    indice.emisor.on("evento", enviar);
    const latido = setInterval(() => {
      if (!res.writableEnded) res.write(": latido\n\n");
    }, 25000);
    latido.unref?.();

    let cerrado = false;
    const cerrar = () => {
      if (cerrado) return;
      cerrado = true;
      clearInterval(latido);
      indice.emisor.off("evento", enviar);
      const cuantos = (flujosAbiertos.get(sujeto) ?? 1) - 1;
      if (cuantos > 0) flujosAbiertos.set(sujeto, cuantos);
      else flujosAbiertos.delete(sujeto);
    };
    req.on("close", cerrar);
    req.on("error", cerrar);
    res.on("close", cerrar);
    return undefined;
  }

  // --- las rutas -------------------------------------------------------------------------------------------

  ruta("GET", /^\/$/, "leer", () => ({
    app: "archivos",
    version,
    // La versión del contrato que esta app cumple: lo que se mira para saber si una pieza está al día (hoy, la v0.6).
    contrato: "v0.6",
    ...indice.estadisticas(),
  }));

  ruta("GET", /^\/archivos\/?$/, "leer", listar);
  ruta("GET", /^\/recientes$/, "leer", recientes);
  ruta("GET", /^\/buscar$/, "leer", buscar);
  ruta("GET", /^\/leer$/, "leer", leer);
  ruta("GET", /^\/descargar$/, "leer", descargar);
  ruta("GET", /^\/id$/, "leer", idDeRuta);
  ruta("GET", /^\/ruta$/, "leer", rutaDeId);
  ruta("GET", /^\/resolver\/([^/]+)$/, "leer", resolver);
  ruta("GET", /^\/usos\/([^/]+)$/, "leer", usos);
  ruta("GET", /^\/eventos$/, "leer", eventos);

  ruta("POST", /^\/carpetas$/, "gestionar", crearCarpeta);
  ruta("POST", /^\/mover$/, "gestionar", mover);
  ruta("POST", /^\/copiar$/, "gestionar", copiar);
  ruta("POST", /^\/papelera$/, "gestionar", tirar);
  ruta("GET", /^\/papelera$/, "leer", verPapelera);
  ruta("DELETE", /^\/papelera$/, "gestionar", vaciarPapelera);
  ruta("POST", /^\/recuperar$/, "gestionar", recuperar);

  ruta("POST", /^\/subir$/, "gestionar", terminarSubida, { flujo: true, maximo: () => config.maxSubida });
  ruta("POST", /^\/subidas$/, "gestionar", prepararSubida);
  ruta("PUT", /^\/subidas\/([^/]+)\/trozos$/, "gestionar", añadirTrozo, { maximo: () => config.maxTrozo });
  ruta("POST", /^\/subidas\/([^/]+)\/cerrar$/, "gestionar", cerrarSubida);
  ruta("DELETE", /^\/subidas\/([^/]+)$/, "gestionar", cancelarSubida);


  ruta("GET", /^\/espacios$/, "leer", listarEspacios);
  ruta("GET", /^\/espacios\/([^/]+)\/listar$/, "leer", listarEnEspacio);
  ruta("GET", /^\/espacios\/([^/]+)\/descargar$/, "leer", descargarDeEspacio);
  ruta("GET", /^\/espacios\/([^/]+)\/manifiesto$/, "leer", manifiestoDeEspacio);
  ruta("PUT", /^\/espacios\/([^/]+)\/subir$/, "gestionar", subirAEspacio, { flujo: true, maximo: () => config.maxSubida });
  ruta("POST", /^\/espacios\/([^/]+)\/carpeta$/, "gestionar", crearCarpetaEnEspacio);
  ruta("POST", /^\/espacios\/([^/]+)\/mover$/, "gestionar", moverEnEspacio);
  ruta("DELETE", /^\/espacios\/([^/]+)\/borrar$/, "gestionar", borrarEnEspacio);

  ruta("GET", /^\/sync\/perfiles$/, "leer", verPerfiles);
  ruta("PUT", /^\/sync\/perfiles\/([^/]+)$/, "gestionar", guardarPerfil);

  ruta("POST", /^\/compartir$/, "enviar", compartir);
  ruta("GET", /^\/compartir$/, "enviar", verEnlaces);
  ruta("DELETE", /^\/compartir\/([^/]+)$/, "enviar", revocarEnlace);

  /**
   * Atiende una petición ya autenticada. Devuelve true si ha encontrado la ruta; lo que hay que responder queda en
   * `ctx.respuestaJson` (el servidor es quien contesta, para poder guardar la respuesta de la Idempotency-Key).
   */
  async function atender(ctx) {
    for (const definicion of rutas) {
      if (definicion.metodo !== ctx.metodo) continue;
      const encontrado = definicion.patron.exec(ctx.ruta);
      if (!encontrado) continue;
      if (definicion.permiso) exigirPermiso(ctx.permisos, definicion.permiso);
      ctx.params = encontrado.slice(1);
      const respuesta = await definicion.hacer(ctx);
      if (respuesta !== undefined) ctx.respuestaJson = respuesta;
      return true;
    }
    return false;
  }

  /** Los datos de una ruta para la firma y el despacho (lo usa el servidor para saber si es una subida en flujo). */
  const opcionesDe = (metodo, rutaTexto) => rutas.find((r) => r.metodo === metodo && r.patron.test(rutaTexto)) ?? null;

  return { atender, opcionesDe };
}
