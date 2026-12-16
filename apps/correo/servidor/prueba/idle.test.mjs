// El correo nuevo tiene que llegar al momento (encargo del 2026-12-02, punto 1). Una prueba por cosa que se veía mal:
//
//   · la vigilancia (IDLE) solo sincronizaba al acabarse su ventana de 25 min, porque `vigilar` no vuelve con el primer `EXISTS`:
//     el correo nuevo llegaba tarde, o con el reloj de 5 min;
//   · lo borrado (`EXPUNGE`) o marcado (`FETCH`) en otro sitio tampoco se veía hasta entonces, ni dejaba evento;
//   · una caída de la red (o un servidor que se calla sin cerrar) no se recuperaba bien, o se recuperaba a martillazos;
//   · un servidor sin IDLE se quedaba con el reloj de 5 min;
//   · y, pase lo que pase, el correo nuevo sale **una sola vez** (un evento, un aviso), venga por IDLE o por el reloj.
//
// Todo contra el IMAP y el Gmail de juguete, en 127.0.0.1: nada real. Los tiempos van acortados por las opciones del sincronizador.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { ClienteImap } from "../imap.mjs";
import { clienteGmail } from "../gmail.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarGmailJuguete } from "./gmail-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));

/** Espera a que `condicion()` sea verdad (hasta `ms`); devuelve si lo fue. */
async function hasta(condicion, ms = 4_000) {
    const limite = Date.now() + ms;
    while (Date.now() < limite) {
        if (condicion()) return true;
        await esperar(15);
    }
    return Boolean(condicion());
}

const USUARIO = "ana@ejemplo.com";
const CUENTA = {
    id: "aaaa111122", correo: USUARIO, tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: USUARIO }], config: { copia: true }
};

const mensaje = ({ n, de = "Luis <luis@ejemplo.com>", asunto = `Correo ${n}` } = {}) =>
    `From: ${de}\r\nTo: Ana <${USUARIO}>\r\nSubject: ${asunto}\r\nDate: Mon, 02 Nov 2026 10:00:00 +0100\r\nMessage-ID: <idle-${n}@ejemplo.com>\r\n` +
    "Content-Type: text/plain; charset=utf-8\r\n\r\nHola.\r\n";

/**
 * Un buzón de juguete con su sincronizador **ya en marcha** (con IDLE). `extra` son las opciones del sincronizador que la
 * prueba quiere cambiar; `envolver` deja a la prueba poner algo entre el sincronizador y el conector de IMAP (contar intentos).
 */
