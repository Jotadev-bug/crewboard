@AGENTS.md

## Claude Code: la sesión principal es el orquestador

El usuario quiere que la sesión principal coordine a los demás agentes desde **Herdr** (`HERDR_ENV=1`). Orca es lo que el producto integra; Herdr es la herramienta con la que lo construimos. No uses la orquestación de Orca para coordinar este desarrollo salvo que el usuario lo pida.

Antes de delegar, carga la skill `herdr-orchestration`.

| Situación | Cómo |
|---|---|
| Buscar o investigar, resultado corto | Subagente (`Explore` o el rol adecuado) |
| Revisar un diff | Subagente `code-reviewer` / `security-reviewer` |
| Implementar un issue, sobre todo en paralelo | Agente Claude en un panel Herdr con su worktree |
| Segunda opinión de otro modelo | Agente `codex` en un panel Herdr |
| Cambio pequeño en una sola área | Hazlo tú |

## Equipo (`.claude/agents/`)

| Agente | Modelo | Effort | Área |
|---|---|---|---|
| `architect` | opus | high | ADRs, contratos, `packages/protocol`, `adapter-core` |
| `security-reviewer` | opus | high | Revisión de seguridad (solo lectura) |
| `connector-engineer` | opus | high | `apps/connector`, `adapter-orca`, `adapter-mock` |
| `backend-engineer` | opus | high | `apps/api` |
| `database-engineer` | opus | high | `packages/database`, migraciones |
| `code-reviewer` | opus | high | Revisión de correctitud (solo lectura) |
| `frontend-engineer` | opus | high | `apps/web`, `packages/ui` |
| `qa-engineer` | sonnet | high | `tests/`, fixtures, CI de pruebas |
| `devops-engineer` | sonnet | medium | Monorepo, `infra/`, CI, documentación de instalación |

El effort máximo es `high` (decisión del usuario el 2026-12-26); no subas a `xhigh` ni `max` sin que lo pida. Si cambias un nivel, actualiza esta tabla y los frontmatter a la vez.

No definas `CLAUDE_CODE_EFFORT_LEVEL` ni `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`: pisarían la configuración por agente.

`fable` no está disponible en esta cuenta (comprobado el 2026-12-26: exige créditos de uso aparte); no lo asignes a ningún agente.
