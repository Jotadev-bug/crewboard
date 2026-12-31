# ADR-005: Integración con Orca por CLI y capabilities

- **Estado:** propuesto
- **Fecha:** 2026-12-26
- **Referencias:** PROJECT.md §7, §8.4, §13.3; ADR-001; [spike DEV-002](../spikes/orca/README.md)

## Contexto

ADR-001 fija que Orca se usa sin modificar y a través de su CLI. El spike probó la versión 1.4.313 en Windows y encontró que:

- El inventario de solo lectura funciona. La fuente más completa es `worktree ps`.
- Un turno fallido o cancelado también llega como `done`. El resultado va aparte.
- `status` responde bien con Orca apagado, y un listado puede venir incompleto.
- Orca lanza agentes con acceso total por defecto y la CLI no permite restringirlo.
- No hay forma fiable de cancelar una sesión cualquiera.
- Las respuestas traen rutas absolutas, prompts y mensajes.
- `working`, `blocked` y `waiting` no se llegaron a observar entonces. Se capturaron el 2026-12-31, con agentes de Claude reales.

El contrato de §7.3 no podía expresar varios de estos casos.

## Decisión

### Qué operaciones se activan

`adapter-orca` ejecuta la CLI instalada y declara lo que puede hacer. Nadie supone una operación que `probe()` no anuncie.

| Capability | v1 | Qué haría falta para activarla |
|---|---|---|
| `listSessions` | Sí | – |
| `launch` | No | Que Orca permita fijar y verificar permisos restringidos en cada lanzamiento |
| `sendMessage` | No | Pruebas de `agent send` con consentimiento, y distinguir chat de terminal |
| `cancel` | No | Un comando de CLI que cancele cualquier sesión y lo confirme |

### Cambios en el contrato de §7.3

Se aceptan las tres propuestas del spike y se añaden cuatro cambios.

| Cambio | Motivo |
|---|---|
| `lastTurnOutcome` opcional: `succeeded`, `failed`, `cancelled` | Separa "qué hace ahora" de "cómo acabó el último turno". Si falta, no se sabe; nunca se supone éxito. |
| `listSessions()` devuelve `{ observedAt, sessions, omissions }` | `omissions` vacío significa inventario completo. Con contenido, no se puede concluir nada de una sesión ausente. |
| `probe()` devuelve un motivo cuando no está disponible | §7.3 ya exigía distinguirlos, pero solo ofrecía un booleano. |
| `probe()` incluye `versionTested` | Orca publica más de una versión al día; ver más abajo. |
| Desaparece `title` y se añade `branch` | Orca deriva los títulos de la conversación (invariante 5). La rama ayuda a reconocer la sesión sin exponer contenido. |
| `cancel` y `sendMessage` devuelven `accepted` o `unknown` | `void` y un booleano no podían expresar incertidumbre (invariante 6). |
| `simulated` en el adaptador | Lo simulado se etiqueta (invariante 10). |

### Estados

| Orca (`state` + `outcome`) | `state` | `lastTurnOutcome` | Evidencia |
|---|---|---|---|
| `working` | `working` | – | Observado |
| `working`, con el agente principal en `working` y `programStatus` en `idle` | `unknown` | – | Observado en terminal, tras una interrupción |
| `blocked`, `waiting` | `waiting_input` | – | Observado |
| `done` + `success` | `done` | `succeeded` | Observado |
| `done` + `failure` | `failed` | `failed` | Observado |
| `done` + `cancellation` | `done` | `cancelled` | Observado |
| `done` sin `outcome`, en una terminal viva con `prompt` vacío | `idle` | – | Observado |
| Lo mismo, con `programStatus` distinto de `idle` | `unknown` | – | Observado con `working`, mientras empieza el primer turno |
| `done` sin `outcome`, en los demás casos | `done` | – | Observado |
| `done` + `interruption` | `unknown` | – | Observado: el proceso murió a mitad de turno |
| `done` + cualquier otro valor | `unknown` | – | En el código, no observado |
| Otro `state` | `unknown` | – | No observado |

