// Pruebas del cliente SMTP (`smtp.mjs`) contra el servidor de juguete de `smtp-juguete.mjs`: envío con acentos y
// puntos al principio de línea, varios destinatarios, AUTH PLAIN/LOGIN/XOAUTH2, contraseña mala, servidor caído,
// rechazos 5xx, caída a HELO, SIZE y STARTTLS. Nada sale de la máquina: todo va por 127.0.0.1.
//
//   env -u LD_LIBRARY_PATH node --test hosts/servidor/correo-servidor/prueba/
import { test } from "node:test";
import assert from "node:assert/strict";
import { ClienteSmtp } from "../smtp.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

/** Levanta el juguete, presta clientes ya apuntados a él y, pase lo que pase, cierra todo al acabar. */
async function enMarcha(opciones, prueba) {
    const juguete = await levantarSmtpJuguete(opciones);
    const clientes = [];
    const cliente = (extra = {}) => {
        const creado = new ClienteSmtp({ host: "127.0.0.1", port: juguete.puerto, tls: false, tiempoMs: 2000, ...extra });
        clientes.push(creado);
        return creado;
    };
    try {
        return await prueba({ juguete, cliente });
    } finally {
        for (const creado of clientes) await creado.cerrar();
        await juguete.cerrar();
    }
}

/** Un mensaje de verdad, con acentos (bytes UTF-8) y renglones que empiezan por punto. */
const MENSAJE = [
    "From: Ana <ana@ejemplo.test>",
    "To: Beto <beto@ejemplo.test>",
    "Subject: =?UTF-8?Q?Ca=C3=B1=C3=B3n?=",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Hola, Beto:",
    "",
    ".esto empieza por punto y no es el final",
    "..esto por dos puntos",
    "Un saludo desde León: ñandú, jamón y cañón.",
    ""
].join("\r\n");

test("un envío correcto llega entero: acentos, varias líneas y puntos al principio", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        const resultado = await cliente().enviar({
            de: "Ana <ana@ejemplo.test>",
            para: ["Beto <beto@ejemplo.test>"],
            fuente: Buffer.from(MENSAJE, "utf8")
        });
        assert.deepEqual(resultado.aceptados, ["beto@ejemplo.test"]);
        assert.deepEqual(resultado.rechazados, []);
        assert.match(resultado.respuesta, /encolado como juguete-1/);

        assert.equal(juguete.recibidos.length, 1);
        const recibido = juguete.recibidos[0];
        assert.equal(recibido.de, "ana@ejemplo.test");
        assert.deepEqual(recibido.para, ["beto@ejemplo.test"]);
        // Byte a byte: los puntos de más se quitan y los acentos llegan como UTF-8.
        assert.deepEqual(recibido.fuente, Buffer.from(MENSAJE, "utf8"));
        assert.equal(juguete.comandos.some(comando => comando.startsWith("EHLO ")), true);
    });
});

test("el mensaje se anuncia con SIZE y BODY=8BITMIME cuando lleva acentos", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        await cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: MENSAJE });
        const sobre = juguete.comandos.find(comando => comando.startsWith("MAIL FROM:"));
        assert.equal(sobre, `MAIL FROM:<ana@ejemplo.test> SIZE=${Buffer.byteLength(MENSAJE, "utf8")} BODY=8BITMIME`);
    });
});

test("sin bytes de ocho bits no se pide 8BITMIME", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        const simple = "Subject: hola\r\n\r\nSolo ASCII.\r\n";
        await cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: simple });
        const sobre = juguete.comandos.find(comando => comando.startsWith("MAIL FROM:"));
        assert.equal(sobre, `MAIL FROM:<ana@ejemplo.test> SIZE=${Buffer.byteLength(simple, "utf8")}`);
    });
});

