// El permiso OAuth de cada instalación: **cada persona crea su propio cliente OAuth** (en Google Cloud y en el centro de
// administración de Microsoft) y lo deja en un fichero de la carpeta de secretos. El servicio no lleva ningún cliente metido en el
// código: el identificador de cliente no es un secreto, pero es de cada instalación, y el contrato (§9) pide los secretos en
// archivos, no dentro del programa. Las guías paso a paso están en `docs/AUTORIZACION-GOOGLE.md` y
// `docs/AUTORIZACION-MICROSOFT.md`.
//
// El flujo es el de siempre, en tres pasos:
//   1. `POST /api/v1/correo/cuentas/<id>/autorizar` → la API da una URL (y el `estado`) a la que mandar al dueño;
//   2. el dueño consiente en el navegador y el proveedor vuelve a `<URL pública>/api/v1/correo/oauth/volver?code=…&state=…`;
//   3. la API canjea el código por un `refresh_token`, lo guarda en un fichero (0600) y la cuenta queda autorizada.
//
// A partir de ahí, `credenciales.mjs` renueva el token de acceso con ese `refresh_token` cuando hace falta (y guarda el nuevo si el
// proveedor lo rota).
//
// Sin dependencias.

import { createHash, randomBytes } from "node:crypto";

import { AMBITO_GOOGLE, AMBITO_MICROSOFT } from "./credenciales.mjs";

const AUTORIZACION_GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_GOOGLE = "https://oauth2.googleapis.com/token";
const AUTORIZACION_MICROSOFT = "https://login.microsoftonline.com";
const INQUILINO_POR_DEFECTO = "common";

/** Un cliente OAuth de la instalación: `{ cliente, secreto?, inquilino? }` (el secreto es una declaración de secreto). */
export const PROVEEDORES = ["google", "microsoft"];

/** El ámbito que se pide a cada proveedor (el que hace falta para leer y escribir el buzón). */
export const ambitoDe = proveedor => (proveedor === "microsoft" ? AMBITO_MICROSOFT : AMBITO_GOOGLE);

/** Un fallo del permiso OAuth, con el motivo en español y sin el valor del secreto. */
export class FalloOAuth extends Error {
    constructor(codigo, mensaje) {
        super(mensaje);
        this.name = "FalloOAuth";
        this.codigo = codigo;
    }
}

/** El `redirect_uri` que se le da al proveedor: la dirección pública de esta instalación y la ruta del contrato. */
export function redireccionDe({ publica, proveedor }) {
    const base = String(publica ?? "").replace(/\/+$/, "");
    if (!base) throw new FalloOAuth("sin_url", "falta la dirección pública de la instalación (ATENEA_URL): es donde vuelve el consentimiento");
    return `${base}/api/v1/correo/oauth/volver?proveedor=${encodeURIComponent(proveedor)}`;
}

/**
 * Un verificador de PKCE (RFC 7636) y su reto `S256`. Los dos proveedores lo admiten, y con él un código robado no se puede
 * canjear sin el verificador, que no sale de aquí.
 */
export function nuevoPkce() {
    const verificador = randomBytes(32).toString("base64url");
    return { verificador, reto: createHash("sha256").update(verificador).digest("base64url") };
}

/**
 * La URL a la que se manda al dueño para que consienta. `estado` es el testigo de un solo uso que se comprueba al volver (lo
 * genera quien llama y lo guarda en el almacén), y `reto` es el `code_challenge` de PKCE (se manda siempre: los dos proveedores
 * lo admiten y sin él un código robado vale).
 */
