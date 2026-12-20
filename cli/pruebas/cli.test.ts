// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Pruebas del comando: caja negra, lanzando `atenea` de verdad contra la puerta de juguete en 127.0.0.1.
// Nada de servicios reales ni de la configuración de nadie: cada prueba tiene su carpeta temporal.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { carpetaTemporal, correr, guardarClave, type Corrida } from "./auxiliar.ts";
import { levantarPuerta, type PuertaDeJuguete } from "./puerta-juguete.ts";

let puerta: PuertaDeJuguete;
let temporal: Awaited<ReturnType<typeof carpetaTemporal>>;

const CLAVE_GESTIONAR = "clave-gestionar-0123456789";
const CLAVE_ENVIAR = "clave-enviar-0123456789";
const CLAVE_LEER = "clave-leer-0123456789";

beforeEach(async () => {
	puerta = await levantarPuerta();
	temporal = await carpetaTemporal();
});

afterEach(async () => {
	await puerta.cerrar();
	await temporal.limpiar();
});

/** Corre `atenea` contra la puerta de juguete con la clave que se diga. */
function atenea(args: string[], opciones: { clave?: string; entorno?: Record<string, string>; entrada?: string | Buffer } = {}): Promise<Corrida> {
	return correr(args, {
		ATENEA_URL: puerta.url,
		ATENEA_CLAVE: opciones.clave ?? CLAVE_GESTIONAR,
		HOME: temporal.raiz,
		XDG_CONFIG_HOME: temporal.config,
		...opciones.entorno
	}, opciones.entrada);
}

const escrituras = () => puerta.peticiones.filter((peticion) => peticion.metodo !== "GET");

describe("uso y configuración", () => {
	it("--version y --help no necesitan la puerta", async () => {
		const version = await correr(["--version"]);
		assert.equal(version.codigo, 0);
		assert.match(version.salida, /^atenea 0\.1\.0/);

		const ayuda = await correr(["--help"]);
		assert.equal(ayuda.codigo, 0);
		assert.match(ayuda.salida, /atenea buscar <texto…>/);
		assert.match(ayuda.salida, /Códigos de salida/);
	});

	it("sin ATENEA_URL sale con 3 y lo explica", async () => {
		const { codigo, error } = await correr(["buscar", "factura"]);
		assert.equal(codigo, 3);
		assert.match(error, /falta ATENEA_URL/);
	});

	it("no habla sin TLS con una puerta que no es la propia máquina", async () => {
		const { codigo, error } = await atenea(["buscar", "x"], { entorno: { ATENEA_URL: "http://atenea.ejemplo.com" } });
		assert.equal(codigo, 3);
		assert.match(error, /sin TLS/);
	});

	it("sin clave en ningún sitio sale con 3 y dice dónde ponerla", async () => {
		const { codigo, error } = await correr(["buscar", "x"], { ATENEA_URL: puerta.url, HOME: temporal.raiz, XDG_CONFIG_HOME: temporal.config });
		assert.equal(codigo, 3);
		assert.match(error, /no encuentro la clave/);
		assert.match(error, /atenea\/clave/);
	});

	it("la clave del archivo por defecto vale, pero solo si está en 0600", async () => {
		await guardarClave(temporal.config, CLAVE_LEER, 0o644);
		const abierta = await correr(["buscar", "factura"], {
			ATENEA_URL: puerta.url,
			HOME: temporal.raiz,
			XDG_CONFIG_HOME: temporal.config
		});
		assert.equal(abierta.codigo, 3);
		assert.match(abierta.error, /chmod 600/);

		await guardarClave(temporal.config, CLAVE_LEER, 0o600);
		const buena = await correr(["buscar", "factura"], {
			ATENEA_URL: puerta.url,
			HOME: temporal.raiz,
			XDG_CONFIG_HOME: temporal.config
		});
		assert.equal(buena.codigo, 0);
		assert.match(buena.salida, /Factura de noviembre/);
	});

	it("una opción que no existe es un error de uso (2)", async () => {
		const { codigo, error } = await atenea(["buscar", "x", "--raro"]);
		assert.equal(codigo, 2);
		assert.match(error, /opción desconocida --raro/);
	});
	it("una orden que no existe sugiere lo que hay (2)", async () => {
		const { codigo, error } = await atenea(["enviar"]);
		assert.equal(codigo, 2);
		assert.match(error, /no existe «enviar».*correo, archivos y memoria/s);
	});

	it("sin conexión sale con 7", async () => {
		const { codigo, error } = await atenea(["buscar", "x"], { entorno: { ATENEA_URL: "http://127.0.0.1:1" } });
		assert.equal(codigo, 7);
		assert.match(error, /no pude hablar con la puerta/);
	});

	it("salud no necesita clave", async () => {
		const { codigo, salida } = await correr(["salud"], { ATENEA_URL: puerta.url, HOME: temporal.raiz });
		assert.equal(codigo, 0);
		assert.equal(salida.trim(), "bien · versión juguete");
	});
});

