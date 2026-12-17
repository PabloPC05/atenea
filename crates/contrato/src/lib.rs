// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Contrato común de Atenea (v0.7): IDs, citas, firma, eventos SSE y tipos de la API.

pub mod clave;
pub mod citas;
pub mod firma;
pub mod ids;
pub mod sse;
pub mod tipos;

pub use clave::{leer_clave_de_archivo, ErrorClave};
pub use citas::{citar_correo, citar_documento, citar_nota, dia_de_fecha, ErrorCita};
pub use firma::{
    cabeceras_firmadas, cadena_canonica, firmar_peticion, huella_cuerpo, permisos_canonicos,
    peticion_desde_cabeceras, tiene_permiso, valor_permisos, verificar_firma, FirmasVistas,
    FirmaInvalida, MotivoFirmaInvalida, OpcionesVerificacion, PeticionConFirma, PeticionFirmable, CABECERA_FIRMA, CABECERA_HORA,
    CABECERA_PERMISOS, CABECERA_SUJETO, RETENCION_FIRMAS_MS, VENTANA_FIRMA_MS,
};
pub use ids::{
    base32_crockford, codigo_emparejamiento_legible, es_codigo_emparejamiento,
    es_id, es_id_correo, es_id_de_nota, es_id_documento, generar_id_correo,
    generar_id_documento, generar_id_documento_con, normalizar_codigo_emparejamiento,
    normalizar_message_id, SemillaCorreo, ALFABETO_BASE32, ALFABETO_CROCKFORD_MAYUS,
};
pub use sse::{
    formatear_evento, formatear_latido, EventoAEnviar, EventoSse, LectorEventos,
};
pub use tipos::{
    ElementoArchivo, ElementoBusqueda, ElementoManifiesto, EnlaceCompartido,
    ErrorAtenea, ErrorDetalle, Espacio, ListaCuentas, ListaCorreos, ListaEnlaces, ListaEspacios,
    ListaPerfilesSync, ListadoArchivos, ManifiestoEspacio, PerfilSync, Permiso, PermisosValor,
    Quien, RespuestaError, RespuestaSubida, ResultadoBusqueda, ResultadoEnvio, ResultadoLote,
    Correo, CorreoResumen, CuentaCorreo, CarpetaCorreo, CarpetasCuenta, AdjuntoCorreo,
    DocumentoArchivo,
};
