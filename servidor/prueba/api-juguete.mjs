// El juguete de la API: levanta `crearApi` en 127.0.0.1 con un puerto del sistema y firma las peticiones como lo haría la puerta
// (contrato §4.4). Es lo que usan las pruebas que hablan «por la API»: la firma, los permisos, la idempotencia y las rutas.
//
// Nada real: 127.0.0.1 y una clave de juguete.

import { crearApi } from "../api.mjs";
import { firmar } from "../puerta.mjs";

/** La clave compartida con la puerta de juguete. */
export const CLAVE_PUERTA = "clave-de-la-puerta-de-juguete-0123456789abcdef";
/** Una clave que no es la de la puerta. */
export const CLAVE_MALA = "otra-clave-que-no-es-la-de-la-puerta-0123456789";

const esperar = ms => new Promise(r => setTimeout(r, ms));

/**
 * Levanta la API de juguete. `pedir(metodo, ruta, opciones)` firma la petición y devuelve `{ estado, json, texto }`:
 *
 *   `cuerpo` (objeto), `sujeto`, `permisos` (lista), `clave` (la de la firma), `hora`, `firma` (para pasar una mala a propósito),
 *   `cabeceras` (de más), `idempotencia` (la `Idempotency-Key`) y `seguir: false` (no seguir una redirección: `ubicacion` es su `Location`). `respuestaDeEnvio` es la del motor, para los reintentos que
 *   devuelven el envío que ya existía.
 */
export async function levantarApiDeJuguete({
    llamar, cuentas = null, eventos = null, salud = null, idempotencia = null, guardarIdempotencia = null,
    reservarIdempotencia = null, liberarIdempotencia = null, web = null, respuestaDeEnvio = null,
    maxEventos = 8, trabajoMs = 110_000
} = {}) {
    const api = crearApi({
        host: "127.0.0.1", puerto: 0, llamar, cuentas, eventos, salud, idempotencia, guardarIdempotencia,
        reservarIdempotencia, liberarIdempotencia, web, respuestaDeEnvio,
        clave: () => CLAVE_PUERTA, log: () => {}, maxEventos, trabajoMs
    });
    api.arrancar();
    for (let i = 0; i < 100 && !api.direccion(); i += 1) await esperar(10);
    const { port: puerto } = api.direccion();

    // La hora de las firmas: como la de la puerta, pero sin repetirse. Dos peticiones idénticas en el mismo milisegundo daban la
    // misma firma, y una app que cumple el §4.4 rechaza la segunda (es una firma repetida). La puerta de verdad tampoco firma dos
    // veces igual: esto es lo que hace el reloj cuando se le piden dos cosas a la vez.
    let ultimaHora = 0;
    const siguienteHora = () => {
        ultimaHora = Math.max(Date.now(), ultimaHora + 1);
        return ultimaHora;
    };

    async function pedir(metodo, ruta, {
        cuerpo = null, sujeto = "agente:pruebas", permisos = ["leer"], clave = CLAVE_PUERTA, hora = null,
        firma = null, cabeceras = {}, idempotencia: claveIdem = null, seguir = true
    } = {}) {
        const crudo = cuerpo === null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(cuerpo));
        const lista = Array.isArray(permisos) ? permisos.join(",") : String(permisos);
        const laHora = hora === null ? siguienteHora() : hora;
        const cabecerasConFirma = {
            ...cabeceras,
            "X-Atenea-Sujeto": sujeto,
            "X-Atenea-Permisos": lista,
            "X-Atenea-Hora": String(laHora),
            "X-Atenea-Firma": firma ?? firmar(clave, { metodo, ruta, sujeto, permisos: lista, hora: laHora, cuerpo: crudo })
        };
        if (crudo.length) cabecerasConFirma["Content-Type"] = "application/json";
        if (claveIdem) cabecerasConFirma["Idempotency-Key"] = claveIdem;
        const r = await fetch(`http://127.0.0.1:${puerto}${ruta}`, {
            method: metodo, headers: cabecerasConFirma, redirect: seguir ? "follow" : "manual", ...(crudo.length ? { body: crudo } : {})
        });
        const texto = await r.text();
        let json = null;
        try {
            json = JSON.parse(texto);
        } catch {
            /* no era JSON (un flujo de eventos, por ejemplo) */
        }
        return { estado: r.status, json, texto, ubicacion: r.headers.get("location") };
    }

    return { api, puerto, pedir, cerrar: () => api.cerrar() };
}
