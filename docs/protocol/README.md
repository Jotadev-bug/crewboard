# Protocolo v1

Contrato entre API, conector y web. Los esquemas están en `packages/protocol/src` y mandan sobre este documento. Los motivos, en [ADR-009](../adr/ADR-009-protocol-v1.md). Rutas y permisos de la web, en [rest.md](rest.md). Para escribir un adaptador, [adapters.md](adapters.md).

## Reglas generales

- Valida con el esquema lo que recibes **y lo que envías**. Usa el resultado de `parse`, no el objeto original: es lo que descarta campos no permitidos.
- Todo mensaje de primer nivel lleva `schemaVersion: 1`. Con otra versión, el servidor responde `unsupported_schema_version`; el conector se detiene y pide actualizar.
- Fechas en UTC terminadas en `Z`. Identificadores UUID, salvo `externalSessionId`, que es texto opaco.
- Ninguna ruta absoluta es válida en `repositoryRef`, `workspaceRef`, `externalId` ni `branch`.
- Los límites de tamaño están en `LIMITS`.

## Estados

Son independientes y se guardan por separado.

| Qué | Esquema | Quién lo decide |
|---|---|---|
| Tarea | `TaskState` | El equipo |
| Run | `RunState` | El backend, con recibos e inventario |
| Comando | `CommandState` | El backend, con recibos |
| Runtime | `RuntimeState` + `lastTurnOutcome` | El adaptador |
| Host | `HostStatus` | El backend, con el heartbeat |

Antes de cambiar un estado, comprueba `canTransitionTask`, `canTransitionRun` o `canTransitionCommand`. Una transición no permitida responde `invalid_transition`.

Del inventario al run vinculado:

| Sesión | Run |
|---|---|
| `working` | `RUNNING` |
| `waiting_input` | `WAITING_INPUT` |
| `done`, `failed`, `idle` | Sin cambios. Se muestra el resultado y se sugiere revisar |
| `unknown`, ausente o host desconectado | Sin cambios. Se muestra la antigüedad |

Se aplica a los runs en `STARTING`, `RUNNING`, `WAITING_INPUT` o `UNKNOWN`. **La primera vez** que se vincula su sesión, el run pasa a `RUNNING` sea cual sea el estado de esta, y después se aplica la tabla.

Un run termina por decisión de una persona o por evidencia de un comando, no porque acabe un turno.

## Conector

La organización y el host salen del token de dispositivo, que va en `Authorization: Bearer`. Límite de cuerpo: `LIMITS.connectorBodyBytes`; en `pair`, `LIMITS.webBodyBytes`. Emparejamiento, token, rotación y límites de peticiones: [ADR-010](../adr/ADR-010-device-pairing.md).

| Ruta (`/api/v1`) | Petición | Respuesta |
|---|---|---|
| `POST /connector/pair` | `PairRequest` | 201 `PairResponse` |
| `POST /connector/rotate` | Sin cuerpo | 201 `RotateTokenResponse` |
| `POST /connector/unpair` | Sin cuerpo | 204. Revoca el host |
| `POST /connector/heartbeat` | `HeartbeatRequest` | 204 |
| `POST /connector/inventory` | `InventoryRequest` | 200 `InventoryResponse` |
| `POST /connector/commands/next` | Sin cuerpo | 200 `LeasedCommand` o 204 |
| `POST /connector/commands/:commandId/result` | `CommandReceipt` | 200 `CommandReceiptResponse` |

`pair` es la única sin token. Orden de comprobación en las demás, con el primer fallo:

| Paso | Fallo |
|---|---|
| 0. Más de 300 tokens no válidos por minuto e IP, aunque este lo sea. No se consulta la base de datos | 429 `rate_limited` |
| 1. Token: formato, existencia, caducidad, credencial y host sin revocar | 401 `unauthenticated`, sin decir cuál |
| 2. Límite de peticiones del host: 300 por minuto en total y, de ellas, 60 inventarios | 429 `rate_limited` |
| 3. Cuerpo | 400 `validation_failed` o `unsupported_schema_version` |
| 4. Reglas de cada ruta. Toda escritura repite el paso 1 con el host bloqueado | 401, 409 o 422 |

Si no se pudo comprobar el token, 503 o 500, nunca 401: un 401 detiene el conector.

En `pair`: límite por IP, cuerpo y código. Un código usado, caducado, sustituido o inventado da 404 `pairing_code_invalid`; con `LIMITS.hostsPerOrganization` hosts, 409 `limit_reached`.

### Heartbeat

Informa de cada adaptador: disponible, con sus capabilities ya limitadas por la política local, o no disponible, con el motivo.