describe("buscar", () => {
	it("una línea por resultado y el formato compacto del contrato", async () => {
		const { codigo, salida } = await atenea(["buscar", "factura"]);
		assert.equal(codigo, 0);
		const lineas = salida.trim().split("\n");
		assert.ok(lineas.length >= 2, `esperaba varias líneas, salió: ${salida}`);
		assert.match(lineas[0] as string, /^c_3hq8z0v2k1ma · 2026-11-26 · correo · Factura de noviembre/);
	});

	it("--json da el objeto entero", async () => {
		const { codigo, salida } = await atenea(["buscar", "café", "--json"]);
		assert.equal(codigo, 0);
		const datos = JSON.parse(salida) as { total: number; resultados: { id: string; tipo: string; titulo: string }[] };
		assert.equal(typeof datos.total, "number");
		assert.ok(datos.resultados.some((resultado) => resultado.id === "temas/cafe.md" && resultado.tipo === "nota"));
	});

	it("--limite se lo dice a la puerta", async () => {
		await atenea(["buscar", "e", "--limite", "3"]);
		const buscar = puerta.peticiones.find((peticion) => peticion.ruta === "/api/v1/buscar");
		assert.equal(buscar?.consulta.limite, "3");
		assert.equal(buscar?.consulta.q, "e");
	});

	it("--en pregunta a cada parte y junta los resultados", async () => {
		const { codigo, salida } = await atenea(["buscar", "factura", "--en", "correo,archivos"]);
		assert.equal(codigo, 0);
		const rutas = puerta.peticiones.map((peticion) => peticion.ruta);
		assert.ok(rutas.includes("/api/v1/correo/buscar"));
		assert.ok(rutas.includes("/api/v1/archivos/buscar"));
		assert.ok(!rutas.includes("/api/v1/buscar"));
		assert.match(salida, /c_3hq8z0v2k1ma/);
	});

	it("si una parte falla, avisa por stderr y salen las demás (código 0)", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({ fallos: { "/api/v1/correo/buscar": 500 } });
		const { codigo, salida, error } = await atenea(["buscar", "e", "--en", "correo,archivos,memoria"]);
		assert.equal(codigo, 0);
		assert.match(error, /la parte «correo» no contestó/);
		assert.ok(salida.trim().length > 0, "las otras partes tienen que dar resultados");
	});

	it("si no contesta ninguna parte, sale con el código del fallo", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({
			fallos: { "/api/v1/correo/buscar": 500, "/api/v1/archivos/buscar": 500, "/api/v1/memoria/buscar": 500 }
		});
		const { codigo, error } = await atenea(["buscar", "e", "--en", "correo,archivos"]);
		assert.equal(codigo, 1);
		assert.match(error, /no contestó/);
	});

	it("--en con una parte que no existe es error de uso", async () => {
		const { codigo, error } = await atenea(["buscar", "x", "--en", "correo,papeles"]);
		assert.equal(codigo, 2);
		assert.match(error, /--en no conoce «papeles»/);
	});

	it("sin resultados no imprime nada y sale con 0", async () => {
		const { codigo, salida } = await atenea(["buscar", "zzzz-no-existe"]);
		assert.equal(codigo, 0);
		assert.equal(salida, "");
	});
});

describe("leer, usos y citar", () => {
	it("leer un documento da la ficha y el contenido", async () => {
		const { codigo, salida } = await atenea(["leer", "f_3p8n2wqz"]);
		assert.equal(codigo, 0);
		const lineas = salida.trimEnd().split("\n");
		assert.match(lineas[0] as string, /^f_3p8n2wqz · 2026-11-20 · archivo · lista\.md/);
		assert.match(salida, /# Lista/);
	});

	it("leer un correo y una nota", async () => {
		const correo = await atenea(["leer", "c_3hq8z0v2k1ma"]);
		assert.equal(correo.codigo, 0);
		assert.match(correo.salida, /Factura de noviembre/);
		assert.match(correo.salida, /Te paso la factura/);

		const nota = await atenea(["leer", "temas/cafe.md"]);
		assert.equal(nota.codigo, 0);
		assert.match(nota.salida, /Espresso, filtrado y moka/);
	});

	it("leer --json da el elemento entero", async () => {
		const { salida } = await atenea(["leer", "f_7k2m9xqa", "--json"]);
		const datos = JSON.parse(salida) as { id: string; ruta: string; tipo: string };
		assert.equal(datos.id, "f_7k2m9xqa");
		assert.equal(datos.ruta, "Facturas/factura-noviembre.pdf");
		assert.equal(datos.tipo, "archivo");
	});

	it("leer lo que no existe sale con 6", async () => {
		const { codigo, error } = await atenea(["leer", "c_000000000000"]);
		assert.equal(codigo, 6);
		assert.match(error, /no hay el correo c_000000000000/);
	});

	it("usos dice qué notas citan el documento", async () => {
		const { codigo, salida } = await atenea(["usos", "f_7k2m9xqa"]);
		assert.equal(codigo, 0);
		assert.match(salida, /proyectos\/alfa\.md/);
	});

	it("usos de una nota es error de uso", async () => {
		const { codigo, error } = await atenea(["usos", "temas/cafe.md"]);
		assert.equal(codigo, 2);
		assert.match(error, /no es un documento ni un correo/);
	});

	it("citar da las tres formas del contrato", async () => {
		const documento = await atenea(["citar", "f_7k2m9xqa"]);
		assert.equal(documento.salida.trim(), "[doc: f_7k2m9xqa · Facturas/factura-noviembre.pdf]");

		const correo = await atenea(["citar", "c_3hq8z0v2k1ma"]);
		assert.equal(correo.salida.trim(), "[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Factura de noviembre»]");

		const nota = await atenea(["citar", "temas/cafe.md"]);
		assert.equal(nota.salida.trim(), "[[cafe]]");
	});

	it("citar una nota que no existe sale con 6", async () => {
		const { codigo } = await atenea(["citar", "temas/no-existe.md"]);
		assert.equal(codigo, 6);
	});

	it("los nombres en inglés de las órdenes valen como alias", async () => {
		const { codigo, salida } = await atenea(["search", "factura"]);
		assert.equal(codigo, 0);
		assert.match(salida, /Factura de noviembre/);
	});
});

describe("permisos", () => {
	it("permisos dice quién llama y qué puede, por /dispositivos/quien", async () => {
		const { codigo, salida } = await atenea(["permisos"], { clave: CLAVE_ENVIAR });
		assert.equal(codigo, 0);
		assert.equal(salida.trim(), "agente:a2 · Agente que solo envía · permisos: enviar");
		assert.ok(
			puerta.peticiones.some((peticion) => peticion.ruta === "/api/v1/dispositivos/quien"),
			"tiene que preguntar por la ruta del contrato v0.6"
		);
	});

	it("si la puerta da «sujeto», manda él sobre el tipo y el id", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({
			agentes: [{ clave: "clave-con-sujeto-012345", id: "a7", tipo: "agente", nombre: "Con sujeto", permisos: ["leer"], sujeto: "agente:propio" }]
		});
		const { codigo, salida } = await atenea(["permisos"], { clave: "clave-con-sujeto-012345" });
		assert.equal(codigo, 0);
		assert.equal(salida.trim(), "agente:propio · Con sujeto · permisos: leer");
	});

	it("sin «sujeto» (una puerta anterior a la v0.6) se compone con el tipo y el id", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({ sinSujeto: true });
		const { codigo, salida } = await atenea(["permisos"], { clave: CLAVE_ENVIAR });
		assert.equal(codigo, 0);
		assert.equal(salida.trim(), "agente:a2 · Agente que solo envía · permisos: enviar");
	});

	it("permisos contesta aunque la clave no tenga ninguno", async () => {
		const { codigo, salida } = await atenea(["permisos"], { clave: "clave-sin-permisos-0123" });
		assert.equal(codigo, 0);
		assert.match(salida, /permisos: \(ninguno\)/);
	});

	it("una orden que pide más permiso del que hay sale con 5 sin escribir nada", async () => {
		const { codigo, error } = await atenea(["correo", "enviar", "--para", "ana@ejemplo.com", "--texto", "hola", "--si"], {
			clave: CLAVE_LEER
		});
		assert.equal(codigo, 5);
		assert.match(error, /no tiene el permiso «enviar»/);
		assert.equal(escrituras().length, 0);
	});

	it("una clave sin permisos no puede ni leer", async () => {
		const { codigo, error } = await atenea(["buscar", "x"], { clave: "clave-sin-permisos-0123" });
		assert.equal(codigo, 5);
		assert.match(error, /permiso «leer»/);
	});

	it("una clave que no vale sale con 4", async () => {
		const { codigo, error } = await atenea(["buscar", "x"], { clave: "no-es-una-clave" });
		assert.equal(codigo, 4);
		assert.match(error, /no_autorizado/);
	});

	it("si la puerta no dice los permisos, decide su 403 (código 5)", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({ fallos: { "/api/v1/dispositivos/quien": 404 } });
		const { codigo, error } = await atenea(["correo", "borrar", "c_3hq8z0v2k1ma", "--si"], { clave: CLAVE_LEER });
		assert.equal(codigo, 5);
		assert.match(error, /permiso_insuficiente/);
		assert.match(error, /esta orden necesita el permiso «gestionar»/);
	});
});

