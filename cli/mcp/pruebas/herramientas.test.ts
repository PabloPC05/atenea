// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Lo que el MCP hace con la tabla de capacidades del comando antes de enseñársela a un agente: decirla como parámetros (no como
// opciones de una línea de órdenes), anotarla, y no dejar que una herramienta lea la entrada estándar (que es el protocolo) ni
// archivos de una máquina que no es del cliente. Sin puerta ni piezas: pura transformación.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACCIONES } from "../../comando/src/capacidades.ts";
import { entradaDe, herramientas, paraAgente, TOCAN_EL_DISCO } from "../src/herramientas.ts";

const accion = (herramienta: string) => Object.values(ACCIONES).find((candidata) => candidata.herramienta === herramienta)!;

describe("de la tabla a lo que lee un agente", () => {
	it("paraAgente quita la jerga de la línea de órdenes", () => {
		assert.equal(paraAgente("el texto (- para leerlo de la entrada estándar)"), "el texto");
		assert.equal(paraAgente("a quién (se puede repetir o separar por comas)"), "a quién (una lista)");
		assert.equal(paraAgente("di qué marcar: --leido, --no-leido"), "di qué marcar: leido, no_leido");
	});

	it("ninguna descripción ni parámetro habla de opciones ni de la entrada estándar", () => {
		for (const herramienta of herramientas(undefined)) {
			const textos = [herramienta.descripcion, ...Object.values(herramienta.esquema.properties).map((p) => (p as { description: string }).description)];
			for (const texto of textos) assert.doesNotMatch(texto, /--[a-z]|entrada estándar/, `${herramienta.nombre}: ${texto}`);
		}
	});

	it("«confirmar» se declara pero no es obligatorio; las anotaciones separan lo que lee, lo que destruye y lo que sale fuera", () => {
		const todas = herramientas(undefined);
		for (const herramienta of todas.filter((h) => h.accion.confirma)) {
			assert.ok(herramienta.esquema.properties.confirmar, herramienta.nombre);
			assert.ok(!herramienta.esquema.required.includes("confirmar"), herramienta.nombre);
		}
		const por = (nombre: string) => todas.find((h) => h.nombre === nombre)!.anotaciones;
		assert.deepEqual(por("atenea_buscar"), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
		assert.equal(por("atenea_correo_enviar").openWorldHint, true);
		assert.equal(por("atenea_memoria_borrar").destructiveHint, true);
		assert.equal(por("atenea_memoria_anexar").destructiveHint, false);
	});

	it("una lista con opciones no pone «enum» en el array (no validaría nunca), una opción de texto sí", () => {
		const buscar = herramientas(undefined).find((h) => h.nombre === "atenea_buscar")!;
		assert.equal((buscar.esquema.properties.en as Record<string, unknown>).enum, undefined);
	});
});

describe("lo que no se deja leer", () => {
	it("«-» no vale como texto ni como archivo: leería la entrada estándar, que es el protocolo", () => {
		assert.throws(() => entradaDe(accion("atenea_memoria_crear"), { nota: "temas/x.md", texto: "-" }), /no admite «-»/);
		assert.throws(() => entradaDe(accion("atenea_archivos_subir"), { archivo: "-", a: "Carpeta" }), /no admite «-»/);
		assert.throws(() => entradaDe(accion("atenea_correo_enviar"), { para: ["a@ejemplo.com"], texto: "-" }), /no admite «-»/);
		// Y un «-» en otro sitio (el nombre de una nota, por ejemplo) es lo que es.
		assert.equal(entradaDe(accion("atenea_memoria_leer"), { nota: "-" }).pos, "-");
	});

	it("«archivo» solo se lee del disco si el transporte lo permite", () => {
		assert.throws(() => entradaDe(accion("atenea_archivos_subir"), { archivo: "/etc/hostname", a: "X" }, { archivosLocales: false }), /ATENEA_MCP_ARCHIVOS_LOCALES/);
		assert.throws(() => entradaDe(accion("atenea_memoria_crear"), { nota: "temas/x.md", archivo: "/etc/hostname" }, { archivosLocales: false }), /manda el contenido en «texto»/);
		assert.equal(entradaDe(accion("atenea_archivos_subir"), { archivo: "/etc/hostname", a: "X" }, { archivosLocales: true }).pos, "/etc/hostname");
		// Con el texto en el propio mensaje no hay nada que apagar.
		assert.equal(entradaDe(accion("atenea_memoria_crear"), { nota: "temas/x.md", texto: "hola" }, { archivosLocales: false }).op.texto, "hola");
	});

	it("«atenea_archivos_bajar» escribe en el disco del servidor: solo si el transporte lo permite", () => {
		const bajar = { documento: "f_7k2m9xqa", a: "/tmp/no-debe-existir" };
		assert.throws(() => entradaDe(accion("atenea_archivos_bajar"), bajar, { archivosLocales: false }), /ATENEA_MCP_ARCHIVOS_LOCALES/);
		assert.equal(entradaDe(accion("atenea_archivos_bajar"), bajar, { archivosLocales: true }).pos, "f_7k2m9xqa");
		assert.ok(TOCAN_EL_DISCO.has("atenea_archivos_bajar"));
		// Las lecturas que no tocan el disco siguen igual.
		assert.equal(entradaDe(accion("atenea_archivos_leer"), { documento: "f_7k2m9xqa" }, { archivosLocales: false }).pos, "f_7k2m9xqa");
	});
});
