// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Pruebas de lo que se cuenta: los IDs del contrato (§6) y las fechas cortas (§5). Son la entrada de todo lo demás: si un
// ID se clasifica mal, la orden se va a la app equivocada.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACCIONES } from "../src/capacidades.ts";
import { fechaCorta, parteDeId, tipoDeId } from "../src/formato.ts";

describe("los IDs del contrato (§6)", () => {
	it("un f_ de 8 caracteres es un documento y uno de 12 un correo", () => {
		assert.equal(tipoDeId("f_3p8n2wqz"), "documento");
		assert.equal(tipoDeId("f_7k2m9xqa"), "documento");
		assert.equal(tipoDeId("c_3hq8z0v2k1ma"), "correo");
		assert.equal(parteDeId("f_3p8n2wqz"), "archivos");
		assert.equal(parteDeId("c_3hq8z0v2k1ma"), "correo");
	});

	it("una nota que se llama f_2026 o c_2026 no es ni documento ni correo", () => {
		assert.equal(tipoDeId("f_2026"), "nota");
		assert.equal(tipoDeId("c_2026"), "nota");
		assert.equal(parteDeId("f_2026"), "memoria");
		assert.equal(tipoDeId("f_3p8n2wqzx"), "nota", "nueve caracteres tampoco");
		assert.equal(tipoDeId("f_3P8N2WQZ"), "nota", "base32 en minúsculas");
		assert.equal(tipoDeId("temas/cafe.md"), "nota");
	});
});

describe("las fechas cortas", () => {
	it("un ISO 8601 con zona se queda en el día", () => {
		assert.equal(fechaCorta("2026-12-01T14:05:00Z"), "2026-12-01");
		assert.equal(fechaCorta("2026-11-26"), "2026-11-26");
	});

	it("una fecha que no existe no se imprime como si existiera, ni se inventa el día", () => {
		// JavaScript arrastra el día (`2026-02-30` es el 2 de marzo) y `2026-02-29` no existe: se dejan tal cual.
		assert.equal(fechaCorta("2026-99-99T10:00:00Z"), "2026-99-99T10:00:00Z");
		assert.equal(fechaCorta("2026-02-30T00:00:00Z"), "2026-02-30T00:00:00Z");
		assert.equal(fechaCorta("2026-02-29T00:00:00Z"), "2026-02-29T00:00:00Z", "2026 no es bisiesto");
		assert.equal(fechaCorta("2026-02-30"), "2026-02-30");
		assert.equal(fechaCorta("2028-02-29T00:00:00Z"), "2028-02-29", "2028 sí es bisiesto");
	});

	it("lo que no es una fecha se deja tal cual y lo vacío no pinta nada", () => {
		assert.equal(fechaCorta("ayer"), "ayer");
		assert.equal(fechaCorta(undefined), "");
		assert.equal(fechaCorta(""), "");
	});
});

describe("usos: la nota que cita, con `id` (contrato §6) o con `nota` (la memoria de hoy)", () => {
	const lineasDe = (usos: unknown[]) => {
		const usosAccion = ACCIONES["usos"];
		assert.ok(usosAccion?.formatear, "usos tiene que formatear su respuesta");
		return usosAccion.formatear([{ ok: true, datos: { total: usos.length, usos } } as never], {} as never).lineas;
	};

	it("acepta `id`, `nota`, y si vienen las dos gana `id`", () => {
		assert.deepEqual(lineasDe([{ id: "proyectos/atenea.md", linea: 3, titulo: "Atenea" }]), ["proyectos/atenea.md · línea 3 — Atenea"]);
		assert.deepEqual(lineasDe([{ nota: "proyectos/atenea.md", linea: 3, titulo: "Atenea" }]), ["proyectos/atenea.md · línea 3 — Atenea"]);
		assert.deepEqual(lineasDe([{ id: "a.md", nota: "b.md", titulo: "T" }]), ["a.md — T"]);
	});
});
