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

## Hallazgos del spike (1.4.313, Windows)

Detalle en `docs/spikes/orca/README.md`; léelo antes de tocar el adaptador. Fixtures en `packages/adapter-orca/fixtures/`.

- Fuente principal: `worktree ps --json` (trae `mainAgent.outcome`); `agent list` no lo trae.
- `done` no significa éxito: también llega con fallo o cancelación. `done`+`success` → `done`; `done`+`failure` → `failed`; cancelación, pendiente del arquitecto.
- `working`, `blocked` y `waiting` no se han observado: siguen siendo hipótesis.
- `status` devuelve `ok: true` apagado: mira `runtime.reachable`. Los errores `--json` salen por stdout; registra `error.code`, nunca `error.message`.
- `orcaSessionId` es texto opaco (no siempre UUID). `worktreeId` contiene la ruta absoluta: no sale de la máquina.
- `launch` desactivado: Orca lanza con acceso total por defecto y la CLI no permite restringirlo. No hay `cancel`.
- Limpia las variables `ORCA_*` al crear el proceso.
- `worktree ps` tarda 1–4,6 s y pesa ~170 KB: no solapes sondeos.

## Reglas

- En Windows ejecuta `orca.exe`, no `orca.cmd` (`execFile` sin shell no ejecuta `.cmd`). Ruta configurada y verificada por el dueño.
- Argumentos separados, timeout, límite de salida, concurrencia acotada.
- Valida el JSON con Zod por versión probada; campos nuevos no rompen, estados nuevos son `unknown`.
- `probe()` distingue: no instalado, runtime inaccesible, versión incompatible, sin permisos.
- Error ≠ lista vacía. Sesión desaparecida ≠ terminada.
- No leas la base de datos ni internos privados de Orca.

## Fixtures nuevos

En `packages/adapter-orca/fixtures/<versión>/<os>/`. El repo es público: todo texto, ruta, rama e ID debe ser sintético. Usa `docs/spikes/orca/capture-fixtures.mjs`.
