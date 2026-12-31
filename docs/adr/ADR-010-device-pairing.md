# ADR-010: Emparejamiento y credencial de dispositivo

- **Estado:** aceptado. Decidido por el arquitecto en ausencia del usuario, que delegó las decisiones; todas se pueden revisar
- **Fecha:** 2026-12-31
- **Referencias:** PROJECT.md §8.3, §8.4, §13, §17 (DEV-009); ADR-002, ADR-004, ADR-009; [rutas humanas](../protocol/rest.md), [rutas del conector](../protocol/README.md)

El encargo lo llamaba ADR-003, pero ese número ya es de PostgreSQL y §18 reserva el 006 y el 008. Como ADR-009, añade un número a la lista.

## Contexto

Un conector debe demostrar en cada llamada a qué host y organización pertenece, sin usar la sesión de una persona. Hay que decidir cómo obtiene su credencial, cuánto dura, cómo se renueva y cómo se retira. `hosts` y `host_credentials` ya existen, con caducidad obligatoria; los códigos no.

## Decisión

### 1. Código de un solo uso

- 12 caracteres aleatorios de base32 de Crockford (60 bits): `7K3M-Q9TX-2BHD`. Cada uno sale de `randomBytes` con `byte & 31`, sin sesgo.
- `PairingCodeSchema` normaliza lo tecleado. El servidor guarda el SHA-256 del valor ya normalizado, **con guiones**.
- Caduca a los **10 minutos**. Se muestra una vez.
- **Uno por persona y organización**: pedir otro sustituye al anterior. No hay ruta para anularlo.
- Canjearlo **borra la fila**. Usado, caducado, sustituido o inventado dan el mismo 404 `pairing_code_invalid`.

### 2. Canje: `POST /connector/pair`

Sin sesión ni token: autoriza el código. En una transacción:

1. Busca el código por su hash, sin bloquear, para saber organización y persona.
2. Bloquea la organización y la membresía. Si ya no es `member` o superior, `pairing_code_invalid`.
3. `DELETE … WHERE code_hash = $1 AND expires_at > now() RETURNING`. Sin fila, `pairing_code_invalid`. De dos canjes simultáneos, solo uno la obtiene.
4. Con `LIMITS.hostsPerOrganization` hosts sin revocar, 409 `limit_reached`. Todo se deshace y el código sigue sirviendo.
5. Crea el host, a nombre de quien pidió el código, y su credencial. Escribe la auditoría `host.paired` y emite `host.status.changed` (`offline`, `lastSeenAt: null`).

**Si se pierde la respuesta**, nadie tiene el token y queda un host que nunca se conecta. Se pide otro código y ese host se revoca en la web. El conector no reintenta el canje solo.

La respuesta incluye los nombres de la organización y del dueño, y el conector los muestra: así se nota que el código era de otra persona.

### 3. Token de dispositivo

- `cbd_` más 32 bytes aleatorios en base64url. Se guarda el SHA-256 del texto completo. El prefijo lo distingue de un hash y permite detectarlo en un escáner de secretos.
- Viaja solo en `Authorization: Bearer`. Nunca en la URL ni en el registro.
- Vale **90 días**. El conector lo rota cada **30** (`rotateAfterSeconds: 2592000`).

**En cada llamada**, el servidor valida el formato, busca el hash y exige `hosts.revoked_at`, `host_credentials.revoked_at` nulos y `expires_at` futuro. Cualquier fallo da 401 `unauthenticated`, sin decir cuál. Si no pudo comprobarlo, 503 o 500, **nunca 401**: un 401 detiene el conector.

**Toda escritura** bloquea la fila del host y repite esa comprobación dentro de su transacción. Así, nada se guarda después de confirmar una revocación.

Un token no sirve en rutas humanas, que solo leen la cookie, ni una cookie en `/connector/*`, que solo lee `Authorization`.

### 4. Rotación: `POST /connector/rotate`

Con el host bloqueado, revoca las credenciales vivas distintas de la que llama, crea otra y escribe `host.token_rotated`. **La anterior sigue sirviendo hasta el primer heartbeat con la nueva**, que revoca las del host con `created_at` anterior al suyo. La comparación se hace en SQL: una fecha de JavaScript pierde los microsegundos.

- Si se pierde la respuesta, el conector repite con el token que ya tiene.
- El conector guarda el token nuevo en disco antes de usarlo.
- El plazo se comprueba al enviar cada heartbeat. Un `setTimeout` de 30 días desborda y se dispara al momento.
- Un token robado deja de servir cuando el conector legítimo rota. Si rota antes el ladrón, el legítimo recibe 401 y su aviso pide revocar el host.
- Una máquina apagada más de 90 días se vuelve a emparejar.

### 5. Revocación

| Quién | Cómo |
|---|---|
| El dueño, un admin o un owner | `POST /organizations/:orgId/hosts/:hostId/revoke` |
| El propio conector | `POST /connector/unpair` |
| Expulsar, salir o pasar a `viewer` | ADR-002, punto 7. El paso 6 borra además su código |
| El operador | `revoke-all-hosts` |

