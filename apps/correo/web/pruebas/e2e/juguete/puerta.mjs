// La puerta de juguete: hace lo mismo que la de verdad con lo que le importa a la web (contrato §3 y §4.4), sin passkeys ni
// cookies de verdad.
//
//   · la sesión la pone ella: sujeto `sesion:pruebas` y los tres permisos (o 401, si la prueba lo pide);
//   · quita el prefijo **igual** a la web que a la API: `/correo/x` y `/api/v1/correo/x` le llegan a la app como `/x`, y le dice
//     por dónde se entró en `X-Atenea-Ruta-Original`;
//   · firma cada petición con la clave compartida, como la puerta;
//   · y sirve la página de entrar en `/` (a la que lleva un 401) y un par de rutas para manejarla desde las pruebas.
//
// Nada real: 127.0.0.1 y una clave de juguete.

import { createServer } from "node:http";
import { request as httpRequest } from "node:http";

import { firmar } from "../../../../servidor/puerta.mjs";
import { CLAVE_PUERTA } from "./aplicacion.mjs";

const PAGINA_DE_ENTRAR = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Entrar · Atenea</title></head>
<body><main><h1>Entrar en Atenea</h1><p>Esta es la página de entrar de la puerta (de juguete).</p></main></body></html>`;

const JSON_401 = JSON.stringify({ error: { codigo: "sin_sesion", mensaje: "la puerta de juguete no da sesión ahora mismo" } });

/** Un reloj que no repite la hora de la firma (una firma repetida no vale, contrato §4.4). */
let ultimaHora = 0;
const horaDeFirma = () => {
    ultimaHora = Math.max(Date.now(), ultimaHora + 1);
    return ultimaHora;
};

/**
 * Arranca la puerta de juguete delante de la app. Devuelve `{ url, cerrar }`.
 */
export async function levantarPuerta({ puerto = 8799, appPuerto } = {}) {
    let sinSesion = false;
    /** Todo lo que ha pedido el navegador (para comprobar que un correo no avisa a nadie al abrirlo). */
    const peticiones = [];
    /** Un pixel de 1x1 transparente, por si alguien lo pide. */
    const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

    const servidor = createServer((req, res) => {
        const url = new URL(req.url, `http://127.0.0.1:${puerto}`);
        const ruta = url.pathname;
        peticiones.push({ ruta, metodo: req.method });

        // Las rutas de mando de las pruebas.
        if (ruta === "/pruebas/sin-sesion") {
            sinSesion = true;
            res.writeHead(204).end();
            return;
        }
        if (ruta === "/pruebas/con-sesion") {
            sinSesion = false;
            res.writeHead(204).end();
            return;
        }
        if (ruta === "/salud") {
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true }));
            return;
        }
        // Lo que pide el navegador (las pruebas miran aquí que abrir un correo no avise a nadie) y el pixel de un rastreador.
        if (ruta === "/pruebas/peticiones") {
            if (req.method === "DELETE") {
                peticiones.length = 0;
                res.writeHead(204).end();
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(peticiones));
            return;
        }
        if (ruta === "/rastreador.gif") {
            res.writeHead(200, { "Content-Type": "image/gif", "Cache-Control": "no-store" }).end(PIXEL);
            return;
        }

        if (ruta === "/" || ruta === "") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(PAGINA_DE_ENTRAR);
            return;
        }

        const esApi = ruta === "/api/v1/correo" || ruta.startsWith("/api/v1/correo/");
        const esWeb = ruta === "/correo" || ruta.startsWith("/correo/");
        if (!esApi && !esWeb) {
            res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { codigo: "no_esta", mensaje: "esa ruta no es de esta app" } }));
            return;
        }

        // La sesión: si la prueba ha dicho que no, 401 con el error del contrato (§5).
        if (sinSesion) {
            res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" }).end(JSON_401);
            return;
        }

        const prefijo = esApi ? "/api/v1/correo" : "/correo";
        const rutaApp = ruta.slice(prefijo.length) || "/";
        const rutaConConsulta = `${rutaApp}${url.search}`;

        const trozos = [];
        req.on("data", (t) => trozos.push(t));
        req.on("end", () => {
            const cuerpo = Buffer.concat(trozos);
            const sujeto = "sesion:pruebas";
            const permisos = "leer,enviar,gestionar";
            const hora = horaDeFirma();
            const firma = firmar(CLAVE_PUERTA, {
                metodo: req.method,
                ruta: rutaConConsulta,
                sujeto,
                permisos,
                hora,
                cuerpo
            });

            const peticion = httpRequest(
                {
                    host: "127.0.0.1",
                    port: appPuerto,
                    method: req.method,
                    path: rutaConConsulta,
                    headers: {
                        "X-Atenea-Sujeto": sujeto,
                        "X-Atenea-Permisos": permisos,
                        "X-Atenea-Hora": String(hora),
                        "X-Atenea-Firma": firma,
                        "X-Atenea-Ruta-Original": `${ruta}${url.search}`,
                        "content-type": req.headers["content-type"] ?? "application/json",
                        "content-length": String(cuerpo.length),
                        accept: req.headers.accept ?? "*/*",
                        ...(req.headers["idempotency-key"] ? { "idempotency-key": req.headers["idempotency-key"] } : {}),
                        ...(req.headers["last-event-id"] ? { "last-event-id": req.headers["last-event-id"] } : {})
                    }
                },
                (respuesta) => {
                    const cabeceras = { ...respuesta.headers };
                    delete cabeceras["transfer-encoding"];
                    delete cabeceras.connection;
                    res.writeHead(respuesta.statusCode ?? 502, cabeceras);
                    respuesta.pipe(res);
                }
            );
            peticion.on("error", (e) => {
                if (res.headersSent) {
                    res.end();
                    return;
                }
                res.writeHead(502, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { codigo: "app_no_disponible", mensaje: e.message } }));
            });
            if (cuerpo.length > 0) peticion.write(cuerpo);
            peticion.end();
        });
    });

    await new Promise((listo, fallo) => {
        servidor.once("error", fallo);
        servidor.listen(puerto, "127.0.0.1", listo);
    });

    return {
        url: `http://127.0.0.1:${puerto}`,
        cerrar: () => servidor.close()
    };
}
