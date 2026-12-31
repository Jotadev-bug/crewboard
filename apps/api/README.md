# @crewboard/api

API HTTP de Crewboard (Fastify). Contrato: [rest.md](../../docs/protocol/rest.md). Cuentas, sesiones y permisos: [ADR-002](../../docs/adr/ADR-002-auth-sessions-memberships.md).

Hoy incluye cuentas, sesiones, lectura de organizaciones, miembros, roles, invitaciones, proyectos, columnas, tareas, comentarios, el flujo de eventos, los hosts con su emparejamiento, los runs con sus órdenes, los repositorios y referencias de Git y los comandos del operador.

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

| `pnpm --filter @crewboard/api operator …`                          | Qué hace                                                                                                                     |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `create-organization --name <n> --slug <s> --owner-email <correo>` | Crea una organización e imprime el enlace de su primer owner. Es la única forma                                              |
| `create-organization --reissue --slug <s> --owner-email <correo>`  | Otro enlace, solo si nadie ha entrado todavía. Los anteriores dejan de servir                                                |
| `reset-password --email <correo>`                                  | Anula la contraseña y las sesiones e imprime un enlace de un solo uso, de una hora                                           |
| `revoke-all-sessions`                                              | Con la API parada, al restaurar un backup: anula sesiones, enlaces, invitaciones y códigos de emparejamiento                 |
| `revoke-all-hosts`                                                 | Con la API parada, después del anterior: revoca todos los hosts y borra los códigos. Hay que volver a emparejar cada máquina |

Si el enlace de `reset-password` no sirve, o sospechas que alguien está usando la cuenta, para la API, repite el comando y vuelve a arrancarla. Con la API en marcha, una petición que ya estuviera en curso podría guardar otra contraseña y anular el enlace.

Restaurar una copia devuelve la vida a los hosts revocados desde entonces. Ejecuta `revoke-all-hosts` salvo que conste que no se revocó ninguno. Revocar un host no detiene los agentes de esa máquina. Restablecer o cambiar una contraseña no revoca los hosts de esa persona.

## Hosts y conectores

