# API de la web: rutas, permisos y DTO

Contrato para DEV-005, DEV-006, DEV-008, DEV-009, DEV-011, DEV-013, DEV-014, DEV-017 y DEV-018. Los esquemas están en `packages/protocol/src/accounts.ts`, `board.ts`, `hosts.ts`, `sessions.ts`, `runs.ts` y `reviews.ts` y mandan sobre este documento. Los motivos, en [ADR-002](../adr/ADR-002-auth-sessions-memberships.md). Los conflictos y eventos siguen a [ADR-003](../adr/ADR-003-postgresql-source-of-truth-event-log.md).

## Reglas comunes

- Prefijo `/api/v1`. Cuerpos JSON con `schemaVersion: 1`, hasta `LIMITS.webBodyBytes`.
- Los parámetros de ruta terminados en `Id` se validan con `IdSchema`; si no son un UUID, 404.
- La API valida lo que recibe y pasa su respuesta por el esquema antes de enviarla.
- Un `GET` nunca cambia estado.
- Las respuestas llevan `Cache-Control: no-store`.

**Orden de comprobación.** Se responde con el primer fallo:

| Paso | Fallo |
|---|---|
| 1. `Origin`, salvo en `GET` y `HEAD` | 403 `origin_rejected` |
| 2. Sesión | 401 `unauthenticated` |
| 3. Límite de peticiones | 429 `rate_limited` |
| 4. Membresía en `:orgId` | 404 `not_found` |
| 5. Rol | 403 `forbidden` |
| 6. Cuerpo y query, incluidos el tamaño y el tipo de contenido | 400 `validation_failed` o `unsupported_schema_version` |
| 7. Recurso en esa organización y proyecto | 404 `not_found` |
| 8. Archivado, versión, límites y reglas de cada ruta, en ese orden | 409 o 422 |

En rutas sin sesión, el límite va detrás del paso 1. Un límite por correo se aplica tras validar el cuerpo; uno por organización y el de tableros simultáneos, tras el paso 5. Los pasos 4, 5, 7 y 8 se repiten dentro de la transacción de escritura.

PostgreSQL no disponible: 503 `unavailable`. Cualquier otro fallo: 500 `internal_error`, sin detalles. Nunca se responde 401 o 404 porque no se pudo comprobar el permiso.

**Roles:** `viewer` < `member` < `admin` < `owner`. La columna "Rol" indica el mínimo.

**Lecturas.** Los `GET` de organizaciones, miembros, invitaciones, proyectos, tareas, comentarios, hosts, concesiones, sesiones y runs comparten un límite de 600 por minuto y persona. `GET /me` no cuenta. Además, una persona solo puede tener 3 tableros leyéndose a la vez, sumando todas sus organizaciones: el siguiente da 429 `rate_limited` con `Retry-After: 1` (ADR-002, punto 8). Tableros, sesiones y runs (lista y detalle) comparten además un tope de 6 lecturas a la vez por persona, con la misma respuesta.

**Reintentos.** Las mutaciones con `expectedVersion` se pueden repetir: la segunda da 409. Las que crean algo **no** se reintentan solas; si se pierde la respuesta, el cliente recarga antes de volver a enviar.

## Cuenta (DEV-005)

| Ruta | Acceso | Petición | Respuesta |
|---|---|---|---|
| `POST /auth/register` | Público | `RegisterRequest` | 201 `MeResponse` + cookie |
| `POST /auth/sign-in` | Público | `SignInRequest` | 200 `MeResponse` + cookie |
| `POST /auth/sign-out` | Público | — | 204, borra la cookie. También sin sesión |
| `POST /auth/change-password` | Sesión | `ChangePasswordRequest` | 204 + cookie nueva. Cierra las demás sesiones |
| `POST /auth/revoke-sessions` | Sesión | — | 204. Cierra todas, incluida la actual |
| `POST /auth/reset-password` | Token del operador | `ResetPasswordRequest` | 204. Cierra todas y anula otros enlaces; no inicia sesión |
| `GET /me` | Sesión | — | 200 `MeResponse` |

`GET /me` responde 200 o 401 solo si pudo comprobar la sesión. Si no, 503 `unavailable` o 500 `internal_error`, y **no significa que la sesión haya terminado**: la web conserva la página con un aviso de datos antiguos, no lleva a la pantalla de entrada y vuelve a preguntar con espera creciente.

| Caso | Código |
|---|---|
| Correo o contraseña incorrectos, o contraseña actual incorrecta | 401 `invalid_credentials`. Igual para un correo inexistente |
| Registro sin invitación en `invite_only` | 403 `registration_closed` |
| Registro con un token que no está pendiente | 404 `invitation_invalid` |
| Registro con un token para otro correo | 403 `invitation_email_mismatch` |
| Correo ya registrado | 409 `email_taken` |
| Token de restablecimiento usado, caducado o inventado | 404 `reset_token_invalid` |
| Contraseña cambiada, pero no se pudieron cerrar todas las sesiones | 503 `unavailable`, sin cookie. La contraseña nueva ya vale (ADR-002, punto 2) |

El token de invitación se comprueba siempre que venga, también en `open`, y antes que el correo. Registrarse no consume la invitación: la web llama después a `/invitations/accept`.

La web distingue `invalid_credentials` de `unauthenticated`: solo el segundo lleva a la pantalla de entrada.

## Organizaciones, miembros e invitaciones (DEV-005)

| Ruta | Rol | Petición | Respuesta |
|---|---|---|---|
| `GET /organizations` | Sesión | — | 200 `OrganizationListResponse`: solo las propias, por nombre |
| `GET /organizations/:orgId/members` | viewer | — | 200 `MemberListResponse`, por nombre |
| `PATCH /organizations/:orgId/members/:userId` | admin | `UpdateMemberRequest` | 200 `MemberResponse` |
| `POST /organizations/:orgId/members/:userId/remove` | admin, o uno mismo | `RemoveMemberRequest` | 204 |
| `GET /organizations/:orgId/invitations` | admin | — | 200 `InvitationListResponse`: pendientes, también las caducadas |
| `POST /organizations/:orgId/invitations` | admin | `CreateInvitationRequest` | 201 `CreateInvitationResponse` |
| `POST /organizations/:orgId/invitations/:invitationId/revoke` | admin | — | 204. También si ya estaba revocada |
| `POST /invitations/preview` | Token | `InvitationTokenRequest` | 200 `InvitationPreviewResponse` |
| `POST /invitations/accept` | Sesión + token | `InvitationTokenRequest` | 200 `OrganizationResponse` |

