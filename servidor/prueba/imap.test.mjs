/**
 * Pruebas del cliente IMAP (`../imap.mjs`) contra el servidor de juguete (`./imap-juguete.mjs`).
 *
 * Todo va por 127.0.0.1 y por un puerto que da el sistema: aquí no se toca ningún servidor de correo de verdad.
 */
import { after, before, describe, it, test } from "node:test";
import assert from "node:assert/strict";
import { createServer as crearServidorNet } from "node:net";
import { ClienteImap, LectorRespuestas, aUtf7Modificado, deUtf7Modificado, partirDireccion } from "../imap.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";

/** Un mensaje de juguete con sus cabeceras; las tildes van a propósito, para ver que los bytes pasan enteros. */
function mensaje({ n = 1, fecha = "Mon, 1 Jan 2024 10:00:00 +0000", asunto = `Mensaje ${n}`, cuerpo = `Cuerpo del mensaje ${n}, con tildes: canción y pingüino.` } = {}) {
    return Buffer.from([
        "From: Ana <ana@x>",
        "To: servidor@x",
        `Subject: ${asunto}`,
        `Date: ${fecha}`,
        `Message-ID: <${n}@juguete>`,
        "",
        cuerpo,
        ""
    ].join("\r\n"), "utf8");
}

const CUENTA = {
    usuario: "servidor@x",
    contrasena: "secreta",
    xoauth2: "token-oa2",
    carpetas: {
        INBOX: {
            uidValidez: 7,
            mensajes: [
                { fuente: mensaje({ n: 1 }), flags: [] },
                { fuente: mensaje({ n: 2, fecha: "Wed, 14 Feb 2024 09:30:00 +0000", asunto: "Febrero" }), flags: ["\\Seen"] },
                { fuente: mensaje({ n: 3, fecha: "Fri, 3 Jan 2025 18:00:00 +0000", asunto: "Año nuevo" }), flags: ["\\Seen", "\\Flagged"] }
            ]
        },
        Archivo: { uidValidez: 2, mensajes: [{ fuente: mensaje({ n: 20, asunto: "Viejo" }), flags: [] }] }
    }
};

const crearCliente = (juguete, opciones = {}) => new ClienteImap({
    host: "127.0.0.1",
    port: juguete.puerto,
    tls: false,
    usuario: "servidor@x",
    contrasena: "secreta",
    tiempoMs: 5_000,
    ...opciones
});

/** Espera `ms` y resuelve con `valor`: sirve para que una prueba colgada no pare la suite. */
const esperar = (ms, valor) => new Promise(resolver => setTimeout(() => resolver(valor), ms));

