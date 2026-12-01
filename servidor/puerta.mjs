// La puerta (contrato común, §4.4): el servidor de correo **solo acepta peticiones firmadas por ella**.
//
// La puerta es lo único expuesto a Internet y ya ha decidido quién llama (`X-Atenea-Sujeto`) y con qué permisos
// (`X-Atenea-Permisos`). Lo único que hace este módulo es comprobar que la petición la escribió ella y que es de ahora:
//
//   X-Atenea-Sujeto    sesion:<id> | dispositivo:<id> | agente:<id>
//   X-Atenea-Permisos  leer,enviar,gestionar
//   X-Atenea-Hora      epoch en milisegundos
//   X-Atenea-Firma     HMAC-SHA256 en hex, con la clave compartida puerta↔app, de
//                      <método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>
//
// Sin firma válida, o con más de 30 s de diferencia, se contesta 401 y no se toca nada. El correo escucha en 127.0.0.1 y nunca se
// expone, así que la firma no sustituye a la red: es la segunda cerradura (una petición de otro proceso de la máquina tampoco
// entra).
//
// La clave se lee de un archivo (`ATENEA_CLAVE_PUERTA`, por defecto `<secretos>/clave-puerta`, 0600) y se relee si cambia: rotarla
// no obliga a reiniciar. Nunca se escribe en el registro ni se devuelve.
//
// Sin dependencias.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

/** Lo máximo que se acepta de diferencia entre la hora de la puerta y la de este servidor (contrato, §4.4). */
export const DERIVA_MAXIMA_MS = 30_000;
/**
 * Cuánto se acuerda este servidor de las firmas que ya aceptó (contrato §4.4, desde la **v0.2**): el doble de la ventana, para que
 * una firma que todavía se podría reenviar siga en la memoria y una petición capturada no se pueda repetir.
 */
export const RETENCION_FIRMAS_MS = 60_000;
/** Las cabeceras de la puerta. */
export const CABECERAS = {
    sujeto: "x-atenea-sujeto",
    permisos: "x-atenea-permisos",
    hora: "x-atenea-hora",
    firma: "x-atenea-firma"
};

/** El sha256 de un cuerpo, en hex (la última línea de lo que se firma). */
export const hashDeCuerpo = cuerpo => createHash("sha256").update(cuerpo ?? Buffer.alloc(0)).digest("hex");

/**
 * El texto que se firma. `ruta` es la ruta **con la consulta**, tal y como llegó (`/api/v1/correo/buscar?q=café`).
 */
export function textoFirmado({ metodo = "GET", ruta = "/", sujeto = "", permisos = "", hora = 0, cuerpo = Buffer.alloc(0) }) {
    return [
        String(metodo).toUpperCase(),
        String(ruta),
        String(sujeto),
        String(permisos),
        String(hora),
        hashDeCuerpo(cuerpo)
    ].join("\n");
}

/** La firma de una petición, en hex. La puerta usa lo mismo; sirve también para las pruebas y para la batería de conformidad. */
export function firmar(clave, datos) {
    return createHmac("sha256", clave).update(textoFirmado(datos)).digest("hex");
}

