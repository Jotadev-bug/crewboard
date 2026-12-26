# ADR-003: PostgreSQL como fuente de verdad y registro de eventos

- **Estado:** propuesto
- **Fecha:** 2026-12-26
- **Referencias:** PROJECT.md §3.2, §4, §6.3, §9.2–9.4, §13.4

## Contexto

Varias personas y conectores cambian el mismo tablero. El servidor debe resolver el estado compartido, avisar de cada cambio y permitir que un cliente desconectado se ponga al día sin perder nada. También necesita una cola durable de comandos. El objetivo inicial es de 10 usuarios, 20 hosts y 100 sesiones, en una instalación autoalojada fácil de operar.

## Decisión

PostgreSQL es el único almacén del servidor: estado, eventos, cola de comandos y auditoría.

**1. Las tablas de estado mandan.** Se leen y escriben directamente, con control de versión. `events` es un registro de cambios para sincronizar clientes; el estado no se reconstruye a partir de él.

**2. Estado y evento se escriben en la misma transacción.** El evento lo genera el backend tras validar; nunca es una copia del payload del conector.

**3. Cursor por organización, en orden de commit.** Una secuencia global no sirve: una transacción puede obtener el número 10 y confirmar después de la 11, y un cliente que ya leyó la 11 perdería la 10. En su lugar:

```sql
UPDATE org_event_cursors SET last_cursor = last_cursor + 1
WHERE org_id = $1 RETURNING last_cursor;
```

- La fila queda bloqueada hasta el commit, lo que serializa los eventos de esa organización.
- Es el **último** bloqueo que toma la transacción, para acortar la espera y mantener un orden fijo que evite interbloqueos.
- Dentro de esa transacción no se hacen llamadas de red.
- `events` tiene `UNIQUE (org_id, cursor)`. El cursor es `bigint`; en la API viaja como cadena opaca.

**4. Snapshot coherente.** Tablero y cursor se leen en una transacción `REPEATABLE READ READ ONLY`. Con `READ COMMITTED`, el nivel por defecto, cada consulta puede ver datos distintos aunque compartan transacción.

**5. `NOTIFY` solo avisa.** Lleva la organización, no el dato. Quien escucha relee `events`, y además hay una relectura periódica por si se pierde un aviso.

**6. Retención por prefijo.** Los eventos se conservan 30 días (configurable). La purga borra siempre los más antiguos de una organización, sin saltos, y guarda el mínimo cursor desde el que se puede reanudar. Un cursor anterior a ese mínimo, o posterior al último emitido (posible tras restaurar un backup), exige un snapshot nuevo.

**7. La auditoría va en su propia tabla**, con su propia retención.

La cola de comandos usa una tabla SQL con reclamo atómico. Sus leases y recibos se definen en el ADR-008.

### Diferencia con PROJECT.md

§13.4 permite compactar eventos antiguos. Borrar solo algunos tipos dejaría huecos que un cliente no puede detectar, así que se sustituye por la purga por prefijo. La trazabilidad que deba durar más va a auditoría.

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| Event sourcing completo | Obliga a mantener proyecciones y versionar todo el historial. El MVP no lo necesita. |
| Redis, BullMQ, Kafka o NATS | Otro servicio que operar, y habría que coordinar dos escrituras para no perder eventos. |
| SQLite en el servidor | No ofrece bloqueo por fila ni `LISTEN/NOTIFY`. Sí se usa en el conector, como diario local. |
| Supabase como requisito | Rompe la instalación autocontenida. |
| Replicación lógica (CDC) | Más operación, y expone cambios de tablas en lugar de eventos validados. |
| CRDT | Resuelve edición simultánea sin conexión, que no forma parte del MVP. |

## Consecuencias

- A favor: un solo servicio con estado y un solo backup. No puede haber cambio confirmado sin su evento.
- En contra: las escrituras con evento de una misma organización van en serie. Las de organizaciones distintas no comparten esta fila.
- Por eso un heartbeat que no cambia el estado visible del host **no** genera evento.
- `LISTEN` necesita una conexión dedicada, fuera del pool.
- PostgreSQL es un punto único de fallo. Si cae, la API responde 503 y los agentes locales siguen trabajando.
- Las pruebas de backend requieren PostgreSQL real; SQLite no lo sustituye.

**Se revisa si** la espera por la fila del cursor impide cumplir el p95 ≤ 2 s con la carga objetivo.

## Cómo se comprobará

Con PostgreSQL real, en DEV-004 y DEV-008:

1. 50 transacciones concurrentes en una organización: un lector que avanza por cursor durante la carga recibe los 50 eventos, en orden y sin repetir.
2. Si la transacción falla después de insertar el evento, no quedan ni el cambio ni el evento.
3. Una escritura confirmada entre las dos lecturas del snapshot no aparece en él, y sí al pedir eventos posteriores a su cursor.
4. Con `NOTIFY` desactivado, los eventos llegan igualmente mediante la relectura periódica.
5. Tras una purga, un cursor antiguo recibe la orden de resincronizar, no una lista incompleta. Lo mismo ocurre con un cursor mayor que el último.
6. Dos organizaciones escriben a la vez y ninguna lee eventos de la otra.
