// Cliente SMTP sin dependencias para el servidor de correo de Atenea: TLS implícito (465) o STARTTLS (587), AUTH PLAIN/LOGIN/XOAUTH2,
// EHLO con caída a HELO, DATA con los puntos duplicados y errores clasificados para la cola de envío.
//
//   const correo = new ClienteSmtp({ host: "smtp.gmail.com", port: 465, usuario, contrasena })
//   await correo.enviar({ de, para, fuente })   // fuente: el mensaje ya montado, Buffer o texto
//   await correo.cerrar()
//
// Lo que importa al integrarlo:
//
// - Una conexión por cliente, reutilizada entre envíos; `enviar()` se pone en cola para no mezclar transacciones.
//   Si la conexión se ha caído (o el servidor la ha cortado), el envío siguiente la reabre solo.
// - `error.temporal` dice si la cola debe reintentar: true en 4xx, en timeouts y en fallos de red; false en 5xx.
//   `error.autenticacion` marca los fallos de AUTH, y `error.codigo`/`error.respuesta` llevan lo que dijo el servidor.
// - Un destinatario rechazado no tumba el envío: sale en `rechazados` y el mensaje va al resto. Si no queda ninguno,
//   `enviar` lanza el error con `error.rechazados`.
// - `enviar` devuelve `{ aceptados: ["…"], rechazados: [{ correo, codigo, motivo, temporal }], respuesta }`, donde
//   `respuesta` es el texto del 250 final (el id que da el servidor), útil para el registro.
// - El `log` nunca ve las credenciales: los renglones del AUTH salen como «[credenciales]».
// - Puertos de siempre: 465 con `tls: true` (Gmail, iCloud, Fastmail) y 587 con `tls: false` + STARTTLS (Outlook, la
//   Microsoft 365). Si el servidor no anuncia STARTTLS, con `tls: false` se sigue en claro; para producción se puede poner
//   `exigirTls: true` y entonces el cliente no manda nada si el canal no ha quedado cifrado.
import { hostname } from "node:os";
import { connect as conectarTcp } from "node:net";
import { connect as conectarTls } from "node:tls";

const CRLF = "\r\n";
const CRLF_BYTES = Buffer.from(CRLF);
const PUNTO = Buffer.from(".");
const FIN_DATOS = Buffer.from(".\r\n");
/** Una respuesta SMTP no llega ni de lejos a esto: si pasa, el servidor está roto y mejor cortar que crecer sin freno. */
const MAX_LINEA = 64 * 1024;
const NADA = () => {};

/**
 * El error tal y como lo mira la cola: `temporal` decide si se reintenta, `autenticacion` marca los fallos de AUTH,
 * `codigo`/`respuesta` llevan lo que dijo el servidor y `red` dice que la conexión ya no sirve.
 */
function fallo(mensaje, { codigo = null, respuesta = "", temporal = true, autenticacion = false, red = false, code = null } = {}) {
    const error = new Error(respuesta ? `${mensaje} (${respuesta})` : mensaje);
    // El `code` de la red (ECONNREFUSED, EAI_AGAIN…): dice si el proveedor llegó a ver el mensaje.
    error.code = code;
    error.codigo = codigo;
    error.respuesta = respuesta;
    error.temporal = temporal;
    error.autenticacion = autenticacion;
    error.red = red;
    return error;
}

/** El sobre SMTP lleva solo la dirección: «Ana <ana@ejemplo.test>» → «ana@ejemplo.test», sin ángulos ni espacios. */
function direccionSobre(valor) {
    const texto = typeof valor === "string" ? valor : typeof valor?.correo === "string" ? valor.correo : "";
    if (!texto.trim()) throw fallo("Falta la dirección de correo del sobre SMTP", { temporal: false });
    // Aquí se inyecta lo que llega en el comando: un salto de línea o un byte de control no pasan ni dentro de los ángulos.
    if (/[\u0000-\u001f\u007f]/.test(texto)) {
        throw fallo(`Dirección de correo no válida en el sobre SMTP: «${texto.replace(/[\u0000-\u001f\u007f]/g, "?")}»`, { temporal: false });
    }
    const dentro = /<([^<>]*)>/.exec(texto);
    const direccion = (dentro ? dentro[1] : texto).trim();
    if (!direccion) throw fallo("Falta la dirección de correo del sobre SMTP", { temporal: false });
    if (!/^[^\s,;:<>"\\]+@[^\s,;:<>"\\]+$/.test(direccion)) {
        throw fallo(`Dirección de correo no válida en el sobre SMTP: «${texto}»`, { temporal: false });
    }
    return direccion;
}

