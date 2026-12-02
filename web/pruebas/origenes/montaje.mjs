// El montaje de punta a punta con **dos dominios**, la puerta de verdad y otra web en `/` (contrato v0.7):
//
//   Chromium ─► Caddy (un puerto, dos nombres)
//                 ├─ panel.localhost:<p>  /atenea/*, /api/v1/*, /correo/*, /archivos/* ─► la puerta (la web: cookie y passkeys)
//                 │                       todo lo demás (`/`) ─────────────────────────► «otra web» de juguete
//                 └─ nube.localhost:<p>   todo ───────────────────────────────────────► la puerta (la API: solo claves)
//
//   la puerta ─► Correo (el servidor de verdad, con IMAP/SMTP de juguete y un servicio de tokens de juguete)
//             └► Archivos (el servidor de verdad, de su rama `fase-1-web-origenes`, en otro proceso)
//
// `*.localhost` lo resuelve el propio Chromium a 127.0.0.1 y lo trata como contexto seguro (passkeys y cookies `Secure` sin HTTPS).
// Nada sale de 127.0.0.1 (contrato §11). Todo lo que se lanza se para por su PID y todo lo temporal se borra al cerrar.
//
// Hace falta, por variables de entorno (la prueba se salta si no están):
//   ATENEA_PUERTA_DIR     el repo `atenea` (rama con la v0.7) con `npm ci && npm run build` hechos
//   ATENEA_ARCHIVOS_DIR   el repo `atenea-archivos` (rama `fase-1-web-origenes`) con la web construida (`web/dist`)
//   ATENEA_CADDY          el binario de Caddy (por defecto, `caddy` del PATH)

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as servidorTcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { levantarAplicacion } from "../e2e/juguete/aplicacion.mjs";

/** Un puerto libre, pedido al sistema (hay otros agentes a la vez en la máquina). */
export function puertoLibre() {
    return new Promise((listo, fallo) => {
        const s = servidorTcp();
        s.once("error", fallo);
        s.listen(0, "127.0.0.1", () => {
            const { port } = s.address();
            s.close(() => listo(port));
        });
    });
}

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

/** Espera hasta que `url` conteste (con lo que sea), o falla. */
async function esperarA(url, { cabeceras = {}, limiteMs = 20_000 } = {}) {
    const hasta = Date.now() + limiteMs;
    let ultimo = "";
    while (Date.now() < hasta) {
        try {
            await fetch(url, { headers: cabeceras, redirect: "manual" });
            return;
        } catch (e) {
            ultimo = e.message;
            await esperar(100);
        }
    }
    throw new Error(`no contesta ${url}: ${ultimo}`);
}

/** Lanza un proceso y apunta su salida (para leer el código del primer arranque y para el diagnóstico si algo falla). */
function lanzar(orden, argumentos, { env = {}, cwd } = {}) {
    const salida = { texto: "" };
    const hijo = spawn(orden, argumentos, { env: { ...process.env, ...env }, cwd, stdio: ["ignore", "pipe", "pipe"] });
    hijo.stdout.on("data", (d) => { salida.texto += d; });
    hijo.stderr.on("data", (d) => { salida.texto += d; });
    return { hijo, salida };
}

/** Para un proceso nuestro (por su PID, nunca por nombre) y espera a que acabe. */
function parar({ hijo }) {
    return new Promise((listo) => {
        if (hijo.exitCode !== null || hijo.signalCode !== null) return listo();
        hijo.once("exit", () => listo());
        hijo.kill("SIGTERM");
        setTimeout(() => hijo.kill("SIGKILL"), 4000).unref();
    });
}

/** Lo que hace falta para montar esto, o `null` si está todo; si no, lo que falta (para saltar la prueba diciéndolo). */
export function queFalta(entorno = process.env) {
    const faltas = [];
    const puerta = entorno.ATENEA_PUERTA_DIR;
    if (!puerta || !existsSync(join(puerta, "puerta", "dist", "main.js"))) faltas.push("ATENEA_PUERTA_DIR (con la puerta construida: puerta/dist/main.js)");
    const archivos = entorno.ATENEA_ARCHIVOS_DIR;
    if (!archivos || !existsSync(join(archivos, "servidor", "src", "principal.mjs")) || !existsSync(join(archivos, "web", "dist", "index.html"))) {
        faltas.push("ATENEA_ARCHIVOS_DIR (con la web construida: web/dist)");
    }
    if (!existsSync(join(process.cwd(), "dist", "index.html"))) faltas.push("la web de Correo construida (npm run build)");
    return faltas.length === 0 ? null : faltas.join("; ");
}

