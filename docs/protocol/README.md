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
| 1. Token: formato, existencia, caducidad, credencial y host sin revocar | 401 `unauthenticated`, sin decir cuál |
| 2. Límite de peticiones del host | 429 `rate_limited` |
| 3. Cuerpo | 400 `validation_failed` o `unsupported_schema_version` |
| 4. Reglas de cada ruta. Toda escritura repite el paso 1 con el host bloqueado | 401, 409 o 422 |

Si no se pudo comprobar el token, 503 o 500, nunca 401: un 401 detiene el conector.

En `pair`: límite por IP, cuerpo y código. Un código usado, caducado, sustituido o inventado da 404 `pairing_code_invalid`; con `LIMITS.hostsPerOrganization` hosts, 409 `limit_reached`.

### Heartbeat

Informa de cada adaptador: disponible, con sus capabilities ya limitadas por la política local, o no disponible, con el motivo. En modo `monitor`, `launch`, `sendMessage` y `cancel` van a `false`.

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

Si el comando vuelve a `queued`, el run permanece en `DISPATCHED`. Los otros comandos no cambian el run por sí solos.

Un comando que no valida con `LeasedCommandSchema` se lee con `CommandEnvelopeSchema` y se rechaza con `unsupported_command`. En modo `monitor` todo se rechaza con `policy_denied`.

Al arrancar, el conector revisa su diario y nunca repite el efecto:

| Diario | Acción |
|---|---|
| Recibo final guardado | Lo reenvía |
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

Los eventos `member.changed`, `project.created` y `project.updated` se añadieron con ADR-002, y `task.session.changed`, con ADR-011. Un cliente anterior los ignora. Qué ruta emite cada uno está en [rest.md](rest.md).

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
| DEV-012 | Host desconectado y sesión no listada conservan el último estado y su fecha |
| DEV-014 | Cada fila de las tablas de recibos y leases; ningún efecto sin `executing` aceptado |

Todavía sin contrato: DTO de repositorios, runs y revisiones. Cada uno se define en `packages/protocol` antes de empezar su issue. Ya existen `CanonicalRemoteSchema` y `ReviewUrlSchema`, de uso obligatorio en ellos. Siguen la misma regla que los CHECK de la base de datos: sin puerto ni subgrupos en el repositorio.