**Por qué una cancelación es `done` + `cancelled`.** El turno acabó y la sesión sigue ahí, igual que en los demás `done`. No es un fallo: alguien la interrumpió, y pintarla como error daría una alarma falsa. Tampoco es `idle`, que significa que no consta ningún turno. Añadir `cancelled` a `RuntimeState` mezclaría de nuevo estado y resultado.

**Por qué `programStatus` puede contradecir a `state`.** Es lo que dice de sí mismo el programa de una terminal. Tras interrumpirlo, Orca mantiene `working` unos dos minutos aunque el programa ya esté en reposo. Se publica `unknown` porque las dos señales se contradicen. Con subagentes activos el agente principal figura en `done`, y la sesión sigue siendo `working`.

**Límites de `idle`.** De `prompt` solo se mira si está vacío; su texto se descarta al validar. Una terminal interrumpida acaba dejando la misma fila que una recién abierta, así que también pasa a `idle` y la cancelación no consta. En terminal, un turno terminado con éxito tampoco trae `outcome`: es `done` sin resultado.

`failed` solo admite resultado `failed` o ausente, y `done` no admite `failed`: el fallo tiene una única representación y el esquema rechaza el resto.

**El resultado de un turno no cierra el run.** Un run no pasa a `SUCCEEDED`, `FAILED` ni `CANCELLED` solo por `lastTurnOutcome` (§10.2). La interfaz lo muestra y sugiere revisar.

### Reglas de `adapter-orca`

1. **Inventario:** `worktree ps --limit 10000 --json`. Solo sesiones con `hostId: "local"`; las de otros hosts de Orca quedan fuera del alcance de v1 y no cuentan como omisión. Sin ningún worktree, Orca no incluye `local` en `hostIds` y se declara `hosts_omitted`, salvo que no haya repositorios configurados.
2. **`kind`:** `unknown`. `worktree ps` no lo informa, y no se deduce del formato de `paneKey`, que es interno. Se resolverá con `agent list` cuando haga falta para mensajería.
3. **`externalId`:** `orcaSessionId`. Si no cumple el formato del contrato, `sha256.` seguido del hash en hexadecimal. Si es `null`, la fila se descarta y se declara `unidentified_sessions`. Si varias filas comparten id y se contradicen, queda una sesión `unknown` con lo que coincide y se declara `unidentified_sessions`; si difieren en `repositoryRef`, se conserva el primero por orden alfabético. Un `agentType` nulo o no válido es `unknown`.
4. **`workspaceRef`:** `ws-` y los 32 primeros caracteres hexadecimales del SHA-256 de `worktreeId`, que contiene la ruta.
5. **`repositoryRef`:** el `local_ref` de la configuración cuya ruta coincide con la del worktree o su repositorio. Si no hay, la sesión se descarta en el adaptador, sin omisión.
6. **Omisiones:** `truncated` si Orca lo dice; `hosts_omitted` si falta `local` en `hostScope.hostIds`; `invalid_sessions` si una fila no valida. Si no valida la respuesta entera, error `unexpected_response`. `invalid_sessions` y el límite de 500 solo cuentan filas de repositorios configurados o imposibles de atribuir. Un worktree enlazado con agentes cuyo principal no aparece se declara `unidentified_sessions` solo si falta en la lista el principal de algún repositorio configurado. Sin repositorios configurados no hay omisiones.
7. **Proceso:** ejecutable con ruta absoluta local (en Windows, con letra de unidad) configurada por el dueño, `orca.exe` en Windows, argumentos separados, sin shell y sin `ORCA_*`, `CREWBOARD_*`, `ELECTRON_*`, `DATABASE_URL` ni `NODE_OPTIONS`. Límite de salida de 16 MB. Tiempo máximo de 10 s para `status` y 15 s para el inventario. `status` suele tardar 1 s, pero superó los 5 s con la máquina cargada; 10 s siguen por debajo del heartbeat de 15 s.
8. **Errores:** se clasifican por `error.code`. Ni `error.message` ni la salida en bruto se registran o salen del adaptador.
9. **Sondeo:** el intervalo de §8.4 se cuenta desde que termina la llamada anterior. Nunca hay dos a la vez.