/** Parte el mensaje en líneas, venga con CRLF, con LF sueltos o con CR sueltos, y las devuelve sin el salto. */
function partirLineas(datos) {
    const lineas = [];
    let inicio = 0;
    for (let i = 0; i < datos.length; i++) {
        const byte = datos[i];
        if (byte !== 0x0a && byte !== 0x0d) continue;
        lineas.push(datos.subarray(inicio, i));
        if (byte === 0x0d && datos[i + 1] === 0x0a) i += 1;
        inicio = i + 1;
    }
    lineas.push(datos.subarray(inicio));
    // Si el mensaje acaba en salto de línea, el último trozo es vacío y no es una línea de más.
    if (lineas.at(-1).length === 0) lineas.pop();
    return lineas;
}

/** Un punto al principio de un renglón se duplica para que el servidor no lo confunda con el final del mensaje. */
function duplicarPuntos(crudo) {
    const trozos = [];
    let inicio = 0;
    for (;;) {
        if (crudo[inicio] === 0x2e) trozos.push(PUNTO);
        const fin = crudo.indexOf(CRLF, inicio);
        if (fin < 0) {
            trozos.push(crudo.subarray(inicio));
            break;
        }
        trozos.push(crudo.subarray(inicio, fin + 2));
        inicio = fin + 2;
        if (inicio >= crudo.length) break;
    }
    return Buffer.concat(trozos);
}

/**
 * Deja el mensaje listo para el cable: líneas con CRLF, sin más cambios. `tamano` es lo que cuenta para el `SIZE`
 * (sin los puntos de más, como manda el RFC 1870), `ochoBits` si lleva bytes que no son ASCII y `datos` lo que se manda.
 */
function prepararMensaje(fuente) {
    const crudo = Buffer.concat(partirLineas(Buffer.isBuffer(fuente) ? fuente : Buffer.from(String(fuente ?? ""), "utf8")).flatMap(l => [l, CRLF_BYTES]));
    return { crudo, tamano: crudo.length, ochoBits: crudo.some(byte => byte > 127), datos: duplicarPuntos(crudo) };
}

/** Los mecanismos de un `250-AUTH …` (o del viejo `250-AUTH=…`) en mayúsculas y sin repetir. */
function leerMecanismos(texto) {
    const vistos = [];
    for (const trozo of String(texto ?? "").split(/\s+/)) {
        const mecanismo = trozo.toUpperCase();
        if (mecanismo && !vistos.includes(mecanismo)) vistos.push(mecanismo);
    }
    return vistos;
}

/**
 * Lee las respuestas del servidor línea a línea. Solo hay una lectura pendiente a la vez porque SMTP es de uno en uno;
 * un fallo de red, un cierre o un timeout rechazan la lectura pendiente con un error que ya viene marcado.
 */
class Lector {
    constructor(socket) {
        this.socket = socket;
        this.recibido = Buffer.alloc(0);
        this.pendiente = null;
        this.temporizador = null;
        this.roto = null;
        this.escucha = {
            datos: trozo => this.guardar(trozo),
            error: error => this.romper(fallo(`Fallo de red con el servidor SMTP: ${error.message}`, { temporal: true, red: true, code: error.code ?? null })),
            cierre: () => this.romper(fallo("El servidor SMTP ha cerrado la conexión", { temporal: true, red: true, code: "ECONNRESET" }))
        };
        socket.on("data", this.escucha.datos);
        socket.on("error", this.escucha.error);
        socket.on("close", this.escucha.cierre);
    }

    escribir(texto) {
        this.socket.write(texto + CRLF);
    }

    escribirCrudo(datos) {
        this.socket.write(datos);
    }

    guardar(trozo) {
        this.recibido = this.recibido.length ? Buffer.concat([this.recibido, trozo]) : trozo;
        this.atender();
    }

