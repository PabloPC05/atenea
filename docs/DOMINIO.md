# El dominio de tu instalación

Atenea se instala como Nextcloud o Immich: en tu servidor, con **tu propio dominio** (o un subdominio de uno tuyo) y HTTPS, detrás de
un proxy. Esta guía explica por qué hace falta, cómo se pone y qué hacer si no tienes dominio.

## Por qué hace falta un nombre

- **Las passkeys van atadas a un dominio.** Así nadie puede usarlas en una web falsa. Sobre una dirección IP no se pueden registrar.
- **Las apps de iPhone y Mac exigen HTTPS** con un certificado válido, y un certificado válido necesita un nombre.
- **Los agentes en la nube** (Claude en la web o en el móvil, ChatGPT…) se conectan desde sus servidores y solo llegan a una dirección
  HTTPS pública. Los agentes que corren en tu ordenador no lo necesitan.

**Elige un nombre que vayas a mantener.** Si cambias de dominio, las passkeys de antes dejan de valer: se registran otra vez con el
enlace de recuperación (`atenea-puerta orden enlace-recuperacion`) y las apps se vuelven a emparejar. No se pierde nada, pero es un
rato de trabajo.

## Con tu propio dominio (lo recomendado)

1. **DNS**: un registro `A` (y `AAAA` si tienes IPv6) de `atenea.ejemplo.com` a la IP pública de tu casa o de tu servidor. Si esa IP
   cambia, actualízala sola con la API de tu proveedor de DNS (`ddclient` y similares).
2. **Router**: abre los puertos 443 y 80 hacia el servidor (el 80 solo hace falta para que el proxy consiga el certificado).
3. **El proxy**, delante de la puerta (que escucha en `127.0.0.1:8790`). Con Caddy, que saca y renueva el certificado solo:

   ```caddy
   atenea.ejemplo.com {
   	reverse_proxy 127.0.0.1:8790
   }
   ```

   Con nginx (el certificado, por ejemplo, con `certbot`):

   ```nginx
   server {
       listen 443 ssl;
       server_name atenea.ejemplo.com;
       ssl_certificate     /etc/letsencrypt/live/atenea.ejemplo.com/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/atenea.ejemplo.com/privkey.pem;

       client_max_body_size 0;          # el límite de tamaño lo pone Atenea
       location / {
           proxy_pass http://127.0.0.1:8790;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_buffering off;         # los eventos en vivo (SSE)
           proxy_request_buffering off; # las subidas, en flujo
           proxy_read_timeout 1h;
       }
   }
   ```

4. **La puerta**: pon el origen en su configuración (`"origen": "https://atenea.ejemplo.com"` o `ATENEA_DOMINIO=atenea.ejemplo.com`).
5. Abre `https://atenea.ejemplo.com` y escribe el código del primer arranque, que sale en el registro de la puerta.

