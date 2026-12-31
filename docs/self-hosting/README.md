# Instalar Crewboard en tu servidor

> **Experimental.** Las revisiones de seguridad y QA están [pendientes](../pendiente-qa-seguridad.md): no lo uses todavía con personas ni equipos reales.

## Qué se despliega

`infra/compose.prod.yaml` levanta:

| Servicio        | Función                                        | Puertos publicados |
| --------------- | ---------------------------------------------- | ------------------ |
| `reverse-proxy` | Caddy: TLS; `/api/*` a la API, el resto a web  | 80 y 443           |
| `web`           | Interfaz (Next.js)                             | ninguno            |
| `api`           | API y flujo de eventos (SSE, sin bufering)     | ninguno            |
| `postgres`      | Datos, en una red sin salida                   | ninguno            |
| `migrator`      | Aplica las migraciones antes de la API y acaba | ninguno            |
| `db-roles`, `db-grants` | Crean los roles de la base y sus permisos, y acaban | ninguno |

Las imágenes `web` y `api` se construyen en tu servidor desde el código; no se publican en ningún registro. La API y la web se ejecutan sin privilegios.

## Requisitos

- Git y Docker con Compose. No hace falta Node.js en el servidor.
- Un dominio que apunte al servidor y los puertos 80 y 443 abiertos: Caddy obtiene el certificado solo. Con `https://localhost` usa una autoridad local, válida solo para probar.
- Orientativo para una beta pequeña: 2 vCPU, 4 GB de RAM y 20–40 GB de disco. No está medido.

## Instalar

1. Obtén una versión concreta:

   ```sh
   git clone <url-del-repositorio> crewboard
   cd crewboard
   git checkout <etiqueta-o-commit>
   ```

2. Copia `infra/production.env.example` a `.env.production` y rellena `PUBLIC_BASE_URL`, `POSTGRES_PASSWORD`, `DB_OWNER_PASSWORD`, `DB_APP_PASSWORD` y `AUTH_SECRET`. Genera cada secreto, todos distintos, con:

   ```sh
   docker run --rm node:26.15.1-alpine3.25 node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

   En Linux y macOS, `chmod 600 .env.production`.

3. Construye y arranca:

   ```sh
   docker compose --env-file .env.production -f infra/compose.prod.yaml up -d --build --wait
   ```

4. Comprueba que `https://tu-dominio/login` carga y que `https://tu-dominio/api/v1/me` responde 401.

Si algo falla, `docker compose --env-file .env.production -f infra/compose.prod.yaml logs db-roles migrator db-grants api reverse-proxy`. La API no arranca con una configuración insegura y dice qué variable falla.

### Variables

| Variable                       | Obligatoria | Por defecto   | Qué es                                                             |
| ------------------------------ | ----------- | ------------- | ------------------------------------------------------------------ |
| `PUBLIC_BASE_URL`              | sí          | —             | Origen público, sin ruta, puerto ni barra final                    |
| `POSTGRES_PASSWORD`            | sí          | —             | Superusuario, solo para administrar. Se fija al crear el volumen   |
| `DB_OWNER_PASSWORD`            | sí          | —             | Rol de las migraciones. Solo letras, dígitos, `-` y `_`            |
| `DB_APP_PASSWORD`              | sí          | —             | Rol de la API. Mismos caracteres                                   |
| `AUTH_SECRET`                  | sí          | —             | Al menos 32 caracteres aleatorios                                  |
| `CREWBOARD_VERSION`            | no          | `0.0.0`       | Etiqueta de las imágenes que construyes                            |
| `REGISTRATION_MODE`            | no          | `invite_only` | `invite_only` u `open`                                             |
| `DEVICE_OFFLINE_AFTER_SECONDS` | no          | `45`          | Sin latido en ese tiempo, un host figura offline (30–3600)         |
| `LOG_LEVEL`                    | no          | `info`        | `fatal`, `error`, `warn`, `info`, `debug`, `trace` o `silent`      |
| `EVENT_RETENTION_DAYS`         | no          | `30`          | Días que se guardan los eventos (máximo un millón por organización) |
| `HTTP_PORT` / `HTTPS_PORT`     | no          | `80` / `443`  | Puertos del servidor anfitrión                                     |
| `GITHUB_HOST`                  | no          | `github.com`  | Host de los repositorios que envían el webhook                     |
| `GITHUB_WEBHOOK_KEY`           | no          | vacío         | Clave del webhook de GitHub; sin ella, desactivado                 |
| `CREWBOARD_NETWORK_PREFIX`     | no          | `172.30.250`  | Red interna `/24`; la `.2` es el proxy, el único en que confía la API |

