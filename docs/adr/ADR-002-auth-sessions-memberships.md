# ADR-002: Autenticación, sesiones y membresías

- **Estado:** aceptado (decisión del usuario, 2026-12-28)
- **Fecha:** 2026-12-28
- **Referencias:** PROJECT.md §6.1, §8.3, §9.1, §11.1, §13, §14.2; ADR-003, ADR-004, ADR-007, ADR-009; [rutas y permisos](../protocol/rest.md)

## Contexto

DEV-005 debe permitir que dos personas se unan a una organización con invitaciones de un solo uso, en una instancia autoalojada sin servicios externos obligatorios. Eso incluye no exigir un servidor de correo. `users` es hoy una tabla mínima, sin credenciales ni sesiones.

§4 propone "Better Auth o equivalente". Se ha revisado la documentación de la línea 1.7 y el código de **`better-auth` 1.7.32** (última estable, 2026-12-23), y se ha probado contra PostgreSQL 18 con ids `uuidv7()`. Lo marcado con ✔ se observó en esa prueba.

## Decisión

**Decidido por el usuario el 2026-12-28.** Cambiar cualquiera de estas filas exige otra decisión suya:

| Decisión | Dónde |
|---|---|
| Solo el operador de la instancia crea organizaciones. Sustituye a la propuesta inicial, que lo permitía a cualquier usuario | Puntos 5 y 7 |
| No hay servidor de correo: los enlaces se entregan a mano | Punto 5 |
| Restablecer la contraseña no revoca los hosts | Punto 5 |
| La sesión dura como máximo 30 días, aunque se use | Punto 2 |
| Solo owner y admin gestionan proyectos y columnas | [rest.md](../protocol/rest.md) |
| Un admin no modifica a ningún owner | Punto 7 |
| Pasar a `viewer` revoca los hosts de esa persona en la organización | Punto 7 |
| Los repositorios son `host/owner/repo`, sin subgrupos de GitLab ni puertos | `CanonicalRemoteSchema`, en `packages/protocol` |

### 1. Better Auth 1.7.32, solo identidad y solo como biblioteca

Se fija `better-auth@1.7.32` con el adaptador de Drizzle. Se encarga de contraseñas, cuentas y sesiones. **No** de organizaciones, invitaciones ni permisos.

- **No se publica `/api/auth/*`.** Las rutas propias `/api/v1/auth/*` llaman a `auth.api.*` en el servidor ✔. Así hay un solo formato de error, un solo control de origen y un solo límite de peticiones, y el token de sesión no aparece en ningún cuerpo de respuesta.
- `auth.api.*` **omite** el control de origen y el límite de peticiones de la biblioteca ✔. Los pone Crewboard (puntos 3 y 8). Una ruta sin ellos queda desprotegida.

**Por qué no su plugin `organization`:**

| Comportamiento en 1.7.32 (leído en el código) | Requisito |
|---|---|
| El id de la invitación es la credencial y se guarda en claro | Guardar solo un hash |
| Marca la invitación como aceptada y crea la membresía después, en otra transacción, con una compensación si falla | Una sola transacción |
| Los roles se guardan como texto separado por comas | Un rol por persona, con `CHECK` |
| Usa una organización activa guardada en la sesión | La autorización sale de `:orgId` en cada petición |
| Sus escrituras no incluyen evento ni auditoría | Evento y auditoría en la misma transacción (ADR-003) |

**Configuración obligatoria:**

| Opción | Valor | Motivo |
|---|---|---|
| `baseURL` | `PUBLIC_BASE_URL` | Explícito, con el nombre de §14.2 |
| `secrets` | `[{ version: 1, value: AUTH_SECRET }]` | Con `secret`, una variable `BETTER_AUTH_SECRETS` del entorno lo sustituye sin avisar ✔. Con `secrets`, no ✔ |
| `database` | `drizzleAdapter(db, { provider: 'pg', transaction: true, schema })` | Las transacciones están desactivadas por defecto |
| `advanced.database.generateId` | `false` | El id lo genera PostgreSQL ✔ |
| `user.modelName`, `user.fields` | `users`, `{ name: 'displayName' }` | Encaja con la tabla actual ✔ |
| `session.cookieCache.enabled` | `false` | Con la caché, una sesión revocada seguiría valiendo hasta que caduque |
| `session.expiresIn`, `updateAge` | 7 días, 1 día | Valores por defecto, escritos de forma explícita |
| `emailAndPassword` | `minPasswordLength: 12`, `maxPasswordLength: 128`, `revokeSessionsOnPasswordReset: true` | La última opción es `false` por defecto |
| `auth.api.changePassword` | Siempre con `revokeOtherSessions: true` | Por defecto no cierra las demás |
| `advanced.useSecureCookies` | `false` | Si no, antepone `__Secure-` al nombre. Lo sustituyen las dos filas siguientes |
| `advanced.cookiePrefix` | `__Host-crewboard` con `https`; `crewboard` en localhost con `http` | Punto 2 |
| `advanced.defaultCookieAttributes` | `{ secure: true }` con `https` | `__Host-` lo exige |
| `logger` | Función propia, punto 10 | El suyo escribe correos y parámetros SQL ✔ |
| `verification.storeIdentifier` | `'hashed'` | El token de restablecimiento no se guarda en claro ✔ |
| `advanced.ipAddress.ipAddressHeaders` | `['x-crewboard-client-ip']` | La API pone esa cabecera con `request.ip` y descarta la que envíe el cliente |
| `telemetry.enabled` | `false` | §13.4 |

La API no arranca si el entorno tiene alguna variable `BETTER_AUTH_*`: la biblioteca las lee por su cuenta y podrían cambiar secretos, orígenes o telemetría.

### 2. Sesiones