    atender() {
        if (this.roto || !this.pendiente) return;
        const fin = this.recibido.indexOf(CRLF);
        if (fin < 0) {
            if (this.recibido.length > MAX_LINEA) {
                this.romper(fallo("El servidor SMTP ha mandado una línea larguísima", { temporal: true, red: true }));
            }
            return;
        }
        const linea = this.recibido.subarray(0, fin).toString("utf8");
        this.recibido = this.recibido.subarray(fin + 2);
        const { resolver } = this.pendiente;
        this.pendiente = null;
        this.pararReloj();
        resolver(linea);
    }

    pararReloj() {
        if (this.temporizador) clearTimeout(this.temporizador);
        this.temporizador = null;
    }

    linea(tiempoMs) {
        if (this.roto) return Promise.reject(this.roto);
        const fin = this.recibido.indexOf(CRLF);
        if (fin >= 0) {
            const linea = this.recibido.subarray(0, fin).toString("utf8");
            this.recibido = this.recibido.subarray(fin + 2);
            return Promise.resolve(linea);
        }
        return new Promise((resolver, rechazar) => {
            this.pendiente = { resolver, rechazar };
            this.temporizador = setTimeout(() => {
                this.romper(fallo(`El servidor SMTP no ha contestado en ${tiempoMs} ms`, { temporal: true, red: true }));
            }, tiempoMs);
        });
    }

    /** Una respuesta completa: el código, cada renglón sin él y todos juntos en `texto`. */
    async respuesta(tiempoMs) {
        let linea = await this.linea(tiempoMs);
        if (!/^\d{3}([ -]|$)/.test(linea)) {
            throw fallo(`El servidor SMTP ha contestado algo que no es una respuesta: «${linea}»`, { temporal: true, red: true, respuesta: linea });
        }
        const codigo = Number(linea.slice(0, 3));
        const lineas = [];
        for (;;) {
            lineas.push(linea.length > 4 ? linea.slice(4) : "");
            if (linea[3] !== "-") break;
            const siguiente = await this.linea(tiempoMs);
            if (!/^\d{3}/.test(siguiente)) {
                throw fallo(`El servidor SMTP ha cortado una respuesta de varios renglones: «${siguiente}»`, { temporal: true, red: true, respuesta: siguiente });
            }
            linea = siguiente;
        }
        return { codigo, lineas, texto: lineas.join(" ") };
    }

    romper(error) {
        if (!this.roto) this.roto = error;
        const pendiente = this.pendiente;
        this.pendiente = null;
        this.pararReloj();
        this.soltar();
        if (pendiente) pendiente.rechazar(error);
    }

    /** Deja de escuchar: la conexión pasa a otra cosa (el TLS de STARTTLS) o se tira. */
    soltar() {
        const socket = this.socket;
        if (!socket) return;
        socket.removeListener("data", this.escucha.datos);
        socket.removeListener("error", this.escucha.error);
        socket.removeListener("close", this.escucha.cierre);
        // Que un error tardío del socket no tumbe el proceso cuando aquí ya no se espera nada.
        socket.on("error", NADA);
        this.socket = null;
    }
}

