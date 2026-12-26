---
name: herdr-orchestration
description: Use when the main session of this project needs to delegate work to other agents, run agents in parallel, create worktrees for them, or collect and integrate their results through Herdr.
---

# Orquestar con Herdr

Solo si `HERDR_ENV=1`. La sintaxis la manda el binario instalado: `herdr --skill` y `herdr <grupo>` (verificado con 0.9.5). No ejecutes `herdr` a secas.

## Antes de lanzar

1. El repo necesita al menos un commit: sin él no hay worktrees. Si no lo hay, pide permiso para crearlo.
2. Cada tarea: issue DEV-xxx, rutas permitidas, dependencias, criterio de aceptación.
3. Si varias tareas comparten contrato, fusiona primero `protocol` / `database`.
4. Máximo 3–4 agentes escribiendo a la vez.

## Lanzar un agente escritor

```bash
herdr worktree create --cwd "$PWD" --branch feat/dev-002-orca-spike --base main --label dev-002 --no-focus
# lee del JSON el workspace y el panel creados; no inventes IDs
herdr agent start dev002 --kind claude --pane <pane-id> --timeout 90000 -- --agent connector-engineer --model opus --effort high
herdr agent prompt dev002 "<encargo>"
```

Pasa `--model` y `--effort` según la tabla de `CLAUDE.md`. Nombres: `[a-z][a-z0-9_-]{0,31}`.

Lectores o revisores sin worktree: `herdr pane split --current --direction right --cwd "$PWD" --no-focus`.

Otro runtime: `--kind codex` u `--kind opencode` (leen `AGENTS.md`, no los agentes de `.claude/`; indícales en el encargo qué archivo de rol leer).

## Plantilla de encargo

Autocontenido; el agente no ve esta conversación.

```text
Tarea: DEV-xxx <título>. Lee PROJECT.md §n y la skill <nombre>.
Puedes editar: <rutas>. No edites nada más.
Criterio de aceptación: <copiado de §17 y concretado>.
Ejecuta <comandos> y pega el resultado.
Haz commit en tu rama. No hagas push ni merge.
Al final informa: cambios, evidencia, sin verificar, bloqueos.
```

## Seguimiento

```bash
herdr agent list
herdr agent wait dev002 --timeout 600000     # idle, done o blocked
herdr agent read dev002 --source recent-unwrapped --lines 150
```

- `blocked`: lee la pantalla. Si es una petición de permiso o de confianza, **pregunta al usuario**; no respondas tú.
- Un timeout no prueba que el encargo no llegara: mira antes de reenviar.
- `done`/`idle` significa que terminó el turno, no que el trabajo sea correcto.

## Integrar

1. Comprueba el diff tú: `git -C <worktree> diff main...HEAD`. Que no salga de sus rutas.
2. `code-reviewer`, y `security-reviewer` si toca auth, permisos, conector o comandos.
3. Fusiona de uno en uno y vuelve a probar tras cada fusión.
4. Push, merge a remoto y borrado de worktrees: solo si el usuario lo pide.

Cierra únicamente los paneles que tú creaste. Nunca `herdr server stop`.

En paralelo, los worktrees comparten puertos y base de datos: asigna `API_PORT` y base de datos distintos a cada uno.

## Primera ola sugerida

| Agente | Issue | Depende de |
|---|---|---|
| `devops-engineer` | DEV-001 monorepo + CI | — |
| `connector-engineer` | DEV-002 spike Orca (documento y fixtures) | — |
| `architect` | ADR-001, 003, 004 | — |

Después: `architect` DEV-003 → `database-engineer` DEV-004 → `backend-engineer` DEV-005.
