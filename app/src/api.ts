// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

// Envoltorio tipado de los comandos Tauri. Toda la lógica de red, caché y sincronización vive en
// `atenea-cliente` (Rust); aquí solo se invoca y se tipa la respuesta.

import { invoke } from '@tauri-apps/api/core';
import type {
  CarpetasCuenta,
  Correo,
  CuentaCorreo,
  DescargaApp,
  EjecucionSync,
  EnlaceCompartido,
  EstadoConexion,
  ListaCorreos,
  ListaEnlaces,
  ListadoArchivos,
  PerfilSync,
  PlanSync,
  RespuestaManifiesto,
  RespuestaSubida,
  ResultadoEnvio,
  ResultadoEspacios,
  ResultadoLote,
  ResultadoPerfilGuardado,
} from './tipos';

export function emparejar(servidor: string, codigo: string, nombre: string): Promise<EstadoConexion> {
  return invoke('emparejar', { servidor, codigo, nombre });
}

export function estadoConexion(): Promise<EstadoConexion> {
  return invoke('estado_conexion');
}

export function cerrarSesion(): Promise<void> {
  return invoke('cerrar_sesion');
}

export function correoCuentas(): Promise<CuentaCorreo[]> {
  return invoke('correo_cuentas');
}

export function correoCarpetas(cuenta?: string | null): Promise<CarpetasCuenta[]> {
  return invoke('correo_carpetas', { cuenta: cuenta ?? null });
}

export function correoListar(opciones: {
  cuenta?: string | null;
  carpeta?: string | null;
  q?: string | null;
  limite?: number | null;
  despues?: string | null;
}): Promise<ListaCorreos> {
  return invoke('correo_listar', {
    cuenta: opciones.cuenta ?? null,
    carpeta: opciones.carpeta ?? null,
    q: opciones.q ?? null,
    limite: opciones.limite ?? null,
    despues: opciones.despues ?? null,
  });
}

export function correoLeer(
  id: string,
  opciones: { cuenta?: string | null; copia?: string | null; marcarLeido?: boolean } = {},
): Promise<Correo> {
  return invoke('correo_leer', {
    id,
    cuenta: opciones.cuenta ?? null,
    copia: opciones.copia ?? null,
    marcarLeido: opciones.marcarLeido ?? false,
  });
}

export function correoEnviar(datos: {
  para: string;
  asunto: string;
  texto?: string;
  cc?: string | null;
  cco?: string | null;
  cuenta?: string | null;
}): Promise<ResultadoEnvio> {
  return invoke('correo_enviar', {
    para: datos.para,
    asunto: datos.asunto,
    texto: datos.texto ?? '',
    cc: datos.cc ?? null,
    cco: datos.cco ?? null,
    cuenta: datos.cuenta ?? null,
  });
}

export function correoResponder(datos: {
  id: string;
  texto: string;
  aTodos?: boolean;
  cuenta?: string | null;
}): Promise<ResultadoEnvio> {
  return invoke('correo_responder', {
    id: datos.id,
    texto: datos.texto,
    aTodos: datos.aTodos ?? false,
    cuenta: datos.cuenta ?? null,
  });
}

export function correoMarcar(datos: {
  ids: string[];
  leido?: boolean | null;
  destacado?: boolean | null;
  cuenta?: string | null;
  copia?: string | null;
}): Promise<ResultadoLote> {
  return invoke('correo_marcar', {
    ids: datos.ids,
    leido: datos.leido ?? null,
    destacado: datos.destacado ?? null,
    cuenta: datos.cuenta ?? null,
    copia: datos.copia ?? null,
  });
}

export function correoMover(datos: {
  ids: string[];
  destino: string;
  cuenta?: string | null;
  copia?: string | null;
}): Promise<ResultadoLote> {
  return invoke('correo_mover', {
    ids: datos.ids,
    destino: datos.destino,
    cuenta: datos.cuenta ?? null,
    copia: datos.copia ?? null,
  });
}

