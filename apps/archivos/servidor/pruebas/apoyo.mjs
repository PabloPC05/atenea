// Apoyo para las pruebas: carpetas temporales, árboles de archivos y, más abajo, peticiones firmadas como las manda
// la puerta. Nada sale de 127.0.0.1 ni toca nada de nadie.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHmac, createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { montar } from "../src/principal.mjs";

/** Una carpeta temporal propia de la prueba (se borra al terminar). */
export function carpetaTemporal(prefijo = "atenea-prueba-") {
  return mkdtempSync(join(tmpdir(), prefijo));
}

/** Escribe un archivo (creando sus carpetas) dentro de la raíz. Devuelve su ruta absoluta. */
export function escribir(raiz, rel, contenido = "hola") {
  const absoluta = join(raiz, rel);
  mkdirSync(dirname(absoluta), { recursive: true });
  writeFileSync(absoluta, contenido);
  return absoluta;
}

/** Borra una carpeta temporal sin quejarse si ya no está. */
export function borrarCarpeta(ruta) {
  rmSync(ruta, { recursive: true, force: true });
}

/** Los IDs de un índice, por ruta, para comparar antes y después. */
export function idsPorRuta(indice) {
  return new Map(indice.vivos().map((f) => [f.ruta, f.id]));
}

/**
 * La firma de la puerta (§4.4): HMAC-SHA256 en hex de
 * `<método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>`.
 */
export function firmar({ clave, metodo, ruta, sujeto, permisos, hora, cuerpo = "" }) {
  const sha = createHash("sha256").update(cuerpo).digest("hex");
  const mensaje = [metodo.toUpperCase(), ruta, sujeto, permisos, String(hora), sha].join("\n");
  return createHmac("sha256", clave).update(mensaje).digest("hex");
}

/**
 * Las cabeceras de una ruta pública: la firma que manda la puerta para lo anónimo (§3) —sujeto `anonimo` y sin
 * permisos—, que es con la que llegan la página de un enlace, su hoja y los bytes si se los piden así.
 */
export function cabecerasAnonimas({ clave, metodo = "GET", ruta, hora = horaDePeticion(), cuerpo = "" }) {
  return cabecerasDeLaPuerta({ clave, metodo, ruta, sujeto: "anonimo", permisos: "", hora, cuerpo });
}

/** Las cabeceras que pondría la puerta, con la firma de verdad. */
export function cabecerasDeLaPuerta({ clave, metodo, ruta, sujeto = "agente:prueba", permisos = "leer,enviar,gestionar", hora = horaDePeticion(), cuerpo = "" }) {
  return {
    "x-atenea-sujeto": sujeto,
    "x-atenea-permisos": permisos,
    "x-atenea-hora": String(hora),
    "x-atenea-firma": firmar({ clave, metodo, ruta, sujeto, permisos, hora, cuerpo }),
  };
}

/** Un `suplemento` pequeño para no repetir el patrón de «arrancar, probar, parar». */
export async function esperarHasta(comprobar, { limiteMs = 3000, cadaMs = 25, que = "algo" } = {}) {
  const fin = Date.now() + limiteMs;
  for (;;) {
    const valor = await comprobar();
    if (valor) return valor;
    if (Date.now() > fin) throw new Error(`se acabó la espera de ${que}`);
    await new Promise((r) => setTimeout(r, cadaMs));
  }
}

/**
 * La hora de una petición firmada. Como la puerta de verdad, cada petición lleva su propia hora: dos peticiones
 * idénticas en el mismo milisegundo darían la misma firma, y §4.4 dice que una firma solo vale una vez.
 */
let ultimaHora = 0;
export function horaDePeticion() {
  ultimaHora = Math.max(Date.now(), ultimaHora + 1);
  return ultimaHora;
}

/** La clave compartida de las pruebas (no es un secreto de nadie, y no sale de aquí). */
export const CLAVE_DE_PRUEBA = "clave-de-prueba-para-la-firma-puerta-app";

// --- archivos de juguete para probar la lectura de documentos ------------------------------------------------

/** La tabla del CRC-32, para armar zips a mano sin depender de programas de fuera. */
const TABLA_CRC = (() => {
  const tabla = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabla[n] = c;
  }
  return tabla;
})();