Si quieres la web en un dominio y la API en otro, o la web dentro de otra que ya tienes, mira
[más abajo](#la-web-dentro-de-otra-web-y-la-api-en-otro-dominio).

La puerta cree la IP del visitante que le pasa el proxy (el último salto de `X-Forwarded-For`) solo si la petición le llega desde la
propia máquina o la red privada, y nunca da por buena una petición por venir de `127.0.0.1`: con un proxy delante, todo llega de ahí.

## La web dentro de otra web y la API en otro dominio

Si ya tienes una web en un dominio (un panel, `panel.ejemplo.com`) y quieres que las webs de Correo y Archivos vivan dentro de ella
(`panel.ejemplo.com/correo/`, `panel.ejemplo.com/archivos/`), mientras las apps y los agentes hablan con otro dominio
(`nube.ejemplo.com`), la puerta lo admite desde la v0.7 del contrato. Con un solo dominio no hace falta nada de esto.

**Qué va en cada sitio:**

| | `panel.ejemplo.com` (la web) | `nube.ejemplo.com` (la API) |
|---|---|---|
| Passkeys y cookie de sesión | sí, solo aquí | no (una cookie aquí no cuenta) |
| La página de la puerta (entrar, dispositivos, emparejar) | en `/atenea/` (`rutaPuerta`) | `/` manda a la de la web |
| Las webs de Correo y Archivos | `/correo/`, `/archivos/` | mandan a la de la web |
| `/api/v1/*` | sí, **solo con la cookie** (lo usan esas webs) | sí, **solo con claves** (apps de Apple, agentes, comando, MCP) |
| Emparejar y los tokens de avisos | no (421) | sí |
| Enlaces compartidos de Archivos | mandan a la API | sí, sin sesión |
| Vuelta del OAuth de Correo | sí, sin sesión | manda a la web |
| `/`, y las `/api/<nombre>` sin versión | **de la otra web**: el proxy no se las manda a la puerta | — |

La puerta mira el `Host` de cada petición (el que le pasa el proxy) y **rechaza con 421 uno que no sea ninguno de los dos**.

**La puerta** (`puerta.json`, o las variables de al lado):

```json
{
  "origen": "https://panel.ejemplo.com",
  "origenApi": "https://nube.ejemplo.com",
  "rutaPuerta": "/atenea/"
}
```

`origen` es el de la web (`ATENEA_ORIGEN` o `ATENEA_ORIGEN_WEB`) y `origenApi` el de la API (`ATENEA_ORIGEN_API`); `rutaPuerta`
(`ATENEA_RUTA_PUERTA`), la ruta de la página de la puerta y de su `auth/`. Si alguna cookie de la otra web se llamara como la de
Atenea, `cookieNombre` (`ATENEA_COOKIE_NOMBRE`) la cambia. El RP ID de las passkeys es el dominio de la web; `rpId` lo puede fijar
en un sufijo suyo (`ejemplo.com`), nunca en el de la API ni en un dominio de primer nivel. En las rutas públicas de cada app, la que
tiene que ir por la web lleva `"origen": "web"` (la vuelta del OAuth de Correo); las demás van por la API. Y a cada app, su dirección
pública: a Correo (`ATENEA_URL`) la de la web, que es donde vuelve el OAuth; a Archivos (`ATENEA_ARCHIVOS_URL_PUBLICA`) la de la API,
que es donde van los enlaces compartidos.

**El proxy.** En el dominio de la otra web van a la puerta **exactamente** estas rutas, y ninguna más:

- `/atenea` y `/atenea/…` (la página de la puerta y su `auth/`; si cambias `rutaPuerta`, la tuya);
- `/api/v1/…`;
- `/correo` y `/correo/…`, `/archivos` y `/archivos/…` (una pareja por cada app con web).

Todo lo demás, `/` incluida, sigue yendo a la otra web. En el dominio de la API, todo va a la puerta. Con Caddy (la otra web,
en el ejemplo, escucha en `127.0.0.1:3000`):

```caddy
panel.ejemplo.com {
	@atenea path /atenea /atenea/* /api/v1/* /correo /correo/* /archivos /archivos/*
	handle @atenea {
		reverse_proxy 127.0.0.1:8790
	}
	handle {
		reverse_proxy 127.0.0.1:3000
	}
}

nube.ejemplo.com {
	reverse_proxy 127.0.0.1:8790
}
```

Caddy pasa el `Host` tal cual y pone `X-Forwarded-For`, que es lo que mira la puerta. Con nginx, lo común en un archivo aparte
(`/etc/nginx/atenea-puerta.conf`):

```nginx
proxy_pass http://127.0.0.1:8790;
proxy_set_header Host $host;                 # la puerta distingue la web de la API por esto
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_buffering off;                         # los eventos en vivo (SSE)
proxy_request_buffering off;                 # las subidas, en flujo
proxy_read_timeout 1h;
client_max_body_size 0;                      # el límite de tamaño lo pone Atenea
```

y los dos `server`:

```nginx
server {
    listen 443 ssl;
    server_name panel.ejemplo.com;
    ssl_certificate     /etc/letsencrypt/live/panel.ejemplo.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/panel.ejemplo.com/privkey.pem;

    # Lo de Atenea, y nada más. `^~` gana a cualquier `location` con expresión regular de la otra web.
    location = /atenea      { include /etc/nginx/atenea-puerta.conf; }
    location ^~ /atenea/    { include /etc/nginx/atenea-puerta.conf; }
    location ^~ /api/v1/    { include /etc/nginx/atenea-puerta.conf; }
    location = /correo      { include /etc/nginx/atenea-puerta.conf; }
    location ^~ /correo/    { include /etc/nginx/atenea-puerta.conf; }
    location = /archivos    { include /etc/nginx/atenea-puerta.conf; }
    location ^~ /archivos/  { include /etc/nginx/atenea-puerta.conf; }

    # Lo demás, `/` incluida, es de la otra web.
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
    }
}

server {
    listen 443 ssl;
    server_name nube.ejemplo.com;
    ssl_certificate     /etc/letsencrypt/live/nube.ejemplo.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/nube.ejemplo.com/privkey.pem;

    location / { include /etc/nginx/atenea-puerta.conf; }
}
```

**El riesgo de compartir origen.** La web de Atenea y la otra viven en el mismo origen (`https://panel.ejemplo.com`), y para el
navegador son la misma web: la cookie de sesión de Atenea es `HttpOnly` (un script no la lee) y no va a las rutas de la otra web,
pero **un fallo de XSS en la otra web le deja a quien lo aproveche hacer peticiones a `/api/v1/…` con tu sesión** (leer y enviar
correo, borrar archivos, crear un código para emparejar un aparato suyo), porque salen del mismo origen y pasan el
`Sec-Fetch-Site: same-origin` y el `Origin`. Atenea pasa a ser tan segura como la menos segura de las dos webs. Si no te fías del
todo de la otra web, dale a Atenea su propio dominio para la web (`atenea.ejemplo.com`, con `rutaPuerta` en `/`): sigue pudiendo ir
con la API en otro.

## Si no tienes dominio

### Comprar uno

Es lo más fácil: cuesta unos 10 € al año en cualquier registrador, y algunas terminaciones menos. Después, la sección de arriba.

### Tailscale Funnel: sin dominio y sin abrir puertos

Tailscale te da una dirección pública con HTTPS, `https://<máquina>.<tu-red>.ts.net`, y funciona aunque tu operadora no te deje abrir
puertos (CG-NAT). El cifrado acaba en tu servidor: Tailscale no ve lo que pasa por ahí. Quien se conecta no necesita Tailscale.

1. Instala Tailscale en el servidor y entra con tu cuenta.
2. Activa los certificados HTTPS y Funnel para esa máquina en la consola de Tailscale (la primera vez, el propio comando te da el
   enlace).
3. `tailscale funnel --bg 8790`
4. En la puerta, `"origen": "https://<máquina>.<tu-red>.ts.net"`.

Pegas: dependes de una empresa y de su plan gratuito; tiene límites de ancho de banda que no publica (los archivos grandes irán más
despacio); el nombre lo pone Tailscale; y necesitas una cuenta. Comprueba en el registro de la puerta que ve la IP de cada visitante:
si todas salen como `127.0.0.1`, los límites de intentos se comparten entre todos.

### DNS dinámico gratis: sin dominio, abriendo puertos

DuckDNS (`tunombre.duckdns.org`) o deSEC (`tunombre.dedyn.io`) te dan gratis un subdominio que apunta a la IP de tu casa. Una tarea
pequeña lo actualiza cada pocos minutos; por ejemplo, con DuckDNS:

```sh
curl -fsS "https://www.duckdns.org/update?domains=tunombre&token=$(cat /ruta/al/token-duckdns)&ip="
```

A partir de ahí, como con un dominio propio (router, proxy y puerta). Pegas: hay que abrir los puertos 80 y 443, no sirve con CG-NAT
y dependes de un servicio gratuito: si cierra, pierdes el nombre.

### Cloudflare Tunnel: con dominio, sin abrir puertos

Si tienes dominio pero no puedes abrir puertos, Cloudflare Tunnel lo saca a internet. Pega importante: **Cloudflare descifra todo el
tráfico**, así que ve tu correo y tus archivos. En el plan gratuito, además, cada petición tiene un límite de 100 MB.

### Lo que no sirve

- **La IP sola**: sin nombre no hay passkeys, así que no habría forma de entrar.
- **Solo la red de casa** (`atenea.local` con un certificado propio): hay que instalar ese certificado en cada aparato y desde fuera de
  casa no funciona.
- **Nombres que cambian con la IP** (`1-2-3-4.sslip.io` y parecidos): al cambiar la IP cambia el nombre y se pierden las passkeys.

## ¿Mi operadora usa CG-NAT?

Mira en tu router la IP de su lado de internet (WAN) y compárala con la que te da cualquier web de «cuál es mi IP». Si no coinciden, o
la del router empieza por `100.64` a `100.127`, estás detrás de CG-NAT: abrir puertos no te va a servir, y te toca Tailscale Funnel,
Cloudflare Tunnel o pedirle a tu operadora una IP pública.
