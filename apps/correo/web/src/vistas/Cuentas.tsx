// Las cuentas: alta (IMAP/SMTP con contraseña de aplicación y los presets del servidor; Gmail y Microsoft por OAuth, abriendo la
// URL que da `autorizar`), probar y dar de baja. Todo lo que se puede hacer aquí es lo que deja la API (`docs/API.md`).

import { BotonMenu } from "../componentes/Barra";
import { useEffect, useState } from "preact/hooks";
import { api, mensajeDe } from "../api/cliente";
import type { Cuenta } from "../api/tipos";
import { alFallo, avisar, cargarCarpetas, cargarCuentas, direcciones, useAlmacen } from "../estado/almacen";
import { tonoDeCuenta } from "../modelo/colores";

const PRESETS = [
    { clave: "", nombre: "Servidores a mano" },
    { clave: "icloud", nombre: "iCloud" },
    { clave: "gmail", nombre: "Gmail (IMAP)" },
    { clave: "google", nombre: "Google Workspace" },
    { clave: "microsoft", nombre: "Microsoft 365" },
    { clave: "outlook", nombre: "Outlook" }
];

export type Alta = {
    correo: string;
    tipo: "imap" | "gmail" | "microsoft";
    preset: string;
    imapHost: string;
    imapPuerto: string;
    smtpHost: string;
    smtpPuerto: string;
    usuario: string;
    contrasena: string;
    cliente: string;
    secreto: string;
};

export const altaVacia: Alta = {
    correo: "",
    tipo: "imap",
    preset: "",
    imapHost: "",
    imapPuerto: "993",
    smtpHost: "",
    smtpPuerto: "587",
    usuario: "",
    contrasena: "",
    cliente: "",
    secreto: ""
};

/** Cómo se llama el tipo de cuenta, para quien lo lee. */
export function nombreDelTipo(tipo: string, preset?: string | null): string {
    if (preset === "microsoft") return "Microsoft 365";
    return ({ imap: "IMAP", gmail: "Gmail", microsoft: "Microsoft 365" } as Record<string, string>)[tipo] ?? tipo;
}

/** Cómo fue una prueba: «bien: IMAP contesta (12 carpetas) · SMTP contesta», en una frase y no en JSON. */
export function resumenDePrueba(r: Record<string, unknown>): string {
    const imap = r.imap as { ok?: boolean; carpetas?: number; error?: string } | undefined;
    const smtp = r.smtp as { ok?: boolean; error?: string } | undefined;
    const partes: string[] = [];
    if (imap) {
        partes.push(imap.ok
            ? `IMAP contesta${typeof imap.carpetas === "number" ? ` (${imap.carpetas} carpetas)` : ""}`
            : `IMAP falla${imap.error ? `: ${imap.error}` : ""}`);
    }
    if (smtp) partes.push(smtp.ok ? "SMTP contesta" : `SMTP falla${smtp.error ? `: ${smtp.error}` : ""}`);
    if (partes.length > 0) return `${r.ok === true ? "bien" : "mal"}: ${partes.join(" · ")}`;
    // Otra forma de la respuesta (no es la de este servidor): se dice lo que traiga, sin JSON.
    const texto = [r.mensaje, r.estado, r.error].find((x) => typeof x === "string" && x.trim());
    return typeof texto === "string" ? `bien: ${texto}` : "bien";
}

/** Lo que se dice cuando la vuelta del consentimiento fue mal, según el código corto que trae `?motivo=` (el del servidor). */
const MOTIVOS_DE_OAUTH: Record<string, string> = {
    consentimiento_rechazado: "el consentimiento no se dio",
    estado_mal: "el enlace del consentimiento ya se usó o no es de esta instalación",
    estado_caducado: "el consentimiento tardó demasiado",
    proveedor_mal: "el consentimiento es de otro proveedor",
    sin_refresco: "el proveedor no devolvió una autorización nueva"
};

