# Autorizar una cuenta de Microsoft 365

Igual que con Google, **el cliente OAuth es de cada instalación**: el identificador no es secreto, pero es tuyo, y el contrato (§9)
pide los secretos en archivos. Este servidor no lleva ninguno dentro.

Microsoft 365 se lee y se escribe por **IMAP y SMTP con OAuth** (XOAUTH2), no por Graph: el ámbito que se pide es el de esos dos
protocolos.

## 1. El registro de la aplicación

1. Entra en <https://entra.microsoft.com/> (o en el centro de administración de Microsoft 365 → **Aplicaciones → Registrar una
   aplicación**).
2. **Nuevo registro**: nombre (por ejemplo `Correo de Atenea`) y **cuentas de cualquier organización** (o solo las de tu
   organización, si el buzón es de tu empresa).
3. Apunta el **Id. de aplicación (cliente)** y el **Id. de directorio (inquilino)**.

## 2. El URI de redirección

1. **Autenticación → Agregar una plataforma → Aplicación web**.
2. URI de redirección:

   ```
   https://atenea.ejemplo.com/api/v1/correo/oauth/volver?proveedor=microsoft
   ```

   El servidor la construye con `ATENEA_URL`: tiene que coincidir exactamente.

## 3. Los permisos

1. **Permisos de API → Agregar un permiso → APIs de Microsoft Graph → Permisos delegados**.
2. Añade estos dos:
   - `IMAP.AccessAsUser.All`
   - `SMTP.Send`
3. Y en **Permisos delegados** añade también `offline_access` (Microsoft lo llama *Mantener el acceso a los datos a los que se le ha
   concedido acceso*). Sin él no hay `refresh_token`.
4. **Conceder consentimiento de administrador** para el inquilino (si no, cada usuario tendrá que consentir, y según la política de
   la organización puede no dejarle).

El ámbito completo que pide el servidor es:

```
https://outlook.office365.com/IMAP.AccessAsUser.All https://outlook.office365.com/SMTP.Send offline_access
```

Se pide con el prefijo del protocolo a propósito: con el de Graph, Microsoft da un token que no vale para IMAP y el buzón no abre.

## 4. El secreto

1. **Certificados y secretos → Nuevo secreto de cliente**. Apunta el **valor** (solo se ve una vez) y su caducidad.
2. A un archivo de la instalación, `0600`:

   ```sh
   install -m 600 /dev/null /var/lib/atenea-correo/secretos/microsoft-secreto
   printf '%s' 'EL-VALOR-DEL-SECRETO' > /var/lib/atenea-correo/secretos/microsoft-secreto
   ```

   > Un secreto caduca (6, 12 o 24 meses, lo que elijas). Cuando caduque, la renovación falla con `401` y hay que crear otro y
   > cambiarlo en el archivo. Si la instalación tiene **entrada por lotes**, el programa puede correr sin nadie delante y un secreto
   > caducado se nota un martes por la mañana: apunta la fecha. (Se puede usar un certificado en vez de un secreto; esta versión usa
   > el secreto.)

## 5. La configuración

```ini
Environment=ATENEA_URL=https://atenea.ejemplo.com
Environment=ATENEA_MICROSOFT_CLIENTE=00000000-0000-0000-0000-000000000000
Environment=ATENEA_MICROSOFT_SECRETO=/var/lib/atenea-correo/secretos/microsoft-secreto
Environment=ATENEA_MICROSOFT_INQUILINO=00000000-0000-0000-0000-000000000000
```

- `ATENEA_MICROSOFT_INQUILINO` es el **Id. de directorio** (o `organizations`, o `consumers`). Si no se pone, `common`, que sirve
  para cuentas de cualquier organización pero no para cuentas personales de Outlook.
- En **NixOS** se pone en el módulo, sin variables a mano:

  ```nix
  services.atenea-correo.microsoft = {
    cliente = "00000000-0000-0000-0000-000000000000";
    inquilino = "organizations";
    secretoFile = "/run/secrets/microsoft-secreto";
  };
  ```

- Con eso, el alta puede no decir el cliente (tampoco desde la web: deja vacíos los campos de cliente y secreto):

  ```json
  { "correo": "ana@ejemplo.com", "tipo": "imap", "preset": "microsoft", "oauth": { "proveedor": "microsoft" } }
  ```

  El preset `microsoft` trae los servidores (`outlook.office365.com:993` y `smtp.office365.com:587`). Con `outlook`, los de las
  cuentas personales.

## 6. Autorizar

1. `POST /api/v1/correo/cuentas/<id>/autorizar` → `{ cuenta, proveedor, estado, url }`.
2. Abre la `url`, consiente con la cuenta del buzón.
3. Vuelve a `…/api/v1/correo/oauth/volver?code=…&state=…&proveedor=microsoft`: se canjea el código, se guarda el `refresh_token` en
   `<id>.refresco` (0600) y la cuenta queda lista.
4. El `state` es de un solo uso, dura **10 minutos** y está atado a esa cuenta: un enlace de consentimiento de otra instalación,
   repetido o viejo se rechaza. La vuelta es una **ruta pública** (contrato §3): la puerta la deja pasar sin sesión, porque la cookie
   de sesión no viaja en una redirección desde Microsoft.
5. El canje va con **PKCE** (`S256`): el `code_challenge` sale en la URL y el `code_verifier` se manda al canjear, así que un código
   robado por el camino no sirve.
6. `POST /api/v1/correo/cuentas/<id>/probar` abre IMAP y SMTP y cuenta lo que pasa (sin mandar nada).

## Lo que hay que saber

- **El token de Microsoft se pide con su ámbito**: al renovar, si no se manda `scope`, Microsoft devuelve un token sin los permisos
  del buzón y todo falla con `AUTHENTICATE failed`. Este servidor manda `AMBITO_MICROSOFT` en cada renovación.
- **IMAP con OAuth** usa `AUTHENTICATE XOAUTH2`; el usuario es la dirección del buzón. No hace falta contraseña de aplicación.
- Si la organización cambia sus políticas de consentimiento, la renovación empieza a fallar con `401`: hay que volver a autorizar. El
  servidor fuerza **una** renovación y reintenta una vez antes de darlo por roto.
- El modo **solo lectura** vale también para esta cuenta: no se abre en modo escritura y no se manda nada.
