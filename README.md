# Crewboard

Kanban colaborativo, open source y self-hostable para equipos cuyos agentes de programación corren en máquinas distintas. Un servidor central coordina; un conector local en cada máquina ejecuta, con su propia política. Orca es la primera integración, no la única.

> **Estado: experimental, fase 0.** Solo existe el esqueleto del monorepo. No hay Kanban, API, base de datos ni conector funcionales.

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
| `infra/`                                                | Compose para desarrollo                                        |

## Instalación para desarrollo

Requisitos: Git, Node.js 24 o superior (versión de referencia en [`.node-version`](.node-version)) y pnpm 10.26.

```sh
git clone <url-del-repositorio>
cd <repositorio>
pnpm install --frozen-lockfile
pnpm check
```

`pnpm dev` arranca la web en <http://localhost:3000> (hoy, una página vacía).

### PostgreSQL local

Todavía ningún código usa la base de datos. Con Docker y Compose:

```sh
cp .env.example .env
docker compose --env-file .env -f infra/compose.yaml up -d postgres
```

`--env-file .env` es necesario: Compose busca el `.env` junto a `compose.yaml`, no en la raíz. Si ya tienes un PostgreSQL local en el puerto 5432, define `POSTGRES_PORT=5433`. Las variables de ejemplo están en [`.env.example`](.env.example).

## Comandos

| Comando                             | Qué hace                                                                                             |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `pnpm check`                        | Formato, lint, tipos, tests y build                                                                  |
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
