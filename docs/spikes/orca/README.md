# DEV-002: spike de Orca

Fecha: 2026-12-26. Ampliado el 2026-12-31 con un agente en marcha. Referencia: `PROJECT.md` §7.

## Conclusión

- **El inventario read-only es viable** con la CLI instalada, por polling. Basta para el modo `monitor`.
- **`done` no significa éxito.** Los turnos fallidos y cancelados también llegan como `done`. El resultado solo está en `worktree ps` (`mainAgent.outcome`), no en `agent list`.
- **`launch` debe seguir desactivado.** En una instalación sin tocar, Orca lanza los agentes con acceso total y `agent launch` no tiene opción para restringirlo.
- **No hay `cancel` en la CLI** para una sesión cualquiera.
- **`working`, `blocked` y `waiting` confirmados** con agentes reales; ver "Prueba con un agente en marcha".
- **En terminal, `working` puede ser falso** durante unos dos minutos tras interrumpir al agente. El adaptador lo publica como `unknown`.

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
| Lanzar | `agent launch` | Sí [F] | Solo en la prueba del 2026-12-31 | Desactivado |
| Enviar mensaje | `agent send` | Sí [F] | Solo en la prueba del 2026-12-31; solo chats, rechaza terminales [A] | Desactivado |
| Cancelar | No existe `agent stop` [O] | – | Ver abajo | `cancel: false` |
| Eventos | Sin suscripción general en la CLI [A] | – | `agent wait` solo espera un `agent send` | Polling |

Ninguna lectura exigió cuenta autenticada ni worktree activo como entrada, salvo `worktree current`, que falla con `selector_not_found` fuera de un workspace [O]. No se comprobó si había una cuenta de Orca iniciada, así que no se puede afirmar que sobre.

**Cancelación.** El runtime tiene un RPC interno `agentSession.cancel` [F], pero la CLI no lo expone. `orchestration worker-stop` solo cubre workers de su propia orquestación y `terminal send --interrupt` es entrada de teclado sin confirmación. Ninguno sirve como `cancel` fiable.

## Estados

### Observado frente a hipótesis

Valores posibles de `state` según el código: `working`, `blocked`, `waiting`, `done` [F]. La CLI rechaza cualquier otro filtro con `invalid_argument` [O].

| Orca | Hipótesis inicial | Resultado | Propuesta para `RuntimeState` |
|---|---|---|---|
| `working` | `working` | **Observado** en chat y terminal | `working` |
| `working` con `mainAgent.state: "working"` y `programStatus.state: "idle"` | (no prevista) | **Observado** en terminal, tras una interrupción | `unknown` |
| `blocked` | `waiting_input` | **Observado**: permiso pendiente en un chat | `waiting_input` |
| `waiting` | `waiting_input` | **Observado**: pregunta en un chat y permiso pendiente en una terminal | `waiting_input` |
| `done` + `success` | `done` | Observado | `done` |
| `done` + `failure` | (no prevista) | **Observado**: la hipótesis era incompleta | `failed` |
| `done` + `cancellation` | (no prevista) | **Observado**, con `interrupted: true` | Decisión del arquitecto; mientras tanto `done` |
| `done` sin `outcome` | (no prevista) | **Observado** | `done`, sin afirmar éxito |
| `done` + `interruption` | (no prevista) | **Observado**: el proceso murió a mitad de turno | `unknown` |
| `done` + `superseded`, `unconfirmed` | (no prevista) | No observado; existen en el código [F] | `unknown` |
| Otro valor | `unknown` | No observado | `unknown` |

`idle` no tiene equivalente en `state`. Existe en `activity.status` [F], que es presentación del escritorio y puede faltar; no conviene basar el mapeo en él.

### Prueba con un agente en marcha

El 2026-12-31, con autorización del usuario: Orca 1.4.313 en Windows, Claude Code 2.1.358 (Haiku) y dos repositorios desechables, uno configurado en el adaptador y otro no. Orca se arrancó con `orca serve` y un perfil temporal (`ORCA_USER_DATA_PATH`), sin abrir el Orca del usuario. Se leyó con `OrcaAdapter`; solo se sustituyó el ejecutor de procesos, porque el real borra esa variable. Todo lo de esta sección es [O], salvo lo marcado.

