# Cómo escribir un adaptador

Un adaptador traduce un runtime (Orca u otro) al contrato `AgentAdapter` de `@crewboard/adapter-core`. Lo usa el conector; ni la API ni la web lo conocen.

## Reglas

1. **`probe()` no lanza** porque el runtime falte o falle: devuelve `available: false` y un motivo.
2. **`listSessions()` lanza `AdapterError`** si no puede leer. Una lista vacía solo significa que no hay sesiones.
3. **Lo que falta se declara** en `omissions`. Una fila que no valida se descarta con `invalid_sessions`; no invalida las demás. Las sesiones de repositorios no configurados se descartan sin omisión.
4. **Lo desconocido es `unknown`.** Un estado nuevo no se descarta ni se aproxima.
5. **`lastTurnOutcome` solo si el runtime lo dice.** `done` no implica éxito.
6. **Solo los campos del contrato.** Ni títulos, ni prompts, ni mensajes, ni rutas.
7. **`externalId` estable** entre lecturas. Si el identificador del runtime no cumple el formato, se usa un hash.
8. **Capabilities reales.** Lo no anunciado falta o rechaza con `unsupported` y efecto `none`.
9. **Efecto `none` solo con certeza.** Ante la duda, resultado `unknown` o `AdapterError` con efecto `unknown`.
10. **Sin reintentos propios** en `launch`, `sendMessage` ni `cancel`.
11. **`launch` solo con permisos restringidos.** Se anuncia si el adaptador puede fijarlos y verificarlos en cada lanzamiento. Nunca los relaja.
12. **`operationId` identifica la operación.** Si el runtime admite idempotencia, se le pasa.
13. **Tiempo máximo y límite de salida** en cada llamada. El conector no solapa llamadas a `listSessions()`.

`AdapterError` no admite mensaje ni causa: el texto del runtime puede contener rutas y acabaría en los registros.

## Batería de contrato

No depende de ningún ejecutor de pruebas:

```ts
import { adapterContractCases } from '@crewboard/adapter-core/contract-tests';
import { describe, it } from 'vitest';

describe('adapter contract', () => {
  for (const { name, run } of adapterContractCases(harness)) it(name, run);
});
```

`harness` prepara el adaptador en cada situación: listo, vacío, parcial, con un estado desconocido y con cada motivo de indisponibilidad. Un adaptador real lo consigue sustituyendo su ejecutor de procesos por respuestas grabadas. Las situaciones sin captura real pueden usar una respuesta sintética, indicándolo en la prueba.

Si anuncia `launch`, son obligatorios además los escenarios `started` y `unknown`, y también `pending_discovery` si el adaptador puede devolverlo.

La batería cubre las reglas 1 a 4, 6, 7, 8 y 10, esta última solo para `launch`. Las demás necesitan pruebas propias del adaptador. Ejemplo completo: `packages/adapter-mock/src/index.test.ts`.

## Adaptador simulado

`MockAdapter` es una memoria con sesiones configurables, solo para desarrollo y pruebas. Se declara `simulated: true` y no arranca con `NODE_ENV=production`. No cuenta como integración.

```ts
const adapter = new MockAdapter({
  sessions: [
    { externalId: 's1', kind: 'chat', agentType: 'claude', state: 'working', repositoryRef: 'demo' },
  ],
});
adapter.update({ unavailable: 'runtime_unreachable' }); // el runtime desaparece
adapter.update({ unavailable: undefined }); // y vuelve con las mismas sesiones
```
