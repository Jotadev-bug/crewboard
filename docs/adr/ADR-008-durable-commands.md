# ADR-008: Órdenes durables, runs y reconciliación

- **Estado:** aceptado. Decidido por el arquitecto en ausencia del usuario, que delegó las decisiones; todas se pueden revisar
- **Fecha:** 2026-12-31
- **Referencias:** PROJECT.md §8.4, §9.4, §10, §17 (DEV-012 y DEV-014 a 016); ADR-003, ADR-004, ADR-006, ADR-009, ADR-011; [comandos](../protocol/README.md#comandos), [rutas](../protocol/rest.md#runs-dev-014)

## Contexto

ADR-009 fijó los estados, la lease y el permiso `executing` antes del efecto. Falta decidir cómo se pide un run, quién hace vencer las leases, qué recuerda el conector, cómo se sale de `UNKNOWN` y qué pasa mientras un host está desconectado.

## Decisión

### Cola

1. **La cola es la tabla `commands`.** Todo lo que cambia órdenes de un host bloquea antes la fila del host. Así van en serie sin `SKIP LOCKED`. La excepción es expulsar a quien pidió una orden en un host ajeno: bloquea run y comando, y quien llega después vuelve a mirar el estado con la fila bloqueada.
2. **Una sola tarea periódica** hace vencer órdenes y leases: al arrancar la API y cada 10 s, una transacción por host. Nadie más lo hace; el reclamo y los recibos solo miran la hora. Repetirla es inofensivo, también con dos procesos.
3. **Tiempos fijos**, en `protocol`: 5 min para que alguien tome la orden, 60 s de lease, 60 s como máximo de espera al runtime y 120 s de lease desde que se acepta `executing`.
4. **La espera de `commands/next`** reutiliza el `NOTIFY` de eventos: pedir una orden siempre emite uno. No hay canal nuevo.
5. **De un mismo run solo hay una orden en manos del conector.** Dos mensajes no se adelantan entre sí.

### Pedir

6. **Con el host desconectado no se piden órdenes:** 409 `host_offline`. Lanzar un agente cuando alguien abra el portátil horas después no es lo que se pidió. Si se desconecta después, la orden caduca a los 5 min.
7. **`Idempotency-Key` obligatoria** en lanzar, enviar mensaje y cancelar. Repetir la misma petición devuelve el mismo run. La misma clave para otra cosa, o de otra persona, da 409.
8. **Reintentar es otro run**, nunca otra orden de lanzamiento en el mismo.

### Conector

9. **Diario en `state.db`.** Guarda la intención antes de pedir permiso, la aceptación antes del efecto y el recibo final antes de enviarlo. No guarda título, instrucciones ni mensajes.
10. **Si llega una orden que el diario da por aceptada o terminada**, no la ejecuta: envía los recibos con la lease nueva y acaba con el resultado guardado, o `unknown`. Solo puede pasar si se restauró un backup del servidor.
11. **Una orden a la vez.** Mientras haya un recibo sin entregar, no pide otra.

### Salir de la incertidumbre

12. **Con evidencia del inventario:** si aparece la sesión que indicó el recibo, el run pasa a `RUNNING` solo.
13. **Con una persona:** el dueño del host indica cuál es la sesión (`attach`); o quien pidió el run, el dueño o un admin dice cómo acabó (`close`). Nada caduca por tiempo desde `STARTING`.
14. **Cerrar un run no detiene al agente** ni borra nada. La web lo avisa.
15. **No se adivina la sesión** por rama, carpeta ni hora de inicio.

### Desconexión (DEV-012)

16. **Pasar a offline sigue sin emitir evento** (ADR-010). La web ya repite hosts y sesiones cada 15 s. Emitirlo exigiría guardar un estado que hoy se calcula.
17. **Un host offline no cambia** sesiones, vínculos ni runs. Tampoco un runtime caído, un `omissions` ni una sesión sin listar. `RUNNING → UNKNOWN` no ocurre nunca solo.
18. **Al volver**, el conector sigue este orden: heartbeat con 204, diario y recibos pendientes, y solo entonces pide órdenes. El inventario va por su lado tras el heartbeat: da igual cuál llegue antes, el recibo o la sesión.

DEV-012 no necesita esquemas ni columnas nuevas: demuestra con pruebas lo que ya fijan ADR-009, 010 y 011, y corrige lo que falle.

## Migración necesaria (segunda mitad de la `0005`)

En `runs`, que ninguna versión ha rellenado todavía, por lo que las columnas pueden ser `NOT NULL` sin valor por defecto:

- `adapter_type text`, `repository_ref text` (`CHECK` con `LOCAL_REF`) y `agent_type text` (`CHECK` con `AGENT_TYPE`).
- FK `(org_id, host_id, adapter_type)` a `host_adapters`: así se sabe siempre si es simulado.
- `runs_one_active_per_session_key`: índice único parcial `(org_id, agent_session_id)` en `ACTIVE_RUN_STATES`.

`commands` no cambia. `result` guarda el resultado o el motivo del último recibo final: `result.externalSessionId`, `result.workspaceRef` y `result.reason`.

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| Vencer leases solo al reclamar | Un host que no vuelve dejaría su orden en `executing` para siempre |
| pg-boss u otra cola | Los estados y el fencing son nuestros; añadiría tablas y otro modelo |
| Encolar para hosts desconectados | Ver el punto 6 |
| Relanzar tras `UNKNOWN` pasado un tiempo | Rompe el invariante 6 |
| Deducir la sesión por carpeta o rama | Puede acertar con un agente que el dueño abrió a mano |
| Una ruta por cada forma de resolver un run | `close` y `attach` cubren todos los casos |

## Consecuencias

- Un `pending_discovery` necesita siempre una persona. Un adaptador que devuelva el id de la sesión lo evita.
- Un run con `attach` no admite mensajes ni cancelación remota: su sesión no consta en el diario (ADR-006, punto 7).
- Las sesiones iniciadas a mano no reciben mensajes: una orden siempre pertenece a un run.
- Revocar un host con una orden en marcha acaba en `UNKNOWN`: su recibo ya no se acepta. Lo cierra una persona.
- Las reglas de §10.4 que mueven la tarea solas no están incluidas: el equipo mueve la tarjeta.
- Los textos enviados quedan en `commands.payload`, como los comentarios. Su retención se decide en DEV-019.

**Se revisa si** hay más de un proceso de API con carga real, o si algún runtime admite idempotencia y permite consultar una operación por su `operationId`.

## Orden de implementación

Cada paso se fusiona antes de empezar el siguiente. Dentro de un paso, las áreas van en paralelo.

| Paso | Área | Trabajo |
|---|---|---|
| 1 | `packages/database` | Tras la `0004` de DEV-011, la `0005` con las dos mitades (ADR-006 y esta), un caso por restricción y las pruebas que insertan `runs` |
| 2, DEV-012 | `apps/connector`, `apps/api`, `apps/web` | Solo las pruebas de la aceptación y lo que descubran |
| 3, DEV-013 | `apps/api` | `mode` y `control` en el heartbeat, `control` en `GET /hosts`, concesiones y su borrado en `revokeHostsAndCommands` |
| 3, DEV-013 | `apps/connector` | `control` en `config.json`, sus órdenes, `start --control` y la función que acepta o rechaza una orden, sin pedir órdenes todavía |
| 3, DEV-013 | `apps/web` | Política y concesiones en la página de hosts |
| 4, DEV-014 | `apps/api` | Runs, reclamo, recibos, vencimiento y búsqueda de la sesión |
| 4, DEV-014 | `apps/connector` | Diario, bucle de órdenes y arranque, con el adaptador simulado |
| 4, DEV-014 | `apps/web` | Runs en el tablero y el detalle, `attach` y `close` |
| 5, DEV-015 | `apps/web`, `apps/connector` | Confirmación de lanzamiento y recorrido completo con el simulado. Uno real exige antes un adaptador que cumpla el punto 8 de ADR-006 |
| 6, DEV-016 | `apps/web`, `apps/connector` | Mensajes y cancelación por capability |

## Cómo se comprobará

Con las filas de DEV-012, DEV-014, DEV-015 y DEV-016 en la aceptación de [rest.md](../protocol/rest.md#aceptación) y del [README](../protocol/README.md#aceptación-para-quien-lo-implemente).