| Situación | Chat | Terminal |
|---|---|---|
| Recién abierto, sin ningún turno | – | `done` sin `outcome` y `prompt` vacío |
| Trabajando | `working` | `working`; en el primer turno llegó unos 5 s tarde y en otro, de 5 s, no llegó a verse |
| Permiso pendiente | `blocked` | `waiting` |
| Pregunta pendiente | `waiting` | No probado |
| Turno acabado con éxito | `done` + `success` | `done` **sin `outcome`** |
| Interrumpido con el teclado | – | `working` unos 115 s más y después `done` sin `outcome` ni `prompt` |
| Proceso muerto a mitad de turno | `done` + `interruption` | No probado |
| El agente sale con normalidad | – | La fila desaparece, sin estado final |
| Terminal cerrada con un permiso pendiente | – | La fila desaparece |
| Worktree borrado | La fila desaparece | – |
| Runtime muerto | Error `runtime_unavailable`, nunca una lista vacía | Igual |
| Runtime reiniciado con una pregunta pendiente | `done` + `interruption`, mismo `orcaSessionId` | No probado |

- **El `working` falso tras interrumpir es deliberado.** Orca da prioridad a los hooks y espera dos minutos de silencio antes de creer lo que dice el propio programa [F]. Ese aviso llega en `programStatus`, que solo traen las terminales. Con subagentes activos la fila es `working` y `mainAgent.state` es `done` [F]; ese caso sigue siendo `working`.
- **En terminal no se puede saber si un turno acabó bien, se canceló o ni siquiera empezó**: los tres son `done` sin `outcome`.
- **Solo se publicó el repositorio configurado**, con agentes en los dos. De cada sesión salieron el identificador, el tipo de agente, el estado, la referencia local, un hash del worktree y la rama.
- **La rama puede llevar un nombre de usuario**: Orca crea las suyas con el prefijo `<usuario>/`.
- `repo hide` no quita filas de `worktree ps`.
- `terminal close --all` no detiene un chat.
- Una llamada a `status` superó los 5 s de límite con la máquina cargada, y `worktree ps` llegó a 6,9 s con solo tres worktrees. El adaptador lo daría como `runtime_unreachable` y como una lectura lenta.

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

1. **Lanzamiento con acceso total por defecto.** El ajuste inicial es `agentPermissionDefault: "full-access"` [F, `src/shared/settings/default-global-settings.ts`]. En los argumentos de lanzamiento eso equivale a `--dangerously-skip-permissions` en Claude y `--dangerously-bypass-approvals-and-sandbox` en Codex [F]. `agent launch` no ofrece ningún parámetro de permisos [A]. No se leyó la configuración de esta máquina. En un perfil nuevo, la terminal se lanzó con `--dangerously-skip-permissions` [O]. Con `permissions.disableBypassPermissionsMode: "disable"` en el `.claude/settings.json` del repositorio, el agente arrancó en modo manual y pidió permiso [O].
2. **Las respuestas de inventario ya traen contenido privado.** `agent list` incluye título y último mensaje; `worktree ps` añade prompt, herramienta y su entrada, comentario y datos de PR. El adaptador debe quedarse solo con los campos permitidos al validar y no registrar nunca la salida en bruto.
3. **Variables `ORCA_*` heredadas** (`ORCA_ENVIRONMENT`, `ORCA_PAIRING_CODE`, `ORCA_USER_DATA_PATH`) pueden redirigir la CLI a otro runtime. El conector debe limpiarlas al crear el proceso.
4. **No apareció la pregunta de confianza en la carpeta.** Los tres directorios de prueba quedaron marcados como de confianza en `~/.claude.json` sin que nadie respondiera [O]. No se comprobó quién lo escribe.
5. **Un perfil aislado no está aislado del todo.** `orca serve` reescribió dos scripts compartidos en `~/.orca/agent-hooks` (los de Antigravity) con rutas de su propia copia, y creó un directorio en `%LOCALAPPDATA%\Orca\daemon-host-profiles` [O]. Hay que guardar los originales antes de repetir la prueba.
6. En Windows funciona `orca.exe` con argumentos separados y sin shell [O]. En la instalación conviven `orca.exe` y `orca.cmd`.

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
| Trabajando | `worktree-ps-chat-working`, `worktree-ps-terminal-working` |
| En espera | `worktree-ps-chat-blocked`, `worktree-ps-chat-waiting`, `worktree-ps-terminal-waiting` |
| Terminal sin turnos, con turno acabado e interrumpida | `worktree-ps-terminal-new`, `-done`, `-interrupted`, `-interrupted-later` |
| Proceso muerto a mitad de turno | `worktree-ps-chat-process-died` |

