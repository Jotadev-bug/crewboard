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
2. Crea la migración: el SQL, su snapshot en `migrations/meta` y la entrada en `_journal.json`. Es lo que genera `db:generate`, pero **hoy falla** con `ERR_PNPM_IGNORED_BUILDS` (ver abajo). Mientras no se decida cómo ejecutarlo, escribe los tres a mano. Después ejecuta `pnpm format` y revisa el SQL.
3. Añade a `test/integration/constraints.test.ts` un caso que viole cada restricción nueva. Si falta, la suite falla. Otra prueba falla si un CHECK o la condición de un índice parcial de `schema.ts` no coincide con el último snapshot, también cuando el cambio viene de `protocol`.
4. Una migración fusionada no se edita: se añade otra.

Las migraciones pendientes se aplican en una sola transacción, así que no admiten `CREATE INDEX CONCURRENTLY`. Drizzle omite sin avisar una migración con fecha anterior a la última aplicada: no generes dos en ramas paralelas.

`drizzle-kit` se descarga al usarlo y no está en el lockfile: depende de versiones de `esbuild` con script de instalación, que `strictDepBuilds` rechaza. Con pnpm 10.26 esa regla también detiene `db:generate`. La migración 0001 se escribió sin `drizzle-kit`; cuando vuelva a funcionar, comprueba que no propone cambios sobre su snapshot.

## Decisiones

- **Organización.** Toda tabla lleva `org_id NOT NULL` salvo `users` y `organizations`, y las FK entre tablas de negocio lo incluyen. No se repite una FK que otra ya implica: una tarea llega a su proyecto por su columna.
- **Referencias a `users`.** Es una tabla global. Solo el responsable de una tarea debe ser miembro actual, y para quitar a un miembro hay que reasignar antes sus tareas. La base de datos **no** comprueba que el dueño de un host, el autor de un comentario o quien pide un run sean miembros: lo hace la API.
- **Estado de tarea.** Es el `kind` de su columna. No hay una segunda copia que pueda contradecirlo.
- **Run activo.** Como máximo uno por tarea en `QUEUED`, `DISPATCHED`, `STARTING`, `RUNNING`, `WAITING_INPUT` o `UNKNOWN`. `UNKNOWN` bloquea porque el agente puede seguir en marcha.
- **Adaptadores.** `host_adapters` guarda lo último que informó cada adaptador de un host. Una sesión exige que su adaptador exista ahí, para saber siempre si es simulada: el servidor debe procesar un heartbeat antes que el primer inventario.
- **Un lanzamiento por run.** Un run admite un solo comando `launch_agent`, en cualquier estado. Volver a intentarlo es un run nuevo, así que un lanzamiento incierto no se repite.
- **Quién pide un comando.** `commands.requested_by` es obligatorio y puede no ser quien pidió el run.
- **Textos con formato limitado.** Los CHECK cierran el paso a rutas y a las formas habituales de credencial, pero no sustituyen la validación de la API:
  - `repositories.canonical_remote`: `host/owner/repo`, con el host en minúsculas y con punto, sin `.git`. No admite puerto ni subgrupos de GitLab. No garantiza una sola grafía (`Example/Repo` y `example/repo`, o `.GIT`): la API normaliza según el proveedor antes de guardar. El host puede ser cualquiera: la API debe limitar el dominio antes de hacerle peticiones.
  - `review_refs.url`: solo `https://`, sin usuario ni contraseña delante del host. La query y el fragmento sí podrían llevar un token: DEV-017 construye la URL desde proveedor, repositorio y número, o descarta ambos. También comprueba que el dominio sea el configurado.
  - `host_repo_bindings.external_repo_ref`: igual que `LocalRefSchema`.
  - `agent_sessions.metadata`: solo `kind`, `agentType`, `lastTurnOutcome`, `repositoryRef`, `workspaceRef` y `branch`, con los valores de `RuntimeSessionSchema`. Una prueba compara estos dos últimos casos con `protocol`: un campo nuevo allí exige una migración aquí.
- **Tokens.** Las columnas `token_hash` guardan el SHA-256 en hexadecimal y minúsculas. Basta un hash rápido porque el token debe ser aleatorio, de 256 bits. El CHECK no distingue un hash de un token que también sea de 64 caracteres hexadecimales: genera los tokens en otro formato, como base64url o con prefijo.
- **Transiciones y versión.** La base de datos limita los valores, no el paso de uno a otro. Las transiciones y el `WHERE version = …` corresponden a la API.
- **Borrado.** Ninguna FK borra en cascada: borrar algo con historial falla.

Valores elegidos aquí porque PROJECT.md no los define: prioridad (`low`, `medium`, `high`, `urgent`) y tipo de actor (`user`, `host`, `system`).

## Pendiente de otros issues

| Qué                                                                                 | Dónde            |
| ----------------------------------------------------------------------------------- | ---------------- |
| Credenciales, sesiones y `slug` de organización. `users` es mínima hasta el ADR-002 | DEV-005          |
| Crear la fila de `org_event_cursors` junto con cada organización                    | DEV-005          |
| Códigos de emparejamiento                                                           | DEV-009          |
| `host_control_grants`                                                               | DEV-013          |
| Valores de `review_state` y `outcome`                                               | DEV-017, DEV-019 |
| Roles SQL separados para migrar y para la aplicación                                | DEV-020          |

### Reglas de acceso que debe aplicar la API

La base de datos no las impone.

- **Expulsar a un miembro (DEV-005, DEV-009).** En una sola transacción: borrar la membresía, revocar sus hosts y credenciales, anular sus códigos de emparejamiento y anular los comandos en cola, tanto los de sus hosts como los que él pidió en hosts ajenos (`commands.requested_by`). Hoy borrar la membresía no toca nada de eso.
- **Emparejar (DEV-009).** Bloquea la fila de membresía (`SELECT … FOR SHARE`) en la transacción que crea el host. Si no, una expulsión simultánea no vería el host nuevo.
- **Autenticar un dispositivo (DEV-009).** En cada llamada, comprobar `hosts.revoked_at`, `host_credentials.revoked_at` y `host_credentials.expires_at`. Revocar el host no modifica sus credenciales.
- **Reclamar un comando (DEV-014).** Cuando el host lo reclama, la API vuelve a comprobar que quien lo pidió sigue siendo miembro y conserva el permiso.
- **Roles (DEV-005).** Proteger al último owner e impedir que un admin invite a alguien como owner.
