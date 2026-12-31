# @crewboard/connector

Conector local de Crewboard (CLI `crewboard`). Corre en el ordenador de cada persona y siempre inicia él la conexión. Emparejamiento, credencial y motivos: [ADR-010](../../docs/adr/ADR-010-device-pairing.md). Contrato: [rutas del conector](../../docs/protocol/README.md#conector).

Se empareja, envía heartbeats, renueva su credencial y publica el inventario de agentes de los repositorios que elijas. Arranca siempre en `monitor`, que solo lee; aceptar órdenes exige permitirlas en esta máquina y pedirlo al arrancar.

## Usar

Desde la raíz, después de `pnpm turbo run build --filter=@crewboard/connector`:

| `pnpm --filter @crewboard/connector crewboard …`         | Qué hace                                                                                                                                 |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `pair --server <origen> [--label <nombre>]`              | Pide el código de la web, o lo lee de la entrada estándar. Sin `--label` usa el nombre del equipo                                        |
| `start`                                                  | Se conecta, en primer plano. Ctrl+C lo detiene; los agentes siguen                                                                       |
| `start --control`                                        | Lo mismo, y acepta las órdenes que hayas permitido. No arranca si no hay ninguna                                                         |
| `unpair`                                                 | Revoca el host y borra la credencial. Si el servidor no lo confirma, la borra igual, avisa y termina en 1                                |
| `repositories`                                           | Muestra qué se publica                                                                                                                   |
| `repositories add <carpeta> --ref <nombre>`              | Publica los agentes de ese repositorio, con ese nombre                                                                                   |
| `repositories remove <nombre>`                           | Deja de publicarlos                                                                                                                      |
| `control <nombre> --allow <acciones> [--agents <tipos>]` | Permite órdenes en ese repositorio: `launch_agent`, `send_message` y `cancel_agent`, separadas por comas. Lanzar exige decir qué agentes |
| `control <nombre> --off`                                 | No acepta órdenes en él. Es lo que hay por defecto                                                                                       |
| `control --max-agents <n>`                               | No lanza, ni escribe a uno parado, si ya hay `n` agentes ocupados, los lanzara quien los lanzara. De 1 a 20; por defecto, 1              |
| `orca <ejecutable>`                                      | Dónde está Orca, con ruta completa (en Windows, `orca.exe`). `off` deja de usarlo                                                        |
| `herdr <ejecutable> [--model <nombre>] [--max-open <n>]` | Dónde está Herdr, para lanzar agentes de Claude Code. Guarda también qué Git hay en el PATH. `off` deja de usarlo                        |

Códigos de salida: 0, bien; 1, error, explicado en la salida de error; 2, uso incorrecto.

## Qué se publica

**Nada por defecto.** Hacen falta las dos cosas: `orca` o `herdr`, y al menos un repositorio. Se guardan en `config.json`, en la carpeta del conector; solo tú lo cambias y `start` lo lee al arrancar. Una clave desconocida es un error.

- De cada agente sale: el nombre que diste al repositorio, el tipo de agente, el estado, cómo acabó su último turno, la rama y dos identificadores opacos. Nunca rutas, títulos ni conversaciones.
- Los agentes de otros repositorios no salen del equipo y no se avisa de que existen.
- Al quitar un repositorio, sus agentes dejan de figurar como listados. El servidor conserva lo último que supo de ellos.
- `unpair` no borra `config.json`. `pair` recuerda qué verá la organización nueva.

## Control remoto

Motivos y riesgos: [ADR-006](../../docs/adr/ADR-006-remote-control-policy.md).

- **Quien pueda pedir un lanzamiento hace trabajar a un agente en tu ordenador, con tu usuario y con las instrucciones que quiera.** Pueden tú y quienes elijas en la web, y también quien se haga con tu cuenta o con el servidor.
- Decide `config.json` y nada más: ningún mensaje del servidor lo cambia ni activa el control. `start --control` lo relee antes de aceptar cada orden, pero solo para quitar: `control --off` vale desde la siguiente; para permitir algo nuevo, reinícialo.
- El límite de agentes cuenta los que trabajan, los que esperan, los de estado desconocido y los que lanzó este conector en los últimos 15 minutos y aún no figuran. Si el inventario está incompleto, no lanza.
- Mensajes y cancelaciones llegan solo a los agentes que lanzó este conector.
- **Orca no puede lanzar agentes todavía**: los inicia con acceso total y su CLI no permite restringirlo (ADR-005). Con él, `--control` no añade nada.
- **Tampoco recibe mensajes ni cancelaciones con Orca.** Su CLI sabe escribir en un chat abierto (`agent send`), pero solo aceptan mensajes los agentes que lanzó este conector, y con Orca no hay ninguno. No tiene orden para cancelar.
- **Entregado no es respondido.** Un mensaje aceptado significa que el runtime lo tomó; una cancelación aceptada, que se pidió parar. El estado del agente lo da el inventario.
- **Para lanzar agentes hace falta Herdr**: ver abajo.
- Al conectar, `start --control` dice qué has permitido y el runtime no admite.

### Agentes en Herdr

Motivos y límites: [ADR-013](../../docs/adr/ADR-013-herdr-launch.md). Probado con Herdr 0.9.5 en Windows; con otra versión solo se lee.

- Herdr tiene que estar abierto y Claude Code, en el PATH de sus paneles.
- Cada lanzamiento crea una rama `crewboard/cb-…` y su carpeta en `<carpeta del conector>-worktrees`, desde el commit que tengas abierto, y abre un workspace en Herdr.
- El agente solo puede leer y editar archivos de esa carpeta: no ejecuta órdenes, ni pruebas, ni hace commits. Ninguna orden cambia eso.
- El repositorio configurado tiene que ser la raíz de uno de Git: el agente recibe el repositorio entero, así que con una subcarpeta no se lanza nada.
- No se lanza si en la raíz hay un archivo que el shell pueda tomar por Claude, como `claude.exe` o `claude.cmd`.
- Puede haber 10 agentes abiertos a la vez, trabajen o no; `--max-open` lo cambia, de 1 a 50. Para dejar sitio, cancélalos o cierra sus paneles.
- Si dejas texto a medio escribir en el panel de un agente y llega un mensaje, se envían juntos.
- **Si Herdr se reinicia, puede reabrir los agentes sin estas restricciones.** Ciérralos y lánzalos de nuevo.
- Si Claude pregunta si confías en el repositorio, o pide un permiso, contesta tú en Herdr. Mientras tanto figura como esperando respuesta y no recibe mensajes.
- Cancelar cierra el panel del agente. Su carpeta se conserva.
- Solo se publican los agentes que lanzó este conector. Los demás paneles no se miran ni se tocan, y no cuentan para el límite.
- `herdr.json` recuerda cuáles son. Si se borra, o si Herdr se reinicia, el conector deja de manejarlos.

#### Revisar lo que hizo

Todo lo que hay en esa carpeta lo ha podido escribir el agente, y **Git también puede ejecutarlo**: basta con que una subcarpeta parezca un repositorio, con su propia configuración, y uses Git dentro de ella, a mano o con un editor o un prompt que lo haga por ti.

1. Una vez, en tu equipo: `git config --global safe.bareRepository explicit`. `crewboard herdr` avisa si falta.
2. Mira los cambios desde la raíz del worktree, con `git status --ignored` y `git diff`. Sin `--ignored` no sale lo que Git ignora, como `node_modules`, `dist` o la carpeta de los mensajes.
3. No instales, compiles ni pruebes nada ahí. Confirma lo revisado y ejecútalo en otro checkout limpio: así no llega lo ignorado.
4. Borra el worktree con `git worktree remove`; el conector no lo hace.

### Órdenes

Motivos: [ADR-008](../../docs/adr/ADR-008-durable-commands.md).

- Una cada vez. Se comprueba la política, se guarda la intención en `state.db`, se pide permiso al servidor y solo si lo da se llama al runtime.
- **Un efecto no se repite nunca.** Si no se sabe si ocurrió (el conector se cerró a medias, o el runtime no contestó en 60 s), el resultado es `unknown` y decide una persona: `start` avisa de que mires si el agente está en marcha, y el run se resuelve en la web. Volver a lanzar es siempre un run nuevo.
- Mientras un resultado no llegue al servidor no se piden más órdenes. Tras un cierre, se envía lo pendiente antes de nada.
- `state.db` guarda de cada orden qué era, dónde y cómo acabó, durante 30 días. Nunca el título, las instrucciones ni el mensaje.
- Ctrl+C espera a que el runtime conteste a la orden en marcha; otro Ctrl+C termina al momento.
- Solo puede haber un `start --control` en cada equipo.

## Inventario

- Se lee 2,5 s después de la lectura anterior si hay algún agente trabajando o esperando, o si se acaba de cumplir una orden, y a los 15 s si no. Se envía si cambia algo, y al menos una vez por minuto.
- **Si no se puede leer Orca, no se envía nada**: el heartbeat dice el motivo y el servidor conserva lo último. No es lo mismo que una lista vacía.
- `state.db` (SQLite) guarda la última foto de cada adaptador y su contador, antes de enviarla. Sin conexión se conserva solo la última. Si se borra, el conector empieza otro `epoch`.

## La credencial

`credentials.json`, en `%LOCALAPPDATA%\crewboard` (Windows), `~/Library/Application Support/crewboard` (macOS) o `~/.config/crewboard` (Linux). `CREWBOARD_HOME`, con una ruta absoluta, cambia la carpeta.

- Solo la puede leer tu usuario. **Cualquier programa que ejecutes, incluidos tus agentes, también puede.**
- `start` no arranca si otros usuarios pueden leerla, si pueden usar `config.json` o si la carpeta o esos archivos son de otro usuario, y dice cómo corregirlo. En Windows acepta además a SYSTEM y a los administradores, que pueden leerla de todos modos.
- Un `start` en marcha no cambia de emparejamiento: si ejecutas `unpair`, o `pair` después, termina con error al recibir una orden o cuando el servidor rechaza su credencial.
- `pair` no cambia los permisos de una carpeta que ya tenga otros archivos: pide una vacía.

## Agentes simulados

Solo para desarrollo: `pnpm --filter @crewboard/connector crewboard:mock start` usa `adapter-mock` en lugar de Orca, con un agente por repositorio configurado, y todo sale etiquetado como simulado. `CREWBOARD_MOCK_SCENARIO` puede señalar un JSON con `sessions`, `omissions`, `unavailable`, `launchOutcome` y `requestOutcome` (`unknown` simula un mensaje o una cancelación con duda), que se aplica cada vez que cambia.

Con `--control` acepta órdenes, pero lanzar solo crea una sesión simulada, que se pierde al cerrar el conector. Los agentes simulados del principio cuentan como ocupados: sube el límite con `control --max-agents`.

## Probar

`pnpm --filter @crewboard/connector test`, con el build de sus dependencias. Usa un servidor HTTP simulado y carpetas temporales; no necesita la API.