Estructura, tipos, booleanos y enums son reales. Textos, rutas, ramas, IDs, fechas y números son sintéticos. Las filas son una muestra por forma y estado, de modo que `totalCount` y las listas no reflejan cantidades reales; `capabilities` y las CLIs instaladas están recortadas y `topologyRevisions` se vació porque sus claves son rutas.

Para repetir la captura, con Orca abierto:

```bash
node docs/spikes/orca/capture-fixtures.mjs <ruta-absoluta-al-ejecutable-de-orca>
```

El script solo ejecuta lecturas, mantiene la salida en bruto en memoria y aborta ante un valor de enum o un mensaje de error que no esté en su lista. Un aborto significa revisar el valor a mano antes de permitirlo.

Las capturas `worktree-ps-*` se hicieron con el mismo anonimizador y dos enums más, que el script todavía no incluye: `programStatus.state` (`working`, `idle`, `done`, `blocked`) y `programStatus.kind` (`permission`, `question`). Sin ellos, el script aborta si hay una terminal activa.

## Qué no se pudo probar

- **Segunda máquina**, Linux, macOS y WSL. Tampoco `--environment` contra un Orca emparejado ni un SSH conectado.
- **El Orca de escritorio con agentes en marcha**: la prueba usó el servidor sin ventana. Tampoco Codex ni otros agentes, ni subagentes activos.
- La cancelación de un chat desde la interfaz, y responder a un permiso o a una pregunta: no se respondió a ninguno.
- Agente dormido a mitad de turno, `orcaSessionId: null`, y los resultados `superseded` y `unconfirmed`.
- Orca no instalado, `starting`, `graph_not_ready`, `runtime_access_denied`, `incompatible_runtime` y timeouts.
- El apagado real de la aplicación: se simuló con perfiles aislados.
- `agent wait` y el reintento idempotente de `agent launch` y `agent send`. Lanzar y enviar funcionaron en la prueba, pero no se examinaron sus fallos.
- Otras versiones de Orca y agentes distintos de Claude y Codex.

## Propuestas

Para el arquitecto (`adapter-core`):

1. Separar el resultado del último turno del estado, por ejemplo `lastTurnOutcome?` en `RuntimeSession`. Evita forzar "cancelado" dentro de `done` o `failed`.
2. Que `listSessions()` pueda declarar un inventario parcial (hosts omitidos, truncado). Hoy devuelve solo un array.
3. Que `probe()` devuelva un motivo tipado de indisponibilidad en lugar de solo `available: boolean`.

Las tres están aceptadas en ADR-005. De la prueba del 2026-12-31 salen dos más:

4. Añadir a la tabla de estados de ADR-005 el `working` contradicho por `programStatus`, y pasar a "Observado" `working`, `blocked`, `waiting` e `interruption`.
5. Decidir si `done` sin `outcome` y con `prompt` vacío debe ser `idle`. Hoy una terminal recién abierta se publica como `done`. Exige leer si `prompt` está vacío, sin sacarlo del adaptador.

Para cerrar el spike falta una segunda máquina.