describe("el cliente IMAP: la conexión", () => {
    let juguete;

    before(async () => {
        juguete = await levantarImapJuguete({ cuentas: [CUENTA] });
    });

    after(async () => {
        if (juguete) await juguete.cerrar();
    });

    it("conecta con LOGIN, pregunta capacidades y lista las carpetas", async () => {
        const cliente = crearCliente(juguete);
        try {
            const { capacidades, carpetas } = await cliente.conectar();
            assert.ok(capacidades instanceof Set);
            for (const capacidad of ["IMAP4REV1", "UIDPLUS", "MOVE", "CONDSTORE", "QRESYNC", "IDLE"]) {
                assert.ok(capacidades.has(capacidad), `falta la capacidad ${capacidad}`);
            }
            assert.deepEqual(carpetas.map(carpeta => carpeta.ruta).sort(), ["Archivo", "INBOX"]);
            const bandeja = carpetas.find(carpeta => carpeta.ruta === "INBOX");
            assert.equal(bandeja.nombre, "INBOX");
            assert.equal(bandeja.separador, "/");
            assert.deepEqual(bandeja.atributos, []);
            assert.deepEqual(carpetas.find(carpeta => carpeta.ruta === "Archivo").atributos, ["\\HasNoChildren"]);
            assert.equal(cliente.autenticado, true);
            // Las etiquetas de los comandos van correlativas: CAPABILITY, LOGIN y LIST.
            assert.equal(cliente.nEtiqueta, 3);
        } finally {
            await cliente.cerrar();
        }
    });

    it("se autentica con AUTHENTICATE XOAUTH2", async () => {
        const cliente = crearCliente(juguete, { xoauth2: "token-oa2", contrasena: undefined });
        try {
            const { capacidades, carpetas } = await cliente.conectar();
            assert.ok(capacidades.has("AUTH=XOAUTH2"));
            assert.equal(carpetas.length, 2);
            assert.equal(cliente.autenticado, true);
        } finally {
            await cliente.cerrar();
        }
    });

    it("con la contraseña mal da error de autenticación y lo dice", async () => {
        const cliente = crearCliente(juguete, { contrasena: "la-que-no-es" });
        try {
            await assert.rejects(cliente.conectar(), error => {
                assert.equal(error.autenticacion, true);
                assert.match(error.message, /LOGIN/);
                assert.match(error.message, /AUTHENTICATIONFAILED/);
                assert.equal(error.estado, "NO");
                return true;
            });
        } finally {
            await cliente.cerrar();
        }
    });

    it("con un token XOAUTH2 malo también da error de autenticación", async () => {
        const cliente = crearCliente(juguete, { xoauth2: "token-caducado", contrasena: undefined });
        try {
            await assert.rejects(cliente.conectar(), error => {
                assert.equal(error.autenticacion, true);
                assert.match(error.message, /AUTHENTICATE XOAUTH2/);
                return true;
            });
        } finally {
            await cliente.cerrar();
        }
    });

    it("si no hay nadie escuchando, lo dice en español y no se queda colgado", async () => {
        const cliente = new ClienteImap({ host: "127.0.0.1", port: 1, tls: false, usuario: "servidor@x", contrasena: "secreta", tiempoMs: 2_000 });
        try {
            await assert.rejects(cliente.conectar(), error => {
                assert.match(error.message, /No se pudo conectar con el servidor IMAP \(127\.0\.0\.1:1\)/);
                assert.equal(error.temporal, true);
                return true;
            });
        } finally {
            await cliente.cerrar();
        }
    });

    it("abrir una carpeta que no existe da el NO del servidor", async () => {
        const cliente = crearCliente(juguete);
        try {
            await cliente.conectar();
            await assert.rejects(cliente.abrir("NoExiste"), /NO .*NONEXISTENT/);
        } finally {
            await cliente.cerrar();
        }
    });

    it("carpetas() vuelve a preguntar y EXAMINE deja el buzón de solo lectura", async () => {
        const cliente = crearCliente(juguete);
        try {
            await cliente.conectar();
            const carpetas = await cliente.carpetas();
            assert.equal(carpetas.length, 2);
            const examen = await cliente.abrir("INBOX", { escritura: false });
            assert.equal(examen.existencia, 3);
            await assert.rejects(cliente.marcar([1], ["\\Seen"]), /READ-ONLY/);
        } finally {
            await cliente.cerrar();
        }
    });
});