export function correoBorrar(datos: {
  ids: string[];
  cuenta?: string | null;
  copia?: string | null;
}): Promise<ResultadoLote> {
  return invoke('correo_borrar', {
    ids: datos.ids,
    cuenta: datos.cuenta ?? null,
    copia: datos.copia ?? null,
  });
}

export function archivosListar(opciones: {
  carpeta?: string;
  limite?: number | null;
  despues?: string | null;
  espacio?: string | null;
}): Promise<ListadoArchivos> {
  return invoke('archivos_listar', {
    carpeta: opciones.carpeta ?? '',
    limite: opciones.limite ?? null,
    despues: opciones.despues ?? null,
    espacio: opciones.espacio ?? null,
  });
}

export function archivosDescargar(opciones: {
  id?: string | null;
  ruta?: string | null;
  espacio?: string | null;
}): Promise<DescargaApp> {
  return invoke('archivos_descargar', {
    id: opciones.id ?? null,
    ruta: opciones.ruta ?? null,
    espacio: opciones.espacio ?? null,
  });
}

export function archivosSubir(datos: {
  carpeta: string;
  nombre: string;
  datos: string;
  espacio?: string | null;
}): Promise<RespuestaSubida> {
  return invoke('archivos_subir', {
    carpeta: datos.carpeta,
    nombre: datos.nombre,
    datos: datos.datos,
    espacio: datos.espacio ?? null,
  });
}

export function archivosCrearCarpeta(datos: {
  carpeta: string;
  nombre: string;
  espacio?: string | null;
}): Promise<string> {
  return invoke('archivos_crear_carpeta', {
    carpeta: datos.carpeta,
    nombre: datos.nombre,
    espacio: datos.espacio ?? null,
  });
}

export function archivosMover(datos: {
  id?: string | null;
  ruta?: string | null;
  carpeta?: string | null;
  nombre?: string | null;
  espacio?: string | null;
}): Promise<unknown> {
  return invoke('archivos_mover', {
    id: datos.id ?? null,
    ruta: datos.ruta ?? null,
    carpeta: datos.carpeta ?? null,
    nombre: datos.nombre ?? null,
    espacio: datos.espacio ?? null,
  });
}

export function archivosBorrar(datos: {
  id?: string | null;
  ruta?: string | null;
  espacio?: string | null;
}): Promise<unknown> {
  return invoke('archivos_borrar', {
    id: datos.id ?? null,
    ruta: datos.ruta ?? null,
    espacio: datos.espacio ?? null,
  });
}

export function archivosCompartir(datos: {
  id?: string | null;
  ruta?: string | null;
  caduca?: number | null;
  usos?: number | null;
  espacio?: string | null;
}): Promise<EnlaceCompartido> {
  return invoke('archivos_compartir', {
    id: datos.id ?? null,
    ruta: datos.ruta ?? null,
    caduca: datos.caduca ?? null,
    usos: datos.usos ?? null,
    espacio: datos.espacio ?? null,
  });
}

export function archivosEnlaces(): Promise<ListaEnlaces> {
  return invoke('archivos_enlaces');
}

export function espaciosListar(): Promise<ResultadoEspacios> {
  return invoke('espacios_listar');
}

export function espaciosManifiesto(id: string): Promise<RespuestaManifiesto> {
  return invoke('espacios_manifiesto', { id });
}

export function syncPerfilesListar(): Promise<PerfilSync[]> {
  return invoke('sync_perfiles_listar');
}

export function syncPerfilGuardar(perfil: PerfilSync): Promise<ResultadoPerfilGuardado> {
  return invoke('sync_perfil_guardar', { perfil });
}

export function syncPerfilBorrar(id: string): Promise<void> {
  return invoke('sync_perfil_borrar', { id });
}

export function syncPlanificar(perfilId: string): Promise<PlanSync> {
  return invoke('sync_planificar', { perfilId });
}

export function syncEjecutar(perfilId: string, simular = false): Promise<EjecucionSync> {
  return invoke('sync_ejecutar', { perfilId, simular });
}
