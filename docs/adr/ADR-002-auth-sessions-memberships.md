# ADR-002: Autenticación, sesiones y membresías

- **Estado:** propuesto
- **Fecha:** 2026-12-28
- **Referencias:** PROJECT.md §6.1, §8.3, §9.1, §11.1, §13, §14.2; ADR-003, ADR-004, ADR-007, ADR-009; [rutas y permisos](../protocol/rest.md)

## Contexto

DEV-005 debe permitir que dos personas se unan a una organización con invitaciones de un solo uso, en una instancia autoalojada sin servicios externos obligatorios. Eso incluye no exigir un servidor de correo. `users` es hoy una tabla mínima, sin credenciales ni sesiones.

§4 propone "Better Auth o equivalente". Se ha revisado la documentación de la línea 1.7 y el código de **`better-auth` 1.7.32** (última estable, 2026-12-23), y se ha probado contra PostgreSQL 18 con ids `uuidv7()`. Lo marcado con ✔ se observó en esa prueba.

## Decisión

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
| `baseURL`, `secret` | `PUBLIC_BASE_URL`, `AUTH_SECRET` | Se pasan de forma explícita. Son los nombres de §14.2 |
| `database` | `drizzleAdapter(db, { provider: 'pg', transaction: true, schema })` | Las transacciones están desactivadas por defecto |
| `advanced.database.generateId` | `false` | El id lo genera PostgreSQL ✔ |
| `user.modelName`, `user.fields` | `users`, `{ name: 'displayName' }` | Encaja con la tabla actual ✔ |
| `session.cookieCache.enabled` | `false` | Con la caché, una sesión revocada seguiría valiendo hasta que caduque |
| `session.expiresIn`, `updateAge` | 7 días, 1 día | Valores por defecto, escritos de forma explícita |
| `emailAndPassword` | `minPasswordLength: 12`, `maxPasswordLength: 128`, `revokeSessionsOnPasswordReset: true` | La última opción es `false` por defecto |
| `verification.storeIdentifier` | `'hashed'` | El token de restablecimiento no se guarda en claro ✔ |
| `advanced.ipAddress.ipAddressHeaders` | `['x-crewboard-client-ip']` | La API pone esa cabecera con `request.ip` y descarta la que envíe el cliente |
| `telemetry.enabled` | `false` | §13.4 |

### 2. Sesiones

- Cookie `HttpOnly`, `SameSite=Lax`, `Path=/`, sin `Domain`. Con `https` añade `Secure` y el prefijo `__Secure-` ✔. En producción, la API no arranca si `PUBLIC_BASE_URL` no es `https` (salvo localhost) o si `AUTH_SECRET` tiene menos de 32 caracteres o es el valor de ejemplo.
- La sesión se busca en PostgreSQL en cada petición: borrar la fila la invalida al momento ✔.
- Caduca a los 7 días sin uso. Al renovarse, `getSession` devuelve una cookie nueva ✔: la API debe llamarlo con `returnHeaders: true` y **reenviar `Set-Cookie`**. Si no, la cookie caduca aunque la sesión siga viva.
- El token se guarda en claro en `auth_sessions.token` ✔. La cookie lleva además una firma HMAC con `AUTH_SECRET`, y el token sin firma no sirve ✔. Quien lea la base de datos no puede suplantar a nadie salvo que tenga también ese secreto, que por eso no se guarda junto a los backups.
- Cambiar `AUTH_SECRET` cierra todas las sesiones ✔.
- Una tarea diaria borra sesiones y verificaciones caducadas.
- No se guarda organización activa. La web la toma de la URL.

### 3. CSRF

Toda petición humana que no sea `GET` o `HEAD`, incluidas entrar y registrarse, exige una cabecera `Origin` idéntica al origen de `PUBLIC_BASE_URL`. Si falta o difiere: 403 `origin_rejected`. Un solo hook de Fastify lo aplica a todo `/api/v1` salvo `/connector/*` y `/webhooks/*`, que no aceptan cookies.

Además, la API solo acepta cuerpos `application/json` (hay que quitar el parser de `text/plain` de Fastify) y no activa CORS. Ningún `GET` cambia estado. No hace falta un token CSRF.

### 4. Mismo origen

