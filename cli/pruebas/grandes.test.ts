// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Subir y bajar archivos grandes contra la puerta de juguete: sin tope propio, con poca memoria (500 MiB de juguete),
// reanudando una subida cortada y sin dejar restos si falla. La versión contra la puerta y Archivos de verdad está en
// `real.test.ts`.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdir, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { carpetaTemporal, correr, correrMidiendo, type Corrida } from "./auxiliar.ts";
import { bytesDeJuguete, datosDeJuguete, huellaDeJuguete, levantarPuerta, type Opciones, type PuertaDeJuguete } from "./puerta-juguete.ts";

const MIB = 1024 * 1024;
const CLAVE = "clave-gestionar-0123456789";

let puerta: PuertaDeJuguete;
let temporal: Awaited<ReturnType<typeof carpetaTemporal>>;

const arrancar = async (opciones: Opciones = {}) => {
	puerta = await levantarPuerta(opciones);
};

beforeEach(async () => {
	temporal = await carpetaTemporal();
});
afterEach(async () => {
	await puerta?.cerrar();
	await temporal.limpiar();
});

const entorno = (extra: Record<string, string> = {}) => ({
	ATENEA_URL: puerta.url,
	ATENEA_CLAVE: CLAVE,
	HOME: temporal.raiz,
	XDG_CONFIG_HOME: temporal.config,
	...extra
});
const atenea = (args: string[], extra: Record<string, string> = {}, entrada: string | Buffer = ""): Promise<Corrida> => correr(args, entorno(extra), entrada);
const escrituras = () => puerta.peticiones.filter((peticion) => peticion.metodo !== "GET");
const trozos = () => puerta.peticiones.filter((peticion) => peticion.metodo === "PUT");
/** Los apuntes de subidas a medias del comando. */
const apuntes = (): string[] => {
	const carpeta = join(temporal.raiz, ".local", "state", "atenea", "subidas");
	return existsSync(carpeta) ? readdirSync(carpeta) : [];
};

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

