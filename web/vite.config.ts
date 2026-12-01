// La web de Correo se construye con Vite en `dist/`, con `base: './'` para que funcione bajo `/<app>/` sin saber nada más del
// dominio de la instalación (las webs de la suite). El servidor le pone un `<base href="/correo/">` al `index.html` al servirlo,
// así que los estáticos se resuelven bien también desde un enlace directo hondo (`/correo/correo/c_…`).

import preact from "@preact/preset-vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
    base: "./",
    plugins: [preact()],
    build: {
        outDir: "dist",
        sourcemap: false,
        target: "es2022",
        assetsDir: "assets"
    },
    server: { port: 5273, strictPort: true },
    preview: { port: 5274, strictPort: true },
    test: {
        // jsdom y no happy-dom: DOMPurify necesita un DOM entero de verdad (con happy-dom deja pasar un `<script>`, que es
        // justo lo que hay que comprobar aquí). `web-comun.md` deja elegir entre los dos.
        environment: "jsdom",
        include: ["pruebas/**/*.pruebas.ts", "pruebas/**/*.pruebas.tsx"],
        setupFiles: ["pruebas/preparar.ts"],
        reporters: ["default"],
        // Las de punta a punta son de Playwright (`pruebas/e2e`).
        exclude: ["node_modules/**", "pruebas/e2e/**"]
    }
});
