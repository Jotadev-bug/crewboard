# Plataforma Open Source de coordinación de agentes de programación

**Documento de diseño técnico y plan de implementación**  
Estado: propuesta inicial (v0.1) · 26 de diciembre de 2026  
Alcance: ingeniería, arquitectura, seguridad, instalación, pruebas y desarrollo del MVP.

> Este documento propone construir una plataforma colaborativa independiente, con Orca como primera integración. No presupone que tengamos acceso a una API privada de Orca, ni que todas sus operaciones estén disponibles en todas sus versiones. Las decisiones son una base para comenzar a programar; las interfaces propias y los tiempos son propuestas, no funcionalidades ya implementadas.

---

## Índice

1. [Visión y problema](#1-visión-y-problema)
2. [Alcance y requisitos](#2-alcance-y-requisitos)
3. [Arquitectura](#3-arquitectura)
4. [Stack tecnológico](#4-stack-tecnológico)
5. [Estructura del repositorio](#5-estructura-del-repositorio)
6. [Modelo de dominio y persistencia](#6-modelo-de-dominio-y-persistencia)
7. [Integración con Orca](#7-integración-con-orca)
8. [Conector local](#8-conector-local)
9. [API, eventos y sincronización](#9-api-eventos-y-sincronización)
10. [Máquinas de estados y orquestación](#10-máquinas-de-estados-y-orquestación)
11. [Interfaz web](#11-interfaz-web)
12. [Git y revisión de código](#12-git-y-revisión-de-código)
13. [Seguridad y privacidad](#13-seguridad-y-privacidad)
14. [Instalación y despliegue](#14-instalación-y-despliegue)
15. [Pruebas, calidad y observabilidad](#15-pruebas-calidad-y-observabilidad)
16. [Roadmap de implementación](#16-roadmap-de-implementación)
17. [Backlog inicial y criterios de aceptación](#17-backlog-inicial-y-criterios-de-aceptación)
18. [Open Source y mantenimiento](#18-open-source-y-mantenimiento)
19. [Riesgos y decisiones pendientes](#19-riesgos-y-decisiones-pendientes)
20. [Referencias](#20-referencias)

---

## 1. Visión y problema

El proyecto es un Kanban colaborativo y remoto para equipos que trabajan con agentes de programación como Claude Code, Codex y OpenCode.

Actualmente, un desarrollador puede ejecutar múltiples agentes en su equipo o en una máquina remota. Lo que buscamos es permitir a varias personas coordinar sus agentes desde un tablero común, aunque estos se ejecuten en máquinas distintas, con entornos, cuentas y herramientas diferentes.

### Caso de uso principal

1. Ana y Pablo pertenecen a una misma organización y comparten un repositorio.
2. Ana conecta su Orca local al servidor colaborativo e importa dos sesiones existentes.
3. Pablo conecta su Orca local, con una cuenta de IA diferente.
4. Ambos ven los estados de las sesiones y el responsable de cada tarea.
5. Pablo asigna una tarea a un agente en su propia máquina.
6. El agente trabaja en una rama aislada. El conector comunica sus cambios de estado.
7. Ana recibe una solicitud de revisión y examina la PR en GitHub.
8. Cuando se cumplen los criterios de aceptación, el equipo completa la tarea.

Los agentes siguen ejecutándose allí donde el usuario decida: portátil, estación de trabajo, VPS o máquina autoalojada. El servidor central coordina, pero no necesita ejecutar los modelos ni tener acceso indiscriminado al código fuente.

### Diferencia entre remoto y multiusuario

Orca ya documenta modos de ejecución remota y un panel de agentes que puede mostrar sesiones en hosts emparejados. Por tanto, el objetivo no es reinventar SSH ni añadir un visor remoto genérico. El proyecto debe aportar identidad multiusuario, permisos, tareas compartidas, sincronización entre instalaciones, responsabilidad humana y un historial común.

### Decisiones rectoras

- **Open Source y self-hostable:** instalación funcional sin servicios comerciales obligatorios.
- **Bring your own agent / infrastructure:** cada participante aporta su entorno y sus credenciales, respetando las condiciones de sus proveedores.
- **Control plane separado del execution plane:** la web coordina; el conector ejecuta operaciones en el entorno autorizado.
- **Orca first, not Orca only:** adaptadores intercambiables y contrato común.
- **Local-first para la ejecución, server-authoritative para la colaboración:** el agente no depende de la web para seguir trabajando; el servidor resuelve el estado compartido.
- **Secure by default:** empezar por observación y habilitar acciones de forma explícita.
- **Monolito modular antes que microservicios:** minimizar complejidad operativa.

## 2. Alcance y requisitos

### 2.1 MVP obligatorio

| ID | Funcionalidad | Prioridad |
|---|---|---|
| F01 | Registro/login, organizaciones, invitaciones y pertenencia | P0 |
| F02 | Proyecto y tablero Kanban compartido | P0 |
| F03 | Crear, editar, ordenar y asignar tareas a humanos | P0 |
| F04 | Conector local emparejado con una organización | P0 |
| F05 | Detectar Orca, listar sesiones y mostrar estados reales | P0 |
| F06 | Vincular una sesión con una tarea y mostrar dueño/host | P0 |
| F07 | Sincronización en tiempo real y recuperación tras desconexión | P0 |
| F08 | Indicadores de host conectado, desconectado y estado obsoleto | P0 |
| F09 | Historial de actividad, permisos y aislamiento entre organizaciones | P0 |
| F10 | Lanzamiento de un agente en host y repositorio autorizados | P1 |
| F11 | Enviar instrucciones a sesiones compatibles y consentidas | P1 |
| F12 | Vincular PR, rama y resultado de revisión | P1 |
| F13 | Distribución del conector y despliegue reproducible | P1 |

P0 constituye la primera demostración funcional de colaboración. P1 se incorpora al MVP tras verificar y asegurar la integración. Si el lanzamiento remoto resulta inseguro o no está soportado por cierta versión, el MVP puede seguir usando inicio manual y asociación de sesión.

### 2.2 Fuera del MVP

- Ejecución arbitraria de comandos de terminal desde la web.
- Streaming interactivo de terminal, escritorio o archivos.
- Transferencia de credenciales de los proveedores de IA al backend.
- Orquestación autónoma de enjambres y planificación multiagente compleja.
- Agentes de diferentes usuarios editando el mismo checkout.
- Auto-merge, auto-deploy y aprobaciones automáticas.
- Replicar la interfaz completa de Orca.
- Kubernetes, microservicios, Redis obligatorio y runners cloud multi-tenant.
- Integraciones completas con Linear, GitLab y Slack.
- Edición colaborativa offline con CRDT.

### 2.3 Requisitos no funcionales iniciales

Objetivos de laboratorio para 10 usuarios, 20 hosts y 100 sesiones, no cifras verificadas:

- Actualización visible p95 ≤ 2 s desde la aceptación del evento por el backend.
- Descubrimiento del estado del agente p95 ≤ 5 s con polling configurado a 2–3 s en hosts activos.
- Reconexión con recuperación de estado sin duplicados.
- Ningún comando no autorizado ejecutado.
- Ninguna lectura o escritura entre organizaciones.
- Instalación reproducible con Docker Compose y documentación.
- Persistencia tras reiniciar backend, conector y base de datos.
- Operación básica sin telemetría externa.

## 3. Arquitectura

### 3.1 Vista general

```mermaid
flowchart TB
    A["Ana · Navegador"] -->|HTTPS| W["Web · Next.js"]
    B["Pablo · Navegador"] -->|HTTPS| W
    W -->|REST + SSE| API["Backend modular · Fastify"]
    API --> DB[("PostgreSQL")]
    C1["Conector local de Ana"] <-->|HTTPS saliente| API
    C2["Conector local de Pablo"] <-->|HTTPS saliente| API
    C3["Conector en VPS"] <-->|HTTPS saliente| API
    C1 --> O1["Adaptador Orca"]
    C2 --> O2["Adaptador Orca"]
    C3 --> O3["Adaptador Orca o futuro adaptador nativo"]
    O1 --> E1["Agentes y repositorios locales"]
    O2 --> E2["Agentes y repositorios locales"]
    O3 --> E3["Agentes y repositorios remotos"]
    GH["GitHub · opcional"] -->|Webhook HTTPS| API
```

### 3.2 Responsabilidades

| Componente | Responsable de | No responsable de |
|---|---|---|
| Web | Kanban, filtros, formularios, actividad y control autorizado | Ejecutar procesos, decidir permisos |
| API | Identidad, autorización, estado de tareas, comandos, eventos y auditoría | Tener acceso directo a la LAN del usuario |
| PostgreSQL | Fuente de verdad de colaboración y cola durable | Almacenar credenciales de modelos ni transcripciones completas |
| Conector | Emparejamiento, inventario, comunicación y política local | Permitir que el servidor ejecute shell arbitrario |
| Adaptador | Traducir estados y operaciones del runtime | Gestionar usuarios y organizaciones |
| Orca/runtime | Sesiones, worktrees y ejecución real de agentes | Ser la fuente de verdad de todas las tareas compartidas |

### 3.3 ¿Por qué una capa independiente y no un fork?

La CLI pública permite una integración sin mantener una variante del programa principal. Separar el producto reduce el acoplamiento a cambios de interfaz o distribución de Orca. El tablero inicial será web, no una copia exacta de Orca.

Si más adelante se necesita la experiencia dentro de la propia aplicación, se evaluará una contribución upstream, una integración oficialmente soportada o un fork acotado. Cualquier opción exige comprobar el código, versión y mecanismo de extensión realmente disponible.

### 3.4 Topología de red

- El conector siempre inicia conexiones salientes al servidor por HTTPS. No abre un puerto de escucha público en el ordenador.
- El backend no requiere una conexión SSH a cada equipo.
- La interfaz consume REST para mutaciones y snapshots, y SSE para notificaciones de cambios.
- El MVP usa polling HTTPS para comandos del conector, simplificando proxies y recuperación.
- No se exponen interfaces privadas de Orca al Internet público. Si Orca usa un servidor remoto, su conexión continúa gestionada por Orca sobre rutas autorizadas.
- En producción, web y API se publican bajo el mismo origen mediante proxy inverso para facilitar cookies, CSRF y SSE.

## 4. Stack tecnológico

Decisiones propuestas, sujetas a confirmar compatibilidad y fijar versiones en el sprint cero.

| Capa | Tecnología | Motivo |
|---|---|---|
| Lenguaje | TypeScript estricto | Tipos y contratos compartidos |
| Monorepo | pnpm workspaces + Turborepo | Separación de apps y paquetes; builds reproducibles |
| Frontend | Next.js, React | Aplicación web colaborativa |
| Estilos | Tailwind CSS | UI mantenible y personalizada |
| Interacción | dnd-kit | Drag & drop Kanban accesible |
| Datos cliente | TanStack Query | Caché, mutaciones e invalidación |
| Backend | Fastify + Node.js LTS | API independiente y ligera |
| Validación | Zod | Validar payloads en runtime y compartir tipos |
| Auth humana | Better Auth o equivalente compatible con Fastify y PostgreSQL | Autoalojable; cerrar elección en ADR-002 |
| Base de datos | PostgreSQL | Transacciones, restricciones, RLS opcional y consultas relacionales |
| ORM | Drizzle ORM | Migraciones explícitas y acceso SQL |
| Realtime web | SSE + cursor durable | Un flujo backend → navegador, reconectable |
| Transporte conector | HTTPS REST + polling | NAT-friendly y sencillo |
| Cola de comandos | Tabla SQL + locking transaccional | Durabilidad sin servicio adicional |
| Conector | Node.js + TypeScript | Reutilizar contratos y adaptador CLI |
| Persistencia local | SQLite | Diario de comandos y buffer offline |
| Paquete CLI | Binario distribuible o paquete Node.js | Probar distribución por OS en sprint posterior |
| Pruebas | Vitest, Playwright, PostgreSQL real en CI | Unitarias, contratos, integración y E2E |
| Lint/format | ESLint + Prettier | Consistencia |
| CI | GitHub Actions | Test, build, seguridad y publicación |
| Despliegue | Docker Compose + Caddy o Nginx | Instalación self-hosted con TLS |
| Observabilidad | Logs estructurados + métricas locales | Diagnóstico sin SaaS obligatorio |

### Alternativas

- **Supabase:** válido para acelerar auth y realtime, pero no es un requisito de despliegue. Una API propia y PostgreSQL ordinario dan una instalación autocontenida.
- **WebSockets:** posibles si más adelante hay comunicación bidireccional de alta frecuencia. No son necesarios en el MVP.
- **Redis/BullMQ:** incorporar únicamente si PostgreSQL deja de cumplir requisitos de cola o throughput.
- **Go o Rust para conector:** considerar cuando tamaño del binario, memoria o distribución multiplataforma lo justifiquen.
- **CRDT:** reservar para edición simultánea offline de documentos; no para mover tarjetas en el MVP.

## 5. Estructura del repositorio

```text
root/
├── apps/
│   ├── web/
│   │   ├── app/                  # Rutas, layouts y páginas
│   │   ├── components/           # Kanban, tareas, hosts
│   │   ├── features/             # Módulos de UI
│   │   └── lib/
│   ├── api/
│   │   ├── src/
│   │   │   ├── modules/
│   │   │   │   ├── auth/
│   │   │   │   ├── organizations/
│   │   │   │   ├── projects/
│   │   │   │   ├── tasks/
│   │   │   │   ├── hosts/
│   │   │   │   ├── sessions/
│   │   │   │   ├── commands/
│   │   │   │   ├── events/
│   │   │   │   └── audit/
│   │   │   ├── plugins/
│   │   │   └── server.ts
│   │   └── test/
│   └── connector/
│       ├── src/
│       │   ├── cli/
│       │   ├── pairing/
│       │   ├── transport/
│       │   ├── worker/
│       │   ├── policy/
│       │   ├── journal/
│       │   └── main.ts
│       └── test/
├── packages/
│   ├── protocol/                 # Zod schemas y tipos versionados
│   ├── database/                 # Schema Drizzle y migraciones
│   ├── adapter-core/             # Contrato de runtime
│   ├── adapter-orca/             # Integración Orca
│   ├── adapter-mock/             # Simulación determinista, solo dev/test
│   └── ui/                       # Componentes reutilizables
├── infra/
│   ├── compose.yaml
│   ├── compose.prod.yaml
│   └── proxy/
├── docs/
│   ├── architecture/
│   ├── adr/
│   ├── protocol/
│   ├── self-hosting/
│   └── security/
├── tests/
│   └── e2e/
├── .github/workflows/
├── .env.example
├── package.json
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── turbo.json
├── LICENSE
├── README.md
├── CONTRIBUTING.md
└── SECURITY.md
```

Los paquetes protocol y adapter-core no importan backend, React ni base de datos. El adaptador Orca implementa el contrato, y el conector importa adaptadores. La web consume DTOs del protocolo, nunca entidades de persistencia sin filtrar. El backend contiene los servicios de dominio y repositorios, no lógica de UI.

## 6. Modelo de dominio y persistencia

### 6.1 Entidades

| Tabla | Campos principales |
|---|---|
| users | id, email, display_name; identidad gestionada por el módulo de autenticación |
| organizations | id, name, created_at |
| organization_members | org_id, user_id, role, created_at |
| invitations | id, org_id, email, role, token_hash, expires_at, accepted_at |
| projects | id, org_id, name, description, created_at, archived_at |
| repositories | id, org_id, project_id, canonical_remote, default_branch |
| board_columns | id, org_id, project_id, name, kind, position |
| tasks | id, org_id, project_id, column_id, title, description, priority, position, assignee_user_id, version, timestamps |
| hosts | id, org_id, owner_user_id, label, os, connector_version, last_seen_at, revoked_at |
| host_credentials | id, org_id, host_id, token_hash, expires_at, revoked_at |
| host_repo_bindings | id, org_id, host_id, repository_id, external_repo_ref, approved_at |
| agent_sessions | id, org_id, host_id, adapter_type, external_session_id, runtime_state, observed_at, last_sequence, metadata |
| runs | id, org_id, task_id, host_id, agent_session_id, requested_by, attempt, state, branch, timestamps |
| commands | id, org_id, host_id, run_id, kind, payload, state, idempotency_key, lease_id, lease_until, expires_at, result |
| task_comments | id, org_id, task_id, author_user_id, body, created_at |
| review_refs | id, org_id, task_id, run_id, repository_id, provider, external_number, url, review_state |
| events | id, org_id, type, resource_id, actor_kind, actor_id, payload, created_at |
| audit_entries | id, org_id, action, actor_kind, actor_id, subject_id, outcome, created_at |

Un agente de tipo Codex no es una sesión. Una tarea expresa un objetivo; un run representa un intento; una sesión identifica el proceso o conversación real del proveedor. Una tarea puede tener varios runs históricos y, en el MVP, como máximo uno no terminal.

El identificador de sesión de Orca pertenece al host. No debe emplearse como ID global; usar UUID interno y unicidad de (org_id, host_id, adapter_type, external_session_id).

### 6.2 Relación entre objetos

```mermaid
erDiagram
    ORGANIZATION ||--o{ MEMBERSHIP : contains
    USER ||--o{ MEMBERSHIP : joins
    ORGANIZATION ||--o{ PROJECT : owns
    PROJECT ||--o{ TASK : contains
    PROJECT ||--o{ REPOSITORY : uses
    ORGANIZATION ||--o{ HOST : enrolls
    USER ||--o{ HOST : owns
    HOST ||--o{ AGENT_SESSION : observes
    TASK ||--o{ RUN : attempts
    HOST ||--o{ RUN : executes
    AGENT_SESSION o|--o{ RUN : associated_with
    RUN ||--o{ COMMAND : receives
    TASK ||--o{ REVIEW_REF : references
```

### 6.3 Integridad y concurrencia

- UUID para identidad; timestamps UTC.
- Todas las tablas de negocio incorporan org_id.
- Las FK entre entidades de una organización deben incluir org_id (FK compuestas hacia claves únicas), evitando enlaces cruzados incluso ante errores de aplicación.
- UNIQUE(org_id, user_id) en membresías.
- UNIQUE(org_id, host_id, adapter_type, external_session_id) en sesiones.
- UNIQUE(org_id, host_id, idempotency_key) en comandos.
- Índice parcial único sobre runs(task_id) para estados no terminales, definiendo explícitamente dichos estados.
- Índices para org_id + project_id, host_id + last_seen_at y comandos pendientes por host.
- Las mutaciones de tarea usan compare-and-swap por versión. Si la versión esperada no coincide, devolver HTTP 409 y volver a cargar el estado.
- No eliminar un host con historial: marcarlo revocado.
- No destruir worktrees ni sesiones automáticamente al archivar una tarea.

### 6.4 Orden de tarjetas

Usar números enteros separados (1024, 2048, 3072...) como position. Para mover entre dos tarjetas se elige un entero intermedio. Si ya no existe hueco, reordenar una columna en una transacción.

El servidor recibe identificadores vecinos, no la posición definitiva del navegador. Serializa los movimientos de las columnas afectadas mediante locking en orden determinista, valida los vecinos y actualiza la versión. Un conflicto provoca resincronización, no sobreescritura silenciosa.

### 6.5 Separación de estado y privacidad

- El estado de tarea lo decide el flujo del equipo.
- El estado del runtime procede del conector.
- El estado del host procede de su heartbeat.
- El resultado de revisión procede de la revisión humana o una fuente de CI/Git verificada.

Guardar solo metadata necesaria: identificadores, nombre, estados, ramas, referencias y timestamps. Evitar rutas absolutas, emails de cuentas de IA, variables de entorno y texto íntegro de conversaciones. Un repositorio local puede resolverse a su ruta únicamente en la configuración privada del conector.

## 7. Integración con Orca

### 7.1 Investigación inicial obligatoria

Antes de escribir el adaptador definitivo:

1. Clonar el repositorio oficial, comprobar licencia y registrar commit/versión.
2. Instalar Orca en dos máquinas y autorizar únicamente repositorios de prueba.
3. Ejecutar su CLI con un agente activo, en espera, terminado y desconectado.
4. Capturar JSON anonimizado de cada estado y guardar fixtures propios de prueba.
5. Examinar qué operaciones requieren el runtime abierto, cuenta autenticada o worktree activo.
6. Comprobar si existe un mecanismo de eventos soportado. En ausencia de uno, usar polling.
7. Investigar capacidades de cancelación, lectura y continuación sin asumir que funcionan en todos los tipos de sesión.
8. Revisar los parámetros de lanzamiento y políticas de aprobación: Orca puede utilizar opciones de autonomía amplias. No habilitar el lanzamiento remoto hasta aplicar restricciones verificables.

Referencia: [Orca CLI](https://orca.dev/docs/cli/reference) y [repositorio](https://github.com/stablyai/orca).

### 7.2 Operaciones documentadas útiles

Ejecutar en un host de prueba con Orca disponible:

```bash
orca agent installed --json
orca agent list --json
orca worktree ps --json
orca worktree current --json
```

Para una prueba de lanzamiento consentida, desde un repositorio/worktree de prueba y con el runtime configurado:

```bash
orca agent launch --agent codex --json
```

La documentación también contempla consulta de sesión por ID, creación de worktrees con un agente y prompts iniciales, además de diferentes mecanismos de comunicación según el tipo de sesión. El adaptador necesita distinguir chat estructurado y terminal; no basta con enviar texto a cualquier terminal.

No asumir que todos los datos u operaciones están presentes siempre. Validar la salida JSON, tratar estados nuevos como unknown, informar de capacidades disponibles y registrar versión de Orca. Una sesión que ha desaparecido de un listado no necesariamente ha terminado.

### 7.3 Contrato propio de adaptadores

Interfaces de diseño, no nombres de APIs oficiales de Orca:

```ts
export type RuntimeState =
  | "working"
  | "waiting_input"
  | "idle"
  | "done"
  | "failed"
  | "unknown";

export interface RuntimeSession {
  externalId: string;
  kind: "chat" | "terminal" | "unknown";
  agentType: string;
  state: RuntimeState;
  title?: string;
  repositoryRef?: string;
  workspaceRef?: string;
  observedAt: string;
}

export interface AdapterCapabilities {
  listSessions: boolean;
  launch: boolean;
  sendMessage: boolean;
  cancel: boolean;
}

export interface LaunchInput {
  runId: string;
  repositoryRef: string;
  agentType: string;
  taskTitle: string;
  taskInstructions: string;
  operationId: string;
}

export interface AgentAdapter {
  readonly id: string;
  probe(): Promise<{
    available: boolean;
    version?: string;
    capabilities: AdapterCapabilities;
  }>;
  listSessions(): Promise<RuntimeSession[]>;
  launch?(input: LaunchInput): Promise<{
    externalSessionId?: string;
    workspaceRef?: string;
    outcome: "started" | "pending_discovery" | "unknown";
  }>;
  sendMessage?(input: {
    externalSessionId: string;
    message: string;
    operationId: string;
  }): Promise<{ accepted: boolean }>;
  cancel?(externalSessionId: string): Promise<void>;
}
```

El método probe debe distinguir Orca no instalado, runtime no accesible, versión incompatible y permisos insuficientes. Un error de inventario no se traduce en lista vacía.

### 7.4 Implementación del adaptador

- Usar un ejecutable con ruta configurada y verificada por el propietario; no aceptar rutas remotas.
- Invocar procesos con spawn/execFile y argumentos separados, shell desactivado.
- Aplicar timeout, límite de salida y control de concurrencia.
- Validar JSON con esquemas específicos de versiones comprobadas.
- Registrar únicamente errores saneados.
- Normalizar estados mediante mapeo basado en fixtures.
- Comprobar capability antes de cada acción.
- Comenzar con read-only. Activar launch y messaging solo tras pasar las pruebas de seguridad y consentimiento local.
- Si Orca no informa de un ID tras lanzar una sesión, marcar pending_discovery y reconciliar mediante identificadores fiables. Si no puede vincularse con certeza, solicitar vinculación humana.
- No manipular la base de datos privada de Orca ni depender de componentes internos sin un ADR y pruebas.

Para el futuro: adaptar directamente las interfaces soportadas por Claude Code/Codex/OpenCode, sin añadir dependencias de Orca al resto de la plataforma.

## 8. Conector local

### 8.1 Responsabilidades

- Descubrir runtime/adaptadores.
- Emparejar el dispositivo con una organización.
- Mantener un heartbeat y publicar inventario.
- Polling de comandos destinados únicamente a ese host.
- Autorizar cada comando contra política local.
- Persistir recibos y cola offline en SQLite.
- Reconciliar incertidumbre tras reinicios.
- Ofrecer logs saneados y diagnóstico.

### 8.2 CLI propia (objetivo, todavía no implementada)

Nombre provisional del comando: kanban-agent.

```bash
kanban-agent doctor
kanban-agent pair --server https://kanban.example.org
kanban-agent status
kanban-agent repositories add
kanban-agent policy show
kanban-agent start
kanban-agent stop
kanban-agent unpair
```

El conector de desarrollo puede correr en foreground. Posteriormente se añadirá primero el gestor de servicios de una plataforma probada y luego los demás (systemd, launchd y Windows). No exigir permisos de administrador.

### 8.3 Emparejamiento

1. Usuario autenticado inicia una vinculación en la web.
2. API crea un código aleatorio, de uso único, con expiración breve y vinculado al usuario y organización.
3. El conector genera identidad local y presenta el código mediante HTTPS.
4. El servidor verifica código, rate limit, membresía y permiso de crear hosts.
5. La API entrega un token individual de dispositivo y el host_id.
6. Guardar credencial en el almacén seguro del SO; en modo headless, archivo privado con permisos restrictivos y aviso explícito.
7. Mostrar el host online y su política de capacidades.
8. El dueño puede revocarlo; cada llamada verifica que siga activo. Desemparejar elimina credenciales locales.

Los tokens de dispositivo no son sesiones de usuario y no pueden acceder a endpoints de administración, invitar miembros ni elegir otra organización.

### 8.4 Inventario y funcionamiento desconectado

- Heartbeat: cada 15 s; offline después de 45 s sin heartbeat (valores configurables).
- Polling de inventario: 2–3 s cuando hay sesiones activas, 15 s en reposo; timeout y backoff para errores.
- Polling de órdenes: long polling con timeout aproximado de 15–25 s, o polling cada 2 s si la implementación inicial lo exige.
- Inventario completo al conectar; después enviar cambios de estado y snapshots periódicos.
- Marcadores de host offline y estado obsoleto son independientes del estado de ejecución.
- Mantener último estado conocido con timestamp. No afirmar que un agente se detuvo porque se perdió internet.
- Si el backend cae, los agentes existentes siguen funcionando según su runtime. El conector almacena cambios en un buffer acotado y reconecta con jitter.
- Persistir contador de secuencia por host y sesión de inventario; un reset requiere nuevo epoch aceptado por backend.
- Si el buffer alcanza límite, descartar primero snapshots redundantes y pedir reconciliación completa. Nunca descartar silenciosamente recibos de comandos pendientes.

### 8.5 Política local

Ejemplo ilustrativo del formato de configuración (no contiene secretos):

```yaml
server: https://kanban.example.org
mode: monitor
allow:
  list_sessions: true
  launch_agent: false
  send_message: false
  cancel_agent: false
repositories:
  - local_ref: "repo-demo"
    path: "/home/user/projects/demo"
    allowed_agent_types: ["codex"]
limits:
  concurrent_runs: 2
  command_timeout_seconds: 30
```

Modo monitor por defecto. Modo control requiere autorización expresa del propietario y repositorios concretos; la política local puede ser más restrictiva que la del servidor y prevalece en la ejecución. Nunca se amplía mediante mensaje recibido del servidor.

## 9. API, eventos y sincronización

### 9.1 API REST propuesta

Prefijo /api/v1. Mutaciones humanas usan sesión autenticada y comprobación CSRF; operaciones del dispositivo usan su token. Las URL de recursos de organización incluyen orgId, validado en todas las rutas.

| Método | Ruta | Acción |
|---|---|---|
| GET | /organizations | Listar (se crean con un comando del operador, ADR-002) |
| POST | /organizations/:orgId/invitations | Invitar |
| POST | /invitations/accept | Aceptar invitación |
| GET / POST | /organizations/:orgId/projects | Listar / crear proyectos |
| GET | /organizations/:orgId/projects/:projectId/board | Snapshot + cursor |
| POST | /organizations/:orgId/projects/:projectId/tasks | Crear tarea |
| PATCH | /organizations/:orgId/tasks/:taskId | Editar y cambiar asignado |
| POST | /organizations/:orgId/tasks/:taskId/move | Mover tarjeta |
| POST | /organizations/:orgId/tasks/:taskId/comments | Comentar |
| POST | /organizations/:orgId/tasks/:taskId/runs | Solicitar lanzamiento |
| GET | /organizations/:orgId/runs/:runId | Consultar un intento |
| POST | /organizations/:orgId/runs/:runId/messages | Solicitar instrucción |
| GET | /organizations/:orgId/hosts | Listar hosts visibles |
| POST | /organizations/:orgId/pairings | Crear código |
| POST | /organizations/:orgId/hosts/:hostId/revoke | Revocar |
| GET | /organizations/:orgId/sessions | Listar sesiones visibles |
| GET | /organizations/:orgId/events?after=cursor | SSE de eventos |
| POST | /connector/pair | Canjear código |
| POST | /connector/heartbeat | Notificar liveness |
| POST | /connector/inventory | Publicar inventario |
| GET | /connector/commands/next | Recibir/arrendar próximo comando |
| POST | /connector/commands/:id/result | Registrar receipt/result |
| POST | /webhooks/github | Recibir evento GitHub (fase P1) |

La organización del conector se deriva del token, nunca de un orgId libre recibido en el body. Los códigos de emparejamiento se invalidan atómicamente. No incluir endpoints para comandos shell genéricos.

### 9.2 Ejemplo de evento propio

```json
{
  "schemaVersion": 1,
  "eventId": "evt_01",
  "type": "agent.session.updated",
  "orgId": "org_01",
  "resourceId": "session_01",
  "occurredAt": "2026-12-26T12:00:00Z",
  "payload": {
    "hostId": "host_01",
    "state": "working",
    "sourceSequence": 42,
    "observedAt": "2026-12-26T11:59:59Z"
  }
}
```

Los identificadores anteriores son ilustrativos; la implementación debe generar UUIDs válidos y un cursor durable separado.

Tipos iniciales: task.created, task.updated, task.moved, host.status.changed, agent.session.updated, run.state.changed, command.state.changed, review.updated y task.comment.created.

Los eventos de UI son generados por el backend después de validar la entrada del conector. No reenviar directamente sus payloads a todos los participantes.

### 9.3 SSE consistente

- Cambio de estado y registro de evento en una misma transacción PostgreSQL.
- Cursor ordenado por organización. Una secuencia global autoincremental sola no garantiza orden de commit: serializar la asignación del cursor bajo fila bloqueada por organización y liberar al commit.
- Snapshot del tablero y cursor coherentes, obtenidos en la misma transacción de lectura.
- El cliente conecta a SSE desde el cursor y reproduce los sucesores, luego recibe novedades.
- La API puede utilizar NOTIFY como aviso de cambios, pero siempre consulta eventos durables. Implementar relectura periódica de respaldo.
- Si el cursor es demasiado antiguo o se detecta discontinuidad, resincronizar con snapshot.
- Verificar pertenencia al abrir el flujo y durante reconexiones; cortar conexiones activas tras revocaciones, sin esperar una nueva sesión de navegador.
- No enviar metadata visible solo para el dueño a otros miembros.
- SSE heartbeat para evitar que proxies cierren conexiones o acumulen eventos.
- En la UI, usar el evento para invalidar consultas afectadas; no aplicar como verdad campos filtrados o incompletos.

### 9.4 Idempotencia y comandos durables

Los comandos remotos son efectos externos. La red no garantiza ejecución exactamente una vez. Diseñar entrega al menos una vez y evitar repeticiones observables cuando el proveedor lo permita.

1. Miembro solicita crear un run con Idempotency-Key estable.
2. Backend comprueba rol, pertenencia, host y repositorio aprobado; crea run, command y evento en transacción.
3. El conector reclama command con una lease y token de fencing, mediante operación SQL atómica.
4. El conector comprueba política y guarda en SQLite intent_to_execute antes de invocar el runtime.
5. Ejecuta el adaptador; registra respuesta y la comunica con commandId/leaseId.
6. Backend valida la lease y actualiza resultado de forma idempotente.
7. Si la respuesta se pierde, reenviar el recibo, no volver a lanzar.
8. Si hubo caída entre el efecto y el registro del recibo, reconciliar con la capacidad de idempotencia del runtime y los workspaces conocidos. Ante duda, marcar UNKNOWN y pedir revisión; nunca relanzar automáticamente.

Las leases vencidas de operaciones con efectos inciertos no se reasignan ciegamente. La expiración del comando evita iniciar una orden obsoleta; no cancela mágicamente un agente que ya comenzó.

### 9.5 Errores HTTP

- 400: validación incorrecta.
- 401: identidad ausente o inválida.
- 403: acción no autorizada sobre recurso visible.
- 404: recurso inexistente o no visible.
- 409: conflicto de versión, run activo o clave idempotente reutilizada con distinto payload.
- 422: capability no soportada o transición inválida.
- 429: rate limit.
- 503: dependencia no disponible.

Errores con código estable, mensaje público y request_id; sin stack traces, rutas locales o secretos.

## 10. Máquinas de estados y orquestación

### 10.1 Estado de tarea (Kanban)

```mermaid
stateDiagram-v2
    [*] --> Todo
    Todo --> Ready
    Ready --> InProgress
    InProgress --> NeedsInput
    NeedsInput --> InProgress
    InProgress --> InReview
    InReview --> InProgress: cambios solicitados
    InReview --> Done: aceptación explícita
    InProgress --> Blocked
    Blocked --> Ready
    Done --> Todo: reabrir
```

El propietario/miembro con permiso puede reordenar una tarea y modificar su estado mediante transiciones válidas.

Las transiciones automáticas solo se aplican si derivan de una regla conocida y no contradicen una decisión manual posterior. No asumir que una columna equivale al estado de la sesión.

### 10.2 Estado del run

```text
QUEUED -> DISPATCHED -> STARTING -> RUNNING
RUNNING -> WAITING_INPUT -> RUNNING
RUNNING -> SUCCEEDED | FAILED | CANCELLED
STARTING -> FAILED | UNKNOWN
DISPATCHED -> REJECTED | EXPIRED | UNKNOWN
RUNNING -> UNKNOWN    # si no se puede reconciliar el proceso
UNKNOWN -> RUNNING | SUCCEEDED | FAILED | CANCELLED  # con evidencia
```

Un run SUCCEEDED significa que se ha confirmado que el intento alcanzó un resultado; no significa que la implementación sea correcta ni que la tarea esté aceptada. Cuando el runtime solo comunica que acabó un turno, mantener el run abierto para seguimiento o solicitar revisión humana.

### 10.3 Estado de comando

queued → leased → acknowledged → executing → succeeded / failed / rejected / unknown. expired solo cuando no se ha iniciado. Los receipts deben distinguir aceptación de la orden, inicio del efecto y finalización. No inferir ejecución por el mero 200 de la API.

### 10.4 Reglas de automatización del MVP

| Evento | Efecto |
|---|---|
| Agente vinculado empieza a trabajar | Tarea en progreso si está pendiente y permite transición |
| Agente solicita input | Mostrar atención requerida; tarea en NeedsInput si procede |
| Agente termina turno | Sugerir revisión; no marcar tarea completada |
| Host desconecta | Mostrar offline y antigüedad |
| PR vinculada se abre | Pasar a revisión solo si la regla del proyecto lo autoriza |
| CI falla | Mostrar resultado y bloqueo de revisión |
| Usuario acepta resultado | Completar, conforme a criterios del proyecto |

Dependencias entre tareas y DAG multiagente quedan para más adelante. Los trabajos paralelos sobre distintos archivos pueden entrar en conflicto igualmente; revisar a través de Git.

### 10.5 Flujo de lanzamiento remoto

```mermaid
sequenceDiagram
    participant U as Usuario
    participant A as API
    participant DB as PostgreSQL
    participant C as Conector autorizado
    participant O as Orca
    U->>A: Crear run (clave idempotente)
    A->>DB: Validar y guardar comando + evento
    A-->>U: 202 + runId
    C->>A: Poll de comandos
    A-->>C: Comando con lease
    C->>C: Validar política + registrar intención
    C->>O: Iniciar sesión si permitido
    O-->>C: Resultado / ID / incertidumbre
    C->>A: Receipt y estado
    A->>DB: Actualizar run y publicar evento
    A-->>U: SSE: estado actualizado
```

La misma secuencia debe funcionar cuando los otros compañeros tienen abiertas distintas pestañas o están conectados desde otras redes.

## 11. Interfaz web

### 11.1 Rutas previstas

- /login y /register (si instancia permite registro).
- /organizations: selección. Las crea el operador de la instancia (ADR-002).
- /org/:slug/projects: proyectos compartidos.
- /org/:slug/project/:projectId/board: Kanban.
- /org/:slug/project/:projectId/task/:taskId: detalle.
- /org/:slug/agents: inventario de sesiones.
- /org/:slug/hosts: equipos, conexión y capacidades.
- /org/:slug/settings/members: miembros y roles.
- /org/:slug/activity: historial.

### 11.2 Kanban

Interfaz propia, compacta, con barra lateral de proyectos, columnas configurables en una fase posterior y tarjetas que contienen:

- Título, prioridad y responsable humano.
- Agente y host vinculados, si existen.
- Estado de sesión como indicador separado del estado de tarea.
- Última actualización / aviso de estado obsoleto.
- Rama y PR, si se conocen.
- Avisos de revisión o intervención.

Filtros: responsable, host, agente, estado de tarea y revisión. Drag & drop mediante teclado y puntero. Acciones equivalentes en un menú. No mostrar un botón de launch si falta capability; indicar por qué no está disponible.

### 11.3 Detalle de tarea

- Descripción y criterios de aceptación.
- Responsable humano, historial de runs y dispositivo.
- Acciones permitidas (lanzar, enlazar una sesión existente, solicitar una instrucción).
- Confirmar host, repo y alcance antes de control remoto.
- Comentarios humanos e historial de eventos.
- Vínculo a PR o revisión externa.

No mostrar transcripciones ni logs crudos por defecto. La vista de agentes proporciona el catálogo operativo; la vista Kanban es el sistema de trabajo humano.

### 11.4 Gestión de hosts

Nombre visible (no IP pública), dueño, adaptador, versión, estado de conexión, últimas señales, repositorios autorizados y capabilities. Revocación con confirmación. Mostrar qué operaciones pueden ejecutar otros usuarios y cómo modificarlas localmente.

### 11.5 UX de errores

- Conexión perdida: aviso persistente y datos anteriores marcados como antiguos.
- Operación incierta: estado explícito "Requiere reconciliación"; no botón automático de repetir.
- Colisión de movimientos: recargar y permitir reintentar.
- Ausencia de agentes conectados: instrucciones de instalación y emparejamiento.
- Datos simulados: etiqueta inequívoca en entorno de desarrollo.

## 12. Git y revisión de código

### 12.1 Estrategia Git

- Una rama/worktree por intento de ejecución, salvo caso de read-only.
- Nombre de rama estable generado localmente a partir de taskId y runId, con límites y validación.
- El conector resuelve repositoryId a una ruta local aprobada: nunca acepta rutas libres desde la web.
- El repositorio remoto se identifica por proveedor y organización/repo, no por una ruta del disco.
- Registrar rama real devuelta por la herramienta; Orca puede resolver colisiones con un nombre distinto.
- Proteger main/master y no permitir push forzado o borrado remoto por defecto.
- No transmitir credenciales Git al backend.
- No eliminar cambios sin commit ni worktrees con actividad.

### 12.2 GitHub

Fase inicial: permitir vincular URL de PR manualmente (validar dominio configurado y formato, no hacer fetch arbitrario). Cuando se necesite automatización, usar GitHub App instalada en repos concretos, permisos mínimos de lectura de PRs/checks y webhooks firmados.

Los webhooks deben validar firma sobre cuerpo crudo, deduplicar ID de entrega, resolver instalación/repositorio y aplicar cambios idempotentes. Si una notificación llega fuera de orden, consultar estado autorizado y reconciliar.

El servidor no crea ni integra PRs automáticamente en el MVP. El agente/desarrollador usa su flujo Git existente y la organización aplica branch protection y revisión. Guardar referencias y estados, no código ni diffs completos.

## 13. Seguridad y privacidad

### 13.1 Modelo de amenazas

| Amenaza | Mitigación |
|---|---|
| Usuario accede a otro tenant | Filtrado por org_id, autorización por recurso, FK compuestas, pruebas negativas |
| Robo de token del host | Token individual con scope, expiración, revocación y almacenamiento seguro |
| Servidor comprometido | Política local restrictiva, modo monitor, ningún shell remoto, límites y confirmación de acciones |
| Prompt malicioso | Tratar como dato no confiable; sandbox real, permisos mínimos, sin secretos de producción |
| Ejecución duplicada | Idempotencia, leases, diario durable y reconciliación |
| Host malicioso publica estados falsos | Identidad por dispositivo, validación, trazabilidad; no confundir telemetría con prueba de revisión |
| Repositorio malicioso o hooks | Repositorios allowlisted, revisión de scripts, no ejecutar setup arbitrario |
| Fuga por logs o previews | Redacción y minimización, límites, revisiones de DTOs |
| XSS en comentarios y salidas | Renderizado escapado y saneamiento estricto de Markdown; no HTML crudo |
| CSRF y secuestro de sesión | Cookies seguras, validación origen/CSRF, sesiones revocables |
| Manipulación del paquete del conector | Releases verificables, checksums, lockfile, CI y control de dependencias |

### 13.2 Roles

| Acción | Owner | Admin | Member | Viewer |
|---|---|---|---|---|
| Leer proyectos/estado compartido | Sí | Sí | Sí | Sí |
| Crear y modificar tareas | Sí | Sí | Sí | No |
| Comentar | Sí | Sí | Sí | No |
| Invitar y gestionar miembros | Sí | Sí* | No | No |
| Emparejar host propio | Sí | Sí | Sí | No |
| Revocar cualquier host de su org | Sí | Sí | No | No |
| Revocar host propio | Sí | Sí | Sí | No |
| Solicitar lanzamiento en host propio | Sí** | Sí** | Sí** | No |
| Solicitar acción sobre host ajeno | Solo concesión específica** | Solo concesión específica** | Solo concesión específica** | No |

*No puede quitar al último owner ni elevar sus propios privilegios.  
**Siempre requiere política local, repositorio aprobado, capability y consentimiento válidos. Administrar la organización no concede control sobre el ordenador de otro usuario.

Para P0, visibilidad de metadata mínima compartida de hosts y sesiones explícitamente publicadas; en P1, las concesiones se configuran por host y repositorio. Implementar host_control_grants(org_id, host_id, grantee_user_id, repository_id, capability, revoked_at), con denegación por defecto y validación de pertenencia. Solo el propietario del host puede conceder control sobre él; un admin puede revocarlo, no concedérselo a sí mismo.

### 13.3 Aislamiento

Los worktrees de Git separan el checkout, pero no aíslan el proceso ni sus permisos. Un agente ejecutado como el usuario puede acceder a ficheros que ese usuario pueda leer.

- El MVP de control solo se prueba con repositorios de desarrollo controlados, sin secretos reales.
- No ejecutar conectores como root.
- Mantener aprobaciones y sandbox del agente según el proveedor, sin desactivarlos para facilitar la integración.
- Si Orca no permite garantizar la configuración de seguridad requerida, desactivar launch remoto y quedarse con monitorización o inicio explícito local.
- Para ejecución desatendida o compartida, usar sandbox de proceso, contenedor adecuadamente configurado o VM dedicada, con permisos y acceso de red limitados; validar su aislamiento.
- Docker por sí solo no garantiza aislamiento fuerte. No montar el socket Docker ni todo el home del usuario en el agente.

### 13.4 Datos y retención

- No almacenar contraseñas de proveedores, API keys de IA ni configuraciones secretas de repositorio.
- No sincronizar conversaciones completas, terminales ni filesystem del host.
- Las instrucciones de tarea y comentarios se guardan en la base de datos de la instancia; documentar quién puede acceder a ellos.
- Solo publicar resúmenes allowlisted; los secretos no se consideran eliminados por un simple filtro de texto.
- Retención inicial propuesta de 30 días para eventos de runtime; auditoría y tareas conforme a política documentada de la instancia. Los eventos antiguos pueden compactarse sin borrar trazabilidad relevante.
- Backups cifrados y restauración probada. Un administrador de una instancia debe considerarse capaz de acceder a su contenido persistido.
- Telemetría externa deshabilitada por defecto. Exportación/eliminación de datos de organización se diseñará antes de beta pública.

### 13.5 Reglas de seguridad de aplicación

- Validar todos los inputs con esquema y límites de tamaño.
- Rate limit de login, invitaciones, pairing, lanzamientos y eventos.
- Proteger sesiones humanas con cookies HttpOnly, Secure en producción y política SameSite adecuada.
- TLS obligatorio salvo localhost de desarrollo.
- Secretos por variables/archivos privados, nunca versionados.
- Separar roles SQL de migración y aplicación; RLS como defensa adicional solo si se verifica bajo conexiones reales y contexto de tenant.
- Logs de acciones sensibles sin contenido íntegro de prompts.
- Revocación verificada durante polling, publicación de eventos y reclamación de comandos; cortar SSE con pertenencia revocada.
- Prohibir URLs libres para fetching interno y comandos ejecutables arbitrarios.

## 14. Instalación y despliegue

### 14.1 Desarrollo local

Requisitos: Git, Node.js LTS compatible, pnpm fijado en packageManager y Docker con Compose.

Comandos objetivo del repositorio futuro (son el contrato de DX que debe implementarse; todavía no existen sus scripts):

```bash
git clone <url-del-repositorio>
cd <repositorio>
cp .env.example .env
pnpm install --frozen-lockfile
docker compose -f infra/compose.yaml up -d postgres
pnpm db:migrate
pnpm dev
```

Entorno propuesto: web en localhost:3000, API interna en localhost:3001, PostgreSQL con bind a loopback o solo red Docker. Un proxy/rewrite local hace accesible /api desde la web.

En un segundo terminal:

```bash
pnpm --filter @project/connector dev -- doctor
pnpm --filter @project/connector dev -- pair --server http://localhost:3000
pnpm --filter @project/connector dev -- start
```

El comando exacto del workspace se definirá en el package.json. Para probar dos ordenadores, publicar el entorno en un servidor HTTPS de desarrollo o túnel privado autorizado; localhost solo identifica la propia máquina.

### 14.2 Variables de entorno

```dotenv
NODE_ENV=development
PUBLIC_BASE_URL=http://localhost:3000
API_PORT=3001
DATABASE_URL=postgresql://project:local-dev-only@localhost:5432/project
AUTH_SECRET=replace-with-random-secret
REGISTRATION_MODE=invite_only
DEVICE_HEARTBEAT_SECONDS=15
DEVICE_OFFLINE_AFTER_SECONDS=45
EVENT_RETENTION_DAYS=30
LOG_LEVEL=info
```

Nombres propuestos de configuración de la aplicación. La integración de auth deberá confirmar sus variables reales. Producción usa credenciales fuertes generadas externamente, no los ejemplos. .env.example no contiene secretos reales. Actualizar la URL al host Docker pertinente cuando la API corra en contenedor.

### 14.3 Self-hosting

Servicios del Compose de producción:

| Servicio | Función | Exposición |
|---|---|---|
| reverse-proxy | TLS + routing | 80/443 |
| web | Next.js compilado | Interno |
| api | Fastify + event streaming | Interno |
| postgres | Persistencia | Interno |
| migrator (one-shot) | Aplicar migraciones controladas | Ninguna |

- Volúmenes persistentes y healthchecks.
- Migración antes de servir tráfico, no simultáneamente desde todas las réplicas.
- Imágenes versionadas, usuario no privilegiado y señales de cierre.
- Backup periódico de PostgreSQL y simulacro de restauración.
- Proxy con buffering desactivado en SSE y timeouts coherentes.
- Actualización mediante nueva versión etiquetada y nota de migraciones.
- Instancia accesible por HTTPS tanto para navegadores como para conectores.

Objetivo de partida para una pequeña beta: VPS de 2 vCPU/4 GB RAM y 20–40 GB de disco, según volumen de eventos. Es una hipótesis que se valida por carga, no capacidad garantizada. No incluye cómputo de los agentes, que permanece en cada host.

## 15. Pruebas, calidad y observabilidad

### 15.1 Pirámide de pruebas

**Unitarias (Vitest)**

- Mapeo de estados de Orca, schema validation y estados desconocidos.
- Transiciones de tareas, runs y comandos.
- Política de capacidades y rutas autorizadas.
- Idempotencia, expiración, orden de tarjetas y redacción de logs.

**Contratos de integración**

- Fixtures de CLI reales anonimizadas por versión y OS.
- Orca ausente, output no JSON, timeout, IDs tardíos, unknown, sesión desaparecida.
- Event schemas y compatibilidad de protocolo.
- Mock adapter determinista separado de producción.

**Backend con PostgreSQL real**

- Aislamiento de tenant y permisos en cada endpoint.
- Dos solicitudes concurrentes del mismo run.
- Dos workers que reclaman un comando al mismo tiempo.
- Caída tras arrendamiento y caída tras efecto externo.
- Revocación de host mientras está conectado.
- Consistencia snapshot/cursor y replay de eventos.
- Movimiento concurrente de tarjetas y rollback.

**E2E (Playwright)**

- Dos contextos de navegador con usuarios distintos.
- Crear la organización con el comando del operador, invitar, emparejar dos conectores y crear una tarea.
- Ambos observan el mismo tablero y ven los cambios.
- Un host se desconecta y vuelve a aparecer con estado real.
- Usuario externo no accede al recurso ni a sus eventos.
- Usuario viewer no ejecuta acciones de escritura.
- Mensaje remoto no permitido por política local es rechazado.
- Reintentos no generan un segundo run de forma silenciosa.

**Prueba manual de aceptación con Orca real**

Dos máquinas o VMs con entornos y credenciales autorizados. No sustituir esta prueba por un fixture. Capturar trazas saneadas, versión del runtime, resultado, limitaciones y tiempos. Usar cuentas y repositorios de prueba.

### 15.2 Integración continua

Pipeline por PR:

1. Instalación con lockfile.
2. lint y format check.
3. typecheck.
4. unitarias y contratos.
5. base de datos temporal, migraciones e integración.
6. build web/API/conector.
7. pruebas E2E con mock adapter.
8. escaneo de secretos y dependencias.

En releases: generar imágenes versionadas, checksums, changelog, matriz de compatibilidad y artefactos del conector. No pasar credenciales de producción a CI.

### 15.3 Observabilidad

- Logs JSON con requestId, eventId, commandId, hostId y duración; datos sensibles excluidos.
- Health /health y readiness /ready; una caída de Orca local no tumba la API.
- Métricas: hosts activos, heartbeats retrasados, errores de adapter, latencia evento→web, pending commands, leases expiradas, conflictos, desconexiones SSE.
- Medir latencia a partir de tiempos del backend para evitar confundir desfases de reloj del host.
- Alertas sobre backlog creciente, errores de persistencia, fallos de auth y poca capacidad de disco.
- No imponer proveedores externos de observabilidad para self-hosting.

## 16. Roadmap de implementación

Estimación para 1–2 desarrolladores con experiencia razonable en web/TypeScript. Si se está aprendiendo el stack o falla la integración de Orca, ampliar plazos. Son hitos de trabajo, no una fecha de producción prometida.

| Fase | Duración | Entregable | Salida verificable |
|---|---:|---|---|
| 0. Spike | 2–4 días | Adaptador read-only en dos hosts | Estado real y fixtures de Orca |
| 1. Fundamentos | 1 semana | Monorepo, auth, DB, organizaciones | CI verde + autorización |
| 2. Colaboración | 1 semana | Kanban y SSE | Dos navegadores sincronizados |
| 3. Conector | 1–2 semanas | Pairing, heartbeat, inventario | Dos hosts reales + reconexión |
| 4. Runs | 1–2 semanas | Comandos, idempotencia, control consentido | Lanzamiento real seguro o control deshabilitado y limitación documentada |
| 5. Revisión | 1 semana | Git/PR, actividad y aprobaciones humanas | Flujo tarea→revisión→hecho |
| 6. Beta técnica | 1–2 semanas | Docker, seguridad, pruebas y documentación | Instalación desde cero por otro desarrollador |

Total orientativo: 6–9 semanas para un MVP técnico consistente. Una demostración read-only puede ser mucho más rápida.

### Primeros siete días

| Día | Tarea principal |
|---|---|
| 1 | Probar CLI, licencia, permisos y matriz de capabilities |
| 2 | Adapter-core + adapter-orca read-only y fixtures |
| 3 | API mínima de inventario y modelo host/session |
| 4 | Primera pantalla de sesiones actualizada por polling |
| 5 | Emparejamiento provisional autenticado y heartbeat |
| 6 | Dos conectores reales + pruebas de desconexión |
| 7 | Demostración, ADR de integración y revisión de riesgos |

La prioridad inicial es cerrar la incógnita del runtime, no dedicar una semana a diseñar tarjetas. Tras demostrar integración real, invertir en el dominio colaborativo.

### Más adelante, no antes del MVP

- Adaptadores directos de otros runtimes.
- Integración upstream con Orca para abrir el tablero compartido dentro de su aplicación.
- Reglas de dependencia y asignación por capacidad.
- Dashboard de duración, bloqueos y resultados verificados.
- Log streaming selectivo con consentimiento, redacción y límites.
- Runners aislados con entorno reproducible.
- OIDC/SSO, permisos por proyecto y tokens de servicio de alcance restringido.
- API/SDK público estable para adaptadores comunitarios.
- Escalabilidad multiinstancia, si el perfil de carga lo exige.

## 17. Backlog inicial y criterios de aceptación

| Issue | Trabajo | Dependencias | Criterio de aceptación |
|---|---|---|---|
| DEV-001 | Monorepo + CI | — | Install, typecheck, test y build desde clon limpio |
| DEV-002 | Spike Orca | — | Capturas de estados reales, capability matrix y versión registrada |
| DEV-003 | Protocolo v1 y adapter-core | DEV-001, 002 | Tipos y validación con fixtures |
| DEV-004 | Modelo Postgres y migraciones | DEV-001 | Migración limpia + FK de organización |
| DEV-005 | Auth y membresías | DEV-004 | Dos usuarios se unen con invitación de uso único |
| DEV-006 | CRUD tareas y columnas | DEV-005 | Autorización y control de versión |
| DEV-007 | UI Kanban | DEV-006 | Crear/mover/filtrar tarjetas con teclado y ratón |
| DEV-008 | Event log + SSE | DEV-006 | Dos sesiones ven cambios y replay tras desconexión |
| DEV-009 | Emparejamiento de dispositivo | DEV-005 | Código expira, no reutilizable y token revocable |
| DEV-010 | Conector read-only y SQLite | DEV-003, 009 | Inventario ejecutado, cambios persistidos |
| DEV-011 | Hosts, sesiones y vínculo a tareas | DEV-007, 008, 010 | Host y agente reales visibles en tablero |
| DEV-012 | Offline y recuperación | DEV-011 | No falsear estado al desconectar; reconciliar al volver |
| DEV-013 | Política local y permisos P1 | DEV-009, 012 | Prohibición de acción no autorizada, pruebas negativas |
| DEV-014 | Cola SQL y runs | DEV-013 | Lease, clave idempotente y estados inciertos |
| DEV-015 | Adaptador launch consentido | DEV-002, 014 | Un solo lanzamiento o recuperación explícita del resultado incierto |
| DEV-016 | Mensajería por capability | DEV-015 | Aceptación distinguida de respuesta; no soportado se muestra |
| DEV-017 | Git y PR manual | DEV-011 | Referencia validada y revisión humana |
| DEV-018 | Webhook GitHub opcional | DEV-017 | Firma, idempotencia, permisos mínimos |
| DEV-019 | Auditoría + revisión seguridad | DEV-013, 014, 017 | Informe de controles y tests de tenant |
| DEV-020 | Compose y documentación | DEV-004, 005 | Despliegue reproducible independiente |
| DEV-021 | E2E real y beta | DEV-012, 019, 020 | Dos máquinas, dos usuarios, reconexión, revisión y pruebas de backup |

### Prueba de aceptación integral

- [ ] Ana y Pablo pueden autenticarse con identidades distintas, sin compartir cuentas de IA.
- [ ] Ambos pertenecen a la organización; un tercero no puede acceder.
- [ ] Cada uno empareja y revoca su propio host.
- [ ] Se ven al menos dos sesiones reales de Orca distintas.
- [ ] Una sesión puede vincularse a una tarea.
- [ ] El otro usuario ve su cambio dentro del objetivo de latencia.
- [ ] El host se desconecta y los datos muestran antigüedad.
- [ ] Reconectar recupera el estado sin crear otra sesión.
- [ ] El control remoto, cuando está soportado, requiere autorización local y del backend.
- [ ] Una orden duplicada no crea dos intentos o lanzamientos silenciosos.
- [ ] La ausencia de confirmación se representa como incertidumbre.
- [ ] Se vincula una PR y la tarea solo se completa siguiendo el flujo de revisión.
- [ ] No se han almacenado tokens de IA ni terminales íntegros.
- [ ] Un nuevo desarrollador instala la plataforma siguiendo el README.

### Definition of Done

Una issue está terminada si pasa tests, incorpora validación de entradas, maneja fallos, documenta permisos y contratos, no rompe compatibilidad anunciada, no añade secretos y puede revisarse con evidencia reproducible. Una interfaz simulada no cuenta como integración de producción.

## 18. Open Source y mantenimiento

### Licencia propuesta

Decisión provisional: MIT para la primera versión de plataforma y conectores, para mantener el flujo de contribuciones simple y compatibilidad con el ecosistema. Evaluar antes de la primera release pública si se prefiere AGPLv3 para la plataforma y MIT para SDK/adaptadores propios. La elección depende de los objetivos del equipo y de revisión de compatibilidad de todas las dependencias.

Orca publica su código bajo MIT. Si se copian partes de su código, mantener avisos correspondientes, documentar procedencia y revisar dependencias y assets. La integración vía CLI no exige copiar su interfaz ni su marca. Elegir nombre, iconografía y UI propios.

### Requisitos del repositorio público

- README con propósito, arquitectura, instalación y estado experimental.
- LICENSE, NOTICE si corresponde, CONTRIBUTING y SECURITY.
- CODE_OF_CONDUCT.
- Guía para crear un adaptador.
- Matriz de compatibilidad de versiones y pruebas.
- Plantillas de issues y PR.
- ADRs para decisiones relevantes, numerados y revisables.
- Releases con SemVer, changelog y política de deprecación del protocolo.
- Dependencias bloqueadas y automatización de actualización con revisión humana.

### ADRs que deben escribirse primero

- ADR-001: Web independiente frente a fork/upstream Orca.
- ADR-002: Proveedor de auth autoalojado y política de sesiones.
- ADR-003: PostgreSQL como fuente de verdad y event log.
- ADR-004: SSE web + polling HTTPS del conector.
- ADR-005: Integración Orca por CLI y capabilities.
- ADR-006: Aislamiento y política de control remoto.
- ADR-007: Licencia y compatibilidad.
- ADR-008: Idempotencia y reconciliación de comandos externos.

## 19. Riesgos y decisiones pendientes

| Riesgo / incógnita | Acción |
|---|---|
| Orca cambia formato de CLI | Versionar fixtures, esquema y compatibilidad; fallar de forma explícita |
| CLI no expone todas las acciones | MVP read-only; usar capabilities y no inventar API |
| Orca puede requerir app/sesión activa | Verificar runtime real en cada OS y documentarlo |
| Launch no es seguro con configuración actual | No ofrecerlo hasta confirmar sandbox, aprobaciones y consentimiento |
| Cuenta o licencia del proveedor no permite determinados usos | Revisar condiciones; credenciales locales y sin reventa del acceso |
| El tablero discrepa del runtime | Separar los estados y reconciliar snapshots |
| Ejecución incierta tras pérdida de red | No hacer retry automático si puede duplicar efectos |
| Un trabajo supera permisos del host | Política local y entorno de ejecución aislado |
| Tokens de conector comprometidos | Revocar y rotar individualmente |
| Dificultad de instalación multiplataforma | Empezar por las plataformas que utilice el equipo; ampliar con CI |
| El equipo crece antes de simplificar arquitectura | Medir y optimizar monolito antes de distribuir servicios |

### Preguntas a resolver con el profesor

1. ¿La experiencia final debe convivir dentro de Orca o basta una web compartida?
2. ¿Los participantes deben controlar agentes de otros usuarios o únicamente ver sus estados y solicitar acciones?
3. ¿Todos trabajan en el mismo repositorio o en proyectos/empresas distintos?
4. ¿Qué OS y runtimes tendrán los primeros usuarios?
5. ¿Se desea un servidor por equipo o una instancia para varias organizaciones?
6. ¿Se prioriza una licencia permisiva o copyleft de red?

Las respuestas no impiden comenzar el spike read-only. Sí condicionan control remoto, instalación, permisos y licencia definitiva.

## 20. Referencias

Fuentes para comprobar capacidades reales, actualizar decisiones y documentar el spike:

- Orca: [repositorio](https://github.com/stablyai/orca), [licencia MIT](https://github.com/stablyai/orca/blob/main/LICENSE).
- Orca: [referencia CLI](https://orca.dev/docs/cli/reference), [agentes y sesiones](https://orca.dev/docs/model/agents-sessions), [servidores remotos](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/remote-servers.mdx), [formas de ejecución](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/ways-to-run.mdx).
- [Git worktree](https://git-scm.com/docs/git-worktree).
- [PostgreSQL](https://www.postgresql.org/docs/), [Fastify](https://fastify.dev/docs/), [Next.js](https://nextjs.org/docs/), [Drizzle](https://orm.drizzle.team/docs/overview), [Better Auth](https://www.better-auth.com/docs).
- [TanStack Query](https://tanstack.com/query/latest/docs/framework/react/overview), [dnd-kit](https://dndkit.com/), [Zod](https://zod.dev/).
- [SSE (MDN)](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events), [Docker Compose](https://docs.docker.com/compose/), [GitHub Apps](https://docs.github.com/en/apps).
- [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/).
- [MIT](https://opensource.org/license/mit), [AGPLv3](https://www.gnu.org/licenses/agpl-3.0.html).

La documentación de Orca se ha utilizado para comprobar que la CLI, los estados de agente y las opciones de ejecución remota existen. La compatibilidad exacta, las versiones de dependencias, los comandos propios y el comportamiento bajo carga se deben verificar al implementar. Las referencias de otras tecnologías son puntos de partida, no una afirmación de que la combinación haya sido probada.

---

## Resumen ejecutivo técnico

Construir primero una capa independiente y autoalojable que conecte dos instalaciones reales de Orca a un mismo tablero, sin ejecutar agentes en el servidor central. Implementar un conector read-only, un modelo de datos fiable y un flujo colaborativo. A partir de ahí, ampliar a lanzamientos consentidos, revisión Git e integraciones de otros runtimes.

**Primer hito:** dos personas, dos hosts y dos sesiones reales visibles en un tablero único, con sincronización y recuperación de desconexiones, sin compartir credenciales de IA.

Si ese hito funciona de forma reproducible, tendremos una base técnica real sobre la que construir el resto.