Web y API comparten origen (ADR-004). El proxy envía `/api/*` a la API. En desarrollo lo hace un rewrite de Next.js, así que el navegador solo conoce `localhost:3000`. `trustProxy` se configura con la dirección del proxy, nunca con `true`: de ella depende `request.ip`.

### 5. Registro sin correo

No se puede demostrar que alguien controla un correo sin enviar mensajes. **El email es una etiqueta, no una identidad verificada**: `email_verified` queda en `false` y nada se autoriza por él.

| `REGISTRATION_MODE` | Quién puede registrarse |
|---|---|
| `invite_only` (por defecto) | Quien presente el token de una invitación pendiente para ese mismo correo |
| `open` | Cualquiera |

Consecuencias directas:

- **No existe ninguna ruta que muestre invitaciones por correo.** Quien registre antes un correo ajeno no puede ver ni aceptar su invitación, porque le falta el token.
- En `open` sí puede ocupar ese correo. El afectado recibe `email_taken` y lo resuelve el operador con un enlace de restablecimiento, que cierra las sesiones del ocupante.
- Quien crea una invitación conoce el enlace y podría registrarse con ese correo. La interfaz no debe presentar el correo como verificado.

**Comandos del operador**, en el servidor y sin ruta HTTP:

| Comando | Qué hace |
|---|---|
| `create-organization --name --slug --owner-email` | Crea la organización, su cursor de eventos y una invitación de `owner` con `invited_by` nulo. Imprime el enlace. Así entra la primera persona |
| `reset-password --email` | Imprime un enlace de un solo uso válido durante 1 hora |

`sendResetPassword` solo se define en la instancia del comando. La instancia web acepta el token una vez ✔ pero no puede emitirlo ✔.

### 6. Invitaciones

- Token de 32 bytes aleatorios en base64url. Se guarda su SHA-256 en hexadecimal. Caduca a las 72 horas (constante).
- El enlace es `<PUBLIC_BASE_URL>/invite#<token>` y se muestra **una vez** a quien invita, que lo envía por el medio que quiera. El fragmento no llega al servidor ni a sus registros. La página lo borra de la barra de direcciones al leerlo.
- Una pendiente por organización y correo. Volver a invitar revoca la anterior en la misma transacción.
- Un `admin` no puede crear, sustituir ni revocar una invitación de `owner`.
- Aceptar exige sesión, token y que coincida el correo.

El canje es una transacción:

```sql
-- 1. Sin bloquear: localizar la organización.
SELECT org_id FROM invitations WHERE token_hash = $hash;
-- 2. Serializar los cambios de membresía.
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

Si ya era miembro por otra vía: 409 `already_member`, y la transacción se deshace.

### 7. Organizaciones, roles y membresías

**Organización.** Cualquier usuario con sesión puede crear una y queda como `owner`. Se crean a la vez la organización, su membresía y su fila en `org_event_cursors`. El `slug` es único en la instancia, de 3 a 48 caracteres y no cambia en el MVP. Solo sirve para las URL de la web, que lo resuelve con `GET /organizations`. La API usa siempre `orgId`.

**Autorización.** En cada petición: sesión → membresía en `:orgId` → rol → recurso de esa organización. Sin membresía, 404. Con membresía pero sin rol suficiente, 403. El detalle por ruta está en [rest.md](../protocol/rest.md).

Toda mutación vuelve a leer la membresía **dentro de su transacción**, con `FOR SHARE`. Una expulsión o un cambio de rol simultáneos esperan o se ven; no se cuelan.

**Gestión de roles.** La tabla es `MANAGEABLE_ROLES`, en `packages/protocol`: un `owner` gestiona cualquier rol; un `admin`, todos menos `owner`; los demás, ninguno. Deben estar permitidos tanto el rol actual de la otra persona como el nuevo. Nadie puede subir su propio rol.

**Último `owner`.** Aceptar una invitación, cambiar un rol, expulsar y salir bloquean primero la fila de la organización (`FOR NO KEY UPDATE`, que no estorba a las FK) y después cuentan. Quitar o degradar al último responde 409 `last_owner`. Dos `owner` que salen a la vez: uno sale, el otro recibe el error ✔.

**Expulsar o salir**, en una sola transacción:

1. Bloquea la organización y las membresías afectadas. Comprueba rol y último `owner`.
2. Revoca las invitaciones pendientes que creó. Si no, podría volver a entrar con una de ellas.
3. Pasa **todas** sus tareas, también las archivadas, a `reassignTasksTo` o a nadie. Cada una sube de versión y emite `task.updated`.
4. Revoca sus hosts en esta organización y las credenciales de estos.
5. Anula los comandos que aún no han empezado, tanto los dirigidos a sus hosts como los que pidió en hosts ajenos: `queued`, `leased` y `acknowledged` pasan a `expired`. Si era un `launch_agent`, su run pasa a `CANCELLED` desde `QUEUED` y a `EXPIRED` desde `DISPATCHED`. Un comando `executing` no se toca: al vencer su lease quedará `unknown` (ADR-009).
6. Anula sus códigos de emparejamiento (DEV-009) y concesiones (DEV-013).
7. Borra la membresía, escribe la auditoría y emite los eventos.

DEV-005 implementa los pasos sobre las tablas que ya existen. DEV-009 y DEV-013 añaden el paso 6 a **esa misma función**, no a otra.

Pasar a alguien a `viewer` ejecuta los pasos 2, 4, 5 y 6; conserva sus tareas: un viewer no puede invitar, tener hosts ni pedir acciones, y tampoco podría revocar su propio host después (§13.2).

**Orden de bloqueo** para todas las transacciones: organización → membresías (por `user_id`) → invitaciones → proyecto → columnas (por `id`) → tareas (por `id`) → hosts → runs → comandos → cursor. Asignar una tarea bloquea antes la membresía del responsable. Ante un `40P01`, la API repite la transacción una vez.

### 8. Límite de peticiones

Lo aplica Fastify, con contador en memoria. Candidato: `@fastify/rate-limit` 11.3.1 (MIT), **sin probar todavía**. Al superarlo, 429 `rate_limited` con `Retry-After`. El límite por organización se cuenta después de comprobar el rol: si no, alguien de fuera podría agotarlo.

| Ruta | Límite inicial |
|---|---|
| `auth/sign-in` | 10/min por IP y 30 cada 15 min por correo |
| `auth/register`, `auth/reset-password`, `auth/change-password` | 5/min por IP |
| `invitations/preview`, `invitations/accept` | 10/min por IP |
| Crear invitaciones | 30/hora por organización |
| Crear organizaciones | 10/hora por usuario |
| Resto de mutaciones | 120/min por usuario |
| Abrir el flujo de eventos | 30/min por usuario |

### 9. Revocación y SSE

| Qué ocurre | Efecto en peticiones | Efecto en SSE |
|---|---|---|
| Salir, cerrar todas las sesiones o restablecer la contraseña | Inmediato | ≤ 5 s |
| Cambiar la contraseña | Cierra todas las sesiones y crea otra para este navegador ✔ | El flujo se corta y reconecta con la cookie nueva |
| Expulsión | Inmediato | ≤ 5 s |
| Cambio de rol | Inmediato | El flujo sigue: todos los roles reciben los mismos eventos |

El proceso guarda, por cada flujo abierto, el id de la sesión, el usuario y la organización. Cada 3 s hace **una** consulta para todos los flujos, que comprueba que la sesión existe y no ha caducado y que la membresía sigue, y cierra los que fallan. No usa `getSession`, porque renovaría sesiones abandonadas en una pestaña.

Si la consulta falla dos veces seguidas, se cierran todos: sin poder comprobar el permiso no se emite. Al reconectar, el navegador recibe 401 o 404, y `EventSource` deja de intentarlo.

### Diferencias con PROJECT.md

- §13.2 solo prohíbe a un admin quitar al **último** owner. Aquí un admin no gestiona a ningún owner: si pudiera, bastaría con dejar solo a uno.
- §13.2 no dice quién gestiona proyectos y columnas. Se reserva a owner y admin.
- §6.1 no incluye las columnas que se piden abajo.
- §9.2 no incluye los eventos `member.changed`, `project.created` y `project.updated`. Sin ellos, otra pestaña no sabría que cambió la estructura del tablero.

## Cambios de esquema para database-engineer

Una migración nueva. Cada restricción lleva su caso en `constraints.test.ts`.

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
| `invitations` | `CHECK ((accepted_at IS NULL) = (accepted_by IS NULL))`, `CHECK (accepted_at IS NULL OR revoked_at IS NULL)`, `CHECK (token_hash ~ '^[0-9a-f]{64}$')` |
| `invitations` | Índice único parcial `(org_id, lower(email)) WHERE accepted_at IS NULL AND revoked_at IS NULL`. Una caducada sigue ocupando el sitio hasta que se revoca o se sustituye, porque un índice no puede usar `now()` |
| `projects` | `version integer NOT NULL DEFAULT 1`, `CHECK (version > 0)`. Cubre el proyecto y sus columnas |

**En `src/states.ts`:** `MEMBER_ROLES` y `TASK_PRIORITIES` ahora vienen de `@crewboard/protocol`. Hay que borrar las copias.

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
| Exigir SMTP | Complica la primera instalación. Podrá ser opcional y entonces habilitar `email_verified` |
| Token CSRF | `Origin` y `SameSite` cubren el caso con mismo origen y sin CORS |
| Límite de peticiones en PostgreSQL o Redis | Hay un solo proceso de API |

## Consecuencias

- A favor: una dependencia acotada a identidad. Las reglas de organización viven en SQL propio, con sus eventos y su auditoría.
- En contra: sin correo, recuperar una contraseña requiere al operador.
- En contra: en `invite_only`, cualquier usuario puede crear una organización e invitar, así que puede traer a otras personas a la instancia.
- En contra: el hash es scrypt con N=16384, r=16, p=1 (leído en el código), por debajo de lo que recomienda OWASP para scrypt. Lo compensan en parte los 12 caracteres mínimos y el límite de intentos. Cambiarlo es posible con `emailAndPassword.password`, pero obliga a convivir con los hashes antiguos.
- En contra: 30 intentos por correo permiten molestar a alguien impidiéndole entrar un rato. No afecta a sus sesiones abiertas.
- El contador de peticiones se reinicia con la API y no se comparte entre procesos.
- Better Auth publica parches a menudo. Cada actualización repite las pruebas de abajo, porque parte del diseño depende de su comportamiento interno.
- Las licencias de sus dependencias en la prueba son MIT, ISC, BSD-3-Clause y Apache-2.0, admitidas por ADR-007. Ninguna trae scripts de instalación.

**Se revisa si** hace falta más de un proceso de API, OAuth o SSO, correo verificado, o segundo factor.

## Cómo se comprobará

En DEV-005, con PostgreSQL real y a través de HTTP:

1. **Aceptación de §17:** el operador crea la organización; Ana entra con su enlace, invita a Pablo y Pablo entra con el suyo. Repetir cualquiera de los enlaces con otra cuenta da 404.
2. Ocho canjes simultáneos crean una membresía. Si falla su `INSERT`, la invitación sigue pendiente.
3. Token caducado, revocado o inventado: 404 idéntico. El id de la invitación en lugar del token: 400. Otro correo: 403.
4. Un usuario que registró antes el correo invitado no puede aceptar sin el token, ni descubrir la invitación.
5. Un admin no puede invitar, ascender, degradar, expulsar ni revocar invitaciones de `owner`. Nadie se asciende.
6. Dos `owner` que salen o se degradan a la vez: queda uno.
7. Al expulsar: tareas reasignadas con versión y evento, invitaciones, hosts y credenciales revocados, comandos sin empezar `expired` y `executing` intacto. Un fallo en el último paso no deja nada a medias.
8. Asignar una tarea a alguien mientras se le expulsa termina en asignación seguida de reasignación, o en `assignee_not_member`. Nunca en 500.
9. Una prueba recorre **todas** las rutas registradas en Fastify: cada mutación humana sin `Origin`, o con otro, da 403; cada ruta con `:orgId` da 404 a quien no es miembro y 401 sin sesión.
10. Un token de dispositivo no sirve en rutas humanas, ni una cookie en `/connector/*`.
11. Sesión cerrada, contraseña restablecida y expulsión: la petición siguiente falla. En DEV-008, el flujo SSE se corta en ≤ 5 s, también si la comprobación no puede leer la base de datos.
12. Pasado `updateAge`, la respuesta incluye `Set-Cookie`.
13. `X-Forwarded-For` y `X-Crewboard-Client-Ip` enviados por el cliente no cambian la IP usada en el límite.
14. Ni los registros ni las respuestas contienen contraseñas, tokens o cookies, salvo `acceptUrl` al crear la invitación.
15. Con la versión instalada: el token de sesión sin firma no autentica, y las columnas de OAuth siguen vacías.
