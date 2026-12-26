# DEV-002: spike de Orca

Fecha: 2026-12-26. Referencia: `PROJECT.md` §7.

## Conclusión

- **El inventario read-only es viable** con la CLI instalada, por polling. Basta para el modo `monitor`.
- **`done` no significa éxito.** Los turnos fallidos y cancelados también llegan como `done`. El resultado solo está en `worktree ps` (`mainAgent.outcome`), no en `agent list`.
- **`launch` debe seguir desactivado.** En una instalación sin tocar, Orca lanza los agentes con acceso total y `agent launch` no tiene opción para restringirlo.
- **No hay `cancel` en la CLI** para una sesión cualquiera.
- Solo se ha observado el estado `done`. `working`, `blocked` y `waiting` siguen siendo hipótesis respaldadas por el código fuente.

Cada afirmación lleva su origen: **[O]** observado en esta máquina, **[A]** ayuda de la CLI, **[F]** código fuente del tag instalado.

## Versión y licencia

| Dato | Valor |
|---|---|
| Versión instalada | 1.4.313, Windows 11 (`win32`) [O] |
| Repositorio | [stablyai/orca](https://github.com/stablyai/orca), tag `v1.4.313`, publicado el 2026-12-17 |
| Commit del tag | `be7fd3666532d39bb58b0dc59d0b5c0dd1e39e1e` |
| Licencia | MIT, "Copyright (c) 2026 Lovecast Inc."; leída en `LICENSE` del tag y en la API de GitHub |

No se ha copiado código de Orca. No se ha comprobado que el binario instalado se compilase desde ese commit; la correspondencia es por número de versión.

## Matriz de capabilities

"Runtime apagado" se probó apuntando la CLI a un perfil vacío (`ORCA_USER_DATA_PATH`), sin cerrar el Orca del usuario.

| Capacidad | Comando | ¿Exige runtime? | Estado | Adaptador v1 |
|---|---|---|---|---|
| Versión | `orca --version` | No [O] | Probado; texto plano, no JSON | Sí |
| Esquema de comandos | `agent-context --json` | No [O] | Probado encendido y apagado | Opcional |
| Disponibilidad | `status --json` | No: responde apagado [O] | Probado encendido, apagado y con metadatos obsoletos | Sí, para `probe()` |
| CLIs instaladas | `agent installed --json` | Sí [O] | Probado | Sí |
| Sesiones con resultado | `worktree ps --json` | Sí [O] | Probado | **Sí, fuente principal** |
| Sesiones | `agent list --json` | Sí [O] | Probado; no trae `outcome` | Alternativa |
| Detalle de sesión | `agent show <id> --json` | Sí [F] | Solo el caso de ID inexistente | No hace falta |
| Hosts | `host list --json` | No: apagado devuelve solo el local [O] | Probado, con un destino SSH desconectado | Opcional |
| Terminales | `terminal list --json` | Sí [F] | Probado; solo terminales `exited` | No |
| Leer conversación | `agent read`, `search`, `terminal read` | Sí [F] | **No ejecutado**: devuelve conversaciones | Nunca (invariante 5) |
| Lanzar | `agent launch` | Sí [F] | No ejecutado | Desactivado |
| Enviar mensaje | `agent send` | Sí [F] | No ejecutado; solo chats, rechaza terminales [A] | Desactivado |
| Cancelar | No existe `agent stop` [O] | – | Ver abajo | `cancel: false` |
| Eventos | Sin suscripción general en la CLI [A] | – | `agent wait` solo espera un `agent send` | Polling |

Ninguna lectura exigió cuenta autenticada ni worktree activo como entrada, salvo `worktree current`, que falla con `selector_not_found` fuera de un workspace [O]. No se comprobó si había una cuenta de Orca iniciada, así que no se puede afirmar que sobre.

**Cancelación.** El runtime tiene un RPC interno `agentSession.cancel` [F], pero la CLI no lo expone. `orchestration worker-stop` solo cubre workers de su propia orquestación y `terminal send --interrupt` es entrada de teclado sin confirmación. Ninguno sirve como `cancel` fiable.

## Estados

### Observado frente a hipótesis

Valores posibles de `state` según el código: `working`, `blocked`, `waiting`, `done` [F]. La CLI rechaza cualquier otro filtro con `invalid_argument` [O].

| Orca | Hipótesis inicial | Resultado | Propuesta para `RuntimeState` |
|---|---|---|---|
| `working` | `working` | No observado | `working` |
| `blocked`, `waiting` | `waiting_input` | No observado. La ayuda dice que ambos piden a una persona [A] | `waiting_input` |
| `done` + `success` | `done` | Observado | `done` |
| `done` + `failure` | (no prevista) | **Observado**: la hipótesis era incompleta | `failed` |
| `done` + `cancellation` | (no prevista) | **Observado**, con `interrupted: true` | Decisión del arquitecto; mientras tanto `done` |
| `done` sin `outcome` | (no prevista) | **Observado** | `done`, sin afirmar éxito |
| `done` + `superseded`, `interruption`, `unconfirmed` | (no prevista) | No observado; existen en el código [F] | `unknown` |
| Otro valor | `unknown` | No observado | `unknown` |

`idle` no tiene equivalente en `state`. Existe en `activity.status` [F], que es presentación del escritorio y puede faltar; no conviene basar el mapeo en él.

### Trampas del inventario

- Un agente **dormido a mitad de turno no aparece** en `agent list` [A]. Desaparecer no es terminar.
- Un agente de terminal terminado sigue saliendo como `done` aunque duerma o se reinicie Orca [A].
- Todas las filas `done` observadas estaban en workspaces con `terminalVerdict: "none"`: `done` tampoco prueba que haya un proceso vivo [O].
- `orcaSessionId` puede ser `null` en terminales sin reportar [F], cambia tras `/clear` en terminales [A] y **no siempre es un UUID** [O]. Hay que tratarlo como texto opaco.
- `worktreeId` **contiene la ruta absoluta** (`<repoId>::<ruta>`) [O]. No puede salir de la máquina; el conector necesita una referencia local propia.
- `_meta.runtimeId` se genera al arrancar el runtime [F] y es `null` en errores sin conexión [O]. Sirve para detectar un reinicio.
- `hostScope.omittedHostIds` y `truncated` dicen si el listado es parcial. Los hosts omitidos no están vacíos [A].

### Disponibilidad y errores para `probe()`

| Situación | Señal | Origen |
|---|---|---|
| No instalado | El proceso no arranca (`ENOENT`) | Esperado, no probado |
| Listo | `runtime.state: "ready"`, `reachable: true` | [O] |
| Nunca arrancado en ese perfil | `ok: true`, exit 0, `state: "not_running"`, `reachable: false` | [O] |
| El proceso anterior murió | `ok: true`, exit 0, `state: "stale_bootstrap"`, `reachable: false` | [O], con metadatos sintéticos |
| Arrancando o recargando | `starting`, `graph_not_ready` | [F] |
| Inventario con runtime apagado | exit 1, `ok: false`, `runtime_unavailable` | [O] |
| Sin permisos | `runtime_access_denied` | [F] |
| Versión incompatible | `incompatible_runtime` | [F] |

`status` responde `ok: true` con exit 0 incluso apagado: hay que mirar `reachable`. Una lista vacía real es exit 0, `ok: true` y `agents: []`, distinguible del error. Los errores con `--json` salen por **stdout**, no por stderr, y sus mensajes pueden incluir rutas absolutas con el nombre de usuario [O]: se registra `error.code`, nunca `error.message`.

## Seguridad y privacidad

1. **Lanzamiento con acceso total por defecto.** El ajuste inicial es `agentPermissionDefault: "full-access"` [F, `src/shared/settings/default-global-settings.ts`]. En los argumentos de lanzamiento eso equivale a `--dangerously-skip-permissions` en Claude y `--dangerously-bypass-approvals-and-sandbox` en Codex [F]. `agent launch` no ofrece ningún parámetro de permisos [A]. No se leyó la configuración de esta máquina.
2. **Las respuestas de inventario ya traen contenido privado.** `agent list` incluye título y último mensaje; `worktree ps` añade prompt, herramienta y su entrada, comentario y datos de PR. El adaptador debe quedarse solo con los campos permitidos al validar y no registrar nunca la salida en bruto.
3. **Variables `ORCA_*` heredadas** (`ORCA_ENVIRONMENT`, `ORCA_PAIRING_CODE`, `ORCA_USER_DATA_PATH`) pueden redirigir la CLI a otro runtime. El conector debe limpiarlas al crear el proceso.
4. En Windows funciona `orca.exe` con argumentos separados y sin shell [O]. En la instalación conviven `orca.exe` y `orca.cmd`.

## Rendimiento

Medidas sueltas en esta máquina: `status` 0,9 s; `agent list` 0,8 s; `worktree ps` entre 1,0 y 4,6 s, con unos 170 KB de salida. El polling de 2–3 s de §8.4 es ajustado para `worktree ps`: no se deben solapar llamadas y el límite de salida debe contarse en MB.

## Fixtures

En `packages/adapter-orca/fixtures/1.4.313/win32/`. Cada archivo guarda versión, argumentos, código de salida y `stdout`.

| Caso pedido | Fixture |
|---|---|
| Terminado (éxito, fallo, cancelado, sin resultado) | `worktree-ps`, `agent-list-done` |
| Lista vacía real | `agent-list-empty` |
| Desconectado (destino SSH) | `host-list` |
| Runtime apagado | `status-not-running`, `status-stale-bootstrap`, `agent-list-runtime-off`, `agent-list-runtime-stale`, `host-list-runtime-off` |
| Runtime listo | `status-ready`, `agent-installed` |
| Errores | `agent-list-invalid-state`, `agent-show-unknown`, `worktree-current-outside` |
| Terminal cerrado | `terminal-list-exited` |
| Salida no JSON | `version-not-json.txt` |
| **Activo y en espera** | **Faltan: no se observaron y no se han inventado** |

Estructura, tipos, booleanos y enums son reales. Textos, rutas, ramas, IDs, fechas y números son sintéticos. Las filas son una muestra por forma y estado, de modo que `totalCount` y las listas no reflejan cantidades reales; `capabilities` y las CLIs instaladas están recortadas y `topologyRevisions` se vació porque sus claves son rutas.

Para repetir la captura, con Orca abierto:

```bash
node docs/spikes/orca/capture-fixtures.mjs <ruta-absoluta-al-ejecutable-de-orca>
```

El script solo ejecuta lecturas, mantiene la salida en bruto en memoria y aborta ante un valor de enum o un mensaje de error que no esté en su lista. Un aborto significa revisar el valor a mano antes de permitirlo.

## Qué no se pudo probar

- **Segunda máquina**, Linux, macOS y WSL. Tampoco `--environment` contra un Orca emparejado ni un SSH conectado.
- **Agentes en `working`, `blocked` y `waiting`.** Un sondeo de unos nueve minutos con `worktree ps` cada 8 s (más lo que tarda la llamada) solo vio `done`. Provocarlos exige lanzar agentes, que no estaba autorizado.
- Agente dormido a mitad de turno, `orcaSessionId: null`, y los resultados `superseded`, `interruption` y `unconfirmed`.
- Orca no instalado, `starting`, `graph_not_ready`, `runtime_access_denied`, `incompatible_runtime` y timeouts.
- El apagado real de la aplicación: se simuló con perfiles aislados.
- `agent launch`, `agent send`, `agent wait` y su reintento idempotente. Solo se conocen por la ayuda.
- Otras versiones de Orca y agentes distintos de Claude y Codex.

## Propuestas

Para el arquitecto (`adapter-core`):

1. Separar el resultado del último turno del estado, por ejemplo `lastTurnOutcome?` en `RuntimeSession`. Evita forzar "cancelado" dentro de `done` o `failed`.
2. Que `listSessions()` pueda declarar un inventario parcial (hosts omitidos, truncado). Hoy devuelve solo un array.
3. Que `probe()` devuelva un motivo tipado de indisponibilidad en lugar de solo `available: boolean`.

Para cerrar el spike hace falta autorización del usuario para lanzar un agente en un repositorio de prueba y capturar `working` y `blocked`/`waiting`, y una segunda máquina.
