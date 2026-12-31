# ADR-006: Política local y permisos de control remoto

- **Estado:** aceptado. Decidido por el arquitecto en ausencia del usuario, que delegó las decisiones; todas se pueden revisar
- **Fecha:** 2026-12-31
- **Referencias:** PROJECT.md §8.5, §13.2, §13.3, §17 (DEV-013); ADR-005, ADR-008, ADR-010; [rutas](../protocol/rest.md#control-remoto-de-un-host-dev-013), [conector](../protocol/README.md#política-local)

## Contexto

Lanzar un agente ejecuta algo en el ordenador de una persona. Hay que decidir quién puede pedirlo, quién lo autoriza y qué ocurre cuando servidor y máquina no están de acuerdo.

## Decisión

**1. Tres condiciones, y todas hacen falta.**

| Condición | Quién la pone | Dónde se comprueba |
|---|---|---|
| Ser dueño del host o tener una concesión suya | El dueño, en la web | API |
| El repositorio, la acción y el tipo de agente están permitidos en la máquina | El dueño, en su máquina | Conector. La API lo comprueba antes solo para responder pronto |
| El adaptador anuncia la capability | El runtime | Conector, y la API antes |

El conector decide con su archivo, nunca con lo que diga el servidor. Ningún mensaje cambia ese archivo.

**2. `monitor` siempre, salvo que se pida control al arrancar.** `crewboard start` arranca en `monitor` aunque la configuración permita cosas. `crewboard start --control` aplica lo configurado y se niega a arrancar si no hay ningún repositorio con control. Qué se permite y cuándo son dos decisiones distintas.

**3. La política es por repositorio.** Cada uno puede llevar `control`, con las acciones permitidas y los tipos de agente. Sin él, no acepta órdenes. No hay comodines.

**4. Un heartbeat `monitor` que anuncia control no es válido.** `HeartbeatRequestSchema` exige que `launch`, `sendMessage` y `cancel` sean `false` y que `control` esté vacío. La API responde 400 `validation_failed` y no guarda nada. No lo corrige en silencio: es un conector defectuoso o manipulado, y adivinar cuál de los dos datos es cierto ocultaría el fallo. Los conectores actuales siempre envían `false`.

**5. Las concesiones son por persona y repositorio del host.** Las da solo el dueño; un admin puede quitarlas, no darlas ni dárselas. Cada una lista acciones. Lo efectivo es la intersección con la política local. Un `viewer` no puede tenerlas.

**6. Quitar un permiso anula lo que no ha empezado.** Retirar una concesión, expulsar, pasar a `viewer` y revocar el host pasan a `expired` las órdenes afectadas en la misma transacción. Lo ya empezado no se detiene, y la web lo dice.

**7. Mensajes y cancelaciones, solo a sesiones lanzadas por ese conector.** Lo comprueba en su diario. Un servidor comprometido no puede escribir en una sesión que el dueño abrió a mano, quizá con más permisos.

**8. Lanzar exige permisos restringidos.** Un adaptador solo anuncia `launch` si puede fijar y verificar los permisos del agente en cada lanzamiento (ADR-005). El conector nunca los desactiva.

### Diferencias con PROJECT.md

- §13.2 define las concesiones por `repository_id`. Se usa `repository_ref`, el nombre que el dueño dio al repositorio en su máquina: es lo único que el conector puede comprobar, y todavía no hay forma de registrar repositorios en un proyecto. `host_repo_bindings` queda sin uso, también en DEV-017 (ADR-012).
- §13.2 marca las concesiones retiradas con `revoked_at`. Aquí se borran; el historial está en la auditoría.
- §8.5 propone YAML, `allow` global y `command_timeout_seconds`. Se mantiene `config.json`, los permisos van por repositorio y el tiempo máximo es fijo (`COMMAND_TIMEOUT_SECONDS`).

## Migración necesaria (primera mitad de la `0005`)

| Tabla | Cambio |
|---|---|
| `hosts` | `control jsonb NOT NULL DEFAULT '[]'`, con `CHECK (jsonb_typeof(control) = 'array')`. Lo último que declaró el conector |
| `host_control_grants` (nueva) | `org_id`, `host_id`, `user_id`, `repository_ref text`, `allowed text[]`, todas `NOT NULL`, y `created_at` |
| `host_control_grants` | `PRIMARY KEY (org_id, host_id, user_id, repository_ref)` e índice `(org_id, user_id)` |
| `host_control_grants` | FK `(org_id, host_id)` a `hosts` y `(org_id, user_id)` a `organization_members`, sin cascada: si se olvida borrarla, expulsar falla en vez de dejarla viva |
| `host_control_grants` | `CHECK` de `repository_ref` con `LOCAL_REF`, de `allowed` contenido en `CommandKindSchema` y no vacío |

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| Que la API ponga a `false` lo que declara un host en `monitor` | Oculta el fallo del conector |
| Activar el control desde la web | Quien robe la sesión del dueño ampliaría la política de su máquina |
| Confirmar cada lanzamiento en la máquina | Impide el uso previsto, con el dueño ausente. Se puede añadir como opción local |
| Concesiones por rol o para toda la organización | Un cambio de rol daría acceso a ordenadores ajenos |
| Fijar la política firmada o su hash en cada orden | El conector vuelve a comprobarla al ejecutar; no aporta nada |

## Consecuencias

- Con `--control`, quien controle el servidor o la cuenta del dueño puede lanzar agentes con cualquier instrucción en esos repositorios. Los límites reales son la política local y los permisos del agente. `crewboard control` y la guía lo avisan.
- El texto de una tarea lo escribe cualquier `member` y acaba siendo la instrucción del agente. Por eso se lanza la versión que vio quien lo pide (`expectedVersion`).
- Un worktree no aísla el proceso (§13.3).
- Cambiar la política exige reiniciar el conector.
- **Orca no puede lanzar** (ADR-005): hoy todo esto solo se puede ejercitar con el adaptador simulado.

**Se revisa si** Orca ofrece permisos por lanzamiento, o si se añade un adaptador directo a un agente.

## Cómo se comprobará

Con las filas de DEV-013 en la aceptación de [rest.md](../protocol/rest.md#aceptación) y del [README](../protocol/README.md#aceptación-para-quien-lo-implemente).