async function montar({ capacidades = null, extra = {}, envolver = null, inicial = 2 } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-idle-"));
    const imap = await levantarImapJuguete({
        capacidades,
        cuentas: [{
            usuario: USUARIO, contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: Array.from({ length: inicial }, (_, i) => ({ fuente: mensaje({ n: i + 1 }), flags: ["\\Seen"] })) } }
        }]
    });
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta({
        ...CUENTA,
        config: { imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: USUARIO, clave: { valor: "clave-de-juguete" } } }
    });
    almacen.guardarCarpeta(CUENTA.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
    const real = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const conectores = envolver ? envolver(real) : real;
    const sincro = crearSincronizador({
        almacen, conectores, log: () => {}, ventanaDias: 3650, maxInicial: 100,
        cadaMs: 1e9, cadaGmailMs: 1e9, conIdle: true, agruparMs: 30,
        reintentoBaseMs: 40, reintentoMaxMs: 200, azar: () => 0.5,
        ...extra
    });
    await sincro.arrancar();
    // La primera pasada y la vigilancia, ya a punto: el correo de `inicial` está en la copia y hay una sesión en IDLE.
    assert.ok(await hasta(() => almacen.listar({ n: 50 }).length === inicial), "la primera pasada no trajo lo que había");
    const enIdle = () => [...imap.estado.sesiones].filter(s => s.idle === true).length;
    assert.ok(await hasta(() => enIdle() === 1), "la vigilancia no llegó a entrar en IDLE");
    // Lo de la primera sincronización (que anuncia lo que ya había) no cuenta: se mira lo que pasa **desde ahora**.
    await esperar(150);
    const desde = Math.max(0, ...almacen.eventos({ limite: 1000 }).map(e => e.id));
    const eventos = tipo => almacen.eventos({ desde, limite: 200 }).filter(e => (tipo ? e.tipo === tipo : true));
    return {
        almacen, imap, sincro, conectores, enIdle, eventos,
        nuevos: () => eventos("correo_nuevo"),
        idsAvisados: () => eventos("correo_nuevo").flatMap(e => e.datos.ids),
        cerrar: async () => {
            await sincro.parar({ esperaMs: 1_500 });
            almacen.cerrar();
            await imap.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* El cliente: IDLE que avisa sin acabarse                                                                           */
/* ---------------------------------------------------------------------------------------------------------------- */

const cliente = juguete => new ClienteImap({ host: "127.0.0.1", port: juguete.puerto, tls: false, usuario: USUARIO, contrasena: "clave-de-juguete", tiempoMs: 5_000 });

test("`vigilar` avisa de cada evento según llega, sin esperar a que acabe el IDLE", async () => {
    const imap = await levantarImapJuguete({ cuentas: [{ usuario: USUARIO, contrasena: "clave-de-juguete", carpetas: { INBOX: { mensajes: [{ fuente: mensaje({ n: 1 }), flags: [] }] } } }] });
    const c = cliente(imap);
    try {
        await c.conectar();
        await c.abrir("INBOX");
        const vistos = [];
        const vigilancia = c.vigilar({ duranteMs: 30_000, conMapa: false, alEvento: e => vistos.push(e.tipo) });
        await hasta(() => imap.estado.sesiones.size && [...imap.estado.sesiones].some(s => s.idle === true), 2_000);
        imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n: 2 }), flags: [] });
        imap.ponerFlags({ cuenta: USUARIO, carpeta: "INBOX", uid: 1, flags: ["\\Seen"] });
        imap.borrar({ cuenta: USUARIO, carpeta: "INBOX", uid: 2 });
        assert.ok(await hasta(() => vistos.length >= 3, 2_000), `solo llegaron ${JSON.stringify(vistos)} (y el IDLE sigue)`);
        assert.deepEqual(vistos.slice(0, 3), ["existe", "banderas", "expunge"]);
        c.pararVigilancia();
        await vigilancia;
        // `conMapa: false` no levanta el mapa de secuencias (un FETCH 1:* por cada entrada en IDLE): al sincronizador no le hace falta.
        assert.ok(!imap.estado.comandos.some(x => /FETCH 1:\d+ \(UID\)/.test(String(x.texto))), "levantó el mapa a pesar de conMapa:false");
    } finally {
        await c.cerrar();
        await imap.cerrar();
    }
});

test("si el servidor no contesta al DONE, `vigilar` corta la conexión en vez de quedarse colgado", async () => {
    const imap = await levantarImapJuguete({ cuentas: [{ usuario: USUARIO, contrasena: "clave-de-juguete", carpetas: { INBOX: { mensajes: [] } } }] });
    const c = cliente(imap);
    try {
        await c.conectar();
        await c.abrir("INBOX");
        const vigilancia = c.vigilar({ duranteMs: 80, plazoDoneMs: 120, conMapa: false, alEmpezar: () => imap.silenciar(true) });
        const r = await Promise.race([vigilancia.then(() => "volvió", () => "volvió con error"), esperar(2_000).then(() => "colgado")]);
        assert.notEqual(r, "colgado", "una red muda dejó `vigilar` colgado para siempre");
        assert.equal(c.conectado, false, "la conexión muerta se quedó por buena");
    } finally {
        imap.silenciar(false);
        await c.cerrar();
        await imap.cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* El sincronizador: lo que se ve, y cuándo                                                                          */
/* ---------------------------------------------------------------------------------------------------------------- */

test("el correo nuevo se ve en segundos, con su evento y su aviso, una sola vez (aunque el reloj también pase)", async () => {
    // El reloj de 200 ms hace de «la pasada normal»: lo que llega por IDLE y lo que encuentra el reloj es el mismo correo.
    const s = await montar({ extra: { cadaMs: 200, vigilarMs: 25 * 60_000 } });
    try {
        s.imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n: 3, de: "Marta <marta@ejemplo.com>", asunto: "Factura" }), flags: [] });
        assert.ok(await hasta(() => s.nuevos().length >= 1, 3_000), "el correo nuevo no llegó en 3 s (la ventana del IDLE es de 25 min)");
        await esperar(700);
        const nuevos = s.nuevos();
        assert.equal(nuevos.length, 1, `hubo ${nuevos.length} eventos de correo nuevo: ${JSON.stringify(nuevos.map(e => e.datos))}`);
        assert.equal(nuevos[0].datos.ids.length, 1);
        assert.equal(nuevos[0].datos.aviso.titulo, "Marta");
        assert.equal(nuevos[0].datos.aviso.cuerpo, "Factura");
        assert.equal(s.almacen.listar({ n: 50 }).length, 3);
    } finally {
        await s.cerrar();
    }
});

