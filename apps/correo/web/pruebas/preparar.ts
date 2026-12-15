// Lo que hace falta antes de cada prueba: un `<base>` como el que pone el servidor al servir la web (así las direcciones que se
// comprueban son las de verdad, `/correo/…` y sin dominio), y la limpieza de lo que se pinte.

import { afterEach, beforeEach } from "vitest";
import { cleanup } from "@testing-library/preact";

beforeEach(() => {
    document.head.innerHTML = "";
    const base = document.createElement("base");
    base.setAttribute("href", "/correo/");
    document.head.appendChild(base);
    document.body.innerHTML = "";
});

afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
});

import { poner } from "../src/estado/almacen";
import { vi } from "vitest";

beforeEach(() => {
    // El almacén es del módulo: se deja como recién abierto en cada prueba.
    poner({ cuentas: [], carpetas: [], avisos: [], sinSesion: false, version: 0, enVivo: false });
    vi.restoreAllMocks();
});
