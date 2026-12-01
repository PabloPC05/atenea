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

La puerta cree la IP del visitante que le pasa el proxy (el último salto de `X-Forwarded-For`) solo si la petición le llega desde la
propia máquina o la red privada, y nunca da por buena una petición por venir de `127.0.0.1`: con un proxy delante, todo llega de ahí.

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
