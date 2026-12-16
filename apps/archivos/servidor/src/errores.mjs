// Los errores de la API, con la forma que pide el contrato (§5):
//   { "error": { "codigo": "texto_corto", "mensaje": "frase en español" } }

/** Un fallo que se le cuenta a quien llamó: el código HTTP que toque, un código corto y una frase en español. */
export class Fallo extends Error {
  constructor(estado, codigo, mensaje, extra = undefined) {
    super(mensaje);
    this.name = "Fallo";
    this.estado = estado;
    this.codigo = codigo;
    this.extra = extra;
  }

  /** Lo que va en el cuerpo de la respuesta, con la forma del contrato. */
  cuerpo() {
    return { error: { codigo: this.codigo, mensaje: this.message, ...(this.extra ?? {}) } };
  }
}

export const malPeticion = (mensaje, extra) => new Fallo(400, "peticion_invalida", mensaje, extra);
export const sinPermiso = (mensaje) => new Fallo(403, "sin_permiso", mensaje);
export const sinFirma = (mensaje) => new Fallo(401, "sin_firma", mensaje);
export const noEsta = (mensaje = "No existe ese archivo o esa carpeta.") => new Fallo(404, "no_encontrado", mensaje);
export const conflicto = (mensaje) => new Fallo(409, "conflicto", mensaje);
export const demasiadoGrande = (mensaje) => new Fallo(413, "demasiado_grande", mensaje);
export const noSePuede = (mensaje) => new Fallo(422, "no_se_puede", mensaje);
export const demasiadasConexiones = (mensaje) => new Fallo(429, "demasiadas_conexiones", mensaje);