describe("subir: sin tope propio y con poca memoria", () => {
	it("un archivo de 40 MiB, que antes se rechazaba, sube por trozos", async () => {
		await arrancar({ sinGuardar: true });
		const ruta = join(temporal.raiz, "grande.bin");
		await writeFile(ruta, "");
		await truncate(ruta, 40 * MIB);
		const corrida = await atenea(["archivos", "subir", ruta, "--a", "Notas"]);
		assert.equal(corrida.codigo, 0, corrida.error);
		assert.equal(trozos().length, 5);
		assert.equal([...puerta.huellas.values()][0]?.tamano, 40 * MIB);
	});

	it("500 MiB de un archivo suben con unos pocos MiB sobre lo que gasta Node, y llegan idénticos", { skip: process.platform !== "linux" }, async () => {
		await arrancar({ sinGuardar: true });
		const ruta = join(temporal.raiz, "quinientos.bin");
		await escribirDeJuguete(ruta, 500 * MIB);
		const base = await correrMidiendo(["salud"], entorno());
		const corrida = await correrMidiendo(["archivos", "subir", ruta, "--a", "Notas"], entorno());
		assert.equal(corrida.codigo, 0, corrida.error);
		assert.equal(trozos().length, 63);
		assert.equal([...puerta.huellas.values()][0]?.sha256, huellaDeJuguete(500 * MIB));
		assert.ok(base.picoMiB !== undefined && corrida.picoMiB !== undefined);
		const de_mas = (corrida.picoMiB as number) - (base.picoMiB as number);
		// Leerlo entero costaría más de 500 MiB; por trozos, uno o dos de 8 MiB y poco más.
		assert.ok(de_mas < 60, `gastó ${de_mas.toFixed(0)} MiB más que Node en vacío (base ${base.picoMiB?.toFixed(0)}, pico ${corrida.picoMiB?.toFixed(0)})`);
	});

	it("500 MiB por la entrada estándar, igual: llegan idénticos y con poca memoria", { skip: process.platform !== "linux" }, async () => {
		await arrancar({ sinGuardar: true });
		const base = await correrMidiendo(["salud"], entorno());
		const corrida = await correrMidiendo(["archivos", "subir", "-", "--a", "Notas", "--nombre", "tuberia.bin"], entorno(), async (escribir) => {
			for (const trozo of bytesDeJuguete(500 * MIB)) await escribir(trozo);
		});
		assert.equal(corrida.codigo, 0, corrida.error);
		assert.equal([...puerta.huellas.values()][0]?.sha256, huellaDeJuguete(500 * MIB));
		const de_mas = (corrida.picoMiB as number) - (base.picoMiB as number);
		assert.ok(de_mas < 60, `gastó ${de_mas.toFixed(0)} MiB más que Node en vacío`);
	});

	it("por la entrada estándar, justo 8 MiB cabe en un cuerpo y un byte más va por trozos", async () => {
		await arrancar();
		const justo = await atenea(["archivos", "subir", "-", "--a", "Notas", "--nombre", "justo.bin"], {}, Buffer.alloc(8 * MIB, 1));
		assert.equal(justo.codigo, 0, justo.error);
		assert.deepEqual(escrituras().map((peticion) => peticion.ruta), ["/api/v1/archivos/subir"]);
		puerta.peticiones.length = 0;
		const pasado = await atenea(["archivos", "subir", "-", "--a", "Notas", "--nombre", "pasado.bin"], {}, Buffer.alloc(8 * MIB + 1, 2));
		assert.equal(pasado.codigo, 0, pasado.error);
		assert.deepEqual(escrituras().map((peticion) => peticion.metodo), ["POST", "PUT", "PUT", "POST"]);
		assert.deepEqual((escrituras()[0]?.cuerpo as Record<string, unknown>).bytes, undefined, "sin saber cuánto va a haber, no dice `bytes`");
	});

	it("la entrada estándar vacía sigue siendo un cuerpo vacío (como antes)", async () => {
		await arrancar();
		const corrida = await atenea(["archivos", "subir", "-", "--a", "Notas", "--nombre", "vacio.txt"]);
		assert.equal(corrida.codigo, 0, corrida.error);
		assert.deepEqual(escrituras().map((peticion) => peticion.ruta), ["/api/v1/archivos/subir"]);
	});

	it("un archivo que no existe o una carpeta es un error de uso, y no se manda nada", async () => {
		await arrancar();
		const noEsta = await atenea(["archivos", "subir", join(temporal.raiz, "no-hay.bin"), "--a", "Notas"]);
		assert.equal(noEsta.codigo, 2);
		const carpeta = await atenea(["archivos", "subir", temporal.raiz, "--a", "Notas"]);
		assert.equal(carpeta.codigo, 2);
		assert.deepEqual(escrituras(), []);
	});
});

