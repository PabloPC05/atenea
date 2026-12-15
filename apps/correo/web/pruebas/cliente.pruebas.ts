// El cliente de la API: el prefijo de la app, la idempotencia de las escrituras, los errores del contrato (§5) y un 401 que la
// web tiene que saber tratar (lleva a la página de entrar de la puerta).

import { describe, expect, it } from "vitest";
import { FalloApi, PREFIJO_API, api, claveIdempotencia, mensajeDe } from "../src/api/cliente";
import { FECHA, errorDelContrato, simularApi } from "./ayuda";

describe("el cliente de la API", () => {
    it("habla con el prefijo de la app, del mismo origen y sin escribir el dominio", async () => {
        const { llamadas } = simularApi({
            "POST /api/v1/correo/acciones/correos": { correos: [], siguiente: null }
        });
        await api.correos({ limite: 20 });
        expect(PREFIJO_API).toBe("/api/v1/correo");
        expect(llamadas[0]?.ruta).toBe("/api/v1/correo/acciones/correos");
        expect(llamadas[0]?.cuerpo).toEqual({ limite: 20, hilos: true });
        expect(llamadas[0]?.cabeceras["idempotency-key"]).toBeUndefined();
    });

    it("la lista va por la acción `correos` (la ruta `GET /correos` no sobrevive a la puerta)", async () => {
        const { llamadas } = simularApi({
            "POST /api/v1/correo/acciones/correos": { correos: [], siguiente: { fecha: 1, id: "c_1" } }
        });
        const pagina = await api.correos({ carpeta: "recibidos", cuenta: "ana@ejemplo.com", despues: { fecha: 2, id: "c_9" } });
        expect(llamadas[0]?.metodo).toBe("POST");
        expect(llamadas[0]?.cuerpo).toEqual({ limite: 50, hilos: true, carpeta: "recibidos", cuenta: "ana@ejemplo.com", despues: { fecha: 2, id: "c_9" } });
        // El cursor se devuelve tal cual vino: no se interpreta (§5).
        expect(pagina.siguiente).toEqual({ fecha: 1, id: "c_1" });
    });

    it("las escrituras llevan su `Idempotency-Key`, la misma si se reintenta", async () => {
        const { llamadas } = simularApi({
            "POST /api/v1/correo/acciones/marcar": { hechos: ["c_1"], errores: [] }
        });
        const clave = claveIdempotencia();
        await api.marcar(["c_1"], { leido: true }, clave);
        await api.marcar(["c_1"], { leido: true }, clave);
        expect(llamadas).toHaveLength(2);
        expect(llamadas[0]?.cabeceras["idempotency-key"]).toBe(clave);
        expect(llamadas[1]?.cabeceras["idempotency-key"]).toBe(clave);
        expect(llamadas[0]?.cuerpo).toEqual({ ids: ["c_1"], leido: true });
    });

    it("cada acción pide una clave nueva por defecto", async () => {
        const { llamadas } = simularApi({
            "POST /api/v1/correo/acciones/mover": { hechos: [], errores: [] }
        });
        await api.mover(["c_1"], "archivo");
        await api.mover(["c_1"], "archivo");
        expect(llamadas[0]?.cabeceras["idempotency-key"]).not.toBe(llamadas[1]?.cabeceras["idempotency-key"]);
        expect(llamadas[0]?.cuerpo).toEqual({ ids: ["c_1"], destino: "archivo" });
    });

    it("los errores del contrato llegan con su código, su frase y su estado", async () => {
        simularApi({
            "POST /api/v1/correo/acciones/guardar_borrador": () => ({
                estado: 409,
                datos: { error: { codigo: "conflicto_de_version", mensaje: "el borrador se editó en otro sitio", detalle: { version_actual: 4 } } }
            })
        });
        const fallo = await api.guardarBorrador({ id: "c_1", version: 3, asunto: "x" }).catch((e) => e);
        expect(fallo).toBeInstanceOf(FalloApi);
        expect(fallo.estado).toBe(409);
        expect(fallo.codigo).toBe("conflicto_de_version");
        expect(fallo.detalle).toEqual({ version_actual: 4 });
        expect(mensajeDe(fallo)).toBe("el borrador se editó en otro sitio");
    });

    it("un 401 se reconoce para volver a entrar", async () => {
        simularApi({ "GET /api/v1/correo/cuentas": () => ({ estado: 401, datos: errorDelContrato("sin_sesion", "hace falta sesión") }) });
        const fallo = await api.cuentas().catch((e) => e);
        expect(fallo).toBeInstanceOf(FalloApi);
        expect(fallo.estado).toBe(401);
        expect(fallo.codigo).toBe("sin_sesion");
    });

    it("un 403 (una clave sin permiso) también se cuenta con su frase", async () => {
        simularApi({
            "POST /api/v1/correo/acciones/enviar": () => ({ estado: 403, datos: errorDelContrato("sin_permiso", "esta clave no puede enviar") })
        });
        const fallo = await api.enviar({ para: ["ana@ejemplo.com"], asunto: "hola" }).catch((e) => e);
        expect(fallo.estado).toBe(403);
        expect(fallo.message).toBe("esta clave no puede enviar");
    });

    it("si no hay red, lo dice en español", async () => {
        simularApi({
            "POST /api/v1/correo/acciones/correos": () => {
                throw new TypeError("fetch failed");
            }
        });
        const fallo = await api.correos({}).catch((e) => e);
        // El cliente envuelve el fallo de la red en su error.
        expect(fallo).toBeInstanceOf(FalloApi);
        expect(fallo.codigo).toBe("sin_red");
    });

    it("la paginación va con el cursor de la vez anterior", async () => {
        const { llamadas } = simularApi({
            "POST /api/v1/correo/acciones/correos": { correos: [], siguiente: "cursor-opaco" }
        });
        const pagina = await api.correos({ carpeta: "recibidos", despues: "cursor-1" });
        expect(pagina.siguiente).toBe("cursor-opaco");
        expect(llamadas[0]?.cuerpo).toEqual({ limite: 50, hilos: true, carpeta: "recibidos", despues: "cursor-1" });
    });

    it("`leer`, `hilo` y `adjunto`, por sus acciones", async () => {
        const { llamadas } = simularApi({
            "POST /api/v1/correo/acciones/leer": { id: "c_1", texto: "hola", asunto: "x" },
            "POST /api/v1/correo/acciones/hilo": [{ id: "c_1", texto: "hola" }],
            "POST /api/v1/correo/acciones/adjunto": { nombre: "nota.txt", tipo: "text/plain", base64: "aG9sYQ==", tamano: 4 }
        });
        expect((await api.leer("c_1")).texto).toBe("hola");
        expect(await api.hilo("c_1")).toHaveLength(1);
        expect((await api.adjunto("c_1", 0)).nombre).toBe("nota.txt");
        expect(llamadas.map((l) => l.cuerpo)).toEqual([{ id: "c_1" }, { id: "c_1" }, { id: "c_1", indice: 0 }]);
    });

    it("un correo que ya no está (la acción devuelve su error) es un 404 del contrato", async () => {
        simularApi({ "POST /api/v1/correo/acciones/leer": { id: "c_1", error: "no hay el correo c_1 en la copia" } });
        const fallo = await api.leer("c_1").catch((e) => e);
        expect(fallo).toBeInstanceOf(FalloApi);
        expect(fallo.estado).toBe(404);
        expect(fallo.message).toContain("no hay el correo");
    });

    it("los destacados se piden por la acción `buscar` (no hay filtro en la lista)", async () => {
        const { llamadas } = simularApi({
            "POST /api/v1/correo/acciones/buscar": [
                { id: "c_1", cuenta: "ana@ejemplo.com", fecha: FECHA, de: "ana@ejemplo.com", asunto: "x", extracto: "", leido: true, destacado: true }
            ]
        });
        const destacados = await api.destacados("ana@ejemplo.com");
        expect(destacados).toHaveLength(1);
        expect(llamadas[0]?.cuerpo).toEqual({ destacados: true, limite: 100, cuenta: "ana@ejemplo.com" });
    });

    it("un cuerpo que no es JSON se enseña tal cual (y no rompe nada)", async () => {
        simularApi({ "GET /api/v1/correo/cuentas": () => ({ estado: 502, texto: "la puerta no contesta" }) });
        const fallo = await api.cuentas().catch((e) => e);
        expect(fallo).toBeInstanceOf(FalloApi);
        expect(fallo.estado).toBe(502);
        expect(fallo.message).toBe("la puerta no contesta");
    });
});