- Cookie `HttpOnly`, `SameSite=Lax`, `Path=/`, sin `Domain`. Con `https` se llama `__Host-crewboard.session_token` y lleva `Secure`. Un subdominio no puede fijar una cookie `__Host-` para este dominio; con `__Secure-` sí podría. Comprobado al entrar, al autenticar y al salir ✔.
- La API no arranca, **sea cual sea `NODE_ENV`**, si `PUBLIC_BASE_URL` no es `https` (salvo `localhost`, `127.0.0.1` o `[::1]`), o si `AUTH_SECRET` tiene menos de 32 caracteres o es el valor de ejemplo.
- La sesión se busca en PostgreSQL en cada petición: borrar la fila la invalida al momento ✔.
- Caduca a los 7 días sin uso y, aunque se use, a los **30 días** de crearse. La biblioteca no ofrece ese máximo: la API lo comprueba con `created_at` después de `getSession`, borra la fila y responde 401. Al renovarse, `getSession` devuelve una cookie nueva ✔: la API debe llamarlo con `returnHeaders: true` y **reenviar `Set-Cookie`**. Si no, la cookie caduca aunque la sesión siga viva.
- El token se guarda en claro en `auth_sessions.token` ✔. La cookie lleva además una firma HMAC con `AUTH_SECRET`, y el token sin firma no sirve ✔. Quien lea la base de datos no puede suplantar a nadie salvo que tenga también ese secreto, que por eso no se guarda junto a los backups.
- Cambiar `AUTH_SECRET` cierra todas las sesiones ✔.
- Una tarea diaria borra sesiones y verificaciones caducadas o con más de 30 días.
- **Entrar mientras cambia la contraseña.** La biblioteca borra las sesiones *antes* de guardar el hash nuevo, y crea la sesión de entrada sin volver a mirarlo. Quien entre a la vez con la contraseña antigua conserva una sesión válida ✔. Releer la cuenta después de entrar no basta ✔; hacen falta las dos partes:
  1. Entrar: leer el hash, llamar a `signInEmail` y volver a leerlo. Si cambió, borrar esa sesión y responder 401 `invalid_credentials`, sin enviar la cookie.
  2. Cambiar o restablecer: cuando la biblioteca termina y su transacción está confirmada, borrar **otra vez** las sesiones del usuario, salvo la nueva si es un cambio.

  Con ambas, cualquier sesión antigua es anterior al segundo borrado o detecta el cambio ✔.

  **Si falla el segundo borrado**, se reintenta tres veces, a los 100, 300 y 900 ms. Si persiste, la API registra `auth.session_sweep_failed` con el `userId`, **no responde 204** sino 503 `unavailable`, y no envía cookie. La contraseña ya es la nueva, pero puede quedar una sesión antigua: la web lo dice y pide entrar y usar "cerrar todas las sesiones". Si falla el borrado de la parte 1, también 503 y sin cookie; esa sesión no llega a nadie.
- **Cambiar la contraseña y cerrar todas las sesiones van en cola, por usuario.** La biblioteca comprueba la sesión y la contraseña actual antes de escribir. Sin cola, un cambio que ya las hubiera pasado, hecho con una sesión robada, desharía otro cambio posterior o sobreviviría a `revoke-sessions` ✔. La cola incluye la llamada a la biblioteca y el segundo borrado, y atiende por orden de llegada: quien llega después de un cambio encuentra su sesión cerrada y recibe 401. Está en memoria, porque hay un solo proceso de API. Una consulta sin respuesta falla a los 20 s, así que una conexión medio abierta no la bloquea.
- No se guarda organización activa. La web la toma de la URL.

### 3. CSRF

Toda petición humana que no sea `GET` o `HEAD`, incluidas entrar y registrarse, exige una cabecera `Origin` idéntica al origen de `PUBLIC_BASE_URL`. Si falta o difiere: 403 `origin_rejected`. Un solo hook de Fastify lo aplica a todo `/api/v1` salvo `/connector/*` y `/webhooks/*`, que no aceptan cookies.

Además, la API solo acepta cuerpos `application/json` (hay que quitar el parser de `text/plain` de Fastify) y no activa CORS. Ningún `GET` cambia estado. No hace falta un token CSRF.

### 4. Mismo origen

Web y API comparten origen (ADR-004). El proxy envía `/api/*` a la API. En desarrollo lo hace un rewrite de Next.js, así que el navegador solo conoce `localhost:3000`.

`TRUSTED_PROXIES` contiene las IP o rangos CIDR del proxy, separados por comas, y se pasa a `trustProxy` de Fastify. De ella depende `request.ip` y, con él, el límite de peticiones: sin configurarla, todos los clientes comparten el contador del proxy ✔. Es obligatoria si `PUBLIC_BASE_URL` no es localhost. La API no arranca si falta, si no son IP o CIDR válidos, o si vale `true`, `*`, `0.0.0.0/0` o `::/0`: confiar en todos permitiría a cualquiera elegir su IP. Por lo mismo, un rango tiene como mínimo prefijo **/8 en IPv4 y /16 en IPv6**, porque `0.0.0.0/1,128.0.0.0/1` equivale a todos, y uno de IPv6 no puede incluir `::ffff:0:0/96`, que es todo IPv4.

### 5. Registro sin correo

No se puede demostrar que alguien controla un correo sin enviar mensajes. **El email es una etiqueta, no una identidad verificada**: `email_verified` queda en `false` y nada se autoriza por él.

| `REGISTRATION_MODE` | Quién puede registrarse |
|---|---|
| `invite_only` (por defecto) | Quien presente el token de una invitación pendiente para ese mismo correo |
| `open` | Cualquiera |

Consecuencias directas:

- **No existe ninguna ruta que muestre invitaciones por correo.** Quien registre antes un correo ajeno no puede ver ni aceptar su invitación, porque le falta el token.
- **En `open`, cualquiera puede ocupar un correo ajeno.** En `invite_only` solo podría un owner o admin de alguna organización, invitando ese correo y usando él mismo el enlace. El afectado recibe `email_taken` y lo resuelve el operador con un enlace de restablecimiento, que cierra las sesiones del ocupante. Las membresías y los hosts siguen en la cuenta y hay que revisarlos.
- **Registrarse no da acceso a nada.** En `open`, quien no tenga invitación queda sin organización y no puede crear una.
- La interfaz no debe presentar el correo como verificado.

