// Los tipos de la API del correo, tal y como los da el servidor (`docs/API.md` de este repo, rama `fase-1`).
//
// Se aceptan las formas de siempre (las del prototipo) además de las del contrato: `id_c` repite el `c_…` (§6), las fechas son
// ISO 8601 con zona (§5) y lo que no venga se queda con su valor por defecto. La app de iPhone y Mac
// (`apple/Fuentes/Comun/Modelo/ModelosCorreo.swift`) lee lo mismo: si algo cambia aquí, cambia allí.

/** Una cuenta de correo. `correo` es la dirección y es la que se manda en `cuenta` (la API la entiende igual que el `id`). */
export type Cuenta = {
    id: string;
    correo: string;
    tipo: string;
    preset?: string | null;
    estado: string;
    /** El nombre que se le puso a la cuenta (si lo hay). */
    nombre?: string;
    error?: string;
    remitentes?: string[];
    carpetas?: string[];
};

/** Una carpeta (o etiqueta) de una cuenta, con sus no leídos. `uso` dice cuál es la de siempre. */
export type Carpeta = {
    ruta: string;
    nombre: string;
    uso?: string;
    no_leidos?: number;
};

export type CarpetasDeCuenta = { cuenta: string; carpetas: Carpeta[] };

export type Adjunto = { indice: number; nombre: string; tipo: string; tamano: number };

/** Una fila de la lista (`correos` y `buscar`). */
export type Correo = {
    id: string;
    id_c?: string;
    cuenta: string;
    fecha: string;
    de: string;
    para?: string;
    cc?: string;
    asunto: string;
    extracto: string;
    leido: boolean;
    destacado?: boolean;
    adjuntos?: Adjunto[];
    carpetas?: string[];
    /** La conversación a la que pertenece y lo que hay en ella (solo si se pide la lista con `hilos`). */
    hilo?: string;
    mensajes_en_hilo?: number;
    sin_leer_en_hilo?: number;
};

/**
 * El correo entero (`leer`). `html` es el cuerpo tal cual viene del correo —el servidor no lo limpia—: se sanea antes de pintarlo
 * y, si no hay, se pinta `texto`. `destacado` lo manda `leer` (como la lista), para que la vista de lectura sepa qué ofrecer
 * aunque el correo no esté en la lista que se tiene cargada.
 */
export type CorreoEntero = {
    id: string;
    id_c?: string;
    cuenta: string;
    fecha: string;
    de: string;
    para: string;
    cc?: string;
    asunto: string;
    texto: string;
    html?: string | null;
    destacado?: boolean;
    adjuntos?: Adjunto[];
    carpetas?: string[];
    mensajes_en_hilo?: number;
    cita?: string;
};

export type MensajeDeHilo = {
    id: string;
    id_c?: string;
    cuenta: string;
    fecha: string;
    de: string;
    para: string[];
    asunto: string;
    texto: string;
};

/**
 * Lo que contestan `mover`, `etiquetar` y `marcar` cuando se hizo algo (200): lo hecho, lo que no (cada error con su frase y su
 * `codigo`: `no_esta` o `no_se_hizo`) y lo que quedó en la cola del servidor. Si **no se hizo ninguno** no es esto: es un error
 * del §5, `404 no_esta` o `422 no_se_hizo` (ver `FalloApi`).
 */
export type ResultadoAccion = {
    hechos?: string[];
    errores?: { id: string; error: string; codigo?: string }[];
    pendientes?: string[];
};

/** Lo que contesta `aplicar_regla`: a cuántos correos mirados se aplicó (los dos pares de nombres valen lo mismo). */
export type ResultadoRegla = {
    revisados?: number;
    mirados?: number;
    aplicada_a?: number;
    aplicados?: number;
    errores?: { id: string; error: string }[];
};

export type ResultadoEnvio = {
    id?: string;
    id_c?: string;
    /** El id del envío retenido: es lo que pide `deshacer_envio` (no es el `c_…` del correo). */
    envio?: string;
    estado?: string;
    de?: string;
    para?: string[];
    retiene_hasta?: string;
    deshacer?: string;
    rechazados?: string[];
    comprobado?: boolean;
    aviso?: string;
};

/** Lo que monta `preparar` para contestar o reenviar. */
export type Preparado = {
    modo: string;
    /** Las direcciones llegan como `{name, address}`, no como textos (ver `comoDirecciones`). */
    para: Direccion[];
    cc: Direccion[];
    cco?: Direccion[];
    asunto: string;
    citado: string;
    enRespuestaA?: string | null;
    referencias?: string[];
    hilo?: string | null;
    /** **Tu** dirección con la que contestar (la que recibió el correo), no la del remitente. */
    deSugerido?: string | null;
    /** La cuenta del correo. */
    cuenta?: string | null;
    adjuntos?: Adjunto[];
};

/** Una dirección de una cabecera: el servidor la manda como texto o como `{name, address}` (`preparar`). */
export type Direccion = string | { name?: string; address?: string; nombre?: string; correo?: string };

/** Un borrador entero (`leer_borrador`), con su versión. */
export type Borrador = {
    id: string;
    id_c?: string;
    version: number;
    cuenta: string;
    de: string;
    para: string[];
    cc?: string[];
    cco?: string[];
    asunto: string;
    texto: string;
    adjuntos?: { nombre: string; tipo: string; tamano: number }[];
};

export type Envio = {
    envio: string;
    id: string | null;
    estado: string;
    cuenta: string;
    creado: string;
    retiene_hasta?: string;
    de?: string | null;
    para?: string[];
    asunto?: string | null;
    intentos?: number;
    error?: string;
};

export type Regla = {
    id: string;
    nombre: string;
    cuenta?: string | null;
    cuenta_correo?: string | null;
    si: Record<string, unknown>;
    hacer: Record<string, unknown>;
    activa?: boolean | number;
};

export type ResultadoBusqueda = {
    total: number;
    resultados: {
        id: string;
        tipo: string;
        titulo: string;
        resumen: string;
        fecha: string;
        /** La ruta en la web de la app (§7), o `null` si la app no tiene web. */
        ruta_web?: string | null;
        /** De quién es el correo (`«Nombre» <dirección>`), como lo manda `buscar`. */
        de?: string;
        cuenta?: string;
    }[];
};

export type ContenidoAdjunto = { nombre: string; tipo: string; base64?: string; texto?: string; tamano: number };

export type Salud = { ok?: boolean; servicio?: string; [clave: string]: unknown };

/** Lo que aparece en «envíos sin confirmar» (la cola de escrituras que no se reintentan solas). */
export type EnvioSinConfirmar = {
    id: string;
    accion?: string;
    cuenta?: string;
    intentos?: number;
    error?: string;
    cuando?: number;
};
