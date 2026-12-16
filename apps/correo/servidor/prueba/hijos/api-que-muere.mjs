// Un proceso hijo que hace de **servicio** (API y motor) sobre la base que le dicen, con una trampa en el SMTP: en cuanto el
// proveedor acepta el mensaje avisa por la salida estándar y se queda colgado, para que el padre lo mate con `kill -9` justo ahí.
// Es el caso de la comprobación del PR #2, 3.4: el correo está entregado y la respuesta no se llegó a guardar.
//
//   node prueba/hijos/api-que-muere.mjs <carpeta> <clave-de-la-puerta>
//
// Lo mismo que hace `servidor.mjs` al montar la API (la idempotencia y `respuestaDeEnvio`), que es lo que se prueba.
import { join } from "node:path";

import { abrirAlmacen } from "../../almacen.mjs";
import { crearApi } from "../../api.mjs";
import { crearConectores } from "../../conectores.mjs";
import { crearMotor } from "../../motor.mjs";

const [carpeta, clave] = process.argv.slice(2);
const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
const conectores = crearConectores({
    permisos: { tokenDe: async () => "x", olvidar: () => {} },
    opciones: { base: carpeta },
    log: () => {}
});

const smtpDeVerdad = conectores.smtp;
const trampa = {
    ...conectores,
    smtp: async cuenta => {
        const cliente = await smtpDeVerdad(cuenta);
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
const api = crearApi({
    host: "127.0.0.1", puerto: 0,
    llamar: (accion, argumentos, contexto) => motor.llamar(accion, argumentos, contexto),
    respuestaDeEnvio: motor.respuestaDeEnvio,
    clave: () => clave,
    idempotencia: almacen.idempotencia,
    guardarIdempotencia: almacen.guardarIdempotencia,
    reservarIdempotencia: almacen.reservarIdempotencia,
    liberarIdempotencia: almacen.liberarIdempotencia,
    log: () => {}
});
api.arrancar();
for (let i = 0; i < 200 && !api.direccion(); i += 1) await new Promise(r => setTimeout(r, 10));
process.stdout.write(`puerto ${api.direccion()?.port}\n`);
