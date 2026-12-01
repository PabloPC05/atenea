# syntax=docker/dockerfile:1

# La puerta de Atenea. Se compila en una etapa y la imagen final solo lleva lo necesario para correr.

FROM node:22-bookworm-slim AS construccion

WORKDIR /app

# Primero solo los manifiestos: si no cambian, esta capa se reutiliza.
COPY package.json package-lock.json ./
COPY paquetes/contrato/package.json paquetes/contrato/
COPY puerta/package.json puerta/
RUN npm ci

COPY tsconfig.base.json ./
COPY paquetes/contrato paquetes/contrato
COPY puerta puerta
RUN npm run build \
 && npm prune --omit=dev \
 && rm -rf puerta/dist/pruebas paquetes/contrato/dist/pruebas

FROM node:22-bookworm-slim AS ejecucion

ENV NODE_ENV=production \
    ATENEA_DATOS=/var/lib/atenea-puerta \
    ATENEA_ESCUCHA=0.0.0.0 \
    ATENEA_PUERTO=8790 \
    ATENEA_CONFIG=/etc/atenea/puerta.json

RUN useradd --system --uid 10001 --home-dir /var/lib/atenea-puerta --shell /usr/sbin/nologin atenea-puerta \
 && mkdir -p /var/lib/atenea-puerta \
 && chown atenea-puerta:atenea-puerta /var/lib/atenea-puerta

WORKDIR /app

COPY --from=construccion /app/package.json ./package.json
COPY --from=construccion /app/node_modules ./node_modules
COPY --from=construccion /app/paquetes/contrato/package.json ./paquetes/contrato/package.json
COPY --from=construccion /app/paquetes/contrato/dist ./paquetes/contrato/dist
COPY --from=construccion /app/puerta/package.json ./puerta/package.json
COPY --from=construccion /app/puerta/dist ./puerta/dist

# La AGPL-3.0 va con el programa: la imagen que se distribuye lleva su licencia.
COPY LICENSE /usr/share/licenses/atenea-puerta/LICENSE

# Que el usuario de la puerta pueda leerlo todo aunque el contexto traiga modos raros.
RUN chmod -R a+rX /app

USER atenea-puerta

EXPOSE 8790

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.ATENEA_PUERTO || '8790') + '/salud').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "puerta/dist/main.js"]