describe("escrituras: --si, --simular e idempotencia", () => {
	it("enviar correo sin --si no manda nada (código 8)", async () => {
		const { codigo, error } = await atenea(["correo", "enviar", "--para", "ana@ejemplo.com", "--texto", "hola"]);
		assert.equal(codigo, 8);
		assert.match(error, /no se hizo nada/);
		assert.match(error, /--si/);
		assert.equal(escrituras().length, 0);
	});

	it("enviar correo con --si manda el cuerpo y la clave de idempotencia", async () => {
		const { codigo, salida } = await atenea([
			"correo",
			"enviar",
			"--para",
			"ana@ejemplo.com",
			"--asunto",
			"Prueba",
			"--texto",
			"hola",
			"--si"
		]);
		assert.equal(codigo, 0);
		assert.match(salida, /^enviado · c_env/);
		const envio = escrituras().find((peticion) => peticion.ruta === "/api/v1/correo/enviar");
		assert.deepEqual(envio?.cuerpo, { para: ["ana@ejemplo.com"], asunto: "Prueba", texto: "hola" });
		assert.ok(envio?.idempotencia && envio.idempotencia.length > 10, "tiene que llevar Idempotency-Key");
	});

	it("responder: lo que `preparar` da como objetos { name, address } llega a `responder` como direcciones", async () => {
		const { codigo, salida } = await atenea(["correo", "responder", "c_3hq8z0v2k1ma", "--texto", "me apunto", "--si"]);
		assert.equal(codigo, 0, salida);
		const envio = escrituras().find((peticion) => peticion.ruta === "/api/v1/correo/responder");
		const cuerpo = envio?.cuerpo as { para: unknown; cc: unknown; asunto: string; texto: string };
		assert.deepEqual(cuerpo.para, ["bruno@ejemplo.com"]);
		assert.deepEqual(cuerpo.cc, ["copia@ejemplo.com"]);
		assert.match(cuerpo.asunto, /^RE: /);
		assert.equal(cuerpo.texto, "me apunto");
	});

	it("reenviar: el correo original va dentro del cuerpo (con el citado) y con sus adjuntos", async () => {
		const original = puerta.datos.correo.find((c) => c.id === "c_3hq8z0v2k1ma")!;
		const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 255]);
		original.adjuntos = [
			{ nombre: "factura.pdf", tipo: "application/pdf", base64: bytes.toString("base64") },
			{ nombre: "notas.txt", tipo: "text/plain", texto: "con tilde: café\n" }
		];
		const { codigo, salida } = await atenea(["correo", "reenviar", "c_3hq8z0v2k1ma", "--para", "marta@ejemplo.com", "--texto", "Mira esto.", "--si"]);
		assert.equal(codigo, 0, salida);
		const envio = escrituras().find((peticion) => peticion.ruta === "/api/v1/correo/reenviar");
		const cuerpo = envio?.cuerpo as { para: string[]; asunto: string; texto: string; adjuntos: { nombre: string; tipo: string; base64: string }[] };
		assert.deepEqual(cuerpo.para, ["marta@ejemplo.com"]);
		assert.match(cuerpo.asunto, /^RV: /);
		assert.ok(cuerpo.texto.startsWith("Mira esto.\n\n---------- Mensaje reenviado ----------\nDe: bruno@ejemplo.com\nAsunto: "), cuerpo.texto);
		assert.match(cuerpo.texto, /Adjuntos: factura\.pdf, notas\.txt/);
		assert.ok(cuerpo.texto.includes(`> ${original.texto.split("\n")[0]}`), "lleva el cuerpo del original, citado");
		assert.deepEqual(cuerpo.adjuntos.map((a) => a.nombre), ["factura.pdf", "notas.txt"]);
		assert.equal(Buffer.from(cuerpo.adjuntos[0]!.base64, "base64").toString("hex"), bytes.toString("hex"), "los bytes llegan idénticos");
		assert.equal(Buffer.from(cuerpo.adjuntos[1]!.base64, "base64").toString("utf8"), "con tilde: café\n");
		// Y el que se queda en Enviados lo lleva.
		const enviado = puerta.datos.correo.find((c) => c.carpeta === "enviados");
		assert.equal(enviado?.adjuntos?.length, 2);
	});

	it("reenviar sin decir nada: el original va igualmente, y un correo sin adjuntos no manda `adjuntos`", async () => {
		const { codigo, salida } = await atenea(["correo", "reenviar", "c_3hq8z0v2k1ma", "--para", "marta@ejemplo.com", "--si"]);
		assert.equal(codigo, 0, salida);
		const cuerpo = escrituras().find((peticion) => peticion.ruta === "/api/v1/correo/reenviar")?.cuerpo as { texto: string; adjuntos?: unknown };
		assert.ok(cuerpo.texto.startsWith("---------- Mensaje reenviado ----------\nDe: "), cuerpo.texto);
		assert.equal(cuerpo.adjuntos, undefined);
	});

	it("reenviar con adjuntos que no caben dice por qué y no manda nada", async () => {
		const original = puerta.datos.correo.find((c) => c.id === "c_3hq8z0v2k1ma")!;
		original.adjuntos = [{ nombre: "grande.bin", tipo: "application/octet-stream", base64: Buffer.alloc(13 * 1024 * 1024).toString("base64") }];
		const { codigo, error } = await atenea(["correo", "reenviar", "c_3hq8z0v2k1ma", "--para", "marta@ejemplo.com", "--si"]);
		assert.equal(codigo, 2);
		assert.match(error, /no se envía a medias/);
		assert.equal(escrituras().filter((peticion) => /\/(enviar|reenviar|responder)$/.test(peticion.ruta)).length, 0, "no sale ningún correo");
	});

	it("responder funciona con `preparar` dando las personas como objetos y también como cadenas", async () => {
		puerta.ajustes.personasComoCadenas = true;
		const { codigo, salida } = await atenea(["correo", "responder", "c_3hq8z0v2k1ma", "--texto", "ok", "--si"]);
		assert.equal(codigo, 0, salida);
		const cuerpo = escrituras().find((peticion) => peticion.ruta === "/api/v1/correo/responder")?.cuerpo as { para: unknown };
		assert.deepEqual(cuerpo.para, ["bruno@ejemplo.com"]);
	});

	it("--simular enseña la petición y no la manda", async () => {
		const { codigo, salida } = await atenea(["correo", "enviar", "--para", "ana@ejemplo.com", "--texto", "hola", "--simular"]);
		assert.equal(codigo, 0);
		const datos = JSON.parse(salida) as { simulado: boolean; permiso: string; peticiones: { metodo: string; url: string }[] };
		assert.equal(datos.simulado, true);
		assert.equal(datos.permiso, "enviar");
		assert.equal(datos.peticiones[0]?.metodo, "POST");
		assert.match(datos.peticiones[0]?.url ?? "", /\/api\/v1\/correo\/enviar$/);
		assert.equal(escrituras().length, 0);
	});

	it("repetir con la misma clave de idempotencia no repite el envío", async () => {
		const args = ["correo", "enviar", "--para", "ana@ejemplo.com", "--texto", "hola", "--si", "--clave-idempotencia", "clave-1"];
		const primera = await atenea(args);
		const segunda = await atenea(args);
		assert.equal(primera.codigo, 0);
		assert.equal(segunda.codigo, 0);
		assert.equal(primera.salida, segunda.salida);
		const enviados = puerta.datos.correo.filter((mensaje) => mensaje.carpeta === "enviados");
		assert.equal(enviados.length, 1, "la puerta no puede haber mandado dos");
	});

	it("borrar sin --si no borra; con --si, lo manda a la papelera", async () => {
		const sinSi = await atenea(["correo", "borrar", "c_3hq8z0v2k1ma"]);
		assert.equal(sinSi.codigo, 8);
		assert.equal(puerta.datos.correo.find((mensaje) => mensaje.id === "c_3hq8z0v2k1ma")?.carpeta, "entrada");

		// La API del correo no borra: mueve a la Papelera. El mensaje sigue ahí, en su carpeta nueva.
		const conSi = await atenea(["correo", "borrar", "c_3hq8z0v2k1ma", "--si"]);
		assert.equal(conSi.codigo, 0);
		assert.equal(conSi.salida.trim(), "borrado · c_3hq8z0v2k1ma");
		assert.equal(puerta.datos.correo.find((mensaje) => mensaje.id === "c_3hq8z0v2k1ma")?.carpeta, "papelera");
	});

	it("marcar y mover piden gestionar y funcionan", async () => {
		const marcado = await atenea(["correo", "marcar", "c_3hq8z0v2k1ma", "--leido"]);
		assert.equal(marcado.codigo, 0);
		assert.equal(puerta.datos.correo.find((mensaje) => mensaje.id === "c_3hq8z0v2k1ma")?.leido, true);

		const movido = await atenea(["correo", "mover", "c_3hq8z0v2k1ma", "--a", "archivo"]);
		assert.equal(movido.codigo, 0);
		assert.equal(movido.salida.trim(), "movido · c_3hq8z0v2k1ma → archivo");
		assert.equal(puerta.datos.correo.find((mensaje) => mensaje.id === "c_3hq8z0v2k1ma")?.carpeta, "archivo");
	});

	it("marcar sin decir qué marcar es error de uso", async () => {
		const { codigo, error } = await atenea(["correo", "marcar", "c_3hq8z0v2k1ma"]);
		assert.equal(codigo, 2);
		assert.match(error, /di qué marcar/);
	});
});

