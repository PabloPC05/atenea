// El `/salud` de verdad, con la firma como la pone la puerta (comprobación del PR #2, 2.6): dice la versión del contrato que
// cumple y no cuenta un «sin confirmar» que ya no llena nadie.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { crearServicio, configuracion } from "../servidor.mjs";
import { firmar } from "../puerta.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));

test("2.6: /salud dice la versión del contrato que cumple y no cuenta el «sin confirmar» que siempre era 0", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-salud-"));
    const clave = "clave-de-la-puerta-para-la-prueba";
    try {
        const secretos = join(carpeta, "secretos");
        const config = {
            ...configuracion({}),
            datos: carpeta, cuentas: "", base: join(carpeta, "correo.db"), secretos,
            clavePuerta: join(secretos, "clave-puerta"), host: "127.0.0.1", puerto: 0, soloLectura: false
        };
        mkdirSync(secretos, { recursive: true, mode: 0o700 });
        writeFileSync(config.clavePuerta, `${clave}\n`, { mode: 0o600 });
        const servicio = await crearServicio({ config, log: () => {}, arrancarSincronizacion: false });
        try {
            await servicio.arrancar();
            for (let i = 0; i < 200 && !servicio.api.direccion(); i += 1) await esperar(10);
            const { port } = servicio.api.direccion();
            const hora = Date.now();
            const ruta = "/api/v1/correo/salud";
            const respuesta = await fetch(`http://127.0.0.1:${port}${ruta}`, {
                headers: {
                    "X-Atenea-Sujeto": "agente:pruebas", "X-Atenea-Permisos": "leer", "X-Atenea-Hora": String(hora),
                    "X-Atenea-Firma": firmar(clave, { metodo: "GET", ruta, sujeto: "agente:pruebas", permisos: "leer", hora, cuerpo: Buffer.alloc(0) })
                }
            });
            const salud = await respuesta.json();
            assert.equal(respuesta.status, 200, JSON.stringify(salud));
            // La que manda es la de `main`: la 0.6 (el aviso del §8, la idempotencia del §5 y el `siguiente` del §7). Estaba en
            // la 0.3, que era la de `main` cuando se escribió (comprobación del PR #2, 2.6 y 3.5).
            assert.equal(salud.contrato, "0.6", `«/salud» dice la versión ${salud.contrato} del contrato`);
            assert.equal(salud.envios.sin_confirmar, undefined, "/salud sigue contando un «sin confirmar» que ya no llena nadie");
            assert.equal(typeof salud.envios.dudosos, "number", "y sí cuenta los dudosos, que son los que hay que decidir");
        } finally {
            await servicio.parar();
        }
    } finally {
        rmSync(carpeta, { recursive: true, force: true });
    }
});

