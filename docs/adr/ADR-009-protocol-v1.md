# ADR-009: Protocolo v1, versiones y transiciones

- **Estado:** propuesto
- **Fecha:** 2026-12-26
- **Referencias:** PROJECT.md §8.4, §9, §10; ADR-003, ADR-004, ADR-005

Añade un número a la lista de §18, que no prevé este tema. La cola, las leases y la reconciliación completa siguen siendo del ADR-008.

## Contexto

API, conector y web se escriben por separado y deben entender los mismos mensajes. Al convertir §9 y §10 en esquemas aparecieron huecos:

- Un run en `QUEUED` no tenía salida si su comando caducaba. Como cada tarea admite un solo run sin terminar, quedaba bloqueada para siempre.
- Un run en `WAITING_INPUT` no podía pasar a `UNKNOWN` si se perdía el rastro del agente.
- Al vencer una lease, el servidor no podía saber si el efecto había empezado: la intención solo estaba en el SQLite del conector.
- Los cambios incrementales de inventario exigen detectar huecos y guardar una cola en el conector.

## Decisión

**1. Un paquete, una versión.** `@crewboard/protocol` define los mensajes con Zod. Cada mensaje de primer nivel lleva `schemaVersion: 1`. Añadir un campo opcional es compatible: quien no lo conoce lo descarta. Añadir un valor a una lista cerrada exige actualizar antes a quien lo recibe. Cualquier otro cambio sube la versión. Hasta la primera release pública, v1 puede cambiar sin subirla.

**2. Los campos desconocidos se descartan, no se rechazan.** Emisor y receptor pasan el mensaje por el esquema. Así un campo privado añadido por error no sale del equipo ni se guarda.

**3. Los estados son los de §10, literalmente.** Se añaden estas transiciones, sin valores nuevos:

| Máquina | Transición | Cuándo |
|---|---|---|
| Run | `QUEUED → EXPIRED` | Caduca el comando antes de que un conector lo reclame |
| Run | `QUEUED → CANCELLED` | Alguien lo cancela antes del reclamo; su comando pasa a `expired` |
| Run | `WAITING_INPUT → UNKNOWN` | No se puede reconciliar el proceso |
| Comando | `leased`, `acknowledged → queued` | Vence la lease sin que se aceptara `executing` |
| Comando | `unknown → succeeded`, `failed` | Llega tarde el recibo de la misma lease, o decide una persona |

Un sondeo puede saltarse estados intermedios. En ese caso el backend aplica la cadena de transiciones válidas en una sola transacción.

`UNKNOWN` no es terminal: impide otro run hasta que alguien lo resuelva.

**4. Permiso antes del efecto.** El conector envía el recibo `executing` y espera a que el servidor lo acepte **antes** de llamar al runtime. El servidor solo lo acepta con la lease vigente. De este modo:

- Lease vencida sin `executing` aceptado: no hubo efecto y el comando puede volver a la cola.
- Lease vencida con `executing` aceptado: `unknown` y revisión humana.

`leaseId` cambia en cada reclamo y sirve de token de fencing. Las decisiones de tiempo usan el reloj del servidor; el conector recibe una duración, no una hora.

**5. El inventario siempre es completo.** Cada envío lleva todas las sesiones de un adaptador, con `epoch` y `sequence`. Se envía cuando algo cambia y, como máximo, cada 60 s. Sin conexión solo se conserva el último. Un `epoch` nuevo se acepta únicamente con `sequence: 1`.

**6. Los eventos llevan identificadores y estados**, nunca textos de personas o agentes. El cursor va aparte, en el `id:` de SSE (ADR-004).

### Diferencias con PROJECT.md

- §8.4 propone enviar cambios y snapshots periódicos, con una cola acotada. Se sustituye por snapshots completos. Se pierden estados intermedios ocurridos sin conexión.
- §9.4 no exige confirmar `executing` antes del efecto. Ahora sí.
- §10.2 y §10.3 no incluyen las transiciones de la tabla.

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| Rechazar campos desconocidos | Un conector más nuevo dejaría de funcionar con un servidor anterior. |
| Inventario incremental | Con 100 sesiones, un snapshot completo es pequeño y no requiere detectar huecos. |
| Token de fencing numérico | Solo hay un receptor, que compara igualdad. El UUID de la lease basta. |
| OpenAPI o Protobuf como origen | Otro lenguaje y un paso de generación. Desde Zod se puede exportar JSON Schema si hace falta. |
| Expirar runs `UNKNOWN` por tiempo | Permitiría relanzar un trabajo que quizá sigue en marcha. |

## Consecuencias

- A favor: el servidor sabe en todo momento si un efecto pudo empezar.
- En contra: cada comando añade una ida y vuelta antes de ejecutarse. Si el servidor no responde, el comando no se ejecuta.
- En contra: si se acepta `executing` pero se pierde la respuesta y vence la lease, el comando queda `unknown` sin haber hecho nada. El conector lo aclara al volver, con un recibo `failed`.
- Los DTO REST de la web (tablero, tareas, organizaciones) no están en este paquete todavía. Se añadirán antes de DEV-005 y DEV-006.

**Se revisa si** el tamaño o la frecuencia de los inventarios pesan en el servidor, o si ADR-008 encuentra un caso que estas transiciones no cubren.

## Cómo se comprobará

1. Las pruebas de `packages/protocol` fijan la lista completa de transiciones de tarea y run, y que desde `executing` no se vuelve a la cola. Ya se ejecutan.
2. El inventario más grande permitido cabe en el límite de tamaño del endpoint. Ya se ejecuta.
3. En DEV-004, los valores de estado de `packages/database` y `packages/protocol` se comparan en una prueba.
4. En DEV-010, reiniciar el conector sin su SQLite no deja el inventario bloqueado.
5. En DEV-014, matar el conector antes y después de `executing` produce `queued` y `unknown`, respectivamente, y ningún segundo lanzamiento.