describe("el cliente IMAP: el buzón", () => {
    let juguete, cliente;

    before(async () => {
        juguete = await levantarImapJuguete({ cuentas: [CUENTA] });
        cliente = crearCliente(juguete);
        await cliente.conectar();
    });

    after(async () => {
        if (cliente) await cliente.cerrar();
        if (juguete) await juguete.cerrar();
    });

    it("abre con UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ y los flags del buzón", async () => {
        const estado = await cliente.abrir("INBOX");
        assert.equal(estado.existencia, 3);
        assert.equal(estado.uidValidez, 7);
        assert.equal(estado.uidNext, 4);
        assert.equal(typeof estado.modseq, "number");
        assert.ok(estado.modseq >= 3);
        assert.equal(estado.condstore, true);
        assert.equal(estado.qresync, false);
        assert.deepEqual(estado.flags, ["\\Answered", "\\Flagged", "\\Deleted", "\\Seen", "\\Draft"]);
    });

    it("busca por UID, por SINCE y por criterio", async () => {
        assert.deepEqual(await cliente.buscar(), [1, 2, 3]);
        assert.deepEqual(await cliente.buscar({ uids: [3, 1] }), [1, 3]);
        assert.deepEqual(await cliente.buscar({ uids: "2" }), [2]);
        assert.deepEqual(await cliente.buscar({ desde: "2024-02-01" }), [2, 3]);
        assert.deepEqual(await cliente.buscar({ desde: "2025-01-01", criterio: "UNSEEN" }), []);
        assert.deepEqual(await cliente.buscar({ criterio: 'SUBJECT "Febrero"' }), [2]);
        assert.deepEqual(await cliente.buscar({ desde: "2024-01-01", criterio: "UNSEEN" }), [1]);
    });

    it("trae las cabeceras pedidas sin cambiar los flags", async () => {
        const [primero] = await cliente.traer([1], { cabeceras: ["subject", "from", "date"] });
        assert.equal(primero.uid, 1);
        assert.equal(primero.cabeceras.subject, "Mensaje 1");
        assert.equal(primero.cabeceras.from, "Ana <ana@x>");
        assert.match(primero.cabeceras.date, /^Mon, 1 Jan 2024/);
        assert.equal(primero.fuente, null);
        assert.deepEqual(primero.flags, []);
        assert.ok(primero.tamano > 0);
        // BODY.PEEK no marca el mensaje como leído.
        const carpeta = juguete.estado.cuentas[0].carpetas.get("INBOX");
        assert.deepEqual(carpeta.mensajes[0].flags, []);
        const [segundo] = await cliente.traer([1], { cabeceras: ["subject"] });
        assert.equal(segundo.cabeceras.subject, "Mensaje 1");
        assert.equal(segundo.cabeceras.from, undefined);
    });

    it("trae la fuente entera tal cual, byte a byte", async () => {
        const [traido] = await cliente.traer([2], { fuente: true, cabeceras: ["subject"] });
        assert.ok(Buffer.isBuffer(traido.fuente));
        assert.deepEqual(traido.fuente, mensaje({ n: 2, fecha: "Wed, 14 Feb 2024 09:30:00 +0000", asunto: "Febrero" }));
        assert.equal(traido.cabeceras.subject, "Febrero");
        assert.deepEqual(traido.flags, ["\\Seen"]);
        const entero = await cliente.fuente(3);
        assert.deepEqual(entero, mensaje({ n: 3, fecha: "Fri, 3 Jan 2025 18:00:00 +0000", asunto: "Año nuevo" }));
        await assert.rejects(cliente.fuente(99), /UID 99/);
    });

    it("trae varios de una vez y devuelve todos con su UID", async () => {
        const traidos = await cliente.traer([3, 1], { fuente: true });
        assert.deepEqual(traidos.map(correo => correo.uid), [1, 3]);
        assert.deepEqual(traidos[1].fuente, mensaje({ n: 3, fecha: "Fri, 3 Jan 2025 18:00:00 +0000", asunto: "Año nuevo" }));
        assert.deepEqual(await cliente.traer([]), []);
    });

    it("STORE pone y quita flags, y acepta los nombres sin barra", async () => {
        await cliente.marcar([1], ["\\Flagged"]);
        assert.match(juguete.estado.comandos.at(-1).texto, /\+FLAGS\.SILENT \(\\Flagged\)/);
        let [primero] = await cliente.traer([1]);
        assert.deepEqual(primero.flags, ["\\Flagged"]);
        await cliente.marcar([1], ["flagged"], { poner: false });
        [primero] = await cliente.traer([1]);
        assert.deepEqual(primero.flags, []);
        await cliente.marcar([1], ["seen", "$Etiqueta"]);
        [primero] = await cliente.traer([1]);
        assert.deepEqual(primero.flags, ["\\Seen", "$Etiqueta"]);
        assert.equal(await cliente.marcar([], ["\\Seen"]), true);
    });

    it("APPEND añade el mensaje y devuelve el UID con UIDPLUS", async () => {
        const nuevo = mensaje({ n: 9, fecha: "Sun, 5 Jan 2025 08:00:00 +0000", asunto: "Recién llegado" });
        const uid = await cliente.anadir("INBOX", nuevo, ["\\Seen"]);
        assert.equal(uid, 4);
        assert.deepEqual(await cliente.fuente(uid), nuevo);
        const estado = await cliente.abrir("INBOX");
        assert.equal(estado.existencia, 4);
        assert.equal(estado.uidNext, 5);
    });

    it("COPY copia a otra carpeta y devuelve el COPYUID", async () => {
        const copia = await cliente.copiar([2], "Archivo");
        assert.equal(copia.uidValidez, 2);
        assert.deepEqual(copia.origen, [2]);
        assert.equal(copia.destino.length, 1);
        await cliente.abrir("Archivo");
        const uids = await cliente.buscar({ criterio: 'SUBJECT "Febrero"' });
        assert.deepEqual(uids, copia.destino);
        assert.deepEqual(await cliente.fuente(uids[0]), mensaje({ n: 2, fecha: "Wed, 14 Feb 2024 09:30:00 +0000", asunto: "Febrero" }));
        // en INBOX sigue estando
        await cliente.abrir("INBOX");
        assert.ok((await cliente.buscar()).includes(2));
    });

    it("MOVE se lleva el mensaje a la otra carpeta", async () => {
        const movido = await cliente.mover([1], "Archivo");
        assert.deepEqual(movido.origen, [1]);
        assert.ok(!(await cliente.buscar()).includes(1));
        await cliente.abrir("Archivo");
        assert.ok((await cliente.buscar()).includes(movido.destino[0]));
        await cliente.abrir("INBOX");
    });

    it("borrar marca \\Deleted y expurga de verdad", async () => {
        await cliente.borrar([3]);
        assert.ok(!(await cliente.buscar()).includes(3));
        await assert.rejects(cliente.fuente(3), /UID 3/);
        assert.deepEqual(await cliente.buscar(), [2, 4]);
        assert.equal(await cliente.borrar([]), true);
    });
});