function crc32(datos) {
  let c = 0xffffffff;
  for (const b of datos) c = TABLA_CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Un zip sin comprimir con las entradas que se le den (para hacer un .docx de juguete sin el programa `zip`). */
export function zipConEntradas(entradas) {
  const locales = [];
  const centrales = [];
  let desplazamiento = 0;
  for (const [nombre, contenido] of Object.entries(entradas)) {
    const datos = Buffer.from(contenido, "utf8");
    const nombreBuf = Buffer.from(nombre, "utf8");
    const crc = crc32(datos);

    const local = Buffer.alloc(30 + nombreBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // sin comprimir
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(datos.length, 18);
    local.writeUInt32LE(datos.length, 22);
    local.writeUInt16LE(nombreBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nombreBuf.copy(local, 30);
    locales.push(local, datos);

    const central = Buffer.alloc(46 + nombreBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(datos.length, 20);
    central.writeUInt32LE(datos.length, 24);
    central.writeUInt16LE(nombreBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(desplazamiento, 42);
    nombreBuf.copy(central, 46);
    centrales.push(central);

    desplazamiento += local.length + datos.length;
  }
  const carpeta = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(0, 4);
  fin.writeUInt16LE(0, 6);
  fin.writeUInt16LE(centrales.length, 8);
  fin.writeUInt16LE(centrales.length, 10);
  fin.writeUInt32LE(carpeta.length, 12);
  fin.writeUInt32LE(desplazamiento, 16);
  fin.writeUInt16LE(0, 20);
  return Buffer.concat([...locales, carpeta, fin]);
}

/** Un .docx de juguete, con un párrafo con ese texto. */
export function docxConTexto(texto) {
  const escapar = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return zipConEntradas({
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${escapar(texto)}</w:t></w:r></w:p></w:body></w:document>`,
  });
}

/** Un PDF mínimo pero válido, con una línea de texto sin comprimir (lo que lee `pdftotext`). */
export function pdfConTexto(texto) {
  const escapar = (t) => String(t).replace(/([\\()])/g, "\\$1");
  const flujo = `BT /F1 18 Tf 72 700 Td (${escapar(texto)}) Tj ET`;
  const objetos = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${flujo.length} >>\nstream\n${flujo}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let salida = "%PDF-1.4\n";
  const posiciones = [];
  objetos.forEach((cuerpo, i) => {
    posiciones.push(salida.length);
    salida += `${i + 1} 0 obj\n${cuerpo}\nendobj\n`;
  });
  const inicioXref = salida.length;
  salida += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (const posicion of posiciones) salida += `${String(posicion).padStart(10, "0")} 00000 n \n`;
  salida += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${inicioXref}\n%%EOF\n`;
  return Buffer.from(salida, "latin1");
}

/** La configuración base de una prueba, con `extra` encima (para reutilizar la misma carpeta entre arranques). */
export function configDePrueba(carpeta, extra = {}) {
  return {
    raiz: join(carpeta, "archivos"),
    indice: join(carpeta, "indice", "index.sqlite"),
    metadatos: ".atenea",
    escucha: "127.0.0.1",
    puerto: 0,
    urlPublica: "https://atenea.ejemplo.com",
    claveFirma: CLAVE_DE_PRUEBA,
    maxSubida: 32 * 1024 * 1024,
    maxTrozo: 1024 * 1024,
    maxEnlace: 8 * 1024 * 1024,
    papeleraDias: 30,
    escaneoMs: 0,
    idempotenciaMs: 24 * 3600 * 1000,
    maxTexto: 100_000,
    exclusiones: "",
    esperaHashS: 0,
    firmasVentanaMs: 60_000,
    eventosMaximos: 8,
    ...extra,
  };
}

/**
 * Monta el servidor entero en una carpeta temporal, en un puerto libre de 127.0.0.1, y lo cierra al terminar.
 * Devuelve también `pedir`, que arma las peticiones firmadas como las mandaría la puerta.
 */
export async function conServidor(cuerpo, { config: extra = {}, preparar = null } = {}) {
  const carpeta = carpetaTemporal();
  const config = configDePrueba(carpeta, extra);
  const piezas = montar(config);
  if (preparar) await preparar(piezas);
  const direccion = await piezas.servidor.escuchar();
  const base = `http://127.0.0.1:${direccion.puerto}`;
  const pedir = (opciones) => pedirFirmada(base, { clave: config.claveFirma, ...opciones });
  try {
    await cuerpo({ ...piezas, base, config, carpeta, pedir });
  } finally {
    await piezas.servidor.cerrar();
    piezas.indice.cerrar();
    borrarCarpeta(carpeta);
  }
}

/**
 * Una petición firmada de verdad. `cuerpo` puede ser un objeto (va en JSON), un Buffer (va tal cual) o nada.
 * `firmaMal` manda una firma que no cuadra, para probar el 401.
 */
export async function pedirFirmada(base, { metodo = "GET", ruta = "/", cuerpo = null, clave = CLAVE_DE_PRUEBA, sujeto = "agente:prueba", permisos = "leer,enviar,gestionar", hora = horaDePeticion(), firmaMal = false, cabeceras = {}, flujo = false } = {}) {
  let enviar = null;
  let tipoCuerpo = null;
  if (cuerpo !== null && cuerpo !== undefined) {
    if (Buffer.isBuffer(cuerpo)) {
      enviar = cuerpo;
      tipoCuerpo = "application/octet-stream";
    } else if (typeof cuerpo === "string") {
      enviar = Buffer.from(cuerpo, "utf8");
      tipoCuerpo = "text/plain; charset=utf-8";
    } else {
      enviar = Buffer.from(JSON.stringify(cuerpo), "utf8");
      tipoCuerpo = "application/json";
    }
  }

  // Se firma la ruta tal y como la va a ver el servidor: la que sale de la URL ya codificada (con acentos y espacios
  // `fetch` la codifica, y firmar el texto de antes daría una firma que no cuadra).
  const destino = new URL(`${base}${ruta}`);
  const rutaFirmada = `${destino.pathname}${destino.search}`;
  const cuerpoFirmado = enviar ?? Buffer.alloc(0);
  const firma = firmar({ clave: firmaMal ? `${clave}-otra` : clave, metodo, ruta: rutaFirmada, sujeto, permisos, hora, cuerpo: cuerpoFirmado });
  const encabezados = {
    ...cabecerasDeLaPuerta({ clave, metodo, ruta: rutaFirmada, sujeto, permisos, hora, cuerpo: cuerpoFirmado }),
    ...cabeceras,
    "x-atenea-firma": firma,
  };
  if (tipoCuerpo) encabezados["content-type"] = tipoCuerpo;
  if (enviar) encabezados["content-length"] = String(enviar.length);

  const respuesta = await fetch(destino, { method: metodo, headers: encabezados, body: enviar });
  const texto = await respuesta.text();
  let datos = null;
  if ((respuesta.headers.get("content-type") ?? "").includes("json") && texto !== "") {
    try {
      datos = JSON.parse(texto);
    } catch {
      datos = null;
    }
  }
  return { estado: respuesta.status, cabeceras: respuesta.headers, datos, texto, respuesta };
}