describe("archivos y memoria", () => {
	it("listar documentos y decir el ID de una ruta", async () => {
		const listado = await atenea(["archivos", "listar", "--carpeta", "Facturas"]);
		assert.equal(listado.codigo, 0);
		assert.match(listado.salida, /f_7k2m9xqa · .* · archivo · factura-noviembre\.pdf/);

		const id = await atenea(["archivos", "id", "Notas/lista.md"]);
		assert.equal(id.codigo, 0);
		assert.equal(id.salida.trim(), "f_3p8n2wqz");

		const ruta = await atenea(["archivos", "ruta", "f_8v1c4rtb"]);
		assert.equal(ruta.salida.trim(), "suelto.txt");
	});

	it("recientes lista lo último tocado en cualquier carpeta y pagina con su cursor", async () => {
		const recientes = await atenea(["archivos", "recientes"]);
		assert.equal(recientes.codigo, 0, recientes.error);
		const lineas = recientes.salida.trim().split("\n");
		assert.equal(lineas.length, 3);
		assert.match(lineas[0] as string, /^f_7k2m9xqa · 2026-11-26 · archivo · factura-noviembre\.pdf$/);
		assert.match(lineas[1] as string, /^f_3p8n2wqz · 2026-11-20 · archivo · lista\.md$/);

		const primera = await atenea(["archivos", "recientes", "--limite", "1", "--json"]);
		const datos = JSON.parse(primera.salida) as { total: number; elementos: { id: string }[]; siguiente: string | null };
		assert.equal(datos.total, 3);
		assert.deepEqual(datos.elementos.map((elemento) => elemento.id), ["f_7k2m9xqa"]);
		assert.ok(datos.siguiente, "tiene que dar por dónde seguir");

		const segunda = await atenea(["archivos", "recientes", "--limite", "1", "--despues", datos.siguiente as string]);
		assert.equal(segunda.codigo, 0, segunda.error);
		const peticion = puerta.peticiones.filter((candidata) => candidata.ruta === "/api/v1/archivos/recientes").at(-1);
		assert.equal(peticion?.consulta.despues, datos.siguiente);
		assert.match(segunda.salida, /^f_3p8n2wqz/);
	});

	it("vaciar-papelera exige --si, cuenta lo eliminado y --simular no manda nada", async () => {
		const sinSi = await atenea(["archivos", "vaciar-papelera"]);
		assert.equal(sinSi.codigo, 8);
		assert.equal(escrituras().filter((peticion) => peticion.metodo === "DELETE" && peticion.ruta === "/api/v1/archivos/papelera").length, 0);

		assert.equal((await atenea(["archivos", "borrar", "f_8v1c4rtb", "--si"])).codigo, 0);
		assert.equal((await atenea(["archivos", "borrar", "f_3p8n2wqz", "--si"])).codigo, 0);

		const simulado = await atenea(["archivos", "vaciar-papelera", "--simular"]);
		assert.equal(simulado.codigo, 0, simulado.error);
		const datosSimulados = JSON.parse(simulado.salida) as { peticiones: { metodo: string; url: string }[] };
		assert.equal(datosSimulados.peticiones[0]?.metodo, "DELETE");
		assert.match(datosSimulados.peticiones[0]?.url ?? "", /\/api\/v1\/archivos\/papelera$/);
		assert.equal(escrituras().filter((peticion) => peticion.metodo === "DELETE" && peticion.ruta === "/api/v1/archivos/papelera").length, 0, "--simular no borra");

		const conSi = await atenea(["archivos", "vaciar-papelera", "--si"]);
		assert.equal(conSi.codigo, 0, conSi.error);
		assert.equal(conSi.salida.trim(), "vaciada · 2 elementos eliminados");
		const borrado = escrituras().find((peticion) => peticion.metodo === "DELETE" && peticion.ruta === "/api/v1/archivos/papelera");
		assert.ok(borrado?.idempotencia && borrado.idempotencia.length > 10, "tiene que llevar Idempotency-Key");
	});

	it("vaciar-papelera sin permiso gestionar sale con 5 y no manda el DELETE", async () => {
		const { codigo, error } = await atenea(["archivos", "vaciar-papelera", "--si"], { clave: CLAVE_LEER });
		assert.equal(codigo, 5);
		assert.match(error, /permiso «gestionar»/);
		assert.equal(escrituras().filter((peticion) => peticion.metodo === "DELETE").length, 0);
	});

	it("compartir exige --si y da el enlace", async () => {
		const sinSi = await atenea(["archivos", "compartir", "f_7k2m9xqa"]);
		assert.equal(sinSi.codigo, 8);

		const conSi = await atenea(["archivos", "compartir", "f_7k2m9xqa", "--si"]);
		assert.equal(conSi.codigo, 0);
		assert.match(conSi.salida, /^compartido · https:\/\/atenea\.ejemplo\.com\/api\/v1\/archivos\/compartido\/[A-Za-z0-9_-]+ · caduca 2026-12-03/);
	});

	it("subir un archivo manda los bytes crudos y --simular no lo lee", async () => {
		const simulado = await atenea(["archivos", "subir", "no-hace-falta-que-exista.bin", "--a", "Notas", "--simular"]);
		assert.equal(simulado.codigo, 2, "en simulacro, un archivo que no está es error de uso");

		const archivo = `${temporal.raiz}/informe.txt`;
		const { writeFile } = await import("node:fs/promises");
		await writeFile(archivo, "hola mundo\n", "utf8");

		const subido = await atenea(["archivos", "subir", archivo, "--a", "Notas"]);
		assert.equal(subido.codigo, 0);
		const envio = escrituras().find((peticion) => peticion.ruta === "/api/v1/archivos/subir");
		assert.equal(envio?.consulta.carpeta, "Notas");
		assert.equal(envio?.consulta.nombre, "informe.txt");
		assert.equal(envio?.cuerpoCrudo?.toString("utf8"), "hola mundo\n", "el cuerpo es el archivo, no un JSON en base64");
	});

	it("escribir una nota con el texto por la entrada estándar", async () => {
		const { codigo, salida } = await atenea(["memoria", "crear", "temas/nueva.md", "--texto", "-"], {
			entrada: "# Nueva\n\nHola.\n"
		});
		assert.equal(codigo, 0);
		assert.equal(salida.trim(), "creada · temas/nueva.md");
		const nota = puerta.datos.notas.find((candidata) => candidata.ruta === "temas/nueva.md");
		assert.equal(nota?.texto, "# Nueva\n\nHola.\n");
	});

	it("anexar añade al final y borrar exige --si", async () => {
		const anexado = await atenea(["memoria", "anexar", "temas/cafe.md", "--texto", "\nMás café.\n"]);
		assert.equal(anexado.codigo, 0);
		assert.match(puerta.datos.notas.find((nota) => nota.ruta === "temas/cafe.md")?.texto ?? "", /Más café/);

		const sinSi = await atenea(["memoria", "borrar", "inbox.md"]);
		assert.equal(sinSi.codigo, 8);
		const conSi = await atenea(["memoria", "borrar", "inbox.md", "--si"]);
		assert.equal(conSi.codigo, 0);
		assert.ok(!puerta.datos.notas.some((nota) => nota.ruta === "inbox.md"));
	});

	it("la paginación pasa el cursor tal cual", async () => {
		const primera = await atenea(["correo", "listar", "--limite", "1", "--json"]);
		const datos = JSON.parse(primera.salida) as { siguiente?: string };
		assert.ok(datos.siguiente, "con límite 1 y tres mensajes tiene que haber siguiente");
		await atenea(["correo", "listar", "--limite", "1", "--despues", datos.siguiente]);
		const conCursor = puerta.peticiones.filter((peticion) => peticion.ruta === "/api/v1/correo/correos").at(-1);
		assert.equal(conCursor?.consulta.despues, datos.siguiente);
	});

	it("un listado sale con una línea por elemento", async () => {
		const { codigo, salida } = await atenea(["memoria", "listar"]);
		assert.equal(codigo, 0);
		const lineas = salida.trim().split("\n");
		assert.equal(lineas.length, 3);
		assert.match(lineas[0] as string, /^proyectos\/alfa\.md · 2026-11-26 · nota · Alfa/);
	});
});

