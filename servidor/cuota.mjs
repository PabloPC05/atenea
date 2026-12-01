// La cuota de la API de Gmail: el cupo de peticiones por cuenta y la espera cuando Google dice que no.
//
// La cuota de Gmail es **por usuario y por minuto** (15.000 unidades, y 250 por segundo), y la comparten todos los clientes que usan
// el mismo cliente OAuth y la misma cuenta: la web del correo, el avisador y la CLI `correo` de los agentes. Por eso este servicio
// no puede ir a su aire: si se come la cuota, deja sin Gmail a lo de siempre, y el síntoma aparece allí, no aquí (pasó en el primer
// arranque del prototipo con cuentas de verdad: 155 rechazos en 5 minutos, «Quota exceeded for quota metric Total Query Cost and
// limit Units per minute per user»).
//
// - **`costeDeGmail`**: lo que cuesta cada petición, según la tabla de cuotas de la API de Gmail. Lo que no está en la tabla se
//   cuenta como 5 (una lectura): mejor pasarse de prudente que quedarse corto.
// - **`crearCupo`**: un cubo por cuenta, con ventana deslizante. `gastar(unidades)` espera lo que haga falta y solo entonces deja
//   hacer la petición. El tope por defecto es 1.500 unidades por minuto: una décima parte de lo que da Google, para que la web del correo, el
//   avisador y los agentes sigan teniendo su parte.
// - **`esperaCreciente`**: para cuando aun así Google contesta 403 de cuota o 429. Crece de forma exponencial con azar (entre el
//   75% y el 125% del tope), así dos cuentas no vuelven a pedir a la vez, y tiene un máximo para no quedarse dormido para siempre.
//
// Sin dependencias.

/** El tope de Google, para que se vea de dónde sale el de aquí (no se usa para nada más). */
export const CUOTA_DE_GOOGLE = { porMinutoYUsuario: 15_000, porSegundoYUsuario: 250 };
/** Lo que se gasta por defecto: una décima parte del tope de Google. */
export const CUPO_POR_DEFECTO = { unidadesPorVentana: 1_500, ventanaMs: 60_000, unidadesPorSegundo: 25 };

/** Los motivos con los que Google dice «cuota» o «vas demasiado rápido». */
const RAZONES_DE_CUOTA = /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded/i;

/**
 * Las unidades que cuesta una petición, por método y ruta (la tabla de cuotas de la API de Gmail). `ruta` es la de después de
 * `/users/me`, con o sin barra de consulta.
 */
export function costeDeGmail(metodo, ruta) {
    const m = String(metodo ?? "GET").toUpperCase();
    const r = String(ruta ?? "").replace(/\?.*$/, "").replace(/\/+$/, "");
    if (r === "/profile") return 1;
    if (r === "/labels") return m === "GET" ? 1 : 5;
    if (/^\/labels\/[^/]+$/.test(r)) return 5;
    if (r === "/messages") return m === "GET" ? 5 : 25; // list 5 · insert 25
    if (r === "/messages/send") return 100;
    if (r === "/messages/batchModify") return 50;
    if (/^\/messages\/[^/]+\/modify$/.test(r)) return 5;
    if (/^\/messages\/[^/]+\/(trash|untrash)$/.test(r)) return 5;
    if (/^\/messages\/[^/]+\/attachments\/[^/]+$/.test(r)) return 5;
    if (/^\/messages\/[^/]+$/.test(r)) return m === "DELETE" ? 10 : 5; // get (metadata, full, raw) 5
    if (r === "/history") return 2;
    if (r === "/drafts") return m === "GET" ? 5 : 10;
    if (r === "/drafts/send") return 100;
    if (/^\/drafts\/[^/]+$/.test(r)) return m === "PUT" ? 15 : m === "DELETE" ? 10 : 5;
    if (r === "/watch") return 100;
    if (r === "/stop") return 5;
    return 5;
}

/**
 * Un cubo de unidades para una cuenta. `gastar(unidades)` no vuelve hasta que la petición cabe en la ventana y en el segundo;
 * `ahora` y `dormir` se cambian en las pruebas para no esperar de verdad.
 */
