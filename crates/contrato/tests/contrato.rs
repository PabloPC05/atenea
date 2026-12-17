// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Pruebas del contrato Rust con los mismos vectores que `paquetes/contrato`.

use atenea_contrato::*;

const CLAVE: &[u8] = b"clave-de-pruebas-suficientemente-larga-0123456789";
const OTRA_CLAVE: &[u8] = b"otra-clave-de-pruebas-que-no-es-la-misma-9876";

fn peticion() -> PeticionFirmable {
    PeticionFirmable::nueva(
        "GET",
        "/api/v1/correo/mensajes?limite=10&despues=abc",
        "dispositivo:abc123",
        vec!["leer".to_string(), "enviar".to_string()],
        1_800_000_000_000,
        Vec::new(),
    )
}

#[test]
fn base32_es_crockford_en_minuscula() {
    assert_eq!(ALFABETO_BASE32, "0123456789abcdefghjkmnpqrstvwxyz");
    assert_eq!(base32_crockford(&[0x00, 0x00], None), "0000");
    assert_eq!(base32_crockford(&[0xff, 0xff], Some(4)).len(), 4);
    let salida = base32_crockford(&[1, 2, 3, 4, 5, 6, 7, 8], None);
    assert!(salida
        .chars()
        .all(|c| !matches!(c, 'i' | 'l' | 'o' | 'u')));
}

#[test]
fn id_de_documento_y_de_correo() {
    let id = generar_id_documento();
    assert_eq!(id.len(), 10);
    assert!(id.starts_with("f_"));
    assert!(es_id_documento(&id));
    assert!(es_id(&id));
    assert!(!es_id_documento("f_ABCDEFGH"));
    assert!(!es_id_documento("g_abcdefgh"));
    assert!(!es_id_documento("f_abcdefg"));
    assert!(!es_id_documento("f_abcdefghi"));
    assert!(!es_id_documento("f_abcdefgi"), "la i no está en el alfabeto");

    let correo = generar_id_correo(&SemillaCorreo::nueva(
        Some("<ABC.123@Ejemplo.COM>"),
        "una@ejemplo.com",
        "2026-11-26",
        "ana@ejemplo.com",
    ));
    assert!(es_id_correo(&correo));
    assert!(es_id(&correo));
    // Vector compatible con Node (paquetes/contrato): sha256 de "message-id:abc.123@ejemplo.com".
    assert_eq!(correo, "c_d7cw9cmny6kn");

    let otro = generar_id_correo(&SemillaCorreo::nueva(
        Some("abc.123@ejemplo.com"),
        "otra@ejemplo.com",
        "2026-12-01",
        "otro@ejemplo.com",
    ));
    assert_eq!(correo, otro);
}

#[test]
fn sin_message_id_se_deriva_de_cuenta_fecha_y_remitente() {
    let semilla = SemillaCorreo::nueva(
        None::<String>,
        "una@ejemplo.com",
        "2026-11-26T10:00:00Z",
        "ana@ejemplo.com",
    );
    let uno = generar_id_correo(&semilla);
    assert!(es_id_correo(&uno));
    assert_ne!(
        uno,
        generar_id_correo(&SemillaCorreo {
            fecha: "2026-11-26T10:00:01Z".to_string(),
            ..semilla.clone()
        })
    );
    assert_eq!(uno, generar_id_correo(&semilla));
    assert_ne!(
        uno,
        generar_id_correo(&SemillaCorreo {
            message_id: Some("<x@ejemplo.com>".to_string()),
            ..semilla
        })
    );
}

#[test]
fn normalizar_message_id_quita_angulos_espacios_y_mayusculas() {
    assert_eq!(
        normalizar_message_id("  <AbC@Ejemplo.COM>  "),
        "abc@ejemplo.com"
    );
    assert_eq!(
        normalizar_message_id("abc@ejemplo.com"),
        "abc@ejemplo.com"
    );
    assert_eq!(
        normalizar_message_id("<<doble@ejemplo.com>>"),
        "doble@ejemplo.com"
    );
}