// Lo que salió de la auditoría del PR: cada bloque reproduce el fallo tal y como se encontró, para que no vuelva.

describe("seguridad: la clave en un archivo que se indica a mano", () => {
	it("ATENEA_CLAVE_ARCHIVO también tiene que estar en 0600", async () => {
		const { writeFile, chmod } = await import("node:fs/promises");
		const ruta = `${temporal.raiz}/clave-abierta`;
		await writeFile(ruta, `${CLAVE_GESTIONAR}\n`, "utf8");
		await chmod(ruta, 0o644);

		const abierta = await atenea(["buscar", "factura"], {
			entorno: { ATENEA_CLAVE_ARCHIVO: ruta, ATENEA_CLAVE: "" }
		});
		assert.equal(abierta.codigo, 3);
		assert.match(abierta.error, /chmod 600/);
		assert.equal(puerta.peticiones.filter((peticion) => peticion.ruta === "/api/v1/buscar").length, 0);

		await chmod(ruta, 0o600);
		const buena = await atenea(["buscar", "factura"], { entorno: { ATENEA_CLAVE_ARCHIVO: ruta, ATENEA_CLAVE: "" } });
		assert.equal(buena.codigo, 0);
		assert.match(buena.salida, /Factura de noviembre/);
	});
});

describe("seguridad: las rutas se quedan en su prefijo", () => {
	it("un «..» en un valor suelto es un error de uso y no sale ninguna petición", async () => {
		const intentos: [string[], RegExp][] = [
			[["memoria", "leer", "../../agentes/yo"], /no vale en una ruta/],
			[["memoria", "escribir", "../../../fuera", "--texto", "x"], /no vale en una ruta/],
			[["memoria", "borrar", "../otra.md", "--si"], /no vale en una ruta/],
			[["correo", "leer", "c_3hq8z0v2k1ma/../../agentes/yo"], /no vale en una ruta/],
			[["archivos", "leer", "f_7k2m9xqa/../x"], /no es un documento/]
		];
		for (const [args, mensaje] of intentos) {
			const { codigo, error } = await atenea(args);
			assert.equal(codigo, 2, `«${args.join(" ")}» tenía que ser error de uso`);
			assert.match(error, mensaje);
		}
		// Ni una escritura fuera de su sitio (antes: PUT /api/fuera) ni una lectura fuera del prefijo (antes: /api/salud).
		assert.equal(escrituras().length, 0);
		const fuera = await atenea(["memoria", "leer", "../../../api/salud"]);
		assert.equal(fuera.codigo, 2);
		assert.ok(!puerta.peticiones.some((peticion) => peticion.ruta === "/api/salud"), "ninguna petición se sale del prefijo");
	});

	it("un «.» suelto tampoco lista la carpeta entera", async () => {
		const { codigo, error } = await atenea(["memoria", "leer", "."]);
		assert.equal(codigo, 2);
		assert.match(error, /no vale en una ruta/);
		assert.equal(puerta.peticiones.filter((peticion) => peticion.ruta === "/api/v1/memoria/notas").length, 0);
	});

	it("--simular tampoco enseña rutas que se salgan del prefijo", async () => {
		const { codigo } = await atenea(["memoria", "escribir", "../fuera.md", "--texto", "x", "--simular"]);
		assert.equal(codigo, 2);
	});

	it("una barra invertida en el nombre es error de uso y no llega a la puerta", async () => {
		// Con el contrato v0.2 la puerta contesta 400 a `%5c` (§3): mejor decirlo aquí, con el 2, que mandarlo.
		const leer = await atenea(["memoria", "leer", "a\\b.md"]);
		assert.equal(leer.codigo, 2);
		assert.match(leer.error, /barras invertidas/);

		const simulado = await atenea(["memoria", "escribir", "notas\\otra.md", "--texto", "x", "--simular"]);
		assert.equal(simulado.codigo, 2);
		assert.equal(simulado.salida, "", "no puede enseñar una ruta que la puerta rechazaría");

		assert.ok(
			!puerta.peticiones.some((peticion) => peticion.ruta.includes("%5C") || peticion.ruta.includes("%5c")),
			"no puede haber salido ninguna ruta con la barra invertida codificada"
		);
	});
});