export class ClienteSmtp {
    /**
     * @param {object} opciones
     * @param {string} opciones.host             servidor, p. ej. `smtp.mail.me.com`
     * @param {number} [opciones.port=465]       465 con TLS implícito, 587 con STARTTLS
     * @param {boolean} [opciones.tls=true]      true = TLS desde el primer byte; false = en claro y, si el servidor
     *                                           anuncia STARTTLS, se sube a TLS antes de autenticar
     * @param {string} [opciones.servername]     el nombre del certificado (SNI) si no es el del `host`
     * @param {string} [opciones.usuario]
     * @param {string} [opciones.contrasena]
     * @param {string} [opciones.xoauth2]        token OAuth2; si viene, se usa XOAUTH2 y no la contraseña
     * @param {boolean} [opciones.exigirTls=false] no mandar nada si el servidor no ofrece TLS (para producción:
     *                                           en las pruebas el de juguete va en claro y esto se deja en false)
     * @param {number} [opciones.tiempoMs=60000] lo que se espera a conectar y a cada respuesta
     * @param {(linea: string) => void} [opciones.log]
     */
    constructor({ host, port = 465, tls = true, servername, usuario = "", contrasena = "", xoauth2 = "", exigirTls = false, tiempoMs = 60_000, log = () => {} } = {}) {
        if (!host) throw new Error("Falta el servidor SMTP (host)");
        this.host = host;
        this.puerto = Number(port);
        this.tlsImplicito = tls !== false;
        this.servername = servername ?? host;
        this.usuario = usuario ?? "";
        this.contrasena = contrasena ?? "";
        this.xoauth2 = xoauth2 ?? "";
        this.exigirTls = exigirTls === true;
        this.tiempoMs = Number(tiempoMs) > 0 ? Number(tiempoMs) : 60_000;
        this.log = typeof log === "function" ? log : () => {};
        this.nombre = nombreLocal();
        this.socket = null;
        this.lector = null;
        this.capacidades = new Map();
        this.mecanismos = [];
        this.autenticado = false;
        this.yaStartTls = false;
        // Una conexión, un envío a la vez: así dos `enviar` a la vez no mezclan sus transacciones.
        this.cola = Promise.resolve();
    }

    /**
     * `de` y cada destinatario pueden ser «Ana <ana@x>» o `{ nombre, correo }`; solo se usa la dirección.
     * `fuente` es el mensaje ya montado (Buffer o texto, con los saltos que sea: aquí se pasan a CRLF).
     *
     * `alAceptar` se llama **en cuanto el servidor dice `250`** al mensaje, antes de volver: es lo que deja apuntar que el
     * proveedor ya lo tiene y que, pase lo que pase después, ese correo no se vuelva a mandar (comprobación del PR #2, 2.1).
     * Si la copia en Enviados o la respuesta se pierden luego, ya está apuntado. Si `alAceptar` lanza, se propaga: el mensaje
     * salió y quien llama tiene que enterarse.
     */
    enviar({ de, para = [], fuente, alAceptar = null } = {}) {
        const turno = this.cola.then(() => this.enviarYa({ de, para, fuente, alAceptar }));
        // La cola no se queda rota porque un envío falle: el error es para quien llama, y el siguiente vuelve a probar.
        this.cola = turno.then(NADA, NADA);
        return turno;
    }

    async enviarYa({ de, para, fuente, alAceptar = null }) {
        const remitente = direccionSobre(de);
        const destinatarios = [...new Set((Array.isArray(para) ? para : [para]).map(direccionSobre))];
        if (destinatarios.length === 0) throw fallo("El envío no lleva ningún destinatario", { temporal: false });
        const mensaje = prepararMensaje(fuente);
        try {
            await this.asegurar();
            this.comprobarTamano(mensaje.tamano);
            const parametros = [];
            if (this.capacidades.has("SIZE")) parametros.push(`SIZE=${mensaje.tamano}`);
            // Solo se anuncia 8BITMIME si el mensaje lleva bytes que no son ASCII: si no, se manda tal cual.
            if (this.capacidades.has("8BITMIME") && mensaje.ochoBits) parametros.push("BODY=8BITMIME");
            const sobre = await this.mandar(`MAIL FROM:<${remitente}>${parametros.length ? " " + parametros.join(" ") : ""}`);
            this.exigir(sobre, 250, `El servidor SMTP no acepta el remitente <${remitente}>`);
            const aceptados = [];
            const rechazados = [];
            for (const destinatario of destinatarios) {
                const respuesta = await this.mandar(`RCPT TO:<${destinatario}>`);
                if (respuesta.codigo >= 200 && respuesta.codigo < 300) {
                    aceptados.push(destinatario);
                    continue;
                }
                rechazados.push({ correo: destinatario, codigo: respuesta.codigo, motivo: respuesta.texto, temporal: respuesta.codigo < 500 });
                this.log(`SMTP: destinatario rechazado ${destinatario} (${this.textoRespuesta(respuesta)})`);
            }
            if (aceptados.length === 0) {
                // La transacción se queda a medias: se cancela para poder reutilizar la conexión.
                await this.reiniciar();
                const error = fallo("El servidor SMTP no ha aceptado ningún destinatario", {
                    codigo: rechazados[0].codigo,
                    respuesta: this.textoRespuesta(rechazados[0]),
                    temporal: rechazados.every(rechazo => rechazo.temporal)
                });
                error.rechazados = rechazados;
                throw error;
            }
            const datos = await this.mandar("DATA");
            this.exigir(datos, 354, "El servidor SMTP no quiere el mensaje");
            this.log(`SMTP: > [mensaje de ${mensaje.tamano} bytes]`);
            this.lector.escribirCrudo(Buffer.concat([mensaje.datos, FIN_DATOS]));
            const fin = await this.lector.respuesta(this.tiempoMs);
            this.log(`SMTP: < ${this.textoRespuesta(fin)}`);
            this.exigir(fin, 250, "El servidor SMTP no ha aceptado el mensaje");
            // A partir de aquí el proveedor **ya tiene el mensaje**: lo que pase después (la copia en Enviados, la respuesta que se
            // pierda, un `kill -9`) no convierte el envío en dudoso.
            if (typeof alAceptar === "function") await alAceptar({ aceptados, rechazados, respuesta: fin.texto });
            return { aceptados, rechazados, respuesta: fin.texto };
        } catch (error) {
            // Lo que deja la conexión inservible (red, cierre, TLS o protocolo roto) no se intenta aprovechar.
            if (error.red || !this.lector || this.lector.roto) this.destruir();
            else {
                // Un error de protocolo (un DATA rechazado, un RCPT con mala respuesta…) deja la transacción a medias: **RSET**
                // para que la conexión sirva para el siguiente, en vez de arrastrar lo que quedaba (punto 9 de la auditoría).
                await this.reiniciar().catch(() => this.destruir());
            }
            throw error;
        }
    }

