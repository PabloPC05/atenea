// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El comando contra la puerta y Archivos **de verdad** (los dos servidores reales, en 127.0.0.1): subir lo grande por encima
// del tope de 25 MiB de la puerta, reanudar una subida cortada, bajar a disco y buscar con cursor. Se saltan solas si no están
// las dos piezas clonadas (ver `real-entorno.ts`).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readdirSync, statSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { carpetaTemporal, correr, correrMidiendo } from "./auxiliar.ts";
import { bytesDeJuguete, huellaDeJuguete } from "./puerta-juguete.ts";
import { levantarReal, motivoParaSaltar, type Real } from "./real-entorno.ts";

const MIB = 1024 * 1024;
const saltar = motivoParaSaltar();

/** Un archivo de bytes reproducibles y numerados, escrito a disco sin tenerlo entero en memoria. */
async function escribirDeJuguete(ruta: string, tamano: number): Promise<void> {
	const salida = createWriteStream(ruta);
	for (const trozo of bytesDeJuguete(tamano)) {
		if (!salida.write(trozo)) await new Promise((seguir) => salida.once("drain", seguir));
	}
	await new Promise<void>((resolver, rechazar) => salida.end((error?: Error | null) => (error ? rechazar(error) : resolver())));
}

async function huellaDe(ruta: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const trozo of createReadStream(ruta)) hash.update(trozo as Buffer);
	return hash.digest("hex");
}