test("varios destinatarios: los buenos reciben y el rechazado sale aparte", async () => {
    await enMarcha({ rechazarDestinatarios: ["malo@ejemplo.test"] }, async ({ juguete, cliente }) => {
        const resultado = await cliente().enviar({
            de: "ana@ejemplo.test",
            para: ["uno@ejemplo.test", "malo@ejemplo.test", "dos@ejemplo.test", "uno@ejemplo.test"],
            fuente: "Subject: varios\r\n\r\nHola a todos.\r\n"
        });
        assert.deepEqual(resultado.aceptados, ["uno@ejemplo.test", "dos@ejemplo.test"]);
        assert.equal(resultado.rechazados.length, 1);
        const rechazo = resultado.rechazados[0];
        assert.equal(rechazo.correo, "malo@ejemplo.test");
        assert.equal(rechazo.codigo, 550);
        assert.equal(rechazo.temporal, false);
        assert.match(rechazo.motivo, /buzón rechazado/);
        assert.deepEqual(juguete.recibidos[0].para, ["uno@ejemplo.test", "dos@ejemplo.test"]);
    });
});

test("AUTH PLAIN con usuario y contraseña", async () => {
    await enMarcha({ usuarios: { "ana@ejemplo.test:secreta": true } }, async ({ juguete, cliente }) => {
        const correo = cliente({ usuario: "ana@ejemplo.test", contrasena: "secreta" });
        const resultado = await correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: MENSAJE });
        assert.deepEqual(resultado.aceptados, ["beto@ejemplo.test"]);
        assert.ok(juguete.comandos.includes("AUTH PLAIN"), `comandos: ${juguete.comandos.join(" | ")}`);
        assert.equal(juguete.recibidos[0].autenticado, "ana@ejemplo.test");
    });
});

test("AUTH LOGIN cuando el servidor no anuncia PLAIN", async () => {
    await enMarcha({ usuarios: { ana: "secreta" }, mecanismos: ["LOGIN"] }, async ({ juguete, cliente }) => {
        await cliente({ usuario: "ana", contrasena: "secreta" }).enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" });
        assert.ok(juguete.comandos.includes("AUTH LOGIN"));
        assert.equal(juguete.comandos.filter(comando => comando === "credencial").length, 2);
        assert.equal(juguete.recibidos[0].autenticado, "ana");
    });
});

test("AUTH XOAUTH2 con token", async () => {
    await enMarcha({ mecanismos: ["XOAUTH2"], xoauth2: { "ana@ejemplo.test": "token-de-prueba" } }, async ({ juguete, cliente }) => {
        await cliente({ usuario: "ana@ejemplo.test", xoauth2: "token-de-prueba" }).enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" });
        assert.ok(juguete.comandos.includes("AUTH XOAUTH2"));
        assert.equal(juguete.recibidos[0].autenticado, "ana@ejemplo.test");
    });
});

test("un token OAuth2 caducado cierra el reto 334 y da error de autenticación", async () => {
    await enMarcha({ mecanismos: ["XOAUTH2"], xoauth2: { "ana@ejemplo.test": "token-bueno" } }, async ({ juguete, cliente }) => {
        const correo = cliente({ usuario: "ana@ejemplo.test", xoauth2: "token-caducado" });
        await assert.rejects(
            () => correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" }),
            error => {
                assert.equal(error.autenticacion, true);
                assert.equal(error.temporal, false);
                assert.equal(error.codigo, 535);
                assert.match(error.message, /Token inválido o caducado/);
                return true;
            }
        );
        // El cliente ha mandado la línea vacía para que el servidor dijera el 535 de verdad.
        assert.equal(juguete.comandos.filter(comando => comando === "credencial").length, 1);
        assert.equal(juguete.recibidos.length, 0);
    });
});

test("contraseña mala: error de autenticación y no se insiste con otro mecanismo", async () => {
    await enMarcha({ usuarios: { "ana@ejemplo.test:secreta": true } }, async ({ juguete, cliente }) => {
        const correo = cliente({ usuario: "ana@ejemplo.test", contrasena: "no-es-esta" });
        await assert.rejects(
            () => correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" }),
            error => {
                assert.equal(error.autenticacion, true);
                assert.equal(error.temporal, false);
                assert.equal(error.codigo, 535);
                assert.match(error.message, /535 5\.7\.8/);
                return true;
            }
        );
        assert.equal(juguete.comandos.filter(comando => comando.startsWith("AUTH ")).length, 1);
        assert.equal(juguete.recibidos.length, 0);
    });
});

