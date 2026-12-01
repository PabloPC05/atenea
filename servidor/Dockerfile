# Atenea · Archivos: el servidor.
#
# Sin dependencias de npm: solo Node 22 (el índice va con `node:sqlite`, que viene dentro). Lo que sí hace falta del
# sistema es `pdftotext` (poppler, para leer los PDF) y `unzip` (para lo de Office y OpenDocument); si faltan, el
# servidor arranca igual y lo dice cuando alguien pide leer un documento de esos (422 con el motivo).
#
#   docker build -t atenea-archivos .
#   docker run --rm -p 127.0.0.1:8792:8792 \
#     -v atenea-archivos-datos:/var/lib/atenea-archivos \
#     -v /ruta/a/la-clave-de-la-puerta:/run/credenciales/archivos-clave:ro \
#     atenea-archivos
#
# Los datos van en /var/lib/atenea-archivos y la clave compartida con la puerta en un archivo (§9): nunca en una
# variable de entorno ni en la imagen.

FROM node:22-alpine AS base

# Del sistema solo lo que hace falta para leer documentos.
RUN apk add --no-cache poppler-utils unzip tini

WORKDIR /app

# El paquete no tiene dependencias, así que no hay `npm install`: se copia y ya.
COPY package.json ./
COPY src ./src
COPY bin ./bin

# Los datos del servicio, con su dueño, en la carpeta que pide el contrato (§9).
RUN mkdir -p /var/lib/atenea-archivos/archivos /var/lib/atenea-archivos/indice \
    && chown -R node:node /var/lib/atenea-archivos

# Dentro del contenedor escucha en todas sus direcciones, porque la puerta va en otro contenedor de la red de Docker;
# fuera solo se publica donde diga el compose (127.0.0.1). Está contado en docs/API.md.
ENV ATENEA_ARCHIVOS_RAIZ=/var/lib/atenea-archivos/archivos \
    ATENEA_ARCHIVOS_INDICE=/var/lib/atenea-archivos/indice/index.sqlite \
    ATENEA_ARCHIVOS_ESCUCHA=0.0.0.0 \
    ATENEA_ARCHIVOS_PUERTO=8792 \
    ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO=/run/credenciales/archivos-clave \
    NODE_ENV=production

USER node

VOLUME ["/var/lib/atenea-archivos"]
EXPOSE 8792

# `tini` recoge las señales para que se pare bien (y no queden subidas a medias en el índice).
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/principal.mjs"]