test("varios correos seguidos llegan todos, cada uno avisado una sola vez", async () => {
    const s = await montar();
    try {
        for (let n = 3; n <= 7; n += 1) s.imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n }), flags: [] });
        assert.ok(await hasta(() => s.idsAvisados().length >= 5, 3_000), `solo ${s.idsAvisados().length} de 5`);
        await esperar(400);
        const ids = s.idsAvisados();
        assert.equal(ids.length, 5, `se avisaron ${ids.length} ids`);
        assert.equal(new Set(ids).size, 5, "algún correo se avisó dos veces");
        // Y los eventos son pocos: los de una ráfaga se agrupan en vez de uno por correo.
        assert.ok(s.nuevos().length <= 3, `una ráfaga de 5 hizo ${s.nuevos().length} eventos`);
        assert.equal(s.almacen.listar({ n: 50 }).length, 7);
    } finally {
        await s.cerrar();
    }
});

test("lo borrado en otro sitio (EXPUNGE) desaparece en segundos, con su evento y sin aviso", async () => {
    const s = await montar({ inicial: 3 });
    try {
        s.imap.borrar({ cuenta: USUARIO, carpeta: "INBOX", uid: 2 });
        assert.ok(await hasta(() => s.almacen.listar({ n: 50 }).length === 2, 3_000), "el correo borrado sigue en la copia");
        assert.ok(await hasta(() => s.eventos("correo_cambiado").length >= 1, 2_000), "no hubo evento de lo que cambió");
        await esperar(300);
        const cambios = s.eventos("correo_cambiado");
        assert.equal(cambios.length, 1, JSON.stringify(cambios.map(e => e.datos)));
        assert.equal(cambios[0].datos.borrados, 1);
        assert.equal(cambios[0].datos.aviso, undefined, "un borrado no puede pedir aviso al iPhone");
        assert.equal(s.nuevos().length, 0, "un borrado no es correo nuevo");
    } finally {
        await s.cerrar();
    }
});

test("lo marcado como leído o destacado en otro sitio (FETCH) se ve en segundos, con su evento", async () => {
    const s = await montar({ inicial: 2 });
    try {
        const fila = uid => s.almacen.porRutaUid(CUENTA.id, "INBOX", uid);
        assert.equal(Boolean(fila(1).destacado), false);
        s.imap.ponerFlags({ cuenta: USUARIO, carpeta: "INBOX", uid: 1, flags: ["\\Seen", "\\Flagged"] });
        s.imap.ponerFlags({ cuenta: USUARIO, carpeta: "INBOX", uid: 2, flags: [] });
        assert.ok(await hasta(() => Boolean(fila(1).destacado) && !fila(2).leido, 3_000), "las banderas no cambiaron en la copia");
        assert.ok(await hasta(() => s.eventos("correo_cambiado").length >= 1, 2_000));
        await esperar(300);
        const total = s.eventos("correo_cambiado").reduce((n, e) => n + e.datos.cambiados, 0);
        assert.equal(total, 2, JSON.stringify(s.eventos("correo_cambiado").map(e => e.datos)));
        assert.equal(s.nuevos().length, 0);
    } finally {
        await s.cerrar();
    }
});

test("si la red se cae, reconecta solo y lo que llegó mientras tanto se ve", async () => {
    const s = await montar();
    try {
        const antes = s.imap.estado.conexiones;
        s.imap.soltarSesiones();
        // Mientras la vigilancia estaba caída llega un correo: ningún IDLE lo contó, pero la pasada de la reconexión lo encuentra.
        s.imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n: 3, asunto: "Llegó con la red caída" }), flags: [] });
        assert.ok(await hasta(() => s.enIdle() === 1, 3_000), "no volvió a vigilar tras la caída");
        assert.ok(await hasta(() => s.nuevos().length >= 1, 3_000), "el correo llegado durante la caída no se vio");
        assert.ok(s.imap.estado.conexiones > antes);
        // Y la vigilancia nueva sigue viva: otro correo, otro evento.
        s.imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n: 4 }), flags: [] });
        assert.ok(await hasta(() => s.idsAvisados().length >= 2, 3_000), "tras reconectar, el IDLE nuevo no avisa");
        await esperar(300);
        assert.equal(new Set(s.idsAvisados()).size, s.idsAvisados().length, "algún aviso salió dos veces");
        assert.equal(s.idsAvisados().length, 2);
    } finally {
        await s.cerrar();
    }
});

