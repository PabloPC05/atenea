// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * El almacén de la puerta: SQLite con `node:sqlite`, en la carpeta de datos (contrato §9).
 *
 * Todo lo que se guarda de una clave o de un testigo es su sha256; el valor en claro solo pasa por aquí una
 * vez, para devolvérselo a quien lo pidió.
 */

export type Valor = string | number | null | Uint8Array;

export type BaseDeDatos = {
  consultar<T>(sql: string, ...parametros: Valor[]): T[];
  consultarUno<T>(sql: string, ...parametros: Valor[]): T | undefined;
  ejecutar(sql: string, ...parametros: Valor[]): void;
  /** Ejecuta un bloque en una transacción; si lanza, se deshace. */
  transaccion<T>(bloque: () => T): T;
  cerrar(): void;
};

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS ajustes (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS propietarios (
  id TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  creado_en INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  propietario_id TEXT NOT NULL,
  nombre TEXT NOT NULL,
  clave_publica BLOB NOT NULL,
  contador INTEGER NOT NULL DEFAULT 0,
  tipo_dispositivo TEXT NOT NULL DEFAULT 'singleDevice',
  copia_seguridad INTEGER NOT NULL DEFAULT 0,
  transportes TEXT,
  creada_en INTEGER NOT NULL,
  ultimo_uso_en INTEGER,
  FOREIGN KEY (propietario_id) REFERENCES propietarios (id)
);

CREATE TABLE IF NOT EXISTS sesiones (
  id TEXT PRIMARY KEY,
  propietario_id TEXT NOT NULL,
  testigo_sha256 TEXT NOT NULL UNIQUE,
  creada_en INTEGER NOT NULL,
  caduca_en INTEGER NOT NULL,
  revocada_en INTEGER,
  FOREIGN KEY (propietario_id) REFERENCES propietarios (id)
);
CREATE INDEX IF NOT EXISTS idx_sesiones_caduca ON sesiones (caduca_en);

CREATE TABLE IF NOT EXISTS codigos (
  id TEXT PRIMARY KEY,
  tipo TEXT NOT NULL,
  hash TEXT NOT NULL,
  creado_en INTEGER NOT NULL,
  caduca_en INTEGER NOT NULL,
  usado_en INTEGER,
  meta TEXT
);
CREATE INDEX IF NOT EXISTS idx_codigos_hash ON codigos (hash);

CREATE TABLE IF NOT EXISTS desafios (
  id TEXT PRIMARY KEY,
  tipo TEXT NOT NULL,
  meta TEXT,
  creado_en INTEGER NOT NULL,
  caduca_en INTEGER NOT NULL,
  usado_en INTEGER
);
CREATE INDEX IF NOT EXISTS idx_desafios_caduca ON desafios (caduca_en);

CREATE TABLE IF NOT EXISTS emparejamientos (
  id TEXT PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL,
  permisos TEXT NOT NULL,
  creado_en INTEGER NOT NULL,
  caduca_en INTEGER NOT NULL,
  usado_en INTEGER
);

CREATE TABLE IF NOT EXISTS dispositivos (
  id TEXT PRIMARY KEY,
  tipo TEXT NOT NULL,
  nombre TEXT NOT NULL,
  clave_sha256 TEXT NOT NULL UNIQUE,
  permisos TEXT NOT NULL,
  creado_en INTEGER NOT NULL,
  ultimo_uso_en INTEGER,
  revocado_en INTEGER,
  emparejamiento_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_dispositivos_clave ON dispositivos (clave_sha256);

CREATE TABLE IF NOT EXISTS tokens_avisos (
  token TEXT PRIMARY KEY,
  dispositivo_id TEXT NOT NULL,
  entorno TEXT NOT NULL,
  creado_en INTEGER NOT NULL,
  revocado_en INTEGER,
  FOREIGN KEY (dispositivo_id) REFERENCES dispositivos (id)
);
CREATE INDEX IF NOT EXISTS idx_tokens_dispositivo ON tokens_avisos (dispositivo_id);
`;

function valorSeguro(valor: Valor): Valor {
  if (typeof valor === 'number' && !Number.isFinite(valor)) {
    throw new Error(`Número no válido para la base de datos: ${String(valor)}`);
  }
  return valor;
}

/** Abre (o crea) la base de datos y deja el esquema al día. */
export function abrirBaseDeDatos(ruta: string): BaseDeDatos {
  if (ruta !== ':memory:') mkdirSync(dirname(ruta), { recursive: true });
  const crudo = new DatabaseSync(ruta);
  crudo.exec('PRAGMA journal_mode = WAL');
  crudo.exec('PRAGMA foreign_keys = ON');
  crudo.exec('PRAGMA busy_timeout = 5000');

  const version = (crudo.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0;
  if (version < 1) {
    crudo.exec('BEGIN');
    try {
      crudo.exec(ESQUEMA);
      crudo.exec('PRAGMA user_version = 1');
      crudo.exec('COMMIT');
    } catch (error) {
      crudo.exec('ROLLBACK');
      throw error;
    }
  }

  let enTransaccion = false;
  const base: BaseDeDatos = {
    consultar<T>(sql: string, ...parametros: Valor[]): T[] {
      const sentencia = crudo.prepare(sql);
      return sentencia.all(...parametros.map(valorSeguro)) as T[];
    },
    consultarUno<T>(sql: string, ...parametros: Valor[]): T | undefined {
      const sentencia = crudo.prepare(sql);
      return sentencia.get(...parametros.map(valorSeguro)) as T | undefined;
    },
    ejecutar(sql: string, ...parametros: Valor[]): void {
      const sentencia = crudo.prepare(sql);
      sentencia.run(...parametros.map(valorSeguro));
    },
    transaccion<T>(bloque: () => T): T {
      if (enTransaccion) return bloque();
      crudo.exec('BEGIN');
      enTransaccion = true;
      try {
        const resultado = bloque();
        crudo.exec('COMMIT');
        return resultado;
      } catch (error) {
        crudo.exec('ROLLBACK');
        throw error;
      } finally {
        enTransaccion = false;
      }
    },
    cerrar(): void {
      crudo.close();
    },
  };
  return base;
}

/** Lee un ajuste, o `undefined` si no está. */
export function leerAjuste(base: BaseDeDatos, clave: string): string | undefined {
  return base.consultarUno<{ valor: string }>('SELECT valor FROM ajustes WHERE clave = ?', clave)?.valor;
}

/** Escribe un ajuste. */
export function guardarAjuste(base: BaseDeDatos, clave: string, valor: string): void {
  base.ejecutar(
    'INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor',
    clave,
    valor,
  );
}

/** Borra lo caducado que ya no interesa. Se llama de vez en cuando, no en cada petición. */
export function limpiarCaducados(base: BaseDeDatos, ahoraMs: number): void {
  base.ejecutar('DELETE FROM desafios WHERE caduca_en < ?', ahoraMs - 60_000);
  base.ejecutar('DELETE FROM emparejamientos WHERE caduca_en < ?', ahoraMs - 24 * 60 * 60_000);
  // Una sesión o un código caducados ya no valen para nada: se borran con un día de margen, por si acaso.
  base.ejecutar('DELETE FROM sesiones WHERE caduca_en < ?', ahoraMs - 24 * 60 * 60_000);
  base.ejecutar('DELETE FROM codigos WHERE caduca_en < ?', ahoraMs - 24 * 60 * 60_000);
}