test("sin credenciales no se manda ningún AUTH", async () => {
    await enMarcha({ sinAuth: true }, async ({ juguete, cliente }) => {
        const resultado = await cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" });
        assert.deepEqual(resultado.aceptados, ["beto@ejemplo.test"]);
        assert.equal(juguete.comandos.some(comando => comando.startsWith("AUTH")), false);
        assert.equal(juguete.recibidos[0].autenticado, null);
    });
});

test("el servidor caído da error temporal, también para un cliente nuevo", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        const correo = cliente();
        await correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: uno\r\n\r\nUno.\r\n" });
        await juguete.caido(true);
        await assert.rejects(
            () => correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: dos\r\n\r\nDos.\r\n" }),
            error => {
                assert.equal(error.temporal, true);
                return true;
            }
        );
        const recienLlegado = cliente();
        await assert.rejects(
            () => recienLlegado.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: tres\r\n\r\nTres.\r\n" }),
            error => {
                assert.equal(error.temporal, true);
                return true;
            }
        );
        // Y cuando vuelve, el mismo cliente sirve otra vez.
        await juguete.caido(false);
        await correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: cuatro\r\n\r\nCuatro.\r\n" });
        assert.equal(juguete.recibidos.length, 2);
    });
});

test("un 5xx al DATA es un error permanente", async () => {
    await enMarcha({ rechazar: true }, async ({ juguete, cliente }) => {
        await assert.rejects(
            () => cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" }),
            error => {
                assert.equal(error.temporal, false);
                assert.equal(error.codigo, 554);
                assert.match(error.message, /554 5\.7\.1/);
                return true;
            }
        );
        assert.equal(juguete.recibidos.length, 0);
    });
});

test("un 5xx después del punto también es permanente", async () => {
    await enMarcha({ rechazarContenido: true }, async ({ juguete, cliente }) => {
        await assert.rejects(
            () => cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" }),
            error => {
                assert.equal(error.temporal, false);
                assert.equal(error.codigo, 554);
                assert.match(error.message, /Contenido rechazado/);
                return true;
            }
        );
        assert.equal(juguete.recibidos.length, 0);
    });
});

test("si el servidor no entiende EHLO se sigue con HELO", async () => {
    await enMarcha({ soloHelo: true, sinAuth: true }, async ({ juguete, cliente }) => {
        const resultado = await cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" });
        assert.deepEqual(resultado.aceptados, ["beto@ejemplo.test"]);
        assert.match(juguete.comandos[0], /^EHLO /);
        assert.match(juguete.comandos[1], /^HELO /);
        assert.deepEqual(juguete.recibidos[0].fuente, Buffer.from("Subject: x\r\n\r\nHola.\r\n", "utf8"));
    });
});

test("con HELO y credenciales se avisa de que no hay AUTH, sin mandar la contraseña", async () => {
    await enMarcha({ soloHelo: true, usuarios: { ana: "secreta" } }, async ({ juguete, cliente }) => {
        const correo = cliente({ usuario: "ana", contrasena: "secreta" });
        await assert.rejects(
            () => correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" }),
            error => {
                assert.equal(error.autenticacion, true);
                assert.match(error.message, /no anuncia AUTH/);
                return true;
            }
        );
        assert.equal(juguete.comandos.some(comando => comando.startsWith("AUTH") || comando.startsWith("MAIL FROM")), false);
        assert.equal(juguete.recibidos.length, 0);
    });
});

test("lo que pasa del tamaño máximo se corta antes de mandar el sobre", async () => {
    await enMarcha({ tamanoMaximo: 120 }, async ({ juguete, cliente }) => {
        await assert.rejects(
            () => cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "X".repeat(200) }),
            error => {
                assert.equal(error.temporal, false);
                assert.match(error.message, /202 bytes.*admite como mucho 120/);
                return true;
            }
        );
        assert.equal(juguete.comandos.some(comando => comando.startsWith("MAIL FROM")), false);
    });
});