#[test]
fn id_de_nota_es_su_ruta() {
    assert!(es_id_de_nota("proyectos/atenea.md"));
    assert!(es_id_de_nota("atenea.md"));
    assert!(es_id_de_nota("a/b/c/nota.markdown"));
    assert!(!es_id_de_nota("proyectos/atenea"));
    assert!(!es_id_de_nota("proyectos/atenea%2Emd"));
    assert!(!es_id_de_nota("../atenea.md"));
    assert!(!es_id_de_nota("proyectos\\atenea.md"));
    assert!(!es_id_de_nota("proyectos//atenea.md"));
    assert!(!es_id_de_nota("/atenea.md"));
    assert!(!es_id_de_nota(""));
    assert!(!es_id_de_nota("f_2m9xqa7k"));
}

#[test]
fn codigo_de_emparejamiento_se_normaliza_como_dice_el_contrato() {
    assert_eq!(
        normalizar_codigo_emparejamiento(" abcd-2345 "),
        Some("ABCD2345".to_string())
    );
    assert_eq!(
        normalizar_codigo_emparejamiento("iLo0 1ABC"),
        Some("11001ABC".to_string())
    );
    assert_eq!(
        codigo_emparejamiento_legible("abcd2345"),
        Some("ABCD-2345".to_string())
    );
    // La U no es del alfabeto y un código con U no vale.
    assert!(!es_codigo_emparejamiento("ABCD234U"));
    assert!(!es_codigo_emparejamiento("ABCD234"));
    assert!(!es_codigo_emparejamiento("ABCD23456"));
}

#[test]
fn citas_del_contrato() {
    assert_eq!(
        citar_documento("f_2m9xqa7k", "Carpeta/archivo.pdf"),
        "[doc: f_2m9xqa7k · Carpeta/archivo.pdf]"
    );
    assert_eq!(
        citar_documento("f_2m9xqa7k", "/Carpeta/archivo.pdf"),
        "[doc: f_2m9xqa7k · Carpeta/archivo.pdf]"
    );
    assert_eq!(
        citar_correo("c_3hq8z0v2k1ma", "2026-11-26T10:00:00Z", "  Una   factura ").unwrap(),
        "[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Una factura»]"
    );
    assert_eq!(citar_nota("memoria/notas/reunion.md"), "[[reunion]]");
    assert_eq!(citar_nota("/notas/Idea"), "[[Idea]]");
    assert_eq!(dia_de_fecha("2026-11-26").unwrap(), "2026-11-26");
    assert!(dia_de_fecha("no es una fecha").is_err());
}

#[test]
fn cadena_canonica_y_firma_compatibles_con_node() {
    let p = peticion();
    assert_eq!(
        cadena_canonica(&p),
        [
            "GET",
            "/api/v1/correo/mensajes?limite=10&despues=abc",
            "dispositivo:abc123",
            "leer,enviar",
            "1800000000000",
            &huella_cuerpo(&[]),
        ]
        .join("\n")
    );
    // Vector calculado con paquetes/contrato (Node) para la misma petición y la misma clave.
    assert_eq!(
        firmar_peticion(&p, CLAVE),
        "eb83caf1bf746b62967b6bf66b1f78137cb9a3a7d552514f71d9d1ce4b0d6b3b"
    );

    let uno = cadena_canonica(&PeticionFirmable::nueva(
        "post",
        "/api/v1/correo/mensajes?limite=10&despues=abc",
        "dispositivo:abc123",
        vec!["leer".to_string(), "enviar".to_string()],
        1_800_000_000_000,
        "{\"a\":1}".as_bytes().to_vec(),
    ));
    let otro = cadena_canonica(&PeticionFirmable::nueva(
        "POST",
        "/api/v1/correo/mensajes?limite=10&despues=abc",
        "dispositivo:abc123",
        vec!["leer".to_string(), "enviar".to_string()],
        1_800_000_000_000,
        b"{\"a\":1}".to_vec(),
    ));
    assert_eq!(uno, otro);
    assert_ne!(
        uno,
        cadena_canonica(&PeticionFirmable::nueva(
            "POST",
            "/api/v1/correo/mensajes?limite=10&despues=abc",
            "dispositivo:abc123",
            vec!["leer".to_string(), "enviar".to_string()],
            1_800_000_000_000,
            b"{\"a\":2}".to_vec(),
        ))
    );
}