| Caso | Código |
|---|---|
| Rol actual o nuevo fuera de `MANAGEABLE_ROLES` de quien actúa | 403 `forbidden` |
| Subirse el propio rol | 403 `forbidden` |
| El miembro ya no tiene `expectedRole` | 409 `version_conflict` |
| Quitar, degradar o salir siendo el último `owner` | 409 `last_owner` |
| `reassignTasksTo` no es miembro, o es quien se va | 422 `assignee_not_member` |
| Al salir uno mismo, `reassignTasksTo` distinto de `null` | 403 `forbidden` |
| Invitar a quien ya es miembro, o aceptar siéndolo ya | 409 `already_member` |
| Revocar una invitación ya aceptada | 404 `invitation_invalid` |
| Token usado, revocado, caducado o inventado | 404 `invitation_invalid`, salvo la fila siguiente |
| Repetir `accept` quien ya aceptó esa misma invitación y sigue siendo miembro | **200**, igual que la primera vez y sin otro evento |
| Token para otro correo, al aceptar | 403 `invitation_email_mismatch` |
| Máximo de `LIMITS` alcanzado | 409 `limit_reached` |

- **No hay ruta para crear organizaciones**, tampoco para un `owner`: lo hace el operador con `create-organization` (ADR-002, punto 5). `POST /organizations` da 404, como cualquier ruta que no existe.
- Con la lista de organizaciones vacía, la web explica que hace falta un enlace de invitación y que las organizaciones las crea quien administra la instancia. No ofrece crear una.
- `email` de un miembro es `null` salvo que lo lea un admin, un owner o esa misma persona.
- Volver a invitar un correo revoca la invitación anterior. Si la anterior era de `owner`, un admin recibe 403. Dos a la vez van en serie: gana la segunda, sin error.
- Bajar el rol de alguien revoca las invitaciones pendientes que creó y que ya no podría gestionar.
- Los límites se cuentan con la fila bloqueada: `organizationsPerUser` con la del usuario, al aceptar; miembros, invitaciones, proyectos y `tasksPerOrganization`, con la de la organización.
- Expulsar, salir y pasar a `viewer` tienen los efectos descritos en ADR-002, punto 7.
- Son POST y no DELETE porque llevan cuerpo o porque no borran la fila.

## Proyectos y columnas (DEV-006)

| Ruta (`/organizations/:orgId`) | Rol | Petición | Respuesta |
|---|---|---|---|
| `GET /projects` | viewer | — | 200 `ProjectListResponse`, por nombre y con los archivados |
| `POST /projects` | admin | `CreateProjectRequest` | 201 `ProjectResponse` |
| `PATCH /projects/:projectId` | admin | `UpdateProjectRequest` | 200 `ProjectResponse` |
| `POST /projects/:projectId/columns` | admin | `CreateColumnRequest` | 201 `ProjectResponse` |
| `PATCH /projects/:projectId/columns/:columnId` | admin | `RenameColumnRequest` | 200 `ProjectResponse` |
| `POST /projects/:projectId/columns/reorder` | admin | `ReorderColumnsRequest` | 200 `ProjectResponse` |
| `POST /projects/:projectId/columns/:columnId/delete` | admin | `DeleteColumnRequest` | 200 `ProjectResponse` |
| `GET /projects/:projectId/board` | viewer | — | 200 `BoardSnapshot` |

- Un proyecto nace con siete columnas, una por estado y en el orden de `TASK_STATES`: "Por hacer", "Lista para empezar", "En curso", "Espera respuesta", "Bloqueada", "En revisión" y "Hecha".
- `project.version` protege el proyecto **y** sus columnas. Cada cambio la sube en 1. Una petición que no cambia nada responde 200 sin subirla ni emitir evento.
- El `kind` de una columna no cambia: cambiaría el estado de sus tareas sin pasar por una transición.
- **Desarchivar**, igual para proyectos y tareas: un `PATCH` con `archived: false` y ningún otro cambio. Cualquier otra cosa sobre algo archivado da 409 `resource_archived`. Una tarea no se desarchiva mientras su proyecto siga archivado.
- Al borrar una columna, sus tareas **archivadas** pasan a la primera de las demás columnas de ese mismo estado, que siempre existe. Suben de versión y no emiten evento propio: basta `project.updated`.
- El tablero se lee con su cursor en una transacción `REPEATABLE READ READ ONLY`. También se puede leer si el proyecto está archivado.

| Caso | Código |
|---|---|
| `expectedVersion` distinta de la actual | 409 `version_conflict` |
| Cambiar un proyecto archivado, sus columnas o sus tareas | 409 `resource_archived`, salvo desarchivar el proyecto |
| `columnIds` no contiene exactamente las columnas del proyecto | 409 `version_conflict` |
| Borrar una columna con tareas sin archivar | 409 `column_not_empty` |
| Borrar la última columna de un estado | 409 `last_column_of_kind` |
| `LIMITS.projectsPerOrganization` o `columnsPerProject` alcanzado | 409 `limit_reached` |

## Tareas y comentarios (DEV-006)

| Ruta (`/organizations/:orgId`) | Rol | Petición | Respuesta |
|---|---|---|---|
| `POST /projects/:projectId/tasks` | member | `CreateTaskRequest` | 201 `TaskResponse` |
| `GET /tasks/:taskId` | viewer | — | 200 `TaskResponse`, también archivada |
| `PATCH /tasks/:taskId` | member | `UpdateTaskRequest` | 200 `TaskResponse` |
| `POST /tasks/:taskId/move` | member | `MoveTaskRequest` | 200 `TaskResponse` |
| `GET /tasks/:taskId/comments` | viewer | query `CommentListQuery` | 200 `CommentListResponse` |
| `POST /tasks/:taskId/comments` | member | `CreateCommentRequest` | 201 `CommentResponse` |