**El operador** es quien puede ejecutar comandos en el servidor con la configuración de la API. No es una cuenta ni un rol: la base de datos no lo guarda y ninguna sesión, tampoco la de un `owner`, equivale a serlo.

Sus comandos no tienen ruta HTTP. DEV-005 los implementa en `apps/api/src/operator-cli.ts` y en desarrollo se ejecutan con `pnpm --filter @crewboard/api operator <comando>`. Antes de tocar nada validan los argumentos con los esquemas de `protocol` (`OrganizationSchema.shape.name` y `.slug`, `EmailSchema`) y la configuración con las mismas comprobaciones que la API. Si fallan, terminan con código distinto de 0 y no imprimen ningún enlace. El enlace sale solo por la salida estándar, después de confirmar la transacción, y nunca pasa por el registro. Los errores usan el serializador del punto 10.

**Con Docker**, los comandos que imprimen un enlace (`create-organization` y `reset-password`) se ejecutan en el contenedor de la API ya arrancado:

```text
docker compose exec api node dist/operator-cli.js <comando>
```

La salida de `exec` va a la terminal y no al log del contenedor. Con `docker compose run`, o como servicio del Compose, el enlace quedaría en ese log. `revoke-all-sessions` se ejecuta con la API parada, así que usa `docker compose run --rm`: no imprime enlaces.

| Comando | Qué hace |
|---|---|
| `create-organization --name --slug --owner-email` | Crea la organización, su cursor de eventos y una invitación de `owner` con `invited_by` nulo. Imprime el enlace `/invite#<token>`. **Es la única forma de crear una organización**. Si el `slug` ya existe, error sin cambios |
| `create-organization --reissue --slug --owner-email` | Emite otro enlace de `owner` para una organización que aún no tiene miembros. No crea ni renombra: con `--name`, error |
| `reset-password --email` | Anula la contraseña, las sesiones y los enlaces anteriores de esa persona e imprime `<PUBLIC_BASE_URL>/reset#<token>`, de un solo uso y válido durante 1 hora |
| `revoke-all-sessions` | Borra todas las sesiones y verificaciones y revoca todas las invitaciones pendientes. **Obligatorio al restaurar un backup, antes de arrancar la API** |

**Arranque de una instancia nueva**, igual en `invite_only` y en `open`:

1. Aplicar las migraciones y arrancar la API. Sin organizaciones ni cuentas, nadie puede registrarse en `invite_only`.
2. El operador ejecuta `create-organization` con el correo del primer owner, que puede ser el suyo, y le entrega el enlace.
3. Esa persona abre el enlace, se registra con ese correo y acepta. Queda como `owner` y, en `invite_only`, es la primera cuenta.
4. Desde la web invita a los demás. El operador ya no interviene en la gestión de esa organización. Sí sigue haciendo falta para restablecer contraseñas, también las de sus miembros.

Las siguientes organizaciones empiezan en el paso 2. Si el futuro owner ya tiene cuenta, entra con ella y acepta. No hay contraseña inicial, cuenta por defecto ni privilegio por registrarse primero.

**Reemitir el enlace exige `--reissue`.** Cubre un enlace perdido o caducado, un correo mal escrito y las invitaciones que anula `revoke-all-sessions`. Es una opción explícita para que repetir un `slug` por error no anule el enlace que otra persona está esperando. En una transacción, con la organización bloqueada (`FOR NO KEY UPDATE`):

| Estado de la organización | Resultado |
|---|---|
| Sin miembros: nadie aceptó todavía | Revoca todas las invitaciones pendientes, crea una para el correo indicado e imprime su enlace. El nombre no cambia |
| Con miembros | Error, sin cambiar nada |
| No existe ese `slug` | Error, sin crear nada |

Distinguirlos basta con contar miembros: el último `owner` no puede irse (punto 7), así que solo está vacía la que nadie ha estrenado. Si alguien acepta a la vez, o entra antes y el comando falla, o su enlace ya no sirve.

Sin `--reissue`, un `slug` en uso siempre es un error, tenga o no miembros la organización. De dos ejecuciones simultáneas, una crea la organización y la otra termina con "slug en uso" (`23505`): no reintenta ni reemite.

**Si acepta la persona equivocada**, porque el enlace o el correo no eran los correctos, ya es `owner` y `--reissue` no lo deshace. El operador crea otra organización con **otro `slug`** y no usa la primera: en el MVP no hay forma de borrarla ni de liberar su `slug`. Lo mismo vale para un nombre mal escrito.

`sendResetPassword` solo se define en la instancia del comando. La instancia web acepta el token una vez ✔ pero no puede emitirlo ✔.

`reset-password` hace, en este orden:

1. En una transacción: `auth_accounts.password = NULL` y borrar las sesiones y verificaciones del usuario. Si solo cerrara las sesiones, quien conozca la contraseña antigua podría volver a entrar y cambiarla, lo que anula el enlace recién emitido.
2. Confirmada, espera 2 s a que acaben las peticiones en curso. Si la contraseña ya no es nula, porque un cambio se cruzó, vuelve al paso 1. Si lo es, borra otra vez las sesiones, con los mismos reintentos del punto 2.
3. Emite el enlace y lo imprime. Si algo falla antes, no imprime nada y termina con error.

Con la contraseña nula, entrar responde igual que una contraseña incorrecta, y el enlace sigue sirviendo ✔. Cambiarla con una sesión abierta da `CREDENTIAL_ACCOUNT_NOT_FOUND` en la biblioteca ✔, que la API convierte en 401 `invalid_credentials`. Hasta que se use el enlace, esa persona no puede entrar.

Sobre los enlaces de restablecimiento:

- Se construyen con el `token`, nunca con la `url` que entrega la biblioteca, que lo pone en la ruta ✔ y acabaría en los registros del proxy. La página `/reset` lo borra de la barra de direcciones al leerlo.
- La biblioteca deja vivos los enlaces anteriores, incluso después de usar uno más nuevo ✔. Por eso emitir uno, restablecer y cambiar la contraseña borran `auth_verifications` con `value = <id del usuario>`. En el MVP esa tabla no guarda nada más.
- Restablecer **no** revoca los hosts de esa persona: un conector tiene su propia credencial. Si la cuenta estuvo en otras manos, hay que revisarlos. DEV-009 lo muestra en la página de hosts y lo incluye en la guía del operador.

**Restaurar un backup** devuelve todo al momento de la copia, también lo que se retiró después. Con la API parada, se restaura, se ejecuta `revoke-all-sessions` y solo entonces se arranca: si no, una sesión revocada serviría durante ese rato. El comando no puede saber qué más cambió, así que el operador revisa:

| Revive | Qué hacer |
|---|---|
| Miembros expulsados y roles rebajados | Repasar miembros y roles de cada organización y repetir los cambios |
| Contraseñas antiguas, quizá cambiadas porque alguien las conocía | `reset-password` a quien la cambiara después de la copia o, en la duda, a todos |
| Hosts revocados y sus credenciales | `revoke-all-hosts` antes de arrancar, salvo que conste que no se revocó ninguno desde la copia (ADR-010, punto 5) |

DEV-020 incluye esta tabla en la guía de restauración.

### 6. Invitaciones

- Token de 32 bytes aleatorios en base64url. Se guarda su SHA-256 en hexadecimal. Caduca a las 72 horas (constante).
- El enlace es `<PUBLIC_BASE_URL>/invite#<token>` y se muestra **una vez** a quien invita, que lo envía por el medio que quiera. El fragmento no llega al servidor ni a sus registros. La página lo borra de la barra de direcciones al leerlo.
- Una pendiente por organización y correo. Volver a invitar revoca la anterior en la misma transacción.
- Crear una bloquea la organización (`FOR NO KEY UPDATE`), vuelve a leer el rol de quien invita, cuenta las pendientes, revoca la anterior e inserta. Dos invitaciones simultáneas al mismo correo van en serie: ambas responden 201 y solo vale el segundo enlace. Si aun así salta el índice único (`23505`), se repite la transacción una vez; nunca es un 500.
- Un `admin` no puede crear, sustituir ni revocar una invitación de `owner`.
- Aceptar exige sesión, token y que coincida el correo.

El canje es una transacción:

```sql
-- 1. Sin bloquear: localizar la organización.
SELECT org_id FROM invitations WHERE token_hash = $hash;
-- 2. Serializar los límites de este usuario y los cambios de membresía.
SELECT 1 FROM users WHERE id = $user FOR NO KEY UPDATE;
SELECT 1 FROM organizations WHERE id = $org FOR NO KEY UPDATE;
-- 3. Canje atómico.
UPDATE invitations SET accepted_at = now(), accepted_by = $user
WHERE token_hash = $hash AND lower(email) = lower($email)
  AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
RETURNING org_id, role;
-- 4. Membresía, auditoría y evento member.changed, con el cursor al final.
```

Con ocho canjes simultáneos del `UPDATE` gana exactamente uno ✔. Si no devuelve filas:

| Caso | Respuesta |
|---|---|
| La aceptó este mismo usuario y sigue siendo miembro | 200, igual que la primera vez. Cubre una respuesta perdida |
| Está pendiente, pero es para otro correo | 403 `invitation_email_mismatch` |
| Cualquier otro | 404 `invitation_invalid`, sin decir el motivo |

Si ya era miembro por otra vía: 409 `already_member`. Si alcanza `membersPerOrganization` u `organizationsPerUser`: 409 `limit_reached`. En ambos casos la transacción se deshace y la invitación sigue pendiente.

### 7. Organizaciones, roles y membresías

**Organización.** Solo la crea el operador, con `create-organization` (punto 5). **No existe `POST /organizations`** ni otra ruta que lo haga. La organización, su fila en `org_event_cursors`, la invitación de `owner` y su auditoría, con `actor_kind = 'system'`, se crean en la misma transacción. Nace sin miembros: el primero entra al aceptar.

`organizationsPerUser` limita a cuántas pertenece una persona. Se cuenta al aceptar, con su fila de `users` bloqueada (punto 6). Crear un proyecto bloquea la organización (`FOR NO KEY UPDATE`) para contar. El `slug` es único en la instancia, de 3 a 48 caracteres y no cambia en el MVP. Solo sirve para las URL de la web, que lo resuelve con `GET /organizations`. La API usa siempre `orgId`.

**Autorización.** En cada petición: sesión → membresía en `:orgId` → rol → recurso de esa organización. Sin membresía, 404. Con membresía pero sin rol suficiente, 403. El detalle por ruta está en [rest.md](../protocol/rest.md).

Toda mutación vuelve a leer la membresía **dentro de su transacción**, con `FOR SHARE`. Una expulsión o un cambio de rol simultáneos esperan o se ven; no se cuelan.

**Gestión de roles.** La tabla es `MANAGEABLE_ROLES`, en `packages/protocol`: un `owner` gestiona cualquier rol; un `admin`, todos menos `owner`; los demás, ninguno. Deben estar permitidos tanto el rol actual de la otra persona como el nuevo. Nadie puede subir su propio rol.

**Bajar un rol revoca lo que ese rol permitió.** En la misma transacción se revocan las invitaciones pendientes que creó esa persona y cuyo rol ya no puede gestionar con el nuevo. Sin esto, un owner se invita como `owner` con una segunda cuenta, espera a que lo degraden y canjea el enlace para recuperar el control. Como crear y canjear invitaciones bloquean la misma fila, no hay forma de colarse entre medias.

