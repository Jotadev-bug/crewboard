# ADR-011: Vínculo entre una sesión y una tarea

- **Estado:** aceptado. Decidido por el arquitecto en ausencia del usuario, que delegó las decisiones; todas se pueden revisar
- **Fecha:** 2026-12-31
- **Referencias:** PROJECT.md §6.1, §10, §11.2, §13.2, §17 (DEV-011); ADR-003, ADR-005, ADR-009, ADR-010; [rutas](../protocol/rest.md)

## Contexto

El inventario guarda sesiones que alguien inició a mano en su máquina. El tablero debe mostrar cuál trabaja en cada tarea. El modelo de §6 solo une ambas cosas a través de `runs`, y un run es un intento que alguien **pidió**, con sus propios estados.

## Decisión

1. **El vínculo no es un run.** Es una columna, `agent_sessions.task_id`. No tiene estado propio.
2. **Uno a uno.** Una tarea, como máximo una sesión; una sesión, como máximo una tarea. Vincular no sustituye un vínculo anterior: 409 `already_linked`.
3. **Vincula el dueño del host**, con rol `member` o superior. Ser admin no basta. Las sesiones no llevan título (ADR-005), así que solo él sabe qué hace cada una, y el vínculo afirma algo sobre su máquina.
4. **Desvincula cualquier `member`.** Es corregir la tarea, no toca la máquina y hace falta cuando el dueño ya no está.
5. **No concede control ni mueve la tarea.** Enviar instrucciones seguirá exigiendo concesión y política local (DEV-013). Las reglas automáticas de §10.4 quedan fuera de DEV-011.
6. **Las sesiones se leen aparte del tablero**, con `GET /sessions?projectId=…`. Cambian mucho más que las tarjetas, y así cada cambio de un agente no obliga a releer hasta 1.000 tareas. `BoardSnapshot` y `Task` no cambian.
7. **El vínculo sobrevive** a que la sesión deje de listarse, el host se desconecte o se revoque y la tarea se archive. Nada de eso prueba que el agente parase.

## Migración necesaria

La `0004`, aditiva y sin datos que convertir. En `agent_sessions`:

- `task_id uuid`, nulo por defecto.
- `agent_sessions_task_fkey`: `(org_id, task_id)` → `tasks (org_id, id)`, sin cascada.
- `agent_sessions_task_key`: `UNIQUE (org_id, task_id)`. Admite muchos nulos y sirve de índice para el tablero.

No hacen falta `linked_by` ni `linked_at`: quién y cuándo están en el evento `task.session.changed`.

## Alternativas descartadas

- **Crear un run al vincular.** Habría que inventar un intento que nadie pidió, bloquearía lanzamientos y archivado, y al desvincular quedaría `CANCELLED` con el agente en marcha.
- **Tabla de vínculos.** Solo aporta algo si hay varios por tarea o por sesión.
- **Dos columnas en `tasks`.** Mismo resultado, con otra FK y mezclado con la versión de la tarea.
- **Que vincule cualquier miembro o un admin.** Etiquetaría máquinas ajenas sin saber qué hacen.
- **Incluir la sesión en `TaskCard`.** Ver el punto 6.

## Consecuencias

- Dos sesiones del mismo agente, repositorio y rama no se distinguen en la lista. Es el precio de no publicar títulos.
- Varios agentes en una tarea exigirían quitar la unicidad y cambiar la web.
- Para reutilizar una sesión en otra tarea hay que desvincularla antes.
- En DEV-014, cuando el inventario muestre la sesión de un run lanzado, el servidor la vinculará a la tarea si ambas están libres. El run guarda el historial; el vínculo, lo actual.
- Los eventos se purgan a los 30 días (ADR-003), y con ellos quién vinculó. Si hiciera falta más tiempo, iría a auditoría (DEV-019).

## Cómo se comprobará

Con las filas de DEV-011 en la [aceptación de rest.md](../protocol/rest.md#aceptación), y con un caso en `constraints.test.ts` por cada restricción nueva: tarea de otra organización y segunda sesión en la misma tarea.