#[test]
fn firma_buena_en_el_borde_y_rechazos() {
    let p = peticion();
    let firma = firmar_peticion(&p, CLAVE);
    assert!(verificar_firma(
        &p,
        Some(&firma),
        CLAVE,
        OpcionesVerificacion::en(p.hora + 29_999)
    )
    .is_ok());
    assert!(verificar_firma(
        &p,
        Some(&firma),
        CLAVE,
        OpcionesVerificacion::en(p.hora - 29_999)
    )
    .is_ok());

    let otra = firmar_peticion(&p, OTRA_CLAVE);
    let resultado = verificar_firma(&p, Some(&otra), CLAVE, OpcionesVerificacion::en(p.hora));
    assert_eq!(
        resultado.unwrap_err().codigo,
        MotivoFirmaInvalida::FirmaInvalida
    );

    // Cambia el cuerpo, la ruta, los permisos, el sujeto o el método: la firma deja de valer.
    let post = PeticionFirmable::nueva(
        "POST",
        "/enviar?ya=1",
        "agente:uno",
        vec!["gestionar".to_string()],
        1_800_000_000_000,
        b"{\"importe\":10}".to_vec(),
    );
    let firma_post = firmar_peticion(&post, CLAVE);
    assert!(verificar_firma(
        &post,
        Some(&firma_post),
        CLAVE,
        OpcionesVerificacion::en(post.hora)
    )
    .is_ok());
    let mut cambiado = post.clone();
    cambiado.cuerpo = b"{\"importe\":1000}".to_vec();
    assert!(verificar_firma(
        &cambiado,
        Some(&firma_post),
        CLAVE,
        OpcionesVerificacion::en(post.hora)
    )
    .is_err());
    cambiado = post.clone();
    cambiado.permisos = PermisosValor::Texto("leer".to_string());
    assert!(verificar_firma(
        &cambiado,
        Some(&firma_post),
        CLAVE,
        OpcionesVerificacion::en(post.hora)
    )
    .is_err());
}

#[test]
fn firma_fuera_de_plazo_sin_firma_o_con_mala_forma() {
    let p = peticion();
    let firma = firmar_peticion(&p, CLAVE);
    let resultado = verificar_firma(
        &p,
        Some(&firma),
        CLAVE,
        OpcionesVerificacion::en(p.hora + 30_001),
    );
    assert_eq!(
        resultado.unwrap_err().codigo,
        MotivoFirmaInvalida::FueraDePlazo
    );
    assert_eq!(
        verificar_firma(&p, None, CLAVE, OpcionesVerificacion::en(p.hora))
            .unwrap_err()
            .codigo,
        MotivoFirmaInvalida::SinFirma
    );
    assert_eq!(
        verificar_firma(
            &p,
            Some("abc123"),
            CLAVE,
            OpcionesVerificacion::en(p.hora)
        )
        .unwrap_err()
        .codigo,
        MotivoFirmaInvalida::FirmaInvalida
    );
    let no_hex = "z".repeat(64);
    assert_eq!(
        verificar_firma(
            &p,
            Some(&no_hex),
            CLAVE,
            OpcionesVerificacion::en(p.hora)
        )
        .unwrap_err()
        .codigo,
        MotivoFirmaInvalida::FirmaInvalida
    );
}