    /** Si lo que va por el cable va cifrado: TLS desde el principio o STARTTLS ya hecho. */
    get conexionSegura() {
        return this.tlsImplicito || this.yaStartTls;
    }

    comprobarTamano(tamano) {
        const limite = Number(this.capacidades.get("SIZE"));
        if (Number.isFinite(limite) && limite > 0 && tamano > limite) {
            throw fallo(`El mensaje ocupa ${tamano} bytes y el servidor SMTP admite como mucho ${limite}`, { temporal: false });
        }
    }

    /** «550 5.7.1 …» con lo que dijo el servidor; vale tanto una respuesta como un destinatario rechazado. */
    textoRespuesta(respuesta) {
        const texto = respuesta?.texto ?? respuesta?.motivo ?? "";
        return texto ? `${respuesta.codigo} ${texto}` : `${respuesta?.codigo ?? 0}`;
    }

    /**
     * Sale con el error puesto si la respuesta no es de la clase que toca: `2xx` para un 250 y **exactamente 354** para el DATA.
     *
     * Antes se aceptaba cualquier código entre `esperado` y `esperado + 99`, así que con `esperado = 354` un 4xx (354..453) pasaba
     * por bueno: se daba el mensaje por enviado sin serlo y lo que venía detrás se escribía como si fueran comandos (auditoría del
     * 2026-11-30, punto 9).
     */
    exigir(respuesta, esperado, mensaje) {
        const clase = c => Math.floor(Number(c) / 100);
        const vale = esperado === 354 ? Number(respuesta.codigo) === 354 : clase(respuesta.codigo) === clase(esperado);
        if (vale) return respuesta;
        throw fallo(mensaje, { codigo: respuesta.codigo, respuesta: this.textoRespuesta(respuesta), temporal: Number(respuesta.codigo) < 500 });
    }

    async mandar(orden, { privado = false } = {}) {
        if (!this.lector) throw fallo("No hay conexión con el servidor SMTP", { temporal: true, red: true });
        this.log(`SMTP: > ${privado ? "[credenciales]" : orden}`);
        this.lector.escribir(orden);
        return this.lector.respuesta(this.tiempoMs);
    }

    async asegurar() {
        if (this.lector && this.socket && !this.lector.roto) return;
        this.destruir();
        await this.conectar();
    }

