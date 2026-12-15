// Los conectores: de una cuenta del almacén a su cliente (Gmail, IMAP, SMTP), con su permiso o su contraseña ya resueltos.
//
// Hay un solo sitio que sepa qué es una cuenta de cada tipo, para que el sincronizador y el motor no repitan la ceremonia:
//   gmail  → la API de Gmail (o la de Google Workspace) con el permiso OAuth de la cuenta
//   imap   → IMAP con la contraseña de aplicación de la cuenta, o con XOAUTH2 si su permiso es de Microsoft 365
//
// Los clientes se crean por uso y se cierran al acabar: una conexión IMAP abierta para siempre es lo que hace que un proveedor
// corte por inactividad justo cuando llega un correo. La única excepción es Gmail, que es HTTP y no tiene conexión que mantener.
//
// Sin dependencias.

import { accesoDe } from "./credenciales.mjs";
import { crearCupo } from "./cuota.mjs";
import { clienteGmail } from "./gmail.mjs";

/**
 * Los servidores de los proveedores conocidos, para no escribirlos en cada cuenta. Cualquier otra cuenta dice los suyos en
 * `config.imap` y `config.smtp` (una instalación propia, un servidor de la empresa…). Los nombres son los del proveedor, no los
 * de una instalación concreta.
 */
export const PRESETS = {
    icloud: { imap: { host: "imap.mail.me.com", puerto: 993, tls: true }, smtp: { host: "smtp.mail.me.com", puerto: 587, tls: false } },
    gmail: { imap: { host: "imap.gmail.com", puerto: 993, tls: true }, smtp: { host: "smtp.gmail.com", puerto: 465, tls: true } },
    google: { imap: { host: "imap.gmail.com", puerto: 993, tls: true }, smtp: { host: "smtp.gmail.com", puerto: 465, tls: true } },
    microsoft: { imap: { host: "outlook.office365.com", puerto: 993, tls: true }, smtp: { host: "smtp.office365.com", puerto: 587, tls: false } },
    outlook: { imap: { host: "outlook.office365.com", puerto: 993, tls: true }, smtp: { host: "smtp.office365.com", puerto: 587, tls: false } }
};

/** Los datos de IMAP y SMTP de una cuenta, con los valores por defecto de su preset si no los dice. */
export function servidoresDe(cuenta) {
    const preset = PRESETS[cuenta?.config?.preset] ?? {};
    const imap = { ...preset.imap, ...(cuenta?.config?.imap ?? {}) };
    const smtp = { ...(preset.smtp ?? preset.imap), ...(cuenta?.config?.smtp ?? {}) };
    if (!imap.host) throw new Error(`la cuenta ${cuenta?.id} no dice el servidor IMAP (config.imap.host)`);
    return {
        imap: { host: imap.host, port: Number(imap.puerto ?? imap.port ?? 993), tls: imap.tls !== false },
        smtp: { host: smtp.host ?? imap.host, port: Number(smtp.puerto ?? smtp.port ?? 587), tls: smtp.tls === true }
    };
}

/**
 * Los conectores del servicio. `opciones.base` es la carpeta de secretos; `opciones.gmailUrl` y `opciones.tarjetas` (un objeto con
 * `ClienteImap` y `ClienteSmtp`) existen para que las pruebas apunten a los juguetes de `127.0.0.1`. `opciones.cuota` son los ajustes
 * del cubo de Gmail (`cuota.mjs`: unidades por ventana, ventana y por segundo; `false` lo apaga, solo para pruebas).
 */
export function crearConectores({ permisos, opciones = {}, log = () => {} }) {
    const base = opciones.base ?? "/var/lib/atenea-correo/secretos";
    const gmailUrl = opciones.gmailUrl;
    const almacenados = new Map();
    // Un cubo por cuenta: la cuota de Gmail es por usuario y la comparten todos los clientes de esa persona (sus apps, sus
    // agentes), así que este servicio no puede ir a su aire (ver cuota.mjs).
    const cupos = new Map();
    const ajustesCuota = opciones.cuota === false ? null : (opciones.cuota ?? {});
    const cupoDe = cuenta => {
        if (!ajustesCuota) return null;
        let cupo = cupos.get(cuenta.id);
        if (!cupo) {
            cupo = crearCupo(ajustesCuota);
            cupos.set(cuenta.id, cupo);
        }
        return cupo;
    };

    /** El cliente de Gmail de una cuenta (uno por cuenta: su token se renueva dentro). */
    function gmail(cuenta) {
        const clave = `gmail:${cuenta.id}`;
        const guardado = almacenados.get(clave);
        if (guardado) return guardado;
        const cliente = clienteGmail({
            // `token(true)`: renovación forzada (un 401 de Gmail con el token que tenemos por bueno).
            token: (forzar = false) => permisos.tokenDe(cuenta, { forzar }),
            ...(gmailUrl ? { base: gmailUrl } : {}),
            cupo: cupoDe(cuenta),
            log
        });
        almacenados.set(clave, cliente);
        return cliente;
    }

    /** Una conexión IMAP nueva y ya autenticada (el que la pide la cierra). */
    async function imap(cuenta) {
        const { ClienteImap } = opciones.tarjetas ?? (await import("./imap.mjs"));
        const { imap: servidor } = servidoresDe(cuenta);
        const acceso = accesoDe(cuenta, { base, permisos, log });
        const cliente = new ClienteImap({
            ...servidor,
            usuario: acceso.usuario,
            ...(acceso.token ? { xoauth2: await acceso.token() } : { contrasena: acceso.contrasena }),
            log
        });
        await cliente.conectar();
        return cliente;
    }

    /**
     * Un cliente SMTP nuevo, **todavía sin conectar**: conecta (y se autentica) al primer envío, o con `conectar()` si se quiere
     * saber antes si deja entrar (lo que hace `probar`). El que lo pide lo cierra.
     */
    async function smtp(cuenta) {
        const { ClienteSmtp } = opciones.tarjetas ?? (await import("./smtp.mjs"));
        const { smtp: servidor } = servidoresDe(cuenta);
        const acceso = accesoDe(cuenta, { base, permisos, log });
        const cliente = new ClienteSmtp({
            ...servidor,
            usuario: acceso.usuario,
            ...(acceso.token ? { xoauth2: await acceso.token() } : { contrasena: acceso.contrasena }),
            // TLS obligatorio (STARTTLS o TLS implícito) antes de autenticar y de mandar nada: si el servidor no lo ofrece, el
            // cliente se para. Se apaga a propósito, cuenta por cuenta y solo para pruebas (`config.smtp.exigirTls: false`).
            exigirTls: cuenta?.config?.smtp?.exigirTls !== false,
            log
        });
        return cliente;
    }

    /** Al cambiar el permiso de una cuenta, su cliente de Gmail guardado deja de valer. */
    function olvidar(cuentaId) {
        almacenados.delete(`gmail:${cuentaId}`);
        permisos?.olvidar?.(cuentaId);
    }

    return { gmail, imap, smtp, olvidar };
}