#[test]
fn firma_repetida_no_vale_dos_veces() {
    let p = peticion();
    let firma = firmar_peticion(&p, CLAVE);
    let mut memoria = FirmasVistas::nueva();
    assert!(verificar_firma(
        &p,
        Some(&firma),
        CLAVE,
        OpcionesVerificacion::en(p.hora).con_repetidas(&mut memoria)
    )
    .is_ok());
    let repetida = verificar_firma(
        &p,
        Some(&firma),
        CLAVE,
        OpcionesVerificacion::en(p.hora + 25_000).con_repetidas(&mut memoria),
    );
    assert_eq!(
        repetida.unwrap_err().codigo,
        MotivoFirmaInvalida::FirmaRepetida
    );
    // Otra ruta tiene otra firma y sigue entrando.
    let otra = PeticionFirmable::nueva(
        "GET",
        "/api/v1/correo/mensajes/1",
        "dispositivo:abc123",
        vec!["leer".to_string(), "enviar".to_string()],
        p.hora,
        Vec::new(),
    );
    let firma_otra = firmar_peticion(&otra, CLAVE);
    assert!(verificar_firma(
        &otra,
        Some(&firma_otra),
        CLAVE,
        OpcionesVerificacion::en(p.hora).con_repetidas(&mut memoria)
    )
    .is_ok());
}

#[test]
fn memoria_de_firmas_guarda_sesenta_segundos_y_tiene_tope() {
    assert_eq!(RETENCION_FIRMAS_MS, 60_000);
    let mut memoria = FirmasVistas::con_opciones(RETENCION_FIRMAS_MS, 3);
    let a = "a".repeat(64);
    memoria.apuntar(&a, 1_000);
    assert!(memoria.repetida(&a, 1_000 + RETENCION_FIRMAS_MS));
    assert!(!memoria.repetida(&a, 1_000 + RETENCION_FIRMAS_MS + 1));
    for i in 0..10 {
        let firma = format!("{i:0>64}");
        memoria.apuntar(&firma, 5_000 + i);
    }
    assert!(memoria.tamano() <= 3);
    assert!(memoria.repetida(&format!("{:0>64}", 9), 5_010));
    assert!(!memoria.repetida(&format!("{:0>64}", 0), 5_000));
}

#[test]
fn firma_invalida_no_se_apunta() {
    let p = peticion();
    let mut memoria = FirmasVistas::nueva();
    let falsa = firmar_peticion(&p, OTRA_CLAVE);
    let resultado = verificar_firma(
        &p,
        Some(&falsa),
        CLAVE,
        OpcionesVerificacion::en(p.hora).con_repetidas(&mut memoria),
    );
    assert!(resultado.is_err());
    assert_eq!(memoria.tamano(), 0);
}

#[test]
fn permisos_se_expanden_como_dice_el_contrato() {
    assert_eq!(permisos_canonicos(["gestionar"]), "leer,enviar,gestionar");
    assert_eq!(permisos_canonicos(["enviar"]), "leer,enviar");
    assert_eq!(permisos_canonicos(["leer"]), "leer");
    let vacio: [&str; 0] = [];
    assert_eq!(permisos_canonicos(vacio), "");
    assert_eq!(permisos_canonicos([" LEER ", "leer"]), "leer");
    assert!(tiene_permiso("leer,enviar", Permiso::Leer));
    assert!(tiene_permiso("gestionar", Permiso::Enviar));
    assert!(!tiene_permiso("leer", Permiso::Enviar));
    assert!(!tiene_permiso("", Permiso::Leer));
}

#[test]
fn cabeceras_firmadas_y_lectura_de_cabeceras() {
    let hora = 1_800_000_000_000;
    let peticion = PeticionFirmable::nueva(
        "POST",
        "/enviar?ya=1",
        "agente:uno",
        vec!["gestionar".to_string()],
        hora,
        b"hola".to_vec(),
    );
    let cabeceras = cabeceras_firmadas(&peticion, CLAVE);
    assert_eq!(cabeceras["X-Atenea-Permisos"], "leer,enviar,gestionar");
    assert_eq!(cabeceras["X-Atenea-Hora"], hora.to_string());

    let leida = peticion_desde_cabeceras(
        "POST",
        "/enviar?ya=1",
        [
            ("x-atenea-sujeto", "agente:uno"),
            ("X-Atenea-Permisos", "leer,enviar,gestionar"),
            ("x-atenea-hora", "1800000000000"),
            (
                "x-atenea-firma",
                cabeceras["X-Atenea-Firma"].as_str(),
            ),
        ],
        b"hola".to_vec(),
    );
    assert!(verificar_firma(
        &leida.peticion,
        leida.firma.as_deref(),
        CLAVE,
        OpcionesVerificacion::en(hora)
    )
    .is_ok());
}

