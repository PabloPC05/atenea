// Un proceso hijo para la prueba de la caída: manda un correo con el motor de verdad y se queda colgado **en cuanto el proveedor
// ha dicho `250`**, sin llegar a apuntar el envío ni a escribir la copia en Enviados. El padre lo mata con `kill -9` en ese punto.
//
// Es la forma de reproducir «el proceso se murió justo después de que el proveedor aceptara» sin tener que acertar con un
// temporizador: el hijo avisa por la salida estándar de que ya está ahí y se queda esperando para siempre.
//
//   node prueba/hijos/envio-que-muere.mjs <carpeta> <cuenta> <mensaje...>
//
import { join } from "node:path";

import { abrirAlmacen } from "../../almacen.mjs";
import { crearConectores } from "../../conectores.mjs";
import { crearMotor } from "../../motor.mjs";

const [carpeta, cuenta, ...para] = process.argv.slice(2);
const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
const conectores = crearConectores({
    permisos: { tokenDe: async () => "x", olvidar: () => {} },
    opciones: { base: carpeta },
    log: () => {}
});

// El envío de verdad; cuando el proveedor acepta, se avisa y no se sigue. Lo que queda en la base es exactamente lo que deja un
// `kill -9` justo después del `250`: la fila en «enviando», con el proveedor ya enterado y sin la copia en Enviados.
const smtpDeVerdad = conectores.smtp;
const trampa = {
    ...conectores,
    smtp: async c => {
        const cliente = await smtpDeVerdad(c);
        const enviar = cliente.enviar.bind(cliente);
        return {
            ...cliente,
            enviar: async argumentos => {
                const r = await enviar(argumentos);
                process.stdout.write("aceptado\n");
                await new Promise(() => {});
                return r;
            }
        };
    }
};

const motor = crearMotor({ almacen, conectores: trampa, log: () => {}, retencionMs: 0 });
motor.llamar("enviar", { cuenta, para, asunto: "Se muere después del 250", texto: "Este correo se manda una sola vez." })
    .then(() => {
        process.stderr.write("el envío terminó, y no tenía que terminar\n");
        process.exit(1);
    })
    .catch(e => {
        process.stderr.write(`el envío falló: ${e?.message ?? e}\n`);
        process.exit(1);
    });
