// Atenea · Archivos — el servidor de archivos de Atenea.
// Copyright (C) 2026 los autores de Atenea.
// Licencia: AGPL-3.0 (ver LICENSE en la raíz del repositorio).
//
// El servidor HTTP de Archivos: comprueba la firma de la puerta, lee el cuerpo con su límite y reparte por la API.
//
// Escucha solo en 127.0.0.1 (o donde diga la configuración): delante va la puerta, que es lo único expuesto (§3). Aquí
// se aceptan las rutas con el prefijo de la app (`/api/v1/archivos/buscar`, tal como llegan si se llama directo) y sin
// él (`/buscar`, tal como las deja la puerta al quitarlo), y la firma vale con cualquiera de las dos formas.
//
// **Todo va firmado por la puerta** (§3, §4.4), también la web y lo público: la única excepción es `/salud`. La puerta
// firma las rutas públicas sin sesión, con `X-Atenea-Sujeto: anonimo` y sin permisos, y aquí se acepta esa firma como
// cualquier otra; lo que decide quién ve un documento sigue siendo la puerta y el permiso «leer», no una cabecera que
// no va firmada. Lo público (`/compartido/<token>`, y `/publico/<token>` como alias) sigue teniendo el token por
// credencial: lo anónimo no tiene permisos, así que la API y la vista previa le contestan 403.

import { createHash, randomBytes } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, openSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Fallo, noEsta, sinFirma } from "./errores.mjs";
import { abrirDentro, nombreDe } from "./rutas.mjs";
import { CABECERAS_BASE, MAX_JSON, consumirCuerpo, disposicion, drenar, leerCuerpo, responderFallo, responderJson, tipoDe } from "./http.mjs";
import { comprobarFirma, crearGuardaDeFirmas, exigirCabecerasDeLaPuerta, exigirPermiso, sha256Hex } from "./puerta.mjs";
import { crearWeb } from "./web.mjs";

/** El prefijo con el que se llama a Archivos cuando no se pasa por la puerta (§3: la puerta lo quita). */
const PREFIJO = "/api/v1/archivos";

/** Las dos formas de la ruta que se aceptan, y la ruta normalizada con la que se despacha. */
export function formasDeRuta(pathname, search = "") {
  const recibida = `${pathname}${search}`;
  let ruta = pathname;
  if (ruta === PREFIJO || ruta.startsWith(`${PREFIJO}/`)) ruta = ruta.slice(PREFIJO.length) || "/";
  if (ruta === "") ruta = "/";
  const formas = [...new Set([recibida, `${ruta}${search}`])];
  return { ruta, formas };
}

/** Borra un archivo de una carpeta de los metadatos **por su descriptor** (no por su ruta, que puede ser un enlace). */
function borrarDe(abrir, nombre) {
  let abierta = null;
  try {
    abierta = abrir();
    rmSync(abierta.en(nombre), { force: true });
  } catch {
    // si no se puede, que lo recoja el sistema: no es un fallo de la petición
  } finally {
    if (abierta !== null) closeSync(abierta.fd);
  }
}

/**
 * El cuerpo de una subida a un archivo temporal, calculando su sha256 por el camino (para la firma).
 *
 * El temporal se crea **dentro de la carpeta abierta** de las subidas a medias (`abrir`), no por su ruta: un `.atenea`
 * que fuera un enlace habría dejado la subida escrita fuera de la raíz. `wx` (crear y que no exista) ya no sigue un
 * enlace plantado en el nombre.
 */
