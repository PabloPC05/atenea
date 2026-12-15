// Sacar texto de los documentos: lo que se puede leer, lo que no, y cómo se avisa.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SinTexto, extraerTexto, podeLeerTexto, trozoAlrededor } from "../src/texto.mjs";
import { borrarCarpeta, carpetaTemporal, docxConTexto, escribir, pdfConTexto, zipConEntradas } from "./apoyo.mjs";

/** Escribe un archivo con esos bytes en una carpeta temporal y devuelve su ruta absoluta. */
function conArchivo(nombre, contenido) {
  const carpeta = carpetaTemporal("atenea-texto-");
  const ruta = join(carpeta, nombre);
  writeFileSync(ruta, contenido);
  return { ruta, carpeta };
}

/** ¿Está `pdftotext` en esta máquina? Si no, las pruebas de PDF se saltan, pero se dice. */
function hayPdfToText() {
  const { ruta, carpeta } = conArchivo("prueba.pdf", pdfConTexto("hola"));
  try {
    extraerTexto(ruta);
    return true;
  } catch (error) {
    if (error.falta === "pdftotext") return false;
    return true; // está, pero este PDF no le gusta: no es cosa de la prueba
  } finally {
    borrarCarpeta(carpeta);
  }
}

test("un archivo de texto se lee tal cual, con sus acentos", () => {
  const { ruta, carpeta } = conArchivo("notas.txt", "Mañana, a las 9: «reunión».\n");
  try {
    assert.equal(extraerTexto(ruta), "Mañana, a las 9: «reunión».\n");
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("un archivo sin extensión que es texto también se lee", () => {
  const { ruta, carpeta } = conArchivo("LEEME", "sin extensión, pero es texto");
  try {
    assert.equal(extraerTexto(ruta), "sin extensión, pero es texto");
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("un binario se rechaza con un motivo, no con un texto inventado", () => {
  const { ruta, carpeta } = conArchivo("imagen.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));
  try {
    assert.throws(() => extraerTexto(ruta), (error) => error instanceof SinTexto && /binario/.test(error.message));
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("un .docx se abre y suelta el texto de sus párrafos", () => {
  const { ruta, carpeta } = conArchivo("memoria.docx", docxConTexto("Primera línea del documento"));
  try {
    const texto = extraerTexto(ruta);
    assert.match(texto, /Primera línea del documento/);
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("un .xlsx suelta sus hojas y sus celdas", () => {
  const libro = zipConEntradas({
    "xl/workbook.xml": '<workbook><sheets><sheet name="Gastos" sheetId="1"/></sheets></workbook>',
    "xl/sharedStrings.xml": "<sst><si><t>Concepto</t></si><si><t>Importe</t></si></sst>",
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Luz</t></is></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>',
  });
  const { ruta, carpeta } = conArchivo("gastos.xlsx", libro);
  try {
    const texto = extraerTexto(ruta);
    assert.match(texto, /--- Hoja Gastos ---/);
    assert.match(texto, /Concepto\tImporte/);
    assert.match(texto, /Luz\t42/);
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("un OpenDocument se lee de su content.xml", () => {
  const odt = zipConEntradas({ "content.xml": '<office:text><text:p>Hola <text:span>mundo</text:span></text:p><text:p>Otra línea</text:p></office:text>' });
  const { ruta, carpeta } = conArchivo("carta.odt", odt);
  try {
    const texto = extraerTexto(ruta);
    assert.match(texto, /Hola mundo/);
    assert.match(texto, /Otra línea/);
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("un .zip enseña lo que lleva dentro", () => {
  const { ruta, carpeta } = conArchivo("paquete.zip", zipConEntradas({ "uno.txt": "uno", "dos.txt": "dos" }));
  try {
    const texto = extraerTexto(ruta);
    assert.match(texto, /uno\.txt/);
    assert.match(texto, /dos\.txt/);
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("un .docx que en realidad no lo es se dice, sin inventarse nada", () => {
  const { ruta, carpeta } = conArchivo("falso.docx", "esto no es un zip");
  try {
    assert.throws(() => extraerTexto(ruta), SinTexto);
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("las páginas solo valen para PDF", () => {
  const { ruta, carpeta } = conArchivo("notas.txt", "texto");
  try {
    assert.throws(() => extraerTexto(ruta, { paginas: "1-2" }), /solo valen para PDF/);
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("el texto de un PDF, si está pdftotext", (t) => {
  if (!hayPdfToText()) {
    t.skip("esta máquina no tiene pdftotext (poppler): no se puede comprobar el texto del PDF");
    return;
  }
  const { ruta, carpeta } = conArchivo("tramite.pdf", pdfConTexto("Certificado de notas"));
  try {
    const texto = extraerTexto(ruta);
    assert.match(texto, /Certificado de notas/);
  } finally {
    borrarCarpeta(carpeta);
  }
});

test("podeLeerTexto dice que sí a los documentos y que no a lo claramente binario", () => {
  for (const nombre of ["a.pdf", "b.docx", "c.pptx", "d.xlsx", "e.odt", "f.txt", "g.md", "h.csv", "sin-extension"]) {
    assert.equal(podeLeerTexto(nombre), true, nombre);
  }
  for (const nombre of ["foto.jpg", "video.mp4", "cancion.mp3", "paquete.zip", "fuente.woff2", "programa.exe"]) {
    assert.equal(podeLeerTexto(nombre), false, nombre);
  }
});

test("trozoAlrededor saca el resumen por donde se acertó, y las primeras palabras si no", () => {
  const texto = `${"relleno ".repeat(40)}la palabra clave está aquí${" relleno".repeat(40)}`;
  const alrededor = trozoAlrededor(texto, ["clave"], { largo: 60 });
  assert.match(alrededor, /clave/);
  assert.ok(alrededor.length <= 70);
  assert.ok(alrededor.startsWith("…"), "dice que hay más antes");

  assert.equal(trozoAlrededor("", ["x"]), "");
  assert.equal(trozoAlrededor("solo un poco de texto", ["no-está"], { largo: 10 }), "solo un po…");
});
