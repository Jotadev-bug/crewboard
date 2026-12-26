---
name: orca-adapter
description: Use when investigating the Orca CLI, writing or testing the Orca adapter or the AgentAdapter contract, mapping runtime states, or capturing CLI fixtures.
---

# Adaptador de Orca

Referencia: PROJECT.md §7. La fuente de verdad de la CLI es la instalada:

```bash
orca --version            # regístralo junto a cada fixture
orca agent-context --json # esquema de comandos legible por máquina
orca status --json        # ¿está el runtime abierto?
```

## Observado con 1.4.313 en Windows (ayuda de la CLI, 2026-12-26; sin fixtures aún)

| Comando | Nota |
|---|---|
| `orca agent installed --json` | CLIs disponibles y sus IDs |
| `orca agent list --json [--state]` | Estados `working`, `blocked`, `waiting`, `done`. No incluye otros hosts. Un agente de terminal no tiene ID hasta su primer reporte y cambia de ID tras `/clear` |
| `orca worktree ps --json` | Resumen por worktree; declara qué hosts `not covered`. Vacío ahí no prueba nada |
| `orca agent launch ... --json` | Si se pierde la respuesta, `--retry-launch <operationId>`; nunca relanzar en frío |
| `orca agent send` / `wait` | Solo agentes de chat |

Con el runtime apagado, `orca status --json` devuelve `ok: true` y `runtime.state: "not_running"`: `ok` no significa disponible.

## Mapeo de estados (hipótesis a validar con fixtures)

| Orca | `RuntimeState` |
|---|---|
| `working` | `working` |
| `blocked`, `waiting` | `waiting_input` |
| `done` | `done` (fin de turno, no tarea aceptada) |
| cualquier otro | `unknown` |

## Reglas

- En Windows ejecuta `orca.exe`, no `orca.cmd` (`execFile` sin shell no ejecuta `.cmd`). Ruta configurada y verificada por el dueño.
- Argumentos separados, timeout, límite de salida, concurrencia acotada.
- Valida el JSON con Zod por versión probada; campos nuevos no rompen, estados nuevos son `unknown`.
- `probe()` distingue: no instalado, runtime inaccesible, versión incompatible, sin permisos.
- Error ≠ lista vacía. Sesión desaparecida ≠ terminada.
- No leas la base de datos ni internos privados de Orca.

## Fixtures

En `packages/adapter-orca/fixtures/<versión>/<os>/<caso>.json`. Anonimiza rutas, usuarios, emails, nombres de repo, IDs de cuenta y texto de prompts o respuestas **antes** de guardar. Casos: activo, en espera, terminado, desconectado, runtime apagado, salida no JSON.

## Entregable del spike (DEV-002)

Versión y commit, licencia comprobada, matriz de capabilities (qué exige runtime abierto), fixtures, y qué no se pudo probar (p. ej. segunda máquina).
