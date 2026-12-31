# @crewboard/database

Esquema PostgreSQL, migraciones y acceso tipado con Drizzle. Requiere **PostgreSQL 18 o posterior** (`uuidv7()`). Diseño: PROJECT.md §6, [ADR-003](../../docs/adr/ADR-003-postgresql-source-of-truth-event-log.md) y [protocolo v1](../../docs/protocol/README.md).

## Comandos

Desde la raíz:

| Comando                                                         | Qué hace                                                                           |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `pnpm db:migrate`                                               | Aplica las migraciones pendientes en `DATABASE_URL` (variable de entorno o `.env`) |
| `pnpm test:integration`                                         | Pruebas contra PostgreSQL real. También forman parte de `pnpm test`                |
| `pnpm --filter @crewboard/database db:generate --name <cambio>` | Genera una migración a partir de `src/schema.ts`                                   |

Las pruebas crean bases `crewboard_test_*` en el servidor de `DATABASE_URL` y las borran al terminar; la base indicada en la URL no se modifica. El rol necesita `CREATEDB`. Esta variable se lee del entorno, no de `.env`.

Si `db:migrate` falla, imprime solo el código de error (de Node o [SQLSTATE](https://www.postgresql.org/docs/18/errcodes-appendix.html)): el mensaje puede repetir parte de la contraseña si la URL está mal escrita. El detalle está en el log de PostgreSQL.

Sin `DATABASE_URL` las pruebas se omiten con un aviso. Con `REQUIRE_DATABASE_TESTS=1`, como en la CI, cualquier prueba omitida es un fallo.

## Cambiar el esquema

1. Edita `src/schema.ts`.
2. Ejecuta `db:generate`: crea el SQL, su snapshot en `migrations/meta` y la entrada en `_journal.json`. Después ejecuta `pnpm format` y revisa el SQL. `drizzle-kit` no sabe rellenar filas existentes: si añades una columna `NOT NULL` sin valor por defecto, escribe a mano ese paso, como en `0002_auth_schema.sql`.
3. Añade a `test/integration/constraints.test.ts` un caso que viole cada restricción nueva. Si falta, la suite falla. Otra prueba falla si un CHECK o la condición de un índice parcial de `schema.ts` no coincide con el último snapshot, también cuando el cambio viene de `protocol`.
4. Una migración fusionada no se edita: se añade otra.

Las migraciones pendientes se aplican en una sola transacción, así que no admiten `CREATE INDEX CONCURRENTLY`. Drizzle omite sin avisar una migración con fecha anterior a la última aplicada: no generes dos en ramas paralelas.

`drizzle-kit` se descarga al usarlo y no está en el lockfile, porque depende de versiones de `esbuild` con script de instalación, que `strictDepBuilds` rechaza. `db:generate` permite ese script, y solo ese, con `--allow-build=esbuild` (autorizado por el usuario el 2026-12-28). Vale para esa descarga y no cambia la política del repositorio. pnpm permite además los scripts de los paquetes que se piden con `--package`; `drizzle-kit` 0.31.11 y `drizzle-orm` 0.45.4 no tienen. Compruébalo al cambiar de versión.

## Decisiones

- **Organización.** Toda tabla lleva `org_id NOT NULL` salvo `organizations`, `users` y las tres `auth_*`, que describen a una persona, y las FK entre tablas de negocio lo incluyen. De las globales, una tabla de negocio solo puede referenciar `organizations` y `users`, nunca las `auth_*`; lo comprueba una prueba. No se repite una FK que otra ya implica: una tarea llega a su proyecto por su columna.
- **Referencias a `users`.** Es una tabla global. Solo el responsable de una tarea debe ser miembro actual, y para quitar a un miembro hay que reasignar antes sus tareas. La base de datos **no** comprueba que el dueño de un host, el autor de un comentario o quien pide un run sean miembros: lo hace la API.
- **Tablas de Better Auth.** `users`, `auth_sessions`, `auth_accounts` y `auth_verifications` ([ADR-002](../../docs/adr/ADR-002-auth-sessions-memberships.md)). La biblioteca busca cada columna por el nombre de su propiedad en `schema.ts` y falla si falta alguna, también las que no se usan. Busca a las personas con `email = <minúsculas>`, sin `lower()`: por eso `users.email` es único tal cual y un CHECK exige que esté en minúsculas. La API debe normalizarlo antes de guardar, como hace `EmailSchema`. Otro CHECK impide guardar tokens de OAuth.
- **Invitaciones.** Como máximo una pendiente por organización y correo. Una caducada sigue ocupando el sitio hasta que se revoca, porque un índice no puede usar `now()`. `invited_by` nulo significa que la creó el operador; en `events` y `audit_entries`, el operador es `actor_kind = 'system'` con `actor_id` nulo.
- **Versión del proyecto.** `projects.version` cubre el proyecto y sus columnas.
- **Estado de tarea.** Es el `kind` de su columna. No hay una segunda copia que pueda contradecirlo.
- **Run activo.** Como máximo uno por tarea en `QUEUED`, `DISPATCHED`, `STARTING`, `RUNNING`, `WAITING_INPUT` o `UNKNOWN`. `UNKNOWN` bloquea porque el agente puede seguir en marcha.
- **Adaptadores.** `host_adapters` guarda lo último que informó cada adaptador de un host. Una sesión exige que su adaptador exista ahí, para saber siempre si es simulada: el servidor debe procesar un heartbeat antes que el primer inventario.
- **Sesión de una tarea.** `agent_sessions.task_id` une como máximo una sesión con una tarea ([ADR-011](../../docs/adr/ADR-011-session-task-link.md)). No es un run ni da control. La base de datos **no** comprueba quién vincula ni si la sesión está listada, el host revocado o la tarea archivada: lo hace la API.
- **Un lanzamiento por run.** Un run admite un solo comando `launch_agent`, en cualquier estado. Volver a intentarlo es un run nuevo, así que un lanzamiento incierto no se repite.
- **Quién pide un comando.** `commands.requested_by` es obligatorio y puede no ser quien pidió el run.
- **Textos con formato limitado.** Los CHECK cierran el paso a rutas y a las formas habituales de credencial, pero no sustituyen la validación de la API:
  - `repositories.canonical_remote`: `host/owner/repo`, con el host en minúsculas y con punto, sin `.git`. No admite puerto ni subgrupos de GitLab. No garantiza una sola grafía (`Example/Repo` y `example/repo`, o `.GIT`): la API normaliza según el proveedor antes de guardar. El host puede ser cualquiera: la API debe limitar el dominio antes de hacerle peticiones.
  - `review_refs.value`: el SHA completo, el número del PR o el nombre de la rama, según `kind`. Nunca un enlace: lo construye la API al responder ([ADR-012](../../docs/adr/ADR-012-git-references-github-webhook.md)). De una rama, el CHECK solo limita la longitud; la regla completa está en `ReferenceBranchSchema`.
  - `host_repo_bindings.external_repo_ref`: igual que `LocalRefSchema`.
  - `organizations.slug`: igual que `SlugSchema`.
  - `agent_sessions.metadata`: solo `kind`, `agentType`, `lastTurnOutcome`, `repositoryRef`, `workspaceRef` y `branch`, con los valores de `RuntimeSessionSchema`. Un campo nuevo allí exige una migración aquí.
  - Las pruebas de integración comparan todas estas reglas con sus esquemas de `protocol` (`CanonicalRemoteSchema`, `SlugSchema`…), salvo la de `review_refs.value`. Cambiar una regla en un solo lado las hace fallar.
- **Tokens.** Las columnas `token_hash` guardan el SHA-256 en hexadecimal y minúsculas. Basta un hash rápido porque el token debe ser aleatorio, de 256 bits. El CHECK no distingue un hash de un token que también sea de 64 caracteres hexadecimales: genera los tokens en otro formato, como base64url o con prefijo.
- **Códigos de emparejamiento.** Como máximo uno por membresía en `pairing_codes`: pedir otro sustituye la fila y canjearlo la borra ([ADR-010](../../docs/adr/ADR-010-device-pairing.md)). `code_hash` sigue la regla de `token_hash`, es decir, solo el SHA-256. Es único en toda la base porque se busca antes de conocer la organización. La caducidad la comprueba la API.
- **Modo y política del host.** `hosts.mode` y `hosts.control` son lo último que informó el conector ([ADR-006](../../docs/adr/ADR-006-remote-control-policy.md)). La API los usa para responder pronto; quien decide es el conector. `mode` es nulo hasta el primer heartbeat.
- **Concesiones.** `host_control_grants` guarda qué acciones deja pedir el dueño de un host a otra persona en cada repositorio. Quitarlas borra la fila. La base de datos **no** comprueba que las dé el dueño ni que la persona no sea `viewer`: lo hace la API.
- **Adaptador y sesión de un run.** `runs.adapter_type` exige que el adaptador conste en `host_adapters`, para saber siempre si el run es simulado. Una sesión tiene como máximo un run sin terminar.
- **Referencias y revisión.** `review_refs.pr_state` es lo último que dijo un webhook firmado; nulo significa desconocido. `tasks.review_decision` guarda solo la última decisión de una persona. La base de datos **no** comprueba que el repositorio sea del proyecto de la tarea: lo hace la API. `review_refs.run_id` y `repositories.default_branch` no se usan.
- **Transiciones y versión.** La base de datos limita los valores, no el paso de uno a otro. Las transiciones y el `WHERE version = …` corresponden a la API.
- **Borrado.** Ninguna FK borra en cascada: borrar algo con historial falla.

Roles, prioridades y estados vienen de `packages/protocol`. El tipo de actor (`user`, `host`, `system`) se eligió aquí, porque PROJECT.md no lo define.

## Pendiente de otros issues

| Qué                                                              | Dónde   |
| ---------------------------------------------------------------- | ------- |
| Crear la fila de `org_event_cursors` junto con cada organización | DEV-005 |
| Valores de `outcome`                                             | DEV-019 |
| Roles SQL separados para migrar y para la aplicación             | DEV-020 |

### Reglas de acceso que debe aplicar la API

La base de datos no las impone.

- **Expulsar a un miembro (DEV-005, DEV-009).** En una sola transacción: borrar la membresía, revocar sus hosts y credenciales, borrar su código de emparejamiento y sus concesiones, tanto las suyas como las de sus hosts, y anular los comandos en cola, tanto los de sus hosts como los que él pidió en hosts ajenos (`commands.requested_by`). El código se borra antes que la membresía; si queda, `pairing_codes_member_fkey` impide borrarla, y lo mismo hace `host_control_grants_member_fkey` con las concesiones. De lo demás, la base de datos no avisa.
- **Emparejar (DEV-009).** Canjea el código con un `DELETE … RETURNING` que exija `expires_at > now()`, en la transacción que crea el host. Bloquea en ella la fila de membresía (`SELECT … FOR SHARE`). Si no, una expulsión simultánea no vería el host nuevo.
- **Autenticar un dispositivo (DEV-009).** En cada llamada, comprobar `hosts.revoked_at`, `host_credentials.revoked_at` y `host_credentials.expires_at`. Revocar el host no modifica sus credenciales.
- **Quitar un permiso (DEV-013).** Quien retire una concesión, expulse a una persona o la pase a `viewer` anula en la misma transacción las órdenes suyas que no han empezado. Por eso, al reclamar no se vuelve a mirar el permiso.
- **Roles (DEV-005).** Proteger al último owner e impedir que un admin invite a alguien como owner.
