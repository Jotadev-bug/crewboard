# ADR-001: Web independiente frente a fork de Orca

- **Estado:** propuesto
- **Fecha:** 2026-12-26
- **Referencias:** PROJECT.md §1, §3.1–3.3, §7, §19

## Contexto

Crewboard aporta lo que Orca no cubre: identidad multiusuario, permisos, tareas compartidas e historial común entre máquinas. Hay que decidir si eso vive dentro de Orca o fuera.

Datos comprobados el 2026-12-26:

- Orca (`stablyai/orca`) tiene licencia MIT, así que un fork es legalmente posible.
- Publicó 73 versiones estables entre el 30 de octubre y el 25 de diciembre de 2026. La máquina de desarrollo tiene la 1.4.313 y la última es la 1.4.323.

Un fork tendría que absorber más de una versión al día.

## Decisión

Crewboard es un producto independiente con tres piezas propias: web, API y conector local. Orca se usa **sin modificar**, a través de su CLI pública y detrás del contrato de `packages/adapter-core`.

- Solo `adapter-orca` conoce Orca. Sus tipos, estados y comandos no aparecen en `protocol`, `apps/api` ni `apps/web`.
- No se copian código, interfaz, iconos ni marca de Orca.
- No se leen sus ficheros internos ni su base de datos. Si la CLI no ofrece una operación, el adaptador la declara no soportada.

Qué operaciones ofrece la CLI y cómo se declaran corresponde al ADR-005, tras el spike DEV-002.

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| Fork de Orca | Coste continuo de integrar cambios ajenos, y obligaría al equipo a usar nuestra variante. Tampoco evita construir el servidor multiusuario. |
| Contribuir el Kanban a Orca | El alcance y los plazos dependerían de terceros. Sigue abierta para mejoras puntuales de la CLI. |
| Extensión dentro de Orca | No hemos comprobado que exista un mecanismo de extensión soportado. |
| Visor remoto de Orca | Orca ya documenta ejecución remota. No resuelve permisos, responsables ni tareas compartidas. |

## Consecuencias

- A favor: ciclo de versiones propio, y otros runtimes pueden entrar con un adaptador nuevo.
- En contra: el usuario alterna entre Orca y el navegador.
- En contra: dependemos de una CLI que cambia deprisa. Se necesitan fixtures por versión y fallos explícitos ante salidas desconocidas.
- En contra: el alcance queda limitado a lo que exponga la CLI. Si no permite lanzar agentes con seguridad, el MVP se queda en solo lectura para esa operación.

**Se revisa si** el spike demuestra que la CLI no permite inventariar sesiones de forma fiable, o si el equipo exige que la experiencia viva dentro de Orca (pregunta 1 de §19, aún abierta).

## Cómo se comprobará

1. Una regla de lint en CI falla si `packages/protocol`, `apps/api` o `apps/web` importan `adapter-orca`.
2. API y web arrancan, y sus pruebas pasan, en una máquina sin Orca instalado.
3. `adapter-mock` y `adapter-orca` superan la misma batería de contrato de `adapter-core`.
4. DEV-002 inventaría sesiones reales con un Orca oficial sin modificar y registra la versión usada.