export function urlDeAutorizacion({ proveedor, cliente, publica, estado, reto = null, inquilino = null, urls = {} }) {
    if (!PROVEEDORES.includes(proveedor)) throw new FalloOAuth("proveedor_mal", `no sé autorizar «${proveedor}»: aquí solo hay ${PROVEEDORES.join(" y ")}`);
    if (!cliente) throw new FalloOAuth("sin_cliente", `falta el cliente OAuth de esta instalación en la cuenta (config.oauth.cliente) para ${proveedor}`);
    const redireccion = redireccionDe({ publica, proveedor });
    const ambito = ambitoDe(proveedor);
    if (proveedor === "google") {
        const u = new URL(urls.googleAutorizacion ?? AUTORIZACION_GOOGLE);
        u.searchParams.set("client_id", cliente);
        u.searchParams.set("redirect_uri", redireccion);
        u.searchParams.set("response_type", "code");
        u.searchParams.set("scope", ambito);
        // `offline` + `consent`: sin el segundo, Google solo da `refresh_token` la primera vez, y una reautorización no serviría.
        u.searchParams.set("access_type", "offline");
        u.searchParams.set("prompt", "consent");
        u.searchParams.set("include_granted_scopes", "true");
        if (estado) u.searchParams.set("state", estado);
        if (reto) {
            u.searchParams.set("code_challenge", reto);
            u.searchParams.set("code_challenge_method", "S256");
        }
        return u.toString();
    }
    const inquilinoDe = inquilino || INQUILINO_POR_DEFECTO;
    const base = urls.microsoftAutorizacion ?? AUTORIZACION_MICROSOFT;
    const u = new URL(`${base}/${encodeURIComponent(inquilinoDe)}/oauth2/v2.0/authorize`);
    u.searchParams.set("client_id", cliente);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("redirect_uri", redireccion);
    u.searchParams.set("response_mode", "query");
    u.searchParams.set("scope", ambito);
    if (estado) u.searchParams.set("state", estado);
    if (reto) {
        u.searchParams.set("code_challenge", reto);
        u.searchParams.set("code_challenge_method", "S256");
    }
    return u.toString();
}

/** La URL del servicio de tokens de un proveedor (con su inquilino, en Microsoft). */
export function urlDeToken({ proveedor, inquilino, urls = {} }) {
    if (proveedor === "google") return urls.google ?? TOKEN_GOOGLE;
    if (proveedor === "microsoft") {
        return urls.microsoft ?? `${AUTORIZACION_MICROSOFT}/${inquilino || INQUILINO_POR_DEFECTO}/oauth2/v2.0/token`;
    }
    throw new FalloOAuth("proveedor_mal", `no sé canjear un código de «${proveedor}»`);
}

/**
 * Canjea el código del consentimiento por un `refresh_token`. Devuelve `{ refresco, token, caduca }`; el `refresco` puede no venir
 * (Google solo lo da con `access_type=offline` y consentimiento explícito, y Microsoft puede no rotarlo).
 */
export async function canjearCodigo({
    proveedor, cliente, secreto = null, inquilino = null, codigo, publica, verificador = null, urls = {}, buscar = fetch
}) {
    if (!codigo) throw new FalloOAuth("sin_codigo", "el proveedor no devolvió ningún código");
    const cuerpo = new URLSearchParams({
        code: String(codigo),
        client_id: String(cliente),
        redirect_uri: redireccionDe({ publica, proveedor }),
        grant_type: "authorization_code"
    });
    if (secreto) cuerpo.set("client_secret", String(secreto));
    // El verificador de PKCE: sin él, el código no se canjea (es lo que lo ata a esta instalación).
    if (verificador) cuerpo.set("code_verifier", String(verificador));
    // Microsoft exige el ámbito también aquí (si no, el token sale sin ámbitos y no vale para IMAP/SMTP).
    if (proveedor === "microsoft") cuerpo.set("scope", ambitoDe(proveedor));
    let r;
    try {
        r = await buscar(urlDeToken({ proveedor, inquilino, urls }), {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: cuerpo
        });
    } catch (e) {
        throw new FalloOAuth("sin_red", `no pude hablar con ${proveedor} para canjear el código: ${e.cause?.code ?? e.message}`);
    }
    const texto = await r.text();
    let j = null;
    try {
        j = JSON.parse(texto);
    } catch {
        /* no era JSON */
    }
    if (!r.ok || !j?.access_token) {
        const motivo = j?.error_description ?? j?.error ?? texto.slice(0, 200);
        throw new FalloOAuth("rechazado", `${proveedor} no aceptó el consentimiento (${r.status}): ${motivo}`);
    }
    return {
        refresco: typeof j.refresh_token === "string" && j.refresh_token ? j.refresh_token : null,
        token: j.access_token,
        caduca: Date.now() + Math.max(60, Number(j.expires_in ?? 3600) - 120) * 1000
    };
}

/**
 * Los clientes OAuth de la instalación tal y como se configuran en el servicio: `{ google: { cliente }, microsoft: { cliente,
 * inquilino } }`. Sirven de valor por defecto para una cuenta que no diga el suyo (y para no repetirlo cuenta por cuenta).
 */
export function clientesDeConfiguracion(config = {}) {
    const salida = {};
    if (config.google?.cliente) salida.google = { cliente: String(config.google.cliente), secreto: config.google.secreto ?? null };
    if (config.microsoft?.cliente) {
        salida.microsoft = {
            cliente: String(config.microsoft.cliente),
            secreto: config.microsoft.secreto ?? null,
            inquilino: config.microsoft.inquilino ?? null
        };
    }
    return salida;
}
