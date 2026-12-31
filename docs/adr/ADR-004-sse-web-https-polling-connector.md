# ADR-004: SSE para la web y polling HTTPS para el conector

- **Estado:** propuesto
- **Fecha:** 2026-12-26
- **Referencias:** PROJECT.md §2.3, §3.4, §8.4, §9.1, §9.3; ADR-003

## Contexto

Hay dos canales con necesidades distintas:

- **Backend → navegador:** avisar de cambios con p95 ≤ 2 s y recuperar lo perdido al reconectar.
- **Conector ↔ backend:** enviar inventario y recibir comandos desde equipos detrás de NAT, sin abrir puertos.

Ambos deben funcionar tras un proxy inverso corriente. La durabilidad ya la da PostgreSQL (ADR-003); el transporte solo entrega.

## Decisión

### Web: REST + SSE

Mutaciones y snapshots van por REST. `GET /api/v1/organizations/:orgId/events?after=<cursor>` abre el flujo SSE.

- **Reanudación:** cada evento lleva su cursor en `id:`. Al reconectar, el navegador repite la URL original y añade `Last-Event-ID`; si llegan ambos valores, **manda la cabecera**.
- **Resincronización:** si el cursor ya no sirve, el servidor responde 200, envía `event: resync` y cierra. No usa un código de error porque `EventSource` no se lo muestra a la página. El cliente cierra el flujo, pide un snapshot y abre otro.
- **Huecos:** los decide el servidor. El cliente puede ver saltos legítimos, porque no recibe los eventos que no tiene permiso para ver.
- **Uso del evento:** invalida consultas de TanStack Query. No se aplica como estado.
- **Latido:** cada 15 s, con el último cursor revisado en `id:` y sin `data:`. Mantiene viva la conexión y evita que el cursor envejezca cuando todo lo nuevo está filtrado.
- **Permisos:** sesión y membresía se comprueban al abrir, al reconectar y periódicamente con el flujo abierto. Una revocación lo corta en 5 s como máximo.

### Conector: HTTPS saliente con long polling

El conector siempre inicia la conexión y se autentica con su token de dispositivo. La organización sale del token.

- **Comandos:** `POST /api/v1/connector/commands/next` con espera de 20 s por defecto y 25 s como máximo. Devuelve un comando arrendado, o 204 si no hay.
- Durante la espera, el servidor no retiene ni transacción ni conexión del pool.
- Tras un 204 inmediato, el conector espera 2 s antes de repetir. Así un servidor sin long polling también cumple el contrato.
- **Heartbeat** (15 s) e **inventario** usan peticiones independientes; una espera de comandos no los bloquea.
- **Errores:** ante red caída, 429 o 5xx, espera creciente con variación aleatoria. Un 401 detiene el polling y pide volver a emparejar.
- Una respuesta HTTP correcta prueba la entrega, no la ejecución (ADR-008).

Todos los tiempos son valores iniciales configurables.

### Proxy

Web y API comparten origen. El proxy no almacena en búfer las respuestas SSE, su tiempo de espera de lectura es de al menos 60 s y sirve HTTP/2 a los navegadores.

### Diferencia con PROJECT.md

§9.1 propone `GET /connector/commands/next`. Se cambia a `POST` porque arrendar un comando modifica estado: un `GET` puede ser repetido o cacheado por clientes e intermediarios, y cada repetición consumiría una lease.

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| WebSocket para la web | El flujo es en un solo sentido. Habría que programar reconexión y reanudación, que `EventSource` ya incluye. |
| WebSocket o SSE para el conector | Conexión permanente que vigilar, sin ventaja apreciable con 20 hosts. |
| Polling desde la web | Más carga o más retraso, y también necesita cursor. |
| Webhooks o SSH hacia el conector | Exigen acceso entrante al equipo del usuario. |
| Broker (MQTT, NATS) | Otro servicio que instalar y asegurar. |

## Consecuencias

- A favor: HTTP estándar, fácil de depurar y compatible con NAT. Perder la conexión no pierde datos.
- En contra: habrá unas 20 peticiones de conectores abiertas de forma continua, más una por pestaña.
- Con HTTP/1.1 los navegadores limitan las conexiones por servidor, y varias pestañas pueden agotarlas. De ahí el requisito de HTTP/2; en desarrollo sin TLS la limitación permanece.
- `EventSource` nativo no envía cabeceras propias, así que el flujo se autentica con la cookie de sesión del mismo origen.
- Al detener la API hay que cerrar flujos y esperas para no bloquear el apagado.

**Se revisa si** se necesita comunicación bidireccional frecuente, como terminales en vivo (fuera del MVP).

- Además de por antigüedad (`EVENT_RETENTION_DAYS`), la purga conserva como mucho un millón de eventos por organización: solo por fecha, un equipo conectado podía llenar el disco (revisión de seguridad, 2026-12-31).

## Cómo se comprobará

En DEV-008, DEV-010, DEV-014 y DEV-020:

1. Se corta la red de un navegador, se crean 10 eventos y se reconecta: los recibe todos una sola vez, incluso con un `after` antiguo en la URL.
2. Un cursor purgado produce `resync` y el tablero termina igual que un snapshot nuevo.
3. Al expulsar a un miembro con el flujo abierto, se corta en ≤ 5 s y la reconexión se rechaza.
4. Un miembro sin acceso a un recurso no recibe sus eventos.
5. A través del proxy de Compose, el p95 entre la aceptación del evento y su recepción en el navegador es ≤ 2 s, con la carga de §2.3. El inicio se toma del reloj del backend; navegador y backend corren en la misma máquina durante la medición.
6. Con el conector esperando, un comando nuevo llega sin agotar los 20 s y los heartbeats no se retrasan.
7. Con 20 esperas abiertas y un pool de 5 conexiones, la API sigue respondiendo.
8. Dos peticiones simultáneas del mismo host no reciben el mismo comando.
9. El conector funciona en un equipo sin puertos de entrada abiertos.
