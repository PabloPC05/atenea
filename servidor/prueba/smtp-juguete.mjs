// Servidor SMTP de juguete, en memoria y sin TLS, para las pruebas de `smtp.mjs`. Habla el protocolo de verdad
// (saludo 220, EHLO/HELO, AUTH PLAIN/LOGIN/XOAUTH2, MAIL FROM, RCPT TO, DATA con los puntos, RSET, NOOP y QUIT) y no
// sale de 127.0.0.1. STARTTLS solo se anuncia: no hay certificado, así que después del 220 cierra la conexión, que es
// justo lo que hace falta para comprobar que el cliente lo pide y no sigue hablando en claro.
//
//   const juguete = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.test:secreta": true } })
//   … ClienteSmtp({ host: "127.0.0.1", port: juguete.puerto, tls: false, usuario, contrasena }) …
//   juguete.recibidos   // [{ de, para, fuente, autenticado }]
//   juguete.comandos    // lo que ha llegado, en orden y sin credenciales: ["EHLO …", "AUTH PLAIN", …]
//   juguete.caido(true) // deja de aceptar y corta lo abierto (se puede esperar: devuelve una promesa)
//   juguete.rechazar(true)          // 5xx al DATA
//   juguete.rechazarContenido(true) // 5xx después del punto, con el mensaje ya recibido
//   juguete.rechazarDestinatarios(["malo@x"])  // 550 para esos RCPT; también vale una función o { correo: codigo }
//   await juguete.cerrar()
//
// `usuarios` se puede escribir de las dos formas: `{ "usuario:contrasena": true }` o `{ usuario: "contrasena" }`.
// `xoauth2` es `{ usuario: token }`, o un token suelto que vale para cualquier usuario.
import { createServer } from "node:net";

const CRLF_BYTES = Buffer.from("\r\n");
const PUNTO = 0x2e;

/** `{ "usuario:contrasena": true }` o `{ usuario: "contrasena" }` → Map(usuario → contraseña). */
function leerCuentas(usuarios) {
    const cuentas = new Map();
    for (const [clave, valor] of Object.entries(usuarios ?? {})) {
        if (valor === false) continue;
        if (clave.includes(":")) {
            const corte = clave.indexOf(":");
            cuentas.set(clave.slice(0, corte), clave.slice(corte + 1));
        } else if (typeof valor === "string") {
            cuentas.set(clave, valor);
        } else {
            cuentas.set(clave, "");
        }
    }
    return cuentas;
}

/** `{ usuario: token }` o un token suelto (bajo la clave `*`, vale para cualquiera). */
function leerTokens(xoauth2) {
    const tokens = new Map();
    if (typeof xoauth2 === "string" && xoauth2) tokens.set("*", xoauth2);
    else for (const [usuario, token] of Object.entries(xoauth2 ?? {})) if (typeof token === "string") tokens.set(usuario, token);
    return tokens;
}

/** La dirección de un `MAIL FROM:<…>` o `RCPT TO:<…>`: lo que va entre ángulos. */
function entreAngulos(texto) {
    const dentro = /<([^>]*)>/.exec(texto ?? "");
    return (dentro ? dentro[1] : String(texto ?? "").replace(/^(from|to):\s*/i, "")).trim();
}