| Modo | `launch`, `sendMessage`, `cancel` | `control` |
|---|---|---|
| `monitor` | `false`. Si no, 400 `validation_failed` y no se guarda nada | Ausente o vacío. Si no, lo mismo |
| `control` | `true` si el adaptador lo anuncia **y** algún repositorio lo permite | Una entrada por cada repositorio que acepta órdenes |

El servidor guarda `control` tal cual, y `[]` si falta. Si `mode` o `control` cambian, sin contar el orden, emite `host.control.changed`, salvo en el primer heartbeat.

Un adaptador no disponible se comunica aquí. **No se envía un inventario vacío.**

El heartbeat **registra** cada adaptador que incluye. El servidor crea o actualiza su fila en `host_adapters` y confirma la transacción antes de responder 204. Un adaptador registrado que deja de aparecer en un heartbeat conserva su fila y su último inventario. Si el host sumaría más de `LIMITS.adaptersPerHost` filas, 409 `limit_reached` y no se guarda nada.

En la misma transacción actualiza `last_seen_at`, `connector_version` y `mode`, y revoca las credenciales del host anteriores a la que se usa. `adapters: []` es válido: un conector sin adaptadores configurados.

### Inventario

Cada mensaje es una foto completa de un adaptador. Se envía si cambió algo distinto de `observedAt`, y al menos cada 60 s.

El conector:

1. Publica solo sesiones cuyo `repositoryRef` está en su configuración (§13.2). Las demás no salen del equipo y no cuentan como omisión. El adaptador ya devuelve solo sesiones de repositorios configurados; el conector lo vuelve a comprobar antes de publicar.
2. Suma 1 a `sequence` por adaptador y la guarda en SQLite antes de enviar.
3. Si pierde el contador, genera otro `epoch` y empieza en `sequence: 1`.
4. Sin conexión, conserva solo la última foto.

**El primer heartbeat va antes que el primer inventario.** El servidor solo acepta inventarios de adaptadores registrados: sin ese dato no sabría si las sesiones son simuladas, y la base de datos lo impide con una clave foránea. Por eso el conector, al arrancar y tras emparejarse, espera el 204 de un heartbeat que incluya el adaptador antes de enviar su primer inventario. Después, heartbeat e inventario son independientes.

El servidor, por host y adaptador y en una transacción, aplica la primera fila que coincida:

| Caso | Acción |
|---|---|
| Adaptador no registrado en ese host | 409 `adapter_not_registered`. No guarda nada: ni sesiones, ni `epoch`, ni `sequence`, ni crea el adaptador |
| Mismo `epoch`, `sequence` mayor | Aplica. `applied: true` |
| Mismo `epoch`, `sequence` igual o menor | Ignora. `applied: false` |
| Otro `epoch`, `sequence: 1` | Lo adopta y aplica |
| Otro `epoch`, `sequence` mayor que 1 | 409 `inventory_epoch_mismatch`; el conector hace el paso 3 |

**Tope de sesiones.** Un host guarda hasta `LIMITS.sessionsPerHost`. Al pasarlo, el servidor borra las más antiguas sin tarea ni run: primero las no listadas y después, si hubo omisiones, las de ese adaptador que el inventario no trae, que se anuncian con `listed: false`. Nunca borra una que el inventario acaba de traer.

Ante `adapter_not_registered`, el conector envía un heartbeat que incluya el adaptador, espera el 204 y **reenvía el mismo inventario**, con igual `epoch` y `sequence`, o uno más reciente si ya lo tiene. No cambia de `epoch`. Si vuelve a recibirlo, aplica la espera creciente de ADR-004.

Que el último heartbeat diera el adaptador como no disponible no impide aplicar un inventario: son peticiones independientes y pueden cruzarse. El inventario no cambia la disponibilidad.

Una sesión conocida que no aparece:

| `omissions` | Acción |
|---|---|
| Vacío | Se marca como no listada. Conserva su último estado y su fecha: **no ha terminado** |
| Con algún valor | No se toca |

Solo se emite `agent.session.updated` si cambia algo visible.

### Comandos

```mermaid
sequenceDiagram
    participant S as API
    participant C as Conector
    participant R as Runtime
    C->>S: commands/next
    S-->>C: comando + leaseId (leased)
    C->>C: valida esquema y política local
    C->>S: acknowledged
    C->>C: guarda intent_to_execute en SQLite
    C->>S: executing
    S-->>C: 200 (lease vigente)
    C->>C: guarda que fue aceptado
    C->>R: efecto
    R-->>C: resultado
    C->>C: guarda el recibo en SQLite
    C->>S: succeeded, failed o unknown
```

