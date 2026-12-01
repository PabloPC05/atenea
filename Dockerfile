# El servidor de correo de Atenea, en una imagen sin nada más que Node 22.
#
#   docker build -t atenea-correo .
#   docker run --rm -p 127.0.0.1:8791:8791 -v atenea-correo-datos:/var/lib/atenea-correo atenea-correo
#
# Los secretos, montados como archivos (nunca en el entorno): la clave de la puerta en
# `/var/lib/atenea-correo/secretos/clave-puerta` y, si hay cuentas con contraseña u OAuth, los suyos.
# No se publica fuera de 127.0.0.1: solo la puerta de Atenea habla con este puerto.

FROM node:22-slim

# Sin dependencias: el servidor es JavaScript a secas y la base la trae Node (`node:sqlite`).
WORKDIR /app
COPY servidor/ ./servidor/

ENV NODE_ENV=production \
    ATENEA_CORREO_DATOS=/var/lib/atenea-correo \
    ATENEA_CORREO_HOST=0.0.0.0 \
    ATENEA_CORREO_PUERTO=8791

# La carpeta de datos, del usuario sin privilegios (el 1000 de la imagen es `node`).
RUN mkdir -p "$ATENEA_CORREO_DATOS" \
    && chown -R node:node "$ATENEA_CORREO_DATOS" \
    && chmod 700 "$ATENEA_CORREO_DATOS"

USER node

# Que el contenedor esté «vivo» es que la API conteste la señal de vida: `GET /salud` sin firma contesta 200 con `{ ok, vivo }`
# (con firma es la salud de verdad, que pide `leer`).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.ATENEA_CORREO_PUERTO||8791)+'/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

EXPOSE 8791
STOPSIGNAL SIGTERM
CMD ["node", "servidor/servidor.mjs"]
