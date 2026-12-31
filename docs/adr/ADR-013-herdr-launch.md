# ADR-013: Lanzar agentes reales con Herdr

- **Estado:** aceptado. El usuario eligió Herdr; los detalles se pueden revisar
- **Fecha:** 2026-12-31
- **Referencias:** PROJECT.md §7, §8, §13.3 (F10, F11); ADR-005, ADR-006, ADR-008; [adaptadores](../protocol/adapters.md)

## Contexto

Orca no permite lanzar un agente con permisos restringidos (ADR-005). Herdr sí: pasa al agente los argumentos que se le den. Pero su forma de escribir a un agente es la terminal, y ahí Claude Code ejecuta como orden de shell lo que empieza por `!`, saltándose los permisos, y lee cualquier archivo nombrado con `@`.

## Decisión

`adapter-herdr` lanza Claude Code, le escribe, dice su estado y lo para. Solo se anuncia con versiones de Herdr probadas (0.9.5 en Windows) y solo actúa con `start --control` y la política local.

1. **El texto remoto nunca pasa por la terminal ni por un argumento.** Va a `.crewboard-<azar>/message.md`, dentro del worktree del agente. Lo que se envía es una frase fija que pide leerlo y trabajar en la raíz del repositorio; sin lo segundo, el agente escribía junto al mensaje, donde Git lo ignora. La carpeta es nueva en cada mensaje, así que no se sigue nada que el agente dejara allí, y lleva un `.gitignore` con `*`, para que `git add -A` no la incluya.
2. **Permisos fijos: leer y editar en su carpeta.** `--permission-mode acceptEdits --restricted --setting-sources "" --strict-mcp-config --tools "Read,Write,Edit"`. Sin shell, red, MCP ni ajustes o hooks del usuario o del repositorio. No hay opción para cambiarlos. El dueño solo puede elegir el modelo.
3. **Se verifican.** Tras lanzar, y antes de cada mensaje o cancelación, se comparan los argumentos del proceso (`pane process-info`) con los pedidos, que incluyen un id de sesión que solo conoce el conector. El programa no puede ser un archivo del worktree, y no se lanza si en su raíz hay un `claude` ejecutable: `cmd.exe` lo preferiría al del PATH. Si al lanzar no coinciden, se cierra ese panel y el resultado es `unknown`.
4. **Un worktree y una rama por lanzamiento** (`crewboard/cb-…`), desde el commit que el dueño tenga abierto, en `<carpeta del conector>-worktrees`: fuera de la carpeta de la credencial y con los mismos permisos privados. El repositorio configurado tiene que ser la raíz de uno de Git: un worktree lo trae entero. Los crea Git con los hooks desactivados; `herdr worktree create` los ejecuta. Después el conector no vuelve a ejecutar Git ni nada en esa carpeta, y no la borra.
5. **Solo lo suyo.** `herdr.json` recuerda qué lanzó. Un agente es nuestro si coinciden nombre, panel y terminal. Los demás ni se publican ni se tocan. Si Herdr se reinicia, los restaura en otra terminal y dejan de ser nuestros, aunque cuentan para el tope.
6. **Nunca se responde a un aviso.** Si Claude pide confianza en el repositorio o un permiso, la sesión queda en `waiting_input` hasta que el dueño conteste en Herdr. La primera frase es un argumento del lanzamiento: espera detrás del aviso y no hay que reenviarla. No se envían mensajes a un agente que espera o cuyo estado no se conoce.
7. **Cancelar cierra su panel** y comprueba que ya no existe. `Escape` no sirve: contestaría a un aviso y dejaría el agente vivo. El trabajo queda en el worktree.
8. **No se lee la terminal** ni se usa `agent read`.
9. **Dos topes.** `maxActiveAgents` cuenta los ocupados, al lanzar y al escribir a uno parado. `maxOpen`, 10 por defecto, cuenta en Herdr los lanzados y sin cerrar, trabajen o no; al superarlo el lanzamiento falla sin efecto.
10. **Ante la duda, `unknown`.** Solo es `failed` si es seguro que no se lanzó. No se reintenta nada.

### Estados

| Herdr | `state` | Evidencia |
|---|---|---|
| `blocked` | `waiting_input` | Observado, con el aviso de confianza |
| `working`, `done` | El mismo | Observado |
| `idle` | `idle` | Observado antes del primer turno. Según Herdr, también es un `done` que el dueño ya ha visto |
| Otro | `unknown` | – |
| Panel cerrado por una cancelación | `done`, con `cancelled` si estaba ocupado, durante 24 h | Observado |