describe("el cliente IMAP: traer por lotes", () => {
    let juguete, cliente;
    const GRANDE = Array.from({ length: 60 }, (valor, indice) => ({ fuente: mensaje({ n: indice + 1 }), flags: [] }));

    before(async () => {
        juguete = await levantarImapJuguete({ cuentas: [{ ...CUENTA, carpetas: { Grande: { uidValidez: 3, mensajes: GRANDE } } }] });
        cliente = crearCliente(juguete);
        await cliente.conectar();
        await cliente.abrir("Grande");
    });

    after(async () => {
        if (cliente) await cliente.cerrar();
        if (juguete) await juguete.cerrar();
    });

    it("parte los 60 UID en dos FETCH de 50 y no pierde ni uno", async () => {
        const antes = juguete.estado.comandos.length;
        const traidos = await cliente.traer(Array.from({ length: 60 }, (valor, indice) => indice + 1), { cabeceras: ["subject"] });
        const fetch = juguete.estado.comandos.slice(antes).filter(comando => comando.nombre === "FETCH" && comando.uid);
        assert.equal(fetch.length, 2);
        assert.equal(traidos.length, 60);
        assert.deepEqual(traidos.map(correo => correo.uid), Array.from({ length: 60 }, (valor, indice) => indice + 1));
        assert.equal(traidos[59].cabeceras.subject, "Mensaje 60");
        assert.ok(traidos.every(correo => correo.cabeceras.subject));
    });
});

describe("el cliente IMAP: IDLE", () => {
    let juguete, cliente;

    before(async () => {
        juguete = await levantarImapJuguete({ cuentas: [CUENTA] });
        cliente = crearCliente(juguete);
        await cliente.conectar();
        await cliente.abrir("INBOX");
    });

    after(async () => {
        if (cliente) await cliente.cerrar();
        if (juguete) await juguete.cerrar();
    });

    it("recibe un mensaje nuevo y para con DONE", async () => {
        const vigilancia = cliente.vigilar({
            duranteMs: 4_000,
            alEmpezar: () => {
                setTimeout(() => juguete.nuevo({ cuenta: "servidor@x", carpeta: "INBOX", fuente: mensaje({ n: 30, asunto: "Llegó por IDLE" }), flags: [] }), 10);
                setTimeout(() => cliente.pararVigilancia(), 120);
            }
        });
        const eventos = await Promise.race([vigilancia, esperar(1_000, "se ha quedado colgada")]);
        assert.notEqual(eventos, "se ha quedado colgada", "vigilar no ha vuelto al mandar DONE");
        assert.deepEqual(eventos, [{ tipo: "existe", n: 4 }]);
        assert.equal(cliente.existencia, 4);
        // Lo que llegó se puede traer con el cliente de siempre.
        assert.deepEqual(await cliente.buscar({ criterio: 'SUBJECT "Llegó por IDLE"' }), [4]);
    });

    it("sin nada nuevo y con el reloj en corto devuelve una lista vacía", async () => {
        const eventos = await cliente.vigilar({ duranteMs: 60 });
        assert.deepEqual(eventos, []);
    });

    it("traduce el EXPUNGE de otra sesión a UID (sin QRESYNC, con el mapa)", async () => {
        const otro = crearCliente(juguete);
        try {
            await otro.conectar();
            const vigilancia = cliente.vigilar({
                duranteMs: 4_000,
                alEmpezar: () => {
                    setTimeout(async () => {
                        await otro.abrir("INBOX");
                        await otro.borrar([2]);
                        cliente.pararVigilancia();
                    }, 10);
                }
            });
            const eventos = await Promise.race([vigilancia, esperar(1_000, "colgada")]);
            assert.notEqual(eventos, "colgada", "la vigilancia no ha vuelto");
            assert.deepEqual(eventos, [{ tipo: "expunge", uids: [2] }]);
        } finally {
            await otro.cerrar();
        }
    });

    it("si el servidor se va en plena vigilancia, devuelve lo que haya en vez de reventar", async () => {
        const suyo = await levantarImapJuguete({ cuentas: [CUENTA] });
        const cliente2 = crearCliente(suyo);
        try {
            await cliente2.conectar();
            await cliente2.abrir("INBOX");
            const vigilancia = cliente2.vigilar({ duranteMs: 5_000, alEmpezar: () => setTimeout(() => suyo.cerrar(), 20) });
            const eventos = await Promise.race([vigilancia, esperar(1_000, "colgada")]);
            assert.notEqual(eventos, "colgada", "la vigilancia no ha vuelto al caerse el servidor");
            assert.deepEqual(eventos, []);
            assert.equal(cliente2.conectado, false);
            await assert.rejects(cliente2.buscar(), /no está conectado/);
        } finally {
            await cliente2.cerrar();
            await suyo.cerrar();
        }
    });

    it("sin IDLE en el servidor, vigilar lo dice en vez de esperar para siempre", async () => {
        const mudo = await levantarImapJuguete({ cuentas: [CUENTA], capacidades: ["IMAP4rev1", "UIDPLUS"] });
        const sinIdle = crearCliente(mudo);
        try {
            await sinIdle.conectar();
            await sinIdle.abrir("INBOX");
            await assert.rejects(sinIdle.vigilar(), /no anuncia IDLE/);
            sinIdle.pararVigilancia(); // sin vigilancia no hace nada y no revienta
        } finally {
            await sinIdle.cerrar();
            await mudo.cerrar();
        }
    });
});

