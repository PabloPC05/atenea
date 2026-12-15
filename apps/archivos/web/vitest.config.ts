// Las pruebas de la web: Vitest con happy-dom y Testing Library.
import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  test: {
    // La dirección del documento importa: la web saca su prefijo (`/archivos`) de ahí, como en el navegador.
    environmentOptions: {
      happyDOM: { url: 'http://127.0.0.1:18790/archivos/' },
    },
    environment: 'happy-dom',
    // Las fechas se enseñan en la hora de quien mira (en el navegador, la suya); en las pruebas, siempre UTC para que
    // las expectativas no dependan de la máquina.
    env: { TZ: 'UTC' },
    include: ['pruebas/**/*.prueba.{ts,tsx}'],
    restoreMocks: true,
    globals: false,
  },
});
