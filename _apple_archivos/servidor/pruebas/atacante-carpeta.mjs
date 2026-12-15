// El atacante de la prueba de la carrera, cuando lo que se cambia es una **carpeta**: sin parar, deja en el mismo
// nombre la carpeta de dentro o un enlace simbólico a una carpeta de fuera.
//
//   node pruebas/atacante-carpeta.mjs <objetivo> <carpeta-de-dentro> <carpeta-de-fuera>
//
// No vale `link` (no se puede enlazar una carpeta), así que se cambia con `rename` de dos pasos: la carpeta de dentro se
// aparca en `<objetivo>.a` y el enlace en `<objetivo>.b`, y cada vuelta pone una en su sitio y la otra en su aparcamiento.
// Entre los dos `rename` el nombre no existe un instante (eso da un 404 de más, que no es lo que se prueba); lo que
// importa es que, cuando existe, es una cosa o la otra, y que la de dentro no pierde su contenido al ir y venir.
//
// Va en un proceso aparte por lo mismo que `atacante.mjs`: en el mismo hilo no habría carrera de verdad.
// Se para solo a los 60 s, para no quedarse girando si la prueba que lo lanzó desaparece.

import { renameSync, symlinkSync } from "node:fs";

const [objetivo, dentro, fuera] = process.argv.slice(2);
if (!objetivo || !dentro || !fuera) {
  console.error("uso: atacante-carpeta.mjs <objetivo> <carpeta-de-dentro> <carpeta-de-fuera>");
  process.exit(2);
}

const aparcado = `${objetivo}.a`;
const enlace = `${objetivo}.b`;

// Se empieza con la carpeta de dentro en su sitio y el enlace aparcado.
try {
  renameSync(dentro, objetivo);
} catch {
  // si ya estaba, mejor
}
try {
  symlinkSync(fuera, enlace);
} catch {
  // ya estaba
}

const limite = Date.now() + 60_000;
for (;;) {
  if (Date.now() > limite) process.exit(0);
  // a enlace…
  try {
    renameSync(objetivo, aparcado);
  } catch {
    // se cruza con la vuelta de antes: se reintenta en la siguiente
  }
  try {
    renameSync(enlace, objetivo);
  } catch {
    // ídem
  }
  // …y otra vez a la carpeta de dentro.
  try {
    renameSync(objetivo, enlace);
  } catch {
    // ídem
  }
  try {
    renameSync(aparcado, objetivo);
  } catch {
    // ídem
  }
}