    async conectar() {
        this.log(`SMTP: conectando a ${this.host}:${this.puerto}${this.tlsImplicito ? " (TLS implícito)" : ""}`);
        const socket = this.tlsImplicito
            ? await this.abrirTls({ host: this.host, port: this.puerto, servername: this.servername })
            : await this.abrirTcp();
        this.socket = socket;
        this.lector = new Lector(socket);
        try {
            const saludo = await this.lector.respuesta(this.tiempoMs);
            if (saludo.codigo !== 220) {
                throw fallo("El servidor SMTP no ha querido hablar", { codigo: saludo.codigo, respuesta: this.textoRespuesta(saludo), temporal: saludo.codigo < 500 });
            }
            this.log(`SMTP: < ${this.textoRespuesta(saludo)}`);
            await this.presentarse();
            if (this.exigirTls && !this.conexionSegura) {
                throw fallo(`El servidor SMTP ${this.host}:${this.puerto} no ofrece TLS y este cliente exige TLS`, { temporal: false });
            }
            await this.autenticar();
        } catch (error) {
            this.destruir();
            throw error;
        }
    }

    abrirTcp() {
        return new Promise((resolver, rechazar) => {
            let terminado = false;
            const acabar = accion => {
                if (terminado) return;
                terminado = true;
                clearTimeout(reloj);
                socket.removeListener("error", alError);
                accion();
            };
            const socket = conectarTcp({ host: this.host, port: this.puerto });
            const alError = error => {
                const mensaje = `No se ha podido conectar con el servidor SMTP ${this.host}:${this.puerto}: ${error.message}`;
                acabar(() => rechazar(fallo(mensaje, { temporal: true, red: true, code: error.code ?? null })));
            };
            const reloj = setTimeout(() => {
                socket.destroy();
                const mensaje = `El servidor SMTP ${this.host}:${this.puerto} no ha aceptado la conexión en ${this.tiempoMs} ms`;
                acabar(() => rechazar(fallo(mensaje, { temporal: true, red: true })));
            }, this.tiempoMs);
            socket.once("error", alError);
            socket.once("connect", () => acabar(() => resolver(socket)));
        });
    }

    /** Con `socket` se sube a TLS por encima de una conexión en claro (STARTTLS); sin él, es TLS desde el principio. */
    abrirTls({ socket: claro = null, host = null, port = null, servername = null } = {}) {
        return new Promise((resolver, rechazar) => {
            const opciones = { minVersion: "TLSv1.2" };
            if (claro) opciones.socket = claro;
            else Object.assign(opciones, { host, port });
            // El SNI no admite una IP: cuando el `host` es una IP (pruebas, servidores de la casa) se omite.
            const nombre = servername ?? host ?? this.servername;
            if (nombre && !/^\d{1,3}(\.\d{1,3}){3}$/.test(nombre) && !nombre.includes(":")) opciones.servername = nombre;
            const seguro = conectarTls(opciones);
            let terminado = false;
            const acabar = accion => {
                if (terminado) return;
                terminado = true;
                clearTimeout(reloj);
                seguro.removeListener("error", alError);
                seguro.removeListener("close", alCierre);
                accion();
            };
            const alError = error => {
                seguro.destroy();
                acabar(() => rechazar(fallo(`No se ha podido establecer TLS con el servidor SMTP ${nombre}: ${error.message}`, { temporal: true, red: true })));
            };
            // Sin esto, un servidor que se va a media negociación dejaría la espera colgada hasta el timeout.
            const alCierre = () => {
                const mensaje = `El servidor SMTP ${nombre} ha cerrado la conexión antes de terminar el TLS`;
                acabar(() => rechazar(fallo(mensaje, { temporal: true, red: true })));
            };
            const reloj = setTimeout(() => {
                seguro.destroy();
                const mensaje = `El saludo TLS con el servidor SMTP ${nombre} ha tardado más de ${this.tiempoMs} ms`;
                acabar(() => rechazar(fallo(mensaje, { temporal: true, red: true })));
            }, this.tiempoMs);
            seguro.once("secureConnect", () => acabar(() => resolver(seguro)));
            seguro.once("error", alError);
            seguro.once("close", alCierre);
        });
    }