describe("el cliente IMAP: CONDSTORE, QRESYNC y repliegues", () => {
    it("QRESYNC: al reabrir trae los VANISHED de lo que se borró mientras no estaba", async () => {
        const juguete = await levantarImapJuguete({ cuentas: [CUENTA] });
        const cliente = crearCliente(juguete);
        const otro = crearCliente(juguete);
        try {
            await cliente.conectar();
            await otro.conectar();
            const primera = await cliente.abrir("INBOX");
            assert.equal(primera.qresync, false);
            assert.ok(primera.modseq > 0);

            await otro.abrir("INBOX");
            await otro.borrar([2]);

            const segunda = await cliente.abrir("INBOX");
            assert.equal(segunda.qresync, true);
            assert.equal(segunda.condstore, true);
            assert.deepEqual(segunda.desaparecidos, [2]);
            assert.equal(segunda.existencia, 2);
            assert.ok(segunda.modseq > primera.modseq);
        } finally {
            await cliente.cerrar();
            await otro.cerrar();
            await juguete.cerrar();
        }
    });

    it("QRESYNC: en IDLE el expurgo llega como VANISHED y sale con su UID", async () => {
        const juguete = await levantarImapJuguete({ cuentas: [CUENTA] });
        const cliente = crearCliente(juguete);
        const otro = crearCliente(juguete);
        try {
            await cliente.conectar();
            await otro.conectar();
            await cliente.abrir("INBOX");
            const segunda = await cliente.abrir("INBOX");
            assert.equal(segunda.qresync, true);

            const vigilancia = cliente.vigilar({
                duranteMs: 4_000,
                alEmpezar: () => {
                    setTimeout(async () => {
                        await otro.abrir("INBOX");
                        await otro.borrar([3]);
                        cliente.pararVigilancia();
                    }, 10);
                }
            });
            const eventos = await Promise.race([vigilancia, esperar(1_000, "colgada")]);
            assert.notEqual(eventos, "colgada", "la vigilancia no ha vuelto");
            assert.deepEqual(eventos, [{ tipo: "expunge", uids: [3] }]);
        } finally {
            await cliente.cerrar();
            await otro.cerrar();
            await juguete.cerrar();
        }
    });

    it("sin MOVE ni CONDSTORE: abre sin modseq y mueve con COPY, \\Deleted y EXPUNGE", async () => {
        const juguete = await levantarImapJuguete({ cuentas: [CUENTA], capacidades: ["IMAP4rev1", "UIDPLUS"] });
        const cliente = crearCliente(juguete);
        try {
            await cliente.conectar();
            const estado = await cliente.abrir("INBOX");
            assert.equal(estado.condstore, false);
            assert.equal(estado.modseq, null);
            assert.equal(estado.qresync, false);
            const movido = await cliente.mover([3], "Archivo");
            assert.deepEqual(movido.origen, [3]);
            assert.deepEqual(await cliente.buscar(), [1, 2]);
            const comandos = juguete.estado.comandos.map(comando => comando.texto);
            assert.ok(comandos.some(texto => /^A\d+ UID COPY 3 "Archivo"$/.test(texto)), "no ha copiado");
            assert.ok(comandos.some(texto => /^A\d+ UID STORE 3 \+FLAGS\.SILENT \(\\Deleted\)$/.test(texto)), "no ha marcado \\Deleted");
            assert.ok(comandos.some(texto => /^A\d+ UID EXPUNGE 3$/.test(texto)), "no ha expurgado con UID");
        } finally {
            await cliente.cerrar();
            await juguete.cerrar();
        }
    });

    it("sin UIDPLUS ni MOVE: se repliega a EXPUNGE a secas y lo avisa por el log", async () => {
        const juguete = await levantarImapJuguete({ cuentas: [CUENTA], capacidades: ["IMAP4rev1"] });
        const registro = [];
        const cliente = crearCliente(juguete, { log: linea => registro.push(linea) });
        try {
            await cliente.conectar();
            await cliente.abrir("INBOX");
            await cliente.borrar([1]);
            const comandos = juguete.estado.comandos.map(comando => comando.texto);
            assert.ok(comandos.some(texto => /^A\d+ EXPUNGE$/.test(texto)), "no ha expurgado con EXPUNGE a secas");
            assert.ok(!comandos.some(texto => /^A\d+ UID EXPUNGE/.test(texto)));
            assert.deepEqual(await cliente.buscar(), [2, 3]);
            assert.ok(registro.some(linea => /sin UIDPLUS/.test(linea)));
            const anadido = await cliente.anadir("INBOX", mensaje({ n: 40 }));
            assert.equal(anadido, null); // sin UIDPLUS no hay APPENDUID que devolver
        } finally {
            await cliente.cerrar();
            await juguete.cerrar();
        }
    });
});

