// Arranca la app y la puerta de juguete y se queda escuchando (es lo que lanza Playwright como `webServer`).
//
//   node pruebas/e2e/juguete/arrancar.mjs

import { levantarAplicacion } from "./aplicacion.mjs";
import { levantarPuerta } from "./puerta.mjs";

const PUERTO = Number(process.env.ATENEA_PRUEBA_PUERTO ?? 8799);

const aplicacion = await levantarAplicacion();
const puerta = await levantarPuerta({ puerto: PUERTO, appPuerto: aplicacion.puerto });
console.log(JSON.stringify({ mensaje: "juguete en marcha", url: puerta.url, app: aplicacion.puerto }));

const parar = () => {
    puerta.cerrar();
    aplicacion.cerrar();
    process.exit(0);
};
process.on("SIGTERM", parar);
process.on("SIGINT", parar);
