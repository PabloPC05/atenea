// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/**
 * La página del dueño (contrato §4.1 y §4.2): entrar, dispositivos, emparejar con el QR. Sin framework.
 *
 * Sus recursos y su `auth/` van con rutas relativas: la página vive en `rutaPuerta`, que es `/` o, si la web
 * comparte dominio con otra, algo como `/atenea/` (v0.7).
 */

export const HTML_PAGINA = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Atenea</title>
<link rel="stylesheet" href="app.css">
</head>
<body>
<main>
  <header id="cabecera">
    <h1>Atenea</h1>
    <p class="lema">La puerta de tu instalación.</p>
  </header>

  <p id="estado" class="estado" role="status" hidden></p>

  <section id="primer-arranque" hidden>
    <h2>Primer arranque</h2>
    <p>Escribe el código de un solo uso que dio la instalación al arrancar. Sirve una vez, para registrar tu
    primera passkey.</p>
    <form id="form-codigo" autocomplete="off">
      <label for="codigo">Código de la instalación</label>
      <input id="codigo" name="codigo" inputmode="text" autocapitalize="characters" spellcheck="false"
             placeholder="XXXX-XXXX-XXXX" required>
      <button type="submit">Registrar passkey</button>
    </form>
  </section>

  <section id="entrar" hidden>
    <h2>Entrar</h2>
    <p id="entrar-volver" class="pista" hidden>Entra para seguir adonde ibas.</p>
    <p>Con la passkey de este aparato.</p>
    <button id="boton-entrar" type="button">Entrar con passkey</button>
    <details id="ayuda-entrar">
      <summary>¿No tienes una passkey en este aparato?</summary>
      <p>La passkey está en el aparato donde la creaste (o en tu llavero, si lo sincronizas con los demás). Prueba a
      entrar desde ese aparato.</p>
      <p>Si ya no tienes ninguna, quien administra esta instalación puede darte un enlace de recuperación de un solo
      uso. Al abrirlo podrás crear una passkey nueva.</p>
    </details>
  </section>

  <section id="recuperacion" hidden>
    <h2>Recuperación</h2>
    <p>Este enlace lo dio la instalación y sirve una sola vez. Al terminar tendrás una passkey nueva.</p>
    <button id="boton-recuperar" type="button">Registrar una passkey nueva</button>
  </section>

  <section id="dentro" hidden>
    <div class="cabecera-sesion">
      <p>Sesión abierta.</p>
      <button id="boton-salir" type="button" class="secundario">Salir</button>
    </div>

    <section id="apps" hidden>
      <h2>Tus aplicaciones</h2>
      <p id="seguir" class="pista" hidden>Ibas hacia <a id="seguir-enlace" href="#">aquí</a>.</p>
      <ul id="lista-apps" class="apps"></ul>
    </section>

    <h2>Dispositivos y agentes</h2>
    <p class="pista">Las claves de las apps y de los agentes. Al revocar una, deja de valer enseguida.</p>
    <ul id="lista-dispositivos" class="lista"></ul>
    <details id="revocados" hidden>
      <summary id="resumen-revocados">Revocados</summary>
      <ul id="lista-revocados" class="lista revocados"></ul>
    </details>

    <h2>Añadir un dispositivo</h2>
    <form id="form-pareja" autocomplete="off">
      <div class="fila">
        <label for="tipo">Tipo</label>
        <select id="tipo" name="tipo">
          <option value="dispositivo">Dispositivo (iPhone, Mac)</option>
          <option value="agente">Agente (comando o MCP)</option>
        </select>
      </div>
      <fieldset>
        <legend>Permisos</legend>
        <label><input type="checkbox" name="permisos" value="leer" checked> leer</label>
        <label><input type="checkbox" name="permisos" value="enviar"> enviar</label>
        <label><input type="checkbox" name="permisos" value="gestionar"> gestionar</label>
      </fieldset>
      <button type="submit">Crear código</button>
    </form>

    <div id="pareja" class="pareja" hidden>
      <p>Escanea el QR con la app o escribe el código. Caduca en <strong id="pareja-caduca"></strong>.</p>
      <img id="pareja-qr" alt="Código QR para emparejar" width="240" height="240">
      <p class="codigo" id="pareja-codigo"></p>
      <p>Dirección del servidor, para la app o el agente: <strong id="pareja-servidor"></strong></p>
      <p class="pista">Desde el propio aparato, abre este enlace: <a id="pareja-enlace" href="#"></a></p>
    </div>

    <section id="passkeys">
      <h2>Passkeys</h2>
      <p class="pista">Con esto entras en la web. Si pierdes una, bórrala desde otra.</p>
      <ul id="lista-passkeys" class="lista"></ul>
    </section>
  </section>
</main>
<script src="app.js" type="module"></script>
</body>
</html>
`;
