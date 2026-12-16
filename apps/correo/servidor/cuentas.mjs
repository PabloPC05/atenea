// Las cuentas del servidor de correo: cuáles hay y cómo se engancha cada una. **Ningún secreto vive aquí**: el catálogo (0600)
// solo dice el nombre del fichero de cada secreto, y los valores van en la carpeta de secretos (contrato §9).
//
// Tipos de cuenta (lo que una instalación puede dar de alta desde la API):
//
//   gmail  → Google y Google Workspace: la API de Gmail con el permiso OAuth de la cuenta. Nada de IMAP.
//   imap   → IMAP + SMTP. El permiso puede ser una **contraseña de aplicación** (en un fichero, 0600) o **OAuth de Microsoft
//            365** (XOAUTH2 con el token que renueva `credenciales.mjs`). Cualquier servidor vale: se dicen host y puerto.
//
// Forma del catálogo (es lo que escribe `escribirCuentas`, y lo que se puede montar como semilla en una instalación):
//
//   { "version": 1, "cuentas": [
//     { "id": "0a1b2c3d4e", "correo": "ana@ejemplo.com", "tipo": "gmail", "nombre": "Ana (Gmail)",
//       "remitentes": [{ "name": "Ana", "address": "ana@ejemplo.com" }],
//       "config": { "oauth": { "proveedor": "google", "cliente": { "fichero": "google-cliente-id" },
//                              "secreto": { "fichero": "google-cliente-secreto" },
//                              "refresco": { "fichero": "0a1b2c3d4e.refresco" } } } },
//     { "id": "1f2e3d4c5b", "correo": "ana@ejemplo.org", "tipo": "imap", "preset": "microsoft",
//       "config": { "preset": "microsoft", "oauth": { "proveedor": "microsoft", "inquilino": "organizations",
//                   "cliente": "00000000-0000-0000-0000-000000000000", "refresco": { "fichero": "1f2e3d4c5b.refresco" } } } },
//     { "id": "2a3b4c5d6e", "correo": "ana@ejemplo.net", "tipo": "imap", "preset": "icloud",
//       "config": { "preset": "icloud", "imap": { "clave": { "fichero": "2a3b4c5d6e.clave" } } } }
//   ] }
//
// Sin dependencias.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { escribirSecreto } from "./credenciales.mjs";
import { join } from "node:path";

/** Los ids de cuenta que valen: 4-16 caracteres en hex (caben en un nombre de fichero y en un log). */
const ID_VALIDO = /^[0-9a-f]{4,16}$/;
/** Los tipos de cuenta que entiende el servicio. */
export const TIPOS = ["gmail", "imap"];

/** Un id nuevo para una cuenta que se añade. */
export const idNuevo = () => randomBytes(5).toString("hex");

/** Una dirección escrita como `<nombre> <correo>` o solo el correo → `{ name, address }`. */
export function direccion(valor) {
    if (valor && typeof valor === "object") {
        return { name: String(valor.name ?? valor.nombre ?? "").trim(), address: String(valor.address ?? valor.correo ?? "").trim() };
    }
    const t = String(valor ?? "").trim();
    const m = /^(?:"?([^"<]*)"?\s*)?<([^>]+)>$/.exec(t);
    if (m) return { name: m[1]?.trim() || "", address: m[2].trim() };
    return { name: "", address: t };
}

/** Una lista de direcciones (lista, o `a@x, Nombre <b@y>` separadas por comas) → `[{ name, address }]`. */
export function listaRemitentes(valor) {
    if (Array.isArray(valor)) return valor.map(direccion).filter(x => x.address);
    return String(valor ?? "").split(",").map(direccion).filter(x => x.address);
}

/**
 * Comprueba una cuenta y la deja con la forma que entienden los conectores; devuelve también sus avisos. Lanza `Error` con un
 * motivo en español si la cuenta no vale (id con mala forma, sin dirección, de un tipo que no existe, OAuth sin autorización…).
 */
