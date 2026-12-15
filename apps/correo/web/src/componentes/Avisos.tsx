// Los avisos cortos: «se ha archivado», «no se pudo enviar: …». Abajo, uno encima de otro, y se van solos. Un aviso con acción
// (deshacer, ver el correo nuevo) espera un poco más.

import { useAlmacen, cerrarAviso } from "../estado/almacen";

export function Avisos() {
    const avisos = useAlmacen((e) => e.avisos);
    if (avisos.length === 0) return null;
    return (
        <div class="avisos" role="status" aria-live="polite">
            {avisos.map((aviso) => (
                <div key={aviso.id} class={aviso.error ? "aviso aviso--error" : "aviso"}>
                    <span>{aviso.texto}</span>
                    {aviso.accion ? (
                        <button
                            type="button"
                            onClick={() => {
                                aviso.accion?.hacer();
                                cerrarAviso(aviso.id);
                            }}
                        >
                            {aviso.accion.texto}
                        </button>
                    ) : null}
                    <button type="button" aria-label="Cerrar el aviso" onClick={() => cerrarAviso(aviso.id)}>
                        Cerrar
                    </button>
                </div>
            ))}
        </div>
    );
}