/**
 * Cómo acabó el consentimiento, si la dirección lo trae: el servidor manda aquí al navegador al volver de Google o de Microsoft
 * con `?oauth=ok` o `?oauth=error&motivo=<código>` (nunca datos de la cuenta). `null` si no viene de una vuelta.
 */
export function resultadoDeOauth(params: URLSearchParams): { bien: boolean; texto: string } | null {
    const oauth = params.get("oauth");
    if (oauth === "ok") return { bien: true, texto: "Cuenta autorizada" };
    if (oauth !== "error") return null;
    const motivo = MOTIVOS_DE_OAUTH[params.get("motivo") ?? ""];
    return { bien: false, texto: `No se pudo autorizar la cuenta${motivo ? `: ${motivo}` : ""}. Vuelve a empezar la autorización` };
}

/**
 * El cuerpo de `POST /cuentas` según el formulario. Para Gmail y Microsoft siempre se manda el permiso OAuth: si el
 * cliente (o el secreto) se dejan en blanco, vale el de la instalación configurado en el servidor.
 */
export function cuerpoDeAlta(alta: Alta): Record<string, unknown> {
    // Microsoft 365 es una cuenta IMAP con su preset y OAuth: el servidor guarda el tipo real (`imap`).
    const tipo = alta.tipo === "microsoft" ? "imap" : alta.tipo;
    const cuerpo: Record<string, unknown> = { correo: alta.correo.trim(), tipo };
    if (alta.tipo === "imap") {
        if (alta.preset) cuerpo.preset = alta.preset;
        else {
            cuerpo.servidores = {
                imap: { host: alta.imapHost.trim(), puerto: Number(alta.imapPuerto) || 993 },
                smtp: { host: alta.smtpHost.trim(), puerto: Number(alta.smtpPuerto) || 587 }
            };
        }
        // El usuario y la contraseña de aplicación van siempre: el preset solo pone los servidores.
        if (alta.usuario.trim()) cuerpo.usuario = alta.usuario.trim();
        if (alta.contrasena) cuerpo.contrasena = alta.contrasena;
    } else {
        if (alta.tipo === "microsoft") cuerpo.preset = "microsoft";
        cuerpo.oauth = {
            proveedor: alta.tipo === "gmail" ? "google" : "microsoft",
            ...(alta.cliente.trim() ? { cliente: alta.cliente.trim() } : {}),
            ...(alta.secreto.trim() ? { secreto: alta.secreto } : {})
        };
    }
    return cuerpo;
}

