// Un proceso hijo para la prueba de la base ocupada (comprobación del PR #2, 3.5): abre la base de verdad, toma el cerrojo de
// escritura (`BEGIN IMMEDIATE`), escribe y **avisa** de que lo tiene; lo suelta solo, un segundo después, y se va. No espera a nadie
// por la entrada estándar a propósito: el padre se queda bloqueado abriendo la base y no podría contestarle.
//
//   node prueba/hijos/base-ocupada.mjs <carpeta>
//
import { join } from "node:path";

import { abrirAlmacen } from "../../almacen.mjs";

const [carpeta] = process.argv.slice(2);
const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
try {
    almacen.enTransaccion(() => {
        almacen.db.prepare("INSERT INTO estado (clave, valor) VALUES (?, ?)").run("prueba:base-ocupada", "\"sí\"");
        process.stdout.write("ocupada\n");
        // El cerrojo se mantiene mientras el proceso duerme: así el padre abre la base con otro ocupándola.
        const hasta = Date.now() + 1_000;
        while (Date.now() < hasta) {
            // espera de verdad (no hay `Atomics.wait` sin un `SharedArrayBuffer`, y aquí una espera ocupada es lo más corto)
        }
    });
} finally {
    almacen.cerrar();
}