| Caso | Código |
|---|---|
| `expectedVersion` distinta de la actual | 409 `version_conflict` |
| Responsable que no es miembro | 422 `assignee_not_member` |
| Crear en una columna que no es `Todo` | 422 `invalid_transition` |
| Mover a una columna de otro estado sin transición permitida (`canTransitionTask`) | 422 `invalid_transition` |
| `columnId` de otro proyecto o inexistente | 404 `not_found` |
| Los vecinos no están en esa columna o ya no son contiguos | 409 `stale_neighbors` |
| Cambiar, mover o comentar una tarea archivada, o de un proyecto archivado | 409 `resource_archived`, salvo desarchivarla con su proyecto activo |
| Archivar con un run sin terminar, `UNKNOWN` incluido | 409 `active_run_exists` |
| Crear o desarchivar con `LIMITS.tasksPerBoard` tareas en el tablero | 409 `limit_reached` |
| Crear con `LIMITS.tasksPerOrganization` tareas en la organización, archivadas incluidas | 409 `limit_reached` |

- Un `PATCH` que no cambia nada responde 200 sin subir la versión ni emitir evento.
- Un `viewer` puede ser responsable de una tarea, pero no modificarla.
- Archivar no detiene sesiones ni borra worktrees. Al desarchivar, la tarea vuelve al final de su columna.
- Los comentarios no se editan ni se borran en el MVP. `body` es texto no confiable: la web lo escapa y no interpreta HTML.
- No hay ruta para listar tareas archivadas en el MVP. Se abren por su enlace.

### Mover una tarjeta

El cliente indica qué tarjeta quedará justo antes y cuál justo después, calculadas sobre **toda** la columna y sin contar la que mueve, aunque la vista tenga filtros. `position` es interna y no aparece en ningún DTO.

El servidor, en una transacción:

1. Bloquea el proyecto (`FOR SHARE`), las columnas de origen y destino por orden de `id`, y la tarea.
2. Comprueba versión, transición y vecinos. Son válidos si en el destino, sin contar la tarjeta movida ni las archivadas, `nextTaskId` va justo detrás de `previousTaskId`. Un `null` exige que ese lado sea el extremo; dos `null`, que no haya otras tarjetas.
3. Elige un entero intermedio. En un extremo, resta o suma 1024. Si no hay hueco, reparte la columna de 1024 en 1024 sin subir la versión de las demás tarjetas: su orden no cambia.
4. Sube la versión de la tarjeta y emite `task.moved`.

Crear y desarchivar una tarea y cambiar columnas o el proyecto bloquean el proyecto con `FOR NO KEY UPDATE`: así el recuento de tareas es exacto y no se borra una columna mientras alguien le añade tarjetas.

### Comentarios por páginas

Del más nuevo al más antiguo, por `(created_at, id)`. `before` es el id del último recibido; si no pertenece a esa tarea, 404. `nextBefore` es `null` cuando no quedan más.

## Hosts y emparejamiento (DEV-009)

