// Los enlaces para compartir: caducidad, un solo uso, revocación y los usos que se devuelven si algo se corta.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { abrirIndice } from "../src/indice/indice.mjs";
import { crearEnlaces } from "../src/enlaces.mjs";
import { borrarCarpeta, carpetaTemporal, escribir } from "./apoyo.mjs";

async function conEnlaces(cuerpo) {
  const carpeta = carpetaTemporal();
  const raiz = join(carpeta, "archivos");
  const config = { urlPublica: "https://atenea.ejemplo.com" };
  const indice = abrirIndice({ rutaBd: join(carpeta, "indice", "index.sqlite"), raiz, esperaHashS: 0 });
  const enlaces = crearEnlaces({ indice, config });
  try {
    await cuerpo({ enlaces, indice, raiz });
  } finally {
    indice.cerrar();
    borrarCarpeta(carpeta);
  }
}

/** Un documento de verdad en el índice, con su ID. */
function unDocumento(indice, raiz, nombre = "informe.pdf", contenido = "el informe") {
  escribir(raiz, nombre, contenido);
  return indice.registrar(nombre);
}

test("un enlace se crea con caducidad y de un solo uso, y el token no se guarda entero", async () => {
  await conEnlaces(async ({ enlaces, indice, raiz }) => {
    const documento = unDocumento(indice, raiz);
    const enlace = enlaces.crear({ archivoId: documento.id, sujeto: "agente:prueba" });

    assert.match(enlace.id, /^e_/);
    assert.equal(enlace.tipo, "descarga");
    assert.equal(enlace.usos, 1);
    assert.equal(enlace.documento, documento.id);
    assert.match(enlace.url, /^https:\/\/atenea\.ejemplo\.com\/api\/v1\/archivos\/compartido\//);
    assert.ok(Date.parse(enlace.caduca) > Date.now() + 6 * 24 * 3600 * 1000, "siete días por defecto");

    // En la base solo está el sha256: ni el token ni el enlace.
    const filas = indice.bd.prepare("SELECT token_sha256 FROM enlaces").all();
    assert.equal(filas.length, 1);
    assert.notEqual(filas[0].token_sha256, enlace.token);
    assert.match(filas[0].token_sha256, /^[a-f0-9]{64}$/);
    const volcado = JSON.stringify(indice.bd.prepare("SELECT * FROM enlaces").all());
    assert.ok(!volcado.includes(enlace.token), "un volcado de la base no da el enlace");
  });
});

test("un enlace de un solo uso se gasta una vez, y la segunda da 404", async () => {
  await conEnlaces(async ({ enlaces, indice, raiz }) => {
    const documento = unDocumento(indice, raiz);
    const enlace = enlaces.crear({ archivoId: documento.id });

    const reclamado = enlaces.reclamar(enlace.token, { ip: "127.0.0.1" });
    assert.equal(reclamado.usos_hechos, 1);
    assert.notEqual(reclamado.usado, null);
    assert.equal(reclamado.ip, "127.0.0.1");

    assert.throws(() => enlaces.reclamar(enlace.token), /ya se ha usado/);
  });
});

test("si la descarga se corta, el uso se devuelve y el enlace sigue valiendo", async () => {
  await conEnlaces(async ({ enlaces, indice, raiz }) => {
    const documento = unDocumento(indice, raiz);
    const enlace = enlaces.crear({ archivoId: documento.id });

    const reclamado = enlaces.reclamar(enlace.token);
    enlaces.liberar(reclamado.id);
    const otraVez = enlaces.reclamar(enlace.token);
    assert.equal(otraVez.usos_hechos, 1, "el corte no ha gastado el enlace");
  });
});

test("un enlace de varios usos vale los que se digan y ni uno más", async () => {
  await conEnlaces(async ({ enlaces, indice, raiz }) => {
    const documento = unDocumento(indice, raiz);
    const enlace = enlaces.crear({ archivoId: documento.id, usos: 3 });
    for (let i = 1; i <= 3; i++) assert.equal(enlaces.reclamar(enlace.token).usos_hechos, i);
    assert.throws(() => enlaces.reclamar(enlace.token), /ya se ha usado/);
  });
});

test("revocar vale en la petición siguiente", async () => {
  await conEnlaces(async ({ enlaces, indice, raiz }) => {
    const documento = unDocumento(indice, raiz);
    const enlace = enlaces.crear({ archivoId: documento.id });
    assert.equal(enlaces.porToken(enlace.token).revocado, null);

    const revocado = enlaces.revocar(enlace.id);
    assert.notEqual(revocado.revocado, null);
    assert.equal(revocado.vivo, false);
    assert.throws(() => enlaces.reclamar(enlace.token), /revocado/);

    // Revocar dos veces no es un error: se queda como estaba.
    assert.notEqual(enlaces.revocar(enlace.id).revocado, null);
  });
});

test("un enlace caducado no vale, y la caducidad tiene sus topes", async () => {
  await conEnlaces(async ({ enlaces, indice, raiz }) => {
    const documento = unDocumento(indice, raiz);
    const enlace = enlaces.crear({ archivoId: documento.id, caducaSegundos: 60 });
    indice.bd.prepare("UPDATE enlaces SET caduca = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), enlace.id);
    assert.throws(() => enlaces.reclamar(enlace.token), /caducado/);

    assert.throws(() => enlaces.crear({ archivoId: documento.id, caducaSegundos: 10 }), /al menos un minuto/);
    assert.throws(() => enlaces.crear({ archivoId: documento.id, caducaSegundos: 60 * 60 * 24 * 31 }), /no puede durar más/);
    assert.throws(() => enlaces.crear({ archivoId: documento.id, usos: 0 }), /de 1 a/);
    assert.throws(() => enlaces.crear({ archivoId: documento.id, usos: 5000 }), /de 1 a/);
  });
});

test("no se comparte lo que está en la papelera ni lo que no existe", async () => {
  await conEnlaces(async ({ enlaces, indice, raiz }) => {
    const documento = unDocumento(indice, raiz);
    indice.borrarSuave(documento.id);
    assert.throws(() => enlaces.crear({ archivoId: documento.id }), /papelera/);
    assert.throws(() => enlaces.crear({ archivoId: "f_0tt4v9zw" }), /No existe/);
    assert.throws(() => enlaces.crear({}), /necesita el documento/);
    assert.throws(() => enlaces.crear({ archivoId: documento.id, tipo: "otra" }), /descarga» o «subida/);
  });
});

test("un enlace de subida guarda dónde y con qué nombre", async () => {
  await conEnlaces(async ({ enlaces }) => {
    const enlace = enlaces.crear({ tipo: "subida", carpeta: "Recibidos", nombre: "desde-fuera.txt" });
    assert.equal(enlace.tipo, "subida");
    assert.equal(enlace.carpeta, "Recibidos");
    assert.equal(enlace.nombre, "desde-fuera.txt");
    assert.equal(enlace.tipo === "subida" && enlace.documento, null);
    assert.throws(() => enlaces.crear({ tipo: "subida", carpeta: "" }), /necesita el nombre/);

    const fila = enlaces.reclamar(enlace.token);
    assert.equal(fila.carpeta, "Recibidos");
  });
});

test("la lista de enlaces dice su estado y no enseña ningún token", async () => {
  await conEnlaces(async ({ enlaces, indice, raiz }) => {
    const documento = unDocumento(indice, raiz);
    const uno = enlaces.crear({ archivoId: documento.id, sujeto: "agente:uno" });
    const dos = enlaces.crear({ archivoId: documento.id, sujeto: "agente:uno" });
    enlaces.revocar(dos.id);
    const otroAgente = enlaces.crear({ archivoId: documento.id, sujeto: "agente:dos" });

    const todos = enlaces.listar();
    assert.equal(todos.total, 3);
    assert.ok(!JSON.stringify(todos).includes(uno.token));
    assert.ok(!JSON.stringify(todos).includes(dos.token));
    assert.ok(!JSON.stringify(todos).includes(otroAgente.token));

    const mios = enlaces.listar({ sujeto: "agente:uno" });
    assert.equal(mios.total, 2);
    assert.ok(mios.elementos.every((e) => e.revocado !== null || e.vivo));

    const paginados = enlaces.listar({ limite: 2 });
    assert.equal(paginados.elementos.length, 2);
    assert.ok(paginados.siguiente);
  });
});

test("los bytes servidos se apuntan, y un token inventado no existe", async () => {
  await conEnlaces(async ({ enlaces, indice, raiz }) => {
    const documento = unDocumento(indice, raiz, "grande.bin", "x".repeat(1000));
    const enlace = enlaces.crear({ archivoId: documento.id });
    const reclamado = enlaces.reclamar(enlace.token);
    enlaces.anotarBytes(reclamado.id, 1000);
    assert.equal(enlaces.porId(enlace.id).bytes, 1000);

    assert.equal(enlaces.porToken("inventado"), null);
    assert.equal(enlaces.porToken(""), null);
    assert.throws(() => enlaces.reclamar("inventado"), /no existe/);
    assert.throws(() => enlaces.revocar("e_00000000"), /No existe el enlace/);
  });
});
