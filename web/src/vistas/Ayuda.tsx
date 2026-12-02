// La ayuda de los atajos: la misma lista que usa la web (`modelo/teclado.ts`), en un diálogo con `?` y en su página (`/ayuda`).

import { BotonMenu } from "../componentes/Barra";
import { ATAJOS } from "../modelo/teclado";

function Tabla() {
    return (
        <dl>
            {ATAJOS.map((atajo) => (
                <div key={atajo.tecla}>
                    <dt>
                        <kbd>{atajo.tecla}</kbd>
                    </dt>
                    <dd>{atajo.que}</dd>
                </div>
            ))}
        </dl>
    );
}

/** La ayuda como página (la ruta `/ayuda`). */
export function Ayuda() {
    return (
        <div>
            <div class="barra">
                <BotonMenu />
                <h1>Atajos de teclado</h1>
            </div>
            <div class="tarjetas">
                <p class="tarjeta__meta">
                    Los de Gmail, como referencia. Funcionan cuando no estás escribiendo en un campo; <kbd>?</kbd> abre esta ayuda y{" "}
                    <kbd>Esc</kbd> la cierra.
                </p>
                <Tabla />
            </div>
        </div>
    );
}

/** La ayuda como diálogo encima de lo que sea (la tecla `?`). */
export function DialogoDeAyuda({ alCerrar }: { alCerrar: () => void }) {
    return (
        <div class="dialogo" role="dialog" aria-modal="true" aria-label="Atajos de teclado" onClick={alCerrar}>
            <div
                class="dialogo__caja"
                onClick={(e) => {
                    e.stopPropagation();
                }}
            >
                <h2>Atajos de teclado</h2>
                <Tabla />
                <p>
                    <button type="button" class="boton--principal" onClick={alCerrar}>
                        Cerrar
                    </button>
                </p>
            </div>
        </div>
    );
}
