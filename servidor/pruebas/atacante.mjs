// El atacante de la prueba de la carrera: sin parar, deja en el mismo nombre una de las plantillas que se le dan (un
// archivo de dentro de la raíz y un enlace simbólico a un archivo de fuera).
//
// Va en un proceso aparte a propósito: en el mismo hilo no habría carrera de verdad —el servidor no cede el turno entre
// comprobar y abrir—, pero el sistema sí puede pararlo entre las dos llamadas al sistema, que es lo que pasaba.
//
//   node pruebas/atacante.mjs <objetivo> <plantilla…>
//
// Se para con `kill` desde la prueba (es su proceso hijo, y solo ese).

import { linkSync, renameSync } from "node:fs";

const [objetivo, ...plantillas] = process.argv.slice(2);
if (!objetivo || plantillas.length === 0) {
  console.error("uso: atacante.mjs <objetivo> <plantilla…>");
  process.exit(2);
}

// `link` + `rename` en vez de `unlink` + `symlink`: el nombre no se queda sin nada en ningún momento (eso daría 404 de
// más, que no es lo que se prueba) y cada vuelta son dos llamadas al sistema, así que la ventana se pisa muchas veces.
//
// Y se para solo a los 60 s: si la prueba que lo lanzó se va sin matarlo (un cuelgue, un `kill` de fuera), no se queda
// girando en la máquina de nadie.
const limite = Date.now() + 60_000;
for (;;) {
  if (Date.now() > limite) process.exit(0);
  for (const plantilla of plantillas) {
    try {
      linkSync(plantilla, `${objetivo}.cambiando`);
      renameSync(`${objetivo}.cambiando`, objetivo);
    } catch {
      // Si se cruza con el otro `rename`, se prueba otra vez en la vuelta siguiente.
    }
  }
}