| Cambio | Invitaciones suyas que se revocan |
|---|---|
| `owner` → `admin` | Las de `owner` |
| Cualquiera → `member` o `viewer` | Todas |

Cubre también a quien baja su propio rol. No cubre a una segunda cuenta que **ya** aceptó: es otro miembro, visible en la lista.

**Último `owner`.** Crear y aceptar invitaciones, cambiar un rol, expulsar y salir bloquean primero la fila de la organización (`FOR NO KEY UPDATE`, que no estorba a las FK) y después cuentan. Quitar o degradar al último responde 409 `last_owner`. Dos `owner` que salen a la vez: uno sale, el otro recibe el error ✔.

**Expulsar o salir**, en una sola transacción:

1. Bloquea la organización y las membresías afectadas. Comprueba rol y último `owner`.
2. Revoca las invitaciones pendientes que creó. Si no, podría volver a entrar con una de ellas.
3. Pasa **todas** sus tareas, también las archivadas, a `reassignTasksTo` o a nadie. Cada una sube de versión y emite `task.updated`.
4. Revoca sus hosts en esta organización y las credenciales de estos.
5. Anula los comandos que aún no han empezado, tanto los dirigidos a sus hosts como los que pidió en hosts ajenos (`commands.requested_by`, que llega con el endurecimiento de DEV-004): `queued`, `leased` y `acknowledged` pasan a `expired`. Si era un `launch_agent`, su run pasa a `CANCELLED` desde `QUEUED` y a `EXPIRED` desde `DISPATCHED`. Un comando `executing` no se toca: al vencer su lease quedará `unknown` (ADR-009).
6. Anula sus códigos de emparejamiento (DEV-009) y concesiones (DEV-013).
7. Borra la membresía, escribe la auditoría y emite `member.changed`, un `task.updated` por tarea, un `host.status.changed` (`revoked`) por host, y un `command.state.changed` y un `run.state.changed` por cada comando y run que cambie.

DEV-005 implementa los pasos sobre las tablas que ya existen. DEV-009 y DEV-013 añaden el paso 6 a **esa misma función**, no a otra.

Pasar a alguien a `viewer` ejecuta los pasos 2, 4, 5 y 6, con sus mismos eventos, y conserva sus tareas: un viewer no puede invitar, tener hosts ni pedir acciones, y tampoco podría revocar su propio host después (§13.2).

**Orden de bloqueo** para todas las transacciones: usuario → organización → membresías (por `user_id`) → invitaciones → códigos de emparejamiento → proyecto → columnas (por `id`) → tareas (por `id`) → hosts → runs → comandos → cursor. Asignar una tarea bloquea antes la membresía del responsable. Ante un `40P01`, la API repite la transacción una vez.

### 8. Límite de peticiones

Lo aplica Fastify, con contador en memoria. Se fija `@fastify/rate-limit` 11.3.1 (MIT), probado con Fastify 5.12.10: con `trustProxy` limitado al proxy, dos clientes tienen contadores distintos y una IP falsa añadida a `X-Forwarded-For` no crea otro ✔. Al superarlo, 429 `rate_limited` con `Retry-After`. El límite por organización se cuenta después de comprobar el rol: si no, alguien de fuera podría agotarlo.

Un generador de claves propio que use la IP la pasa por `normalizeIP(request.ip)`, que exporta el paquete. El que trae por defecto ya lo hace; uno propio con `request.ip` daría a cada dirección IPv6 de un mismo cliente su propio contador.

`change-password` se cuenta además por usuario porque comprueba la contraseña actual: quien robe una sesión podría probar contraseñas desde muchas IP. Si agota ese límite, el dueño aún puede echarlo con `revoke-sessions`, que tiene otro contador.

| Ruta | Límite inicial |
|---|---|
| `auth/sign-in` | 10/min por IP y 30 cada 15 min por correo |
| `auth/register`, `auth/reset-password` | 5/min por IP |
| `auth/change-password` | 5/min por IP y 10 cada 15 min por usuario |
| `invitations/preview`, `invitations/accept` | 10/min por IP |
| Crear invitaciones | 30/hora por organización |
| Resto de mutaciones | 120/min por usuario |
| Lecturas: organizaciones, miembros, invitaciones, proyectos, tableros, tareas y comentarios | 600/min por usuario, en un solo contador que va antes de la membresía |
| Leer un tablero | Además, 3 a la vez por usuario, tras comprobar el rol |
| Abrir el flujo de eventos | 30/min por usuario |
| Flujos de eventos abiertos a la vez | 20 por usuario |

El tope de tableros simultáneos existe porque el límite por minuto no frena una ráfaga: cada lectura ocupa una de las 10 conexiones del pool, y 1000 a la vez de una sola persona daban 503 a las demás organizaciones ✔. La plaza se libera cuando termina la consulta, no cuando el cliente se va: abortar la petición no permite saltárselo.

`GET /me` queda fuera: solo hace la consulta de la sesión, que ya se ha gastado antes de contar, y la web lo usa para saber si la sesión sigue viva.

El tamaño también se limita: `LIMITS.tasksPerOrganization` (50 000, archivadas incluidas) acota la transacción de expulsar a alguien, que reasigna todas sus tareas. Con 50 000 tardó unos 7 s, con la sentencia más lenta en 3,4 s, frente a los 15 s de `statement_timeout` ✔ (2026-12-31). Con unas 800 000 fallaba, y la persona seguía dentro.

### 9. Revocación y SSE

| Qué ocurre | Efecto en peticiones | Efecto en SSE |
|---|---|---|
| Salir, cerrar todas las sesiones o restablecer la contraseña | Inmediato | ≤ 5 s |
| Cambiar la contraseña | Cierra todas las sesiones y crea otra para este navegador ✔ | El flujo se corta y reconecta con la cookie nueva |
| Expulsión | Inmediato | ≤ 5 s |
| Cambio de rol | Inmediato | El flujo sigue: todos los roles reciben los mismos eventos |

