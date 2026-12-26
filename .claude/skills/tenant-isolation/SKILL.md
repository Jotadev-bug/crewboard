---
name: tenant-isolation
description: Use when creating or changing a table, migration, repository query, API endpoint, SSE stream or permission check that touches organization data.
---

# Aislamiento entre organizaciones

Requisito del MVP: ninguna lectura ni escritura cruzada. Referencia: PROJECT.md §6.3, §9, §13.

## Datos

- `org_id NOT NULL` en cada tabla de negocio.
- FK compuestas: el padre tiene `UNIQUE (org_id, id)` y el hijo referencia `(org_id, parent_id)`.
- Las unicidades incluyen `org_id`.
- Toda consulta filtra por `org_id`, también `UPDATE` y `DELETE`. Un UUID difícil de adivinar no autoriza.

## Endpoints

- Humano: sesión → membresía en `:orgId` → rol → recurso perteneciente a esa organización. Con CSRF en mutaciones.
- Dispositivo: `org_id` y `host_id` salen del token, nunca del body. No accede a rutas de administración.
- Recurso no visible: 404. Visible sin permiso: 403.
- Control sobre un host ajeno: solo con concesión de su dueño (`host_control_grants`). Ser admin no la da.
- Mutaciones de tarea con versión esperada; conflicto = 409.

## Roles (§13.2)

Viewer solo lee. Member crea y modifica tareas y gestiona sus hosts. Admin gestiona miembros y revoca hosts, sin elevarse ni quitar al último owner.

## Pruebas obligatorias por recurso

- Usuario de la organización B contra IDs de A: leer, listar, mutar y suscribirse.
- Viewer intentando escribir.
- Token de dispositivo en ruta humana.
- Insertar un hijo que apunte a un padre de otra organización: la base de datos lo rechaza.
- Revocar membresía u host con la conexión abierta: se corta.