test("si el servidor no contesta (red muda, sin cerrar), la vigilancia lo nota y reconecta", async () => {
    // IDLE de 1 s y plazo de 150 ms para el DONE: con la red muda desde que empieza el IDLE, se descubre a los ~1,2 s.
    const s = await montar({ extra: { vigilarMs: 1_000, plazoDoneMs: 150 } });
    try {
        const antes = s.imap.estado.conexiones;
        s.imap.silenciar(true);
        // Sin el plazo del DONE, la sesión muerta se quedaba esperando para siempre y no había ninguna conexión nueva: aquí se ve
        // que la vigilancia la dio por muerta sola (el intento nuevo se queda sin saludo, que para eso está mudo el juguete).
        assert.ok(await hasta(() => s.imap.estado.conexiones > antes, 4_000), "la vigilancia no dio por muerta la conexión muda");
        // Vuelve la red: las conexiones a medias se cortan y el servidor contesta otra vez.
        s.imap.silenciar(false);
        s.imap.soltarSesiones();
        s.imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n: 3 }), flags: [] });
        assert.ok(await hasta(() => s.nuevos().length >= 1, 4_000), "la vigilancia no se recuperó al volver la red");
        assert.ok(s.imap.estado.conexiones > antes, "no reconectó");
    } finally {
        s.imap.silenciar(false);
        await s.cerrar();
    }
});

test("sin el servidor, la vigilancia reintenta con una espera creciente: no martillea", async () => {
    let intentos = 0;
    let caido = false;
    const s = await montar({
        extra: { reintentoBaseMs: 100, reintentoMaxMs: 400 },
        envolver: real => ({
            ...real,
            imap: async cuenta => {
                // Solo cuenta (y rompe) lo que hace la vigilancia después de caerse; la primera pasada ya pasó.
                if (!caido) return real.imap(cuenta);
                intentos += 1;
                throw new Error("ECONNREFUSED (de juguete)");
            }
        })
    });
    try {
        caido = true;
        s.imap.soltarSesiones();
        await esperar(1_500);
        // Con espera creciente (100, 200, 400, 400…) caben unos 6 intentos en 1,5 s; a martillazos serían decenas.
        assert.ok(intentos >= 2, `ni siquiera reintentó (${intentos})`);
        assert.ok(intentos <= 9, `reintentó ${intentos} veces en 1,5 s: martillea`);
        // Vuelve el servidor: la vigilancia se recupera sola.
        caido = false;
        s.imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n: 3 }), flags: [] });
        assert.ok(await hasta(() => s.nuevos().length >= 1, 4_000), "no se recuperó al volver el servidor");
    } finally {
        await s.cerrar();
    }
});

test("un servidor que cierra al entrar en IDLE no se reconecta a martillazos", async () => {
    // Un servidor «roto»: acepta IDLE y se despide al momento. Sin espera creciente sería un bucle sin pausa.
    const s = await montar();
    try {
        const antes = s.imap.estado.conexiones;
        for (let i = 0; i < 6; i += 1) {
            s.imap.soltarSesiones();
            await esperar(60);
        }
        await esperar(400);
        // Cada caída seguida de otra sin llegar a estar estable crece la espera: no hay una conexión nueva por cada 60 ms.
        const nuevas = s.imap.estado.conexiones - antes;
        assert.ok(nuevas <= 14, `${nuevas} conexiones en menos de 1 s`);
    } finally {
        await s.cerrar();
    }
});