Motivos y pasos de cada transacción: [ADR-010](../adr/ADR-010-device-pairing.md). Las rutas `/connector/*`, en [README.md](README.md#conector).

| Ruta (`/organizations/:orgId`) | Rol | Petición | Respuesta |
|---|---|---|---|
| `GET /hosts` | viewer | — | 200 `HostListResponse`: sin los revocados, por nombre |
| `POST /pairing-codes` | member | — | 201 `CreatePairingCodeResponse` |
| `POST /hosts/:hostId/revoke` | member si es suyo; si no, admin | — | 204. También si ya estaba revocado |

| Caso | Código |
|---|---|
| Un `viewer` pide un código o revoca | 403 `forbidden` |
| Un `member` revoca un host ajeno | 403 `forbidden` |
| Host inexistente o de otra organización | 404 `not_found` |
| Más de 20 códigos por hora y persona | 429 `rate_limited` |

- Pedir un código anula el anterior de esa persona en esa organización. Repetir la petición es seguro.
- La web muestra el código una vez, cuándo caduca y la orden `crewboard pair --server <origen>`, sin el código dentro. No lo guarda.
- `status` lo calcula el servidor. Offline no significa que los agentes se hayan detenido: `lastSeenAt`, `mode` y `adapters` son lo último que se supo.
- La web repite `GET /hosts` cada 15 s mientras la página está visible y al recibir `host.status.changed`. Pasar a offline no emite evento.
- Los adaptadores con `simulated: true` se muestran etiquetados.
- Antes de revocar, la web avisa de que los agentes de esa máquina siguen en marcha y de que para volver hay que emparejarla de nuevo.
- La página recuerda que cambiar o restablecer la contraseña no revoca los hosts.

## Sesiones y vínculo con tareas (DEV-011)

Motivos: [ADR-011](../adr/ADR-011-session-task-link.md). Una tarea tiene como máximo una sesión vinculada, y una sesión, una tarea.

| Ruta (`/organizations/:orgId`) | Rol | Petición | Respuesta |
|---|---|---|---|
| `GET /sessions` | viewer | query `SessionListQuery` | 200 `SessionListResponse` |
| `PUT /tasks/:taskId/sessions/:sessionId` | member y dueño del host | — | 204. También si ya estaban vinculadas entre sí |
| `DELETE /tasks/:taskId/sessions/:sessionId` | member | — | 204. También si no estaban vinculadas entre sí |

Qué devuelve `GET /sessions`:

| Query | Sesiones |
|---|---|
| Sin filtro | De hosts sin revocar, las listadas y las vinculadas |
| `hostId` | Lo mismo, de ese host |
| `projectId` | Las vinculadas a tareas sin archivar del proyecto, estén o no listadas y **aunque el host esté revocado**. También con el proyecto archivado |

Orden: primero `waiting_input` y `working`; después, `observedAt` más reciente e `id`. Si hay más de `LIMITS.sessionsPerList`, envía las primeras con `truncated: true`.

| Caso | Código |
|---|---|
| Los dos filtros a la vez, o uno que no es un UUID | 400 `validation_failed` |
| `projectId` o `hostId` inexistente o de otra organización; `hostId` revocado | 404 `not_found` |
| Un `viewer` vincula o desvincula | 403 `forbidden` |
| Tarea o sesión inexistente o de otra organización | 404 `not_found` |
| Vincular una sesión no listada o de un host revocado | 404 `not_found` |
| Vincular una sesión de un host ajeno, también siendo admin u owner | 403 `forbidden` |
| Vincular con la tarea o su proyecto archivados | 409 `resource_archived` |
| La tarea tiene otra sesión, o la sesión otra tarea | 409 `already_linked`. No sustituye nada |

- Si ya están vinculadas entre sí, el `PUT` del dueño da 204 aunque la sesión ya no esté listada, el host esté revocado o la tarea, archivada.
- Se puede vincular con el host offline. Desvincular siempre se puede: también con la tarea archivada, la sesión sin listar o el host revocado.
- Vincular o desvincular no cambia la columna, la versión ni `updatedAt` de la tarea, no crea ni cambia runs y no envía nada al conector. Archivar la tarea o revocar el host conserva el vínculo.
- `host.status` se calcula al leer, como en `GET /hosts`. `state` es siempre el último observado: el servidor no lo sustituye porque el host esté offline.

**Transacción** de `PUT` y `DELETE`, en el orden de bloqueo de `organizations/locks.ts`: membresía, proyecto (`FOR SHARE`), tarea (`FOR NO KEY UPDATE`), host (`FOR SHARE`, solo en `PUT`), sesión (`FOR NO KEY UPDATE`) y cursor. Las sesiones pasan a ese orden justo después de los hosts. Las comprobaciones se repiten con todo bloqueado. Si nada cambia, no hay evento.

**La web:**

- El tablero lee `GET /sessions?projectId=…` **después** del tablero y une por `task.id`. La tarjeta y el detalle usan esa misma lista. Si falla, el tablero sigue y avisa: un error no significa "sin agente".
- Muestra por separado el estado de la tarea, el del agente y el del host. Con `isSessionCurrent` en `false`, el estado del agente aparece como "último conocido", con `observedAt` y el motivo: host offline o revocado, runtime no disponible o sesión no listada. Nunca como detenido.
- `failed`, `waiting_input` y `lastTurnOutcome: "failed"` piden atención. `done` sugiere revisar; no dice que la tarea esté hecha.
- Lo simulado va etiquetado.
- Recarga las sesiones con `agent.session.updated`, `task.session.changed` y `host.status.changed`, y cada 15 s con la página visible: pasar a offline, un runtime caído y un `observedAt` nuevo no emiten evento.
- Para vincular ofrece los hosts de los que esa persona es dueña y sus sesiones listadas (`?hostId=…`). Eso solo es comodidad: decide la API.
- Ante `already_linked` recarga las sesiones y muestra qué vínculo lo impide. No desvincula sola.
- Con `truncated`, lo dice y ofrece filtrar por host.

## Control remoto de un host (DEV-013)

Motivos: [ADR-006](../adr/ADR-006-remote-control-policy.md).

| Ruta (`/organizations/:orgId`) | Rol | Petición | Respuesta |
|---|---|---|---|
| `GET /hosts/:hostId/grants` | viewer | — | 200 `HostGrantListResponse`, por nombre y repositorio |
| `PUT /hosts/:hostId/grants/:userId` | member y dueño. Un admin, solo con `grants: []` | `SetHostGrantsRequest` | 204. Sustituye todas las de esa persona en ese host |

| Caso | Código |
|---|---|
| Quien pide no es el dueño, salvo un admin que las quita | 403 `forbidden` |
| Host inexistente, revocado o de otra organización | 404 `not_found` |
| `userId` es el propio dueño | 400 `validation_failed`: no las necesita |
| `userId` no es miembro o es `viewer`, con `grants` no vacío | 422 `grantee_not_member` |
| El host sumaría más de `LIMITS.grantsPerHost` | 409 `limit_reached` |

- Se puede conceder con el host offline o en `monitor`, y sobre un repositorio que aún no permite nada: lo efectivo es la intersección.
- **Transacción:** membresías de quien pide y de `userId` (`FOR SHARE`), host (`FOR NO KEY UPDATE`), concesiones, runs, comandos y cursor. Los comandos de esa persona sin empezar en ese host que ya no estén cubiertos pasan a `expired`, y su run como en ADR-002, punto 7. Si nada cambia, no hay evento ni auditoría.
- `revokeHostsAndCommands` borra además las concesiones: las de los hosts que revoca y las que tenía la persona que se va o pasa a `viewer`.
- `GET /hosts` envía siempre `control`, con `allowedToMe` para quien pregunta: `allowed` si es el dueño; si no, la intersección con sus concesiones; vacío para un `viewer`.
- **La web** muestra en cada host el modo, qué permite cada repositorio y quién tiene concesiones. Explica que la política solo se cambia en la máquina. Antes de conceder avisa de que esa persona podrá ejecutar agentes en ese ordenador.

## Runs (DEV-014)

Motivos: [ADR-008](../adr/ADR-008-durable-commands.md).

| Ruta (`/organizations/:orgId`) | Quién | Petición | Respuesta |
|---|---|---|---|
| `GET /runs` | viewer | query `RunListQuery` | 200 `RunListResponse`. Con `taskId`, los últimos `LIMITS.runsPerTask` |
| `GET /runs/:runId` | viewer | — | 200 `RunResponse` |
| `POST /tasks/:taskId/runs` | Permiso `launch_agent` | `CreateRunRequest` | 202 `RunResponse` |
| `POST /runs/:runId/messages` | Permiso `send_message` | `SendRunMessageRequest` | 202 `RunResponse` |
| `POST /runs/:runId/cancel` | Permiso `cancel_agent` | — | 202 `RunResponse` |
| `POST /runs/:runId/attach` | member y dueño del host | `AttachRunSessionRequest` | 200 `RunResponse` |
| `POST /runs/:runId/close` | Quien lo pidió, el dueño del host o un admin; mínimo, member | `CloseRunRequest` | 200 `RunResponse` |

"Permiso" es: `member` o superior, y dueño del host o con una concesión para esa acción en ese repositorio. Ser admin no basta. En mensajes y cancelaciones cuenta el repositorio del run.

**Pedir una orden** (las tres rutas con 202). Exigen la cabecera `Idempotency-Key` (`IdempotencyKeySchema`) y comparten un límite de 20 por minuto y persona. En una transacción, con este orden de bloqueo: membresía (`FOR SHARE`), proyecto (`FOR SHARE`), tarea (`FOR NO KEY UPDATE`), host (`FOR NO KEY UPDATE`), run, comandos y cursor. Con todo bloqueado, el primer fallo:

| Caso | Código |
|---|---|
| Sin `Idempotency-Key` o mal formada | 400 `validation_failed` |
| Tarea, run o host inexistente o de otra organización; host revocado | 404 `not_found` |
| Sin permiso | 403 `forbidden` |
| Clave ya usada en ese host por la misma persona para lo mismo | **202** con el run actual, sin crear nada |
| Clave ya usada para otra cosa o por otra persona | 409 `idempotency_key_reused` |
| Lanzar: tarea o proyecto archivados | 409 `resource_archived` |
| Lanzar: `expectedVersion` distinta de la actual | 409 `version_conflict` |
| Lanzar: hay un run sin terminar, `UNKNOWN` incluido | 409 `active_run_exists` |
| Mensaje o cancelación: el run no está en `RUNNING` ni `WAITING_INPUT` | 422 `invalid_transition` |
| Host offline | 409 `host_offline` |
| Host en `monitor`; adaptador no registrado, no disponible o sin la capability; repositorio, acción o tipo de agente fuera de `control` | 422 `unsupported_capability` |
| `LIMITS.pendingCommandsPerHost` comandos en `queued`, `leased`, `acknowledged` o `executing` | 409 `limit_reached` |

"Lo mismo" es: al lanzar, la misma tarea, adaptador, repositorio y tipo de agente; en un mensaje, el mismo run y texto; al cancelar, el mismo run. `expectedVersion` no cuenta.

Si todo vale, crea el comando con `expires_at` a `COMMAND_TTL_SECONDS` y, al lanzar, el run en `QUEUED` con el siguiente `attempt`. El `payload` lleva copia del título y la descripción de la tarea.

**`attach`.** Para un run en `STARTING` o `UNKNOWN` con el lanzamiento en `succeeded` o `unknown` y sin sesión. Lo pasa a `RUNNING` y vincula la sesión a la tarea.

| Caso | Código |
|---|---|
| Quien pide no es el dueño del host | 403 `forbidden` |
| Sesión inexistente, no listada o de otro host o adaptador | 404 `not_found` |
| La sesión está vinculada a otra tarea o es de otro run sin terminar; o la tarea, a otra sesión que no sea la de un run anterior suyo | 409 `already_linked` |
| Ya tenía esa misma sesión | 200, sin cambios |
| Cualquier otro estado, o ya tiene otra sesión | 422 `invalid_transition` |

**`close`.** No detiene al agente ni desvincula la sesión.

| Run | Lanzamiento | `CANCELLED` | `SUCCEEDED`, `FAILED` |
|---|---|---|---|
| `QUEUED` | `queued` | `CANCELLED`; el comando, `expired` | 422 `invalid_transition` |
| `DISPATCHED` | `queued`, `leased`, `acknowledged` | `EXPIRED`; el comando, `expired` | 422 `invalid_transition` |
| `STARTING` | `executing` | 422 `invalid_transition`: en 2 min como mucho habrá resultado o `UNKNOWN` | Igual |
| `STARTING`, `RUNNING`, `WAITING_INPUT`, `UNKNOWN` | `succeeded`, `unknown` | Ese resultado | Ese resultado |
| Terminado | — | 200 sin cambios si coincide, y también `EXPIRED` con `CANCELLED`; si no, 422 | Igual |

Al cerrar, los demás comandos sin empezar del run pasan a `expired`; uno `unknown` se queda así. Donde `RUN_TRANSITIONS` no tiene salto directo se aplica la cadena por `RUNNING` o `UNKNOWN` (ADR-009): una sola escritura y un solo evento, con el estado final.

**La web:**

- Ofrece lanzar solo con `allowedToMe`, el host online, en `control` y con la capability. Si falta algo, dice qué. Es comodidad: decide la API.
- Antes de lanzar muestra máquina, dueño, repositorio, tipo de agente y el texto exacto que se enviará. Ante `version_conflict`, recarga y vuelve a pedir confirmación.
- Genera la `Idempotency-Key` al abrir la confirmación y la reutiliza si se pierde la respuesta. Otra confirmación, otra clave.
- `UNKNOWN` se muestra como "Requiere reconciliación", sin botón de repetir: explica que el agente puede estar en marcha, y ofrece indicar la sesión o cerrar el run. Lo mismo en `STARTING` con el lanzamiento en `succeeded` y sin sesión; durante los 2 primeros minutos desde la petición la web dice antes que el agente suele aparecer solo, sin quitar esas acciones.
- Al cerrar un run avisa de que el agente no se detiene.
- El estado del run va aparte del de la tarea, la sesión y el host. Con el host offline, es el último conocido.
- Recarga los runs con `run.state.changed` y `command.state.changed`, y los hosts también con `host.control.changed`.
- Un mensaje en `succeeded` es "Entregado al agente", nunca "Respondido".

## Repositorios, referencias y revisión (DEV-017)

Motivos y migración: [ADR-012](../adr/ADR-012-git-references-github-webhook.md).

| Ruta (`/organizations/:orgId`) | Rol | Petición | Respuesta |
|---|---|---|---|
| `GET /projects/:projectId/repositories` | viewer | — | 200 `RepositoryListResponse`, por `canonicalRemote` |
| `POST /projects/:projectId/repositories` | admin | `CreateRepositoryRequest` | 200 `RepositoryResponse`. También si ya estaba |
| `DELETE /projects/:projectId/repositories/:repositoryId` | admin | — | 204 |
| `GET /tasks/:taskId/review` | viewer | — | 200 `TaskReviewResponse`, también archivada |
| `POST /tasks/:taskId/references` | member | `CreateTaskReferenceRequest` | 200 `TaskReviewResponse`. También si ya estaba, sin otro evento |
| `DELETE /tasks/:taskId/references/:referenceId` | member | — | 204 |

| Caso | Código |
|---|---|
| Rama, commit o enlace con otro formato; repositorio con un host distinto de `GITHUB_HOST` | 400 `validation_failed` |
| Proyecto, tarea, repositorio o referencia inexistente, de otra organización, o de otro proyecto o tarea | 404 `not_found` |
| Cambiar algo de una tarea o un proyecto archivados | 409 `resource_archived` |
| Borrar un repositorio con referencias, también de tareas archivadas | 409 `repository_in_use` |
| `LIMITS.repositoriesPerProject` o `referencesPerTask` alcanzado | 409 `limit_reached` |
| Enlace a un PR de un repositorio que no está en el proyecto | 422 `repository_not_in_project` |

- **El enlace de un PR es entrada no confiable.** La API lo pasa por `parsePullRequestUrl`, se queda con el repositorio y el número y descarta el resto sin guardarlo ni registrarlo. `url` se construye al responder con `taskReferenceUrl`. Ni la API ni la web lo descargan ni lo previsualizan.
- Una referencia válida lo es en formato y repositorio. Nadie ha comprobado que exista.
- Añadir o quitar una referencia no cambia la columna, la versión ni `updatedAt` de la tarea.
- **Transacción** de las referencias: membresía, proyecto (`FOR SHARE`), tarea (`FOR NO KEY UPDATE`), repositorio (`FOR SHARE`), referencias y cursor. Las de repositorios: membresía, proyecto (`FOR NO KEY UPDATE`), repositorio (`FOR UPDATE` al borrar).

**Revisión humana.** No hay ruta nueva: la hace `POST /tasks/:taskId/move`, que solo admite sesiones de personas. En la misma transacción guarda quién y cuándo:

| Movimiento | `lastDecision.decision` |
|---|---|
| `InReview` → `Done` | `accepted` |
| `InReview` → `InProgress` | `changes_requested` |
| Cualquier otro | No cambia |

**La web:**

- En el detalle de la tarea, lista las referencias y permite añadirlas y quitarlas. Los enlaces muestran el host y se abren con `target="_blank" rel="noopener noreferrer"`.
- Con `reported: null`, el estado del PR es "desconocido", nunca "abierto". Si lo hay, se muestra con su fecha y como dicho por GitHub.
- En `InReview` ofrece "Aceptar" y "Pedir cambios", que usan `/move` al final de la primera columna del estado de destino. Muestra la última decisión con persona y fecha, también si la tarea se reabrió.
- Un PR integrado, un agente que termina o un run `SUCCEEDED` no aceptan la tarea.
- Recarga la revisión con `review.updated` y `task.moved` de esa tarea.

## Webhook de GitHub (DEV-018)

Opcional. Sin la variable `GITHUB_WEBHOOK_KEY` está desactivado y todo lo anterior funciona igual.

| Ruta | Acceso | Petición | Respuesta |
|---|---|---|---|
| `GET /organizations/:orgId/projects/:projectId/repositories/:repositoryId/webhook` | admin | — | 200 `RepositoryWebhookResponse`; `webhook: null` si está desactivado |
| `POST /webhooks/github/:repositoryId` | Firma | Entrega de GitHub, hasta `LIMITS.webhookBodyBytes` | 204 |

| Variable de la API | Valor |
|---|---|
| `GITHUB_HOST` | Host de los repositorios. Por defecto, `github.com` |
| `GITHUB_WEBHOOK_KEY` | Sin definir o vacía, desactivado. Con menos de 32 caracteres, la API no arranca |

**Secreto de cada repositorio:** `HMAC-SHA256(GITHUB_WEBHOOK_KEY, "crewboard:github-webhook:v1:" + repositoryId)` en hexadecimal, con el id en minúsculas. No se guarda ni se registra.

- Cada lectura del secreto queda en la auditoría como `repository.webhook_secret_read`, con quién y qué repositorio.
- **Quien deja de ser admin conserva los secretos que vio.** Para renovar el de un repositorio, quítalo del proyecto y vuelve a registrarlo: tiene otro id y, por tanto, otro secreto y otra dirección, que hay que cambiar en GitHub. Antes hay que quitar sus referencias de las tareas; si no, 409 `repository_in_use`. Cambiar `GITHUB_WEBHOOK_KEY` renueva los de toda la instancia.

El `POST` no usa cookies: queda fuera de la comprobación de `Origin` y de sesión. Se responde con el primer resultado:

| Paso | Respuesta |
|---|---|
| 1. Desactivado, o `:repositoryId` no es un UUID | 404 `not_found` |
| 2. Más de 300 por minuto e IP | 429 `rate_limited` |
| 3. Cuerpo demasiado grande o que no es `application/json` | 400 `validation_failed` |
| 4. `X-Hub-Signature-256` ausente, mal formada (`GithubSignatureSchema`) o que no coincide | 401 `unauthenticated` |
| 5. `X-GitHub-Event` distinto de `pull_request`, incluido `ping` | 204, sin interpretar el cuerpo |
| 6. No cumple `GithubPullRequestDeliverySchema`, o su `updatedAt` va más de 5 minutos por delante del reloj de la API: impediría aplicar las siguientes | 400 `validation_failed` |
| 7. Repositorio borrado, `fullName` que no es el suyo o PR sin referencias | 204, sin cambios |
| 8. Lo demás | 204 tras confirmar la transacción. Si falla, 503 o 500, y se puede reenviar desde GitHub |

- La firma se calcula sobre los **bytes recibidos**, antes de interpretarlos, y se compara con `timingSafeEqual`. No hace falta la base de datos.
- **Idempotencia y orden.** Se actualizan las referencias a ese PR en ese repositorio solo si `(updatedAt, estado)` es mayor que lo guardado, con `open` < `closed` < `merged`. Repetir una entrega o recibirla tarde no cambia nada ni emite evento. Un `updatedAt` nuevo con el mismo estado se guarda sin evento.
- **Transacción:** repositorio (`FOR SHARE`), referencias por `id` (`FOR NO KEY UPDATE`) y cursor. El actor del evento es `system`.
- Nunca mueve tareas, crea referencias, toca runs, llama a GitHub ni guarda el cuerpo. Tampoco lo registra: solo `X-GitHub-Delivery` (hasta 64 caracteres), repositorio y resultado.

**La web** muestra a un admin la dirección y el secreto, tras pulsar "Ver", y qué elegir en GitHub: tipo `application/json`, SSL activado y solo el evento *Pull requests*.

## Flujo de eventos (DEV-008)

| Ruta | Rol | Petición | Respuesta |
|---|---|---|---|
| `GET /organizations/:orgId/events` | viewer | query `EventStreamQuery` y cabecera `Last-Event-ID` | 200 `text/event-stream` |

| Caso | Respuesta |
|---|---|
| Más de 20 flujos abiertos a la vez por persona | 429 `rate_limited` |
| Sin `after` ni `Last-Event-ID` | Empieza en el presente. El servidor lee el cursor actual **antes de enviar las cabeceras** y lo envía en un primer bloque `id:`. Así, todo cambio posterior al aviso de apertura llega por el flujo |
| `after` mal formado y sin `Last-Event-ID` | 400 `validation_failed` |
| `Last-Event-ID` presente | Manda sobre `after`. Si está mal formado, `resync` |
| Cursor purgado o posterior al último | 200 con `resync` y cierre (ADR-004) |
| Sin sesión, sin membresía o demasiadas aperturas | 401, 404 o 429 |
| No se puede leer la base de datos u otro fallo al abrir | 503 `unavailable` o 500 `internal_error` |

Si se corta la red, `EventSource` reconecta solo. Ante **cualquier** respuesta que no sea 200, incluidos el 500, el 503 y los errores del proxy, se cierra para siempre (`readyState` `CLOSED`) y no dice el motivo. Entonces la web pregunta a `GET /me`:

| `GET /me` | La web |
|---|---|
| 5xx o sin respuesta | Mantiene los datos con el aviso y repite: 1 s, luego el doble hasta 30 s, con variación aleatoria |
| 401 | Lleva a la pantalla de entrada |
| 200, y `GET /organizations` ya no incluye esta | Sale de la organización |
| 200, y la incluye | Repite el orden de carga completo y abre un flujo nuevo. Si vuelve a cerrarse, sigue con la misma espera creciente, que solo se reinicia tras un minuto abierto |

**Orden de carga.** El cursor solo cubre lo que se lee **después** de obtenerlo:

- Con tablero: primero el tablero, luego las listas (miembros, proyectos) y el flujo con el cursor del tablero. Al revés, un cambio entre una lista y el tablero no llegaría nunca.
- Sin tablero, como en la página de miembros: primero el flujo sin `after` y, al abrirse, las listas.

Tras un `resync` se repite el orden completo.

## Eventos que emite cada cambio

En la misma transacción que el cambio (ADR-003):

| Cambio | Evento | `resourceId` |
|---|---|---|
| Entrar en la organización, cambiar de rol, salir | `member.changed` (`role: null` al salir) | Usuario |
| Crear un proyecto | `project.created` | Proyecto |
| Cambiar, archivar o tocar columnas | `project.updated` | Proyecto |
| Crear una tarea | `task.created` | Tarea |
| Editar, asignar, archivar o reasignar por una expulsión | `task.updated`, uno por tarea | Tarea |
| Mover | `task.moved` | Tarea |
| Comentar | `task.comment.created` | Comentario |
| Vincular o desvincular una sesión | `task.session.changed` | Tarea |
| Añadir o quitar una referencia, o cambiar el estado de su PR | `review.updated`, uno por referencia | Referencia |
| Un inventario cambia algo visible de una sesión | `agent.session.updated` | Sesión |
| Emparejar un host | `host.status.changed` (`offline`, `lastSeenAt: null`) | Host |
| Primer heartbeat, o el que lo devuelve de offline | `host.status.changed` (`online`) | Host |
| Un heartbeat cambia `mode` o `control`, o cambian las concesiones | `host.control.changed` | Host |
| Pedir, reclamar, vencer, anular o recibir el recibo de un comando | `command.state.changed` si cambia su estado, y `run.state.changed` si cambia el del run | Comando o run |
| Un inventario, `attach` o `close` cambian un run | `run.state.changed`, y `task.session.changed` por cada vínculo que se haga o deshaga | Run o tarea |
| Revocar un host, también con `unpair` | `host.status.changed` (`revoked`), y `command.state.changed` y `run.state.changed` por cada comando y run que cambie | Host, comando o run |
| Expulsar, salir o pasar a `viewer` | Además de los anteriores: `host.status.changed` (`revoked`) por cada host, `command.state.changed` por cada comando anulado y `run.state.changed` por cada run que cambie | Host, comando o run |

Crear, sustituir o revocar invitaciones no emite evento: solo interesa a los admin, que recargan la lista. Tampoco pedir un código de emparejamiento, rotar un token ni añadir o borrar repositorios.

## Auditoría (DEV-005 y DEV-009)

Con `outcome: "succeeded"`, en la misma transacción. `subject_id` es el recurso afectado. Sin correos ni tokens.

`organization.created`, `invitation.created`, `invitation.revoked`, `invitation.accepted`, `member.role_changed`, `member.removed`, `member.left`, `host.revoked`. También las invitaciones que se revocan al bajar un rol o expulsar.

DEV-009 añade `host.paired`, cuyo actor es quien pidió el código, y `host.token_rotated`, cuyo actor es el host. El actor de `host.revoked` es la persona, el host (`unpair`) o `system` (`revoke-all-hosts`).

DEV-013 añade `host.grants_changed`, sobre el host. DEV-014, `run.requested`, `run.message_requested`, `run.cancel_requested`, `run.attached` y `run.closed`, sobre el run. Sin textos. Los rechazos quedan en el comando, no en la auditoría.

El comando `create-organization` escribe `organization.created` e `invitation.created` con `actor_kind = 'system'` y sin `actor_id`. Con `--reissue`, `invitation.revoked` por cada pendiente e `invitation.created`; la organización no cambia.

Lo que no pertenece a una organización, como entrar o cambiar la contraseña, va al registro del servidor (ADR-002, punto 10).

## Aceptación

| Issue | Debe demostrar |
|---|---|
| DEV-005 | Lo indicado en ADR-002 y cada fila de sus tablas de errores |
| DEV-005 | Ninguna ruta crea organizaciones: `POST /organizations` da 404 con la sesión de un `owner` |
| DEV-006 | Cada fila de sus tablas de errores, con un viewer y con un usuario de otra organización en cada ruta |
| DEV-006 | `orgId` de A con `projectId`, `taskId`, `columnId`, `previousTaskId`, `nextTaskId`, `before` y `assigneeUserId` de B, por alguien que pertenece a ambas: ni lee ni cambia nada |
| DEV-006 | Borrar una columna con solo tareas archivadas las conserva, con el mismo estado y desarchivables |
| DEV-006 | Dos `PATCH` simultáneos con la misma versión: uno gana, otro recibe 409 y no se pierde ningún cambio |
| DEV-006 | 20 movimientos simultáneos en una columna: orden total coherente, sin tarjetas perdidas ni interbloqueos sin resolver |
| DEV-006 | Agotar el hueco entre dos tarjetas reparte la columna y conserva el orden y las versiones de las demás |
| DEV-006 | Un cambio confirmado entre las lecturas del tablero no aparece en él y sí en los eventos posteriores a su cursor |
| DEV-006 | Un tablero con `LIMITS.tasksPerBoard` tareas valida con `BoardSnapshotSchema` |
| DEV-008 | Cada fila de la tabla del flujo de eventos y los dos órdenes de carga |
| DEV-009 | Las pruebas de ADR-010 y cada fila de sus tablas de errores, con un viewer y con un usuario de otra organización en cada ruta |
| DEV-011 | Cada fila de sus tablas, con un viewer y con un usuario de otra organización en cada ruta, y `orgId` de A con `projectId`, `hostId`, `taskId` y `sessionId` de B por alguien que pertenece a ambas |
| DEV-011 | Dos `PUT` simultáneos, a la misma tarea o con la misma sesión: uno da 204 y el otro 409, con un solo evento. Un `PUT` a la vez que se revoca el host no deja un vínculo hecho después de revocarlo |
| DEV-011 | Un inventario nuevo conserva el vínculo. Al pasar el host a offline, `state` y `observedAt` no cambian y `host.status` sí |
| DEV-011 | Dos navegadores: uno vincula y el otro ve agente, máquina y estado en la tarjeta sin recargar; con el host offline, ambos ven "último conocido" |
| DEV-013 | Cada fila de sus tablas, con un viewer y con un usuario de otra organización en cada ruta, y `orgId` de A con `hostId` y `userId` de B por alguien que pertenece a ambas |
| DEV-013 | Un admin no concede, tampoco a sí mismo, y sí quita. Expulsar o pasar a `viewer` borra las concesiones, también a la vez que el dueño concede |
| DEV-013 | `allowedToMe` del dueño, de alguien con concesión, de un admin sin ella y de un viewer |
| DEV-014 | Cada fila de sus tablas, con un viewer, un admin sin concesión y un usuario de otra organización en cada ruta, y `orgId` de A con `taskId`, `runId`, `hostId` y `sessionId` de B por alguien que pertenece a ambas |
| DEV-014 | Dos `POST` simultáneos de la misma tarea: con la misma clave, un solo run y dos 202; con claves distintas, un 202 y un 409 |
| DEV-014 | Retirar la concesión a la vez que se reclama: si no había empezado queda `expired` y su `executing` posterior da 409; si `executing` ya se aceptó, sigue su curso |
| DEV-014 | Si falla el último paso de una petición, no quedan run, comando ni evento |
| DEV-017 | Cada fila de sus tablas, con un viewer y con un usuario de otra organización en cada ruta, y `orgId` de A con `projectId`, `taskId`, `repositoryId` y `referenceId` de B por alguien que pertenece a ambas. También un `repositoryId` de otro proyecto de A |
| DEV-017 | Un enlace con `?token=…` se acepta y el token no aparece en la base de datos, la respuesta, los eventos ni los logs. La API no abre ninguna conexión al añadirlo |
| DEV-017 | Aceptar y pedir cambios guardan persona y fecha; si falla el movimiento, no queda decisión. Ningún token de dispositivo puede mover la tarea |
| DEV-017 | Dos `POST` simultáneos de la misma referencia: una fila, un evento y dos 200 |
| DEV-018 | Cada fila de su tabla. Un byte cambiado en el cuerpo, o la firma válida de otro repositorio, da 401 |
| DEV-018 | La misma entrega dos veces, dos a la vez, y `merged` antes que `open`: mismo estado final y un solo evento por cambio real |
| DEV-018 | Con el mismo repositorio registrado en dos organizaciones, una entrega solo cambia la suya |
| DEV-018 | Un PR integrado no mueve la tarea ni cambia `lastDecision` |
| DEV-018 | Sin `GITHUB_WEBHOOK_KEY`: 404 en el webhook, `webhook: null` y DEV-017 completo |
| DEV-007 | Ante `version_conflict` o `stale_neighbors`, recarga el tablero y permite repetir; nunca reintenta sola |
