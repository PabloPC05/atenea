// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

// Tipos del contrato v0.7 y de los comandos Tauri de Atenea.

export type Quien = {
  id?: string | null;
  sujeto: string;
  tipo: string;
  nombre: string;
  permisos: string;
};

export type EstadoConexion = {
  emparejado: boolean;
  servidor?: string | null;
  dispositivo_id?: string | null;
  nombre?: string | null;
  permisos?: string | null;
  conectado: boolean;
  quien?: Quien | null;
  error?: string | null;
};

export type CuentaCorreo = {
  id: string;
  correo: string;
  tipo?: string | null;
  nombre?: string | null;
  estado?: string | null;
  error?: string | null;
  remitentes: string[];
  carpetas: string[];
};

export type CarpetaCorreo = {
  ruta: string;
  nombre: string;
  uso?: string | null;
  no_leidos?: number | null;
  total?: number | null;
};

export type CarpetasCuenta = {
  cuenta: string;
  carpetas: CarpetaCorreo[];
};

export type AdjuntoCorreo = {
  indice: number;
  nombre: string;
  tipo: string;
  tamano?: number | null;
};

export type CorreoResumen = {
  id: string;
  id_c?: string | null;
  copia?: string | null;
  cuenta: string;
  fecha: string;
  de: string;
  para: string;
  cc?: string | null;
  asunto: string;
  extracto: string;
  leido: boolean;
  destacado: boolean;
  adjuntos: AdjuntoCorreo[];
  carpetas: string[];
};

export type ListaCorreos = {
  correos: CorreoResumen[];
  siguiente?: string | null;
  total?: number | null;
  mostrando?: number | null;
};

export type Correo = CorreoResumen & {
  texto: string;
  html?: string | null;
  cita?: string | null;
  mensajes_en_hilo?: number | null;
};

export type ResultadoEnvio = {
  id: string;
  id_c?: string | null;
  envio?: string | null;
  estado: string;
  de?: string | null;
  para: string[];
  retiene_hasta?: string | null;
  deshacer?: string | null;
  aviso?: string | null;
  error?: string | null;
};

export type ResultadoLote = {
  hechos: unknown[];
  errores: { id: string; error: string; codigo?: string | null }[];
  pendientes?: string[];
};

export type ElementoArchivo = {
  id?: string | null;
  tipo: string;
  titulo: string;
  ruta: string;
  tamano?: number | null;
  fecha?: string | null;
  ruta_web?: string | null;
};

export type ListadoArchivos = {
  carpeta: string;
  total?: number | null;
  truncado?: boolean | null;
  elementos: ElementoArchivo[];
  siguiente?: string | null;
};

export type Espacio = {
  id: string;
  nombre: string;
  descripcion?: string | null;
  ruta?: string | null;
  rol?: string | null;
  [campo: string]: unknown;
};

export type ResultadoEspacios = {
  disponible: boolean;
  espacios: Espacio[];
  siguiente?: string | null;
  aviso?: string | null;
};

export type ElementoManifiesto = {
  ruta: string;
  tipo: string;
  id?: string | null;
  tamano?: number | null;
  fecha?: string | null;
  sha256?: string | null;
  mtime?: number | null;
};

export type ManifiestoEspacio = {
  espacio?: string | null;
  elementos: ElementoManifiesto[];
  siguiente?: string | null;
};

export type RespuestaManifiesto = {
  disponible: boolean;
  manifiesto: ManifiestoEspacio;
  aviso?: string | null;
};

export type EnlaceCompartido = {
  id: string;
  tipo?: string | null;
  documento?: string | null;
  ruta?: string | null;
  caduca?: string | null;
  usos?: number | null;
  usos_hechos?: number | null;
  vivo?: boolean | null;
  url?: string | null;
};

export type ListaEnlaces = {
  total?: number | null;
  elementos: EnlaceCompartido[];
  siguiente?: string | null;
};

export type DescargaApp = {
  nombre: string;
  tipo: string;
  base64: string;
  id?: string | null;
};

export type PerfilSync = {
  id?: string;
  nombre: string;
  espacio: string;
  carpeta: string;
  ignorar: string[];
  ruta?: string | null;
  dispositivo?: string | null;
  creado?: string | null;
  actualizado?: string | null;
};

export type ResultadoPerfilGuardado = {
  disponible: boolean;
  perfil: PerfilSync;
  aviso?: string | null;
};

export type AccionSync = {
  tipo: string;
  ruta: string;
  motivo?: string | null;
  en_git?: boolean | null;
  tamano?: number | null;
  id?: string | null;
  huella_remota?: string | null;
  sha256?: string | null;
};

export type PlanSync = {
  disponible: boolean;
  acciones: AccionSync[];
  conflictos: number;
  conflictos_en_git: number;
  ignorados: number;
  avisos: string[];
};

export type ResultadoAccionSync = {
  ruta: string;
  accion: string;
  estado: string;
  detalle?: string | null;
};

export type ConflictoResuelto = {
  ruta: string;
  copia?: string | null;
  en_git: boolean;
  motivo: string;
};

export type EjecucionSync = {
  simulado: boolean;
  acciones: ResultadoAccionSync[];
  descargados: number;
  subidos: number;
  conflictos: ConflictoResuelto[];
  errores: string[];
  avisos: string[];
};

export type RespuestaSubida = {
  id: string;
  ruta: string;
  tamano?: number | null;
  recibidos?: number | null;
  bytes?: number | null;
  caduca?: string | null;
  completo?: boolean | null;
};
