# @crewboard/api

API HTTP de Crewboard (Fastify). Contrato: [rest.md](../../docs/protocol/rest.md). Cuentas, sesiones y permisos: [ADR-002](../../docs/adr/ADR-002-auth-sessions-memberships.md).

Hoy incluye cuentas, sesiones, lectura de organizaciones, miembros, roles, invitaciones, proyectos, columnas, tareas, comentarios y los comandos del operador. Los cambios ya escriben sus eventos; el flujo que los entrega llega con DEV-008.

## Arrancar

Desde la raíz, con las variables de [`.env.example`](../../.env.example) en `.env`. El `AUTH_SECRET` de ejemplo no se acepta: genera uno.

```sh
pnpm db:migrate
pnpm turbo run build --filter=@crewboard/api
pnpm --filter @crewboard/api start
```

La API no arranca con una configuración insegura, sea cual sea `NODE_ENV`, y dice qué variable falla sin repetir su valor.

## Comandos del operador

No tienen ruta HTTP. Usan la misma configuración que la API y necesitan el build. El enlace sale por la salida estándar y no se vuelve a mostrar; todo lo demás, por la de error.

| `pnpm --filter @crewboard/api operator …`                          | Qué hace                                                                           |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `create-organization --name <n> --slug <s> --owner-email <correo>` | Crea una organización e imprime el enlace de su primer owner. Es la única forma    |
| `create-organization --reissue --slug <s> --owner-email <correo>`  | Otro enlace, solo si nadie ha entrado todavía. Los anteriores dejan de servir      |
| `reset-password --email <correo>`                                  | Anula la contraseña y las sesiones e imprime un enlace de un solo uso, de una hora |
| `revoke-all-sessions`                                              | Con la API parada, al restaurar un backup: anula sesiones, enlaces e invitaciones  |

Si el enlace de `reset-password` no sirve, o sospechas que alguien está usando la cuenta, para la API, repite el comando y vuelve a arrancarla. Con la API en marcha, una petición que ya estuviera en curso podría guardar otra contraseña y anular el enlace.

## Añadir una ruta

- Las comprobaciones van en `onRequest`, en el orden de rest.md: `[session, mutation, member('admin')]`, o `[session, reading, member('viewer')]` si solo lee. Se ejecutan antes de leer el cuerpo. El control de `Origin` ya se aplica a todas.
- El cuerpo pasa por `parseBody`, la query por `parseQuery` y la respuesta por `send`, con esquemas de `protocol`. Los identificadores de la ruta, por `paramOf`. Los del cuerpo se pasan a minúsculas, como los devuelve PostgreSQL.
- Toda escritura usa `inTransaction` y vuelve a comprobar dentro la membresía y el rol de quien actúa, con `lockActor` (o `lockMemberships` si cambia membresías). El orden de bloqueo está en `modules/organizations/locks.ts`.
- Un proyecto se bloquea con `lockProject`: `share` para trabajar con sus tareas; `no key update` para cambiarlo, tocar sus columnas o añadir tareas al tablero. Varias tareas se bloquean de una vez y por `id`.
- `inTransaction` repite tras un interbloqueo sin decirlo. Una prueba de concurrencia debe contarlos con `countDeadlocks` (`test/integration/board.ts`).
- `recordEvents` va al final de la transacción: bloquea el cursor de la organización.
- Una lectura que ocupe una conexión mucho más tiempo que las demás, como el tablero, se limita también con `atOnce`.
- Un error que el cliente deba conocer es un `ApiError`. Los demás salen como 500 o 503 y se registran con `serializeError`. Nunca registres `error.message`: Drizzle incluye en él los parámetros.
- `http.test.ts` recorre todas las rutas. Una sin sesión hay que añadirla a su lista `PUBLIC`.

## Pendiente en proyectos y tareas

- **DEV-014.** Quien cree un run debe bloquear antes su tarea: si no, alguien podría archivarla a la vez. Archivar un **proyecto** con runs activos hoy se permite, a diferencia de archivar una tarea: hay que decidirlo ahí.
- **DEV-019.** Borrar una columna no deja auditoría, solo su evento `project.updated`.

Lo que se pierda al expulsar a alguien o pasarlo a `viewer` (códigos de emparejamiento, concesiones) se añade a `revokeHostsAndCommands`, en `modules/organizations/members.ts`.

## Pruebas

`pnpm --filter @crewboard/api test` no necesita base de datos. `test:integration` usa `DATABASE_URL`, crea bases `crewboard_test_*` y las borra al terminar; sin la variable se omite, y con `REQUIRE_DATABASE_TESTS=1` omitirlas es un fallo.

Al actualizar `better-auth` hay que repetirlas: parte del diseño depende de su comportamiento interno.