    async presentarse() {
        const saludo = await this.mandar(`EHLO ${this.nombre}`);
        if (saludo.codigo === 250) {
            this.leerCapacidades(saludo);
            if (!this.tlsImplicito && !this.yaStartTls && this.capacidades.has("STARTTLS")) {
                await this.empezarTls();
            }
            return;
        }
        // Servidores viejos y algún intermediario no entienden EHLO: con HELO se sigue, pero sin capacidades
        // (ni AUTH, ni SIZE, ni 8BITMIME).
        this.log(`SMTP: el servidor no acepta EHLO (${this.textoRespuesta(saludo)}), se prueba HELO`);
        this.capacidades = new Map();
        this.mecanismos = [];
        const helo = await this.mandar(`HELO ${this.nombre}`);
        if (helo.codigo !== 250) {
            throw fallo("El servidor SMTP no acepta ni EHLO ni HELO", { codigo: helo.codigo, respuesta: this.textoRespuesta(helo), temporal: helo.codigo < 500 });
        }
    }

    leerCapacidades(saludo) {
        this.capacidades = new Map();
        // El primer renglón del 250 es el saludo del servidor, no una capacidad.
        for (const linea of saludo.lineas.slice(1)) {
            const trozos = linea.trim().split(/\s+/).filter(Boolean);
            if (trozos.length === 0) continue;
            let nombre = trozos[0].toUpperCase();
            let valor = trozos.slice(1).join(" ");
            // Los servidores viejos anuncian «AUTH=PLAIN LOGIN» en vez de «AUTH PLAIN LOGIN».
            if (nombre.startsWith("AUTH=")) {
                valor = `${nombre.slice(5)} ${valor}`.trim();
                nombre = "AUTH";
            }
            this.capacidades.set(nombre, valor);
        }
        this.mecanismos = leerMecanismos(this.capacidades.get("AUTH"));
        this.log(`SMTP: capacidades ${[...this.capacidades.keys()].join(", ") || "(ninguna)"}`);
    }

    async empezarTls() {
        const respuesta = await this.mandar("STARTTLS");
        if (respuesta.codigo !== 220) {
            throw fallo("El servidor SMTP no ha aceptado STARTTLS", { codigo: respuesta.codigo, respuesta: this.textoRespuesta(respuesta), temporal: respuesta.codigo < 500 });
        }
        this.log("SMTP: STARTTLS aceptado, empieza el saludo TLS");
        const claro = this.socket;
        this.lector.soltar();
        this.lector = null;
        const seguro = await this.abrirTls({ socket: claro, servername: this.servername });
        this.socket = seguro;
        this.lector = new Lector(seguro);
        this.yaStartTls = true;
        this.capacidades = new Map();
        this.mecanismos = [];
        // Después del TLS el servidor vuelve a saludar y a decir lo que sabe hacer (y ya sin STARTTLS).
        await this.presentarse();
    }

    async autenticar() {
        if (this.autenticado) return;
        const conToken = Boolean(this.xoauth2);
        if (!conToken && !(this.usuario && this.contrasena)) return; // relé abierto o servidor que no pide AUTH
        if (this.mecanismos.length === 0) {
            throw fallo("El servidor SMTP no anuncia AUTH: no se puede autenticar", { temporal: false, autenticacion: true });
        }
        let intentos = [];
        if (conToken) {
            if (!this.mecanismos.includes("XOAUTH2")) {
                throw fallo(`El servidor SMTP no admite XOAUTH2 (anuncia ${this.mecanismos.join(", ")})`, { temporal: false, autenticacion: true });
            }
            intentos = ["XOAUTH2"];
        } else {
            intentos = ["PLAIN", "LOGIN"].filter(mecanismo => this.mecanismos.includes(mecanismo));
            if (intentos.length === 0) {
                throw fallo(`El servidor SMTP no anuncia ningún mecanismo AUTH que sirva (anuncia ${this.mecanismos.join(", ")})`, { temporal: false, autenticacion: true });
            }
        }
        for (const [indice, mecanismo] of intentos.entries()) {
            try {
                await this.autenticarCon(mecanismo);
                return;
            } catch (error) {
                // Solo se prueba el siguiente mecanismo si el servidor ha dicho que ese no lo conoce: con
                // credenciales malas insistir no arregla nada y puede bloquear la cuenta.
                if (error.mecanismoDesconocido && indice < intentos.length - 1) {
                    this.log(`SMTP: el servidor no conoce ${mecanismo}, se prueba ${intentos[indice + 1]}`);
                    continue;
                }
                throw error;
            }
        }
    }

