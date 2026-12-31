# Informe final de QA (2026-12-31)

Prueba de aceptación integral de PROJECT.md §17, sobre la API y la web compiladas, PostgreSQL 18 con una base temporal, dos usuarios en dos navegadores Chromium y dos conectores con `CREWBOARD_HOME` distintos en **una sola máquina Windows 11**. Los agentes son **simulados (`adapter-mock`)**: nada de esto cuenta como integración con Orca, que no se usó.

**Resultado:** ningún paso falla. 11 pasan, con los límites de la tabla; 1 no se puede probar entero (instalación por una persona nueva) y 1 no se puede probar (sesiones reales de Orca). El 13.º, sobre tokens y terminales, pasa solo en lo que se pudo comprobar. No es una revisión de seguridad ni de carga.

## Cómo repetirlo

Con `pnpm install`, `pnpm build`, Chromium de Playwright instalado, `DATABASE_URL` de un rol que pueda crear bases y las herramientas de PostgreSQL en el `PATH` (o su carpeta en `PG_BIN`):

```sh
pnpm --filter @crewboard/web exec playwright test -c e2e/acceptance/playwright.config.ts
```

El guion está en `apps/web/e2e/acceptance/`. Tarda unos 3 minutos, borra sus bases, carpetas y procesos, y no forma parte de `test:e2e` ni de la CI.

## Aceptación

| # | Criterio de §17 | Resultado | Qué se comprobó y qué no |
|---|---|---|---|
| 1 | Identidades distintas, sin compartir cuentas de IA | **Pasa** | Cuentas creadas por enlace. Una clave de IA falsa puesta en el entorno de los conectores no llega a la base |
| 2 | Ambos en la organización; un tercero no accede | **Pasa** | El enlace no se puede reutilizar; sin sesión, 401; persona de otra organización, 404 |
| 3 | Cada uno empareja y revoca su host | **Pasa** | Código desde la web, de un solo uso. Un miembro no revoca el ajeno. Revocar desde la web y con `unpair`. No probado en dos máquinas |
| 4 | Dos sesiones reales de Orca distintas | **No se puede probar aquí** | Se pidió no usar Orca. Con el simulado se ven dos sesiones distintas. Falta la prueba manual (DEV-021) |
| 5 | Una sesión se vincula a una tarea | **Pasa** | Desde la web. Solo quien es dueño del host; otro recibe 403 |
| 6 | El otro ve el cambio dentro del objetivo | **Pasa** | 10 cambios, máximo 237 ms (objetivo p95 ≤ 2 s). Estado del agente simulado: 1,9 a 2,4 s (≤ 5 s + 2 s). En localhost y sin carga |
| 7 | El host se desconecta y se ve la antigüedad | **Pasa** | A los 30 s (umbral configurado): «Último conocido» y «Equipo sin conexión». La lista no se vacía. Un inventario ilegible tampoco la vacía |
| 8 | Reconectar no crea otra sesión | **Pasa** | Mismos identificadores de sesión. El navegador que estuvo sin red recupera los cambios |
| 9 | El control remoto exige autorización local y del backend | **Pasa** | En `monitor`, 422 incluso para su dueño; sin concesión, 403; tras `control --off`, el equipo rechaza la orden |
| 10 | Una orden duplicada no crea dos intentos | **Pasa** | Misma `Idempotency-Key`: un run y un mensaje. Con otra clave y el run abierto, `active_run_exists` |
| 11 | La falta de confirmación es incertidumbre | **Pasa** | `UNKNOWN` y «Requiere reconciliación»; ni reiniciar el conector ni repetir la petición relanza. La caída del conector a mitad de un efecto no se reproduce aquí: la cubre `apps/connector/test/commands.test.ts` |
| 12 | Se vincula una PR y solo la revisión completa la tarea | **Pasa** | Sin atajo a `Done`. Un PR integrado no la cierra; la acepta una persona. La entrega del webhook está firmada por la prueba: falta una real de GitHub (ADR-012) |
| 13 | No se guardan tokens de IA ni terminales | **Pasa**, con límites | El volcado completo no contiene la clave falsa, `AUTH_SECRET`, la clave del webhook, contraseñas, tokens de dispositivo, carpetas de repositorios ni la query del enlace del PR; no hay columnas de terminal o conversación. No se revisaron los registros de la API y el simulado no tiene terminales |
| 14 | Una persona nueva instala siguiendo el README | **No se puede probar aquí** | Hace falta otra persona y una máquina limpia. Aquí `install` y `check` pasan sobre un entorno ya preparado. El Compose de producción no se ejecutó (lo verifica el job `deploy` de la CI) |

## Además

| Prueba | Resultado |
|---|---|
| Aislamiento entre dos organizaciones | **Pasa**: miembros, invitaciones, proyectos, tablero, tareas, comentarios, revisión, hosts, concesiones, sesiones, runs y eventos dan 404, también usando identificadores ajenos desde la organización propia |
| Copia y restauración con `pg_dump -Fc` y `pg_restore` | **Pasa**: mismas filas por tabla y mismo número de restricciones, índices y triggers; la API sirve el tablero sobre la copia; tras `revoke-all-sessions` y `revoke-all-hosts` la sesión vieja da 401, el conector termina con código 1 y se puede volver a entrar. Con PostgreSQL nativo: las órdenes con Docker de la guía no se ejecutaron |
| `pnpm check` con `REQUIRE_DATABASE_TESTS=1` | En verde, con la integración contra PostgreSQL |
| `pnpm --filter @crewboard/web test:e2e` | 57 de 57 |

## Hallazgos

No hay fallos de producto contra la aceptación. Los fallos encontrados al escribir el guion eran del propio guion.

1. **Documentación desfasada.** `README.md`, línea de «Estado», dice que el conector «aún no ejecuta comandos»; `start --control` ya los ejecuta (con Orca no puede lanzar, ADR-005). Para verlo: compárese con `apps/connector/README.md`. Sin corregir: fuera de las rutas de esta tarea.
2. **Comportamiento a saber (por diseño).** Si una tarea se mueve a «En revisión» con su diálogo abierto, el primer «Aceptar» no se guarda y pide decidir otra vez. Para verlo: abrir la tarea, moverla desde otra sesión y pulsar «Aceptar».
3. **Comportamiento ya anotado.** Tras `control --off` sin reiniciar `start`, la API aún admite la orden (202) y es el equipo quien la rechaza.

## Sigue pendiente

Orca real y dos máquinas (DEV-021), entrega real de GitHub, proxy con HTTPS, carga y p95, Firefox/Safari/móvil, Linux y macOS, y el resto de `docs/pendiente-qa-seguridad.md`, que esta pasada no cierra.
