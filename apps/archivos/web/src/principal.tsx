// El arranque de la web de Archivos: monta la aplicación en la página que sirve el servidor.
//
// La página no lleva nada en línea (la CSP lo prohíbe): todo el JavaScript y los estilos vienen de este paquete.

import { render } from 'preact';

import { App } from './app';
import { iniciarDisposicion } from './embebido';
import './estilos.css';

iniciarDisposicion();

const raiz = document.getElementById('raiz');
if (raiz) render(<App />, raiz);