describe("seguridad: subir por la entrada estándar", () => {
	it("un binario por la entrada estándar llega byte a byte", async () => {
		// La firma de un PNG más bytes que no son UTF-8 válido: leerla como texto la destruye.
		const binario = Buffer.from("89504e470d0a1a0afffe8000c328", "hex");
		const { codigo } = await atenea(["archivos", "subir", "-", "--a", "Notas", "--nombre", "firma.png"], { entrada: binario });
		assert.equal(codigo, 0);
		const subida = puerta.peticiones.find((peticion) => peticion.ruta === "/api/v1/archivos/subir");
		assert.equal(subida?.cuerpoCrudo?.toString("hex"), binario.toString("hex"), "tiene que llegar byte a byte");
		assert.ok(puerta.datos.archivos.some((documento) => documento.nombre === "firma.png"));
	});
});

describe("subir lo grande por trozos de 8 MiB (contrato §5)", () => {
	const MIB = 1024 * 1024;
	const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
	const sube = async (bytes: Buffer, nombre = "grande.bin") => {
		const { writeFile } = await import("node:fs/promises");
		const ruta = `${temporal.raiz}/${nombre}`;
		await writeFile(ruta, bytes);
		return { ruta, ...(await atenea(["archivos", "subir", ruta, "--a", "Notas", "--json"])) };
	};

	it("la puerta corta de verdad en 25 MiB: 26 MiB en un solo cuerpo dan 413 cuerpo_demasiado_grande", async () => {
		// Lo que hacía el comando antes: un POST /subir con todo el archivo. Aquí se hace a mano para dejar fijo el tope.
		const respuesta = await fetch(`${puerta.url}/api/v1/archivos/subir?carpeta=Notas&nombre=entero.bin`, {
			method: "POST",
			headers: { Authorization: `Bearer ${CLAVE_GESTIONAR}`, "Content-Type": "application/octet-stream" },
			body: randomBytes(26 * MIB)
		});
		assert.equal(respuesta.status, 413);
		assert.equal(((await respuesta.json()) as { error: { codigo: string } }).error.codigo, "cuerpo_demasiado_grande");
		assert.equal(puerta.subidos.size, 0, "no se puede haber quedado con nada");
	});

	it("26 MiB suben por trozos de 8 MiB y llegan íntegros", async () => {
		const bytes = randomBytes(26 * MIB);
		const corrida = await sube(bytes);
		assert.equal(corrida.codigo, 0, `salió ${corrida.codigo}: ${corrida.error}`);

		const pasos = escrituras().map((peticion) => `${peticion.metodo} ${peticion.ruta.replace(/\/s_[^/]+/, "/s_…")}`);
		assert.deepEqual(pasos, [
			"POST /api/v1/archivos/subidas",
			...Array(4).fill("PUT /api/v1/archivos/subidas/s_…/trozos"),
			"POST /api/v1/archivos/subidas/s_…/cerrar"
		]);
		assert.ok(!puerta.peticiones.some((peticion) => peticion.ruta === "/api/v1/archivos/subir"), "no puede haber hecho un POST /subir entero");
		const preparar = escrituras()[0]?.cuerpo as Record<string, unknown>;
		assert.deepEqual(preparar, { carpeta: "Notas", nombre: "grande.bin", bytes: 26 * MIB });
		const trozos = escrituras().filter((peticion) => peticion.metodo === "PUT");
		assert.deepEqual(trozos.map((peticion) => peticion.consulta.desde), ["0", String(8 * MIB), String(16 * MIB), String(24 * MIB)]);
		assert.deepEqual(trozos.map((peticion) => peticion.cuerpoCrudo?.byteLength), [8 * MIB, 8 * MIB, 8 * MIB, 2 * MIB]);

		const respuesta = JSON.parse(corrida.salida) as { datos?: { id?: string }; id?: string };
		const id = respuesta.datos?.id ?? respuesta.id ?? [...puerta.subidos.keys()][0];
		assert.match(String(id), /^f_/);
		assert.equal(sha(puerta.subidos.get(String(id)) ?? Buffer.alloc(0)), sha(bytes), "lo que llegó tiene que ser idéntico");
		assert.ok(puerta.datos.archivos.some((documento) => documento.nombre === "grande.bin" && documento.tamano === 26 * MIB));
	});

	it("hasta 8 MiB sigue siendo un POST /subir y por encima de 8 MiB va por trozos", async () => {
		const justo = await sube(randomBytes(8 * MIB), "justo.bin");
		assert.equal(justo.codigo, 0, justo.error);
		assert.deepEqual(escrituras().map((peticion) => peticion.ruta), ["/api/v1/archivos/subir"]);

		puerta.peticiones.length = 0;
		const pasado = await sube(randomBytes(8 * MIB + 1), "pasado.bin");
		assert.equal(pasado.codigo, 0, pasado.error);
		assert.deepEqual(escrituras().map((peticion) => peticion.metodo), ["POST", "PUT", "PUT", "POST"]);
	});

	it("por la entrada estándar también: 20 MiB por trozos e idénticos", async () => {
		const bytes = randomBytes(20 * MIB);
		const corrida = await atenea(["archivos", "subir", "-", "--a", "Notas", "--nombre", "tuberia.bin"], { entrada: bytes });
		assert.equal(corrida.codigo, 0, corrida.error);
		assert.equal(escrituras().filter((peticion) => peticion.metodo === "PUT").length, 3);
		assert.equal(sha([...puerta.subidos.values()][0] ?? Buffer.alloc(0)), sha(bytes));
	});

	it("--simular enseña los pasos por trozos sin leer ni mandar nada", async () => {
		const { truncate, writeFile } = await import("node:fs/promises");
		const ruta = `${temporal.raiz}/simulado.bin`;
		await writeFile(ruta, "");
		await truncate(ruta, 20 * MIB);
		const simulado = await atenea(["archivos", "subir", ruta, "--a", "Notas", "--simular", "--json"]);
		assert.equal(simulado.codigo, 0, simulado.error);
		const { peticiones } = JSON.parse(simulado.salida) as { peticiones: { metodo: string; url: string }[] };
		assert.deepEqual(peticiones.map((peticion) => peticion.metodo), ["POST", "PUT", "PUT", "PUT", "POST"]);
		assert.deepEqual(puerta.peticiones.filter((peticion) => peticion.ruta.includes("/archivos/")), [], "no se puede haber mandado nada");
	});

	it("con --clave-idempotencia, repetir la orden no sube el archivo dos veces", async () => {
		const bytes = randomBytes(10 * MIB);
		const { writeFile } = await import("node:fs/promises");
		const ruta = `${temporal.raiz}/repetido.bin`;
		await writeFile(ruta, bytes);
		const args = ["archivos", "subir", ruta, "--a", "Notas", "--clave-idempotencia", "subida-1"];
		const primera = await atenea(args);
		assert.equal(primera.codigo, 0, primera.error);
		const claves = escrituras().map((peticion) => peticion.idempotencia);
		assert.equal(new Set(claves).size, claves.length, "cada paso lleva su propia clave");
		assert.ok(claves.every((clave) => clave?.startsWith("subida-1:")), `claves: ${claves.join(", ")}`);
	});

	it("si un trozo falla, la subida a medias se deja y sale el fallo", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({ tamanoMaximo: 4 * MIB });
		const corrida = await sube(randomBytes(10 * MIB));
		assert.notEqual(corrida.codigo, 0);
		assert.match(corrida.error, /cuerpo_demasiado_grande/);
		assert.equal(escrituras().at(-1)?.metodo, "DELETE", "tiene que dejar la subida");
		assert.equal(puerta.subidos.size, 0);
		assert.ok(!puerta.datos.archivos.some((documento) => documento.nombre === "grande.bin"));
	});
});

