# Pendiente de QA y seguridad

El 2026-12-31 se decidió dejar las revisiones de seguridad y las pasadas de QA para cuando el proyecto esté terminado. Cada tarea sigue escribiendo sus pruebas y el CI sigue corriendo. **No debe usarse con personas ni equipos reales antes de esta pasada.**

## Fusionado sin revisión

| Tarea | Qué no se ha revisado |
|---|---|
| DEV-006 | Los límites de lecturas y de tareas añadidos tras las revisiones; nadie los ha intentado romper |
| DEV-006 | Las pruebas de rol releído, carreras con el archivado y orden de bloqueo pasan, pero no se ha comprobado que detecten el fallo que vigilan |
| DEV-008 | Todo el flujo de eventos (permisos, corte y límites) sin revisión de seguridad ni de código |
| DEV-009 | El diseño (ADR-010) y la migración 0003 sin revisión |
| DEV-009 (API) | Tokens de dispositivo, canje, rotación, revocación y latido sin revisión de seguridad ni de código |
| DEV-009 (conector) | Guardado de la credencial y permisos de la carpeta sin revisión; Linux y macOS solo los prueba la CI |
| DEV-010 | Ruta de inventario, política de repositorios publicados y `state.db` sin revisión; solo probado con adapter-mock de extremo a extremo |
| DEV-020 | Dockerfile, Compose de producción, proxy y guía sin revisión; TLS, SSE a través del proxy y emparejamiento contra el despliegue sin probar |
| DEV-011 (API y migración 0004) | Lectura de sesiones y vínculo con tareas sin revisión |
| DEV-013 y 014 (conector y API, migración 0005) | Política local, concesiones, runs, órdenes, recibos y vencimiento sin revisión; la web tampoco; con el conector real no se probó indicar la sesión ni el conflicto de versión |
| DEV-017 y 018 (API, migración 0006) | Referencias Git, revisión humana y webhook sin sesión sin revisión; nunca probado con entregas reales de GitHub |
| DEV-015 y 016 (conector) | Lanzamiento y mensajería sin revisión; solo con el adaptador simulado |
| DEV-015 a 018 (web) | Sin revisión; ADR-012 pide una entrega real de GitHub y su reenvío antes de dar DEV-018 por terminado (hace falta una URL pública) |
| Web conectada a la API | Sin revisión; las pantallas de entrada, invitaciones, miembros y proyectos no tienen pruebas automáticas de interfaz |
| DEV-004, 005 y 007 | El último commit de cada una solo lo revisó el orquestador |

## Riesgos conocidos sin medir

- Durante la expulsión de alguien con 50.000 tareas, otras escrituras de la organización pueden esperar unos 7 s. Muchas a la vez podrían dejar sin conexiones a las demás organizaciones.
- El flujo de eventos no se ha probado a través de un proxy, del rewrite de Next.js ni con un `EventSource` de navegador; tampoco el p95 de 2 s bajo carga.
- Dos pruebas de `apps/api/test/integration/database.test.ts` tienen márgenes de tiempo justos y fallan con la máquina cargada.
- La web no se ha probado con HTTPS (cookie `__Host-`) ni detrás de un proxy inverso. En producción `/api` debe ir del proxy directo a la API: si pasa por la web, todos comparten el límite por IP y la cabecera `x-middleware-rewrite` enseña la dirección interna.
- No hay registro sin invitación ni comentarios en la tarea desde la web.
- Orca solo se ha observado con Claude en Windows: faltan Codex y otros agentes, subagentes activos, cancelar un chat, Linux, macOS y una segunda máquina. La skill `orca-adapter` aún dice que `working`, `blocked` y `waiting` no se han observado.
- El nombre de una rama creada por Orca puede llevar un nombre de usuario, y la rama se publica al servidor.
- **Límite de producto:** Orca no puede lanzar agentes con permisos restringidos (ADR-005), así que el lanzamiento y la mensajería (DEV-015 y 016) solo se demuestran con el adaptador simulado. Un lanzamiento real necesita que Orca lo permita u otro adaptador, con su ADR.
- `pg` avisa de que la versión 9 dejará de leer `pgpass.conf`, del que depende el entorno local.
- La web en vivo no se ha probado detrás de un proxy con HTTPS y HTTP/2. Con HTTP/1.1, unas 6 pestañas abiertas agotan las conexiones del navegador (ADR-004).
- No se ha medido el retraso de detección de un Orca real a través del conector (ADR-005).
- La API no tiene ruta de salud: el healthcheck usa `/api/v1/me`, que no comprueba la base de datos.
- Archivar un proyecto con runs activos sigue permitido; esos runs se pueden cerrar, pero no se admiten otros.
- La integración de la API corre como máximo 4 archivos a la vez: con 16, la carga hacía fallar a ratos pruebas de tiempos y de eventos.
- En cada lanzamiento normal aparece unos segundos el aviso «Requiere reconciliación», porque así lo pide el contrato: revisarlo en DEV-015.
- `orca agent send` podría enviar mensajes a un chat abierto, pero no está activado: ADR-006 solo permite mensajes a sesiones lanzadas por el conector. El texto iría en la línea de comandos, visible para otros procesos. Falta anotarlo en ADR-005.
- Despliegue (tras la revisión de seguridad): quien solo tenga IPv6 no puede conectar; `crewboard` sigue siendo superusuario para copias y roles; la API puede insertar auditoría falsa porque necesita `INSERT`; sin RLS (PROJECT.md §13.5).
- Revisión de seguridad, aceptado por ahora: la CSP de la web permite `script-src 'unsafe-inline'` (usar nonce obligaría a generar las páginas en cada petición). No se encontró ningún XSS.
- Tras la revisión de seguridad: renovar el secreto del webhook obliga a quitar y volver a registrar el repositorio; una IP que agote el límite de tokens inválidos frena también a sus conectores legítimos; no se repitió la prueba de carga; ADR-002 y ADR-010 no recogen los límites nuevos; las correcciones no se han vuelto a revisar.
- Conector tras la revisión de seguridad: en Linux y macOS un `config.json` con permisos 0644 ahora impide arrancar; tras `control --off` la web sigue mostrando el control hasta reiniciar `start`; los fines de lanzamientos se guardan solo en memoria; ADR-010 §8 no menciona la comprobación del propietario ni de `config.json`; las correcciones no se han vuelto a revisar.
- La prueba «without connection keeps only the last one» agotó 60 s una vez en un `pnpm check`; tres ejecuciones completas después pasaron y sola tarda 1,4 s.
- Herdr: texto a medio escribir en el panel de un agente se envía junto con el mensaje remoto (si empieza por `!`, se ejecuta); los rechazos de subcarpeta, tope y `claude` en el repositorio solo se probaron con un Herdr falso; sin probar en Linux ni macOS.
- La prueba de navegador «projects: another one, empty, archived and missing» falló una vez al abrir el menú; tres pasadas completas después pasaron.
- Apagado del servidor con SIGTERM en Linux.
- La web solo se ha probado en Chromium: faltan Firefox, Safari, un móvil real y un lector de pantalla.

## Pruebas previstas sin hacer

- ADR-002: 13 (emparejamiento, DEV-009), 18 (SSE, DEV-008) y 31 (Docker, DEV-020).
