# Atenea personal · hoja de ruta de implementación

Corte del 20 de diciembre de 2026 sobre [main en 5c479de](https://github.com/PabloPC05/atenea/commit/5c479de24adc635c272380a91923f7e35e19ac1c). Objetivo inmediato: leer correo desde Mac e iPhone, conservarlo sin conexión y guardar un adjunto con su procedencia en Archivos. La suite funciona sin IA. La gestoría queda fuera de esta etapa.

## Cómo leer el inventario

**I** significa que hay implementación en main. **R** indica trabajo en una rama sin integrar. **V** identifica una comprobación pendiente y **P** un entregable por construir o completar. La existencia de código o pruebas escritas no equivale a haberlas ejecutado en esta revisión. Las versiones son propuestas, sin fecha comprometida.

| Componente | Base existente | Falta para darlo por bueno |
|---|---|---|
| [Puerta](../puerta) y [contrato](CONTRATO.md) | I · passkeys, dispositivos, agentes, firma, búsqueda, eventos, sesión delegada y modo embebido | V · HTTPS, revocación en cliente y reconexión en instalación limpia |
| [Correo](../apps/correo/docs/API.md) | I · copia local, IMAP/SMTP, Gmail, Microsoft, búsqueda, conversaciones, adjuntos, acciones en lote, reglas, borradores y retención para deshacer envío | V · comprobar proveedores por separado, cortes y envíos ambiguos sin duplicados. P · previsualización de reglas, posponer, programar y seguimiento |
| [Web de Correo](../apps/correo/web) | I · bandeja, búsqueda, lectura, redacción, ajustes, teclado y multiselección | P · paleta de comandos, espacios de cuentas, vistas y paridad de acciones |
| [AteneaKit](../apple/AteneaKit) | I · Swift, emparejamiento, Llavero, API, eventos, caché y cola local | V · reintentos, baja del dispositivo y reinicio sin red. P · evaluar transporte de bytes compartido |
| [Correo Apple](../apps/correo/apple) | I · SwiftUI iPhone y Mac, tres columnas en Mac, lectura, redacción, caché y avisos | V · rutas del monorepo, interfaz del Mac con sesión gráfica, cámara, APNs, firma y buzones reales. P · adaptar iPad y comprobar accesibilidad |
| [Archivos](../apps/archivos/docs/API.md) y [web](../apps/archivos/web) | I · IDs, índice, búsquedas, subida, enlaces, recientes y papelera | R · [#2](https://github.com/PabloPC05/atenea/pull/2) espacios y perfiles. V · solo lectura, reanudación, cambios concurrentes y enlaces caducados |
| [Archivos Apple](../apps/archivos/apple) | I · iPhone, vista previa, copia sin conexión, cámara y extensión de compartir | V · extensión, grupo de apps y Llavero firmados. P · Mac, File Provider, integración con Finder y Archivos de iOS |
| Cliente compartido | R · [#3](https://github.com/PabloPC05/atenea/pull/3) contrato, cliente Rust, caché, sincronización y prototipo Tauri | P · extraer Rust por separado, validar contra #2 real, conservar Tauri en la rama original |
| [Memoria](../apps/memoria/README.es.md) | I · Markdown, Git, índice reconstruible, búsqueda y autoría | P · captura optativa, vínculos de ida y vuelta y deduplicación de evidencias |
| [CLI y MCP](../cli) | I · acceso de agentes a la suite | V · permisos mínimos y paridad. P · exponer nuevas acciones con simulación cuando proceda |
| [Instalación](despliegue/README.md) e [integración](../pruebas/integracion/README.md) | I · NixOS, Docker Compose, proxy y pruebas locales | V · instalación limpia, actualización, copia y restauración en entorno desechable |
| Automatización | I · reglas de Correo y eventos por servicio | P · ejecución persistente entre servicios, historial, revisión y reintentos |
| Otros clientes | P · Windows, Linux y Android | Comparar GPUI para escritorio y Compose para Android con prototipos antes de fijar la tecnología |

## Decisiones de arquitectura

Mantener el servidor actual y el contrato HTTP compartido. SwiftUI y AteneaKit para Apple, con AppKit o UIKit donde haga falta. La web sigue siendo un cliente independiente. Sin dependencia de Tauri en los clientes de producción. [El plan Rust](ROADMAP-RUST.md) queda supeditado a compatibilidad, mediciones y reversibilidad. No duplicar la sincronización de Swift sin medir primero. Separar espacios de cuentas de correo de espacios de almacenamiento.

## Primera tanda · seis cambios independientes

Cada fila comienza abierta. Trabajar desde el corte indicado, una rama por fila, sin mezclar los PR existentes. Conservar los cambios en ramas revisables. Registrar en cada PR la orden, el resultado, las omisiones y el SHA. Actualizar esta tabla al integrar, en una sola revisión para evitar conflictos.

| ID | Entrega | Criterio verificable |
|---|---|---|
| A1 | Generación Apple y rutas de pruebas | Ambos proyectos encuentran el paquete del monorepo sin clones hermanos, respetan rutas explícitas y fallan con diagnóstico si falta. Probar rutas con espacios. Compilar en Mac por separado |
| A2 | Integración reproducible | Una orden local comprueba requisitos y ejecuta la integración con salida de errores útil y código no nulo ante fallo. Sin buzones externos |
| A3 | Archivos, pruebas de perfiles sobre #2 | Dos dispositivos con reglas distintas no se contaminan. Solo lectura y exclusiones preservan datos. Añadir regresiones y corregir si fallan |
| A4 | Contrato y cliente Rust de #3 | Cargo compila y prueba el workspace sin Tauri, Node ni bibliotecas gráficas. Mantener vectores del contrato y probar degradación sin espacios |
| A5 | Correo web, paleta de comandos | Abrir con Cmd/Ctrl+K, filtrar, ejecutar navegación, cerrar con Escape, devolver el foco y no interferir en redacción. Pruebas de teclado y compilación |
| A6 | Correo servidor, simulación de reglas | Vista previa acotada de una regla existente con el mismo criterio de coincidencia. Sin mover, etiquetar, encolar, enviar ni cambiar contadores. Pruebas de efectos y permisos |

## Hitos y condiciones de salida

1. **0.1 · Base reproducible.** A1 y A2, ejecutar `node pruebas/integracion/integracion.mjs`, pruebas de puerta, CLI, MCP, apps y despliegue. Generar y compilar los destinos Apple en macOS, ejecutar simulador y separar resultados firmados. Probar restauración aislada antes de usar datos propios. Revisar A3 y A4 juntos contra servidor real local antes de activar la sincronización. No bloquear la web por el prototipo Rust.
2. **0.2 · Correo diario.** A5 y A6, conectar la vista previa en web y CLI, añadir espacios Personal/Universidad/Proyectos, alias, filtros, carga de imágenes controlada y diseños compacto, clásico y amplio. Validar en cuentas de prueba autorizadas Gmail, Microsoft 365 e IMAP/iCloud por separado. Leer un hilo en Mac, quitar la red, reiniciar, abrirlo de nuevo y reconciliar cambios al volver. Probar borradores, programación, seguimiento, avisos y deshacer con transporte de prueba.
3. **0.3 · Archivos.** Guardar un adjunto conservando el ID del correo, abrirlo desde Archivos y volver al hilo. Añadir File Provider, descarga bajo demanda, sincronización selectiva, versiones, restauración y conflictos sin pérdida. Probar cambios simultáneos en dos clientes y subida interrumpida.
4. **0.4 · Memoria.** Crear una nota voluntaria con referencias c_ y f_, comprobar su procedencia, reconstruir el índice desde Git y recuperar la nota sin duplicarla. Incorporar conversaciones y otras fuentes solo al activarlas.
5. **0.5 · Automatizaciones.** Evento de entrada → regla → vista previa → acción registrada. Clave de idempotencia, reintento limitado, historial y pausa. Repetir dos veces una factura sintética debe producir un documento. Una entrega académica propone un recordatorio revisable. IA opcional, sin envío externo automático por defecto.
6. **0.6 · Plataformas.** Completar iPad, medir prototipos nativos de Windows, Linux y Android sobre el mismo buzón de prueba. Verificar instalación, actualización, caché y modos sin red.
7. **1.0 · Distribución.** Instalador, paquetes firmados, documentación de actualización y reversión, restauración verificada, accesibilidad y matriz de compatibilidad publicada.

## Evidencia y rendimiento

Medir sobre el mismo dispositivo y una copia sintética de 100 000 mensajes. Registrar equipo, SO, compilación release, tamaño, p50 y p95 de 30 pasadas por escenario y consumo tras cinco minutos de reposo. Objetivos iniciales para escritorio sujetos a línea base: apertura fría <1 s, caliente <200 ms, mensaje en caché <50 ms, búsqueda <150 ms, RAM en reposo <150 MB y CPU <1 %. Cero pérdidas y cero envíos duplicados en pruebas de interrupción. Un caso omitido se registra como pendiente. Medir avance por criterios verificados por hito, sin sumar porcentajes de módulos heterogéneos.
