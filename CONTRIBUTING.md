# Contribuir a Crewboard

## Antes de empezar

- Lee la sección de [`PROJECT.md`](PROJECT.md) del área que vayas a tocar y las reglas e invariantes de [`AGENTS.md`](AGENTS.md).
- Para cambios grandes o que crucen varias áreas, abre antes un issue. Las decisiones de arquitectura se registran en `docs/adr/`.

## Flujo

1. Crea una rama desde `main`.
2. Instala con `pnpm install --frozen-lockfile`.
3. Antes de abrir la PR, `pnpm check` debe pasar.
4. Una persona revisa cada PR. No hay auto-merge.

## Convenciones

- TypeScript estricto. Código, identificadores y commits en inglés ([Conventional Commits](https://www.conventionalcommits.org/es/)); documentación en español.
- Versiones exactas en las dependencias, con `pnpm-lock.yaml` actualizado en el mismo cambio. pnpm rechaza versiones publicadas hace menos de un día y scripts de instalación no autorizados en `pnpm-workspace.yaml`.
- Todo funciona en Windows, Linux y macOS: sin scripts que dependan de bash, finales de línea LF.
- Toda entrada externa se valida y tiene límite de tamaño.
- Sin secretos en el repositorio. La CI escanea el historial y las dependencias.

## Terminado significa

Tests en verde, entradas validadas, fallos manejados, permisos y contratos documentados, sin secretos y con evidencia reproducible. Una interfaz simulada no cuenta como integración.

## Licencia

Las contribuciones se publican bajo la licencia [MIT](LICENSE).
