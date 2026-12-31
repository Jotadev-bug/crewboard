# Crewboard

Kanban colaborativo, open source y self-hostable para equipos cuyos agentes de programación corren en máquinas distintas. Un servidor central coordina; un conector local en cada máquina ejecuta, con su propia política. Orca es la primera integración, no la única.

> **Estado: experimental.** Funcionan el Kanban web, la API, la base de datos y el conector, que empareja, publica el inventario de agentes y, con `start --control`, ejecuta órdenes; con Orca no puede lanzar agentes (ADR-005). Se ha probado [en una sola máquina y con agentes simulados](docs/qa/informe-final.md), no con dos máquinas ni con GitHub real, y las correcciones de seguridad no se han vuelto a revisar ([pendientes](docs/pendiente-qa-seguridad.md)): no lo uses todavía con equipos reales.

## Arquitectura

```text
Navegador ── HTTPS ──> Web (Next.js) ──> API (Fastify) ──> PostgreSQL
                                           ^
                     Conector local ───────┘  (HTTPS saliente)
                       └─ Adaptador (Orca) ─ agentes y repositorios locales
```

El diseño completo está en [`PROJECT.md`](PROJECT.md).

| Ruta                                                    | Contenido                                                      |
| ------------------------------------------------------- | -------------------------------------------------------------- |
| `apps/web`                                              | Interfaz Next.js                                               |
| `apps/api`                                              | Backend                                                        |
| `apps/connector`                                        | Conector local (CLI `crewboard`)                               |
| `packages/protocol`                                     | Contratos compartidos                                          |
| `packages/database`                                     | Esquema y migraciones                                          |
| `packages/adapter-core`, `adapter-orca`, `adapter-mock` | Contrato de runtime e implementaciones (`mock`: solo dev/test) |
| `packages/ui`                                           | Componentes reutilizables                                      |
| `infra/`                                                | Compose de desarrollo y de producción                          |

## Instalar en un servidor

[Guía de self-hosting](docs/self-hosting/README.md): Docker Compose con proxy TLS, primera organización, conector, copia y restauración.

## Instalación para desarrollo

Requisitos: Git, Node.js 24 o superior (versión de referencia en [`.node-version`](.node-version)) y pnpm 10.26.

```sh
git clone <url-del-repositorio>
cd <repositorio>
pnpm install --frozen-lockfile
pnpm check
```

Para ver solo la interfaz, con datos simulados y sin base de datos: `pnpm --filter @crewboard/web demo` y abre <http://localhost:3000>.

### Todo en local: web, API y PostgreSQL

1. Copia las variables y pon un `AUTH_SECRET` propio (el de ejemplo se rechaza):

   ```sh
   cp .env.example .env
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

2. PostgreSQL. Con Docker y Compose (`--env-file .env` es necesario: Compose busca el `.env` junto a `compose.yaml`):

   ```sh
   docker compose --env-file .env -f infra/compose.yaml up -d postgres
   ```

   Si ya tienes un PostgreSQL en el puerto 5432, define `POSTGRES_PORT=5433` o apunta `DATABASE_URL` al tuyo.

3. Esquema, build y API (en una terminal):

   ```sh
   pnpm db:migrate
   pnpm build
   pnpm --filter @crewboard/api start
   ```

4. Web (en otra terminal): `pnpm dev`.

5. Crea la primera organización. Solo el operador puede; el comando imprime un enlace de invitación:

   ```sh
   pnpm --filter @crewboard/api operator create-organization --name "Mi equipo" --slug mi-equipo --owner-email tu@correo.example
   ```

Más comandos del operador en [`apps/api/README.md`](apps/api/README.md).

## Comandos

| Comando                             | Qué hace                                                                                             |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `pnpm check`                        | Formato, lint, tipos, tests, build y licencias                                                       |
| `pnpm lint`                         | ESLint                                                                                               |
| `pnpm format` / `pnpm format:check` | Prettier                                                                                             |
| `pnpm typecheck`                    | TypeScript en todo el workspace                                                                      |
| `pnpm test`                         | Vitest                                                                                               |
| `pnpm build`                        | Compila paquetes y apps                                                                              |
| `pnpm dev`                          | Web en modo desarrollo                                                                               |
| `pnpm licenses:check`               | Licencias de dependencias según [ADR-007](docs/adr/ADR-007-mit-license.md); la CI también lo ejecuta |

## Contribuir y seguridad

Ver [`CONTRIBUTING.md`](CONTRIBUTING.md) y [`SECURITY.md`](SECURITY.md).

## Licencia

[MIT](LICENSE).