/** Los permisos de la cabecera, normalizados y sin repetidos: `"gestionar, leer"` → `["gestionar","leer"]`. */
export function leerPermisos(valor) {
    return [...new Set(String(valor ?? "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean))];
}

/**
 * Las firmas que ya se aceptaron, para que una petición capturada no valga dos veces (contrato §4.4, v0.2).
 *
 * La clave es la firma: dos peticiones con la misma firma son la misma petición (mismo método, ruta, sujeto, permisos, hora y
 * cuerpo). Se guardan `retencionMs` y nunca más de `maximo`, así que la memoria tiene techo y no se puede llenar desde fuera.
 */
export class FirmasVistas {
    constructor({ retencionMs = RETENCION_FIRMAS_MS, maximo = 1000 } = {}) {
        this.vistas = new Map();
        this.retencionMs = retencionMs;
        this.maximo = Math.max(1, maximo);
        this.ultimaLimpieza = 0;
    }

    /** ¿Esta firma ya se aceptó hace menos de la retención? */
    repetida(firma, ahora) {
        const vista = this.vistas.get(firma);
        if (vista === undefined) return false;
        if (ahora - vista > this.retencionMs) {
            this.vistas.delete(firma);
            return false;
        }
        return true;
    }

    /** Apunta una firma aceptada. Si la memoria está llena, se va la más vieja. */
    apuntar(firma, ahora) {
        this.limpiar(ahora);
        if (!this.vistas.has(firma) && this.vistas.size >= this.maximo) {
            const masVieja = this.vistas.keys().next();
            if (!masVieja.done) this.vistas.delete(masVieja.value);
        }
        this.vistas.set(firma, ahora);
    }

    /** Cuántas firmas se recuerdan ahora mismo. */
    get tamano() {
        return this.vistas.size;
    }

    limpiar(ahora) {
        if (this.vistas.size === 0) return;
        // No hace falta recorrer la memoria en cada petición: seis veces por ventana basta.
        if (ahora - this.ultimaLimpieza < this.retencionMs / 6) return;
        this.ultimaLimpieza = ahora;
        for (const [firma, vista] of this.vistas) {
            if (ahora - vista > this.retencionMs) this.vistas.delete(firma);
        }
    }
}

/** La memoria de firmas de este servidor: la comparten todas las peticiones de la API (una app, un proceso). */
export const firmasDeEsteServidor = new FirmasVistas();

/** Un error de la puerta, con su código HTTP y el código corto del contrato (§5). */
export class FalloPuerta extends Error {
    constructor(codigo, mensaje, http = 401) {
        super(mensaje);
        this.name = "FalloPuerta";
        this.codigo = codigo;
        this.http = http;
    }
}

/**
 * La clave compartida con la puerta, releída por `mtime` (rotarla no obliga a reiniciar). Si no está, `null`: entonces **no entra
 * ninguna** petición (falla cerrado), y el servicio lo dice en el registro al arrancar.
 */
export function claveDePuerta(ruta, log = () => {}) {
    let cache = { mtime: -1, clave: null };
    return function leer() {
        let info;
        try {
            info = statSync(ruta);
        } catch {
            if (cache.clave) log("no está la clave de la puerta: no entra ninguna petición hasta que vuelva", { ruta });
            cache = { mtime: -1, clave: null };
            return null;
        }
        if (info.mtimeMs === cache.mtime) return cache.clave;
        try {
            const clave = readFileSync(ruta, "utf8").trim();
            // Una clave corta no es una clave: 32 bytes es lo mínimo que se firma a mano en una instalación.
            cache = { mtime: info.mtimeMs, clave: clave.length >= 32 ? clave : null };
            if (!cache.clave) log("la clave de la puerta es demasiado corta: no entra ninguna petición", { ruta });
        } catch (e) {
            cache = { mtime: info.mtimeMs, clave: null };
            log("no pude leer la clave de la puerta: no entra ninguna petición", { error: e.message });
        }
        return cache.clave;
    };
}

/**
 * Comprueba la firma de una petición y devuelve quién llama: `{ sujeto, permisos }`. Lanza `FalloPuerta` (401) si falta algo, si
 * la firma no cuadra o si la hora se va más de `DERIVA_MAXIMA_MS`; lanza 403 si el sujeto no tiene la forma del contrato (una
 * petición firmada con un sujeto inventado es un error de la puerta, no de quien llama).
 *
 * `anonimo` es un sujeto válido: es el que la puerta pone a una ruta pública (contrato §3), y llega sin permisos.
 *
 * `clave` es la clave compartida (o `null`, y entonces no entra nada). `ahora` se inyecta en las pruebas.
 */
export function verificarPeticion({
    cabeceras, metodo, ruta, cuerpo = Buffer.alloc(0), clave, ahora = () => Date.now(), repetidas = firmasDeEsteServidor
}) {
    if (!clave) throw new FalloPuerta("sin_clave", "el servidor no tiene la clave de la puerta: no puede comprobar firmas", 503);
    const sujeto = String(cabeceras[CABECERAS.sujeto] ?? "").trim();
    const permisosCabecera = String(cabeceras[CABECERAS.permisos] ?? "").trim();
    const horaTexto = String(cabeceras[CABECERAS.hora] ?? "").trim();
    const firma = String(cabeceras[CABECERAS.firma] ?? "").trim().toLowerCase();
    if (!sujeto || !firma || !horaTexto) throw new FalloPuerta("sin_firma", "falta la firma de la puerta (§4.4)");
    const hora = Number(horaTexto);
    if (!Number.isFinite(hora) || hora <= 0) throw new FalloPuerta("hora_mal", "la hora de la puerta no es un número de milisegundos");
    const deriva = Math.abs(ahora() - hora);
    if (deriva > DERIVA_MAXIMA_MS) {
        throw new FalloPuerta("firma_caducada", `la petición va con ${Math.round(deriva / 1000)} s de diferencia (el máximo son 30)`);
    }
    const esperada = firmar(clave, { metodo, ruta, sujeto, permisos: permisosCabecera, hora: horaTexto, cuerpo });
    // Comparación de tiempo constante, y solo si los dos son hex del mismo largo.
    const a = Buffer.from(esperada, "hex");
    const b = Buffer.from(firma, "hex");
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new FalloPuerta("firma_mal", "la firma de la puerta no cuadra");
    // Una firma que ya se aceptó, repetida dentro de la ventana (contrato §4.4, v0.2): es una petición capturada que se reenvía.
    // Se apunta solo lo que se acepta: una firma mala no gasta sitio ni se puede «gastar» desde fuera.
    if (repetidas?.repetida(firma, ahora())) {
        throw new FalloPuerta("firma_repetida", "esa firma ya se aceptó hace menos de un minuto: no se acepta dos veces (§4.4)");
    }
    // `anonimo` también vale: es el sujeto de una ruta pública (contrato §3). Una petición así trae la firma de la puerta y ningún
    // permiso; lo que la proteja tiene que ser suyo (un enlace con token, un `state` de un solo uso…).
    if (sujeto !== "anonimo" && !/^(sesion|dispositivo|agente):[^\s:]+$/.test(sujeto)) {
        throw new FalloPuerta("sujeto_mal", `el sujeto «${sujeto}» no tiene la forma del contrato (§4.4)`, 403);
    }
    repetidas?.apuntar(firma, ahora());
    return { sujeto, permisos: leerPermisos(permisosCabecera) };
}