### Roles de la base de datos

| Rol               | Quién lo usa            | Qué puede                                                        |
| ----------------- | ----------------------- | ---------------------------------------------------------------- |
| `crewboard`       | Tú (copias) y `db-roles` | Superusuario; ni la API ni el migrador entran con él             |
| `crewboard_owner` | `migrator`              | Dueño de la base y del esquema; no es superusuario               |
| `crewboard_app`   | `api`                   | Leer y escribir filas; no cambia el esquema ni modifica ni borra la auditoría |

`infra/postgres/roles.sql` los crea y reaplica los permisos en cada `up`.

### Solo IPv4

Los puertos 80 y 443 se publican solo en IPv4: la red del proxy no tiene IPv6 y los clientes IPv6 llegarían todos con la IP de la pasarela, compartiendo un único límite de intentos. **No publiques un registro AAAA** para el dominio; quien solo tenga IPv6 no podrá conectar.

Si pones otro proxy o un CDN delante de Caddy, todos los clientes compartirán su límite de peticiones hasta que configures en Caddy los `trusted_proxies` de ese servicio.

## Primera organización

Solo el operador puede crearla. El comando imprime un enlace de invitación de un solo uso:

```sh
docker compose --env-file .env.production -f infra/compose.prod.yaml exec api node dist/operator-cli.js create-organization --name "Mi equipo" --slug mi-equipo --owner-email tu@correo.example
```