Todas usan **una misma función**, extraída de `revokeHostsAndCommands`: revoca host y credenciales, pasa a `expired` los comandos sin empezar de ese host, con sus runs, y escribe auditoría y eventos como en ADR-002. Un host revocado no vuelve: se empareja de nuevo y es otro host. Revocar **no detiene** los agentes de esa máquina, y la web lo dice.

`revoke-all-hosts` es un comando del operador, con `actor_kind = 'system'`. Tras restaurar un backup reviven hosts revocados, así que se ejecuta con la API parada, después de `revoke-all-sessions`, salvo que conste que no se revocó ninguno desde la copia. Ambos borran además todos los códigos.

### 6. Latido y estado

- El conector envía un heartbeat cada `HEARTBEAT_INTERVAL_SECONDS` (15 s).
- **Offline se calcula al leer**, con el reloj de PostgreSQL: sin latido en `DEVICE_OFFLINE_AFTER_SECONDS` (45 por defecto, de 30 a 3600) o sin ninguno todavía.
- El latido que devuelve un host a online emite `host.status.changed`. Los demás no emiten nada.
- **Pasar a offline no emite evento** en DEV-009. La web repite `GET /hosts` cada 15 s con la página visible. DEV-012 decide si hace falta más.
- Un host que sumaría más de `LIMITS.adaptersPerHost` adaptadores registrados recibe 409 `limit_reached` y no se guarda nada. Sin ese tope, inventar tipos haría crecer la tabla y rompería la lista de toda la organización.

### 7. Límites de peticiones

| Ruta | Límite |
|---|---|
| `POST /connector/pair` | 10/min por IP. Cuerpo hasta `LIMITS.webBodyBytes` |
| Crear un código | 20/hora por persona |
| `POST /connector/rotate` | 10/hora por host |
| Todo `/connector/*` con token | 300/min por host, en un solo contador |
| `GET /hosts` y revocar | Los de lecturas y mutaciones de ADR-002 |

### 8. Qué guarda el conector y dónde

Un archivo, `credentials.json`: `version`, `server`, `orgId`, `hostId`, `deviceToken` y `rotateAt`. Sin correo ni código. Un emparejamiento por carpeta.

| Sistema | Carpeta |
|---|---|
| Windows | `%LOCALAPPDATA%\crewboard` |
| macOS | `~/Library/Application Support/crewboard` |
| Linux | `$XDG_CONFIG_HOME/crewboard`, o `~/.config/crewboard` |

`CREWBOARD_HOME` la cambia, para pruebas y servicios.

- **POSIX:** carpeta `0700` y archivo `0600`. Si el grupo u otros pueden leerlo, el conector no arranca y dice cómo corregirlo.
- **Windows:** `icacls <carpeta> /inheritance:r /grant:r *<SID>:(OI)(CI)F`, con `execFile`. **Heredar los permisos no basta**: en la máquina de desarrollo `%LOCALAPPDATA%` concede lectura a otro grupo local, y la orden lo quita también de los archivos creados después ✔ (2026-12-31).
- Se escribe en un archivo temporal de la misma carpeta y se renombra.
- La carpeta se prepara **antes** de canjear el código. Si falla, no se empareja.

El archivo no protege frente a otro proceso del mismo usuario, **incluidos sus agentes**, y `pair` lo avisa. El almacén del sistema tampoco lo evita en general.

### 9. Comandos del conector en DEV-009

| Comando | Qué hace |
|---|---|
| `crewboard pair --server <origen> [--label <nombre>]` | Pide el código por la terminal o lo lee de la entrada estándar. No hay opción `--code`: quedaría en el historial. Sin `--label` usa el nombre del equipo y lo muestra. Si ya hay credencial, se niega |
| `crewboard start` | En primer plano. Envía heartbeats en modo `monitor`, con `adapters: []` hasta DEV-010, y rota |
| `crewboard unpair` | Llama a `/connector/unpair` y borra la credencial. Un 401 cuenta como hecho. Sin conexión, la borra igual y avisa de que hay que revocar el host en la web |

- El servidor es un origen `https`; `http` solo con localhost. No se siguen redirecciones (`redirect: 'error'`) ni hay opción para saltarse el certificado: el token no debe llegar a otro sitio.
- Si no puede guardar la credencial tras el canje, llama a `/connector/unpair` con el token que tiene en memoria y termina con error.
- Solo un 401 con código `unauthenticated` detiene el conector. **No borra la credencial**: explica que hay que hacer `unpair` y `pair`, y revocar el host anterior si nadie lo hizo. Los demás errores siguen la espera creciente de ADR-004.

### Diferencias con PROJECT.md

- §8.3 pide el almacén seguro del sistema. Se usa un archivo privado en todos los casos: evita una dependencia nativa en tres sistemas.
- §8.3 dice que el conector genera una identidad local. No la genera: la identidad es el `hostId` que da el servidor.
- §14.2 incluye `DEVICE_HEARTBEAT_SECONDS`. Se retira: una variable del servidor no llega al conector.