/**
 * @param {object} opciones
 * @param {number} [opciones.puerto=0]        0 = el que dé el sistema
 * @param {boolean} [opciones.tls=false]      el de juguete no habla TLS; con `true` avisa en vez de fingir
 * @param {object} [opciones.usuarios]        ver `leerCuentas`; si hay cuentas, sin AUTH no se acepta correo
 * @param {object|string} [opciones.xoauth2]  ver `leerTokens`
 * @param {string[]} [opciones.mecanismos]    lo que se anuncia en AUTH (por defecto PLAIN, LOGIN y XOAUTH2)
 * @param {boolean} [opciones.sinAuth=false]  no anunciar AUTH (relé abierto)
 * @param {boolean} [opciones.soloHelo=false] EHLO contesta 502, para probar la caída a HELO
 * @param {number} [opciones.tamanoMaximo]    lo que va en `SIZE`; 0 = no anunciarlo
 * @param {boolean} [opciones.starttls=false] anunciar STARTTLS (y cerrar la conexión tras el 220)
 * @param {boolean} [opciones.rechazar=false] contestar 5xx al DATA desde el principio
 * @param {boolean} [opciones.rechazarContenido=false] contestar 5xx después del punto desde el principio
 * @param {string[]|object|Function} [opciones.rechazarDestinatarios] regla de rechazo de RCPT desde el principio
 * @param {number} [opciones.esperaRcptMs=0]  lo que tarda en contestar a cada `RCPT TO` (un destinatario lento)
 * @param {number} [opciones.esperaFinalMs=0] lo que tarda en contestar al punto final, con el mensaje ya recibido
 * @param {string} [opciones.nombre]          el nombre del saludo
 * @param {(linea: string) => void} [opciones.log]
 */
