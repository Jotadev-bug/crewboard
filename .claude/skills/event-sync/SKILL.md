---
name: event-sync
description: Use when emitting or consuming events, working on the SSE endpoint, board snapshots and cursors, reconnection, heartbeats or host staleness.
---

# Sincronización en tiempo real

Referencia: PROJECT.md §8.4, §9.2, §9.3.

## Emisión

- Cambio de estado y evento en la **misma transacción**.
- Cursor por organización asignado bajo bloqueo de una fila de la organización y liberado al commit. Una secuencia global no garantiza orden de commit.
- El backend genera los eventos tras validar; no reenvía payloads del conector. Nada visible solo para el dueño llega a otros.
- `NOTIFY` es un aviso, no el dato: se releen eventos durables, con relectura periódica.

## Consumo

- Snapshot y cursor en la misma transacción de lectura; luego `events?after=cursor`.
- El evento invalida consultas en TanStack Query; no se aplica como verdad.
- Cursor antiguo o hueco: nuevo snapshot.
- Membresía comprobada al abrir y reconectar; la revocación corta el flujo activo.
- Heartbeat SSE y proxy sin buffering.

## Hosts

Heartbeat 15 s, offline a los 45 s (configurables). Offline y obsoleto son independientes del estado de ejecución: conserva el último estado con su hora. Secuencia por host; un reinicio exige nuevo epoch.

## Objetivo

p95 ≤ 2 s desde que el backend acepta el evento, medido con relojes del backend.