async function aTemporal(req, { carpeta, maximo, que, abrir }) {
  const nombre = `subiendo-${Date.now().toString(36)}-${randomBytes(8).toString("hex")}`;
  const ruta = join(carpeta, nombre);
  const firma = createHash("sha256");
  const metadatos = abrir();
  let salida;
  try {
    salida = createWriteStream(null, { fd: openSync(metadatos.en(nombre), "wx") });
  } finally {
    closeSync(metadatos.fd);
  }
  const falloDeEscritura = new Promise((_, mal) => salida.once("error", mal));
  try {
    const total = await Promise.race([
      consumirCuerpo(req, {
        maximo,
        que,
        alTrozo: (trozo) => {
          firma.update(trozo);
          // Si el disco va más despacio que la red, se para la red un momento (si no, se llenaría la memoria).
          if (!salida.write(trozo)) {
            req.pause();
            salida.once("drain", () => req.resume());
          }
        },
      }),
      falloDeEscritura,
    ]);
    await new Promise((bien, mal) => salida.end((error) => (error ? mal(error) : bien())));
    return { temporal: ruta, sha256: firma.digest("hex"), tamano: total };
  } catch (error) {
    salida.destroy();
    borrarDe(abrir, nombre);
    throw error;
  }
}

/** El servidor. Devuelve cómo escuchar, cómo pararlo y su dirección. */
export function crearServidor({ config, indice, api, enlaces, operaciones, idempotencia, version }) {
  const carpetaTemporal = join(config.raiz, config.metadatos, "subidas");

  /** Borra un temporal de los de `aTemporal` por el descriptor de su carpeta (no por su ruta, que puede ser un enlace). */
  const borrarTemporal = (temporal) => {
    if (temporal) borrarDe(() => operaciones.abrirSubidas(), basename(temporal));
  };
  // §4.4: una firma vale una vez. Las aceptadas se recuerdan la ventana (60 s) para que una petición capturada no se
  // pueda repetir.
  const firmasVistas = crearGuardaDeFirmas({ ventanaMs: config.firmasVentanaMs ?? 60_000 });

  /** Abre el documento de un enlace público, **comprobando y abriendo en el mismo acto** (`abrirDentro`). Como es una
   * ruta pública, cualquier cosa que no sea un documento de la carpeta es un 404, sin explicar nada. Quien llama cierra
   * el descriptor. */
  function abrirDeLoPublico(documento) {
    try {
      return abrirDentro(config.raiz, documento.ruta);
    } catch {
      throw noEsta("El documento de este enlace ya no está.");
    }
  }

  /**
   * El documento de un enlace de descarga, **por su ID** y no por la ruta que se guardó al crearlo: así el enlace sigue
   * valiendo si el archivo se renombra o se mueve (el ID no cambia, que es la gracia del ID) y no sirve al archivo que
   * ocupe esa ruta ahora. Y el borrado se mira de verdad, no «porque ya no está en su sitio».
   */
  function documentoDelEnlace(fila) {
    const documento = fila.archivo_id ? indice.porId(fila.archivo_id) : null;
    if (!documento || documento.borrado !== null) throw noEsta("El documento de este enlace ya no está.");
    return documento;
  }

  // La web de la app (los estáticos, el index.html de cualquier ruta, la vista previa y la página de un enlace).
  const web = crearWeb({ carpeta: config.web, config, indice, enlaces });

  /**
   * El enlace de un token, ya mirado: existe, no está revocado, no ha caducado y le quedan usos. Se mira **antes** de
   * leer el cuerpo de una subida, para que un token que no vale no escriba ni un byte en disco.
   */
  function enlaceDe(token) {
    const fila = enlaces.porToken(token);
    if (!fila) throw noEsta("Este enlace no existe.");
    if (fila.revocado !== null) throw noEsta("Este enlace se ha revocado.");
    if (Date.parse(fila.caduca) <= Date.now()) throw noEsta("Este enlace ha caducado.");
    if (Number(fila.usos_hechos) >= Number(fila.usos)) throw noEsta("Este enlace ya se ha usado todas las veces que valía.");
    return fila;
  }

  /**
   * Sirve un enlace público: descarga, subida o un HEAD que no gasta el uso. `fila` es el enlace ya comprobado
   * (`enlaceDe`) y `temporal` el cuerpo de una subida, que se guarda antes de mirar la firma porque la firma lleva su
   * sha256. Quien llama se lleva el temporal (lo mueve a su sitio) y el `finally` de `atender` no encuentra nada.
   */
  async function atenderPublica({ req, res, metodo, token, fila, temporal, url }) {
    if (metodo === "HEAD") {
      // Un previsualizador que mire el enlace no se lo puede gastar: el HEAD dice lo que hay y no reclama el uso.
      const contestar = (extra) => {
        res.writeHead(200, { ...CABECERAS_BASE, ...extra });
        res.end();
      };
      if (fila.tipo === "descarga") {
        const documento = documentoDelEnlace(fila);
        const abierto = abrirDeLoPublico(documento);
        try {
          contestar({
            "content-type": tipoDe(documento.ruta),
            "content-length": abierto.tamano,
            "content-disposition": disposicion(nombreDe(documento.ruta)),
            "x-atenea-id": documento.id,
          });
        } finally {
          closeSync(abierto.fd);
        }
      } else {
        contestar({ "x-atenea-enlace": "subida" });
      }
      return;
    }

    if (metodo === "GET" && fila.tipo === "descarga") {
      const documento = documentoDelEnlace(fila);
      const abierto = abrirDeLoPublico(documento);
      try {
        const reclamado = enlaces.reclamar(token, { ip: req.socket.remoteAddress ?? null });
        res.writeHead(200, {
          "content-type": tipoDe(documento.ruta),
          "content-length": abierto.tamano,
          "content-disposition": disposicion(nombreDe(documento.ruta)),
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        });
        try {
          // Se sirve desde el descriptor comprobado. Si se corta a medias, el uso se devuelve: un corte de red no puede
          // gastar un enlace de un solo uso.
          await pipeline(createReadStream(null, { fd: abierto.fd, autoClose: false }), res);
          enlaces.anotarBytes(reclamado.id, abierto.tamano);
        } catch (error) {
          enlaces.liberar(reclamado.id);
          throw error;
        }
      } finally {
        closeSync(abierto.fd);
      }
      return;
    }

    if ((metodo === "PUT" || metodo === "POST") && fila.tipo === "subida") {
      if (temporal === null) throw new Fallo(400, "peticion_invalida", "La subida de este enlace va con el archivo en el cuerpo.");
      // El cuerpo ya está leído (la firma de la puerta lleva su sha256) y `guardar` lo pone en su sitio **por el descriptor
      // de la carpeta**, no por una ruta comprobada antes: una carrera de enlaces no puede dejar la subida fuera de la
      // raíz. Si algo falla, el temporal no se queda: lo borra el `finally` de `atender`.
      const reclamado = enlaces.reclamar(token, { ip: req.socket.remoteAddress ?? null });
      const nombre = url.searchParams.get("nombre") ?? fila.nombre;
      const fin = operaciones.guardar(fila.carpeta ?? "", nombre, temporal);
      enlaces.anotarBytes(reclamado.id, fin.tamano ?? 0);
      responderJson(res, 201, { id: fin.id, ruta: fin.ruta, tamano: fin.tamano });
      return;
    }

    throw new Fallo(405, "metodo_no_vale", `Este enlace no admite ${metodo}.`);
  }

  async function atender(req, res) {
    let temporal = null;
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const metodo = (req.method ?? "GET").toUpperCase();
      const { ruta, formas } = formasDeRuta(url.pathname, url.search);

      // La salud no pide firma y no dice nada de nadie: es para el sistema que vigila el servicio. Ni el índice, ni la
      // papelera, ni el último escaneo: eso es de la instalación y cambia solo (§3). Y se mira con `GET` o `HEAD`, como
      // `/ver/<id>`: otro método no es una lectura de la salud, es un 405.
      if (ruta === "/salud" || ruta === "/salud/") {
        if (metodo !== "GET" && metodo !== "HEAD") {
          throw new Fallo(405, "metodo_no_vale", `La salud se mira con GET: ${metodo} no vale.`);
        }
        responderJson(res, 200, { estado: "bien", app: "archivos", version });
        return;
      }

      // Todo lo demás va firmado por la puerta, también la web y lo público (§3, §4.4). Lo barato primero: sin las
      // cabeceras de la puerta, esto ya es un 401, y así no se lee el cuerpo entero (ni se escribe una subida en disco)
      // para luego decir lo mismo. El HMAC se comprueba después, que necesita el sha256.
      exigirCabecerasDeLaPuerta(req.headers);

      // Un enlace público: el token es la credencial. La página la decide el «Accept» y la sirve la web; una subida
      // (PUT o POST) es del servidor, y su token se mira ya, antes de leer el cuerpo. Un token que no se puede ni
      // decodificar (`%zz`) no es un 500: la página de «este enlace no vale», y un 404 si piden los bytes.
      const publico = /^\/(?:compartido|publico)\/([^/]+)$/.exec(ruta);
      let tokenPublico = null;
      let filaPublica = null;
      if (publico !== null) {
        try {
          tokenPublico = decodeURIComponent(publico[1]);
        } catch {
          tokenPublico = null;
        }
        if (tokenPublico !== null && (metodo === "PUT" || metodo === "POST")) filaPublica = enlaceDe(tokenPublico);
      }

      const opciones = api.opcionesDe(metodo, ruta);
      const esSubidaPublica = filaPublica !== null && filaPublica.tipo === "subida";
      const esFlujo = opciones?.flujo === true || esSubidaPublica;
      let cuerpo = Buffer.alloc(0);
      let sha256Cuerpo;

      if (esFlujo) {
        const maximo = esSubidaPublica ? config.maxEnlace : opciones.maximo?.() ?? config.maxSubida;
        const resultado = await aTemporal(req, {
          carpeta: carpetaTemporal,
          maximo,
          que: esSubidaPublica ? "El archivo de este enlace" : "El archivo que se sube",
          // El temporal se crea dentro de la carpeta abierta de las subidas a medias, no por su ruta: un `.atenea` que
          // fuera un enlace habría dejado la subida escrita fuera de la raíz.
          abrir: () => operaciones.abrirSubidas(),
        });
        temporal = resultado.temporal;
        sha256Cuerpo = resultado.sha256;
      } else {
        const maximo = opciones?.maximo?.() ?? MAX_JSON;
        cuerpo = await leerCuerpo(req, { maximo });
        sha256Cuerpo = sha256Hex(cuerpo);
      }

      // La firma de la puerta (§4.4): sin ella no se hace nada, y vale con las dos formas de la ruta.
      const peticion = comprobarFirma({
        clave: config.claveFirma,
        cabeceras: req.headers,
        metodo,
        rutas: formas,
        sha256Cuerpo,
        ahora: Date.now(),
      });
      // Y una firma vale una sola vez: si ya se aceptó dentro de la ventana, es una petición capturada que se repite.
      if (!firmasVistas.apuntar(peticion.firma)) {
        throw sinFirma("Esta firma ya se usó: una petición firmada no se repite (cada una lleva su hora).");
      }

      // La web: los estáticos, el index.html de cualquier ruta y la página de un enlace (con su hoja). Va firmada como
      // todo lo demás —la puerta firma la petición de la web con la sesión del dueño, y la de una ruta pública con
      // `anonimo`—, y ahora se atiende después de comprobar la firma y no antes.
      if (await web.atender(req, res, { metodo, ruta, url })) return;

      // Lo público que no es la página: la descarga y la subida de un enlace.
      if (publico !== null) {
        if (tokenPublico === null) throw noEsta("Este enlace no existe.");
        await atenderPublica({ req, res, metodo, token: tokenPublico, fila: filaPublica ?? enlaceDe(tokenPublico), temporal, url });
        return;
      }

      // La vista previa de un documento (`/ver/<id>`): la pinta la web, pero va firmada y con el permiso «leer» como
      // cualquier lectura. Lo que decide quién ve un documento es la puerta, no una cabecera que no va firmada.
      const vista = /^\/ver\/([^/]+)$/.exec(ruta);
      if (vista !== null) {
        if (metodo !== "GET" && metodo !== "HEAD") {
          throw new Fallo(405, "metodo_no_vale", `Un documento se mira con GET: ${metodo} no vale para la vista previa.`);
        }
        exigirPermiso(peticion.permisos, "leer");
        const id = vista[1];
        let documento;
        try {
          documento = decodeURIComponent(id);
        } catch {
          throw noEsta("No existe ese documento.");
        }
        await web.vistaPrevia(res, metodo, documento);
        return;
      }

      // El cuerpo es JSON solo si lo dice su tipo (o si empieza como un objeto). Los trozos de una subida son bytes
      // tal cual y no se tocan.
      const tipoCuerpo = String(req.headers["content-type"] ?? "").toLowerCase();
      const pareceJson = tipoCuerpo.includes("json") || (tipoCuerpo === "" && cuerpo.length > 0 && (cuerpo[0] === 0x7b || cuerpo[0] === 0x5b));
      let datos = {};
      if (cuerpo.length > 0 && pareceJson) {
        try {
          datos = JSON.parse(cuerpo.toString("utf8"));
        } catch {
          throw new Fallo(400, "peticion_invalida", "El cuerpo no es JSON, o no está bien formado.");
        }
        if (datos === null || typeof datos !== "object" || Array.isArray(datos)) {
          throw new Fallo(400, "peticion_invalida", "El cuerpo tiene que ser un objeto JSON.");
        }
      }

      // La idempotencia de las escrituras (§5): la misma clave, la misma respuesta, sin repetir el efecto.
      const claveIdempotencia = req.headers["idempotency-key"];
      const esEscritura = metodo !== "GET" && metodo !== "HEAD";
      const huella = { metodo, ruta: formas[0], sha256Cuerpo };
      if (esEscritura && claveIdempotencia) {
        const guardada = idempotencia.mirar(claveIdempotencia, huella);
        if (guardada) {
          responderJson(res, guardada.estado, guardada.cuerpo, { "idempotent-replayed": "true" });
          return;
        }
      }

      const contexto = {
        req,
        res,
        url,
        metodo,
        ruta,
        cuerpo: datos,
        crudo: cuerpo,
        temporal,
        sha256: sha256Cuerpo,
        ...peticion,
        sujeto: peticion.sujeto,
      };

      const atendida = await api.atender(contexto);
      if (!atendida) throw new Fallo(404, "ruta_desconocida", `No existe ${metodo} ${ruta}.`);

      if (contexto.respuestaJson !== undefined && !res.headersSent) {
        const estado = contexto.estado ?? 200;
        responderJson(res, estado, contexto.respuestaJson);
        if (esEscritura && claveIdempotencia) idempotencia.apuntar(claveIdempotencia, huella, estado, contexto.respuestaJson);
      }
    } catch (error) {
      // Si se contesta antes de haber leído todo el cuerpo (el 401 temprano, el 413 de una subida que se pasa), el
      // cliente sigue enviando: se sigue leyendo y tirando lo que llegue para que le llegue la respuesta en vez de un
      // corte de conexión. Con su tope: drenar no es regalar el socket a quien insista.
      drenar(req);
      responderFallo(res, error);
    } finally {
      // El temporal de una subida se va siempre: si salió bien, el handler ya lo habrá movido a su sitio.
      if (temporal !== null) borrarTemporal(temporal);
    }
  }

  const servidor = createServer((req, res) => {
    atender(req, res).catch((error) => {
      responderFallo(res, error);
    });
  });

  return {
    servidor,
    /** Empieza a escuchar en el sitio de la configuración y dice en cuál. */
    escuchar() {
      return new Promise((bien, mal) => {
        servidor.once("error", mal);
        servidor.listen(config.puerto, config.escucha, () => {
          servidor.off("error", mal);
          const direccion = servidor.address();
          bien({ puerto: direccion.port, escucha: direccion.address });
        });
      });
    },
    cerrar() {
      return new Promise((bien) => {
        servidor.close(() => bien());
        servidor.closeAllConnections?.();
      });
    },
    get puerto() {
      return servidor.address()?.port ?? config.puerto;
    },
  };
}