test("con STARTTLS anunciado, el cliente lo pide y no sigue en claro si el TLS falla", async () => {
    await enMarcha({ starttls: true, usuarios: { ana: "secreta" } }, async ({ juguete, cliente }) => {
        const correo = cliente({ usuario: "ana", contrasena: "secreta" });
        await assert.rejects(
            () => correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" }),
            error => {
                assert.equal(error.temporal, true);
                return true;
            }
        );
        assert.ok(juguete.comandos.includes("STARTTLS"), `comandos: ${juguete.comandos.join(" | ")}`);
        // Lo importante: ni credenciales ni correo por el cable en claro después del STARTTLS.
        assert.equal(juguete.comandos.some(comando => comando.startsWith("AUTH") || comando.startsWith("MAIL FROM")), false);
        assert.equal(juguete.recibidos.length, 0);
    });
});

test("si no hay nada que anunciar, el cliente no pide STARTTLS", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        await cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" });
        assert.equal(juguete.comandos.some(comando => comando.startsWith("STARTTLS")), false);
    });
});

test("la conexión se reutiliza entre envíos y se reabre después de cerrar", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        const correo = cliente();
        await correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: uno\r\n\r\nUno.\r\n" });
        await correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: dos\r\n\r\nDos.\r\n" });
        assert.equal(juguete.estado.conexiones, 1);
        assert.equal(juguete.recibidos.length, 2);

        await correo.cerrar();
        await correo.cerrar(); // cerrar dos veces no puede lanzar
        await correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: tres\r\n\r\nTres.\r\n" });
        assert.equal(juguete.estado.conexiones, 2);
        assert.equal(juguete.recibidos.length, 3);
    });
});

test("un destinatario apartado con 4xx queda como temporal y el resto recibe", async () => {
    await enMarcha({ rechazarDestinatarios: { "lento@ejemplo.test": 451 } }, async ({ juguete, cliente }) => {
        const resultado = await cliente().enviar({
            de: "ana@ejemplo.test",
            para: ["bueno@ejemplo.test", "lento@ejemplo.test"],
            fuente: "Subject: x\r\n\r\nHola.\r\n"
        });
        assert.deepEqual(resultado.aceptados, ["bueno@ejemplo.test"]);
        assert.equal(resultado.rechazados[0].codigo, 451);
        assert.equal(resultado.rechazados[0].temporal, true);
        assert.deepEqual(juguete.recibidos[0].para, ["bueno@ejemplo.test"]);
    });
});

test("si no queda ningún destinatario, el error trae la lista y la conexión sigue valiendo", async () => {
    await enMarcha({ rechazarDestinatarios: () => 550 }, async ({ juguete, cliente }) => {
        const correo = cliente();
        await assert.rejects(
            () => correo.enviar({ de: "ana@ejemplo.test", para: ["uno@ejemplo.test", "dos@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" }),
            error => {
                assert.equal(error.temporal, false);
                assert.equal(error.codigo, 550);
                assert.deepEqual(
                    error.rechazados.map(rechazo => rechazo.correo),
                    ["uno@ejemplo.test", "dos@ejemplo.test"]
                );
                return true;
            }
        );
        assert.equal(juguete.recibidos.length, 0);
        // El RSET deja la transacción limpia: el siguiente envío va por la misma conexión.
        juguete.rechazarDestinatarios(null);
        await correo.enviar({ de: "ana@ejemplo.test", para: ["tres@ejemplo.test"], fuente: "Subject: y\r\n\r\nHola.\r\n" });
        assert.equal(juguete.estado.conexiones, 1);
        assert.equal(juguete.recibidos.length, 1);
    });
});

test("los saltos de línea sueltos se mandan como CRLF y el remitente puede ser un objeto", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        await cliente().enviar({
            de: { nombre: "Ana", correo: "ana@ejemplo.test" },
            para: [{ nombre: "Beto", correo: "beto@ejemplo.test" }],
            fuente: "Subject: saltos\n\nUna línea\n.otra\n"
        });
        assert.equal(juguete.recibidos[0].de, "ana@ejemplo.test");
        assert.deepEqual(juguete.recibidos[0].para, ["beto@ejemplo.test"]);
        assert.deepEqual(juguete.recibidos[0].fuente, Buffer.from("Subject: saltos\r\n\r\nUna línea\r\n.otra\r\n", "utf8"));
    });
});