export async function levantarSmtpJuguete({
    puerto = 0,
    tls = false,
    usuarios = {},
    xoauth2 = {},
    mecanismos = ["PLAIN", "LOGIN", "XOAUTH2"],
    sinAuth = false,
    soloHelo = false,
    tamanoMaximo = 35_882_577,
    starttls = false,
    rechazar: rechazarYa = false,
    rechazarContenido: rechazarContenidoYa = false,
    rechazarDestinatarios: paraRechazar = null,
    esperaRcptMs = 0,
    esperaFinalMs = 0,
    nombre = "smtp.juguete.local",
    log = () => {}
} = {}) {
    if (tls) throw new Error("El SMTP de juguete no habla TLS: pide el cliente con tls: false (y sin STARTTLS)");

    const cuentas = leerCuentas(usuarios);
    const tokens = leerTokens(xoauth2);
    const recibidos = [];
    const comandos = [];
    const sockets = new Set();
    const estado = {
        conexiones: 0,
        caido: false,
        rechazar: Boolean(rechazarYa),
        rechazarContenido: Boolean(rechazarContenidoYa),
        paraRechazar,
        esperaRcptMs: Number(esperaRcptMs) || 0,
        esperaFinalMs: Number(esperaFinalMs) || 0
    };
    /** Un `setTimeout` que se puede esperar sin tener que soltar el bucle de eventos del juguete. */
    const esperar = ms => new Promise(resolver => setTimeout(resolver, ms));

    const servidor = createServer(socket => {
        estado.conexiones += 1;
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        // Un cliente que se va a media transacción no puede tumbar el juguete.
        socket.on("error", () => socket.destroy());

        const sesion = {
            autenticado: null,
            de: null,
            para: [],
            cuerpo: null, // renglones del mensaje que se está recibiendo (ya sin el punto de más)
            pendiente: null, // lo que se espera en el renglón siguiente: una credencial o una respuesta a un reto
            usuarioLogin: null
        };
        let resto = Buffer.alloc(0);

        const responder = texto => socket.write(texto + "\r\n");
        const contestar = (codigo, texto) => responder(`${codigo} ${texto}`);

        const aceptar = usuario => {
            sesion.autenticado = usuario;
            sesion.pendiente = null;
            log(`juguete SMTP: autenticado ${usuario}`);
            contestar(235, "2.7.0 Autenticación correcta");
        };

        const revisarPlain = token => {
            // La credencial PLAIN son tres campos: autorización, usuario y contraseña, separados por \0.
            const [, usuario = "", contrasena = ""] = Buffer.from(token, "base64").toString("utf8").split("\u0000");
            if (cuentas.has(usuario) && cuentas.get(usuario) === contrasena) return aceptar(usuario);
            contestar(535, "5.7.8 Nombre de usuario o contraseña no aceptados");
        };

        const revisarXoauth2 = token => {
            const claro = Buffer.from(token, "base64").toString("utf8");
            const usuario = /user=([^\u0001]*)/.exec(claro)?.[1] ?? "";
            const portador = /auth=Bearer ([^\u0001]*)/.exec(claro)?.[1] ?? "";
            if ((tokens.has(usuario) && tokens.get(usuario) === portador) || (tokens.get("*") ?? null) === portador) return aceptar(usuario);
            // Como Gmail: primero el 334 con el error en JSON y, cuando el cliente manda la línea vacía, el 535.
            sesion.pendiente = "xoauth2-error";
            responder(`334 ${Buffer.from('{"status":"401","schemes":"bearer"}', "utf8").toString("base64")}`);
        };

        const atenderCredencial = texto => {
            const tipo = sesion.pendiente;
            sesion.pendiente = null;
            if (tipo === "plain") return revisarPlain(texto);
            if (tipo === "xoauth2") return revisarXoauth2(texto);
            if (tipo === "xoauth2-error") return contestar(535, "5.7.8 Token inválido o caducado");
            if (tipo === "login-usuario") {
                sesion.usuarioLogin = Buffer.from(texto, "base64").toString("utf8");
                sesion.pendiente = "login-contrasena";
                return responder(`334 ${Buffer.from("Password:", "utf8").toString("base64")}`);
            }
            // login-contrasena (o un renglón que no tocaba: se contesta igual y que el cliente se entere)
            const usuario = sesion.usuarioLogin ?? "";
            const contrasena = Buffer.from(texto, "base64").toString("utf8");
            if (!cuentas.has(usuario) || cuentas.get(usuario) !== contrasena) return contestar(535, "5.7.8 Nombre de usuario o contraseña no aceptados");
            aceptar(usuario);
        };

        const autenticar = parametro => {
            if (sinAuth || mecanismos.length === 0) return contestar(502, "5.5.1 AUTH no soportado");
            if (sesion.autenticado) return contestar(503, "5.5.1 Ya estás autenticado");
            const [clave = "", ...restoToken] = parametro.split(" ");
            const mecanismo = clave.toUpperCase();
            const inicial = restoToken.join(" ");
            if (!mecanismos.includes(mecanismo)) return contestar(504, `5.5.4 Tipo de autenticación no reconocido: ${mecanismo}`);
            if (mecanismo === "PLAIN") {
                if (!inicial) {
                    sesion.pendiente = "plain";
                    return responder("334 ");
                }
                return revisarPlain(inicial);
            }
            if (mecanismo === "LOGIN") {
                sesion.pendiente = "login-usuario";
                return responder(`334 ${Buffer.from("Username:", "utf8").toString("base64")}`);
            }
            // XOAUTH2
            if (!inicial) {
                sesion.pendiente = "xoauth2";
                return responder("334 ");
            }
            revisarXoauth2(inicial);
        };

        const presentarse = () => {
            if (soloHelo) return contestar(502, "5.5.1 Comando no implementado");
            const capacidades = [];
            if (tamanoMaximo > 0) capacidades.push(`SIZE ${tamanoMaximo}`);
            capacidades.push("8BITMIME");
            if (!sinAuth && mecanismos.length) capacidades.push(`AUTH ${mecanismos.join(" ")}`);
            if (starttls) capacidades.push("STARTTLS");
            const renglones = [`250-${nombre}`, ...capacidades.map(capacidad => `250-${capacidad}`), "250 HELP"];
            socket.write(renglones.join("\r\n") + "\r\n");
        };

        const codigoPara = direccion => {
            const regla = estado.paraRechazar;
            if (!regla) return 0;
            if (typeof regla === "function") return Number(regla(direccion)) || 0;
            if (typeof regla === "string") return regla === direccion ? 550 : 0;
            if (Array.isArray(regla)) return regla.includes(direccion) ? 550 : 0;
            return Number(regla[direccion]) || 0;
        };

        const correoDe = parametro => {
            if (cuentas.size > 0 && !sesion.autenticado) return contestar(530, "5.7.0 Se necesita autenticarse primero");
            if (sesion.de) return contestar(503, "5.5.1 Ya hay remitente en esta transacción");
            const tamano = Number(/\bSIZE=(\d+)/i.exec(parametro)?.[1] ?? 0);
            if (tamanoMaximo > 0 && tamano > tamanoMaximo) return contestar(552, "5.3.4 El mensaje pasa del tamaño máximo");
            sesion.de = entreAngulos(parametro);
            sesion.para = [];
            contestar(250, "2.1.0 Vale");
        };

        const destinatario = parametro => {
            if (!sesion.de) return contestar(503, "5.5.1 Primero MAIL FROM");
            const direccion = entreAngulos(parametro);
            const rechazo = codigoPara(direccion);
            if (rechazo) {
                const clase = rechazo < 500 ? "4.2.0" : "5.1.1";
                return contestar(rechazo, `${clase} <${direccion}>: buzón rechazado por el servidor de juguete`);
            }
            sesion.para.push(direccion);
            // Un servidor lento: lo que hace que un envío con varios destinatarios tarde minutos y el latido del motor tenga que
            // sujetarlo (comprobación del PR #2, 2.2). El cliente espera la respuesta; aquí se contesta cuando toca.
            if (estado.esperaRcptMs > 0) {
                esperar(estado.esperaRcptMs).then(() => {
                    if (!socket.destroyed) contestar(250, "2.1.5 Vale");
                });
                return;
            }
            contestar(250, "2.1.5 Vale");
        };

        const terminarDatos = () => {
            const fuente = Buffer.concat(sesion.cuerpo.flatMap(linea => [linea, CRLF_BYTES]));
            const de = sesion.de;
            const para = sesion.para;
            sesion.cuerpo = null;
            sesion.de = null;
            sesion.para = [];
            if (estado.rechazarContenido) return contestar(554, "5.7.1 Contenido rechazado por el servidor de juguete");
            recibidos.push({ de, para, fuente, autenticado: sesion.autenticado });
            log(`juguete SMTP: recibido de ${de} para ${para.join(", ")} (${fuente.length} bytes)`);
            const acuse = `2.0.0 Vale, encolado como juguete-${recibidos.length}`;
            if (estado.esperaFinalMs > 0) {
                // El mensaje **ya está recibido** y el 250 tarda: es el caso del proveedor que tarda en contestar.
                return void esperar(estado.esperaFinalMs).then(() => {
                    if (!socket.destroyed) contestar(250, acuse);
                });
            }
            contestar(250, acuse);
        };

        const recibirDeDatos = linea => {
            if (linea.length === 1 && linea[0] === PUNTO) return terminarDatos();
            // El punto del principio venía duplicado: se quita el de más.
            sesion.cuerpo.push(linea.length > 0 && linea[0] === PUNTO ? linea.subarray(1) : linea);
        };

        const empezarDatos = () => {
            if (!sesion.de) return contestar(503, "5.5.1 Primero MAIL FROM");
            if (sesion.para.length === 0) return contestar(503, "5.5.1 Primero RCPT TO");
            if (estado.rechazar) return contestar(554, "5.7.1 El servidor de juguete no quiere este mensaje");
            sesion.cuerpo = [];
            responder("354 Manda el mensaje y termina con <CRLF>.<CRLF>");
        };

        const reiniciar = () => {
            sesion.de = null;
            sesion.para = [];
            sesion.cuerpo = null;
            sesion.pendiente = null;
            contestar(250, "2.0.0 Vale");
        };

        const empezarTls = () => {
            if (!starttls) return contestar(500, "5.5.1 Comando no reconocido");
            responder("220 2.0.0 Venga, empieza el TLS");
            // No hay certificado que ofrecer: se cierra para que la prueba vea que el cliente pidió STARTTLS y que,
            // cuando el TLS falla, no sigue con el AUTH ni con el correo en claro.
            setImmediate(() => socket.destroy());
        };

        const atender = linea => {
            const texto = linea.toString("utf8");
            if (sesion.pendiente) {
                comandos.push("credencial");
                log("juguete SMTP: <credencial>");
                return atenderCredencial(texto);
            }
            const corte = texto.indexOf(" ");
            const verbo = (corte < 0 ? texto : texto.slice(0, corte)).toUpperCase();
            const parametro = corte < 0 ? "" : texto.slice(corte + 1);
            if (verbo === "AUTH") {
                comandos.push(`AUTH ${parametro.split(" ")[0].toUpperCase()}`);
                log(`juguete SMTP: AUTH ${parametro.split(" ")[0].toUpperCase()}`);
            } else {
                comandos.push(texto);
                log(`juguete SMTP: ${texto}`);
            }
            switch (verbo) {
                case "EHLO":
                    return presentarse();
                case "HELO":
                    return contestar(250, `${nombre} te saluda`);
                case "AUTH":
                    return autenticar(parametro);
                case "MAIL":
                    return correoDe(parametro);
                case "RCPT":
                    return destinatario(parametro);
                case "DATA":
                    return empezarDatos();
                case "RSET":
                    return reiniciar();
                case "NOOP":
                    return contestar(250, "2.0.0 Ok");
                case "QUIT":
                    contestar(221, "2.0.0 Adiós");
                    return socket.end();
                case "STARTTLS":
                    return empezarTls();
                default:
                    return contestar(500, `5.5.1 Comando no reconocido: ${verbo}`);
            }
        };

        socket.write(`220 ${nombre} ESMTP listo\r\n`);
        socket.on("data", trozo => {
            resto = resto.length ? Buffer.concat([resto, trozo]) : trozo;
            for (;;) {
                const fin = resto.indexOf(CRLF_BYTES);
                if (fin < 0) return;
                const linea = resto.subarray(0, fin);
                resto = resto.subarray(fin + 2);
                if (sesion.cuerpo) recibirDeDatos(linea);
                else atender(linea);
                if (socket.destroyed) return;
            }
        });
    });

    await new Promise((resolver, rechazar) => {
        const alError = error => rechazar(new Error(`El SMTP de juguete no ha podido escuchar: ${error.message}`));
        servidor.once("error", alError);
        servidor.listen(puerto, "127.0.0.1", () => {
            servidor.removeListener("error", alError);
            resolver();
        });
    });
    const puertoReal = servidor.address().port;
    servidor.on("error", error => log(`juguete SMTP: el servidor dice: ${error.message}`));

    /**
     * `caido(true)` deja de aceptar conexiones y corta las abiertas; `caido(false)` vuelve a escuchar en el mismo
     * puerto. Devuelve una promesa que resuelve cuando lo ha hecho, para que la prueba no dependa de esperar a ojo.
     */
    const caido = valor => {
        estado.caido = Boolean(valor);
        if (estado.caido) {
            for (const socket of sockets) socket.destroy();
            sockets.clear();
            if (!servidor.listening) return Promise.resolve();
            return new Promise(resolver => servidor.close(() => resolver()));
        }
        if (servidor.listening) return Promise.resolve();
        return new Promise((resolver, rechazar) => {
            const alError = error => rechazar(new Error(`El SMTP de juguete no ha podido volver a escuchar: ${error.message}`));
            servidor.once("error", alError);
            servidor.listen(puertoReal, "127.0.0.1", () => {
                servidor.removeListener("error", alError);
                resolver();
            });
        });
    };

    const rechazar = valor => (estado.rechazar = Boolean(valor));
    /** Cambiar lo que tarda en contestar: `{ rcpt, final }` en milisegundos. */
    const esperarMas = ({ rcpt, final } = {}) => {
        if (rcpt !== undefined) estado.esperaRcptMs = Number(rcpt) || 0;
        if (final !== undefined) estado.esperaFinalMs = Number(final) || 0;
    };
    const rechazarContenido = valor => (estado.rechazarContenido = Boolean(valor));
    const rechazarDestinatarios = regla => (estado.paraRechazar = regla);

    const cerrar = () => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();
        if (!servidor.listening) return Promise.resolve();
        return new Promise(resolver => servidor.close(() => resolver()));
    };

    return {
        puerto: puertoReal,
        recibidos,
        comandos,
        estado,
        cuentas,
        tokens,
        caido,
        rechazar,
        rechazarContenido,
        rechazarDestinatarios,
        esperarMas,
        cerrar
    };
}
