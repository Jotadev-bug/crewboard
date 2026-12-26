---
name: durable-commands
description: Use when working on runs, remote commands, leases, idempotency keys, the connector journal, retries or reconciliation after a crash or network loss.
---

# Comandos remotos durables

Un comando lanza algo real en el ordenador de alguien. Entrega al menos una vez; efecto repetido, nunca en silencio. Referencia: PROJECT.md §9.4, §10.2, §10.3.

## Secuencia

1. `Idempotency-Key` estable. Misma clave con otro payload: 409.
2. Run, command y evento en una transacción.
3. Reclamo atómico con lease y fencing token.
4. Conector: valida política local → escribe `intent_to_execute` en SQLite → invoca el runtime.
5. Recibo con `commandId` y `leaseId`; el backend valida la lease y es idempotente.
6. Respuesta perdida: reenvía el recibo, no relances.
7. Caída entre efecto y recibo: reconcilia; con duda, `UNKNOWN` y revisión humana.

## Estados

`queued → leased → acknowledged → executing → succeeded | failed | rejected | unknown`. `expired` solo si no empezó.

- Lease vencida tras `intent_to_execute` no se reasigna.
- Expirar un comando no detiene un agente ya lanzado.
- Un 200 de la API no prueba ejecución; aceptar, iniciar y terminar son recibos distintos.
- Run `SUCCEEDED` no completa la tarea.

## Pruebas obligatorias

Dos solicitudes simultáneas del mismo run; dos workers reclamando; caída antes del efecto; caída después; recibo duplicado; lease antigua; host revocado entre reclamo y ejecución; política local que niega.
