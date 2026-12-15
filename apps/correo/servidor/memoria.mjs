// La memoria, vista desde el correo: **solo para leer**. La memoria no es una aplicación más del correo ni vive en este servidor;
// es una carpeta de notas en Markdown con git (contrato §1). Aquí solo se mira qué notas citan un correo, que es lo que pide
// `GET /api/v1/correo/usos/<id>` (§6).
//
// Si la instalación no le da la carpeta (`ATENEA_MEMORIA`), el correo no sabe nada de la memoria y lo dice: no se inventa una lista
// de usos.
//
// Se lee de disco cada vez y no se guarda índice: son notas, cambian a mano, y un índice que se queda viejo es peor que leerlas.
// Se saltan los directorios ocultos y `.git`, y los ficheros de más de `MAX_NOTA` bytes.
//
// Sin dependencias.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { textoCitaId } from "./ids.mjs";

/** Lo máximo que se lee de una nota (una nota de la memoria es texto; esto solo evita leer un binario enorme). */
const MAX_NOTA = 2 * 1024 * 1024;

/**
 * `carpeta` es la raíz de la memoria (o `null`). Devuelve `{ usosDe(id) → [{ nota, titulo, cita }] }`.
 */
export function crearMemoria({ carpeta = null, log = () => {} } = {}) {
    /** Las notas `.md` que hay, con su ruta relativa (la que se enseña). */
    function notas() {
        if (!carpeta) return [];
        const salida = [];
        const recorrer = (dir, fondo) => {
            let entradas;
            try {
                entradas = readdirSync(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const e of entradas) {
                if (e.name.startsWith(".") || e.name === "node_modules") continue;
                const ruta = join(dir, e.name);
                if (e.isDirectory()) {
                    if (fondo < 8) recorrer(ruta, fondo + 1);
                    continue;
                }
                if (!e.name.toLowerCase().endsWith(".md")) continue;
                try {
                    if (statSync(ruta).size > MAX_NOTA) continue;
                } catch {
                    continue;
                }
                salida.push({ ruta, nombre: relative(carpeta, ruta) });
            }
        };
        recorrer(carpeta, 0);
        return salida;
    }

    /** El título de una nota: su primer `# …`, o su nombre de fichero. */
    function tituloDe(texto, nombre) {
        const m = /^#\s+(.+)$/m.exec(texto);
        return m ? m[1].trim() : nombre.replace(/\.md$/i, "");
    }

    /** Las notas que citan un `c_`: `[{ id, nota, titulo, cita }]` (`id` y `nota` valen lo mismo: la ruta de la nota, §6), con la línea de la cita si se puede. */
    function usosDe(id) {
        if (!carpeta) return [];
        const salida = [];
        for (const n of notas()) {
            let texto;
            try {
                texto = readFileSync(n.ruta, "utf8");
            } catch (e) {
                log("no pude leer una nota de la memoria", { nota: n.nombre, error: e.message });
                continue;
            }
            if (!textoCitaId(texto, id)) continue;
            const linea = texto.split("\n").find(l => l.includes(id)) ?? "";
            const cita = /\[correo:[^\]]*\]/.exec(linea)?.[0] ?? `[correo: ${id}]`;
            salida.push({ id: n.nombre, nota: n.nombre, titulo: tituloDe(texto, n.nombre), cita });
        }
        return salida.sort((a, b) => a.nota.localeCompare(b.nota));
    }

    return { usosDe, notas: () => notas().map(n => n.nombre) };
}
