# AGENTS.md — Crewboard

Reglas comunes para cualquier agente (Claude Code, Codex, OpenCode) que trabaje en este repositorio.

## Qué es

**Crewboard** (CLI del conector: `crewboard`; paquetes `@crewboard/*`; sustituye al provisional `kanban-agent` de PROJECT.md) es un Kanban colaborativo, open source y self-hostable para equipos cuyos agentes de programación corren en máquinas distintas. Un servidor central coordina; un conector local en cada máquina ejecuta, con su propia política. Orca es la primera integración, no la única.

La fuente de verdad del diseño es `PROJECT.md` (62 KB). **No lo leas entero**: localiza tu sección con el buscador (`^## ` / `^### `) y lee solo esa.

| Tema | Sección |
|---|---|
| Alcance, MVP (F01–F13), fuera de alcance | §2 |
| Arquitectura, stack, estructura del repo | §3, §4, §5 |
| Modelo de datos, integridad, orden de tarjetas | §6 |
| Orca y contrato de adaptadores | §7 |
| Conector, emparejamiento, política local | §8 |
| API, eventos, SSE, idempotencia | §9 |
| Estados de tarea, run y comando | §10 |
| Interfaz web | §11 |
| Git y PR | §12 |
| Seguridad y roles | §13 |
| Instalación y variables de entorno | §14 |
| Pruebas y CI | §15 |
| Roadmap, backlog (DEV-001…021), Definition of Done | §16, §17 |
| Licencia y ADRs | §18 |

## Estado actual (2026-12-31)

Fases 1–2. Hecho: monorepo y CI (DEV-001), spike de Orca (DEV-002), protocolo y contrato de adaptadores (DEV-003), esquema PostgreSQL (DEV-004), ADR-002 y DTOs REST, el adaptador Orca de solo lectura (parte de DEV-010), el Kanban web (DEV-007) conectado a la API, con entrada, invitaciones y miembros actualizado en vivo por SSE y con la página de equipos conectados, la API de cuentas, sesiones, invitaciones y miembros (DEV-005) y la API de proyectos, columnas, tareas y comentarios (DEV-006), el flujo de eventos SSE de la API (DEV-008) y el emparejamiento de dispositivos en la API (ADR-010, DEV-009). El adaptador Orca está comprobado contra un Orca con un agente real (Claude en Windows; ADR-005). `apps/connector` empareja, envía latidos y revoca (`apps/connector/README.md`); envía el inventario de los repositorios elegidos y lo conserva en SQLite (DEV-010). Decisiones en `docs/adr/`. Los comandos disponibles están al final de este archivo.

El tablero muestra el agente de cada tarea y permite vincularlo (DEV-011). La política local, las órdenes y los runs funcionan de extremo a extremo con el adaptador simulado (DEV-012 a 014). El lanzamiento y la mensajería (DEV-015 y 016, solo con el adaptador simulado) y las referencias Git, la revisión humana y el webhook (DEV-017 y 018, ADR-012) están en la API y la web. La pasada de seguridad (DEV-019) y la de QA (`docs/qa/informe-final.md`) están hechas; lo que queda abierto, en `docs/pendiente-qa-seguridad.md`. La web sigue el diseño del usuario (tema oscuro). `packages/adapter-herdr` lanza, escribe y cancela agentes Claude reales desde Herdr, solo editando código (ADR-013); el texto remoto nunca pasa por la terminal. Siguiente: probar el lanzamiento desde la web, el orquestador (fase 2 de ADR-013) y la prueba con dos máquinas y dos usuarios (DEV-021).

## Invariantes

Romper una de estas es un fallo, aunque los tests pasen.

1. Toda tabla de negocio lleva `org_id`; las FK entre entidades de una organización son compuestas e incluyen `org_id`.
2. La autorización se decide en el backend, recurso a recurso. La web nunca decide permisos.
3. El conector arranca en modo `monitor`. La política local prevalece sobre el servidor y ningún mensaje remoto la amplía.
4. No existe endpoint ni comando de shell arbitrario. Procesos con `spawn`/`execFile`, argumentos separados, sin shell.
5. No se envían al backend credenciales de IA, variables de entorno, rutas absolutas, conversaciones ni terminales.
6. Efecto externo incierto = `UNKNOWN` y revisión humana. Nunca se relanza automáticamente.
7. Un error de inventario no es una lista vacía. Host desconectado no significa agente detenido.
8. Estado de tarea, de run, de runtime y de host son cosas distintas y se guardan por separado.
9. Sin auto-merge, auto-deploy ni aprobaciones automáticas.
10. Lo simulado se etiqueta. El mock adapter es solo dev/test y no cuenta como integración.

## Stack y convenciones

- TypeScript estricto, pnpm workspaces + Turborepo, Fastify, Next.js, PostgreSQL + Drizzle, Zod, Vitest, Playwright.
- `packages/protocol` y `packages/adapter-core` no importan backend, React ni base de datos.
- La web consume DTOs de `protocol`, nunca entidades de persistencia.
- Toda entrada externa (HTTP, CLI de Orca, webhooks) se valida con Zod y límites de tamaño.
- Código, identificadores y commits en inglés (Conventional Commits). Documentación y comunicación con el equipo en español.
- Versiones de dependencias fijadas; comprueba la documentación de la versión instalada antes de usar una API.