describe("seguridad: tope de respuesta", () => {
	it("una respuesta de más de 32 MiB se corta con un mensaje y el código 1", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({ inflado: { "/api/v1/memoria/notas": 33 * 1024 * 1024 } });
		const { codigo, salida, error } = await atenea(["memoria", "listar"]);
		assert.equal(codigo, 1);
		assert.match(error, /pasa de 32 MiB/);
		assert.equal(salida, "", "no puede imprimir lo que no se ha quedado");
	});
});

describe("contrato: --limite y los IDs", () => {
	it("--limite acepta de 1 a 200 (§5) y lo demás es error de uso", async () => {
		const alto = await atenea(["correo", "listar", "--limite", "201"]);
		assert.equal(alto.codigo, 2);
		assert.match(alto.error, /entre 1 y 200/);

		const cero = await atenea(["correo", "listar", "--limite", "0"]);
		assert.equal(cero.codigo, 2);
		assert.match(cero.error, /entre 1 y 200/);

		const negado = await atenea(["buscar", "e", "--limite", "-3"]);
		assert.equal(negado.codigo, 2);

		const justo = await atenea(["correo", "listar", "--limite", "200"]);
		assert.equal(justo.codigo, 0);
		const ultimo = puerta.peticiones.filter((peticion) => peticion.ruta === "/api/v1/correo/correos").at(-1);
		assert.equal(ultimo?.consulta.limite, "200");
	});

	it("una nota que se llama f_2026 no se manda a los archivos", async () => {
		const { codigo, error } = await atenea(["leer", "f_2026"]);
		assert.equal(codigo, 6, "no existe esa nota: la busca en la memoria");
		assert.match(error, /no existe esa nota/i);
		assert.ok(
			puerta.peticiones.some((peticion) => peticion.ruta === "/api/v1/memoria/notas/f_2026"),
			"tiene que ir a la memoria"
		);
		assert.ok(!puerta.peticiones.some((peticion) => peticion.ruta.startsWith("/api/v1/archivos/resolver/f_2026")));
	});

	it("un c_… de 8 caracteres tampoco es un correo", async () => {
		await atenea(["leer", "c_2026"]);
		assert.ok(puerta.peticiones.some((peticion) => peticion.ruta === "/api/v1/memoria/notas/c_2026"));
	});

	it("archivos leer un f_… corto es un error de uso, no una petición a medias", async () => {
		const { codigo, error } = await atenea(["archivos", "leer", "f_2026"]);
		assert.equal(codigo, 2);
		assert.match(error, /no es un documento/);
	});
});

