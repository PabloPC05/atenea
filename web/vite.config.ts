// La construcción de la web de Archivos: Preact y TypeScript, sin nada de fuera en tiempo de ejecución.
//
// `base: './'` deja las rutas de los estáticos relativas: la web no sabe bajo qué prefijo la sirve la puerta
// (`/archivos/`). El servidor pone un `<base href>` en el index.html para que también cuadren los enlaces hondos,
// como `/archivos/Carpeta/archivo.pdf`.
import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Un mapa de código, para depurar en el navegador; no se enseña a quien no lo pida.
    sourcemap: true,
    assetsDir: 'estaticos',
  },
});
