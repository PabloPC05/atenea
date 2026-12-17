// El esquema del índice. Un ID fijo por archivo (§6), en una SQLite.
//
// Los nombres son en español porque son de aquí, no del sistema anterior; la adopción (`adopcion.mjs`) traduce el
// esquema viejo (`files`, `doc_refs`) a este sin cambiar ningún ID.

/** La versión del esquema. Cambia cuando cambia este archivo y hay que migrar. */
export const ESQUEMA_VERSION = "2";

export const ESQUEMA = `
-- Un documento: el ID que no cambia, su ruta de ahora y lo que hace falta para reconocerlo si se mueve o se renombra.
-- Un archivo que ya no está no se borra de la tabla: se le pone \`borrado\` (borrado suave) para que una cita vieja se
-- pueda resolver y para poder recuperarlo de la papelera.
CREATE TABLE IF NOT EXISTS archivos (
  id TEXT PRIMARY KEY,
  ruta TEXT NOT NULL,
  inodo INTEGER,
  tamano INTEGER,
  mtime_ns INTEGER,
  sha256 TEXT,
  creado TEXT NOT NULL,
  visto TEXT NOT NULL,
  borrado TEXT,
  borrado_ruta TEXT
);
-- Dos vivos no pueden compartir ruta; los borrados sí (dos fotos del mismo nombre en momentos distintos).
CREATE UNIQUE INDEX IF NOT EXISTS archivos_ruta_viva ON archivos(ruta) WHERE borrado IS NULL;
CREATE INDEX IF NOT EXISTS archivos_sha ON archivos(sha256);
CREATE INDEX IF NOT EXISTS archivos_borrado ON archivos(borrado);

CREATE TABLE IF NOT EXISTS meta (clave TEXT PRIMARY KEY, valor TEXT);

-- Las citas: qué nota de la memoria cita qué documento. Las escribe la memoria; aquí solo se conservan (y se adoptan
-- del sistema anterior) para que \`usos\` pueda contestar cuando la memoria llegue.
CREATE TABLE IF NOT EXISTS citas (
  archivo_id TEXT,
  nota_ruta TEXT NOT NULL,
  seccion TEXT,
  linea INTEGER NOT NULL,
  cita TEXT NOT NULL,
  ruta_citada TEXT,
  agente TEXT,
  motivo TEXT,
  commit_sha TEXT,
  actualizado TEXT
);
CREATE INDEX IF NOT EXISTS citas_archivo ON citas(archivo_id);
CREATE INDEX IF NOT EXISTS citas_nota ON citas(nota_ruta);

-- Los enlaces para compartir. Solo se guarda el sha256 del token: un volcado de la base no da enlaces.
CREATE TABLE IF NOT EXISTS enlaces (
  id TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL,
  tipo TEXT NOT NULL,
  archivo_id TEXT,
  ruta TEXT,
  carpeta TEXT,
  nombre TEXT,
  creado TEXT NOT NULL,
  caduca TEXT NOT NULL,
  usos INTEGER NOT NULL DEFAULT 1,
  usos_hechos INTEGER NOT NULL DEFAULT 0,
  revocado TEXT,
  sujeto TEXT,
  usado TEXT,
  ip TEXT,
  bytes INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS enlaces_token ON enlaces(token_sha256);
CREATE INDEX IF NOT EXISTS enlaces_archivo ON enlaces(archivo_id);

-- Las respuestas guardadas por Idempotency-Key (§5): repetir la clave en 24 h devuelve lo mismo sin repetir el efecto.
CREATE TABLE IF NOT EXISTS idempotencia (
  clave TEXT PRIMARY KEY,
  huella TEXT NOT NULL,
  estado INTEGER NOT NULL,
  respuesta TEXT NOT NULL,
  creada INTEGER NOT NULL
);

-- La papelera del servidor: dónde estaba cada cosa borrada, para poder devolverla a su sitio. La copia vive en
-- .atenea/papelera/<copia>. Vale para archivos y para carpetas enteras.
CREATE TABLE IF NOT EXISTS papelera (
  id TEXT PRIMARY KEY,
  ruta TEXT NOT NULL,
  tipo TEXT NOT NULL,
  nombre TEXT NOT NULL,
  borrado TEXT NOT NULL,
  copia TEXT NOT NULL,
  sujeto TEXT
);
CREATE INDEX IF NOT EXISTS papelera_borrado ON papelera(borrado);

-- Las subidas por trozos, para poder reanudarlas.
CREATE TABLE IF NOT EXISTS subidas (
  id TEXT PRIMARY KEY,
  carpeta TEXT NOT NULL,
  nombre TEXT NOT NULL,
  bytes INTEGER,
  recibidos INTEGER NOT NULL DEFAULT 0,
  creada TEXT NOT NULL,
  caduca TEXT NOT NULL,
  cerrada TEXT,
  archivo_id TEXT,
  sujeto TEXT
);


-- Los perfiles de sincronización selectiva por dispositivo: qué espacios sincroniza y qué patrones ignora en cada uno.
-- ignorar_json es un array JSON de patrones glob con el estilo de .stignore (["/*/codigo/*", "node_modules"]).
CREATE TABLE IF NOT EXISTS perfiles_sync (
  dispositivo_id TEXT NOT NULL,
  espacio_id TEXT NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1,
  ignorar_json TEXT NOT NULL DEFAULT '[]',
  solo_lectura INTEGER NOT NULL DEFAULT 0,
  actualizado_en TEXT NOT NULL,
  PRIMARY KEY (dispositivo_id, espacio_id)
);
CREATE INDEX IF NOT EXISTS perfiles_sync_espacio ON perfiles_sync(espacio_id);

-- El registro de eventos, para que un cliente que reconecta con Last-Event-ID (§8) no pierda ninguno.
CREATE TABLE IF NOT EXISTS eventos (
  secuencia INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  id TEXT,
  fecha TEXT NOT NULL,
  datos TEXT NOT NULL
);
`;