test("el sobre se valida antes de abrir la conexión", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        const correo = cliente();
        await assert.rejects(
            () => correo.enviar({ de: "ana@ejemplo.test\r\nRCPT TO:<malo@ejemplo.test>", para: ["beto@ejemplo.test"], fuente: "" }),
            error => {
                assert.equal(error.temporal, false);
                assert.match(error.message, /no válida/);
                return true;
            }
        );
        await assert.rejects(() => correo.enviar({ de: "ana@ejemplo.test", para: [], fuente: "" }), /ningún destinatario/);
        assert.equal(juguete.estado.conexiones, 0);
    });
});

test("un mensaje vacío se manda como una línea vacía y llega vacío", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        const resultado = await cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "" });
        assert.deepEqual(resultado.aceptados, ["beto@ejemplo.test"]);
        assert.deepEqual(juguete.recibidos[0].fuente, Buffer.alloc(0));
    });
});

test("los CR sueltos también se pasan a CRLF", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        await cliente().enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: cr\r\rUn renglón\r" });
        assert.deepEqual(juguete.recibidos[0].fuente, Buffer.from("Subject: cr\r\n\r\nUn renglón\r\n", "utf8"));
    });
});

test("dos envíos a la vez en el mismo cliente no se mezclan", async () => {
    await enMarcha({}, async ({ juguete, cliente }) => {
        const correo = cliente();
        const resultados = await Promise.all([
            correo.enviar({ de: "ana@ejemplo.test", para: ["uno@ejemplo.test"], fuente: "Subject: uno\r\n\r\nUno.\r\n" }),
            correo.enviar({ de: "ana@ejemplo.test", para: ["dos@ejemplo.test"], fuente: "Subject: dos\r\n\r\nDos.\r\n" })
        ]);
        assert.deepEqual(resultados[0].aceptados, ["uno@ejemplo.test"]);
        assert.deepEqual(resultados[1].aceptados, ["dos@ejemplo.test"]);
        assert.equal(juguete.estado.conexiones, 1);
        assert.deepEqual(juguete.recibidos.map(recibido => recibido.para[0]), ["uno@ejemplo.test", "dos@ejemplo.test"]);
    });
});

test("con TLS implícito contra un servidor que no habla TLS se ve un error temporal", async () => {
    await enMarcha({}, async ({ cliente }) => {
        const correo = cliente({ tls: true, tiempoMs: 500 });
        await assert.rejects(
            () => correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" }),
            error => {
                assert.equal(error.temporal, true);
                assert.match(error.message, /TLS/);
                return true;
            }
        );
    });
});

test("con exigirTls no se autentica ni se manda nada por un canal en claro", async () => {
    await enMarcha({ usuarios: { "ana@ejemplo.test:secreta": true } }, async ({ juguete, cliente }) => {
        const correo = cliente({ usuario: "ana@ejemplo.test", contrasena: "secreta", exigirTls: true });
        await assert.rejects(
            () => correo.enviar({ de: "ana@ejemplo.test", para: ["beto@ejemplo.test"], fuente: "Subject: x\r\n\r\nHola.\r\n" }),
            error => {
                assert.equal(error.temporal, false);
                assert.match(error.message, /exige TLS/);
                return true;
            }
        );
        assert.equal(juguete.comandos.some(comando => comando.startsWith("AUTH") || comando.startsWith("MAIL FROM")), false);
        assert.equal(juguete.recibidos.length, 0);
    });
});
