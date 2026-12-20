// Los permisos del contrato (común, §4.4): `leer`, `enviar` y `gestionar`, donde `gestionar` incluye los otros dos y `enviar`
// incluye `leer`. La puerta los manda en `X-Atenea-Permisos` y el servidor de correo decide con ellos qué deja hacer (403 si no le
// llegan), sin mirar quién es: eso ya lo decidió la puerta.
//
// Las acciones son las del prototipo (`docs/API.md`), con su nombre, sus argumentos y su resultado. Aquí solo se decide a qué
// permiso pertenece cada una. Una acción que no esté en ninguna lista **no existe**: `permisoDe` devuelve `null` y la API contesta
// «acción desconocida» en vez de adivinar. Falla cerrado.

/** Las acciones que solo leen (no cambian nada ni en la copia ni en el proveedor). */
export const DE_LECTURA = new Set([
    "cuentas", "buscar", "correos", "leer", "hilo", "adjunto", "carpetas", "borradores", "leer_borrador", "preparar", "reglas",
    "sin_confirmar", "salud", "eventos", "resolver", "usos", "envios"
]);
/** Las que mandan correo (o lo dejan preparado para mandarlo, o deciden sobre uno que pudo salir). */
export const DE_ENVIO = new Set([
    "enviar", "responder", "reenviar", "guardar_borrador", "enviar_borrador", "borrar_borrador", "deshacer_envio",
    // Las dos decisiones del dueño sobre un envío dudoso: reenviarlo manda, y descartarlo cierra el asunto de un correo que pudo
    // salir. Las dos son de quien puede enviar, no de quien solo gestiona el buzón.
    "reenviar_envio", "descartar_envio"
]);
/** Las que cambian el buzón, las carpetas o las reglas. */
export const DE_GESTION = new Set([
    "marcar", "mover", "etiquetar", "crear_carpeta", "renombrar_carpeta", "borrar_carpeta",
    "crear_regla", "editar_regla", "borrar_regla", "aplicar_regla", "previsualizar_regla", "al_dia", "guardar_adjunto",
    "descartar_sin_confirmar", "crear_cuenta", "borrar_cuenta", "probar_cuenta"
]);

/** Los permisos que puede tener quien llama; `gestionar` incluye `enviar`, y `enviar` incluye `leer`. */
export const PERMISOS = ["leer", "enviar", "gestionar"];

/** El permiso que hace falta para una acción, o `null` si la acción no existe. */
export function permisoDe(accion) {
    if (DE_LECTURA.has(accion)) return "leer";
    if (DE_ENVIO.has(accion)) return "enviar";
    if (DE_GESTION.has(accion)) return "gestionar";
    return null;
}

/** Los permisos de la cabecera, como conjunto. */
const conjuntoDe = permisos => new Set(
    (Array.isArray(permisos) ? permisos : String(permisos ?? "").split(",")).map(x => String(x).trim().toLowerCase()).filter(Boolean)
);

/** `true` si estos permisos incluyen el que se pide (los de más incluyen los de menos: `gestionar` ⊃ `enviar` ⊃ `leer`). */
export function tienePermiso(permisos, cual) {
    const tiene = conjuntoDe(permisos);
    if (tiene.has("gestionar")) return true;
    // Leer también hay que tenerlo: unos permisos vacíos (o con una errata) no leen nada.
    if (cual === "leer") return tiene.has("leer") || tiene.has("enviar");
    if (cual === "enviar") return tiene.has("enviar");
    return false;
}

/**
 * ¿La petición es una simulación de una regla? `previsualizar_regla` siempre lo es (aunque le llegue `simular: false`), y
 * `aplicar_regla` lo es cuando `simular` es verdadero. Es la misma decisión para el permiso, el modo solo lectura, la API (que
 * no guarda idempotencia de una simulación) y el motor. Se reconoce como verdadero cualquier valor que JavaScript considere
 * verdadero, igual que `pideMarcarLeido`: así una opción «simular» inesperada no se convierte en una aplicación de verdad.
 * El permiso no cambia: sigue siendo `gestionar`, porque la acción es la misma y solo se pide una vista previa.
 */
export const pideSimulacion = (accion, argumentos) =>
    accion === "previsualizar_regla" || (accion === "aplicar_regla" && Boolean(argumentos?.simular));

/**
 * `true` si estos permisos dejan hacer una acción con estos argumentos (los de más incluyen los de menos, y `leer` con
 * `marcar_leido` pide lo mismo que `marcar`: `gestionar`, porque escribe en el buzón).
 */
export function alcanza(permisos, accion, argumentos = {}) {
    const hace = permisoNecesario(accion, argumentos);
    if (!hace) return false;
    return tienePermiso(permisos, hace);
}

/**
 * ¿La petición pide marcar como leído? Es la **única** función que lo decide: la usan el permiso (`pideGestionar`), el modo solo
 * lectura (`prohibido`, en motor.mjs) y el propio `leer`, que solo marca si esta función dice que sí. Así lo que se comprueba y lo
 * que se hace no pueden discrepar (revisión del PR #82, punto 1: cada sitio reconocía cuatro formas y `leer` usaba `!!`, así que un
 * `{"marcar_leido": "si"}` pasaba los permisos de una clave de `leer` y marcaba el correo de verdad).
 *
 * Vale cualquier forma que JavaScript considere verdadera: es más estricto que llevar una lista (un `{}` o un `"false"` piden
 * permiso de más, que es el lado seguro; lo que no puede pasar es lo contrario).
 */
export const pideMarcarLeido = argumentos => Boolean(argumentos?.marcar_leido);

/**
 * Lo que de verdad cambia una petición de lectura. `leer` con `marcar_leido` escribe en el buzón (pone `\Seen` en el proveedor),
 * así que pide `gestionar` y no `leer`.
 */
export function pideGestionar(accion, argumentos) {
    return accion === "leer" && pideMarcarLeido(argumentos);
}

/** El permiso efectivo de una acción con sus argumentos (lo que hay que comprobar de verdad). */
export function permisoNecesario(accion, argumentos) {
    const base = permisoDe(accion);
    if (!base) return null;
    if (pideGestionar(accion, argumentos)) return "gestionar";
    return base;
}