export function crearCupo({
    unidadesPorVentana = CUPO_POR_DEFECTO.unidadesPorVentana,
    ventanaMs = CUPO_POR_DEFECTO.ventanaMs,
    unidadesPorSegundo = CUPO_POR_DEFECTO.unidadesPorSegundo,
    ahora = () => Date.now(),
    dormir = ms => new Promise(r => setTimeout(r, ms))
} = {}) {
    if (!(unidadesPorVentana > 0)) throw new Error("crearCupo: el cupo por ventana tiene que ser mayor que cero");
    if (!(ventanaMs > 0)) throw new Error("crearCupo: la ventana tiene que ser mayor que cero");
    /** Lo gastado, de lo más viejo a lo más nuevo (el tiempo no baja: se apunta al conceder). */
    const historia = [];

    /** Lo gastado en los últimos `ms`. */
    function gastadoEn(ms) {
        const desde = ahora() - ms;
        let total = 0;
        for (let i = historia.length - 1; i >= 0 && historia[i].t > desde; i--) total += historia[i].unidades;
        return total;
    }

    /** Tira lo que ya no cuenta para la ventana. */
    function limpiar() {
        const limite = ahora() - ventanaMs;
        while (historia.length && historia[0].t <= limite) historia.shift();
    }

    /** Cuánto hay que esperar para gastar `unidades` sin pasarse (0 si cabe ya). */
    function esperaPara(unidades) {
        limpiar();
        const t = ahora();
        const enVentana = gastadoEn(ventanaMs);
        if (enVentana + unidades > unidadesPorVentana) {
            // Se deja caducar lo más viejo: se va sumando de viejo a nuevo hasta que la petición quepa.
            let fuera = 0;
            for (const x of historia) {
                fuera += x.unidades;
                if (enVentana - fuera + unidades <= unidadesPorVentana) return Math.max(1, x.t + ventanaMs - t);
            }
            return ventanaMs;
        }
        const enElSegundo = gastadoEn(1000);
        if (enElSegundo + unidades > unidadesPorSegundo) {
            let fuera = 0;
            for (const x of historia) {
                fuera += x.unidades;
                if (enElSegundo - fuera + unidades <= unidadesPorSegundo) return Math.max(1, x.t + 1000 - t);
            }
            return 1000;
        }
        return 0;
    }

    /** Espera lo que haga falta y apunta el gasto. Una petición que cuesta más que el cupo entero gasta el cupo entero. */
    async function gastar(unidades = 1) {
        const u = Math.min(Math.max(1, Number(unidades) || 1), unidadesPorVentana);
        for (;;) {
            const espera = esperaPara(u);
            if (!espera) {
                historia.push({ t: ahora(), unidades: u });
                return;
            }
            await dormir(Math.min(espera, ventanaMs));
        }
    }

    return {
        gastar,
        /** Lo gastado en la ventana (para las pruebas y para `/salud`). */
        gastado: () => gastadoEn(ventanaMs),
        ajustes: { unidadesPorVentana, ventanaMs, unidadesPorSegundo }
    };
}

/**
 * Lo que se espera antes de reintentar por cuota: exponencial con azar (entre el 75% y el 125%), con un mínimo y un máximo. Con
 * `azar()` inyectable, las pruebas lo dejan clavado.
 */
export function esperaCreciente({ intento = 0, baseMs = 30_000, maxMs = 15 * 60_000, minimoMs = 1_000, azar = Math.random } = {}) {
    const tope = Math.min(maxMs, baseMs * 2 ** Math.min(Math.max(0, intento), 20));
    // El azar se aplica antes del tope: con el tope después, la espera se pasaba del máximo un 25%.
    return Math.max(minimoMs, Math.min(maxMs, Math.round(tope * (0.75 + 0.5 * azar()))));
}

/** El `Retry-After` de una respuesta (segundos o fecha HTTP), en milisegundos, o `null` si no lo trae. */
export function esperaDeCabecera(valor, { maxMs = 15 * 60_000 } = {}) {
    const v = String(valor ?? "").trim();
    if (!v) return null;
    if (/^\d+$/.test(v)) return Math.min(maxMs, Number(v) * 1000);
    const t = Date.parse(v);
    if (!Number.isFinite(t)) return null;
    return Math.min(maxMs, Math.max(0, t - Date.now()));
}

export { RAZONES_DE_CUOTA };