En `modules/hosts/`. Decisiones y límites en [ADR-010](../../docs/adr/ADR-010-device-pairing.md); rutas `/connector/*` en el [protocolo](../../docs/protocol/README.md#conector).

- Una ruta de conector usa `onRequest: device` y `bodyLimit: LIMITS.connectorBodyBytes`, y toma la organización y el host de `deviceOf`, nunca del cuerpo. No lee cookies.
- Toda escritura de un conector empieza por `lockDevice`, que bloquea el host y repite la comprobación del token.
- Un host solo se revoca con `revokeHostsAndCommands`.
- Offline se calcula al leer, con `isOnline` y `DEVICE_OFFLINE_AFTER_SECONDS` (45 por defecto, de 30 a 3600). No emite evento.
- `inventory.ts` guarda la foto completa de un adaptador y emite un evento por cada sesión en la que cambia algo visible. Después, `followSessions` pone al día los runs de esas sesiones. Una sesión ausente o desconocida no cambia su run.
- En `modules/sessions/` están la lista de sesiones y su vínculo con una tarea ([ADR-011](../../docs/adr/ADR-011-session-task-link.md)). Vincula solo el dueño del host; desvincula cualquier `member`.
- `hosts.control` es la copia de la política local que envía el latido: solo sirve para mostrarla y para rechazar pronto. Quien decide es el conector.
- `grants.ts` guarda qué puede pedir cada persona en un host ajeno, por repositorio ([ADR-006](../../docs/adr/ADR-006-remote-control-policy.md)). Las cambia solo el dueño del host; ser `admin` no da ninguna.

## Runs y órdenes

En `modules/runs/`. Decisiones en [ADR-008](../../docs/adr/ADR-008-durable-commands.md); casos de cada ruta en [rest.md](../../docs/protocol/rest.md#runs-dev-014) y de los recibos en el [protocolo](../../docs/protocol/README.md#comandos).

- `runs.ts` es lo que piden las personas; `queue.ts`, el reclamo y los recibos del conector; `following.ts`, la búsqueda de la sesión de un run; `expiry.ts`, el vencimiento.
- Quien cambie órdenes de un host lo bloquea antes. La excepción es quitar a quien las pidió: por eso, tras bloquear una orden se vuelve a mirar su estado.
- Una orden en `executing` no vuelve nunca a la cola: acaba con su recibo o en `unknown`, y su run en `UNKNOWN` hasta que haya evidencia o decida una persona.
- Las órdenes sin empezar se anulan con `expireNotStarted`, que también termina el run que iban a lanzar.
- `commands/next` espera hasta 20 s sin retener conexión. La despierta el mismo aviso que a los flujos de eventos. El proxy no debe cortar antes.
- `server.ts` vence órdenes y leases al arrancar y cada 10 s. `buildApp` no lo hace: una prueba llama a `expireCommands`.

## Repositorios, referencias y revisión

En `modules/reviews/`. Decisiones en [ADR-012](../../docs/adr/ADR-012-git-references-github-webhook.md); casos de cada ruta en [rest.md](../../docs/protocol/rest.md#repositorios-referencias-y-revisión-dev-017).

- `repositories.ts` guarda los repositorios permitidos de un proyecto, solo de `GITHUB_HOST` (`github.com` por defecto).
- `references.ts` guarda ramas, commits y PR de una tarea. Del enlace de un PR solo quedan repositorio y número; el que se muestra se construye al responder. No lo guardes ni lo registres.
- La decisión de una persona la guarda `move`, en `modules/tasks/tasks.ts`. No hay otra forma de escribirla.
- `webhook.ts` recibe el estado de los PR. Solo existe con `GITHUB_WEBHOOK_KEY`, de la que sale el secreto de cada repositorio. Su ruta está en un ámbito propio de Fastify, donde el cuerpo son los bytes recibidos: la firma se comprueba antes de interpretarlos.
- La firma identifica al repositorio y, con él, a su organización. El registro solo lleva el id de entrega, el repositorio y el resultado (`github.delivery`).

## Añadir una ruta

- Las comprobaciones van en `onRequest`, en el orden de rest.md: `[session, mutation, member('admin')]`, o `[session, reading, member('viewer')]` si solo lee. Se ejecutan antes de leer el cuerpo. El control de `Origin` ya se aplica a todas.
- El cuerpo pasa por `parseBody`, la query por `parseQuery` y la respuesta por `send`, con esquemas de `protocol`. Los identificadores de la ruta, por `paramOf`. Los del cuerpo se pasan a minúsculas, como los devuelve PostgreSQL.
- Toda escritura usa `inTransaction` y vuelve a comprobar dentro la membresía y el rol de quien actúa, con `lockActor` (o `lockMemberships` si cambia membresías). El orden de bloqueo está en `modules/organizations/locks.ts`.
- Un proyecto se bloquea con `lockProject`: `share` para trabajar con sus tareas; `no key update` para cambiarlo, tocar sus columnas o añadir tareas al tablero. Varias tareas se bloquean de una vez y por `id`.
- `inTransaction` repite tras un interbloqueo sin decirlo. Una prueba de concurrencia debe contarlos con `countDeadlocks` (`test/integration/board.ts`).
- `recordEvents` va al final de la transacción: bloquea el cursor de la organización.
- Una lectura que ocupe una conexión mucho más tiempo que las demás, como el tablero, las sesiones o los runs, pasa por `slowReading`: 6 a la vez por persona entre todas. Para un tope propio, `atOnce`.
- Un error que el cliente deba conocer es un `ApiError`. Los demás salen como 500 o 503 y se registran con `serializeError`. Nunca registres `error.message`: Drizzle incluye en él los parámetros.
- `http.test.ts` recorre todas las rutas. Una sin sesión hay que añadirla a su lista `PUBLIC`.

## Flujo de eventos

`GET /organizations/:orgId/events`, en `modules/events/`. Contrato en rest.md; tiempos de corte en ADR-002, punto 9.

- `recordEvents` avisa con `NOTIFY crewboard_events`, que PostgreSQL envía al confirmar. El aviso solo lleva la organización: los eventos se leen siempre de la tabla.
- Una consulta cada 1,5 s comprueba el permiso de **todos** los flujos y, de paso, encuentra los eventos cuyo aviso se perdió. Leer los nuevos es una consulta por organización y cursor, no por cliente, y vuelve a comprobar el permiso.
- Usa sus propias conexiones: hasta 3, más la que escucha. Cada proceso de la API abre, por tanto, hasta 14 con las 10 del resto. A través de un pooler en modo transacción no se reciben avisos; los eventos llegan igual, en unos 1,5 s.
- Por persona: 30 aperturas por minuto y 20 flujos a la vez. Pasados, 429.
- A quien no lee a tiempo se le deja de escribir; si sigue así entre 15 y 30 s, se corta y al reconectar recupera lo que falta.
- Los eventos con más de `EVENT_RETENTION_DAYS` días (30 por defecto, de 1 a 3650) se borran al arrancar y cada 10 minutos, siempre desde el más antiguo y avanzando `min_cursor` (`purge.ts`). También los que pasen del último millón de cada organización, para que un host no llene el disco. Un cursor anterior recibe `resync`.
- El proxy no debe almacenar la respuesta ni cortarla antes de 60 s. La API ya envía `X-Accel-Buffering: no` y `no-transform`.
- Un tipo de evento nuevo se añade primero a `DomainEventSchema`. Uno guardado que no lo cumpla se registra como `events.invalid` y el cliente recibe `resync`.

## Pendiente en proyectos y tareas

- Archivar un **proyecto** con runs activos se permite, a diferencia de archivar una tarea. Sus runs siguen y se pueden cerrar; no admite otros nuevos.
- **DEV-019.** Borrar una columna no deja auditoría, solo su evento `project.updated`.

Lo que se pierde al expulsar a alguien o pasarlo a `viewer`, como sus concesiones en hosts ajenos, se quita en `revokeHostsAndCommands`, en `modules/hosts/revocation.ts`. El código de emparejamiento se borra aparte, antes que la membresía y las tareas, por el orden de bloqueo.

## Pruebas

`pnpm --filter @crewboard/api test` no necesita base de datos. `test:integration` usa `DATABASE_URL`, crea bases `crewboard_test_*` y las borra al terminar; sin la variable se omite, y con `REQUIRE_DATABASE_TESTS=1` omitirlas es un fallo.

Al actualizar `better-auth` hay que repetirlas: parte del diseño depende de su comportamiento interno.
