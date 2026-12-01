// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/** Un error que ya sabe qué código HTTP y qué mensaje del contrato (§5) le toca. */
export class ErrorHttp extends Error {
  constructor(
    readonly estado: number,
    readonly codigo: string,
    mensaje: string,
  ) {
    super(mensaje);
    this.name = 'ErrorHttp';
  }
}

export function sinSesion(mensaje = 'Hace falta sesión o una clave de dispositivo para esta petición.'): ErrorHttp {
  return new ErrorHttp(401, 'sin_sesion', mensaje);
}

export function sinPermiso(permiso: string): ErrorHttp {
  return new ErrorHttp(403, 'sin_permiso', `Esta acción pide el permiso «${permiso}» y esta clave no lo tiene.`);
}

export function noEncontrado(mensaje = 'No hay nada en esa ruta.'): ErrorHttp {
  return new ErrorHttp(404, 'no_encontrado', mensaje);
}

export function peticionInvalida(mensaje: string, codigo = 'peticion_invalida'): ErrorHttp {
  return new ErrorHttp(400, codigo, mensaje);
}

export function metodoNoPermitido(mensaje: string): ErrorHttp {
  return new ErrorHttp(405, 'metodo_no_permitido', mensaje);
}

export function demasiadoGrande(limite: number): ErrorHttp {
  return new ErrorHttp(
    413,
    'cuerpo_demasiado_grande',
    `El cuerpo pasa del límite de ${limite} bytes de esta ruta.`,
  );
}

export function rutaPublicaNoAdmitida(metodo: string, ruta: string): ErrorHttp {
  return new ErrorHttp(
    405,
    'metodo_no_permitido',
    `La ruta pública ${ruta} no admite ${metodo} según la declaración de la app.`,
  );
}
