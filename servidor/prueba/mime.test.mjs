import { describe, it, test } from "node:test";
import assert from "node:assert/strict";
import {
    MAX_HTML,
    aTexto,
    analizar,
    codificarAsunto,
    construir,
    decodificar,
    partirDirecciones,
    partirLinea
} from "../mime.mjs";

/** Un mensaje de juguete: cabeceras y cuerpo, con CRLF como los manda un servidor de verdad. */
const mensaje = (cabeceras, cuerpo = "") => Buffer.from(`${cabeceras.join("\r\n")}\r\n\r\n${cuerpo}`, "utf8");

/** Un mensaje cuyas cabeceras van en latin1 (o con los bytes que se metan a mano), para los charsets de verdad. */
const mensajeLatin1 = (cabeceras, cuerpo = "") => Buffer.from(`${cabeceras.join("\r\n")}\r\n\r\n${cuerpo}`, "latin1");

/** Trozos de un mensaje multicuerpo, para no repetir fronteras en cada prueba. */
const partes = (frontera, lista) => lista.map(parte => `--${frontera}\r\n${parte.join("\r\n")}`).join("\r\n") + `\r\n--${frontera}--`;

describe("palabras codificadas, asuntos y cabeceras plegadas", () => {
    it("quita las palabras codificadas en base64 y en Q, con su charset", () => {
        assert.equal(decodificar("=?UTF-8?B?QWRpw7Nz?="), "Adiós");
        assert.equal(decodificar("=?ISO-8859-1?Q?Reuni=F3n_de_ma=F1ana?="), "Reunión de mañana");
        assert.equal(decodificar("=?windows-1252?Q?caf=E9?="), "café");
        assert.equal(decodificar("Re: =?utf-8?B?cHJ1ZWJh?= (aviso)"), "Re: prueba (aviso)");
    });

    it("junta las palabras codificadas seguidas sin contar el espacio de en medio (RFC 2047)", () => {
        assert.equal(decodificar("=?UTF-8?B?SG9sYQ==?= =?UTF-8?B?bXVuZG8=?="), "Holamundo");
        assert.equal(decodificar("=?UTF-8?B?SG9sYQ==?=\r\n =?UTF-8?B?bXVuZG8=?="), "Holamundo");
        // Un espacio de verdad, fuera de las palabras, sí cuenta.
        assert.equal(decodificar("=?UTF-8?B?SG9sYQ==?= mundo"), "Hola mundo");
    });

    it("deja igual lo que no es una palabra codificada, y no revienta con nada", () => {
        assert.equal(decodificar("sin nada que decodificar"), "sin nada que decodificar");
        assert.equal(decodificar(""), "");
        assert.equal(decodificar(null), "");
        assert.equal(decodificar(undefined), "");
        assert.equal(decodificar("=?sin-cierre?B?zz"), "=?sin-cierre?B?zz");
    });

    it("no toca un asunto ASCII y codifica el que lleva tildes", () => {
        assert.equal(codificarAsunto("Reunion de vecinos (sin acentos)"), "Reunion de vecinos (sin acentos)");
        const codificado = codificarAsunto("Balance: 3 € y una ñ");
        assert.match(codificado, /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
        assert.equal(decodificar(codificado), "Balance: 3 € y una ñ");
    });

    it("parte un asunto largo en trozos que quepan y lo vuelve a juntar entero", () => {
        const largo = `Aviso de la comunidad: ${"ñandú, cigüeña y pingüino. ".repeat(6)}`;
        const codificado = codificarAsunto(largo);
        const palabras = codificado.split(" ");
        assert.ok(palabras.length > 1, "el asunto largo tiene que salir en varias palabras codificadas");
        for (const palabra of palabras) assert.ok(palabra.length <= 68, `palabra demasiado larga: ${palabra.length}`);
        assert.equal(decodificar(codificado), largo.trim());
    });

    it("deshace el plegado de una cabecera y junta los espacios de más", () => {
        assert.equal(partirLinea("una cabecera\r\n   plegada en tres\r\n líneas"), "una cabecera plegada en tres líneas");
        assert.equal(partirLinea("  dos   espacios  "), "dos espacios");
        assert.equal(partirLinea(null), "");
    });
});

describe("direcciones", () => {
    it("lee las formas que se ven en un buzón de verdad", () => {
        assert.deepEqual(partirDirecciones("Ana <ana@ejemplo.es>"), [{ nombre: "Ana", correo: "ana@ejemplo.es" }]);
        assert.deepEqual(partirDirecciones("ana@ejemplo.es"), [{ nombre: "", correo: "ana@ejemplo.es" }]);
        assert.deepEqual(partirDirecciones("<solo@ejemplo.es>"), [{ nombre: "", correo: "solo@ejemplo.es" }]);
        assert.deepEqual(partirDirecciones(""), []);
        assert.deepEqual(partirDirecciones(null), []);
    });

    it("no parte por la coma de dentro de las comillas", () => {
        assert.deepEqual(
            partirDirecciones(`"Pérez, Ana" <ana@ejemplo.es>, luis@ejemplo.es`),
            [{ nombre: "Pérez, Ana", correo: "ana@ejemplo.es" }, { nombre: "", correo: "luis@ejemplo.es" }]
        );
    });

    it("decodifica el nombre y aguanta los grupos", () => {
        assert.deepEqual(partirDirecciones("=?UTF-8?B?QWRpw7Nz?= <a@ejemplo.es>"), [{ nombre: "Adiós", correo: "a@ejemplo.es" }]);
        assert.deepEqual(
            partirDirecciones("Amigos: a@ejemplo.es, b@ejemplo.es;"),
            [{ nombre: "", correo: "a@ejemplo.es" }, { nombre: "", correo: "b@ejemplo.es" }]
        );
    });

    it("no parte una palabra codificada que lleva una coma dentro", () => {
        const lista = partirDirecciones("=?UTF-8?Q?P=E9rez=2C_Ana?= <ana@ejemplo.es>");
        assert.equal(lista.length, 1);
        assert.deepEqual(lista[0], { nombre: "Pérez, Ana", correo: "ana@ejemplo.es" });
    });

    it("separa varias direcciones y adivina el comentario de una dirección suelta", () => {
        assert.deepEqual(
            partirDirecciones("a@ejemplo.es, b@ejemplo.es, c@ejemplo.es"),
            [
                { nombre: "", correo: "a@ejemplo.es" },
                { nombre: "", correo: "b@ejemplo.es" },
                { nombre: "", correo: "c@ejemplo.es" }
            ]
        );
        assert.deepEqual(partirDirecciones("a@ejemplo.es (Ana)"), [{ nombre: "Ana", correo: "a@ejemplo.es" }]);
    });
});

describe("html a texto", () => {
    it("quita las etiquetas y deja el texto", () => {
        assert.equal(aTexto("<p>Hola <b>mundo</b></p>"), "Hola mundo");
        assert.equal(aTexto("<div>uno</div><div>dos</div>"), "uno\ndos");
        assert.equal(aTexto("<p>uno<br>dos</p>"), "uno\ndos");
    });

    it("deja los enlaces como «texto <url>»", () => {
        assert.equal(aTexto(`<a href="https://ejemplo.es/x">el enlace</a>`), "el enlace <https://ejemplo.es/x>");
        assert.equal(aTexto(`<a href="mailto:ana@ejemplo.es">ana@ejemplo.es</a>`), "ana@ejemplo.es");
        assert.equal(aTexto(`<a href="https://ejemplo.es">https://ejemplo.es</a>`), "https://ejemplo.es");
    });

    it("no se cuela ni el script ni el estilo, y deshace las entidades", () => {
        assert.equal(aTexto("<style>p{color:red}</style><script>alert('x')</script><p>ok</p>"), "ok");
        assert.equal(aTexto("a &amp; b &lt;c&gt; &#241; &#xF1; &nbsp;d"), "a & b <c> ñ ñ d");
        assert.equal(aTexto("<img src=\"x\" alt=\"la foto\">"), "la foto");
        assert.equal(aTexto(""), "");
        assert.equal(aTexto(null), "");
    });

    it("lo que no es una etiqueta se queda como está, y un tope de tamaño", () => {
        assert.equal(aTexto("a < b"), "a < b");
        assert.equal(aTexto("hola <b"), "hola <b", "una etiqueta sin cerrar no se interpreta");
        assert.equal(aTexto("uno<!-- dos -->tres"), "unotres");
        // Un `<script>` sin cerrar: se quita la etiqueta y lo de dentro se queda (como antes).
        assert.equal(aTexto("<script>alert(1)"), "alert(1)");
        // El tope: más de MAX_HTML no se convierte entero.
        const enorme = "x".repeat(MAX_HTML + 1_000);
        assert.ok(aTexto(enorme).length <= MAX_HTML, `el tope de ${MAX_HTML} no se aplicó`);
    });
});

describe("analizar: cuerpos y multicuerpo", () => {
    it("multipart/alternative: el texto del plain y el html tal cual", () => {
        const fuente = mensaje(
            [
                "From: Ana <ana@ejemplo.es>",
                "To: luis@ejemplo.es",
                "Subject: =?UTF-8?B?QWRpw7Nz?=",
                "MIME-Version: 1.0",
                `Content-Type: multipart/alternative; boundary="alt"`
            ],
            `${partes("alt", [
                ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable", "", "Hola, =C2=BFqu=C3=A9 tal?"],
                ["Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64", "", "PHA+SG9sYSwgPGI+wr9xdcOpIHRhbD88L2I+PC9wPg=="]
            ])}\r\n`
        );
        const correo = analizar(fuente);
        assert.equal(correo.asunto, "Adiós");
        assert.equal(correo.texto, "Hola, ¿qué tal?");
        assert.equal(correo.html, "<p>Hola, <b>¿qué tal?</b></p>");
        assert.deepEqual(correo.adjuntos, []);
        assert.deepEqual(correo.de, { nombre: "Ana", correo: "ana@ejemplo.es" });
    });

    it("multipart/mixed anidado: el texto y todos los adjuntos en orden", () => {
        const interior = partes("dentro", [
            ["Content-Type: application/pdf", `Content-Disposition: attachment; filename="uno.pdf"`, "Content-Transfer-Encoding: base64", "", "UERG"],
            ["Content-Type: image/png", `Content-Disposition: attachment; filename="dos.png"`, "Content-Transfer-Encoding: base64", "", "UE5H"]
        ]);
        const exterior = partes("fuera", [
            ["Content-Type: text/plain; charset=utf-8", "", "el cuerpo de verdad"],
            ["Content-Type: multipart/mixed; boundary=\"dentro\"", "", interior]
        ]);
        const correo = analizar(mensaje(
            ["Subject: con adjuntos", `Content-Type: multipart/mixed; boundary="fuera"`],
            `${exterior}\r\n`
        ));
        assert.equal(correo.texto, "el cuerpo de verdad");
        assert.equal(correo.html, null);
        assert.deepEqual(correo.adjuntos.map(a => [a.indice, a.nombre, a.tipo, a.tamano]), [
            [0, "uno.pdf", "application/pdf", 3],
            [1, "dos.png", "image/png", 3]
        ]);
        assert.equal(correo.adjuntos[0].contenido.toString(), "PDF");
        assert.equal(correo.adjuntos[1].contenido.toString(), "PNG");
    });

    it("multipart/related: la imagen que usa el html va incrustada y no cuenta como adjunto", () => {
        const html = `<p>Firma</p><img src="cid:firma-servidor">`;
        const interior = partes("rel", [
            ["Content-Type: text/html; charset=utf-8", "", html],
            ["Content-Type: image/png", "Content-ID: <firma-servidor>", "Content-Transfer-Encoding: base64", "", "UE5HUE5H"]
        ]);
        const correo = analizar(mensaje(
            ["Subject: con firma", `Content-Type: multipart/related; boundary="rel"`],
            `${interior}\r\n`
        ));
        assert.equal(correo.html, html);
        assert.equal(correo.adjuntos.length, 1);
        assert.equal(correo.adjuntos[0].incrustado, true);
        assert.equal(correo.adjuntos[0].indice, -1);
        assert.equal(correo.adjuntos[0].contenidoId, "firma-servidor");
        assert.equal(correo.adjuntos[0].nombre, "incrustado-1");
        assert.equal(correo.adjuntos[0].tamano, 6);
        // Sin text/plain, el texto sale del html.
        assert.equal(correo.texto, "Firma");
    });

    it("una imagen con Content-Disposition: inline y Content-ID también es incrustada", () => {
        const interior = partes("rel2", [
            ["Content-Type: text/html; charset=utf-8", "", "<img src=\"cid:otra\">"],
            ["Content-Type: image/gif", "Content-ID: <otra>", "Content-Disposition: inline", "Content-Transfer-Encoding: base64", "", "R0lG"]
        ]);
        const correo = analizar(mensaje([`Content-Type: multipart/related; boundary="rel2"`], `${interior}\r\n`));
        assert.equal(correo.adjuntos[0].incrustado, true);
        assert.equal(correo.adjuntos[0].indice, -1);
    });

    it("un message/rfc822 adjunto se queda entero y no tumba el mensaje de fuera", () => {
        const interno = "From: otro@ejemplo.es\r\nSubject: el de dentro\r\n\r\ncuerpo del reenvío";
        const interior = partes("reenvio", [
            ["Content-Type: text/plain; charset=utf-8", "", "mira lo que me han mandado"],
            ["Content-Type: message/rfc822", `Content-Disposition: attachment; filename="el-de-dentro.eml"`, "", interno]
        ]);
        const correo = analizar(mensaje(
            [`Content-Type: multipart/mixed; boundary="reenvio"`],
            `${interior}\r\n`
        ));
        assert.equal(correo.texto, "mira lo que me han mandado");
        assert.equal(correo.adjuntos.length, 1);
        assert.equal(correo.adjuntos[0].tipo, "message/rfc822");
        assert.equal(correo.adjuntos[0].nombre, "el-de-dentro.eml");
        assert.match(correo.adjuntos[0].contenido.toString("utf8"), /cuerpo del reenvío/);
        assert.match(correo.adjuntos[0].contenido.toString("utf8"), /Subject: el de dentro/);
    });

    it("un message/rfc822 en base64 también se lee", () => {
        const interno = "From: otro@ejemplo.es\r\nSubject: el de dentro\r\n\r\nhola";
        const interior = partes("b64", [
            ["Content-Type: text/plain", "", "cuerpo"],
            [
                "Content-Type: message/rfc822",
                "Content-Transfer-Encoding: base64",
                "",
                Buffer.from(interno, "utf8").toString("base64")
            ]
        ]);
        const correo = analizar(mensaje([`Content-Type: multipart/mixed; boundary="b64"`], `${interior}\r\n`));
        assert.equal(correo.adjuntos[0].contenido.toString("utf8"), interno);
    });

    it("en un multipart/signed no se cuela la firma como adjunto", () => {
        const interior = partes("firmado", [
            ["Content-Type: text/plain; charset=utf-8", "", "lo firmado"],
            ["Content-Type: application/pgp-signature", "", "-----BEGIN PGP SIGNATURE-----"]
        ]);
        const correo = analizar(mensaje([`Content-Type: multipart/signed; boundary="firmado"`], `${interior}\r\n`));
        assert.equal(correo.texto, "lo firmado");
        assert.deepEqual(correo.adjuntos, []);
    });

    it("un mensaje sin cuerpo no es un error, y uno roto tampoco", () => {
        const soloCabeceras = Buffer.from("Subject: nada\r\nFrom: a@ejemplo.es", "utf8");
        const correo = analizar(soloCabeceras);
        assert.equal(correo.asunto, "nada");
        assert.equal(correo.texto, "");
        assert.equal(correo.html, null);
        assert.deepEqual(correo.adjuntos, []);

        const vacio = analizar(Buffer.alloc(0));
        assert.equal(vacio.texto, "");
        assert.equal(vacio.de, null);
        assert.deepEqual(vacio.para, []);

        // Declara una frontera que no está en el cuerpo: se queda sin cuerpo y sin reventar.
        const roto = analizar(mensaje([`Content-Type: multipart/mixed; boundary="no-esta"`], "sin fronteras"));
        assert.equal(roto.texto, "");
        assert.deepEqual(roto.adjuntos, []);
    });

    it("un multipart que viene en base64 se analiza igual", () => {
        const interior = partes("dentro2", [["Content-Type: text/plain", "", "va en base64"]]);
        const envoltorio = `--fuera2\r\nContent-Type: multipart/mixed; boundary="dentro2"\r\n\r\n${interior}\r\n--fuera2--\r\n`;
        const correo = analizar(mensaje(
            [
                `Content-Type: multipart/mixed; boundary="fuera2"`,
                "Content-Transfer-Encoding: base64"
            ],
            Buffer.from(envoltorio, "utf8").toString("base64")
        ));
        assert.equal(correo.texto, "va en base64");
    });

    it("acepta texto además de Buffer", () => {
        const correo = analizar("Subject: tal cual\r\n\r\nun cuerpo cualquiera");
        assert.equal(correo.asunto, "tal cual");
        assert.equal(correo.texto, "un cuerpo cualquiera");
    });
});

describe("analizar: charsets y transportes", () => {
    it("utf-8 en quoted-printable y en base64", () => {
        const qp = analizar(mensaje(["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: quoted-printable"], "Se=C3=B1or, =C2=A1a=C3=B1o nuevo!"));
        assert.equal(qp.texto, "Señor, ¡año nuevo!");
        const b64 = analizar(mensaje(["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64"], Buffer.from("Año nuevo", "utf8").toString("base64")));
        assert.equal(b64.texto, "Año nuevo");
    });

    it("iso-8859-1 de verdad, con los bytes del mensaje", () => {
        const correo = analizar(mensajeLatin1(
            ["Content-Type: text/plain; charset=iso-8859-1"],
            "Reunión de mañana: ¿vamos?"
        ));
        assert.equal(correo.texto, "Reunión de mañana: ¿vamos?");
    });

    it("windows-1252 con el euro y las comillas tipográficas", () => {
        const fuente = Buffer.concat([
            Buffer.from("Content-Type: text/plain; charset=windows-1252\r\n\r\nEl precio es ", "latin1"),
            Buffer.from([0x80]),
            Buffer.from(" (", "latin1"),
            Buffer.from([0x93]),
            Buffer.from("de verdad", "latin1"),
            Buffer.from([0x94]),
            Buffer.from(") y la raya ", "latin1"),
            Buffer.from([0x97]),
            Buffer.from(".", "latin1")
        ]);
        assert.equal(analizar(fuente).texto, "El precio es € (“de verdad”) y la raya —.");
    });

    it("un charset que dice utf-8 sin serlo no rompe: se cae a cp1252", () => {
        const fuente = Buffer.concat([
            Buffer.from("Content-Type: text/plain; charset=utf-8\r\n\r\ncaf", "latin1"),
            Buffer.from([0xe9])
        ]);
        assert.equal(analizar(fuente).texto, "café");
    });

    it("deshace los saltos blandos de quoted-printable y deja los duros", () => {
        const correo = analizar(mensaje(
            ["Content-Type: text/plain", "Content-Transfer-Encoding: quoted-printable"],
            "una línea muy larga que va partida con un salto blando=\r\n y sigue aquí\r\n\r\ny aquí otra"
        ));
        assert.equal(correo.texto, "una línea muy larga que va partida con un salto blando y sigue aquí\n\ny aquí otra");
    });

    it("no se come el espacio escapado al final de una línea", () => {
        const correo = analizar(mensaje(["Content-Type: text/plain", "Content-Transfer-Encoding: quoted-printable"], "hola=20\r\nadios"));
        assert.equal(correo.texto, "hola \nadios");
    });
});

describe("analizar: adjuntos y nombres", () => {
    const conAdjunto = (disposicion, tipo = "application/pdf") => analizar(mensaje(
        [`Content-Type: multipart/mixed; boundary="adj"`],
        `${partes("adj", [
            ["Content-Type: text/plain", "", "cuerpo"],
            ["Content-Type: " + tipo, `Content-Disposition: ${disposicion}`, "Content-Transfer-Encoding: base64", "", "UERG"]
        ])}\r\n`
    ));

    it("lee el filename normal y el que viene con palabras codificadas", () => {
        assert.equal(conAdjunto(`attachment; filename="informe.pdf"`).adjuntos[0].nombre, "informe.pdf");
        assert.equal(conAdjunto(`attachment; filename="=?UTF-8?B?aW5mb3JtZSBkZSBsYSByZXVuacOzbg==?=.pdf"`).adjuntos[0].nombre, "informe de la reunión.pdf");
    });

    it("lee RFC 2231 de una pieza y por continuaciones", () => {
        assert.equal(
            conAdjunto("attachment; filename*=UTF-8''informe%20de%20la%20reuni%C3%B3n.pdf").adjuntos[0].nombre,
            "informe de la reunión.pdf"
        );
        assert.equal(
            conAdjunto("attachment; filename*0*=UTF-8''informe%20de%20la%20; filename*1*=reuni%C3%B3n.pdf").adjuntos[0].nombre,
            "informe de la reunión.pdf"
        );
        assert.equal(
            conAdjunto("attachment; filename*0=informe; filename*1=-parte-; filename*2=2.pdf").adjuntos[0].nombre,
            "informe-parte-2.pdf"
        );
    });

    it("si no hay filename mira el name del Content-Type", () => {
        const correo = analizar(mensaje(
            [`Content-Type: multipart/mixed; boundary="n"`],
            `${partes("n", [
                ["Content-Type: text/plain", "", "cuerpo"],
                [`Content-Type: application/pdf; name="desde-el-tipo.pdf"`, "Content-Transfer-Encoding: base64", "", "UERG"]
            ])}\r\n`
        ));
        assert.equal(correo.adjuntos[0].nombre, "desde-el-tipo.pdf");
        assert.equal(correo.adjuntos[0].indice, 0);
    });

    it("un fichero sin nombre ni sitio de dónde sacarlo se llama «adjunto»", () => {
        const correo = analizar(mensaje(
            [`Content-Type: multipart/mixed; boundary="s"`],
            `${partes("s", [
                ["Content-Type: text/plain", "", "cuerpo"],
                ["Content-Type: application/octet-stream", "Content-Transfer-Encoding: base64", "", "AAEC"]
            ])}\r\n`
        ));
        assert.equal(correo.adjuntos[0].nombre, "adjunto");
        assert.deepEqual(correo.adjuntos[0].contenido, Buffer.from([0, 1, 2]));
    });
});

describe("analizar: cabeceras del mensaje", () => {
    const fuente = mensaje([
        "Received: from uno por dos",
        "Received: from tres por cuatro",
        "X-Cosa: primero",
        "X-Cosa: segundo",
        "From: =?UTF-8?B?QW5h?= <ana@ejemplo.es>",
        "Reply-To: contestar@ejemplo.es",
        "To: luis@ejemplo.es",
        "Cc: copia@ejemplo.es",
        "Bcc: oculta@ejemplo.es",
        "Subject: un asunto",
        "Date: Tue, 03 Jun 2025 12:34:56 +0000",
        "Message-ID: <abc@ejemplo.es>",
        "In-Reply-To: <padre@ejemplo.es>",
        "References: <abuelo@ejemplo.es>  <padre@ejemplo.es>",
        ""
    ]);

    it("pasa los nombres a minúsculas, junta las repetidas con «, » y tira las Received", () => {
        const { cabeceras } = analizar(fuente);
        assert.equal(cabeceras["x-cosa"], "primero, segundo");
        assert.equal(cabeceras.received, undefined);
        assert.equal(cabeceras.subject, "un asunto");
        assert.equal(cabeceras["message-id"], "<abc@ejemplo.es>");
    });

    it("en `cabeceras` el valor va tal cual y lo decodificado está en los campos de arriba", () => {
        const correo = analizar(mensaje([
            "Subject: =?UTF-8?B?QWRpw7Nz?=",
            "From: =?UTF-8?B?QW5h?= <ana@ejemplo.es>",
            ""
        ]));
        assert.equal(correo.cabeceras.subject, "=?UTF-8?B?QWRpw7Nz?=");
        assert.equal(correo.asunto, "Adiós");
        assert.equal(decodificar(correo.cabeceras.from), "Ana <ana@ejemplo.es>");
        assert.equal(correo.de.nombre, "Ana");
    });

    it("saca los campos de arriba ya decodificados", () => {
        const correo = analizar(fuente);
        assert.equal(correo.asunto, "un asunto");
        assert.deepEqual(correo.de, { nombre: "Ana", correo: "ana@ejemplo.es" });
        assert.deepEqual(correo.responderA, { nombre: "", correo: "contestar@ejemplo.es" });
        assert.deepEqual(correo.para, [{ nombre: "", correo: "luis@ejemplo.es" }]);
        assert.deepEqual(correo.cc, [{ nombre: "", correo: "copia@ejemplo.es" }]);
        assert.deepEqual(correo.cco, [{ nombre: "", correo: "oculta@ejemplo.es" }]);
        assert.equal(correo.messageId, "<abc@ejemplo.es>");
        assert.equal(correo.enRespuestaA, "<padre@ejemplo.es>");
        assert.deepEqual(correo.referencias, ["<abuelo@ejemplo.es>", "<padre@ejemplo.es>"]);
        assert.equal(correo.fecha.toISOString(), "2025-06-03T12:34:56.000Z");
    });

    it("una fecha que no se entiende es null y una cabecera plegada se lee entera", () => {
        const correo = analizar(mensaje([
            "Date: no es una fecha",
            "Subject: un asunto que va\r\n plegado en dos líneas",
            ""
        ]));
        assert.equal(correo.fecha, null);
        assert.equal(correo.asunto, "un asunto que va plegado en dos líneas");
        assert.equal(correo.responderA, null);
    });
});

describe("construir", () => {
    const simple = () => construir({
        de: { nombre: "Ana", correo: "ana@ejemplo.es" },
        para: [{ nombre: "Luis", correo: "luis@ejemplo.es" }],
        asunto: "Hola",
        texto: "Un cuerpo normal",
        fecha: new Date("2025-06-03T12:34:56Z"),
        messageId: "<fijo@ejemplo.es>"
    });

    it("devuelve un Buffer, en CRLF, en ASCII y con las cabeceras que tocan", () => {
        const bytes = simple();
        assert.ok(Buffer.isBuffer(bytes));
        const texto = bytes.toString("latin1");
        // Ni un salto suelto: todo es CRLF.
        assert.equal(texto.replace(/\r\n/g, "").match(/[\r\n]/), null);
        assert.ok(!/[\x80-\xff]/.test(texto), "el mensaje entero tiene que salir en ASCII puro");
        for (const linea of texto.split("\r\n")) assert.ok(linea.length <= 78, `línea de ${linea.length}: ${linea}`);
        assert.match(texto, /^From: Ana <ana@ejemplo\.es>\r\n/);
        assert.match(texto, /\r\nTo: Luis <luis@ejemplo\.es>\r\n/);
        assert.match(texto, /\r\nSubject: Hola\r\n/);
        assert.match(texto, /\r\nDate: Tue, 03 Jun 2025 12:34:56 \+0000\r\n/);
        assert.match(texto, /\r\nMessage-ID: <fijo@ejemplo\.es>\r\n/);
        assert.match(texto, /\r\nMIME-Version: 1\.0\r\n/);
        assert.match(texto, /\r\nContent-Type: text\/plain; charset=UTF-8\r\n/);
        assert.match(texto, /Content-Transfer-Encoding: quoted-printable/);
    });

    it("codifica el asunto y el nombre cuando llevan tildes", () => {
        const texto = construir({
            de: { nombre: "Añil Pérez", correo: "ana@ejemplo.es" },
            para: [{ nombre: "María", correo: "maria@ejemplo.es" }],
            asunto: "Reunión de la comunidad",
            texto: "hola",
            fecha: new Date("2025-06-03T12:34:56Z")
        }).toString("latin1");
        assert.match(texto, /^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <ana@ejemplo\.es>\r\n/);
        assert.match(texto, /To: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <maria@ejemplo\.es>/);
        assert.match(texto, /\r\nSubject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=\r\n/);
    });

    it("con html va en multipart/alternative y sin html no hay multipart", () => {
        const conHtml = construir({
            de: "ana@ejemplo.es",
            para: ["luis@ejemplo.es"],
            asunto: "Con html",
            texto: "el texto",
            html: "<p>el html</p>"
        }).toString("latin1");
        assert.match(conHtml, /Content-Type: multipart\/alternative;/);
        assert.match(conHtml, /Content-Type: text\/plain; charset=UTF-8/);
        assert.match(conHtml, /Content-Type: text\/html; charset=UTF-8/);
        assert.ok(!simple().toString("latin1").includes("multipart/"));
    });

    it("con adjuntos va en multipart/mixed, en base64 y con el nombre en RFC 2231 si hace falta", () => {
        const texto = construir({
            de: "ana@ejemplo.es",
            para: ["luis@ejemplo.es"],
            asunto: "Con adjunto",
            texto: "mira",
            adjuntos: [{ nombre: "informe de la reunión.pdf", tipo: "application/pdf", contenido: Buffer.from("PDF") }]
        }).toString("latin1");
        assert.match(texto, /Content-Type: multipart\/mixed;/);
        assert.match(texto, /Content-Type: application\/pdf; name="[^"]*";\r\n name\*0\*=UTF-8''informe%20de%20la%20reuni%C3%B3n\.pdf/);
        assert.match(texto, /Content-Disposition: attachment; filename="[^"]*";\r\n filename\*0\*=UTF-8''informe%20de%20la%20reuni%C3%B3n\.pdf/);
        assert.match(texto, /Content-Transfer-Encoding: base64\r\n\r\nUERG\r\n/);
        // El nombre también viaja en ASCII, para los clientes que no entiendan RFC 2231.
        assert.match(texto, /filename="informe de la reuni_n\.pdf"/);
        // Las continuaciones de un nombre largo tampoco se salen de las 78 columnas.
        const largo = construir({
            de: "a@b.es",
            texto: "x",
            adjuntos: [{ nombre: `${"n".repeat(80)}.txt`, tipo: "text/plain", contenido: Buffer.from("y") }]
        }).toString("latin1");
        for (const linea of largo.split("\r\n")) assert.ok(linea.length <= 78, `línea de ${linea.length}`);
    });

    it("un cuerpo con acentos, iguales y líneas largas viaja en quoted-printable y vuelve entero", () => {
        const original = `Línea con acentos: ñ, á, é, í, ó, ú, ü, ¿y €?\n\notra línea con un = igual\n\n${"x".repeat(200)}\n\nfinal con espacio al final `;
        const texto = construir({
            de: "ana@ejemplo.es",
            para: ["luis@ejemplo.es"],
            asunto: "Acentos",
            texto: original,
            fecha: new Date("2025-06-03T12:34:56Z")
        }).toString("latin1");
        assert.ok(!/[\x80-\xff]/.test(texto));
        assert.match(texto, /=C3=B1/);
        assert.match(texto, /=3D/);
        for (const linea of texto.split("\r\n")) assert.ok(linea.length <= 78, `línea de ${linea.length}`);
        assert.equal(analizar(construir({
            de: "ana@ejemplo.es",
            para: ["luis@ejemplo.es"],
            asunto: "Acentos",
            texto: original,
            fecha: new Date("2025-06-03T12:34:56Z")
        })).texto, original.replace(/[\r\n]+$/, ""));
    });

    it("se queja en español si falta el remitente o el contenido de un adjunto", () => {
        assert.throws(() => construir({ texto: "sin remitente" }), /falta la dirección de «de»/);
        assert.throws(() => construir({ de: "esto no es un correo", texto: "x" }), /no es una dirección de correo/);
        assert.throws(
            () => construir({ de: "ana@ejemplo.es", adjuntos: [{ nombre: "sin-contenido.pdf" }] }),
            /le falta el contenido/
        );
    });
});

describe("ida y vuelta: construir y volver a analizar", () => {
    it("con acentos, html, adjuntos binarios, copias y el hilo", () => {
        const binario = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
        const fecha = new Date("2025-06-03T12:34:56Z");
        const entrada = {
            de: { nombre: "Añil Pérez", correo: "ana@ejemplo.es" },
            para: [{ nombre: "Luis Muñoz", correo: "luis@ejemplo.es" }, { nombre: "", correo: "sin-nombre@ejemplo.es" }],
            cc: [{ nombre: "Copia", correo: "copia@ejemplo.es" }],
            cco: [{ nombre: "", correo: "oculta@ejemplo.es" }],
            asunto: "Informe de la reunión: 3 € y una ñ",
            texto: "Hola:\n\nAdjunto el informe de la reunión.\n\nUn saludo,\nAñil",
            html: "<p>Hola:</p>\n<p>Adjunto el <b>informe</b> de la reunión.</p>",
            adjuntos: [
                { nombre: "informe de la reunión.pdf", tipo: "application/pdf", contenido: Buffer.from("%PDF-1.4\n...\n") },
                { nombre: "todo.bin", tipo: "application/octet-stream", contenido: binario },
                { nombre: "nota.txt", tipo: "text/plain; charset=utf-8", contenido: Buffer.from("una nota con ñ", "utf8") }
            ],
            enRespuestaA: "<padre@ejemplo.es>",
            referencias: ["<abuelo@ejemplo.es>", "<padre@ejemplo.es>"],
            messageId: "<servidor-1@ejemplo.es>",
            fecha
        };

        const vuelta = analizar(construir(entrada));

        assert.deepEqual(vuelta.de, entrada.de);
        assert.deepEqual(vuelta.para, entrada.para);
        assert.deepEqual(vuelta.cc, entrada.cc);
        assert.deepEqual(vuelta.cco, entrada.cco);
        assert.equal(vuelta.asunto, entrada.asunto);
        assert.equal(vuelta.texto, entrada.texto);
        assert.equal(vuelta.html, entrada.html);
        assert.equal(vuelta.messageId, entrada.messageId);
        assert.equal(vuelta.enRespuestaA, entrada.enRespuestaA);
        assert.deepEqual(vuelta.referencias, entrada.referencias);
        assert.equal(vuelta.fecha.toISOString(), fecha.toISOString());

        assert.equal(vuelta.adjuntos.length, 3);
        entrada.adjuntos.forEach((adjunto, i) => {
            assert.equal(vuelta.adjuntos[i].indice, i);
            assert.equal(vuelta.adjuntos[i].nombre, adjunto.nombre);
            assert.equal(vuelta.adjuntos[i].tipo, adjunto.tipo.split(";")[0].trim());
            assert.equal(vuelta.adjuntos[i].tamano, adjunto.contenido.length);
            assert.deepEqual(vuelta.adjuntos[i].contenido, adjunto.contenido);
            assert.equal(vuelta.adjuntos[i].incrustado, false);
        });
    });

    it("con una firma incrustada (multipart/related dentro de mixed)", () => {
        const firma = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const entrada = {
            de: { nombre: "Ana", correo: "ana@ejemplo.es" },
            para: [{ nombre: "", correo: "luis@ejemplo.es" }],
            asunto: "Con firma",
            texto: "Hola",
            html: `<p>Hola</p><img src="cid:firma-ana">`,
            adjuntos: [
                { nombre: "firma.png", tipo: "image/png", contenido: firma, incrustado: true, contenidoId: "firma-ana" },
                { nombre: "datos.csv", tipo: "text/csv", contenido: Buffer.from("a,b\n1,2\n") }
            ]
        };
        const bytes = construir(entrada).toString("latin1");
        assert.match(bytes, /Content-Type: multipart\/mixed;/);
        assert.match(bytes, /Content-Type: multipart\/related;/);
        assert.match(bytes, /Content-ID: <firma-ana>/);

        const vuelta = analizar(construir(entrada));
        assert.equal(vuelta.html, entrada.html);
        assert.equal(vuelta.adjuntos.length, 2);
        const incrustado = vuelta.adjuntos.find(a => a.incrustado);
        const real = vuelta.adjuntos.find(a => !a.incrustado);
        assert.equal(incrustado.nombre, "firma.png");
        assert.equal(incrustado.indice, -1);
        assert.equal(incrustado.contenidoId, "firma-ana");
        assert.deepEqual(incrustado.contenido, firma);
        assert.equal(real.nombre, "datos.csv");
        assert.equal(real.indice, 0);
    });

    it("sin html ni adjuntos: un mensaje sencillo que se lee igual", () => {
        const entrada = { de: "ana@ejemplo.es", para: ["luis@ejemplo.es"], asunto: "Solo texto", texto: "una línea\n\ny otra" };
        const vuelta = analizar(construir(entrada));
        assert.equal(vuelta.texto, entrada.texto);
        assert.equal(vuelta.html, null);
        assert.deepEqual(vuelta.adjuntos, []);
        assert.equal(vuelta.asunto, entrada.asunto);
    });

    it("con html pero sin texto, el texto sale del html", () => {
        const vuelta = analizar(construir({
            de: "ana@ejemplo.es",
            para: ["luis@ejemplo.es"],
            asunto: "Solo html",
            texto: "",
            html: "<p>Hola <b>mundo</b></p>"
        }));
        assert.equal(vuelta.html, "<p>Hola <b>mundo</b></p>");
        assert.equal(vuelta.texto, "Hola mundo");
    });

    it("sin cuerpo tampoco pasa nada", () => {
        const vuelta = analizar(construir({ de: "ana@ejemplo.es", para: ["luis@ejemplo.es"], asunto: "Vacío", texto: "" }));
        assert.equal(vuelta.texto, "");
        assert.equal(vuelta.html, null);
        assert.deepEqual(vuelta.adjuntos, []);
    });
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* Punto 6 de la auditoría del 2026-11-30: el ReDoS de aTexto()                                                        */
/* ---------------------------------------------------------------------------------------------------------------- */

test("aTexto recorre el HTML una vez: con etiquetas abiertas sin cerrar no se atasca", () => {
    // Con las expresiones de antes (`[\s\S]*?` con retroceso) cada etiqueta abierta sin cerrar recorría el resto del texto: el
    // correo de 160 KB tardaba 6,6 s y uno de 1 MB, minutos, con el servidor entero esperando. Ahora es un barrido lineal: cada
    // uno de estos tiene que acabar muy por debajo del segundo y medio.
    const venenos = [
        "<script>".repeat(120_000),                // ~960 KB de `<script>` sin cerrar
        '<a href="https://x">'.repeat(60_000),     // enlaces sin cerrar
        "<p>".repeat(200_000)                      // 600 KB de párrafos abiertos
    ];
    for (const veneno of venenos) {
        const comienzo = Date.now();
        const texto = aTexto(veneno);
        const ms = Date.now() - comienzo;
        assert.equal(typeof texto, "string");
        assert.ok(ms < 1_500, `${veneno.slice(0, 12)}… (${veneno.length} bytes) tardó ${ms} ms`);
    }
    // Y el mismo HTML sano sigue saliendo igual (no se ha cambiado el resultado, solo cómo se recorre).
    assert.equal(aTexto("<p>Hola <b>mundo</b></p><script>x</script>"), "Hola mundo");
    assert.equal(aTexto(`<a href="https://ejemplo.es/x">el enlace</a> y <a href="mailto:a@b.es">a@b.es</a>`), "el enlace <https://ejemplo.es/x> y a@b.es");
});
