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
2. Ejecuta `db:generate`, luego `pnpm format`, y revisa el SQL.
3. Añade a `test/integration/constraints.test.ts` un caso que viole cada restricción nueva. Si falta, la suite falla.
4. Una migración fusionada no se edita: se añade otra.

Las migraciones pendientes se aplican en una sola transacción, así que no admiten `CREATE INDEX CONCURRENTLY`. Drizzle omite sin avisar una migración con fecha anterior a la última aplicada: no generes dos en ramas paralelas.

`drizzle-kit` se descarga al usarlo y no está en el lockfile: depende de versiones de `esbuild` con script de instalación, que `strictDepBuilds` rechaza. Con pnpm 10.26 esa regla también detiene `db:generate` (`ERR_PNPM_IGNORED_BUILDS`). La migración 0001 se escribió sin `drizzle-kit`, con su snapshot. Falta decidir cómo ejecutarlo.

## Decisiones

- **Organización.** Toda tabla lleva `org_id NOT NULL` salvo `users` y `organizations`, y las FK entre tablas de negocio lo incluyen. No se repite una FK que otra ya implica: una tarea llega a su proyecto por su columna.
- **Referencias a `users`.** Es una tabla global. Solo el responsable de una tarea debe ser miembro actual, y para quitar a un miembro hay que reasignar antes sus tareas. La base de datos **no** comprueba que el dueño de un host, el autor de un comentario o quien pide un run sean miembros: lo hace la API.
- **Estado de tarea.** Es el `kind` de su columna. No hay una segunda copia que pueda contradecirlo.
- **Run activo.** Como máximo uno por tarea en `QUEUED`, `DISPATCHED`, `STARTING`, `RUNNING`, `WAITING_INPUT` o `UNKNOWN`. `UNKNOWN` bloquea porque el agente puede seguir en marcha.
- **Adaptadores.** `host_adapters` guarda lo último que informó cada adaptador de un host. Una sesión exige que su adaptador exista ahí, para saber siempre si es simulada: el servidor debe procesar un heartbeat antes que el primer inventario.
- **Un lanzamiento por run.** Un run admite un solo comando `launch_agent`, en cualquier estado. Volver a intentarlo es un run nuevo, así que un lanzamiento incierto no se repite.
- **Quién pide un comando.** `commands.requested_by` es obligatorio y puede no ser quien pidió el run.
- **Textos que no pueden llevar rutas ni credenciales.** Son CHECK, aunque la API valide antes:
  - `repositories.canonical_remote`: `host/owner/repo`, con el host en minúsculas y con punto, sin `.git`. No admite puerto ni subgrupos de GitLab.
  - `review_refs.url`: solo `https://`, sin usuario ni contraseña. Que el dominio sea el configurado lo comprueba la API (DEV-017).
  - `host_repo_bindings.external_repo_ref`: igual que `LocalRefSchema`.
  - `agent_sessions.metadata`: solo `kind`, `agentType`, `lastTurnOutcome`, `repositoryRef`, `workspaceRef` y `branch`, con los valores de `RuntimeSessionSchema`. Una prueba compara estos dos últimos casos con `protocol`: un campo nuevo allí exige una migración aquí.
- **Tokens.** Las columnas `token_hash` guardan el SHA-256 en hexadecimal y minúsculas. Basta un hash rápido porque el token debe ser aleatorio, de 256 bits. El CHECK no distingue un hash de un token que también sea de 64 caracteres hexadecimales: genera los tokens en otro formato, como base64url o con prefijo.
- **Transiciones y versión.** La base de datos limita los valores, no el paso de uno a otro. Las transiciones y el `WHERE version = …` corresponden a la API.
- **Borrado.** Ninguna FK borra en cascada: borrar algo con historial falla.

Valores elegidos aquí porque PROJECT.md no los define: prioridad (`low`, `medium`, `high`, `urgent`) y tipo de actor (`user`, `host`, `system`).

## Pendiente de otros issues

| Qué                                                                                                                                                                             | Dónde            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Credenciales, sesiones y `slug` de organización. `users` es mínima hasta el ADR-002                                                                                             | DEV-005          |
| Crear la fila de `org_event_cursors` junto con cada organización                                                                                                                | DEV-005          |
| Expulsar a un miembro debe revocar, en la misma transacción, sus hosts, credenciales, códigos de emparejamiento y comandos en cola. Hoy borrar la membresía no toca nada de eso | DEV-005, DEV-009 |
| Códigos de emparejamiento                                                                                                                                                       | DEV-009          |
| `host_control_grants`                                                                                                                                                           | DEV-013          |
| Valores de `review_state` y `outcome`                                                                                                                                           | DEV-017, DEV-019 |
| Roles SQL separados para migrar y para la aplicación                                                                                                                            | DEV-020          |