describe("la puerta que no dice los permisos", () => {
	it("un 500 en /dispositivos/quien no bloquea una orden de solo lectura", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({ fallos: { "/api/v1/dispositivos/quien": 500 } });
		const { codigo, salida } = await atenea(["buscar", "factura"]);
		assert.equal(codigo, 0);
		assert.match(salida, /Factura de noviembre/);
	});

	it("un 429 en /dispositivos/quien tampoco bloquea", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({ fallos: { "/api/v1/dispositivos/quien": 429 } });
		const { codigo } = await atenea(["buscar", "factura"]);
		assert.equal(codigo, 0);
	});
});

describe("espacios de trabajo y perfiles de sincronización", () => {
	it("lista espacios, lista/descarga/sube y crea carpetas en un espacio", async () => {
		const espacios = await atenea(["archivos", "espacios"]);
		assert.equal(espacios.codigo, 0, espacios.error);
		assert.match(espacios.salida, /boveda · Bóveda/);
		assert.match(espacios.salida, /proyectos · Proyectos/);

		const listado = await atenea(["archivos", "espacio", "proyectos", "listar"]);
		assert.equal(listado.codigo, 0, listado.error);
		assert.match(listado.salida, /carpeta · codigo/);
		const peticion = puerta.peticiones.find((p) => p.ruta === "/api/v1/archivos/espacios/proyectos/listar");
		assert.ok(peticion);

		const descargado = await atenea(["archivos", "espacio", "proyectos", "descargar", "codigo/app.js", "--a", temporal.raiz]);
		assert.equal(descargado.codigo, 0, descargado.error);
		const { readFile } = await import("node:fs/promises");
		assert.equal(await readFile(`${temporal.raiz}/app.js`, "utf8"), "console.log('hola');\n");

		const local = `${temporal.raiz}/nuevo.txt`;
		const { writeFile } = await import("node:fs/promises");
		await writeFile(local, "subido al espacio\n", "utf8");
		const subido = await atenea(["archivos", "espacio", "proyectos", "subir", local, "--ruta", "documentacion/nuevo.txt"]);
		assert.equal(subido.codigo, 0, subido.error);
		const envio = puerta.peticiones.find((p) => p.ruta === "/api/v1/archivos/espacios/proyectos/subir");
		assert.equal(envio?.metodo, "PUT");
		assert.equal(envio?.consulta.ruta, "documentacion/nuevo.txt");
		assert.equal(envio?.cuerpoCrudo?.toString("utf8"), "subido al espacio\n");

		const carpeta = await atenea(["archivos", "espacio", "proyectos", "carpeta", "nueva/carpeta"]);
		assert.equal(carpeta.codigo, 0, carpeta.error);
		const peticionCarpeta = puerta.peticiones.find((p) => p.ruta === "/api/v1/archivos/espacios/proyectos/carpeta");
		assert.equal(peticionCarpeta?.cuerpo && (peticionCarpeta.cuerpo as { ruta?: string }).ruta, "nueva/carpeta");
	});

	it("consulta y configura perfiles de sincronización y pide el manifiesto", async () => {
		const vacio = await atenea(["archivos", "sync-perfil"]);
		assert.equal(vacio.codigo, 0, vacio.error);
		assert.equal(vacio.salida, "");

		const guardado = await atenea([
			"archivos",
			"sync-perfil",
			"--dispositivo",
			"movil",
			"--espacio",
			"proyectos",
			"--ignorar",
			"/*/codigo/*,node_modules"
		]);
		assert.equal(guardado.codigo, 0, guardado.error);
		assert.match(guardado.salida, /movil · proyectos · activo · ignora \/\*\/codigo\/\*, node_modules/);
		const peticion = puerta.peticiones.find((p) => p.ruta === "/api/v1/archivos/sync/perfiles/movil");
		assert.equal(peticion?.metodo, "PUT");

		const perfil = await atenea(["archivos", "sync-perfil", "--dispositivo", "movil"]);
		assert.equal(perfil.codigo, 0, perfil.error);
		assert.match(perfil.salida, /movil · proyectos/);

		const manifiesto = await atenea(["archivos", "espacio", "proyectos", "manifiesto", "--dispositivo", "movil", "--json"]);
		assert.equal(manifiesto.codigo, 0, manifiesto.error);
		const datos = JSON.parse(manifiesto.salida) as { espacio: string; entradas: { ruta: string }[] };
		assert.equal(datos.espacio, "proyectos");
		assert.ok(datos.entradas.some((e) => e.ruta === "documentacion/guia.md"));
	});
});