Usa `exec` para este comando y para `reset-password`: con `run`, el enlace quedaría en el registro del contenedor. Abre el enlace, regístrate con ese correo y acepta; desde la web invitas a los demás. El resto de comandos está en [`apps/api/README.md`](../../apps/api/README.md#comandos-del-operador).

## Conector: instalar y emparejar

En cada ordenador donde corran agentes (no en el servidor). Requiere Git, Node.js 24 o superior y pnpm 10.26; todavía no hay paquete publicado.

```sh
git clone <url-del-repositorio> crewboard
cd crewboard
git checkout <la-misma-versión-que-el-servidor>
pnpm install --frozen-lockfile
pnpm turbo run build --filter=@crewboard/connector
```

En la web, en la página de hosts de tu organización, pide un código de emparejamiento. Después:

```sh
node apps/connector/dist/cli.js pair --server https://tu-dominio
node apps/connector/dist/cli.js orca <ruta-completa-de-orca>
node apps/connector/dist/cli.js repositories add <ruta-completa-del-repositorio> --ref <nombre>
node apps/connector/dist/cli.js start
```

No se publica nada hasta configurar Orca y al menos un repositorio. El conector solo observa: para que acepte órdenes hacen falta `start --control` y permisos dados en la propia máquina (ver «Control remoto» en su README), y con Orca todavía no se pueden lanzar agentes. Credencial, datos enviados y resto de comandos: [`apps/connector/README.md`](../../apps/connector/README.md).

El conector exige `https` salvo en `localhost`. Para probar contra `https://localhost`, exporta el certificado de Caddy y señálalo con la variable de entorno `NODE_EXTRA_CA_CERTS`:

```sh
docker compose --env-file .env.production -f infra/compose.prod.yaml cp reverse-proxy:/data/caddy/pki/authorities/local/root.crt caddy-root.crt
```

## Copia de seguridad

La copia se hace dentro del contenedor y se extrae con `cp`: redirigir la salida en PowerShell corrompe el archivo.

```sh
docker compose --env-file .env.production -f infra/compose.prod.yaml exec postgres pg_dump -U crewboard -d crewboard -Fc -f /tmp/crewboard.dump
docker compose --env-file .env.production -f infra/compose.prod.yaml cp postgres:/tmp/crewboard.dump ./crewboard-AAAA-MM-DD.dump
docker compose --env-file .env.production -f infra/compose.prod.yaml exec postgres rm /tmp/crewboard.dump
```

Programa la copia, guárdala cifrada fuera del servidor y **separada de `.env.production`**: quien tenga la base de datos y `AUTH_SECRET` puede suplantar sesiones. Ensaya la restauración de vez en cuando.

## Restaurar

Borra la base actual. La API debe seguir parada hasta revocar sesiones y hosts: si no, lo que retiraste después de la copia volvería a valer durante ese rato.

```sh
docker compose --env-file .env.production -f infra/compose.prod.yaml stop reverse-proxy web api
docker compose --env-file .env.production -f infra/compose.prod.yaml cp ./crewboard-AAAA-MM-DD.dump postgres:/tmp/restore.dump
docker compose --env-file .env.production -f infra/compose.prod.yaml exec postgres dropdb -U crewboard --force crewboard
docker compose --env-file .env.production -f infra/compose.prod.yaml exec postgres createdb -U crewboard -O crewboard_owner crewboard
docker compose --env-file .env.production -f infra/compose.prod.yaml exec postgres pg_restore -U crewboard -d crewboard --exit-on-error /tmp/restore.dump
docker compose --env-file .env.production -f infra/compose.prod.yaml exec postgres rm /tmp/restore.dump
docker compose --env-file .env.production -f infra/compose.prod.yaml run --rm db-roles
docker compose --env-file .env.production -f infra/compose.prod.yaml run --rm migrator
docker compose --env-file .env.production -f infra/compose.prod.yaml run --rm db-grants
docker compose --env-file .env.production -f infra/compose.prod.yaml run --rm api node dist/operator-cli.js revoke-all-sessions
docker compose --env-file .env.production -f infra/compose.prod.yaml run --rm api node dist/operator-cli.js revoke-all-hosts
docker compose --env-file .env.production -f infra/compose.prod.yaml up -d --wait
```

Puedes omitir `revoke-all-hosts` solo si consta que no se revocó ningún host desde la copia. Si lo ejecutas, hay que volver a emparejar cada máquina.

Restaurar devuelve todo al momento de la copia. Revisa además:

| Revive                                                           | Qué hacer                                                         |
| ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| Miembros expulsados y roles rebajados                            | Repasa miembros y roles de cada organización y repite los cambios |
| Contraseñas antiguas, quizá cambiadas porque alguien las conocía | `reset-password` a quien la cambiara después; en la duda, a todos |
| Hosts revocados y sus credenciales                               | `revoke-all-hosts` antes de arrancar                              |

Las invitaciones pendientes quedan revocadas: vuelve a enviarlas (para una organización sin miembros, `create-organization --reissue`).

## Actualizar

1. Haz una copia de seguridad y lee las notas de la versión sobre migraciones.
2. `git fetch --tags` y `git checkout <versión-nueva>`; cambia `CREWBOARD_VERSION` en `.env.production` para conservar las imágenes anteriores.
3. Para y arranca:

   ```sh
   docker compose --env-file .env.production -f infra/compose.prod.yaml build
   docker compose --env-file .env.production -f infra/compose.prod.yaml stop reverse-proxy web api
   docker compose --env-file .env.production -f infra/compose.prod.yaml up -d --wait
   ```

Las migraciones no se deshacen. Para volver atrás: versión anterior y restauración de la copia.

### Desde una instalación sin roles separados

Si tu `.env.production` no tiene `DB_OWNER_PASSWORD` ni `DB_APP_PASSWORD`, añádelas (generadas como las demás y distintas) después del paso 2 y sigue igual. No cambies `POSTGRES_PASSWORD`. `db-roles` crea los roles y pasa las tablas existentes a `crewboard_owner`; los datos no se tocan. Haz antes la copia del paso 1.

Para volver a la versión anterior no hace falta deshacer nada: sigue entrando como superusuario.

## Límites actuales

- Una sola réplica de la API.
- El healthcheck de la API comprueba que responde, no que alcance la base de datos: todavía no tiene una ruta de salud.
- `down` conserva los datos; **`down -v` borra la base y los certificados**.