El proceso guarda, por cada flujo abierto, el id de la sesión, el usuario, la organización y la hora de la última comprobación correcta. "Permiso" significa que la sesión existe, no ha caducado, no pasa de 30 días y la membresía sigue. No se usa `getSession`, porque renovaría sesiones abandonadas en una pestaña.

1. **Leer eventos y comprobar el permiso es la misma consulta**: parte de `auth_sessions`, une `organization_members` y añade `events` con `LEFT JOIN`. Ninguna fila significa que no hay permiso, y el flujo se cierra; una fila sin evento, que no hay novedades. Así, ningún evento leído después de una revocación llega a emitirse.
2. **Cada 1,5 s**, una consulta comprueba todos los flujos y cierra los que ya no tienen permiso. Si falla o agota su tiempo, se repite a los 250 ms. Así, un fallo aislado no corta nada: hay tiempo para un segundo intento completo antes del límite del paso 4.
3. **Tiempo máximo de 1 s** en ambas, contando la espera de una conexión del pool.
4. **Un temporizador independiente**, cada 500 ms, cierra todo flujo cuya última comprobación correcta tenga más de 4 s, contados desde que **empezó** esa consulta. No depende de que ninguna consulta termine. Peor caso: 4,5 s.

Cerrar es destruir la conexión, no esperar a que se vacíe lo pendiente. Al reconectar tras una revocación, el navegador recibe 401 o 404, y `EventSource` deja de intentarlo. También se cierra para siempre ante un 500 o un 503, así que la web vuelve a abrirlo ella misma (rest.md, flujo de eventos).

### 10. Registros sin secretos

`DrizzleQueryError` repite los parámetros de la consulta en `message`, `stack` y `params`, y PostgreSQL los repite en `detail` ✔. Un fallo al guardar una sesión escribiría su token, y al registrar a alguien, el hash de su contraseña.

- **Un solo serializador de errores**, para Fastify, para el `logger` de Better Auth y para los comandos del operador, que tampoco muestran el error original en la terminal, con lista de campos permitidos: clase, `code`, `constraint`, `table`, `requestId` y los marcos de `stack`. Nunca `message`, `query`, `params`, `detail`, `where` ni `cause` sin pasar por él.
- **Los marcos** se obtienen quitando de `stack` todo hasta el final de `message`, y quedándose con las líneas siguientes que empiezan por `at`. Si `message` está vacío o no aparece en `stack`, se omite entero. Filtrar solo por la forma de la línea no sirve: un parámetro con saltos de línea puede imitarla, incluso con `:línea:columna` ✔.
- El `logger` de Better Auth registra solo el nivel y los errores serializados. Su texto se descarta, porque incluye correos ✔.
- No se registran cuerpos, cookies, `Authorization`, `Set-Cookie` ni la query.

**Lo que no pertenece a una organización** no cabe en `audit_entries`, que exige `org_id`. Va al registro estructurado con `event`, `userId` si se conoce, `requestId` e IP, y **sin correo**: `auth.registered`, `auth.signed_in`, `auth.sign_in_failed`, `auth.signed_out`, `auth.password_changed`, `auth.password_reset`, `auth.reset_link_issued`, `auth.sessions_revoked`, `auth.session_sweep_failed`, `auth.rate_limited`.

### Diferencias con PROJECT.md

- §13.2 solo prohíbe a un admin quitar al **último** owner. Aquí un admin no gestiona a ningún owner: si pudiera, bastaría con dejar solo a uno.
- §13.2 no dice quién gestiona proyectos y columnas. Se reserva a owner y admin.
- §9.1 y §11.1 prevén crear organizaciones desde la API y la web. Aquí solo las crea el operador. En la prueba E2E de §15.1, "crear organización" se hace con el comando.
- §6.1 no incluye las columnas que se piden abajo.
- §14.2 no incluye `TRUSTED_PROXIES`. Hay que añadirla a `.env.example` y a Compose.
- §9.2 no incluye los eventos `member.changed`, `project.created` y `project.updated`. Sin ellos, otra pestaña no sabría que cambió la estructura del tablero.

## Cambios de esquema para database-engineer

Que solo el operador cree organizaciones **no necesita ningún cambio de esquema**: bastan `invitations.invited_by` nulo y `actor_kind = 'system'`.

Una migración nueva, **sobre la rama de endurecimiento de DEV-004**, que se fusiona antes: ya aporta `commands.requested_by`, del que depende el punto 7, y los CHECK de `invitations.token_hash`, `repositories.canonical_remote` y `review_refs.url`. Cada restricción lleva su caso en `constraints.test.ts`.

**Tablas nuevas.** Son globales, como `users`: describen a una persona, no a una organización. Por eso **no** llevan `org_id`, y hay que añadirlas a la excepción de la prueba que lo exige. Better Auth 1.7 comprueba al usarlas que existan **todas** sus columnas y falla si falta alguna ✔. La tabla da el nombre de cada propiedad en Drizzle, que la biblioteca espera tal cual; en SQL va en `snake_case`.

| Tabla (objeto Drizzle) | Columnas | Restricciones |
|---|---|---|
| `auth_sessions` (`authSessions`) | `id` uuid PK `uuidv7()`; `userId` uuid; `token` text; `expiresAt`, `createdAt`, `updatedAt` timestamptz; `ipAddress`, `userAgent` text nulos | FK a `users`; `UNIQUE (token)`; índices en `user_id` y `expires_at` |
| `auth_accounts` (`authAccounts`) | `id`; `userId` uuid; `providerId`, `accountId` text; `password` text nulo; `accessToken`, `refreshToken`, `idToken`, `scope` text nulos; `accessTokenExpiresAt`, `refreshTokenExpiresAt` timestamptz nulos; `createdAt`, `updatedAt` | FK a `users`; `UNIQUE (provider_id, account_id)`; índice en `user_id`; `CHECK` de que las seis columnas de OAuth son nulas: no se guardan tokens de terceros hasta que otro ADR lo decida ✔ |
| `auth_verifications` (`authVerifications`) | `id`; `identifier`, `value` text; `expiresAt`, `createdAt`, `updatedAt` | Índices en `identifier` y `expires_at` |

