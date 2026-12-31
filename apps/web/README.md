# @crewboard/web

Interfaz web de Crewboard (Next.js). Consume los DTO de `@crewboard/protocol`; contrato: [rest.md](../../docs/protocol/rest.md). Cuentas y sesiones: [ADR-002](../../docs/adr/ADR-002-auth-sessions-memberships.md).

## Arrancar

| Comando                                                     | Qué hace                                                                         |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `pnpm --filter @crewboard/web dev`                          | Con la API real, que tiene que estar en marcha ([cómo](../api/README.md))        |
| `pnpm --filter @crewboard/web demo`                         | Con datos simulados en la memoria de la pestaña, etiquetados. Sin API ni cuentas |
| `pnpm build` y después `pnpm --filter @crewboard/web start` | Compilada. No incluye los datos simulados                                        |
| `pnpm --filter @crewboard/web test:e2e`                     | Pruebas de navegador, contra la demo                                             |

Con una base de datos vacía no hay ninguna cuenta: el operador crea la organización con `create-organization` y entrega el enlace que imprime, que se abre en esta web.

## La API, en el mismo origen

`proxy.ts` envía `/api/*` a `API_URL` (por defecto, `http://127.0.0.1:3001`). Se lee al arrancar, no al compilar. La web no lee el `.env` de la raíz, que tiene secretos que no necesita: usa su entorno o `apps/web/.env.local`.

- `PUBLIC_BASE_URL` de la API tiene que ser la dirección exacta que se ve en el navegador. Con `127.0.0.1` en vez de `localhost`, los cambios dan 403 `origin_rejected`.
- En producción, el proxy inverso envía `/api` directamente a la API. Si pasara por la web, la API contaría a todo el mundo como una sola dirección. No añadas la web a `TRUSTED_PROXIES`: reenvía la cabecera `X-Forwarded-For` que mande el cliente.

## Cómo está hecha

- Las páginas solo conocen la interfaz `CrewboardApi` (`lib/api/client.ts`), con dos implementaciones: `HttpApi` y `MemoryApi` (la demo, que se centra en el tablero). Ambas validan las respuestas.
- `ApiError` es una respuesta de la API. `NoResponseError` significa que no se sabe qué pasó: tras un cambio se muestra "Requiere reconciliación" y se recarga; nunca se repite solo. Las lecturas sí se reintentan, respetando `Retry-After`.
- Si la sesión termina con datos en pantalla, se conservan y se ofrece entrar en otra pestaña. Si no hay nada que perder, lleva a `/login` y vuelve. Si entra otra persona, se olvida todo lo anterior.
- El flujo de eventos (`lib/api/live-updates.ts`) es uno por pestaña y organización. Un evento solo invalida consultas. Si se cae más de 5 s, los datos se marcan como antiguos. La demo no tiene eventos.
- El agente vinculado a cada tarea se lee aparte del tablero (`GET /sessions`, [ADR-011](../../docs/adr/ADR-011-session-task-link.md)), tras los eventos y cada 15 s. `features/board/sessions.ts` decide si su estado es actual o el último conocido, y por qué. Si no se puede leer, se dice: nunca se muestra como «sin agente».
- Las ejecuciones (runs, [ADR-008](../../docs/adr/ADR-008-durable-commands.md)) se leen igual. `lib/runs.ts` dice qué se puede hacer con cada una y por qué no se puede lanzar en un equipo. Una incierta se muestra como «Requiere reconciliación» y no se repite: una persona indica su agente o la cierra. La `Idempotency-Key` nace al revisar la petición y se reutiliza si se pierde la respuesta.
- La política de cada equipo solo se muestra: se cambia en su máquina ([ADR-006](../../docs/adr/ADR-006-remote-control-policy.md)). Desde la web, su dueño da permisos a otras personas.
- Los tokens de `/invite#…` y `/reset#…` se quitan de la barra de direcciones y solo quedan en memoria: al recargar hay que volver a abrir el enlace.
- `lib/roles.ts` solo evita ofrecer lo que la API va a rechazar. Quien decide es la API.