/**
 * Monta todo. `rutaPuerta` es dónde vive la página de la puerta en el dominio de la web (`/atenea/`, o `/` para el caso de siempre:
 * entonces la otra web no existe y todo va a la puerta). Devuelve las direcciones y `cerrar()`.
 */
export async function montar({ rutaPuerta = "/atenea/" } = {}) {
    const entorno = process.env;
    const raiz = mkdtempSync(join(tmpdir(), "atenea-origenes-"));
    const procesos = [];
    const servidores = [];
    const ordenado = [];

    const cerrar = async () => {
        for (const p of procesos.reverse()) await parar(p);
        for (const s of servidores) await new Promise((listo) => { s.close(() => listo()); s.closeAllConnections?.(); });
        for (const alCerrar of ordenado) {
            try {
                await alCerrar();
            } catch {
                /* ya estaba */
            }
        }
        rmSync(raiz, { recursive: true, force: true });
    };

    try {
        const [pCaddy, pPuerta, pCorreo, pArchivos, pOtra, pToken] = await Promise.all([1, 2, 3, 4, 5, 6].map(() => puertoLibre()));
        const web = `http://panel.localhost:${pCaddy}`;
        const api = `http://nube.localhost:${pCaddy}`;
        const soloUnOrigen = rutaPuerta === "/";

        // Las claves compartidas puerta↔app (al menos 16 bytes), cada una en su archivo.
        const claves = join(raiz, "claves");
        mkdirSync(claves, { mode: 0o700 });
        const claveCorreo = "clave-de-correo-para-el-montaje-0123456789abcdef";
        const claveArchivos = "clave-de-archivos-para-el-montaje-0123456789abcdef";
        writeFileSync(join(claves, "correo.clave"), claveCorreo, { mode: 0o600 });
        writeFileSync(join(claves, "archivos.clave"), claveArchivos, { mode: 0o600 });

        // El servicio de tokens de juguete del proveedor de OAuth: acepta un código y da un refresco.
        const token = createServer((req, res) => {
            req.resume();
            req.on("end", () => {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ access_token: "token-de-juguete", refresh_token: "refresco-de-juguete", expires_in: 3600 }));
            });
        });
        await new Promise((listo) => token.listen(pToken, "127.0.0.1", listo));
        servidores.push(token);

        // Correo, el de verdad (en este proceso), con su cliente OAuth de juguete y la dirección de la web como pública: ahí vuelve el OAuth.
        const correo = await levantarAplicacion({
            clave: claveCorreo,
            publica: web,
            clientes: { google: { cliente: "cliente-de-juguete" } },
            urls: { google: `http://127.0.0.1:${pToken}/token` }
        });
        ordenado.push(() => correo.cerrar());

        // Archivos, el de verdad (otro proceso), con una carpeta de documentos propia.
        const datosArchivos = join(raiz, "archivos");
        mkdirSync(join(datosArchivos, "documentos"), { recursive: true });
        writeFileSync(join(datosArchivos, "documentos", "nota.txt"), "una nota de juguete\n");
        const archivos = lanzar("node", ["servidor/src/principal.mjs"], {
            cwd: entorno.ATENEA_ARCHIVOS_DIR,
            env: {
                ATENEA_ARCHIVOS_RAIZ: join(datosArchivos, "documentos"),
                ATENEA_ARCHIVOS_INDICE: join(datosArchivos, "indice.sqlite"),
                ATENEA_ARCHIVOS_PUERTO: String(pArchivos),
                ATENEA_ARCHIVOS_URL_PUBLICA: api,
                ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO: join(claves, "archivos.clave"),
                ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS: "0"
            }
        });
        procesos.push(archivos);

        // La otra web del dominio, en `/`.
        const otra = createServer((req, res) => {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end("<!doctype html><title>La otra web</title><h1>La otra web del dominio</h1><p>Esta no es de Atenea.</p>");
        });
        await new Promise((listo) => otra.listen(pOtra, "127.0.0.1", listo));
        servidores.push(otra);

        // La puerta, la de verdad.
        const datosPuerta = join(raiz, "puerta");
        mkdirSync(datosPuerta);
        const configuracion = join(raiz, "puerta.json");
        writeFileSync(configuracion, JSON.stringify({
            escucha: "127.0.0.1",
            puerto: pPuerta,
            datos: datosPuerta,
            origen: web,
            origenApi: api,
            rutaPuerta,
            apps: [
                {
                    nombre: "correo",
                    url: `http://127.0.0.1:${correo.puerto}`,
                    claveArchivo: join(claves, "correo.clave"),
                    rutasPublicas: [{ ruta: "/api/v1/correo/oauth/volver", origen: "web" }]
                },
                {
                    nombre: "archivos",
                    url: `http://127.0.0.1:${pArchivos}`,
                    claveArchivo: join(claves, "archivos.clave"),
                    rutasPublicas: [{ ruta: "/api/v1/archivos/compartido/*", metodos: ["GET", "HEAD", "PUT"] }, "/archivos/compartido/*"]
                }
            ]
        }));
        const puerta = lanzar("node", [join(entorno.ATENEA_PUERTA_DIR, "puerta", "dist", "main.js")], { env: { ATENEA_CONFIG: configuracion } });
        procesos.push(puerta);

        // Caddy: un puerto, dos nombres. En el de la web, a la puerta solo lo que es de Atenea; lo demás, a la otra web.
        const caddyfile = join(raiz, "Caddyfile");
        const aLaPuerta = `reverse_proxy 127.0.0.1:${pPuerta}`;
        writeFileSync(caddyfile, [
            "{",
            "\tauto_https off",
            "\tadmin off",
            "\tskip_install_trust",
            "}",
            `http://panel.localhost:${pCaddy} {`,
            "\tbind 127.0.0.1",
            ...(soloUnOrigen
                ? [`\t${aLaPuerta}`]
                : [
                    `\t@atenea path ${rutaPuerta.replace(/\/$/, "")} ${rutaPuerta.replace(/\/$/, "")}/* /api/v1/* /correo /correo/* /archivos /archivos/*`,
                    `\thandle @atenea {\n\t\t${aLaPuerta}\n\t}`,
                    `\thandle {\n\t\treverse_proxy 127.0.0.1:${pOtra}\n\t}`
                ]),
            "}",
            `http://nube.localhost:${pCaddy} {`,
            "\tbind 127.0.0.1",
            `\t${aLaPuerta}`,
            "}",
            ""
        ].join("\n"));
        const caddy = lanzar(entorno.ATENEA_CADDY || "caddy", ["run", "--config", caddyfile, "--adapter", "caddyfile"], {
            env: { XDG_DATA_HOME: join(raiz, "caddy-datos"), XDG_CONFIG_HOME: join(raiz, "caddy-config") }
        });
        procesos.push(caddy);

        try {
            await esperarA(`http://127.0.0.1:${pPuerta}/salud`);
            await esperarA(`http://127.0.0.1:${pCaddy}/salud`, { cabeceras: { Host: `nube.localhost:${pCaddy}` } });
            await esperarA(`http://127.0.0.1:${pArchivos}/salud`);
        } catch (e) {
            throw new Error(`${e.message}\n--- puerta ---\n${puerta.salida.texto}\n--- caddy ---\n${caddy.salida.texto}\n--- archivos ---\n${archivos.salida.texto}`);
        }

        /** El código del primer arranque, que la puerta dice una sola vez en su salida. */
        const codigoDeArranque = () => /\b([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})\b/.exec(puerta.salida.texto)?.[1] ?? null;

        return {
            web,
            api,
            rutaPuerta,
            puertoCaddy: pCaddy,
            correo,
            codigoDeArranque,
            salida: () => ({ puerta: puerta.salida.texto, caddy: caddy.salida.texto, archivos: archivos.salida.texto }),
            cerrar
        };
    } catch (e) {
        await cerrar();
        throw e;
    }
}