describe("subir: aguantar un corte, reanudar y no dejar restos", () => {
	const ARCHIVO = 40 * MIB + 5;
	const preparar = async (nombre = "cortado.bin") => {
		const ruta = join(temporal.raiz, nombre);
		await escribirDeJuguete(ruta, ARCHIVO);
		return ruta;
	};

	it("un 503 en un trozo se reintenta con la misma clave y la subida sigue", async () => {
		await arrancar({ sinGuardar: true, fallaTrozo: { trozo: 2, como: "503" } });
		const ruta = await preparar();
		const corrida = await atenea(["archivos", "subir", ruta, "--a", "Notas"]);
		assert.equal(corrida.codigo, 0, corrida.error);
		assert.equal([...puerta.huellas.values()][0]?.sha256, huellaDeJuguete(ARCHIVO));
		const segundoYTercero = trozos().slice(1, 3);
		assert.equal(segundoYTercero[0]?.consulta.desde, segundoYTercero[1]?.consulta.desde, "el trozo que falló se manda otra vez");
		assert.equal(segundoYTercero[0]?.idempotencia, segundoYTercero[1]?.idempotencia, "con la misma Idempotency-Key");
		assert.deepEqual(apuntes(), []);
	});

	it("perder la respuesta de un trozo que sí llegó no lo duplica: se reenvía y la app lo acepta por igual", async () => {
		await arrancar({ sinGuardar: true, fallaTrozo: { trozo: 3, como: "cortar" } });
		const ruta = await preparar();
		const corrida = await atenea(["archivos", "subir", ruta, "--a", "Notas"]);
		assert.equal(corrida.codigo, 0, corrida.error);
		assert.equal([...puerta.huellas.values()][0]?.sha256, huellaDeJuguete(ARCHIVO), "ni un byte repetido ni perdido");
	});

	it("un corte que no se arregla deja la subida y el apunte, y repetir la orden sigue donde iba", async () => {
		await arrancar({ sinGuardar: true, fallaTrozo: { trozo: 4, como: "cortar-sin-guardar", veces: 99 } });
		const ruta = await preparar();
		const orden = ["archivos", "subir", ruta, "--a", "Notas", "--json"];
		const primera = await atenea(orden);
		assert.equal(primera.codigo, 7, primera.error);
		assert.match(primera.error, /repite la misma orden/);
		assert.equal(puerta.subidasAbiertas().length, 1, "la subida sigue abierta en la app");
		assert.equal(apuntes().length, 1);
		assert.deepEqual(escrituras().filter((peticion) => peticion.metodo === "DELETE"), [], "no la cancela: se puede seguir");
		const vistos = trozos().length;

		// Se arregla lo que fallaba y se repite la misma orden.
		puerta.ajustes.fallaTrozo = undefined;
		puerta.peticiones.length = 0;
		const segunda = await atenea(orden);
		assert.equal(segunda.codigo, 0, segunda.error);
		const desdes = trozos().map((peticion) => Number(peticion.consulta.desde));
		assert.ok(desdes[0] === 3 * 8 * MIB, `sigue por el trozo que faltaba, no desde cero (empezó en ${desdes[0]})`);
		assert.ok(vistos > 0);
		assert.equal(escrituras().filter((peticion) => peticion.ruta === "/api/v1/archivos/subidas" && peticion.metodo === "POST").length, 0, "no prepara otra subida");
		assert.equal([...puerta.huellas.values()][0]?.sha256, huellaDeJuguete(ARCHIVO));
		assert.equal(puerta.subidasAbiertas().length, 0);
		assert.deepEqual(apuntes(), [], "al acabar no queda el apunte");
	});

	it("si el archivo cambió desde el corte, no se reanuda lo viejo: empieza otra subida", async () => {
		await arrancar({ sinGuardar: true, fallaTrozo: { trozo: 3, como: "cortar-sin-guardar", veces: 99 } });
		const ruta = await preparar();
		const orden = ["archivos", "subir", ruta, "--a", "Notas", "--json"];
		assert.equal((await atenea(orden)).codigo, 7);
		puerta.ajustes.fallaTrozo = undefined;
		await escribirDeJuguete(ruta, ARCHIVO + 1000);
		puerta.peticiones.length = 0;
		const segunda = await atenea(orden);
		assert.equal(segunda.codigo, 0, segunda.error);
		assert.equal(Number(trozos()[0]?.consulta.desde), 0, "desde cero");
		assert.equal(escrituras().filter((peticion) => peticion.ruta === "/api/v1/archivos/subidas" && peticion.metodo === "POST").length, 1);
		assert.equal([...puerta.huellas.values()].at(-1)?.sha256, huellaDeJuguete(ARCHIVO + 1000));
	});

	it("si la app ya no tiene la subida (404), empieza otra en vez de fallar", async () => {
		await arrancar({ sinGuardar: true, fallaTrozo: { trozo: 3, como: "cortar-sin-guardar", veces: 99 } });
		const ruta = await preparar();
		const orden = ["archivos", "subir", ruta, "--a", "Notas", "--json"];
		assert.equal((await atenea(orden)).codigo, 7);
		puerta.ajustes.fallaTrozo = undefined;
		puerta.olvidarSubidas();
		puerta.peticiones.length = 0;
		const segunda = await atenea(orden);
		assert.equal(segunda.codigo, 0, segunda.error);
		assert.equal([...puerta.huellas.values()][0]?.sha256, huellaDeJuguete(ARCHIVO));
		assert.deepEqual(apuntes(), []);
	});

	it("un fallo de verdad (413) cancela la subida en la app y no deja apunte", async () => {
		await arrancar({ tamanoMaximo: 4 * MIB });
		const ruta = await preparar();
		const corrida = await atenea(["archivos", "subir", ruta, "--a", "Notas"]);
		assert.equal(corrida.codigo, 1);
		assert.match(corrida.error, /cuerpo_demasiado_grande/);
		assert.equal(escrituras().at(-1)?.metodo, "DELETE");
		assert.equal(puerta.subidasAbiertas().length, 0);
		assert.deepEqual(apuntes(), []);
	});

	it("sin permiso (403) falla antes de leer nada y no deja nada", async () => {
		await arrancar();
		const ruta = await preparar();
		const corrida = await atenea(["archivos", "subir", ruta, "--a", "Notas"], { ATENEA_CLAVE: "clave-leer-0123456789" });
		assert.equal(corrida.codigo, 5);
		assert.deepEqual(escrituras(), []);
		assert.deepEqual(apuntes(), []);
	});

	it("por la entrada estándar no se reanuda: si se corta, se cancela y no queda nada abierto", async () => {
		await arrancar({ sinGuardar: true, fallaTrozo: { trozo: 2, como: "cortar-sin-guardar", veces: 99 } });
		const corrida = await atenea(["archivos", "subir", "-", "--a", "Notas", "--nombre", "tuberia.bin"], {}, Buffer.alloc(30 * MIB, 3));
		assert.equal(corrida.codigo, 7, corrida.error);
		assert.equal(escrituras().at(-1)?.metodo, "DELETE");
		assert.equal(puerta.subidasAbiertas().length, 0);
		assert.deepEqual(apuntes(), []);
	});

	it("el apunte no lleva la clave del agente y es solo del dueño (0600)", async () => {
		await arrancar({ sinGuardar: true, fallaTrozo: { trozo: 2, como: "cortar-sin-guardar", veces: 99 } });
		const ruta = await preparar();
		assert.equal((await atenea(["archivos", "subir", ruta, "--a", "Notas"])).codigo, 7);
		const carpeta = join(temporal.raiz, ".local", "state", "atenea", "subidas");
		const [nombre] = apuntes();
		assert.ok(nombre);
		assert.ok(!readFileSync(join(carpeta, nombre as string), "utf8").includes(CLAVE));
		assert.equal(statSync(join(carpeta, nombre as string)).mode & 0o777, 0o600);
		assert.equal(statSync(carpeta).mode & 0o777, 0o700);
	});

	it("--simular de un archivo grande enseña los pasos sin tocar la app ni dejar apunte", async () => {
		await arrancar();
		const ruta = await preparar();
		const simulado = await atenea(["archivos", "subir", ruta, "--a", "Notas", "--simular", "--json"]);
		assert.equal(simulado.codigo, 0, simulado.error);
		assert.deepEqual(puerta.peticiones.filter((peticion) => peticion.ruta.includes("/archivos/")), []);
		assert.deepEqual(apuntes(), []);
	});
});

