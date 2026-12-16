// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/** La hoja de estilo de la página del dueño: una sola, corta, sin dependencias. */

export const CSS_APP = `:root {
  color-scheme: light dark;
  --fondo: #fbfbfa;
  --texto: #1d1d1b;
  --suave: #5d5d58;
  --borde: #d8d8d2;
  --acento: #2d5f4f;
  --sobre-acento: #ffffff;
  --aviso: #8a2d2d;
}

@media (prefers-color-scheme: dark) {
  :root {
    --fondo: #16161a;
    --texto: #ecece8;
    --suave: #a5a59f;
    --borde: #33333a;
    --acento: #7fc4a8;
    --sobre-acento: #16161a;
    --aviso: #e08c8c;
  }
}

:root[data-tema="claro"] {
  color-scheme: light;
  --fondo: #fbfbfa;
  --texto: #1d1d1b;
  --suave: #5d5d58;
  --borde: #d8d8d2;
  --acento: #2d5f4f;
  --sobre-acento: #ffffff;
  --aviso: #8a2d2d;
}

:root[data-tema="oscuro"] {
  color-scheme: dark;
  --fondo: #16161a;
  --texto: #ecece8;
  --suave: #a5a59f;
  --borde: #33333a;
  --acento: #7fc4a8;
  --sobre-acento: #16161a;
  --aviso: #e08c8c;
}

:root.embebido body { padding: .75rem .6rem 1.5rem; }
:root.embebido main { max-width: 46rem; }

* { box-sizing: border-box; }

body {
  margin: 0;
  padding: 2rem 1rem 4rem;
  background: var(--fondo);
  color: var(--texto);
  font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif;
}

main { max-width: 40rem; margin: 0 auto; }

a { color: var(--acento); }
:focus-visible { outline: 2px solid var(--acento); outline-offset: 2px; }

h1 { font-size: 1.6rem; margin: 0 0 .2rem; }
h2 { font-size: 1.1rem; margin: 2rem 0 .5rem; }
.lema, .pista { color: var(--suave); margin-top: 0; font-size: .95rem; }

section { margin-top: 1.5rem; }
section[hidden], [hidden] { display: none !important; }

.estado { border-left: 3px solid var(--acento); padding: .5rem .8rem; background: rgba(127,127,127,.08); }
.estado.error { border-left-color: var(--aviso); color: var(--aviso); }

label { display: block; margin: .6rem 0 .2rem; font-size: .95rem; }

input[type="text"], input:not([type]), select {
  width: 100%;
  padding: .55rem .6rem;
  border: 1px solid var(--borde);
  border-radius: .4rem;
  background: transparent;
  color: inherit;
  font: inherit;
}

fieldset { border: 1px solid var(--borde); border-radius: .4rem; margin: .8rem 0; padding: .4rem .8rem .8rem; }
fieldset label { display: inline-flex; gap: .35rem; align-items: center; margin-right: 1rem; }
legend { padding: 0 .3rem; color: var(--suave); font-size: .9rem; }

button {
  margin-top: .8rem;
  padding: .55rem 1rem;
  border: 0;
  border-radius: .4rem;
  background: var(--acento);
  color: var(--sobre-acento);
  font: inherit;
  cursor: pointer;
}

button.secundario { background: transparent; color: var(--acento); border: 1px solid var(--acento); }
button.mini { margin: 0; padding: .3rem .65rem; min-height: 2rem; font-size: .85rem; background: transparent; color: var(--aviso); border: 1px solid var(--aviso); }
button:disabled { opacity: .5; cursor: default; }

.cabecera-sesion { display: flex; gap: .8rem; align-items: center; justify-content: space-between; margin: 0; }
.cabecera-sesion p { margin: 0; }
.cabecera-sesion button { margin: 0; }

.fila { display: flex; gap: .6rem; align-items: center; }
.fila label { margin: 0; }
.fila select { flex: 1; }

.lista { list-style: none; padding: 0; margin: .5rem 0; }
.lista li { border: 1px solid var(--borde); border-radius: .4rem; padding: .5rem .7rem; margin-bottom: .4rem; display: flex; gap: .8rem; justify-content: space-between; align-items: center; }
.lista li > div { min-width: 0; overflow-wrap: anywhere; }
.lista li > button { flex: none; }
.lista .detalle { color: var(--suave); font-size: .85rem; }
.lista.revocados li { opacity: .85; }

details { margin: .8rem 0; }
summary { cursor: pointer; color: var(--acento); padding: .3rem 0; }
details > :not(summary) { margin-top: .5rem; }

.apps { list-style: none; padding: 0; margin: .5rem 0; display: grid; gap: .6rem; grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); }
.apps a { display: block; padding: .9rem 1rem; border: 1px solid var(--borde); border-radius: .5rem; color: var(--texto); font-weight: 600; text-decoration: none; }
.apps a:hover { border-color: var(--acento); color: var(--acento); }

.pareja { border: 1px solid var(--borde); border-radius: .5rem; padding: 1rem; text-align: center; overflow-wrap: anywhere; }
.pareja img { image-rendering: pixelated; background: #fff; border-radius: .3rem; max-width: 100%; height: auto; }
.pareja p { margin: .6rem 0; }
.codigo { font: 1.4rem/1.2 ui-monospace, monospace; letter-spacing: .15em; margin: .6rem 0 0; }

/* Las páginas que se enseñan cuando no hay otra cosa que decir: no encontrado, sin sesión, una app que falla. */
.pagina-error { text-align: center; padding-top: 2rem; }
.pagina-error .marca { color: var(--suave); font-size: .95rem; margin: 0 0 1.5rem; }
.pagina-error h1 { font-size: 1.5rem; margin-bottom: .6rem; }
.pagina-error .acciones { display: flex; flex-wrap: wrap; gap: .6rem; justify-content: center; margin-top: 1.5rem; }
a.boton { display: inline-block; padding: .55rem 1rem; border: 1px solid var(--acento); border-radius: .4rem; background: var(--acento); color: var(--sobre-acento); text-decoration: none; }
a.boton.secundario { background: transparent; color: var(--acento); }
`;