describe("el cliente IMAP: detalles que importan", () => {
    let juguete, cliente;

    before(async () => {
        juguete = await levantarImapJuguete({ cuentas: [CUENTA] });
    });

    after(async () => {
        if (juguete) await juguete.cerrar();
    });

    it("no mete la contraseña en el log", async () => {
        const registro = [];
        const conLog = crearCliente(juguete, { contrasena: "contraseña-secreta", log: linea => registro.push(linea) });
        try {
            await assert.rejects(conLog.conectar(), /AUTHENTICATIONFAILED/);
        } finally {
            await conLog.cerrar();
        }
        assert.ok(registro.some(linea => /^→ A2 LOGIN "servidor@x" "\*\*\*"$/.test(linea)), registro.join("\n"));
        assert.ok(!registro.some(linea => linea.includes("contraseña-secreta")), "la contraseña ha acabado en el log");
    });

    it("un mensaje vacío (literal de cero bytes) va y vuelve", async () => {
        cliente = crearCliente(juguete);
        try {
            await cliente.conectar();
            await cliente.abrir("INBOX");
            const uid = await cliente.anadir("INBOX", Buffer.alloc(0));
            assert.equal(typeof uid, "number");
            const entero = await cliente.fuente(uid);
            assert.ok(Buffer.isBuffer(entero));
            assert.equal(entero.length, 0);
            const [traido] = await cliente.traer([uid], { fuente: true, cabeceras: ["subject"] });
            assert.equal(traido.tamano, 0);
            assert.deepEqual(traido.cabeceras, {});
            assert.equal(traido.fuente.length, 0);
        } finally {
            await cliente.cerrar();
        }
    });

    it("acepta rangos de UID en buscar y en traer", async () => {
        cliente = crearCliente(juguete);
        try {
            await cliente.conectar();
            await cliente.abrir("INBOX");
            assert.deepEqual(await cliente.buscar({ uids: "1:2" }), [1, 2]);
            const traidos = await cliente.traer("2:3", { cabeceras: ["subject"] });
            assert.deepEqual(traidos.map(correo => correo.uid), [2, 3]);
        } finally {
            await cliente.cerrar();
        }
    });
});

