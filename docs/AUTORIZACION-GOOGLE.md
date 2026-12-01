# Autorizar una cuenta de Google (Gmail y Google Workspace)

Este servidor **no trae ningún cliente OAuth dentro**: cada instalación crea el suyo en Google Cloud y lo deja en un archivo de su
carpeta de secretos. El identificador de cliente no es un secreto, pero es de cada instalación, y el contrato (§9) pide los secretos
en archivos y no metidos en el programa. Sin cliente propio no se puede autorizar ninguna cuenta de Google.

## 1. El proyecto

1. Entra en <https://console.cloud.google.com/> con la cuenta que vaya a administrar la instalación (no hace falta que sea la del
   buzón).
2. Crea un proyecto (por ejemplo `atenea-correo`) y selecciónalo.

## 2. La API de Gmail

1. **APIs y servicios → Biblioteca**, busca **Gmail API** y pulsa **Habilitar**.
2. No hace falta habilitar nada más: la cuenta se lee y se escribe por la API de Gmail.

## 3. La pantalla de consentimiento

1. **APIs y servicios → Pantalla de consentimiento de OAuth**.
2. Tipo de usuario: **Externo** (o **Interno** si es Google Workspace y solo quieres cuentas de tu dominio; es lo más cómodo).
3. Rellena lo obligatorio (nombre de la aplicación, correo de asistencia, correo del desarrollador). El nombre es el que verá quien
   consienta: pon algo que reconozca, por ejemplo «Correo de Atenea».
4. **Permisos (scopes)**: añade uno solo:
   `https://mail.google.com/` (correo completo: leer, escribir, enviar y borrar). Es el que pide el servidor y el que hace falta para
   que `marcar`, `mover` y `enviar` funcionen.
5. En **Usuarios de prueba**, añade la dirección (o las direcciones) de los buzones que vayas a conectar mientras la aplicación esté
   en modo de prueba.

> En modo de prueba, Google caduca el `refresh_token` a los **7 días** y hay que volver a autorizar. Para uso de verdad, publica la
> aplicación (**Publicar aplicación**) o usa el tipo **Interno** de Workspace. Publicada y sin verificación, Google muestra un aviso
> de «aplicación no verificada»: es normal en una instalación propia, y se puede continuar por **Configuración avanzada**.

## 4. El cliente OAuth

1. **APIs y servicios → Credenciales → Crear credenciales → ID de cliente de OAuth**.
2. Tipo: **Aplicación web**.
3. **URI de redirección autorizado**: la dirección pública de esta instalación y la ruta del contrato, con el proveedor:

   ```
   https://atenea.ejemplo.com/api/v1/correo/oauth/volver?proveedor=google
   ```

   Tiene que coincidir **exactamente** con lo que mande el servidor, que la construye con `ATENEA_URL`. Si `ATENEA_URL` está vacía,
   el servidor no puede autorizar nada y lo dice (`sin_url`).
4. Guarda el **identificador de cliente** y el **secreto de cliente**.

## 5. Dejarlo en la instalación

El secreto, en un archivo (no en una variable de entorno):

```sh
install -m 600 /dev/null /var/lib/atenea-correo/secretos/google-secreto
printf '%s' 'EL-SECRETO-DE-CLIENTE' > /var/lib/atenea-correo/secretos/google-secreto
```

Y la configuración del servicio:

```ini
Environment=ATENEA_URL=https://atenea.ejemplo.com
Environment=ATENEA_GOOGLE_CLIENTE=1234567890-abc.apps.googleusercontent.com
Environment=ATENEA_GOOGLE_SECRETO=/var/lib/atenea-correo/secretos/google-secreto
```

Con eso, una cuenta de Gmail se da de alta sin decir el cliente:

```sh
curl -X POST https://…/api/v1/correo/cuentas … [firmado por la puerta]
{ "correo": "ana@ejemplo.com", "tipo": "gmail", "oauth": { "proveedor": "google" } }
```

Si prefieres un cliente solo para esa cuenta, pásalo en la petición (`oauth.cliente` y `oauth.secreto`). Lo que venga en la petición
manda sobre lo de la instalación.

## 6. Autorizar

1. `POST /api/v1/correo/cuentas/<id>/autorizar` devuelve `{ cuenta, proveedor, estado, url }`.
2. Abre la `url` en el navegador, elige la cuenta y consiente.
3. Google vuelve a `…/api/v1/correo/oauth/volver?code=…&state=…&proveedor=google`. Ahí se canjea el código, se guarda el
   `refresh_token` en `<id>.refresco` (0600) y la cuenta queda lista.
4. El `state` es de un solo uso, dura **10 minutos** y está atado a esa cuenta: un enlace de consentimiento de
   otra instalación, repetido o viejo se rechaza. La vuelta es una **ruta pública** (contrato §3): la puerta la deja pasar sin
   sesión, porque la cookie de sesión no viaja en una redirección desde Google.
5. El canje va con **PKCE** (`S256`): el `code_challenge` sale en la URL y el `code_verifier` se manda al canjear, así que un código
   robado por el camino no sirve.

Comprueba con `POST /api/v1/correo/cuentas/<id>/probar`: abre IMAP y SMTP y cuenta lo que pasa (no manda nada).

## Lo que hay que saber

- **La cuota es por usuario y la comparten todos los clientes de esa cuenta** (la web del correo, el avisador, los agentes). Este servidor se
  queda con una décima parte (1.500 unidades por minuto; `ATENEA_CORREO_CUOTA_GMAIL`) y, si aun así Google contesta `403` de cuota o
  `429`, la cuenta se para y espera cada vez más. No vuelve a los 15 s.
- **Si la ventana inicial no cabe** (`ATENEA_CORREO_MAX_INICIAL`, 3.000 correos), no se apunta el `historyId` a propósito: la próxima
  pasada vuelve a empezar la ventana, y `/salud` lo dice (`inicialCortada`) hasta que termine. Lo que ya está no se duplica.
- **Un 403 en los metadatos de un correo no es «este correo no se puede leer»**: es «Google dice que pare», y para la cuenta entera.
- Revocar el acceso en <https://myaccount.google.com/permissions> deja la cuenta con `401` hasta que se vuelva a autorizar.