#[test]
fn clave_de_archivo() {
    let carpeta = tempfile::tempdir().unwrap();
    let ruta = carpeta.path().join("correo.clave");
    std::fs::write(&ruta, format!("{}\n\n", String::from_utf8_lossy(CLAVE))).unwrap();
    assert_eq!(leer_clave_de_archivo(&ruta).unwrap(), CLAVE);

    let corta = carpeta.path().join("corta.clave");
    std::fs::write(&corta, "corta\n").unwrap();
    assert!(leer_clave_de_archivo(&corta)
        .unwrap_err()
        .to_string()
        .contains("demasiado corta"));
    assert!(leer_clave_de_archivo(carpeta.path().join("no-existe"))
        .unwrap_err()
        .to_string()
        .contains("No se puede leer"));
}

#[test]
fn errores_y_quien_con_permisos_en_cadena_o_lista() {
    let error: RespuestaError =
        serde_json::from_str(r#"{"error":{"codigo":"no_encontrado","mensaje":"No existe"}}"#).unwrap();
    assert_eq!(error.error.codigo, "no_encontrado");
    assert_eq!(error.error.mensaje, "No existe");

    let quien: Quien = serde_json::from_str(
        r#"{"sujeto":"dispositivo:abc","tipo":"dispositivo","nombre":"Portátil","permisos":["leer","enviar"]}"#,
    )
    .unwrap();
    assert_eq!(quien.permisos, "leer,enviar");
    assert!(quien.tiene(Permiso::Enviar));
    assert!(!quien.tiene(Permiso::Gestionar));

    let quien2: Quien = serde_json::from_str(
        r#"{"sujeto":"agente:abc","tipo":"agente","nombre":"Bot","permisos":"gestionar"}"#,
    )
    .unwrap();
    assert!(quien2.tiene(Permiso::Gestionar));
}

#[test]
fn busqueda_y_eventos_tienen_la_forma_del_contrato() {
    let busqueda: ResultadoBusqueda = serde_json::from_str(
        r#"{"total":1,"resultados":[{"id":"f_2m9xqa7k","tipo":"archivo","titulo":"tasa.pdf","resumen":"","fecha":"2026-11-19T18:00:00Z","ruta_web":null,"app":"archivos"}],"siguiente":null,"caidas":["correo"]}"#,
    )
    .unwrap();
    assert_eq!(busqueda.total, 1);
    assert_eq!(busqueda.resultados[0].ruta_web, None);
    assert_eq!(busqueda.caidas, vec!["correo"]);

    let evento: EventoSse = serde_json::from_str(
        r#"{"tipo":"correo.nuevo","id":12,"fecha":"2026-12-01T14:05:00Z","datos":{"aviso":{"titulo":"Hola"}}}"#,
    )
    .unwrap();
    assert_eq!(evento.id, "12");
    assert_eq!(evento.tipo, "correo.nuevo");
    assert_eq!(evento.datos["aviso"]["titulo"], "Hola");
}

#[test]
fn sse_se_formatea_y_se_lee_igual_que_node() {
    assert_eq!(
        formatear_evento(&EventoAEnviar {
            id: Some("12".to_string()),
            tipo: Some("correo.nuevo".to_string()),
            datos: serde_json::json!({"tipo":"correo.nuevo"}),
        }),
        "id: 12\nevent: correo.nuevo\ndata: {\"tipo\":\"correo.nuevo\"}\n\n"
    );
    assert_eq!(
        formatear_evento(&EventoAEnviar::nuevo(serde_json::json!("dos\nlíneas"))),
        "data: dos\ndata: líneas\n\n"
    );
    assert_eq!(formatear_latido(""), ": latido\n\n");

    let texto = "id: 1\nevent: uno\ndata: {\"tipo\":\"uno\",\"id\":1,\"fecha\":\"2026-12-01\",\"datos\":{\"a\":1}}\n\nid: 2\ndata: {\"tipo\":\"dos\",\"id\":2,\"fecha\":\"2026-12-01\",\"datos\":{\"a\":2}}\n\ndata: {\"tipo\":\"tres\",\"id\":3,\"fecha\":\"2026-12-01\",\"datos\":{\"a\":3}}\n\n";
    let mut lector = LectorEventos::nuevo();
    let mut eventos = Vec::new();
    for trozo in texto.as_bytes().chunks(1) {
        eventos.extend(lector.alimentar(trozo));
    }
    assert_eq!(eventos.len(), 3);
    assert_eq!(eventos[0].id, "1");
    assert_eq!(eventos[0].tipo, "uno");
    assert_eq!(eventos[1].tipo, "dos");
    assert_eq!(eventos[2].id, "2", "el id se queda el último que se vio");
    assert_eq!(eventos[2].tipo, "tres");

    let crlf = ": un latido\r\nid: 7\r\nevent: dos\r\ndata: primera\r\ndata: segunda\r\n\r\n";
    let mut lector = LectorEventos::nuevo();
    let eventos = lector.alimentar_texto(crlf);
    assert_eq!(eventos.len(), 1);
    assert_eq!(eventos[0].id, "7");
    assert_eq!(eventos[0].tipo, "dos");
    assert_eq!(eventos[0].datos, serde_json::json!("primera\nsegunda"));
}

#[test]
fn manifiesto_y_espacios_aceptan_la_forma_real_de_pr2() {
    let manifiesto: ManifiestoEspacio = serde_json::from_str(
        r#"{
            "espacio": "e_proyectos",
            "generadoEn": "2026-12-17T10:00:00Z",
            "entradas": [
                {
                    "ruta": "proyecto/documentacion/guia.md",
                    "tipo": "archivo",
                    "tamano": 8,
                    "modificadoMs": 1734432000123.45,
                    "huella": "8-0123456789abcdef"
                },
                {
                    "ruta": "proyecto",
                    "tipo": "carpeta",
                    "tamano": null,
                    "modificadoMs": 1734432000000,
                    "huella": null
                }
            ]
        }"#,
    )
    .unwrap();
    assert_eq!(manifiesto.espacio.as_deref(), Some("e_proyectos"));
    assert_eq!(
        manifiesto.generado.as_deref(),
        Some("2026-12-17T10:00:00Z")
    );
    assert_eq!(manifiesto.elementos.len(), 2);
    assert_eq!(manifiesto.elementos[0].ruta, "proyecto/documentacion/guia.md");
    assert_eq!(manifiesto.elementos[0].mtime, Some(1734432000123));
    assert_eq!(
        manifiesto.elementos[0].sha256.as_deref(),
        Some("8-0123456789abcdef")
    );
    assert_eq!(manifiesto.elementos[1].mtime, Some(1734432000000));

    let entero: ElementoManifiesto =
        serde_json::from_str(r#"{"ruta":"a","modificadoMs":1700000000000}"#).unwrap();
    assert_eq!(entero.mtime, Some(1700000000000));
    let flotante: ElementoManifiesto =
        serde_json::from_str(r#"{"ruta":"a","modificadoMs":1700000000000.49}"#).unwrap();
    assert_eq!(flotante.mtime, Some(1700000000000));
    let nulo: ElementoManifiesto =
        serde_json::from_str(r#"{"ruta":"a","modificadoMs":null}"#).unwrap();
    assert_eq!(nulo.mtime, None);

    let espacio: Espacio = serde_json::from_str(
        r#"{"id":"e_1","nombre":"Proyectos","indexarIds":true,"soloLectura":false}"#,
    )
    .unwrap();
    assert!(espacio.indexar_ids);
    assert!(!espacio.solo_lectura);
    let espacio2: Espacio = serde_json::from_str(
        r#"{"id":"e_2","nombre":"Documentos","indexarIds":false,"soloLectura":true}"#,
    )
    .unwrap();
    assert!(!espacio2.indexar_ids);
    assert!(espacio2.solo_lectura);
}