Salvo las indicadas como nulas, todas son `NOT NULL`. `created_at` y `updated_at` tienen `DEFAULT now()`.

**Tablas existentes:**

| Tabla | Cambio |
|---|---|
| `users` | `email_verified boolean NOT NULL DEFAULT false`, `image text` nulo (lo exige la biblioteca; no se usa), `updated_at timestamptz NOT NULL DEFAULT now()` |
| `organizations` | `slug text NOT NULL`, `UNIQUE (slug)`, `CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) BETWEEN 3 AND 48)`. Si hubiera filas, se rellenan con `org-` más el id sin guiones |
| `invitations` | `invited_by uuid` nulo (nulo = operador), `accepted_by uuid` nulo y `revoked_at timestamptz` nulo |
| `invitations` | FK de `invited_by` y `accepted_by` a `users`, sin `org_id`: deben sobrevivir a la membresía. Índices en ambas |
| `invitations` | `CHECK ((accepted_at IS NULL) = (accepted_by IS NULL))`, `CHECK (accepted_at IS NULL OR revoked_at IS NULL)` |
| `invitations` | Índice único parcial `(org_id, lower(email)) WHERE accepted_at IS NULL AND revoked_at IS NULL`. Una caducada sigue ocupando el sitio hasta que se revoca o se sustituye, porque un índice no puede usar `now()` |
| `projects` | `version integer NOT NULL DEFAULT 1`, `CHECK (version > 0)`. Cubre el proyecto y sus columnas |

**En `src/states.ts`:** `MEMBER_ROLES` y `TASK_PRIORITIES` ahora vienen de `@crewboard/protocol`. Hay que borrar las copias.

**En las pruebas:** `CanonicalRemoteSchema` y `ReviewUrlSchema` de `protocol` siguen la misma regla que sus CHECK. Al fusionar se contrastaron con unos 40 000 valores en PostgreSQL, sin diferencias ✔; falta una prueba de integración que lo mantenga, como la que ya existe para `LocalRefSchema`.

`organization_members`, `tasks`, `task_comments` y `board_columns` no cambian. Los códigos de emparejamiento (DEV-009) y `host_control_grants` (DEV-013) quedan para sus issues.

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| Plugin `organization` de Better Auth | Ver la tabla del punto 1 |
| Publicar `/api/auth/*` | Dos formatos de error y dos límites, y más rutas expuestas de las que se usan |
| Autenticación propia | Habría que escribir y mantener hash, firma, renovación y restablecimiento |
| Keycloak, Authentik u otro proveedor OIDC | Otro servicio que instalar y operar para un equipo pequeño. Podrá añadirse como proveedor externo |
| Supabase Auth, Clerk, Auth0 | Dependencia de un servicio o de una pila ajena (§1, autoalojable) |
| JWT sin estado | No se pueden revocar al momento |
| Que cualquier usuario cree organizaciones | Descartada por el usuario. Además, permitiría traer gente a la instancia y ocupar correos ajenos en `invite_only` |
| Marcar en `users` a un administrador de la instancia y darle una ruta | Exige esquema, una pantalla y proteger un rol que está por encima de las organizaciones, para algo que se hace pocas veces |
| Lista de correos de operador en una variable de entorno | El correo no está verificado: ocuparlo daría el privilegio |
| Que la primera cuenta registrada sea la del operador | En una instancia recién publicada se la queda quien llegue antes |
| Exigir SMTP | Complica la primera instalación. Podrá ser opcional y entonces habilitar `email_verified` |
| Token CSRF | `Origin` y `SameSite` cubren el caso con mismo origen y sin CORS |
| Límite de peticiones en PostgreSQL o Redis | Hay un solo proceso de API |

## Consecuencias

- A favor: una dependencia acotada a identidad. Las reglas de organización viven en SQL propio, con sus eventos y su auditoría.
- En contra: sin correo, recuperar una contraseña requiere al operador.
- A favor: en `invite_only`, solo entra gente a través del operador o de un owner o admin que él haya admitido, directa o indirectamente.
- En contra: cada organización nueva requiere al operador, con acceso al servidor.
- En contra: el hash es scrypt con N=16384, r=16, p=1 (leído en el código), por debajo de lo que recomienda OWASP para scrypt. Lo compensan en parte los 12 caracteres mínimos y el límite de intentos. Cambiarlo es posible con `emailAndPassword.password`, pero obliga a convivir con los hashes antiguos.
- En contra: 30 intentos por correo permiten molestar a alguien impidiéndole entrar un rato. No afecta a sus sesiones abiertas.
- En contra: cerrar los flujos cuando no se puede comprobar el permiso significa que una caída de PostgreSQL de más de 4 s desconecta a todos. `EventSource` no se recupera solo de un 503: la web debe reabrir el flujo y cargar los datos de nuevo cuando la API responda.
- El contador de peticiones se reinicia con la API y no se comparte entre procesos.
- Better Auth publica parches a menudo. Cada actualización repite las pruebas de abajo, porque parte del diseño depende de su comportamiento interno.
- Las licencias de sus dependencias en la prueba son MIT, ISC, BSD-3-Clause y Apache-2.0, admitidas por ADR-007. Ninguna trae scripts de instalación.

**Se revisa si** hace falta más de un proceso de API, OAuth o SSO, correo verificado, o segundo factor.

## Cómo se comprobará

En DEV-005, con PostgreSQL real y a través de HTTP:

1. **Aceptación de §17**, desde una base de datos recién migrada y en `invite_only`: registrarse sin enlace da 403; el operador crea la organización; Ana entra con su enlace, invita a Pablo y Pablo entra con el suyo. Repetir cualquiera de los enlaces con otra cuenta da 404.
2. Ocho canjes simultáneos crean una membresía. Si falla su `INSERT`, la invitación sigue pendiente.
3. Token caducado, revocado o inventado: 404 idéntico. El id de la invitación en lugar del token: 400. Otro correo: 403.
4. **Rol recuperado:** un owner crea una invitación de `owner` y otra de `member`, lo degradan a `admin` y luego a `member`. La primera se revoca en el primer paso y la segunda en el segundo; sus enlaces dan 404. También con la degradación y el canje a la vez: o entra antes de degradar, o recibe 404.
5. Dos invitaciones simultáneas al mismo correo dan 201 y queda una pendiente. Con un hueco libre en cada límite, dos peticiones simultáneas dan un éxito y un `limit_reached`.
6. Un usuario que registró antes el correo invitado no puede aceptar sin el token, ni descubrir la invitación.
7. Un admin no puede invitar, ascender, degradar, expulsar ni revocar invitaciones de `owner`. Nadie se asciende.
8. Dos `owner` que salen o se degradan a la vez: queda uno.
9. Al expulsar: tareas reasignadas con versión y evento, invitaciones, hosts y credenciales revocados, comandos sin empezar `expired` y `executing` intacto, y cada evento del paso 7. Un fallo en el último paso no deja nada a medias. Lo mismo al pasar a `viewer`, sin tocar tareas.
10. Asignar una tarea a alguien mientras se le expulsa termina en asignación seguida de reasignación, o en `assignee_not_member`. Nunca en 500.
11. Una prueba recorre **todas** las rutas registradas en Fastify: cada mutación humana sin `Origin`, o con otro, da 403; cada ruta con `:orgId` da 404 a quien no es miembro y 401 sin sesión.
12. **Cruce de organizaciones:** alguien que es miembro de A y de B usa `orgId` de A con cada identificador de B: `projectId`, `taskId`, `columnId`, `invitationId`, `userId`, `previousTaskId`, `nextTaskId`, `before`, `assigneeUserId` y `reassignTasksTo`. Responde lo que indica rest.md para algo inexistente, sin cambiar nada en ninguna de las dos.
13. Un token de dispositivo no sirve en rutas humanas, ni una cookie en `/connector/*`.
14. Sesión cerrada, contraseña restablecida, expulsión y sesión de más de 30 días: la petición siguiente falla.
15. **Entrar durante un cambio o restablecimiento de contraseña**, deteniendo la ejecución en dos puntos: entre la verificación y la creación de la sesión, y entre el borrado de sesiones y la escritura del hash. No queda ninguna sesión obtenida con la contraseña antigua.
16. **Emitido un enlace de restablecimiento**, la contraseña antigua no entra, ninguna sesión anterior puede cambiarla y el enlace sigue sirviendo. También si un cambio de contraseña o una entrada estaban en curso al ejecutar el comando. Los enlaces anteriores no sirven. Restablecer o cambiar la contraseña anula los que queden.
17. Si el segundo borrado de sesiones falla una vez, se completa y responde 204. Si falla siempre: 503, sin cookie y con `auth.session_sweep_failed`.
18. En DEV-008, el flujo SSE se corta en ≤ 5 s tras una revocación: con la base de datos normal, con consultas bloqueadas y con el pool agotado. Una sola comprobación fallida no corta ningún flujo. Un evento creado justo después de la expulsión no se emite.
19. Pasado `updateAge`, la respuesta incluye `Set-Cookie`.
20. Con `https`, la cookie se llama `__Host-crewboard.session_token` y lleva `Secure`, `Path=/` y ningún `Domain`, al entrar, al renovarse, al cambiar la contraseña y al salir.
21. A través de un proxy, dos clientes tienen contadores distintos, y `X-Forwarded-For` o `X-Crewboard-Client-Ip` enviados por el cliente no cambian el suyo. Dos direcciones del mismo /64 comparten contador.
22. La API no arranca con cada configuración que prohíben los puntos 1, 2 y 4, también con `NODE_ENV=development`.
23. Se fuerza un fallo SQL al crear una sesión, una cuenta y una invitación, también con un valor de varias líneas que imita un marco de `stack`. Ni los registros, incluido el de Better Auth, ni las respuestas contienen el token, el hash ni el correo.
24. Tras `revoke-all-sessions`, ninguna sesión, enlace ni invitación anterior sirve.
25. Con la versión instalada: el token de sesión sin firma no autentica, y las columnas de OAuth siguen vacías.
26. **Nadie crea organizaciones por HTTP:** `POST /organizations`, con `Origin` válido y la sesión de un `owner`, da 404 y no crea nada, en `invite_only` y en `open`. Quien se registra en `open` sin invitación recibe una lista de organizaciones vacía.
27. **`create-organization`:** deja organización, cursor, una invitación de `owner` con `invited_by` nulo y su auditoría `system`; si falla cualquiera de ellas, no queda nada. Con un nombre, `slug` o correo no válidos, o con una configuración que la API rechaza, termina con error, sin enlace y sin cambios.
28. **Repetirlo sin `--reissue`** con un `slug` en uso, tenga o no miembros: error, sin enlace, y el enlace anterior sigue sirviendo. De dos ejecuciones simultáneas, una crea la organización e imprime su enlace, que sirve, y la otra termina con error.
29. **Con `--reissue`**, también con otro correo, con la invitación caducada o tras `revoke-all-sessions`: solo sirve el último enlace, y la organización conserva su id y su nombre. Con miembros, con un `slug` inexistente o con `--name`: error y ningún cambio. Dos simultáneas dejan una sola invitación pendiente. Una simultánea al canje deja un miembro y un error, o ningún miembro y el enlace anterior inservible.
30. El owner designado que ya tenía cuenta acepta con ella.
31. Con Docker, tras ejecutar `create-organization` y `reset-password` con `docker compose exec`, `docker compose logs` no contiene los enlaces. Un fallo SQL forzado en cada comando del operador no muestra el token, el hash ni el correo, ni en la terminal ni en los registros.