export function normalizarCuenta(entrada, { orden = 0 } = {}) {
    const avisos = [];
    const id = String(entrada?.id ?? "").trim() || idNuevo();
    if (!ID_VALIDO.test(id)) throw new Error(`la cuenta tiene un id que no vale: ${JSON.stringify(entrada?.id)}`);
    const correo = String(entrada?.correo ?? "").trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo)) throw new Error(`la cuenta ${id} no tiene una dirección de correo: ${JSON.stringify(entrada?.correo)}`);
    const tipoPedido = String(entrada?.tipo ?? "imap").toLowerCase();
    // `microsoft` es un alias de la web para una cuenta IMAP con el preset de Microsoft 365.
    const tipo = tipoPedido === "microsoft" ? "imap" : tipoPedido;
    if (!TIPOS.includes(tipo)) throw new Error(`la cuenta ${correo} es de tipo «${tipoPedido}»: aquí solo hay ${TIPOS.join(" e ")}`);
    const config = { ...(entrada?.config ?? {}) };
    if (entrada?.preset && !config.preset) config.preset = entrada.preset;
    if (tipoPedido === "microsoft" && !config.preset) config.preset = "microsoft";
    const oauth = config.oauth;
    if (tipo === "gmail" && !oauth) {
        avisos.push(`la cuenta ${correo} es de Gmail sin permiso OAuth (config.oauth): no se podrá sincronizar hasta que se autorice`);
    }
    if (oauth) {
        if (!["google", "microsoft"].includes(oauth.proveedor)) throw new Error(`la cuenta ${correo} tiene un permiso OAuth de un proveedor que no existe: ${oauth.proveedor}`);
        if (!oauth.refresco) throw new Error(`la cuenta ${correo} tiene permiso OAuth sin decir dónde está su autorización (config.oauth.refresco)`);
    }
    const remitentes = listaRemitentes(entrada?.remitentes);
    return {
        cuenta: {
            id,
            correo,
            tipo,
            nombre: String(entrada?.nombre ?? correo),
            remitentes: remitentes.length ? remitentes : [{ name: "", address: correo }],
            config,
            orden: Number.isFinite(entrada?.orden) ? entrada.orden : orden
        },
        avisos
    };
}

/** Lee el catálogo de cuentas (si no está, no hay cuentas: el servicio arranca igual y lo dice). */
export function leerCuentas(ruta) {
    let texto;
    try {
        texto = readFileSync(ruta, "utf8");
    } catch {
        return { cuentas: [], avisos: [`no hay ${ruta}: el servicio arranca sin cuentas`] };
    }
    let datos;
    try {
        datos = JSON.parse(texto);
    } catch (e) {
        throw new Error(`${ruta} no es JSON: ${e.message}`);
    }
    const avisos = [];
    // Un archivo con la forma equivocada no puede pasar por «sin cuentas»: una lista pelada daba cero cuentas y cero avisos, y el
    // servicio arrancaba mudo (comprobación del despliegue del PR #81, problema 1). Ahora se dice.
    if (Array.isArray(datos)) {
        avisos.push(`${ruta} es una lista de cuentas y no el objeto que se lee ({ version, cuentas }): no se lee ninguna (se escribe con escribirCuentas)`);
    } else if (datos === null || typeof datos !== "object") {
        avisos.push(`${ruta} no es un objeto: no se lee ninguna cuenta`);
    } else if (!Array.isArray(datos.cuentas)) {
        avisos.push(`${ruta} no tiene una lista «cuentas»: no se lee ninguna`);
    }
    const cuentas = [];
    for (const [i, entrada] of (Array.isArray(datos?.cuentas) ? datos.cuentas : []).entries()) {
        try {
            const { cuenta, avisos: suyos } = normalizarCuenta(entrada, { orden: i });
            cuentas.push(cuenta);
            avisos.push(...suyos);
        } catch (e) {
            avisos.push(`cuenta ${i} del archivo: ${e.message} (se salta)`);
        }
    }
    const repetidas = cuentas.filter((c, i) => cuentas.findIndex(x => x.correo.toLowerCase() === c.correo.toLowerCase()) !== i);
    for (const r of repetidas) avisos.push(`la dirección ${r.correo} está dos veces: se queda la primera`);
    return { cuentas: cuentas.filter(c => !repetidas.includes(c)), avisos };
}

/** Escribe el catálogo (temporal al lado y `rename`), 0600. */
export function escribirCuentas(ruta, cuentas) {
    escribirSecreto(ruta, `${JSON.stringify({ version: 1, cuentas }, null, 2)}\n`);
}

/**
 * Guarda en un fichero de la carpeta de secretos el valor que llega por la API (una contraseña de aplicación, un
 * `refresh_token`): 0600, del usuario del servicio y de forma atómica. Devuelve la declaración que se pone en la cuenta
 * (`{ fichero }`), nunca el valor. El valor no se registra ni se devuelve.
 */
export function guardarSecretoDeCuenta({ base, nombre, valor }) {
    const limpio = String(valor ?? "");
    if (!limpio.trim()) throw new Error("el secreto viene vacío");
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(nombre)) throw new Error(`el nombre del secreto no vale: ${JSON.stringify(nombre)}`);
    escribirSecreto(join(base, nombre), limpio.trim());
    return { fichero: nombre };
}
