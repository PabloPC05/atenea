// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// El certificado del proxy de juguete de la prueba de integración.
//
// Es un certificado autofirmado **de usar y tirar** para `atenea.ejemplo.com`, sin más secreto que el de un
// ejemplo: el nombre es inventado y la clave no abre nada de nadie. Va aquí para que la prueba no necesite
// `openssl` ni una autoridad de certificados en la máquina. Vale hasta 2126 y el navegador de la prueba lo
// acepta con `ignoreHTTPSErrors`; un nombre hace falta porque las passkeys no se pueden registrar en una
// dirección IP (docs/DOMINIO.md).
//
// Se puede cambiar por otro con `--certificado` y `--clave` en la prueba.

export const CERTIFICADO = `-----BEGIN CERTIFICATE-----
MIIBrjCCAVOgAwIBAgIUO06b6UEL3FkrxMtXLSckLWMUWkgwCgYIKoZIzj0EAwIw
HTEbMBkGA1UEAwwSYXRlbmVhLmVqZW1wbG8uY29tMCAXDTI2MTIwMjE2NTgxNVoY
DzIxMjYxMTA4MTY1ODE1WjAdMRswGQYDVQQDDBJhdGVuZWEuZWplbXBsby5jb20w
WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARVmbyUdnbD7DqlgV21P2MJKqc4thI1
o5Q+5p+NoQmq0Kyiyi5W1g/byVda7JakdvjI/Wu4SKdwa5JbvfC7iFevo28wbTAd
BgNVHQ4EFgQUgg2UrqCj3jVEmsCeuHrZHzzodrQwHwYDVR0jBBgwFoAUgg2UrqCj
3jVEmsCeuHrZHzzodrQwHQYDVR0RBBYwFIISYXRlbmVhLmVqZW1wbG8uY29tMAwG
A1UdEwEB/wQCMAAwCgYIKoZIzj0EAwIDSQAwRgIhAJRK6Jf3LtYN463CkAAp6SrN
RT/xWvWhWiI9AdnD4kMyAiEA5fq4tjBTNlgNWQ//iJ9X2MMA7MGk6EsXDt7fD7dM
qBo=
-----END CERTIFICATE-----
`;

export const CLAVE = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgxZuOW5J/Wl6UIazv
EioK3hWHK7XPZEpQNwJ7Yt1FFEuhRANCAARVmbyUdnbD7DqlgV21P2MJKqc4thI1
o5Q+5p+NoQmq0Kyiyi5W1g/byVda7JakdvjI/Wu4SKdwa5JbvfC7iFev
-----END PRIVATE KEY-----
`;
