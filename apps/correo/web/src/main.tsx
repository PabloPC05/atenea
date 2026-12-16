// El arranque de la web: la hoja de estilo, el árbol de Preact y nada más. Todo lo de dentro va empaquetado (sin CDNs ni fuentes
// de fuera) y la sesión y los datos vienen por la puerta, del mismo origen.

import { render } from "preact";
import { App } from "./app";
import { iniciarDisposicion } from "./modelo/embebido";
import "./estilo.css";

iniciarDisposicion();

const raiz = document.getElementById("app");
if (raiz) render(<App />, raiz);
