// Un proceso hijo que hace de servicio de verdad: abre la base que le dicen y corre el reloj de los envíos como `servidor.mjs`
// (cada `cadaMs`), hasta que lo matan con `kill -9`. Es lo que hace falta para probar que ni una caída ni dos procesos mandan un
// correo dos veces (comprobación del PR #2, 3.1 y 3.3): en el mismo proceso no hay forma de matarse a mitad.
//
//   node prueba/hijos/reloj-de-envios.mjs <carpeta> [cadaMs]
//
// Nada real: lo que hay en la base son juguetes en 127.0.0.1.
import { join } from "node:path";

import { abrirAlmacen } from "../../almacen.mjs";
import { crearConectores } from "../../conectores.mjs";
import { crearMotor } from "../../motor.mjs";

const [carpeta, cada = "10"] = process.argv.slice(2);
const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
const conectores = crearConectores({
    permisos: { tokenDe: async () => "x", olvidar: () => {} },
    opciones: { base: carpeta },
    log: () => {}
});
const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0 });
process.stdout.write("listo\n");
// Sin esperar a la anterior: el cerrojo del motor es el que decide si arranca o no.
const reloj = setInterval(() => {
    motor.procesarEnvios().catch(() => {});
}, Number(cada) || 10);
reloj.ref();