**Sin un 200 con `state: "executing"` no se llama al runtime.** Si la respuesta se pierde, el conector reenvía el mismo recibo. Si obtiene cualquier otra respuesta, no ejecuta y envía `failed` con `operation_failed`: tiene la certeza de que no hubo efecto.

El servidor ante un recibo aplica la primera fila que coincida:

| Caso | Respuesta |
|---|---|
| `leaseId` que no es el último del comando | 409 `lease_lost` |
| `acknowledged` o `executing` con la lease vencida | 409 `lease_lost` |
| Mismo estado que el actual, o anterior a él | 200 con el estado actual, sin cambios |
| Transición válida | Aplica. 200 con el estado nuevo. Un recibo final vale aunque la lease haya vencido: es evidencia |
| El comando ya acabó de otra forma | 409 `receipt_conflict` |
| Cualquier otro | 422 `invalid_transition` |

"Anterior" es en la cadena `queued`, `leased`, `acknowledged`, `executing`, resultado. Ante un comando `expired` o `rejected`, cualquier otro recibo es `receipt_conflict`.

Ante un 409 o un 422 en un recibo final, el conector lo anota y abandona el comando.

El comando conserva su último `leaseId` al terminar o quedar `unknown`.

Al vencer una lease:

| Estado | Pasa a |
|---|---|
| `leased`, `acknowledged` | `queued`, o `expired` si el comando también caducó |
| `executing` | `unknown`, y el run a `UNKNOWN`. Nunca se reasigna |

Del adaptador al recibo:

| Resultado | Recibo |
|---|---|
| `started` | `succeeded` con `externalSessionId` |
| `pending_discovery` | `succeeded` sin `externalSessionId`; el run sigue en `STARTING` hasta vincular la sesión |
| `accepted` | `succeeded` |
| `unknown`, o excepción con `effectOf(error) === 'unknown'` | `unknown` |
| `AdapterError` con efecto `none` | `failed` con su `code` |

Del comando `launch_agent` al run:

| Comando | Run |
|---|---|
| `leased`, `acknowledged` | `DISPATCHED` |
| `executing` | `STARTING` |
| `succeeded` | `RUNNING` cuando el inventario muestre la sesión |
| `failed` / `rejected` / `expired` / `unknown` | `FAILED` / `REJECTED` / `EXPIRED` / `UNKNOWN` |

Si el comando vuelve a `queued`, el run permanece en `DISPATCHED`. Los otros comandos no cambian el run por sí solos. Un recibo tardío cambia siempre el comando, pero el run solo si no ha terminado: `failed` lo lleva a `FAILED`; `succeeded` lo deja en `UNKNOWN` hasta ver la sesión.

#### Reclamar

Motivos: [ADR-008](../adr/ADR-008-durable-commands.md). `commands/next` espera hasta 20 s. Consulta al empezar, al acabar y cuando un aviso de eventos de su organización coincide con un comando en cola para ese host o con su revocación; entre medias no retiene conexión. Cada host tiene **una sola espera**: otra petición suya responde 204 a la anterior. En una transacción:

1. Bloquea el host y repite la comprobación del token: 401 si se revocó.
2. Si su `mode` no es `control`, 204.
3. Elige el comando `queued` más antiguo, por `(created_at, id)`, con `expires_at` futuro y sin otro del mismo run en `leased`, `acknowledged` o `executing`. Bloquea su run y después el comando, y comprueba que sigue en `queued`.
4. Pasa a `leased`, con `lease_id` nuevo y `COMMAND_LEASE_SECONDS`. Si es un lanzamiento, el run pasa a `DISPATCHED`. Emite los eventos.

Al aceptar `executing`, la lease pasa a durar `EXECUTION_LEASE_SECONDS` desde ese momento. Repetir el recibo no la alarga.

**Vencimiento.** La API lo ejecuta al arrancar y cada 10 s, una transacción por host, bloqueándolo. Aplica la tabla de leases vencidas y pasa a `expired` los `queued` caducados, con su run a `EXPIRED` si era el lanzamiento.

#### Encontrar la sesión de un run

La misma función se ejecuta al aplicar un inventario y al recibir `succeeded`, porque pueden llegar en cualquier orden. Busca la sesión con ese `externalSessionId` en el host y adaptador del run:

1. Guarda `runs.agent_session_id` y pasa el run a `RUNNING`, con `started_at`.
2. Vincula sesión y tarea (ADR-011) si ambas están libres. Si la tarea estaba vinculada a la sesión de un run **anterior suyo ya terminado**, la sustituye. En cualquier otro caso no toca el vínculo.
3. El paso 2 va en un `SAVEPOINT`: si choca con otro vínculo simultáneo, se omite y el inventario se guarda igual.

#### Política local

Motivos: [ADR-006](../adr/ADR-006-remote-control-policy.md). En `config.json`, opcional y compatible con `version: 1`. No sale de la máquina salvo lo indicado en `control`:

```json
{
  "version": 1,
  "maxActiveAgents": 1,
  "repositories": [
    {
      "localRef": "demo",
      "path": "C:\\work\\demo",
      "control": { "allowed": ["launch_agent", "send_message"], "agentTypes": ["claude"] }
    }
  ]
}
```

| Orden | Qué hace |
|---|---|
| `crewboard control <nombre> --allow launch_agent,send_message --agents claude` | Permite esas acciones en ese repositorio. Explica qué supone y quién podrá pedirlas |
| `crewboard control <nombre> --off` | Deja de aceptar órdenes en él |
| `crewboard control --max-agents <n>` | Cambia `maxActiveAgents`, de 1 a 20. Por defecto, 1 |
| `crewboard start` | `monitor`. No llama a `commands/next` |
| `crewboard start --control` | `control`. Error si ningún repositorio lo permite |

El conector rechaza con el primer fallo, **antes** de `acknowledged`:

| Comprobación | Motivo |
|---|---|
| Valida con `LeasedCommandSchema`. Si no, se lee con `CommandEnvelopeSchema` | `unsupported_command` |
| Está en modo `control` | `policy_denied` |
| El adaptador está configurado y `probe()` lo da por disponible | `adapter_unavailable` |
| `probe()` anuncia la capability (`CAPABILITY_OF`) | `unsupported_capability` |
| Mensaje o cancelación: el diario tiene un lanzamiento de ese `runId` con ese `externalSessionId` | `session_not_launched_here` |
| El repositorio está configurado y tiene `control`. En mensajes y cancelaciones, el del lanzamiento | `repository_not_allowed` |
| `allowed` incluye esa acción | `policy_denied` |
| Lanzar: `agentTypes` incluye el tipo | `agent_type_not_allowed` |
| Lanzar, o escribir a un agente que no figure en `working`, `waiting_input` ni `unknown`: el inventario leído en ese momento está completo, sin `omissions` | `adapter_unavailable` |
| En los mismos casos: menos de `maxActiveAgents` agentes. Cuentan las sesiones en `working`, `waiting_input` o `unknown` de ese inventario, las lanzara quien las lanzara, y los lanzamientos del diario en `succeeded` o `unknown` de los últimos 15 minutos que no figuran en él y cuyo fin (`done` o `failed`) no se ha visto | `concurrency_limit` |

#### Diario del conector

En `state.db`, versión de esquema 2. Una fila por `command_id`, con `host_id`, `lease_id`, `run_id`, `kind`, `adapter_type`, `repository_ref`, `stage` (`intent`, `accepted` o `finished`), el último recibo, si se entregó y la fecha. **Nunca el título, las instrucciones ni el mensaje.**

- Las órdenes rechazadas también se guardan, como `finished`, hasta entregar el recibo.
- Pasados 30 días de la entrega se borran las filas, salvo los lanzamientos cuya sesión siga en el último inventario.
- Si el runtime no contesta en `COMMAND_TIMEOUT_SECONDS`, el recibo es `unknown` con `timeout`. Un resultado posterior se ignora.
- Un recibo sin entregar se reenvía con la espera de ADR-004 y mientras tanto no se piden órdenes.
- Si llega un `commandId` que ya consta como `intent`, no hubo efecto: se procesa como nuevo con la lease nueva. Si consta como `accepted` o `finished` tras `executing`, **no se llama al runtime**: envía `acknowledged`, `executing` y el recibo guardado, o `unknown`, con la lease nueva.

Al arrancar, tras el primer heartbeat aceptado, el conector revisa su diario y nunca repite el efecto:

| Diario | Acción |
|---|---|
| Recibo final sin entregar | Lo reenvía |
| `executing` aceptado, sin resultado | Envía `unknown` |
| Intención sin aceptación guardada | Envía `failed` con `operation_failed` |

## Eventos

`GET /organizations/:orgId/events?after=<cursor>`, según ADR-004. Permisos, casos de error y orden de carga, en [rest.md](rest.md).

```text
id: 128
data: {"schemaVersion":1,"eventId":"…","type":"task.moved", …}

id: 131

event: resync
data: {}
```