describe("partirDireccion y los nombres de buzón en UTF-7", () => {
    it("parte una dirección con nombre, con comillas y sin nada", () => {
        assert.deepEqual(partirDireccion("Ana <ana@x>"), { nombre: "Ana", correo: "ana@x" });
        assert.deepEqual(partirDireccion('"Pérez, Ana" <ana.perez@x>'), { nombre: "Pérez, Ana", correo: "ana.perez@x" });
        assert.deepEqual(partirDireccion("<ana@x>"), { nombre: "", correo: "ana@x" });
        assert.deepEqual(partirDireccion("ana@x"), { nombre: "", correo: "ana@x" });
        assert.deepEqual(partirDireccion("  ana@x  "), { nombre: "", correo: "ana@x" });
        assert.deepEqual(partirDireccion("Ana (la jefa) <ana@x>"), { nombre: "Ana", correo: "ana@x" });
        assert.deepEqual(partirDireccion('"Ana \\"Anita\\" Pérez" <ana@x>'), { nombre: 'Ana "Anita" Pérez', correo: "ana@x" });
        assert.deepEqual(partirDireccion(""), { nombre: "", correo: "" });
        assert.deepEqual(partirDireccion(null), { nombre: "", correo: "" });
    });

    it("el UTF-7 modificado deja el ASCII igual y vuelve de ida y vuelta", () => {
        assert.equal(aUtf7Modificado("INBOX"), "INBOX");
        assert.equal(aUtf7Modificado("[Gmail]/Sent Mail"), "[Gmail]/Sent Mail");
        assert.equal(aUtf7Modificado("A & B"), "A &- B");
        assert.equal(deUtf7Modificado("AT&T"), "AT&T");
        const conTildes = "Enviados/Enviados ñandú";
        const codificado = aUtf7Modificado(conTildes);
        assert.ok(codificado.includes("&"), `no ha codificado nada: ${codificado}`);
        assert.equal(codificado, "Enviados/Enviados &APE-and&APo-");
        assert.equal(deUtf7Modificado(codificado), conTildes);
        assert.equal(deUtf7Modificado(codificado), conTildes);
    });

    it("un nombre con tildes viaja como UTF-7 y el juguete lo devuelve en UTF-8", async () => {
        const ruta = "Enviados/ñandú";
        const juguete = await levantarImapJuguete({ cuentas: [{ ...CUENTA, carpetas: { [ruta]: { uidValidez: 9, mensajes: [{ fuente: mensaje({ n: 50 }), flags: [] }] } } }] });
        const cliente = crearCliente(juguete);
        try {
            await cliente.conectar();
            const carpetas = await cliente.carpetas();
            assert.ok(carpetas.some(carpeta => carpeta.ruta === ruta), `no está ${ruta} en ${carpetas.map(carpeta => carpeta.ruta)}`);
            const estado = await cliente.abrir(ruta);
            assert.equal(estado.existencia, 1);
            assert.deepEqual(await cliente.buscar(), [1]);
            const seleccion = juguete.estado.comandos.find(comando => /^A\d+ SELECT /.test(comando.texto));
            assert.ok(seleccion.texto.includes(aUtf7Modificado(ruta)), `el SELECT no fue en UTF-7: ${seleccion.texto}`);
        } finally {
            await cliente.cerrar();
            await juguete.cerrar();
        }
    });
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* Los cuatro de IMAP de la auditoría del 2026-11-30                                                                  */
/* ---------------------------------------------------------------------------------------------------------------- */

test("el lector de IMAP no copia el buffer en cada trozo: un literal grande llega entero y sin tardar", () => {
    const respuestas = [];
    const lector = new LectorRespuestas(
        { on: () => { } },
        { alRespuesta: r => respuestas.push(r), alCerrar: () => { }, alError: () => { } }
    );
    // Un `FETCH` con un literal de 8 MB, en trozos de 4 KB como los que llegan por el socket. Con `Buffer.concat` en cada `data`
    // se copiaba el buffer entero mil veces (hasta 16 GB movidos); así solo se copia el literal, una vez.
    const tamano = 8 * 1024 * 1024;
    lector.empujar(Buffer.from(`* 1 FETCH (UID 7 BODY[] {${tamano}}\r\n`, "utf8"));
    const cuerpo = Buffer.alloc(tamano, 0x61);
    const trozo = 4096;
    const comienzo = Date.now();
    for (let i = 0; i < tamano; i += trozo) lector.empujar(cuerpo.subarray(i, i + trozo));
    lector.empujar(Buffer.from(")\r\n", "utf8"));
    const ms = Date.now() - comienzo;
    assert.equal(respuestas.length, 1, "no salió la respuesta del FETCH");
    assert.equal(respuestas[0].literales.length, 1);
    assert.equal(respuestas[0].literales[0].length, tamano, "el literal no llegó entero");
    assert.equal(respuestas[0].literales[0].subarray(0, 3).toString(), "aaa");
    // El texto conserva la marca del literal y la línea que lo cierra (sin los saltos, como siempre); los bytes van en `literales`.
    assert.equal(respuestas[0].texto, `* 1 FETCH (UID 7 BODY[] {${tamano}})`);
    assert.ok(ms < 1_000, `tardó ${ms} ms (tiene que ser lineal)`);
    // Y las líneas se parten igual: dos respuestas y una línea a medias al final.
    const dos = [];
    const otro = new LectorRespuestas(
        { on: () => { } },
        { alRespuesta: r => dos.push(r.texto), alCerrar: () => { }, alError: () => { } }
    );
    otro.empujar(Buffer.from("* 1 OK primero\r\n* 2 OK seg", "utf8"));
    otro.empujar(Buffer.from("undo\r\n", "utf8"));
    assert.deepEqual(dos, ["* 1 OK primero", "* 2 OK segundo"]);
});

test("una conexión IMAP que no contesta al connect no se queda colgada", async () => {
    // Acepta el TCP y no manda el saludo TLS: sin plazo, `conectar()` se quedaba esperando para siempre.
    const servidor = crearServidorNet(() => { });
    await new Promise(r => servidor.listen(0, "127.0.0.1", r));
    const puerto = servidor.address().port;
    try {
        const cliente = new ClienteImap({ host: "127.0.0.1", port: puerto, tls: true, tiempoMs: 150, usuario: "x", contrasena: "y" });
        const comienzo = Date.now();
        await assert.rejects(() => cliente.conectar(), /no aceptó la conexión/);
        const ms = Date.now() - comienzo;
        assert.ok(ms < 3_000, `tardó ${ms} ms en rendirse`);
    } finally {
        servidor.close();
        servidor.closeAllConnections?.();
    }
});

test("parar() suelta el IDLE (DONE) y cierra la sesión con LOGOUT", async () => {
    const { crearSincronizador } = await import("../sincronizador.mjs");
    const { abrirAlmacen } = await import("../almacen.mjs");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const carpeta = mkdtempSync(join(tmpdir(), "correo-parar-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => { } });
    const hechos = [];
    let soltar = null;
    const imap = {
        capacidades: new Set(["IDLE"]),
        async carpetas() { return []; },
        async abrir() { return { uidValidez: 1, uidNext: 1 }; },
        async buscar() { return []; },
        async traer() { return []; },
        async vigilar() {
            hechos.push("IDLE");
            await new Promise(resolver => { soltar = resolver; });
            return [];
        },
        pararVigilancia() { hechos.push("DONE"); soltar?.(); },
        async cerrar() { hechos.push("LOGOUT"); }
    };
    almacen.guardarCuenta({ id: "aaaa111122", correo: "ana@imap.example", tipo: "imap", nombre: "IMAP", remitentes: [{ name: "", address: "ana@imap.example" }], config: {} });
    const sincro = crearSincronizador({
        almacen, conectores: { imap: async () => imap }, log: () => { },
        ventanaDias: 180, maxInicial: 100, conIdle: true, cadaMs: 1e9, cadaGmailMs: 1e9
    });
    try {
        await sincro.arrancar();
        for (let i = 0; i < 100 && !hechos.includes("IDLE"); i += 1) await new Promise(r => setTimeout(r, 10));
        assert.ok(hechos.includes("IDLE"), `no llegó a vigilar: ${JSON.stringify(hechos)}`);
        await sincro.parar();
        // La pasada inicial abre su propia sesión y la cierra (LOGOUT) mientras la vigilancia ya está en IDLE; lo que importa es
        // lo que pasa al parar: primero se suelta el IDLE (DONE) y después el LOGOUT de esa sesión.
        const desdeDone = hechos.slice(hechos.indexOf("DONE"));
        assert.ok(hechos.indexOf("DONE") > hechos.indexOf("IDLE"), `DONE antes del IDLE: ${JSON.stringify(hechos)}`);
        assert.deepEqual(desdeDone, ["DONE", "LOGOUT"], `no se soltó la sesión como toca: ${JSON.stringify(hechos)}`);
    } finally {
        almacen.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});