| Señal de Orca | Motivo o error |
|---|---|
| `ENOENT` al arrancar el proceso | `not_installed` |
| `reachable: false`, `runtime_unavailable`, `starting`, `graph_not_ready`, tiempo agotado en `status` | `runtime_unreachable` |
| `incompatible_runtime` | `incompatible_version` |
| `runtime_access_denied`, `EACCES`, `EPERM` | `permission_denied` |
| Salida que no es JSON, esquema no válido u otro código | `unexpected_response` |
| `runtime_timeout` | `timeout` en el inventario y `runtime_unreachable` en `status` |
| Tiempo agotado en el inventario | `timeout` |

### Versiones no probadas

Manda el esquema, no el número de versión. Una versión sin fixtures funciona en solo lectura con `versionTested: false`; campos nuevos se ignoran y estados nuevos son `unknown`. Las operaciones con efectos solo se anunciarán en versiones con fixtures.

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| RPC interno del runtime | Ofrece `cancel`, pero no es una interfaz soportada y puede cambiar sin aviso. |
| Leer los ficheros o la base de datos de Orca | Prohibido por ADR-001 y §7.4. |
| `agent list` como fuente | Es más rápido, pero no trae el resultado del turno. |
| `terminal send --interrupt` como cancelación | Es entrada de teclado, sin confirmación. |
| Activar `launch` con un aviso | El agente tendría acceso total a la cuenta del usuario. |
| Bloquear versiones no probadas | Dejaría el producto inservible tras cada actualización de Orca. |
| Publicar el título solo con permiso del dueño | Añade una opción que gestionar. Se puede incorporar después sin romper el contrato. |

## Consecuencias

- A favor: el adaptador cubre F05 y F06 sin tocar conversaciones ni permisos.
- En contra: F10 y F11 no estarán disponibles con Orca en v1. El usuario inicia el agente a mano y vincula la sesión.
- En contra: sin título, varias sesiones del mismo agente en la misma rama son difíciles de distinguir.
- En contra: con llamadas de hasta 6,9 s más 2–3 s de espera, el objetivo de detección de §2.3 (p95 ≤ 5 s) puede no cumplirse. DEV-010 lo mide; si falla, la primera opción es sondear `agent list` y usar `worktree ps` solo cuando algo cambie.
- En contra: `worktree ps` no lista los worktrees ocultos en la barra lateral de Orca ni lo avisa. Por eso la ausencia de una sesión nunca significa que haya terminado, tampoco con `omissions` vacío.
- En contra: `worktree ps` puede seguir enviando `working` en filas sin evidencia reciente.
- En contra: en terminal, el primer `working` puede llegar unos 5 s tarde, y un turno corto puede no verse.
- Los estados solo se han observado con Claude en Windows. Con otros agentes, la tabla se apoya en el código de Orca.

**Se revisa si** Orca ofrece permisos por lanzamiento, cancelación o eventos en su CLI, o si las capturas con otros agentes o sistemas contradicen la tabla de estados.

## Cómo se comprobará

1. `packages/adapter-core/src/orca-fixtures.test.ts` representa en el contrato todas las sesiones de los fixtures, sin datos privados. Ya se ejecuta.
2. En DEV-010, `adapter-orca` supera `adapterContractCases` con respuestas grabadas y cubre cada fila de las dos tablas anteriores.
3. En DEV-010, una prueba fija en el entorno `ORCA_ENVIRONMENT` y comprueba que el proceso no lo recibe.
4. En DEV-010, una prueba busca en registros e inventario las rutas y textos de los fixtures, y no encuentra ninguno.
5. En DEV-010 se mide el retraso de detección con Orca real.
6. Con autorización del usuario se capturan `working`, `blocked` y `waiting`, y se actualiza la columna de evidencia. Hecho el 2026-12-31 ([detalle](../spikes/orca/README.md#prueba-con-un-agente-en-marcha)).