- Los eventos de dominio no llevan línea `event:`; se reciben con `onmessage`.
- Un bloque solo con `id:` es el latido: el navegador guarda el cursor sin avisar a la página.
- El cliente lee con `EventEnvelopeSchema`. Si el tipo es conocido, valida con `DomainEventSchema` e invalida consultas. Si no, lo ignora.

Los eventos `member.changed`, `project.created` y `project.updated` se añadieron con ADR-002, `task.session.changed`, con ADR-011, y `host.control.changed`, con ADR-006. Un cliente anterior los ignora. Qué ruta emite cada uno está en [rest.md](rest.md).

## Errores

`ErrorResponse` con un `code` de `ERROR_STATUS`, que fija también el código HTTP. `message` es apto para mostrar: sin rutas, trazas ni secretos.

## Qué necesita la base de datos

Además de las tablas de §6.1:

- **Por host y adaptador:** `simulated`, disponibilidad o motivo, versión, capabilities, `epoch`, última `sequence`, `observedAt` y omisiones. Sin esto no se puede aplicar el inventario ni mostrar un runtime caído.
- **En `agent_sessions`:** si sigue listada. `lastTurnOutcome`, `kind`, `agentType`, `repositoryRef`, `workspaceRef` y `branch` caben en `metadata`. La tarea vinculada, en `task_id` ([ADR-011](../adr/ADR-011-session-task-link.md)).
- **En `commands`:** `lease_id` se conserva tras terminar, y se vacía al volver a `queued`.

## Aceptación para quien lo implemente

| Issue | Debe demostrar |
|---|---|
| DEV-004 | Los estados de `database` y `protocol` tienen los mismos valores |
| DEV-008 | Los tres bloques SSE anteriores, y que un tipo desconocido no rompe el cliente |
| DEV-009 | Las pruebas de ADR-010 |
| DEV-010 | `adapter-orca` supera la batería; un inventario antes del primer heartbeat da 409 `adapter_not_registered`, no deja filas y se acepta al reenviarlo tras el heartbeat; un error de lectura no envía inventario; perder el SQLite se recupera con otro `epoch` |
| DEV-011 | Cada fila de las tablas de inventario; lo simulado se ve etiquetado; lo indicado en [rest.md](rest.md#aceptación) |
| DEV-012 | Host desconectado, runtime caído y sesión no listada conservan el último estado y su fecha, sin eventos ni cambios en vínculos ni runs |
| DEV-012 | Con el conector real y `crewboard:mock`: 60 s sin red, API reiniciada y conector matado y arrancado. Al volver, el tablero coincide con el runtime, hay un solo evento `online` y ninguno por sesiones que no cambiaron |
| DEV-012 | Un agente que termina durante el corte aparece como terminado al volver, y hasta entonces como "último conocido" |
| DEV-013 | Un heartbeat `monitor` que anuncia una capability o `control` da 400 y no cambia nada |
| DEV-013 | Conector: `start` queda en `monitor` aunque haya `control`; `start --control` sin repositorios se niega; ningún mensaje del servidor cambia `config.json`; cada fila de la tabla de rechazos, sin llamar al adaptador |
| DEV-014 | Cada fila de las tablas de recibos y leases; ningún efecto sin `executing` aceptado |
| DEV-014 | Dos reclamos simultáneos del mismo host no reciben el mismo comando. Una lease antigua da 409. Un recibo repetido no cambia nada ni emite evento |
| DEV-014 | Host revocado entre reclamo y `executing`: 401 y ningún efecto |
| DEV-014 | Matar el conector antes de `executing`, después de aceptado y después del efecto: `queued`, `unknown` y `unknown`; el adaptador cuenta como máximo un lanzamiento |
| DEV-014 | Recibo antes que inventario y al revés acaban igual. El diario no contiene las instrucciones ni el mensaje |
| DEV-015 | De la web al adaptador y vuelta: un clic doble, una respuesta perdida o un reinicio dan un solo lanzamiento, o un run `UNKNOWN` que una persona resuelve |
| DEV-015 | Un adaptador real solo anuncia `launch` si fija y verifica permisos restringidos en cada lanzamiento. Lo hecho con el simulado se presenta como simulado |
| DEV-016 | Un mensaje aceptado se muestra como "entregado", no como respondido. Uno a una sesión que no lanzó ese conector se rechaza |

Repositorios, referencias de Git, revisión humana y webhook de GitHub (DEV-017 y DEV-018): [rest.md](rest.md#repositorios-referencias-y-revisión-dev-017) y [ADR-012](../adr/ADR-012-git-references-github-webhook.md). No añaden nada al conector.