    async autenticarCon(mecanismo) {
        this.log(`SMTP: autenticando con ${mecanismo}`);
        if (mecanismo === "XOAUTH2") {
            const credencial = Buffer.from(`user=${this.usuario}\u0001auth=Bearer ${this.xoauth2}\u0001\u0001`, "utf8").toString("base64");
            let respuesta = await this.mandar(`AUTH XOAUTH2 ${credencial}`, { privado: true });
            if (respuesta.codigo === 334) {
                // Gmail contesta con un reto en JSON; se cierra con una línea vacía para que diga el 535 de verdad.
                respuesta = await this.mandar("", { privado: true });
            }
            return this.rematarAutenticacion(respuesta, "El servidor SMTP no ha aceptado el token OAuth2");
        }
        if (mecanismo === "LOGIN") {
            let respuesta = await this.mandar("AUTH LOGIN");
            if (respuesta.codigo !== 334) return this.rematarAutenticacion(respuesta, "El servidor SMTP no ha empezado el AUTH LOGIN");
            respuesta = await this.mandar(Buffer.from(this.usuario, "utf8").toString("base64"), { privado: true });
            if (respuesta.codigo !== 334) return this.rematarAutenticacion(respuesta, "El servidor SMTP no ha pedido la contraseña");
            respuesta = await this.mandar(Buffer.from(this.contrasena, "utf8").toString("base64"), { privado: true });
            return this.rematarAutenticacion(respuesta, "El servidor SMTP no ha aceptado la contraseña");
        }
        const credencial = Buffer.from(`\u0000${this.usuario}\u0000${this.contrasena}`, "utf8").toString("base64");
        let respuesta = await this.mandar(`AUTH PLAIN ${credencial}`, { privado: true });
        if (respuesta.codigo === 334) {
            // Algunos servidores no admiten la credencial en el mismo comando y la piden después.
            respuesta = await this.mandar(credencial, { privado: true });
        }
        return this.rematarAutenticacion(respuesta, "El servidor SMTP no ha aceptado el usuario o la contraseña");
    }

    rematarAutenticacion(respuesta, mensaje) {
        if (respuesta.codigo === 235) {
            this.autenticado = true;
            this.log("SMTP: autenticado");
            return;
        }
        const error = fallo(mensaje, {
            codigo: respuesta.codigo,
            respuesta: this.textoRespuesta(respuesta),
            temporal: respuesta.codigo < 500,
            autenticacion: true
        });
        // 500/502/504 = «ese mecanismo no lo conozco»; cualquier otro 5xx son credenciales o cuenta.
        error.mecanismoDesconocido = [500, 502, 504].includes(respuesta.codigo);
        throw error;
    }

    async reiniciar() {
        if (!this.lector || this.lector.roto) return;
        try {
            const respuesta = await this.mandar("RSET");
            this.log(`SMTP: < ${this.textoRespuesta(respuesta)}`);
        } catch {
            // Si ni el RSET va, la conexión no sirve: la siguiente vez se abre otra.
            this.destruir();
        }
    }

    /** LOGOUT y cerrar. No lanza nunca: esto se llama al apagar el servicio y no hay nada que hacer con el fallo. */
    async cerrar() {
        await this.cola;
        if (this.lector && !this.lector.roto) {
            try {
                const respuesta = await this.mandar("QUIT");
                this.log(`SMTP: < ${this.textoRespuesta(respuesta)}`);
            } catch {
                // El servidor puede cerrar antes de contestar al QUIT: da igual, ya nos vamos.
            }
        }
        this.destruir();
    }

    destruir() {
        if (this.lector) this.lector.soltar();
        if (this.socket) this.socket.destroy();
        this.lector = null;
        this.socket = null;
        this.capacidades = new Map();
        this.mecanismos = [];
        this.autenticado = false;
        this.yaStartTls = false;
    }
}

/** El nombre que se da en EHLO/HELO: el de la máquina, con dominio si no lo trae. */
function nombreLocal() {
    const nombre = hostname().replace(/[^A-Za-z0-9.-]/g, "") || "localhost";
    return nombre.includes(".") ? nombre : `${nombre}.local`;
}