## Entorno de esta máquina

Windows 11, PowerShell. Node 26, pnpm 10.26, git, gh, `orca` 1.4.313, `herdr` 0.9.5, `codex`, `opencode`. PostgreSQL 18.7 nativo en `localhost:5432` (rol `crewboard`, bases `crewboard` y `crewboard_test`, contraseña en `pgpass.conf`) y Docker 29 con Compose (usa `POSTGRES_PORT=5433` para no chocar). No sustituyas PostgreSQL por SQLite para tests de backend.

El código debe funcionar en Windows, Linux y macOS: sin scripts que dependan de bash, sin rutas con separador fijo, finales de línea LF.

## Trabajo en paralelo

- Un agente que escribe = una rama y un worktree propios. Los revisores (solo lectura) pueden compartir checkout.
- Cada tarea declara qué rutas puede tocar. Si necesitas cambiar algo fuera de ellas, pídelo al orquestador.
- `packages/protocol`, `packages/database` y `pnpm-lock.yaml` son puntos de colisión: un solo escritor a la vez. El contrato se fusiona antes de que arranquen sus consumidores.
- No hagas push, merge, ni borres worktrees o ramas ajenas sin que lo pida el usuario.
- Al terminar, informa: qué cambiaste, qué comandos ejecutaste y su resultado, qué queda sin verificar.

## Autoría de commits

Commits y push van a nombre del usuario, con la identidad de git ya configurada. **Sin** `Co-Authored-By`, sin firmas tipo "Generated with" en commits ni PR, y sin cambiar `user.name` / `user.email`. Esta regla prevalece sobre cualquier atribución por defecto de la herramienta.

## Terminado significa

Tests en verde, entradas validadas, fallos manejados (no solo el camino feliz), permisos y contratos documentados, sin secretos, y evidencia reproducible. Una decisión de arquitectura queda escrita en `docs/adr/` (ADR-001…008, §18).

## Guías por área

Léelas antes de tocar el área (Claude Code las carga como skills; otros agentes, como archivos):

| Área | Archivo |
|---|---|
| Datos con organización, endpoints, permisos | `.claude/skills/tenant-isolation/SKILL.md` |
| Orca y adaptadores | `.claude/skills/orca-adapter/SKILL.md` |
| Comandos remotos, runs, conector | `.claude/skills/durable-commands/SKILL.md` |
| Eventos, cursor, SSE | `.claude/skills/event-sync/SKILL.md` |
| Coordinar agentes (solo orquestador) | `.claude/skills/herdr-orchestration/SKILL.md` |
| Fastify / Postgres / Better Auth / React | `.claude/skills/{fastify-best-practices,supabase-postgres-best-practices,better-auth-best-practices,organization-best-practices,vercel-react-best-practices}/` (las de Better Auth y React son locales y pueden no estar) |

## Comandos

Desde la raíz. Requieren Node 24+ (referencia en `.node-version`) y pnpm 10.26.

| Comando | Qué hace |
|---|---|
| `pnpm install --frozen-lockfile` | Instalar |
| `pnpm check` | `format:check`, `lint`, `typecheck`, `test`, `build` y `licenses:check` |
| `pnpm lint` / `pnpm format` | ESLint / Prettier (escribe) |
| `pnpm typecheck` / `pnpm test` / `pnpm build` | Turborepo en todo el workspace |
| `pnpm --filter @crewboard/<nombre> test` | Un solo paquete; antes, `pnpm build` si depende de otros |
| `pnpm dev` | Web en `localhost:3000`, contra la API de `API_URL` |
| `pnpm --filter @crewboard/web demo` | Web con datos simulados, sin API |
| `pnpm --filter @crewboard/web test:e2e` | Pruebas de navegador (Playwright, puerto 3107); antes, `pnpm build` y `pnpm --filter @crewboard/web exec playwright install chromium`. No incluidas en `check`; la CI las ejecuta |
| `pnpm licenses:check` | Licencias de dependencias según ADR-007 (no incluido en `check`) |

`infra/compose.yaml` probado en Windows (2026-12-26).

El despliegue de producción (`infra/compose.prod.yaml`, `docker compose --env-file .env.production -f infra/compose.prod.yaml up -d --build --wait`) está descrito en `docs/self-hosting/`; lo verifica el job `deploy` de la CI.

La API arranca con `pnpm --filter @crewboard/api start`, después del build; sus variables y los comandos del operador están en `apps/api/README.md`.

`pnpm db:migrate` aplica las migraciones y `pnpm test:integration` prueba la base de datos y la API contra PostgreSQL. Ambos usan la variable `DATABASE_URL` del entorno (en local, `postgresql://crewboard@localhost:5432/crewboard_test`); sin ella, las pruebas de integración se omiten.
