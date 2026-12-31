# ADR-012: Referencias de Git, revisión humana y webhook de GitHub

- **Estado:** aceptado. Decidido por el arquitecto en ausencia del usuario, que delegó las decisiones; todas se pueden revisar
- **Fecha:** 2026-12-31
- **Referencias:** PROJECT.md §6.1, §10.1, §10.4, §12, §13, §17 (DEV-017, DEV-018); ADR-002, ADR-003, ADR-006; [rutas](../protocol/rest.md#repositorios-referencias-y-revisión-dev-017)

## Contexto

Una tarea debe apuntar al trabajo real (rama, commit, PR) y una persona debe aceptarlo. Existen `repositories` y `review_refs`, sin rutas ni código que las use; `review_refs` solo admite PR. El enlace de un PR lo escribe cualquiera y puede llevar un token o apuntar a otro sitio.

## Decisión

1. **Los repositorios permitidos los registra un admin en cada proyecto**, solo del host `GITHUB_HOST`. Es el "dominio configurado" de §12.2. Solo GitHub en el MVP.
2. **Del enlace de un PR se guardan repositorio y número.** El servidor construye el enlace que se muestra. No se guarda ni se visita el recibido.
3. **Rama, commit y PR son referencias de la misma clase**, en `review_refs`, hasta 20 por tarea. Las añade y quita un `member`. No se crean solas a partir de lo que diga un agente.
4. **La revisión humana es el movimiento que ya existe**, de `InReview` a `Done` o a `InProgress`. Se añade guardar la última decisión, quién y cuándo, porque los eventos se purgan a los 30 días.
5. **El webhook es de repositorio, no una GitHub App**, y Crewboard no tiene credenciales de GitHub. El permiso mínimo es ninguno.
6. **Un secreto por repositorio, derivado de una clave de la instancia.** Con uno común, una organización que registrase el repositorio de otra vería el estado de sus PR privados. Derivarlo evita guardar secretos y permite comprobar la firma sin base de datos. Sin la clave, el webhook no existe.
7. **Solo informa del estado del PR.** No mueve tareas: la regla por proyecto de §10.4 no existe todavía. Sin auto-merge ni auto-deploy.

## Discrepancias con PROJECT.md

- §12.2 pide deduplicar el ID de entrega. No se guarda: el estado solo avanza según `(updated_at, estado)`, así que repetir una entrega no hace nada, tampoco meses después, cuando una tabla de entregas ya se habría purgado.
- §12.2 pide consultar a GitHub si algo llega fuera de orden. Haría falta una credencial; `updated_at` basta para descartar lo antiguo.
- §12.2 menciona checks y §10.4, mostrar un fallo de CI. Quedan fuera: §17 no los exige y necesitan más eventos.
- `host_repo_bindings` sigue sin uso: relacionar el repositorio de una máquina con el del proyecto no hace falta aquí.

## Migración necesaria

La `0006`, después de la `0005` que se está escribiendo en otra rama. Ningún código escribe en `review_refs`; la migración debe **fallar si tiene filas**, no convertirlas ni borrarlas.

En `review_refs`:

- Quitar `provider`, `external_number`, `url` y `review_state`, con `review_refs_external_key`, `review_refs_url_check` y `review_refs_repository_idx`. `run_id` se queda, sin uso.
- `kind text not null`, en `TASK_REFERENCE_KINDS`.
- `value text not null`: la rama, el SHA o el número. CHECK por `kind`: `commit`, `^[0-9a-f]{40}$`; `pull_request`, `^[1-9][0-9]{0,8}$`; `branch`, no vacía y hasta 160 caracteres.
- `pr_state text`, en `PULL_REQUEST_STATES`, y `pr_updated_at timestamptz`: los dos nulos o ninguno, y nulos si `kind` no es `pull_request`.
- `created_at timestamptz not null default now()`.
- `review_refs_value_key`: `UNIQUE (org_id, task_id, repository_id, kind, value)`.
- `review_refs_repository_idx`: `(org_id, repository_id, kind, value)`, para el webhook y para borrar un repositorio.

En `tasks`: `review_decision text`, en `REVIEW_DECISIONS`, `reviewed_by uuid` → `users (id)` y `reviewed_at timestamptz`. Los tres nulos o ninguno.

`repositories` no cambia; `default_branch` queda sin uso. Que el repositorio sea del proyecto de la tarea lo comprueba la API dentro de la transacción. En las pruebas, el contraste de `ReviewUrlSchema` con su CHECK desaparece con la columna.

## Alternativas descartadas

- **Guardar el enlace tal como llega, o quitarle solo la query.** La ruta también es texto libre.
- **Consultar GitHub para comprobar que el PR existe.** Exige credenciales o visitar enlaces de otros.
- **GitHub App.** Necesaria para leer checks o sincronizar; hoy añade claves, instalación y permisos.
- **Un secreto por instancia o uno guardado y cifrado por repositorio.** El primero mezcla organizaciones; el segundo exige gestionar la misma clave y además una columna.
- **Ruta y tabla propias de revisiones.** Duplicaría `move`, y arrastrar la tarjeta dejaría la decisión sin registrar.

## Consecuencias

- El estado de un PR es desconocido hasta el primer evento posterior a añadirlo.
- Quien conoce el secreto de un repositorio puede falsear el estado de sus PR en ese proyecto, y nada más. Se renueva cambiando `GITHUB_WEBHOOK_KEY`, que obliga a actualizar todos los webhooks de la instancia.
- Un repositorio renombrado en GitHub deja de actualizarse hasta registrarlo con su nombre nuevo.
- Si un PR se cierra y se reabre en el mismo segundo, puede verse cerrado hasta su siguiente evento.
- Solo se conserva la última decisión. El historial, si hiciera falta, iría a auditoría (DEV-019).
- GitLab y otros exigirían otro formato de enlace y otro webhook.

## Cómo se comprobará

Con `packages/protocol/src/reviews.test.ts`, las filas de DEV-017 y DEV-018 en la [aceptación de rest.md](../protocol/rest.md#aceptación) y un caso en `constraints.test.ts` por cada restricción nueva. Antes de dar DEV-018 por terminado, una entrega real de GitHub a una instancia de prueba, y su reenvío.