El hook de Herdr no se carga con `--setting-sources ""`: el estado sale de cómo Herdr interpreta la pantalla. `done` e `idle` no dicen si el turno acabó bien, y no se publica resultado.

## Fase 2: orquestador (esbozo, sin implementar)

El usuario quiere que el agente lanzado pueda repartir trabajo entre otros.

- **No recibe la CLI de Herdr ni un shell.** Con cualquiera de las dos tendría acceso total a la máquina.
- Recibe cuatro herramientas que expone el conector por un servidor MCP local, el único de su `--mcp-config`: crear, consultar, escribir y parar agentes.
- Cada llamada pasa por la misma política local, el mismo perfil y el mismo tope de agentes. Los hijos no reciben esas herramientas: un solo nivel.
- Solo ve y maneja a sus hijos. La autorización va ligada a su sesión, no a un dato que él envíe.
- El texto entre agentes sigue la regla 1 y se trata como no fiable.
- Consultar devuelve estado y rama, no conversación.

Por decidir: cómo se representan los hijos como runs (ADR-008), si se cancelan con el padre, el tope por orquestador y quién junta las ramas. Exige otro ADR y revisión de seguridad.

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| Enviar el texto escapado con `agent prompt` | Depende de qué interprete cada versión de Claude Code |
| `claude -p` sin Herdr | El dueño no podría ver al agente ni contestarle |
| Borrar el worktree al terminar | Se perdería trabajo sin revisar, y Git se ejecutaría en una carpeta que el agente ha escrito |
| Aceptar por el usuario el aviso de confianza | Es una decisión suya sobre su máquina |

## Consecuencias

- El agente no puede ejecutar pruebas ni hacer commits: edita, y una persona revisa y confirma los cambios.
- El dueño tiene que haber confiado antes en el repositorio en Claude Code. Si no, el primer lanzamiento espera.
- No es un sandbox: el límite lo aplica Claude Code, con el usuario del dueño. `CLAUDE.md` del repositorio puede influir en el agente, no en sus herramientas.
- **Los archivos que escribe son código no revisado.** Quien ejecute algo en ese worktree lo ejecuta con sus permisos.
- **Revisar con Git también puede ejecutar código.** El agente puede escribir en una subcarpeta un repositorio falso cuya configuración ejecuta una orden (`core.fsmonitor`) con un `git status` dentro de ella. Comprobado; lo evita `safe.bareRepository=explicit`, que el conector recomienda y no cambia, porque es la configuración del dueño.
- Lo que Git ignora no sale en la revisión. El README pide `git status --ignored` y ejecutar lo revisado en otro checkout.
- El panel abre el shell del dueño y Herdr puede consultar Git en el worktree. Ambos quedan fuera del control del conector.
- Entre comprobar el estado y escribir pasan milisegundos. Herdr rechaza el envío si reconoce un aviso; uno que no reconociera recibiría la frase fija y un Intro.
- Si el dueño dejó texto a medio escribir en el panel, la frase fija se envía detrás de él. Comprobado: si ese texto empieza por `!`, se ejecuta como orden, con la frase como argumento. El conector no lo detecta, porque no lee la terminal.
- **Riesgo sin comprobar:** tras reiniciarse, Herdr podría reanudar un agente sin sus restricciones. El conector no le escribe ni lo cierra, porque ya no es suyo; tiene que cerrarlo el dueño.
- El límite de agentes ocupados solo cuenta, en Herdr, los que lanzó el conector.
- Un repositorio que tarda más de 20 s en crear el worktree no se puede usar.
- Los worktrees y ramas se acumulan hasta que el dueño los borra.

**Se revisa si** cambia la versión de Herdr, si Claude Code cambia estas opciones o si se prueba en Linux o macOS.

## Cómo se comprobará

1. `packages/adapter-herdr/test` pasa la batería de contrato y cubre las reglas con un Herdr falso y Git real. Ya se ejecuta.
2. Con Herdr real y el conector completo contra un servidor simulado, en un repositorio nuevo: lanzar, ver `waiting_input`, rechazar un mensaje y cancelar. Hecho el 2026-12-31.
3. Lo mismo en un repositorio de confianza, con haiku: el agente termina la tarea, atiende dos mensajes, `--restricted` le niega leer un archivo de fuera sin mostrar ningún aviso, y cancelar cierra solo su panel. Hecho el 2026-12-31.
4. **Pendiente:** Linux, macOS y otras versiones de Herdr.
