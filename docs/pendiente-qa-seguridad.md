# Pendiente de QA y seguridad

El 2026-12-31 se decidió dejar las revisiones de seguridad y las pasadas de QA para cuando el proyecto esté terminado. Cada tarea sigue escribiendo sus pruebas y el CI sigue corriendo. **No debe usarse con personas ni equipos reales antes de esta pasada.**

## Fusionado sin revisión

| Tarea | Qué no se ha revisado |
|---|---|
| DEV-006 | Los límites de lecturas y de tareas añadidos tras las revisiones; nadie los ha intentado romper |
| DEV-006 | Las pruebas de rol releído, carreras con el archivado y orden de bloqueo pasan, pero no se ha comprobado que detecten el fallo que vigilan |
| DEV-004, 005 y 007 | El último commit de cada una solo lo revisó el orquestador |

## Riesgos conocidos sin medir

- Durante la expulsión de alguien con 50.000 tareas, otras escrituras de la organización pueden esperar unos 7 s. Muchas a la vez podrían dejar sin conexiones a las demás organizaciones.
- Apagado del servidor con SIGTERM en Linux.
- La web solo se ha probado en Chromium: faltan Firefox, Safari, un móvil real y un lector de pantalla.

## Pruebas previstas sin hacer

- ADR-002: 13 (emparejamiento, DEV-009), 18 (SSE, DEV-008) y 31 (Docker, DEV-020).
