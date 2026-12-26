# ADR-007: Licencia MIT y compatibilidad

- **Estado:** aceptado (decisión del usuario)
- **Fecha:** 2026-12-26
- **Referencias:** PROJECT.md §18, §19 (pregunta 6); `LICENSE`

## Contexto

PROJECT.md proponía MIT de forma provisional y dejaba abierta la opción de AGPLv3 para la plataforma. El repositorio es público, así que conviene cerrar la licencia antes de recibir contribuciones: cambiarla después puede exigir el acuerdo de cada autor.

## Decisión

Todo el código propio de Crewboard (plataforma, conector, protocolo y adaptadores) se publica bajo **MIT**. Queda cerrada la pregunta 6 de §19.

- Cada `package.json` declara `"license": "MIT"`.
- Las contribuciones se aceptan bajo la misma licencia, sin CLA. Se indicará en `CONTRIBUTING`.
- El código de terceros copiado al repositorio conserva su aviso de licencia y su procedencia. Lo que no declare licencia no se publica.
- La licencia cubre el código, no el nombre ni la marca.

**Dependencias:**

| Licencia | Regla |
|---|---|
| MIT, ISC, BSD, Apache-2.0, Unlicense, 0BSD | Permitidas |
| MPL-2.0, LGPL, CC-BY-4.0 | Permitidas sin modificar; se revisan sus avisos al distribuir |
| GPL, AGPL, SSPL, BUSL, sin licencia | No se incorporan sin un ADR nuevo |

Orca es MIT y se usa por su CLI, sin copiar código (ADR-001). Si algún día se copia algo, se incluirá su aviso.

## Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| AGPLv3 en la plataforma y MIT en adaptadores | Obligaría a quien ofrezca una versión modificada por red a publicar sus cambios. A cambio, añade dos regímenes en un monorepo y frena a algunas empresas. |
| Apache-2.0 | Añade una concesión expresa de patentes, pero también más formalidades. Se prefirió la simplicidad. |
| Licencia no open source (BUSL, SSPL) | Contradice el objetivo del proyecto. |

## Consecuencias

- A favor: uso y contribución sencillos, y misma licencia que Orca.
- En contra: un tercero puede ofrecer Crewboard como servicio cerrado sin devolver cambios.
- En contra: MIT no concede patentes de forma expresa.
- Las versiones ya publicadas seguirán siendo MIT aunque el proyecto cambie de licencia.
- Las imágenes y binarios deben incluir los avisos de terceros.

Revisión inicial con `npm view` (2026-12-26): las dependencias directas previstas consultadas son MIT, Apache-2.0 o Unlicense. En las indirectas ya aparecen casos de la segunda fila: `sharp` (opcional en Next.js) trae binarios de libvips bajo LGPL-3.0-or-later, `lightningcss` es MPL-2.0 y `caniuse-lite` es CC-BY-4.0. Falta revisar el árbol completo cuando exista `pnpm-lock.yaml`.

**Pendiente:** `.claude/skills/vercel-react-best-practices/` declara MIT en su cabecera, pero no incluye el texto de la licencia, y su repositorio de origen tampoco tiene un fichero `LICENSE` en la raíz. Hay que añadir el aviso o dejar de publicarla.

Este documento es una decisión técnica, no asesoramiento jurídico.

## Cómo se comprobará

1. `LICENSE` contiene el texto MIT y todos los `package.json` propios declaran `MIT`.
2. CI ejecuta `pnpm licenses list --json` y falla si aparece una licencia fuera de las dos primeras filas o desconocida.
3. Cada carpeta copiada de terceros incluye su licencia y figura en un registro de procedencia, como `.claude/skills/SOURCES.md`.
4. Antes de la primera release, las imágenes y el conector incluyen un fichero de avisos de terceros.