export function Cuentas() {
    const cuentas = useAlmacen((e) => e.cuentas);
    const direccionesCuentas = direcciones(cuentas);
    const [alta, setAlta] = useState<Alta>(altaVacia);
    const [ocupada, setOcupada] = useState(false);
    const [pruebas, setPruebas] = useState<Record<string, string>>({});
    const [baja, setBaja] = useState<string | null>(null);
    const [autorizacion, setAutorizacion] = useState<{ id: string; url: string } | null>(null);

    useEffect(() => {
        void cargarCuentas();
        // La vuelta del consentimiento llega con su resultado en la dirección: se dice y se quita de la barra (que no se quede ahí).
        const resultado = resultadoDeOauth(new URLSearchParams(window.location.search));
        if (resultado) {
            avisar(resultado.texto, { error: !resultado.bien });
            window.history.replaceState(window.history.state, "", window.location.pathname);
        }
    }, []);

    const cambiar = (parcial: Partial<Alta>) => setAlta({ ...alta, ...parcial });

    const mandarAlta = async (e: Event) => {
        e.preventDefault();
        const cuerpo = cuerpoDeAlta(alta);
        setOcupada(true);
        try {
            await api.altaCuenta(cuerpo);
            avisar("Cuenta dada de alta");
            setAlta(altaVacia);
            await cargarCuentas();
            await cargarCarpetas();
        } catch (fallo) {
            alFallo(fallo, "no pude dar de alta la cuenta");
        } finally {
            setOcupada(false);
        }
    };

    const probar = async (cuenta: Cuenta) => {
        setPruebas((antes) => ({ ...antes, [cuenta.id]: "probando…" }));
        try {
            const r = await api.probarCuenta(cuenta.id);
            // Lo que contesta `probar` es un resumen de cómo fue, no un JSON crudo (auditoría del PR #3, punto 9).
            setPruebas((antes) => ({ ...antes, [cuenta.id]: resumenDePrueba(r) }));
        } catch (fallo) {
            setPruebas((antes) => ({ ...antes, [cuenta.id]: `mal: ${mensajeDe(fallo)}` }));
        }
    };

    const autorizar = async (cuenta: Cuenta) => {
        try {
            const r = await api.autorizarCuenta(cuenta.id);
            if (!r.url) {
                avisar("el servidor no dio ninguna dirección de consentimiento", { error: true });
                return;
            }
            setAutorizacion({ id: cuenta.id, url: r.url });
            window.open(r.url, "_blank", "noopener,noreferrer");
        } catch (fallo) {
            alFallo(fallo, "no pude empezar la autorización");
        }
    };

    const quitar = async (cuenta: Cuenta) => {
        setOcupada(true);
        try {
            await api.bajaCuenta(cuenta.id);
            avisar("Cuenta quitada de esta instalación (su buzón no se toca)");
            setBaja(null);
            await cargarCuentas();
            await cargarCarpetas();
        } catch (fallo) {
            alFallo(fallo, "no pude dar de baja la cuenta");
        } finally {
            setOcupada(false);
        }
    };

    return (
        <div>
            <div class="barra">
                <BotonMenu />
                <h1>Cuentas</h1>
                <span class="barra__hueco" />
                <span class="barra__cuantos">{cuentas.length === 1 ? "1 cuenta" : `${cuentas.length} cuentas`}</span>
            </div>

            <div class="tarjetas">
                {cuentas.length === 0 ? (
                    <p class="vacio">
                        <strong>Ninguna cuenta todavía.</strong> Da una de alta aquí abajo: con IMAP/SMTP y su contraseña de aplicación, o
                        con Gmail o Microsoft por OAuth.
                    </p>
                ) : null}

                {cuentas.map((cuenta) => (
                    <article key={cuenta.id} class={`tarjeta ${tonoDeCuenta(direccionesCuentas, cuenta.correo)}`}>
                        <div class="tarjeta__cabecera">
                            <span class="punto" aria-hidden="true" />
                            <strong>{cuenta.correo}</strong>
                            <span class="tarjeta__meta">{[nombreDelTipo(cuenta.tipo, cuenta.preset), cuenta.estado].filter(Boolean).join(" · ")}</span>
                        </div>
                        {cuenta.error ? (
                            <p class="franja franja--error" role="alert">
                                {cuenta.error}
                            </p>
                        ) : null}
                        {cuenta.remitentes && cuenta.remitentes.length > 1 ? (
                            <p class="tarjeta__meta">También envía como: {cuenta.remitentes.join(", ")}</p>
                        ) : null}
                        {pruebas[cuenta.id] ? <p class="tarjeta__meta">Prueba: {pruebas[cuenta.id]}</p> : null}
                        <div class="tarjeta__acciones">
                            <button type="button" disabled={ocupada} onClick={() => void probar(cuenta)}>
                                Probar
                            </button>
                            {cuenta.tipo !== "imap" ? (
                                <button type="button" disabled={ocupada} onClick={() => void autorizar(cuenta)}>
                                    Volver a dar permiso
                                </button>
                            ) : null}
                            {baja === cuenta.id ? (
                                <>
                                    <button type="button" class="boton--principal" disabled={ocupada} onClick={() => void quitar(cuenta)}>
                                        Sí, quitar la cuenta
                                    </button>
                                    <button type="button" onClick={() => setBaja(null)}>
                                        No
                                    </button>
                                </>
                            ) : (
                                <button type="button" disabled={ocupada} onClick={() => setBaja(cuenta.id)}>
                                    Dar de baja
                                </button>
                            )}
                        </div>
                        {autorizacion?.id === cuenta.id ? (
                            <p class="tarjeta__meta">
                                Si la ventana no se ha abierto,{" "}
                                <a href={autorizacion.url} target="_blank" rel="noopener noreferrer">
                                    abre el consentimiento a mano
                                </a>
                                .
                            </p>
                        ) : null}
                    </article>
                ))}
            </div>

            <form class="formulario" onSubmit={(e) => void mandarAlta(e)}>
                <h2>Dar de alta una cuenta</h2>
                <div class="campo--mitad">
                    <label class="campo">
                        <span>Correo</span>
                        <input type="text" required value={alta.correo} placeholder="ana@ejemplo.com" onInput={(e) => cambiar({ correo: e.currentTarget.value })} />
                    </label>
                    <label class="campo">
                        <span>Cómo</span>
                        <select value={alta.tipo} onChange={(e) => cambiar({ tipo: e.currentTarget.value as Alta["tipo"] })}>
                            <option value="imap">IMAP y SMTP</option>
                            <option value="gmail">Gmail (OAuth)</option>
                            <option value="microsoft">Microsoft 365 (OAuth)</option>
                        </select>
                    </label>
                </div>

                {alta.tipo === "imap" ? (
                    <>
                        <label class="campo">
                            <span>Servidores</span>
                            <select value={alta.preset} onChange={(e) => cambiar({ preset: e.currentTarget.value })}>
                                {PRESETS.map((p) => (
                                    <option key={p.clave} value={p.clave}>
                                        {p.nombre}
                                    </option>
                                ))}
                            </select>
                        </label>
                        {alta.preset ? null : (
                            <>
                                <div class="campo--mitad">
                                    <label class="campo">
                                        <span>IMAP (servidor)</span>
                                        <input type="text" value={alta.imapHost} placeholder="imap.ejemplo.com" onInput={(e) => cambiar({ imapHost: e.currentTarget.value })} />
                                    </label>
                                    <label class="campo">
                                        <span>IMAP (puerto)</span>
                                        <input type="number" value={alta.imapPuerto} onInput={(e) => cambiar({ imapPuerto: e.currentTarget.value })} />
                                    </label>
                                </div>
                                <div class="campo--mitad">
                                    <label class="campo">
                                        <span>SMTP (servidor)</span>
                                        <input type="text" value={alta.smtpHost} placeholder="smtp.ejemplo.com" onInput={(e) => cambiar({ smtpHost: e.currentTarget.value })} />
                                    </label>
                                    <label class="campo">
                                        <span>SMTP (puerto)</span>
                                        <input type="number" value={alta.smtpPuerto} onInput={(e) => cambiar({ smtpPuerto: e.currentTarget.value })} />
                                    </label>
                                </div>
                            </>
                        )}
                        {/* El usuario y la contraseña de aplicación hacen falta siempre: el preset solo pone los servidores. */}
                        <div class="campo--mitad">
                            <label class="campo">
                                <span>Usuario</span>
                                <input type="text" value={alta.usuario} placeholder="ana" onInput={(e) => cambiar({ usuario: e.currentTarget.value })} />
                            </label>
                            <label class="campo">
                                <span>Contraseña de aplicación</span>
                                <input type="password" value={alta.contrasena} onInput={(e) => cambiar({ contrasena: e.currentTarget.value })} />
                            </label>
                        </div>
                    </>
                ) : (
                    <div class="campo--mitad">
                        <label class="campo">
                            <span>Cliente OAuth</span>
                            <input type="text" value={alta.cliente} onInput={(e) => cambiar({ cliente: e.currentTarget.value })} />
                        </label>
                        <label class="campo">
                            <span>Secreto OAuth</span>
                            <input type="password" value={alta.secreto} onInput={(e) => cambiar({ secreto: e.currentTarget.value })} />
                        </label>
                    </div>
                )}

                <div class="redaccion__pie">
                    <button type="submit" class="boton--principal" disabled={ocupada || !alta.correo.trim()}>
                        Dar de alta
                    </button>
                    <span class="redaccion__pista">La contraseña de aplicación se guarda en un archivo de secretos de la instalación.</span>
                </div>
            </form>
        </div>
    );
}