## Migración para database-engineer

Una sola, `0003`. `hosts` y `host_credentials` bastan salvo por `mode`.

| Tabla | Cambio |
|---|---|
| `pairing_codes` (nueva, `pairingCodes`) | `org_id uuid NOT NULL`, `user_id uuid NOT NULL`, `code_hash text NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `expires_at timestamptz NOT NULL` |
| `pairing_codes` | `PRIMARY KEY (org_id, user_id)`; `UNIQUE (code_hash)`, global porque se busca antes de conocer la organización; `CHECK` de `code_hash` con `SHA256_HEX` |
| `pairing_codes` | FK `(org_id, user_id)` a `organization_members`, sin cascada: si se olvida borrar el código, expulsar falla en vez de dejarlo vivo |
| `hosts` | `mode text` nulo, con `CHECK (mode IN ('monitor', 'control'))` y los valores de `HostModeSchema` |

No hacen falta más índices ni una tarea de limpieza: hay como mucho un código por membresía. Cada restricción lleva su caso en `constraints.test.ts`.

**Orden de bloqueo:** los códigos van detrás de las invitaciones (ADR-002, punto 7).

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| El conector muestra el código y la persona lo aprueba en la web (RFC 8628) | Una ruta pública más, sondeo y estados. Además facilita que alguien apruebe el equipo de otro |
| Token de acceso corto más uno de renovación | Dos secretos y más fallos posibles. Cada llamada ya consulta la base de datos, así que revocar es inmediato |
| Token sin caducidad | §13.1 pide caducidad, y uno robado serviría siempre |
| Rotación que invalida el anterior al instante | Una respuesta perdida dejaría fuera al conector |
| Par de claves, mTLS o JWT | Más piezas, sin ventaja con TLS y un solo servidor |
| Marcar el código como usado en vez de borrarlo | Obliga a limpiar. La auditoría ya guarda el emparejamiento |

## Consecuencias

- Revocar vale desde la siguiente petición. Una espera de `commands/next` abierta debe repetir la comprobación antes de arrendar (DEV-014).
- Quien lea el archivo suplanta al host hasta la siguiente rotación o la revocación. No obtiene acceso a rutas humanas ni a otros hosts.
- Quien vea un código en sus 10 minutos puede añadir un host a nombre de esa persona. Aparece en la lista y en la auditoría.
- Restablecer una contraseña no revoca hosts (ADR-002). La página de hosts lo recuerda, y también la guía del operador.

**Se revisa si** hace falta usar el conector en equipos compartidos, o si los límites molestan con muchos conectores tras una misma IP.

## Cómo se comprobará

**API**, contra PostgreSQL:

1. Un código sirve una vez; dos canjes simultáneos crean un solo host. Caducado, sustituido, usado e inventado responden igual.
2. Un `viewer` no crea códigos. Expulsar, salir o pasar a `viewer` impide canjear el suyo, también si ocurre a la vez que el canje: nunca queda un host activo de quien ya no es miembro.
3. En la base de datos, la auditoría, los eventos y el registro no aparecen el código ni el token, tampoco si falla la consulta.
4. Prueba 13 de ADR-002: un token en cada ruta humana da 401; una cookie en cada ruta `/connector/*`, también.
5. Token mal formado, inventado, caducado, con credencial revocada o con host revocado: 401. Con la base de datos caída: 503.
6. Revocar mientras espera un heartbeat: responde 401 y no cambia nada.
7. Rotar: el anterior sirve hasta el primer heartbeat con el nuevo, y después da 401. Rotar dos veces sin usar el nuevo deja vivos solo el que llama y el último.
8. Revocar: el dueño sí; otro `member`, 403; un admin, sí; alguien de otra organización, 404. Dos veces, 204 sin otro evento. Los comandos `queued`, `leased` y `acknowledged` pasan a `expired`; uno `executing` no cambia.
9. Con el límite de hosts alcanzado, 409 y el mismo código sirve tras revocar uno. El adaptador que supera el máximo da 409 y no cambia nada.
10. Con el reloj adelantado en la fila, el host pasa a `offline` sin evento; el siguiente heartbeat lo devuelve a `online` con uno solo.
11. `revoke-all-hosts` revoca todos los hosts de todas las organizaciones y borra los códigos.

**Conector**, en Windows y Linux (CI):

12. `pair` se niega si ya hay credencial, si el servidor es `http` y no es localhost, o si no puede proteger la carpeta, y en ningún caso envía el código.
13. El archivo queda con permisos solo del usuario, comprobados con `stat` o `icacls`.
14. Una redirección no recibe el token.
15. Un 401 detiene `start` sin borrar nada; un 503, un 429 o un 401 de un proxy, no lo detienen.
16. Perder la respuesta de `rotate` no deja fuera al conector.
17. `unpair` sin conexión borra la credencial y avisa.
