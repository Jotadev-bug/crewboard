# @crewboard/connector

Conector local de Crewboard (CLI `crewboard`). Corre en el ordenador de cada persona y siempre inicia él la conexión. Emparejamiento, credencial y motivos: [ADR-010](../../docs/adr/ADR-010-device-pairing.md). Contrato: [rutas del conector](../../docs/protocol/README.md#conector).

Hoy se empareja, envía heartbeats en modo `monitor` y renueva su credencial. **Todavía no informa de ningún agente** (`adapters: []`, hasta DEV-010) ni acepta comandos.

## Usar

Desde la raíz, después de `pnpm turbo run build --filter=@crewboard/connector`:

| `pnpm --filter @crewboard/connector crewboard …` | Qué hace                                                                                                  |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `pair --server <origen> [--label <nombre>]`      | Pide el código de la web, o lo lee de la entrada estándar. Sin `--label` usa el nombre del equipo         |
| `start`                                          | Se conecta, en primer plano. Ctrl+C lo detiene; los agentes siguen                                        |
| `unpair`                                         | Revoca el host y borra la credencial. Si el servidor no lo confirma, la borra igual, avisa y termina en 1 |

Códigos de salida: 0, bien; 1, error, explicado en la salida de error; 2, uso incorrecto.

## La credencial

`credentials.json`, en `%LOCALAPPDATA%\crewboard` (Windows), `~/Library/Application Support/crewboard` (macOS) o `~/.config/crewboard` (Linux). `CREWBOARD_HOME`, con una ruta absoluta, cambia la carpeta.

- Solo la puede leer tu usuario. **Cualquier programa que ejecutes, incluidos tus agentes, también puede.**
- `start` no arranca si otros usuarios pueden leerla, y dice cómo corregirlo. En Windows acepta además a SYSTEM y a los administradores, que pueden leerla de todos modos.
- `pair` no cambia los permisos de una carpeta que ya tenga otros archivos: pide una vacía.

## Probar

`pnpm --filter @crewboard/connector test`, con el build de sus dependencias. Usa un servidor HTTP simulado y carpetas temporales; no necesita la API.