describe("bajar: a disco, sin tope y sin restos", () => {
	const ID = "f_grande01";
	const conGrande = (tamano: number) => ({ datos: { archivos: [...datosDeJuguete().archivos, { id: ID, carpeta: "", nombre: "grande.bin", fecha: "2026-11-26T09:30:00Z", tamano }] } });
	const restos = (carpeta: string) => readdirSync(carpeta).filter((nombre) => nombre.startsWith(".atenea-parte"));

	it("500 MiB bajan a disco idénticos y con memoria acotada", { skip: process.platform !== "linux" }, async () => {
		await arrancar(conGrande(500 * MIB));
		const destino = join(temporal.raiz, "bajado.bin");
		const base = await correrMidiendo(["salud"], entorno());
		const corrida = await correrMidiendo(["archivos", "bajar", ID, "--a", destino], entorno());
		assert.equal(corrida.codigo, 0, corrida.error);
		assert.equal(statSync(destino).size, 500 * MIB);
		assert.equal(await huellaDe(destino), huellaDeJuguete(500 * MIB));
		assert.match(corrida.salida, new RegExp(`sha256 ${huellaDeJuguete(500 * MIB)}`), "dice el sha256 de lo que bajó");
		const de_mas = (corrida.picoMiB as number) - (base.picoMiB as number);
		// Juntarlo en memoria costaría más de 500 MiB. Node recoge los trozos de la red cuando le toca: ~80 MiB, no más.
		assert.ok(de_mas < 140, `gastó ${de_mas.toFixed(0)} MiB más que Node en vacío`);
		assert.deepEqual(restos(temporal.raiz), []);
	});

	it("sin --a lo deja en la carpeta actual con el nombre que tiene, y --json da la ruta y el sha256", async () => {
		await arrancar(conGrande(3 * MIB + 7));
		const carpeta = join(temporal.raiz, "aqui");
		await mkdir(carpeta);
		const hecho = await correr(["archivos", "bajar", ID, "--json"], entorno(), "", carpeta);
		assert.equal(hecho.codigo, 0, hecho.error);
		const datos = JSON.parse(hecho.salida) as { ruta: string; bytes: number; sha256: string };
		assert.equal(datos.ruta, join(carpeta, "grande.bin"));
		assert.equal(datos.bytes, 3 * MIB + 7);
		assert.equal(datos.sha256, huellaDeJuguete(3 * MIB + 7));
		assert.equal(await huellaDe(datos.ruta), datos.sha256);
	});

	it("--a una carpeta usa el nombre del documento; --a un archivo, el que se diga", async () => {
		await arrancar(conGrande(MIB));
		const carpeta = join(temporal.raiz, "destino");
		await mkdir(carpeta);
		assert.equal((await atenea(["archivos", "bajar", ID, "--a", carpeta])).codigo, 0);
		assert.ok(existsSync(join(carpeta, "grande.bin")));
		assert.equal((await atenea(["archivos", "bajar", ID, "--a", join(temporal.raiz, "otro-nombre.dat")])).codigo, 0);
		assert.equal(statSync(join(temporal.raiz, "otro-nombre.dat")).size, MIB);
	});

	it("no pisa un archivo que ya está, ni baja nada: pide --sobrescribir", async () => {
		await arrancar(conGrande(5 * MIB));
		const destino = join(temporal.raiz, "ya-estaba.bin");
		await writeFile(destino, "lo de antes");
		const negado = await atenea(["archivos", "bajar", ID, "--a", destino]);
		assert.equal(negado.codigo, 2);
		assert.match(negado.error, /--sobrescribir/);
		assert.equal(readFileSync(destino, "utf8"), "lo de antes");
		assert.deepEqual(restos(temporal.raiz), []);

		const hecho = await atenea(["archivos", "bajar", ID, "--a", destino, "--sobrescribir"]);
		assert.equal(hecho.codigo, 0, hecho.error);
		assert.equal(statSync(destino).size, 5 * MIB);
		assert.deepEqual(restos(temporal.raiz), []);
	});

	it("una bajada que se corta a mitad no deja nada: ni el archivo ni la parte", async () => {
		await arrancar({ ...conGrande(50 * MIB), cortarDescarga: 20 * MIB });
		const destino = join(temporal.raiz, "cortada.bin");
		const corrida = await atenea(["archivos", "bajar", ID, "--a", destino]);
		assert.equal(corrida.codigo, 7, corrida.error);
		assert.match(corrida.error, /se cortó/);
		assert.equal(existsSync(destino), false);
		assert.deepEqual(restos(temporal.raiz), []);
	});

	it("un documento que no existe (404) y uno que no es un f_… no dejan nada", async () => {
		await arrancar();
		const noEsta = await atenea(["archivos", "bajar", "f_noexiste", "--a", join(temporal.raiz, "x.bin")]);
		assert.equal(noEsta.codigo, 6, noEsta.error);
		const mal = await atenea(["archivos", "bajar", "c_3hq8z0v2k1ma", "--a", join(temporal.raiz, "x.bin")]);
		assert.equal(mal.codigo, 2);
		assert.deepEqual(readdirSync(temporal.raiz).filter((nombre) => nombre.startsWith("x") || nombre.startsWith(".atenea")), []);
	});

	it("una carpeta de destino que no existe o sin permiso de escritura es un fallo claro y sin restos", async () => {
		await arrancar(conGrande(MIB));
		const sinCarpeta = await atenea(["archivos", "bajar", ID, "--a", join(temporal.raiz, "no", "existe", "x.bin")]);
		assert.equal(sinCarpeta.codigo, 2);
		const solo = join(temporal.raiz, "solo-lectura");
		await mkdir(solo);
		await chmod(solo, 0o500);
		const sinPermiso = await atenea(["archivos", "bajar", ID, "--a", solo]);
		await chmod(solo, 0o700);
		if (process.getuid?.() !== 0) assert.notEqual(sinPermiso.codigo, 0, "no puede decir que bien");
		assert.deepEqual(restos(solo), []);
	});

	it("el nombre que dice la app no puede sacar el archivo de la carpeta (../, barras, puntos)", async () => {
		await arrancar({ datos: { archivos: [...datosDeJuguete().archivos, { id: ID, carpeta: "", nombre: "../../fuera.txt", fecha: "2026-11-26T09:30:00Z", tamano: 10 }] } });
		const carpeta = join(temporal.raiz, "dentro");
		await mkdir(carpeta);
		const corrida = await atenea(["archivos", "bajar", ID, "--a", carpeta]);
		assert.equal(corrida.codigo, 0, corrida.error);
		assert.deepEqual(readdirSync(carpeta), ["fuera.txt"]);
		assert.equal(existsSync(join(temporal.raiz, "fuera.txt")), false);
	});

	it("un solo `leer` basta para bajar, y --simular no baja nada", async () => {
		await arrancar(conGrande(MIB));
		const leer = await atenea(["archivos", "bajar", ID, "--a", join(temporal.raiz, "leer.bin")], { ATENEA_CLAVE: "clave-leer-0123456789" });
		assert.equal(leer.codigo, 0, leer.error);
		puerta.peticiones.length = 0;
		const simulado = await atenea(["archivos", "bajar", ID, "--a", join(temporal.raiz, "sim.bin"), "--simular"]);
		assert.equal(simulado.codigo, 0, simulado.error);
		assert.equal(existsSync(join(temporal.raiz, "sim.bin")), false);
		assert.deepEqual(puerta.peticiones.filter((peticion) => peticion.ruta.includes("descargar")), []);
	});
});