describe("contra la puerta y Archivos de verdad", { skip: saltar }, () => {
	let real: Real;
	let temporal: Awaited<ReturnType<typeof carpetaTemporal>>;

	const atenea = (args: string[], clave?: string, entorno: Record<string, string> = {}) =>
		correr(args, { ATENEA_URL: real.url, ATENEA_CLAVE: clave ?? real.claveGestionar, HOME: temporal.raiz, XDG_CONFIG_HOME: temporal.config, ...entorno });
	const midiendo = (args: string[]) =>
		correrMidiendo(args, { ATENEA_URL: real.url, ATENEA_CLAVE: real.claveGestionar, HOME: temporal.raiz, XDG_CONFIG_HOME: temporal.config });
	/** Los `.parte` de las subidas a medias que tiene Archivos. */
	const partes = (): string[] => {
		const carpeta = join(real.raiz, ".atenea", "subidas");
		return existsSync(carpeta) ? readdirSync(carpeta).filter((nombre) => nombre.endsWith(".parte")) : [];
	};
	/** Los apuntes de subidas a medias que guarda el comando. */
	const apuntes = (): string[] => {
		const carpeta = join(temporal.raiz, ".local", "state", "atenea", "subidas");
		return existsSync(carpeta) ? readdirSync(carpeta) : [];
	};

	before(async () => {
		real = await levantarReal();
		temporal = await carpetaTemporal();
		const hecha = await atenea(["archivos", "carpeta", "Pruebas"]);
		assert.equal(hecha.codigo, 0, `${hecha.error}\n${real.registros()}`);
	});
	after(async () => {
		await real.parar();
		await temporal.limpiar();
	});

	it("la puerta corta de verdad en 25 MiB, y 26 MiB suben por trozos y bajan idénticos", async () => {
		const origen = join(temporal.raiz, "veintiseis.bin");
		await escribirDeJuguete(origen, 26 * MIB + 12345);
		const subida = await atenea(["archivos", "subir", origen, "--a", "Pruebas", "--json"]);
		assert.equal(subida.codigo, 0, `${subida.error}\n${real.registros()}`);
		const { id, tamano } = JSON.parse(subida.salida) as { id: string; tamano: number };
		assert.match(id, /^f_/);
		assert.equal(tamano, 26 * MIB + 12345);
		assert.equal(await huellaDe(join(real.raiz, "Pruebas", "veintiseis.bin")), huellaDeJuguete(26 * MIB + 12345), "lo que hay en el servidor");

		const destino = join(temporal.raiz, "bajado");
		await mkdir(destino);
		const bajada = await atenea(["archivos", "bajar", id, "--a", destino]);
		assert.equal(bajada.codigo, 0, `${bajada.error}\n${real.registros()}`);
		assert.equal(await huellaDe(join(destino, "veintiseis.bin")), huellaDeJuguete(26 * MIB + 12345), "lo que se bajó");
		assert.deepEqual(partes(), [], "Archivos no se queda con subidas a medias");
		assert.deepEqual(apuntes(), [], "el comando no se queda con apuntes");
	});

	it("200 MiB suben y bajan con poca memoria (el comando no los junta en memoria)", async () => {
		const origen = join(temporal.raiz, "doscientos.bin");
		await escribirDeJuguete(origen, 200 * MIB);
		const base = await midiendo(["salud"]);
		const subida = await midiendo(["archivos", "subir", origen, "--a", "Pruebas", "--json"]);
		assert.equal(subida.codigo, 0, `${subida.error}\n${real.registros()}`);
		const { id } = JSON.parse(subida.salida) as { id: string };
		assert.equal(await huellaDe(join(real.raiz, "Pruebas", "doscientos.bin")), huellaDeJuguete(200 * MIB));

		const destino = join(temporal.raiz, "bajado-200.bin");
		const bajada = await midiendo(["archivos", "bajar", id, "--a", destino]);
		assert.equal(bajada.codigo, 0, `${bajada.error}\n${real.registros()}`);
		assert.equal(await huellaDe(destino), huellaDeJuguete(200 * MIB));
		if (base.picoMiB !== undefined && subida.picoMiB !== undefined && bajada.picoMiB !== undefined) {
			// Un archivo de 200 MiB leído entero costaría más de 200 MiB sobre lo que gasta Node solo.
			assert.ok(subida.picoMiB - base.picoMiB < 60, `subir gastó ${subida.picoMiB - base.picoMiB} MiB más que Node en vacío`);
			// Bajar deja que Node recoja los trozos de la red cuando le toca: unos 80 MiB, y los mismos con 500 MiB que con 200.
			assert.ok(bajada.picoMiB - base.picoMiB < 120, `bajar gastó ${bajada.picoMiB - base.picoMiB} MiB más que Node en vacío`);
		}
	});

	it("una subida cortada (la puerta se cae a mitad) se reanuda al repetir la orden, sin subir otra vez lo que ya estaba", async () => {
		const origen = join(temporal.raiz, "cortada.bin");
		const tamano = 160 * MIB + 777;
		await escribirDeJuguete(origen, tamano);
		const orden = ["archivos", "subir", origen, "--a", "Pruebas", "--json"];

		const primera = atenea(orden);
		// Cuando ya hay unos cuantos trozos en Archivos, se cae la puerta (solo ese proceso).
		let parteVista = "";
		for (let i = 0; i < 4000 && !parteVista; i++) {
			const una = partes()[0];
			if (una && statSync(join(real.raiz, ".atenea", "subidas", una)).size >= 24 * MIB) parteVista = una;
			else await new Promise((seguir) => setTimeout(seguir, 3));
		}
		assert.ok(parteVista, "tendría que haber una subida a medias con 24 MiB");
		await real.pararPuerta();
		const cortada = await primera;
		assert.equal(cortada.codigo, 7, `sin puerta tiene que salir con 7 (red): ${cortada.error}`);
		assert.match(cortada.error, /repite la misma orden/);
		assert.deepEqual(partes(), [parteVista], "la subida sigue a medias en Archivos");
		assert.equal(apuntes().length, 1, "el comando apuntó por dónde iba");
		const apunte = JSON.parse(readFileSync(join(temporal.raiz, ".local", "state", "atenea", "subidas", apuntes()[0] as string), "utf8")) as { recibidos: number; clave?: string };
		assert.ok(apunte.recibidos >= 8 * MIB, `apuntó ${apunte.recibidos}`);
		assert.ok(!JSON.stringify(apunte).includes(real.claveGestionar), "el apunte no lleva la clave");
		const parteA = statSync(join(real.raiz, ".atenea", "subidas", parteVista)).size;

		await real.arrancarPuerta();
		const segunda = await atenea(orden);
		assert.equal(segunda.codigo, 0, `${segunda.error}\n${real.registros()}`);
		assert.equal(JSON.parse(segunda.salida).tamano, tamano);
		assert.equal(await huellaDe(join(real.raiz, "Pruebas", "cortada.bin")), huellaDeJuguete(tamano), "idéntico, sin un byte de más ni de menos");
		assert.ok(parteA > 0 && parteA < tamano, "se cortó de verdad a mitad");
		assert.deepEqual(partes(), [], "al cerrar no queda la parte");
		assert.deepEqual(apuntes(), [], "ni el apunte");
	});

	it("una subida que falla de verdad no deja restos: Archivos y el comando quedan limpios", async () => {
		// Sin carpeta de destino (404): falla al preparar.
		const origen = join(temporal.raiz, "sin-sitio.bin");
		await escribirDeJuguete(origen, 12 * MIB);
		const sinCarpeta = await atenea(["archivos", "subir", origen, "--a", "No/existe"]);
		assert.equal(sinCarpeta.codigo, 6, sinCarpeta.error);
		assert.deepEqual(partes(), []);
		assert.deepEqual(apuntes(), []);
	});

	it("buscar --despues sigue la búsqueda juntada de la puerta, página a página y sin repetir", async () => {
		for (let i = 1; i <= 5; i++) {
			const ruta = join(temporal.raiz, `informe-${i}.txt`);
			await writeFile(ruta, `Informe número ${i} del cuatrimestre\n`);
			const subida = await atenea(["archivos", "subir", ruta, "--a", "Pruebas"]);
			assert.equal(subida.codigo, 0, subida.error);
		}
		const vistos: string[] = [];
		let cursor: string | undefined;
		let paginas = 0;
		do {
			const corrida = await atenea(["buscar", "informe", "--limite", "2", "--json", ...(cursor ? ["--despues", cursor] : [])]);
			assert.equal(corrida.codigo, 0, `${corrida.error}\n${real.registros()}`);
			const datos = JSON.parse(corrida.salida) as { resultados: { id: string }[]; siguiente?: string };
			assert.ok(datos.resultados.length <= 2);
			vistos.push(...datos.resultados.map((resultado) => resultado.id));
			cursor = datos.siguiente;
			assert.ok(cursor === undefined || typeof cursor === "string", "el cursor es una cadena (§5)");
			paginas += 1;
		} while (cursor && paginas < 10);
		assert.equal(new Set(vistos).size, vistos.length, "no se repite nada");
		assert.equal(vistos.length, 5, `tendría que verlos los cinco: ${vistos.join(", ")}`);
		assert.ok(paginas >= 3, `con límite 2, cinco resultados son tres páginas (${paginas})`);

		// Y en la salida compacta, el cursor sale por stderr para que un agente lo siga sin pedir --json.
		const compacta = await atenea(["buscar", "informe", "--limite", "2"]);
		assert.match(compacta.error, /hay más: repite con --despues \S+/);
		assert.equal(compacta.salida.trim().split("\n").length, 2);
	});
});