test("sin IDLE en el servidor, el reloj de la entrada trae el correo nuevo en segundos y una sola vez", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-sin-idle-"));
    const imap = await levantarImapJuguete({
        capacidades: ["IMAP4rev1", "UIDPLUS", "MOVE", "AUTH=XOAUTH2"],
        cuentas: [{ usuario: USUARIO, contrasena: "clave-de-juguete", carpetas: { INBOX: { mensajes: [{ fuente: mensaje({ n: 1 }), flags: ["\\Seen"] }] } } }]
    });
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta({ ...CUENTA, config: { imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: USUARIO, clave: { valor: "clave-de-juguete" } } } });
    almacen.guardarCarpeta(CUENTA.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const sincro = crearSincronizador({
        almacen, conectores, log: () => {}, ventanaDias: 3650, maxInicial: 100,
        cadaMs: 1e9, cadaGmailMs: 1e9, conIdle: true, cadaSinIdleMs: 100, agruparMs: 30, reintentoBaseMs: 40
    });
    try {
        await sincro.arrancar();
        assert.ok(await hasta(() => almacen.listar({ n: 50 }).length === 1, 3_000));
        await esperar(150);
        const desde = Math.max(0, ...almacen.eventos({ limite: 1000 }).map(e => e.id));
        imap.nuevo({ cuenta: USUARIO, carpeta: "INBOX", fuente: mensaje({ n: 2 }), flags: [] });
        const nuevos = () => almacen.eventos({ desde, limite: 100 }).filter(e => e.tipo === "correo_nuevo");
        assert.ok(await hasta(() => nuevos().length >= 1, 3_000), "sin IDLE, el correo nuevo no llegó en 3 s (el reloj es de 5 min)");
        await esperar(500);
        assert.equal(nuevos().length, 1, "el correo nuevo se avisó más de una vez");
        // Y no martillea: una vigilancia que no puede no reconecta cada 100 ms. (Una sola conexión de comprobación, y las
        // pasadas del reloj, que cuentan; pero nada de intentar el IDLE una y otra vez.)
        const idles = imap.estado.comandos.filter(x => /\bIDLE\b/i.test(String(x.texto))).length;
        assert.equal(idles, 0, `intentó IDLE ${idles} veces contra un servidor que no lo anuncia`);
    } finally {
        await sincro.parar({ esperaMs: 1_000 });
        almacen.cerrar();
        await imap.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("parar() suelta la sesión en IDLE y no deja reintentos detrás", async () => {
    const s = await montar();
    try {
        await s.sincro.parar({ esperaMs: 1_500 });
        assert.ok(await hasta(() => s.imap.estado.sesiones.size === 0, 2_000), "quedó una sesión abierta tras parar()");
        const conexiones = s.imap.estado.conexiones;
        await esperar(400);
        assert.equal(s.imap.estado.conexiones, conexiones, "siguió reconectando tras parar()");
    } finally {
        await s.cerrar();
    }
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* Gmail: se entera preguntando por su historial, y lo cuenta una sola vez                                           */
/* ---------------------------------------------------------------------------------------------------------------- */

test("Gmail: el correo nuevo y lo borrado se ven al siguiente reloj, con su evento y una sola vez", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-idle-gmail-"));
    const gmail = await levantarGmailJuguete({
        cuentas: [{ token: "t1", correo: "gmail@ejemplo.com", mensajes: [{ gid: "g1", etiquetas: ["INBOX"], fuente: mensaje({ n: 1 }) }, { gid: "g2", etiquetas: ["INBOX"], fuente: mensaje({ n: 2 }) }] }]
    });
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const cuenta = { id: "bbbb222233", correo: "gmail@ejemplo.com", tipo: "gmail", nombre: "Gmail", remitentes: [{ name: "", address: "gmail@ejemplo.com" }], config: {} };
    almacen.guardarCuenta(cuenta);
    const conectores = {
        gmail: () => clienteGmail({ token: () => "t1", base: `${gmail.url}/gmail/v1/users/me` }),
        imap: async () => { throw new Error("no"); }
    };
    const sincro = crearSincronizador({ almacen, conectores, log: () => {}, ventanaDias: 3650, maxInicial: 100, cadaMs: 1e9, cadaGmailMs: 120, conIdle: true });
    try {
        await sincro.arrancar();
        assert.ok(await hasta(() => almacen.listar({ n: 50 }).length === 2, 3_000));
        await esperar(300);
        const desde = Math.max(0, ...almacen.eventos({ limite: 1000 }).map(e => e.id));
        gmail.nuevo({ token: "t1", gid: "g3", etiquetas: ["INBOX", "UNREAD"], fuente: mensaje({ n: 3, asunto: "Llegó a Gmail" }) });
        const nuevos = () => almacen.eventos({ desde, limite: 100 }).filter(e => e.tipo === "correo_nuevo");
        assert.ok(await hasta(() => nuevos().length >= 1, 3_000), "el correo nuevo de Gmail no llegó con el reloj");
        await esperar(500);
        assert.equal(nuevos().length, 1, "el correo de Gmail se avisó más de una vez");
        gmail.quitar({ token: "t1", gid: "g1" });
        assert.ok(await hasta(() => almacen.listar({ n: 50 }).length === 2, 3_000), "el correo borrado en Gmail sigue en la copia");
        assert.ok(await hasta(() => almacen.eventos({ desde, limite: 100 }).some(e => e.tipo === "correo_cambiado"), 2_000), "lo borrado en Gmail no dejó evento");
        assert.equal(nuevos().length, 1);
    } finally {
        await sincro.parar();
        almacen.cerrar();
        await gmail.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});