describe("buscar --despues", () => {
	const pagina = async (extra: string[]) => {
		const corrida = await atenea(["buscar", "factura", "--json", ...extra]);
		return { corrida, datos: corrida.salida ? (JSON.parse(corrida.salida) as { resultados?: { id: string }[]; siguiente?: unknown }) : {} };
	};

	it("la búsqueda juntada da `siguiente` y con --despues sigue donde iba, sin repetir", async () => {
		await arrancar({
			datos: {
				archivos: [1, 2, 3, 4].map((n) => ({ id: `f_factura${n}`, carpeta: "", nombre: `factura-${n}.pdf`, fecha: "2026-11-26T09:30:00Z", tamano: 10 }))
			}
		});
		const primera = await pagina(["--limite", "2"]);
		assert.equal(primera.corrida.codigo, 0, primera.corrida.error);
		assert.equal(typeof primera.datos.siguiente, "string");
		const segunda = await pagina(["--limite", "2", "--despues", primera.datos.siguiente as string]);
		assert.equal(segunda.corrida.codigo, 0, segunda.corrida.error);
		const ids = [...(primera.datos.resultados ?? []), ...(segunda.datos.resultados ?? [])].map((resultado) => resultado.id);
		assert.equal(new Set(ids).size, ids.length, "no se repite nada");
		assert.ok(ids.length >= 3);
		// La petición lleva el cursor tal cual, con su nombre del contrato.
		const ultima = puerta.peticiones.filter((peticion) => peticion.ruta === "/api/v1/buscar").at(-1);
		assert.equal(ultima?.consulta.despues, primera.datos.siguiente);
	});

	it("en la salida compacta el cursor sale por stderr (no se mezcla con los resultados)", async () => {
		await arrancar({ datos: { archivos: [1, 2, 3].map((n) => ({ id: `f_factura${n}`, carpeta: "", nombre: `factura-${n}.pdf`, fecha: "2026-11-26T09:30:00Z", tamano: 10 })) } });
		const compacta = await atenea(["buscar", "factura", "--limite", "2"]);
		assert.equal(compacta.codigo, 0);
		assert.equal(compacta.salida.trim().split("\n").length, 2);
		assert.match(compacta.error, /^atenea: hay más: repite con --despues \S+$/m);
		assert.ok(!compacta.salida.includes("--despues"));
	});

	it("con --en de una sola parte, el cursor es el de esa parte", async () => {
		await arrancar({ datos: { archivos: [1, 2, 3].map((n) => ({ id: `f_factura${n}`, carpeta: "", nombre: `factura-${n}.pdf`, fecha: "2026-11-26T09:30:00Z", tamano: 10 })) } });
		const primera = await pagina(["--en", "archivos", "--limite", "1"]);
		assert.equal(primera.corrida.codigo, 0, primera.corrida.error);
		assert.equal(typeof primera.datos.siguiente, "string");
		const segunda = await pagina(["--en", "archivos", "--limite", "1", "--despues", primera.datos.siguiente as string]);
		assert.equal(segunda.corrida.codigo, 0, segunda.corrida.error);
		assert.notEqual(segunda.datos.resultados?.[0]?.id, primera.datos.resultados?.[0]?.id);
		const ultima = puerta.peticiones.filter((peticion) => peticion.ruta === "/api/v1/archivos/buscar").at(-1);
		assert.equal(ultima?.consulta.despues, primera.datos.siguiente);
	});

	it("--despues con --en de varias partes es un error de uso y no manda nada", async () => {
		await arrancar();
		const corrida = await atenea(["buscar", "factura", "--en", "correo,archivos", "--despues", "j:1"]);
		assert.equal(corrida.codigo, 2);
		assert.match(corrida.error, /--despues con --en de varias partes/);
		assert.deepEqual(puerta.peticiones.filter((peticion) => peticion.ruta.includes("buscar")), []);
	});

	it("un cursor que no vale lo dice la puerta (400) y sale con 1", async () => {
		await arrancar();
		const corrida = await atenea(["buscar", "factura", "--despues", "basura"]);
		assert.equal(corrida.codigo, 1);
		assert.match(corrida.error, /cursor_invalido/);
	});
});
