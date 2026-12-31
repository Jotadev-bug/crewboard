import {
  type AdapterStatus,
  type AdapterUnavailableReason,
  type AgentSession,
  type CloseRunRequest,
  type CommandKind,
  type CommandState,
  type ErrorCode,
  type Host,
  type HostMode,
  type HostOs,
  type HostRepositoryControl,
  type HostStatus,
  LIMITS,
  type MemberRole,
  type PullRequestState,
  type ReviewDecision,
  type RunCommand,
  type RunState,
  type RuntimeState,
  type TaskPriority,
  type TaskReferenceKind,
  type TaskState,
} from '@crewboard/protocol';
import type { StaleReason } from '../features/board/sessions';
import type { Scenario } from './api/memory/memory-api';
import type { LaunchObstacle, OrderKind, OrderObstacle } from './runs';

// Every text of the interface. Names of projects, columns and people come from the API.

const TASK_STATES: Record<TaskState, string> = {
  Todo: 'Por hacer',
  Ready: 'Lista para empezar',
  InProgress: 'En curso',
  NeedsInput: 'Espera respuesta',
  Blocked: 'Bloqueada',
  InReview: 'En revisión',
  Done: 'Hecha',
};

const PRIORITIES: Record<TaskPriority, string> = {
  low: 'Baja',
  medium: 'Media',
  high: 'Alta',
  urgent: 'Urgente',
};

const ROLES: Record<MemberRole, string> = {
  owner: 'Propietaria',
  admin: 'Administración',
  member: 'Miembro',
  viewer: 'Solo lectura',
};

const ROLE_HINTS: Record<MemberRole, string> = {
  owner: 'Puede hacer todo, también cambiar a otras personas propietarias.',
  admin: 'Gestiona personas, proyectos y columnas.',
  member: 'Crea, cambia y comenta tareas.',
  viewer: 'Ve los tableros sin cambiar nada.',
};

const HOST_SYSTEMS: Record<HostOs, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };

const HOST_MODES: Record<HostMode, string> = {
  monitor: 'Solo observa: desde Crewboard no se puede actuar en él.',
  control: 'Admite acciones desde Crewboard, dentro de los límites de su configuración local.',
};

const CAPABILITIES = {
  listSessions: 'ver agentes',
  launch: 'iniciarlos',
  sendMessage: 'escribirles',
  cancel: 'detenerlos',
};

const ACTIONS: Record<CommandKind, string> = {
  launch_agent: 'iniciar agentes',
  send_message: 'escribirles',
  cancel_agent: 'detenerlos',
};

const actions = (kinds: readonly CommandKind[]) =>
  new Intl.ListFormat('es').format(kinds.map((kind) => ACTIONS[kind]));

const RUN_STATES: Record<RunState, string> = {
  QUEUED: 'En cola',
  DISPATCHED: 'Enviada al equipo',
  STARTING: 'Arrancando',
  RUNNING: 'En marcha',
  WAITING_INPUT: 'Pide una respuesta',
  SUCCEEDED: 'Terminó bien',
  FAILED: 'Falló',
  CANCELLED: 'Cancelada',
  REJECTED: 'Rechazada por el equipo',
  EXPIRED: 'Caducada sin empezar',
  UNKNOWN: 'Requiere reconciliación',
};

const RUN_REASONS: Record<NonNullable<RunCommand['reason']>, string> = {
  policy_denied: 'La configuración de ese equipo no permite esta acción.',
  repository_not_allowed: 'La configuración de ese equipo no permite acciones en ese repositorio.',
  agent_type_not_allowed: 'La configuración de ese equipo no permite ese agente.',
  concurrency_limit: 'El equipo ya tenía en marcha el máximo de agentes que admite.',
  unsupported_capability: 'La herramienta de agentes de ese equipo no puede hacerlo.',
  adapter_unavailable: 'La herramienta de agentes de ese equipo no estaba disponible.',
  session_not_launched_here: 'Ese agente no se inició desde Crewboard.',
  unsupported_command: 'El conector de ese equipo no entiende la petición. Puede ser antiguo.',
  not_installed: 'La herramienta de agentes no está instalada en ese equipo.',
  runtime_unreachable: 'La herramienta de agentes no respondió.',
  incompatible_version: 'La versión de la herramienta de agentes no es compatible.',
  permission_denied: 'El conector no tenía permiso para usar la herramienta de agentes.',
  unexpected_response: 'La herramienta de agentes dio una respuesta que el conector no entiende.',
  timeout: 'La herramienta de agentes no contestó a tiempo.',
  unsupported: 'La herramienta de agentes no puede hacerlo.',
  session_not_found: 'La herramienta de agentes no encontró la sesión.',
  operation_failed: 'La herramienta de agentes no pudo hacerlo.',
};

const LAUNCH_OBSTACLES: Record<LaunchObstacle, string> = {
  offline: 'sin conexión',
  monitor: 'solo observa',
  policy: 'su configuración local no permite iniciar agentes',
  not_granted: 'quien es dueño no te ha dado permiso',
  adapter: 'ninguna herramienta suya puede iniciar agentes ahora',
};

const ORDER_OBSTACLES: Record<OrderObstacle, string> = {
  revoked: 'el equipo se ha revocado',
  offline: 'el equipo está sin conexión',
  monitor: 'el equipo solo observa',
  policy: 'la configuración local del equipo no lo permite en este repositorio',
  not_granted: 'quien es dueño del equipo no te ha dado permiso',
  adapter: 'la herramienta de agentes del equipo no está disponible ahora',
  unsupported: 'la herramienta de agentes de ese equipo no lo admite',
  other: 'solo se puede con los agentes que inició Crewboard, y este se indicó a mano',
};

/** Taken by the tool is not answered, nor stopped: nobody reports that here. */
const ORDER_STATES: Record<OrderKind, Record<CommandState, string>> = {
  send_message: {
    queued: 'en cola',
    leased: 'enviado al equipo',
    acknowledged: 'enviado al equipo',
    executing: 'entregándose',
    succeeded: 'entregado al agente. No significa que haya respondido',
    failed: 'no se entregó',
    rejected: 'rechazado por el equipo',
    expired: 'caducó sin entregarse',
    unknown: 'requiere reconciliación. No sabemos si llegó al agente, y no se repite solo',
  },
  cancel_agent: {
    queued: 'en cola',
    leased: 'enviada al equipo',
    acknowledged: 'enviada al equipo',
    executing: 'en curso',
    succeeded: 'aceptada. Si se ha detenido lo dirá el estado del agente',
    failed: 'no se hizo',
    rejected: 'rechazada por el equipo',
    expired: 'caducó sin hacerse',
    unknown: 'requiere reconciliación. No sabemos si llegó al agente, y no se repite sola',
  },
};

const REFERENCE_KINDS: Record<TaskReferenceKind, string> = {
  branch: 'Rama',
  commit: 'Commit',
  pull_request: 'Pull request',
};

/** [label, hint, error] */
const REFERENCE_FIELDS: Record<TaskReferenceKind, [string, string, string]> = {
  branch: [
    'Nombre de la rama',
    'Por ejemplo, feat/exportar-csv.',
    `Escribe un nombre de rama válido en Git, de hasta ${LIMITS.referenceBranch} caracteres.`,
  ],
  commit: [
    'SHA del commit',
    'Completo: 40 caracteres.',
    'Escribe el SHA completo: 40 cifras y letras de la «a» a la «f».',
  ],
  pull_request: [
    'Enlace del pull request',
    'Solo se guardan el repositorio y el número. El resto del enlace se descarta.',
    'Pega un enlace como https://servidor/organización/repositorio/pull/12.',
  ],
};

const PULL_REQUESTS: Record<PullRequestState, string> = {
  open: 'Abierto',
  closed: 'Cerrado sin integrar',
  merged: 'Integrado',
};

const DECISIONS: Record<ReviewDecision, string> = {
  accepted: 'Aceptada por',
  changes_requested: 'Cambios pedidos por',
};

const OUTCOMES: Record<CloseRunRequest['outcome'], string> = {
  SUCCEEDED: 'Terminó bien',
  FAILED: 'Falló',
  CANCELLED: 'Se canceló',
};

const UNAVAILABLE: Record<AdapterUnavailableReason, string> = {
  not_installed: 'no está instalado',
  runtime_unreachable: 'no responde',
  incompatible_version: 'versión incompatible',
  permission_denied: 'sin permiso para leerlo',
  unexpected_response: 'dio una respuesta que el conector no entiende',
};

/** None says that an agent stopped: nobody reports that. */
const AGENT_STATES: Record<RuntimeState, string> = {
  working: 'Trabajando',
  waiting_input: 'Pide una respuesta',
  idle: 'En reposo',
  done: 'Ha terminado su turno',
  failed: 'Ha fallado',
  unknown: 'Estado desconocido',
};

const AGENT_KINDS: Record<AgentSession['kind'], string | null> = {
  chat: 'chat',
  terminal: 'terminal',
  unknown: null,
};

const HOST_STATUSES: Record<HostStatus, string> = {
  online: 'en línea',
  offline: 'sin conexión',
  revoked: 'revocado',
};

/** [on the card, in the task] */
const STALE_REASONS: Record<StaleReason, [string, string]> = {
  page: ['Página sin actualizar', 'Esta página no ha podido actualizarse.'],
  revoked: ['Equipo revocado', 'El equipo se ha revocado y ya no informa a esta organización.'],
  offline: ['Equipo sin conexión', 'El equipo está sin conexión.'],
  adapter: [
    'Herramienta no disponible',
    'La herramienta de agentes de ese equipo no está disponible.',
  ],
  unlisted: ['Ya no aparece en su equipo', 'El equipo ya no incluye este agente en su lista.'],
};

type OwnCode = 'invalid_answer' | 'not_simulated';

/** Only the codes that the routes of the web can return. A page may say it better. */
const ERRORS: Partial<Record<ErrorCode | OwnCode, string>> = {
  invalid_credentials: 'El correo o la contraseña no son correctos.',
  origin_rejected:
    'El servidor no acepta cambios desde esta dirección. Abre Crewboard con su dirección habitual o avisa a quien administra la instancia.',
  registration_closed: 'Para crear una cuenta hace falta un enlace de invitación.',
  invitation_email_mismatch: 'La invitación es para otro correo.',
  invitation_invalid: 'El enlace ya no sirve: se ha usado, ha caducado o se ha anulado.',
  reset_token_invalid: 'El enlace ya no sirve: se ha usado o ha caducado.',
  email_taken: 'Ya hay una cuenta con este correo.',
  already_linked: 'La tarea o el agente ya tienen otro vínculo.',
  repository_in_use:
    'Hay tareas con referencias a este repositorio, quizá archivadas: no se puede borrar.',
  repository_not_in_project: 'Ese repositorio no está en el proyecto.',
  active_run_exists: 'La tarea ya tiene una ejecución sin cerrar.',
  host_offline: 'El equipo está sin conexión: no se ha pedido nada.',
  unsupported_capability: 'Ese equipo no admite esta acción ahora.',
  idempotency_key_reused:
    'Esta confirmación ya se usó para otra petición. Vuelve atrás y repítela.',
  grantee_not_member:
    'Esa persona ya no está en la organización o es de solo lectura: no puede tener permisos.',
  already_member: 'Esa persona ya pertenece a la organización.',
  last_owner: 'La organización necesita al menos una persona propietaria.',
  column_not_empty: 'La columna tiene tareas. Muévelas antes de borrarla.',
  last_column_of_kind: 'Es la última columna de ese estado y cada estado necesita una.',
  unsupported_schema_version: 'Esta página es de otra versión que el servidor. Recárgala.',
  invalid_answer: 'Esta página no entiende la respuesta del servidor. Recárgala.',
  not_simulated: 'Los datos simulados no incluyen esta acción.',
  forbidden: 'Tu rol no permite hacer este cambio.',
  not_found: 'Ya no existe o has perdido el acceso.',
  version_conflict: 'Alguien la cambió antes que tú.',
  stale_neighbors: 'Las tarjetas de alrededor cambiaron de sitio.',
  resource_archived: 'Está archivada y no admite cambios.',
  limit_reached: 'Se ha llegado al máximo permitido.',
  invalid_transition: 'Ese cambio de estado no está permitido.',
  assignee_not_member: 'La persona elegida ya no está en el equipo. Elige otra.',
  validation_failed: 'El servidor no aceptó los datos. Revisa el formulario.',
  unauthenticated: 'Tu sesión ha terminado.',
  rate_limited: 'Demasiadas peticiones seguidas. Espera un momento y repite.',
  unavailable: 'El servidor no está disponible ahora.',
  internal_error: 'El servidor ha fallado.',
};

const SCENARIOS: Record<Scenario, string> = {
  normal: 'Normal',
  slow: 'Red lenta',
  offline: 'Sin conexión',
  failing: 'Servidor caído',
  collision: 'Otra persona se adelanta (1 vez)',
  lost: 'Se pierde la respuesta (1 vez)',
  'signed-out': 'La sesión termina',
  viewer: 'Rol de solo lectura',
  'no-organizations': 'Sin organizaciones',
};

const time = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' });
const dateTime = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' });

const day = new Intl.DateTimeFormat('es', { dateStyle: 'medium' });
const relative = new Intl.RelativeTimeFormat('es', { style: 'narrow' });

/** Clocks differ: what seems to come from the future has just happened. */
function ago(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'ahora mismo';
  if (minutes < 60) return relative.format(-minutes, 'minute');
  if (minutes < 60 * 24) return relative.format(-Math.floor(minutes / 60), 'hour');
  if (minutes < 60 * 24 * 30) return relative.format(-Math.floor(minutes / 60 / 24), 'day');
  return day.format(Date.parse(iso));
}

/** For what is no longer the present, although it was a moment ago. */
const notNowAgo = (iso: string, now: number) =>
  now - Date.parse(iso) < 60_000 ? 'hace menos de 1 min' : ago(iso, now);

const tasks = (count: number) => (count === 1 ? '1 tarea' : `${count} tareas`);

export const text = {
  site: {
    name: 'Crewboard',
    loading: 'Cargando…',
  },

  simulated: {
    label: 'Datos simulados',
    detail: 'Nada se guarda: se pierde al recargar.',
    scenario: 'Simular',
    scenarios: SCENARIOS,
  },

  state: (state: TaskState) => TASK_STATES[state],
  priority: (priority: TaskPriority) => PRIORITIES[priority],
  priorityLabel: (priority: TaskPriority) => `Prioridad ${PRIORITIES[priority].toLowerCase()}`,

  role: (role: MemberRole) => ROLES[role],
  roleHint: (role: MemberRole) => ROLE_HINTS[role],

  error: {
    rateLimited: (seconds: number) =>
      seconds < 120
        ? `Demasiados intentos seguidos. Espera ${seconds} segundos y repite.`
        : `Demasiados intentos seguidos. Espera ${Math.ceil(seconds / 60)} minutos y repite.`,
    byCode: (code: string) => ERRORS[code as ErrorCode] ?? 'Ha ocurrido un error inesperado.',
    noResponse: 'El servidor no responde.',
    unexpected: 'Ha ocurrido un error inesperado.',
    reference: (requestId: string) => `Referencia: ${requestId}`,
    dismiss: 'Entendido',
    retry: 'Reintentar ahora',
  },

  load: {
    failedTitle: 'No se ha podido cargar la página',
    retrying: 'Se vuelve a intentar automáticamente.',
    signedOutTitle: 'Tu sesión ha terminado',
    signedOutBody: 'Vuelve a entrar para continuar.',
    signIn: 'Entrar',
    signInElsewhere: 'Entrar en otra pestaña',
    signedOutStale: (loadedAt: number) =>
      `Ves los datos de las ${time.format(loadedAt)} y no se guarda nada. Vuelve a entrar en otra pestaña y reinténtalo: lo que estés escribiendo sigue aquí.`,
    noOrganizationsTitle: 'Todavía no perteneces a ninguna organización',
    noOrganizationsBody:
      'Para entrar en una necesitas un enlace de invitación. Las organizaciones las crea quien administra esta instancia de Crewboard: pídele el enlace a esa persona o a alguien que administre tu equipo.',
    organizationMissingTitle: 'No encontramos esta organización',
    organizationMissingBody: 'No existe o no perteneces a ella. Comprueba la dirección.',
    projectMissingTitle: 'No encontramos este proyecto',
    projectMissingBody: 'No existe en esta organización. Elige otro en la lista de proyectos.',
  },

  connection: {
    title: 'Sin conexión con el servidor',
    busyTitle: 'El servidor pide esperar un momento',
    stale: (loadedAt: number) =>
      `Ves los datos de las ${time.format(loadedAt)} y pueden estar anticuados. Se vuelve a intentar automáticamente.`,
  },

  projects: {
    title: 'Proyectos',
    all: 'Todos los proyectos',
    settings: 'Ajustes',
    settingsOf: (name: string) => `Ajustes de «${name}»`,
    create: 'Nuevo proyecto',
    creating: 'Creando…',
    submit: 'Crear proyecto',
    adminsOnly: 'Los proyectos los crean y ajustan las personas con rol de administración.',
    name: 'Nombre',
    nameInvalid: `Escribe un nombre de hasta ${LIMITS.projectName} caracteres, en una sola línea.`,
    description: 'Descripción',
    descriptionInvalid: `La descripción admite ${LIMITS.projectDescription} caracteres como máximo.`,
    limit: `La organización ha llegado al máximo de ${LIMITS.projectsPerOrganization} proyectos.`,
    createUncertain:
      'No sabemos si el proyecto se creó: no llegó la respuesta. Comprueba la lista de proyectos antes de repetirlo.',
    archived: 'Archivados',
    empty:
      'Esta organización aún no tiene proyectos. Los crea una persona con rol de administración.',
    failed: 'No se ha podido cargar la lista de proyectos.',
  },

  filters: {
    title: 'Filtrar tareas',
    toggle: (active: number) => (active === 0 ? 'Filtros' : `Filtros (${active})`),
    search: 'Buscar tareas por título',
    searchHint: 'Buscar tareas',
    assignee: 'Persona',
    priority: 'Prioridad',
    state: 'Estado',
    anyAssignee: 'Cualquier persona',
    nobody: 'Sin responsable',
    anyPriority: 'Cualquier prioridad',
    anyState: 'Cualquier estado',
    clear: 'Quitar filtros',
    count: (visible: number, total: number) =>
      visible === total ? tasks(total) : `${visible} de ${tasks(total)}`,
    noMatches: 'Ninguna tarea coincide con los filtros.',
  },

  board: {
    label: 'Tablero',
    emptyTitle: 'Este proyecto aún no tiene tareas',
    emptyBody: 'Crea la primera y aparecerá en la columna de tareas por hacer.',
    emptyReadOnly: 'Cuando alguien del equipo cree una, aparecerá aquí.',
    noColumns: 'Este proyecto no tiene columnas.',
    newTask: 'Nueva tarea',
    readOnlyRole: 'Solo lectura. Tu rol en esta organización no permite cambiar tareas.',
    readOnlyArchived: 'Solo lectura. Este proyecto está archivado.',
    /** Names of columns. */
    cannotReach: (from: string, to: string) => `No se puede pasar de «${from}» a «${to}».`,
  },

  card: {
    drag: (title: string) => `Mover «${title}»`,
    actions: (title: string) => `Acciones de «${title}»`,
    nobody: 'Sin responsable',
    unknownPerson: 'Persona no disponible',
    assignee: (name: string) => `Responsable: ${name}`,
    saving: 'Guardando…',
    updated: 'Actualizada',
    ago,
    uncertain: 'Requiere reconciliación',
    uncertainDetail:
      'No llegó la respuesta del servidor y no sabemos si el cambio se guardó. Se comprobará al cargar de nuevo el tablero.',
  },

  agent: {
    title: 'Agente',
    label: 'Agente vinculado',
    simulated: 'Simulado',
    name: (type: string) => (type === 'unknown' ? 'Agente sin identificar' : type),
    at: (type: string, host: string) =>
      `${type === 'unknown' ? 'Agente sin identificar' : type} · ${host}`,
    state: ({ state, lastTurnOutcome }: Pick<AgentSession, 'state' | 'lastTurnOutcome'>) =>
      lastTurnOutcome === 'failed' && state !== 'failed'
        ? `${AGENT_STATES[state]}; su último turno falló`
        : AGENT_STATES[state],
    lastKnown: 'Último conocido:',
    lastKnownAgo: notNowAgo,
    lastKnownWhy: (reason: StaleReason) => STALE_REASONS[reason][0],
    seen: (iso: string, now: number) => `Comprobado ${ago(iso, now)}.`,
    notNow: (iso: string, now: number, reason: StaleReason) =>
      `Es de ${notNowAgo(iso, now)}. ${STALE_REASONS[reason][1]} No significa que el agente se haya detenido.`,
    review: 'Conviene revisar su trabajo. No significa que la tarea esté hecha.',
    kind: (kind: AgentSession['kind']) => AGENT_KINDS[kind],
    host: 'Equipo',
    hostStatus: (status: HostStatus) => HOST_STATUSES[status],
    repository: 'Repositorio',
    branch: 'Rama',
    none: 'Ningún agente vinculado.',
    unknown:
      'No se ha podido comprobar si hay un agente vinculado. Se vuelve a intentar automáticamente.',
    saysNothing: 'Vincular solo muestra aquí su estado: no le envía nada ni mueve la tarea.',
    viewer: 'Tu rol es de solo lectura: no permite vincular ni desvincular agentes.',
    archived: 'El proyecto está archivado y no admite vínculos nuevos.',
    link: 'Vincular un agente',
    linkSubmit: 'Vincular',
    linking: 'Vinculando…',
    linked: 'Agente vinculado.',
    hostHint: 'Solo tus equipos: nadie más puede vincular los agentes que trabajan en ellos.',
    hostOption: (label: string, status: HostStatus) => `${label} (${HOST_STATUSES[status]})`,
    noHosts:
      'Solo se pueden vincular agentes de tus propios equipos, y no tienes ninguno emparejado. Se emparejan en la página «Equipos conectados».',
    choose: 'Agentes de ese equipo',
    chooseFirst: 'Elige un agente de la lista.',
    noSessions: 'El equipo no ha informado de ningún agente.',
    offlineList: 'El equipo está sin conexión: esta es la última lista conocida.',
    neverSeen: 'El equipo aún no ha enviado ninguna señal.',
    incomplete: 'La lista puede estar incompleta.',
    truncated: `Hay más agentes de los que caben: se muestran ${LIMITS.sessionsPerList}.`,
    listFailed: 'No se ha podido cargar la lista.',
    takenBy: (task: string) => `Vinculado a «${task}»`,
    linkUncertain:
      'No sabemos si el agente quedó vinculado: no llegó la respuesta. Se está comprobando.',
    linkUncertainMissing:
      'No llegó la respuesta. Lo hemos comprobado y no está vinculado: puedes repetirlo.',
    linkGone: 'Ese agente ya no está en la lista de su equipo. Elige otro.',
    linkForbidden: 'Solo quien es dueño del equipo puede vincular sus agentes.',
    taskTaken:
      'No se ha vinculado: la tarea ya tenía otro agente, el que ves aquí. Desvincúlalo antes si quieres cambiarlo.',
    sessionTaken: (task: string) =>
      `No se ha vinculado: ese agente ya lo está a «${task}». Desvincúlalo allí antes.`,
    unlink: 'Desvincular',
    unlinking: 'Desvinculando…',
    unlinked: 'Agente desvinculado.',
    unlinkConfirm: '¿Desvincular este agente?',
    unlinkBody: (owner: string | undefined) =>
      `La tarea deja de mostrar su estado. El agente no se detiene. Para volver a vincularlo hace falta que lo haga ${owner ?? 'quien es dueño del equipo'}.`,
    unlinkBodyOwn: 'La tarea deja de mostrar su estado. El agente no se detiene.',
    unlinkUncertain:
      'No sabemos si se desvinculó: no llegó la respuesta. Se vuelve a comprobar; si sigue aquí, puedes repetirlo sin riesgo.',
    awayFailed: 'No se ha cambiado el agente de la tarea',
    awayUncertain: 'El agente de la tarea requiere reconciliación',
    awayCheck: 'No llegó la respuesta. Abre la tarea para comprobar cómo ha quedado.',
    failedTitle: 'No se ha podido actualizar el estado de los agentes',
    failedStale: (loadedAt: number) => `Ves lo que se sabía a las ${time.format(loadedAt)}.`,
    failedEmpty:
      'Las tarjetas no muestran qué agente trabaja en cada una. No significa que no haya ninguno.',
  },

  run: {
    title: 'Ejecuciones',
    label: 'Ejecución',
    state: (state: RunState) => RUN_STATES[state],
    none: 'Todavía no se ha pedido ninguna desde Crewboard.',
    listFailed: 'No se ha podido comprobar si hay alguna ejecución.',
    detailFailed: 'No se ha podido cargar el detalle.',
    old: 'El equipo está sin conexión. No significa que el agente se haya detenido.',
    pageOld: 'Esta página no ha podido actualizarse.',
    reason: (reason: NonNullable<RunCommand['reason']>) => RUN_REASONS[reason],
    queued: (iso: string) =>
      `Si el equipo no la empieza antes de las ${time.format(new Date(iso))}, caduca.`,
    starting: 'El equipo la está arrancando. En un par de minutos se sabrá el resultado.',
    unknown:
      'No sabemos si el agente llegó a arrancar o cómo acabó: puede estar en marcha. No se repite sola, y no se puede pedir otra hasta que una persona lo aclare o su agente aparezca en la lista del equipo.',
    unidentified:
      'El agente arrancó, pero todavía no se sabe cuál es. Suele aparecer solo en menos de un minuto. Si no aparece, hay que indicarlo, o cerrar la ejecución si ya acabó.',
    finding:
      'El agente arrancó y se espera a que aparezca en la lista del equipo, normalmente en menos de un minuto. Si no aparece, requerirá reconciliación: habrá que indicar cuál es o cerrar la ejecución.',
    requestedBy: 'Pedida por',
    requested: (name: string, iso: string, now: number) => `${name}, ${ago(iso, now)}`,
    attempt: 'Intento',
    past: (count: number) => `Anteriores (${count})`,
    pastItem: (attempt: number, state: RunState, host: string, iso: string, now: number) =>
      `Intento ${attempt}: ${RUN_STATES[state].toLowerCase()}. En ${host}, ${ago(iso, now)}.`,
    viewer: 'Tu rol es de solo lectura: no permite pedir ni cerrar ejecuciones.',
    archived: 'El proyecto está archivado y no admite ejecuciones nuevas.',

    launch: 'Pedir una ejecución',
    noHosts: 'No hay ningún equipo emparejado donde iniciar un agente.',
    noneAble: 'Ahora no puedes iniciar un agente en ningún equipo:',
    obstacle: (label: string, reason: LaunchObstacle) => `${label}: ${LAUNCH_OBSTACLES[reason]}`,
    tool: 'Herramienta',
    simulatedTool: 'Es una herramienta simulada: no se iniciará ningún agente real.',
    review: 'Revisar la petición',
    confirmTitle: '¿Iniciar este agente?',
    confirmBody: (label: string, owner: string | undefined) =>
      `Trabajará en «${label}»${owner ? `, el ordenador de ${owner}` : ''}, con estas instrucciones:`,
    savedOnly: 'Es el texto guardado de la tarea: no incluye cambios sin guardar.',
    taskChanged:
      'La tarea cambió mientras tanto y no se ha pedido nada. Este es el texto de ahora: revísalo y confirma otra vez.',
    back: 'Volver',
    confirm: 'Iniciar agente',
    confirming: 'Pidiendo…',
    requestedDone: 'Ejecución pedida.',
    launchForbidden: 'No tienes permiso para iniciar agentes en ese equipo.',
    launchUncertain:
      'No sabemos si se pidió: no llegó la respuesta. Repetirlo desde aquí es seguro: no se inicia dos veces.',

    attach: 'Indicar su agente',
    attachBody: 'Elige el agente que pertenece a esta ejecución. Quedará vinculado a la tarea.',
    attachSubmit: 'Es este',
    attaching: 'Guardando…',
    attached: 'Agente indicado.',
    attachOwner: (owner: string | undefined) =>
      `Cuál es su agente solo puede decirlo ${owner ?? 'quien es dueño del equipo'}.`,
    attachRevoked: 'El equipo se ha revocado: ya no se puede indicar cuál es su agente.',
    attachTaken:
      'La tarea o ese agente ya tienen otro vínculo. Desvincúlalo antes si no es correcto.',
    changed: 'La ejecución cambió mientras tanto. Se ha vuelto a cargar: comprueba cómo está.',
    attachUncertain: 'No sabemos si se guardó: no llegó la respuesta. Repetirlo es seguro.',

    orders: 'Mensajes y peticiones',
    order: ({ kind, state, reason, requestedBy, createdAt }: RunCommand, now: number) =>
      kind === 'launch_agent'
        ? ''
        : `${kind === 'send_message' ? 'Mensaje' : 'Petición de detenerlo'} de ${requestedBy.displayName}, ${ago(createdAt, now)}: ${ORDER_STATES[kind][state]}.${reason ? ` ${RUN_REASONS[reason]}` : ''}`,
    cannotOrder: (kinds: readonly OrderKind[], reason: OrderObstacle) =>
      `No puedes ${kinds.map((kind) => (kind === 'send_message' ? 'enviarle mensajes' : 'detenerlo')).join(' ni ')} desde aquí: ${ORDER_OBSTACLES[reason]}.`,
    simulatedOrder: 'El agente es simulado: no lo recibe nadie.',
    orderForbidden: 'No tienes permiso para pedir esto en ese equipo.',
    orderLimit: 'Ese equipo ya tiene demasiadas peticiones pendientes. Espera a que avance.',
    message: 'Enviar un mensaje',
    messageLabel: 'Mensaje para el agente',
    messageHint: (label: string) =>
      `Lo recibe tal cual. Crewboard no muestra la respuesta: se lee en «${label}».`,
    messageInvalid: `Escribe un mensaje de hasta ${LIMITS.message} caracteres.`,
    messageSubmit: 'Enviar',
    messageSending: 'Enviando…',
    messageDone: 'Mensaje pedido. Aún no está entregado.',
    messageUncertain:
      'No sabemos si se pidió: no llegó la respuesta. Repetirlo desde aquí, sin cambiar el texto, es seguro: no se envía dos veces.',
    stop: 'Detener el agente',
    stopTitle: '¿Detener este agente?',
    stopBody: (label: string) =>
      `Se pide a «${label}» que lo detenga, y puede quedar trabajo a medias. La ejecución sigue abierta: ciérrala cuando veas que se ha detenido.`,
    stopping: 'Pidiendo…',
    stopDone: 'Petición enviada. Aún no significa que se haya detenido.',

    close: 'Cerrar la ejecución',
    withdraw: 'Anular la petición',
    withdrawTitle: '¿Anular esta petición?',
    withdrawBody:
      'El agente no se iniciará. Si el equipo ya había empezado, no se anula y te lo diremos.',
    closeTitle: '¿Cómo acabó?',
    closeBody:
      'Cerrarla solo lo anota aquí: el agente no se detiene. Si sigue en marcha, hay que pararlo en su equipo.',
    outcome: (outcome: CloseRunRequest['outcome']) => OUTCOMES[outcome],
    closing: 'Guardando…',
    closed: 'Ejecución cerrada.',
    closeOthers:
      'Puede cerrarla quien la pidió, quien es dueño del equipo o alguien con rol de administración.',
    closeForbidden: 'No puedes cerrar esta ejecución.',
    closeUncertain: 'No sabemos si se cerró: no llegó la respuesta. Repetirlo es seguro.',

    awayFailed: 'No se ha cambiado la ejecución de la tarea',
    awayUncertain: 'La ejecución de la tarea requiere reconciliación',
    failedTitle: 'No se ha podido actualizar el estado de las ejecuciones',
    failedEmpty: 'Las tarjetas no muestran las que hay sin cerrar. No significa que no haya.',
  },

  review: {
    title: 'Revisión y Git',
    last: (decision: ReviewDecision, name: string) => `${DECISIONS[decision]} ${name}.`,
    at: (iso: string) => dateTime.format(new Date(iso)),
    noDecision: 'Nadie la ha revisado todavía.',
    decideBody:
      'Aceptar la da por hecha; pedir cambios la devuelve a en curso. Lo decide una persona: un pull request integrado no la acepta.',
    accept: 'Aceptar',
    requestChanges: 'Pedir cambios',
    deciding: 'Guardando…',
    decided: (decision: ReviewDecision) =>
      decision === 'accepted' ? 'Tarea aceptada.' : 'Cambios pedidos.',
    taskChanged:
      'La tarea cambió desde que la abriste y no se ha guardado tu decisión. Comprueba cómo está y decide otra vez.',
    boardChanged: 'El tablero cambió a la vez y no se ha guardado tu decisión. Repítela.',
    notInReview: 'La tarea ya no está en revisión: no se ha guardado tu decisión.',
    decideUncertain:
      'No sabemos si tu decisión se guardó: no llegó la respuesta. Se vuelve a comprobar: mira la última decisión antes de repetir.',
    none: 'Sin ramas, commits ni pull requests.',
    kind: (kind: TaskReferenceKind) => REFERENCE_KINDS[kind],
    newTab: '(se abre en otra pestaña)',
    reported: (state: PullRequestState, iso: string, now: number) =>
      `${PULL_REQUESTS[state]} según GitHub, ${ago(iso, now)} (${dateTime.format(new Date(iso))}).`,
    notReported: 'Estado desconocido: GitHub no ha informado de él.',
    remove: 'Quitar',
    removeOf: (value: string) => `Quitar ${value}`,
    removing: 'Quitando…',
    removed: 'Referencia quitada.',
    removeUncertain:
      'No sabemos si se quitó: no llegó la respuesta. Se vuelve a comprobar; si sigue aquí, puedes repetirlo.',
    limit: `La tarea ha llegado al máximo de ${LIMITS.referencesPerTask} referencias.`,
    add: 'Añadir una referencia',
    kindLabel: 'Tipo',
    value: (kind: TaskReferenceKind) => REFERENCE_FIELDS[kind][0],
    hint: (kind: TaskReferenceKind) => REFERENCE_FIELDS[kind][1],
    invalid: (kind: TaskReferenceKind) => REFERENCE_FIELDS[kind][2],
    kept: (value: string) => `Se guardará ${value}, y nada más del enlace.`,
    notInProject: (remote: string) =>
      `${remote} no está entre los repositorios de este proyecto. Los añade alguien con rol de administración.`,
    repositoryGone: 'Ese repositorio ya no está en el proyecto, o la tarea ya no existe.',
    addSubmit: 'Añadir',
    adding: 'Añadiendo…',
    added: 'Referencia añadida. Nadie ha comprobado que exista.',
    addUncertain: 'No sabemos si se añadió: no llegó la respuesta. Repetirlo es seguro.',
    noRepositories:
      'Este proyecto no tiene repositorios, y las referencias solo pueden apuntar a los suyos.',
    toSettings: 'Añadir uno en los ajustes',
    askAdmin: 'Los añade alguien con rol de administración.',
    awayFailed: 'No se ha cambiado la revisión de la tarea',
    awayUncertain: 'La revisión de la tarea requiere reconciliación',
  },

  repositories: {
    title: 'Repositorios',
    body: 'Las ramas, commits y pull requests de las tareas solo pueden ser de estos repositorios. Crewboard no entra en ellos ni comprueba que existan.',
    empty: 'Todavía no hay ninguno.',
    name: 'Repositorio',
    hint: 'Como github.com/organización/repositorio.',
    invalid: 'Escribe servidor/organización/repositorio, sin nada más.',
    refused:
      'El servidor no lo admite. Solo acepta repositorios del servidor de Git de esta instancia, normalmente github.com.',
    limit: `El proyecto ha llegado al máximo de ${LIMITS.repositoriesPerProject} repositorios.`,
    add: 'Añadir repositorio',
    adding: 'Añadiendo…',
    added: (remote: string) => `${remote} añadido.`,
    remove: 'Borrar',
    removeOf: (remote: string) => `Borrar ${remote}`,
    removed: (remote: string) => `${remote} borrado.`,
    uncertain:
      'No sabemos si el cambio se hizo: no llegó la respuesta. Hemos vuelto a cargar la lista: compruébala antes de repetir.',
    show: 'Ver webhook',
    showOf: (remote: string) => `Ver el webhook de ${remote}`,
    showUncertain: 'No llegó la respuesta. Puedes repetirlo.',
    hide: 'Ocultar webhook',
    hideOf: (remote: string) => `Ocultar el webhook de ${remote}`,
    webhook: 'Webhook de GitHub',
    webhookBody:
      'Opcional: GitHub avisa del estado de los pull requests. En el repositorio, en Settings, Webhooks, crea uno con estos datos:',
    url: 'Payload URL',
    secret: 'Secret',
    choices: [
      'Content type: application/json.',
      'SSL verification: activada.',
      'Eventos: «Let me select individual events» y solo «Pull requests».',
    ],
    secretBody:
      'No compartas el secreto: quien lo tenga puede falsear el estado de los pull requests de este repositorio. GitHub debe poder llegar a esa dirección desde Internet.',
    webhookOff:
      'Esta instancia no tiene activado el webhook, así que el estado de los pull requests es desconocido. Lo activa quien la administra, con la variable GITHUB_WEBHOOK_KEY. Todo lo demás funciona igual.',
    copy: 'Copiar',
    copyOf: (label: string) => `Copiar ${label}`,
    copied: 'Copiado',
    copyFailed: 'No se ha podido copiar. Selecciónalo y cópialo.',
  },

  menu: {
    edit: 'Abrir y editar',
    view: 'Abrir',
    order: 'Orden en la columna',
    first: 'Llevar al principio',
    up: 'Subir una posición',
    down: 'Bajar una posición',
    last: 'Llevar al final',
    moveTo: 'Mover a otra columna',
    unreachable: (from: string) => `No se puede pasar directamente desde «${from}» a:`,
  },

  drag: {
    instructions:
      'Pulsa Espacio o Intro para coger la tarjeta. Muévela con las flechas: arriba y abajo cambian el orden, izquierda y derecha cambian de columna. Pulsa Espacio o Intro para soltarla, o Escape para cancelar.',
    hint: 'Flechas para mover, Intro para soltar, Escape para cancelar',
    picked: (title: string, column: string, position: number, total: number) =>
      `Has cogido «${title}». Está en ${column}, posición ${position} de ${total}.`,
    over: (column: string, position: number, total: number) =>
      `${column}, posición ${position} de ${total}.`,
    dropped: (title: string, column: string, position: number, total: number) =>
      `«${title}» queda en ${column}, posición ${position} de ${total}.`,
    cancelled: (title: string) => `Movimiento cancelado. «${title}» vuelve a su sitio.`,
    unchanged: (title: string) => `«${title}» sigue en su sitio.`,
  },

  change: {
    moveFailed: (title: string) => `No se ha movido «${title}»`,
    reloaded:
      'Hemos vuelto a cargar el tablero. Comprueba cómo ha quedado y repite el cambio si hace falta.',
    reloading: 'Hay que cargar de nuevo el tablero para saber cómo ha quedado.',
    changedWhileMoving:
      'Alguien la cambió mientras la movías. Comprueba cómo ha quedado y repite el movimiento si hace falta.',
    elsewhere: (project: string) =>
      `Fue en el proyecto «${project}». Ábrelo para comprobar cómo ha quedado.`,
    uncertainTitle: (title: string) => `«${title}» requiere reconciliación`,
    created: (title: string) => `Tarea creada: «${title}».`,
    hidden: (title: string) => `«${title}» se ha creado, pero los filtros la ocultan.`,
    saved: (title: string) => `Cambios guardados en «${title}».`,
  },

  header: {
    label: 'Secciones',
    board: 'Tablero',
    hosts: 'Equipos conectados',
    members: 'Miembros',
    account: 'Cuenta',
    organization: 'Organización',
    project: 'Proyecto',
    user: (name: string | undefined) => (name ? `Menú de ${name}` : 'Tu menú'),
  },

  auth: {
    signInTitle: 'Entrar en Crewboard',
    signIn: 'Entrar',
    signingIn: 'Entrando…',
    signedInElsewhere: 'Ya has entrado. Cierra esta pestaña y vuelve a la anterior.',
    email: 'Correo',
    emailInvalid: 'Escribe un correo válido.',
    password: 'Contraseña',
    passwordEmpty: 'Escribe tu contraseña.',
    newPassword: 'Contraseña nueva',
    newPasswordHint: `De ${LIMITS.passwordMin} a ${LIMITS.passwordMax} caracteres.`,
    newPasswordInvalid: `La contraseña debe tener de ${LIMITS.passwordMin} a ${LIMITS.passwordMax} caracteres.`,
    showPassword: 'Mostrar la contraseña',
    name: 'Tu nombre',
    nameHint: 'Así te verá el resto del equipo.',
    nameInvalid: `Escribe un nombre de hasta ${LIMITS.displayName} caracteres, en una sola línea.`,
    signInUncertain: 'No llegó la respuesta del servidor. Puedes volver a intentarlo.',
    noAccount:
      '¿No tienes cuenta? Pide un enlace de invitación a alguien que administre tu equipo. ¿Has olvidado la contraseña? Quien administra esta instancia puede darte un enlace para cambiarla.',
  },

  invite: {
    title: 'Invitación',
    joinTitle: (organization: string) => `Únete a ${organization}`,
    detail: (email: string, role: MemberRole, expiresAt: string) =>
      `La invitación es para ${email}, con el rol «${ROLES[role]}». Caduca el ${dateTime.format(new Date(expiresAt))}.`,
    noTokenTitle: 'Falta el enlace de invitación',
    noTokenBody:
      'Abre otra vez el enlace completo que te enviaron. Por seguridad no se guarda al recargar la página.',
    invalidTitle: 'Esta invitación no sirve',
    invalidBody: 'Se ha usado, ha caducado o se ha anulado. Pide otra a quien te invitó.',
    register: 'Crear cuenta y unirme',
    signIn: 'Entrar y unirme',
    join: 'Unirme',
    joining: 'Uniéndote…',
    haveAccount: 'Ya tengo cuenta',
    needAccount: 'Todavía no tengo cuenta',
    signedInAs: (email: string) => `Has entrado como ${email}.`,
    otherAccount: (mine: string, invited: string) =>
      `Has entrado como ${mine}, pero la invitación es para ${invited}. Sal y vuelve a entrar con esa cuenta.`,
    emailTaken:
      'Ya hay una cuenta con este correo. Elige «Ya tengo cuenta». Si no la creaste tú, avisa a quien administra la instancia.',
    alreadyMember: 'Ya perteneces a esta organización.',
    limit:
      'No cabe nadie más: la organización ha llegado a su máximo de personas, o tú al de organizaciones.',
    uncertain:
      'No llegó la respuesta y no sabemos si se completó. Vuelve a intentarlo; si la cuenta ya existe, elige «Ya tengo cuenta».',
  },

  reset: {
    title: 'Elige una contraseña nueva',
    body: 'Al cambiarla se cierran todas tus sesiones.',
    noTokenTitle: 'Falta el enlace para cambiar la contraseña',
    noTokenBody:
      'Abre otra vez el enlace completo que te dieron. Por seguridad no se guarda al recargar la página.',
    submit: 'Cambiar la contraseña',
    submitting: 'Cambiando…',
    doneTitle: 'Contraseña cambiada',
    doneBody: 'Se han cerrado todas tus sesiones. Entra con la contraseña nueva.',
    uncertain:
      'No sabemos si la contraseña llegó a cambiar. Prueba a entrar con la nueva y, si funciona, usa «Cerrar todas las sesiones» en tu cuenta.',
    invalid:
      'El enlace ya no sirve: se ha usado o ha caducado. Pide otro a quien administra la instancia.',
  },

  account: {
    title: 'Tu cuenta',
    passwordTitle: 'Cambiar la contraseña',
    passwordBody: 'Se cerrarán tus demás sesiones. Esta seguirá abierta.',
    current: 'Contraseña actual',
    currentWrong: 'La contraseña actual no es correcta.',
    submit: 'Cambiar la contraseña',
    submitting: 'Cambiando…',
    done: 'Contraseña cambiada. Se han cerrado tus demás sesiones.',
    uncertain:
      'No sabemos si la contraseña llegó a cambiar, y puede quedar alguna sesión abierta. Vuelve a entrar con la nueva (o con la anterior, si no funciona) y usa «Cerrar todas las sesiones».',
    sessionsTitle: 'Sesiones',
    sessionsBody:
      'Si has entrado en un equipo que ya no usas, cierra todas las sesiones. También se cierra esta.',
    signOut: 'Salir',
    signOutUncertain: 'No sabemos si la sesión se cerró: no llegó la respuesta. Repítelo.',
    revoke: 'Cerrar todas las sesiones',
    revokeConfirm: '¿Cerrar todas las sesiones, también esta?',
  },

  organizations: {
    title: 'Tus organizaciones',
  },

  members: {
    title: 'Miembros',
    you: 'tú',
    joined: (iso: string) => `Desde el ${day.format(new Date(iso))}`,
    manage: 'Gestionar',
    manageOf: (name: string) => `Gestionar a ${name}`,
    leave: 'Salir',
    leaveOf: 'Salir de la organización',
    adminsOnly: 'Invitar y cambiar roles corresponde a las personas con rol de administración.',
    ownersOnly: 'Solo una persona propietaria puede cambiarla.',
    role: 'Rol',
    ownRole: 'Puedes bajar tu propio rol, pero no recuperarlo sin ayuda.',
    viewerWarning:
      'Al pasar a solo lectura se desconectan sus equipos de esta organización y se anulan sus invitaciones y comandos pendientes. Conserva sus tareas.',
    saveRole: 'Guardar el rol',
    saving: 'Guardando…',
    roleConflict: 'Su rol cambió mientras tanto. Comprueba el actual y repite el cambio.',
    removeTitle: 'Quitar de la organización',
    removeBody:
      'Pierde el acceso, se desconectan sus equipos y se anulan sus invitaciones y comandos pendientes.',
    leaveBody:
      'Pierdes el acceso, se desconectan tus equipos y se anulan tus invitaciones y comandos pendientes. Tus tareas quedan sin responsable. Para volver necesitarás otra invitación.',
    reassign: 'Pasar sus tareas a',
    unassigned: 'Nadie: quedan sin responsable',
    remove: 'Quitar a esta persona',
    removing: 'Quitando…',
    confirmLeave: 'Salir de la organización',
    leaving: 'Saliendo…',
    changeUncertain:
      'No sabemos si el cambio se hizo: no llegó la respuesta. Hemos vuelto a cargar la lista: compruébala antes de repetir.',
  },

  invitations: {
    title: 'Invitaciones pendientes',
    empty: 'No hay invitaciones pendientes.',
    invite: 'Invitar',
    inviting: 'Creando el enlace…',
    inviteTitle: 'Invitar a una persona',
    inviteBody:
      'Se crea un enlace de un solo uso que caduca a las 72 horas. Crewboard no envía correos: hazle llegar el enlace tú.',
    linkTitle: (email: string) => `Enlace para ${email}`,
    linkBody: 'Cópialo ahora: no se volverá a mostrar. Quien lo tenga puede usarlo con ese correo.',
    link: 'Enlace de invitación',
    copy: 'Copiar enlace',
    copied: 'Copiado',
    copyFailed: 'No se ha podido copiar. Selecciona el enlace y cópialo.',
    limit: `Hay demasiadas invitaciones pendientes o personas. El máximo es ${LIMITS.pendingInvitationsPerOrganization} invitaciones y ${LIMITS.membersPerOrganization} personas.`,
    uncertain:
      'No llegó la respuesta. Si la invitación se creó, su enlace se ha perdido: vuelve a invitar al mismo correo y el enlace nuevo anulará el anterior.',
    detail: (role: MemberRole, iso: string, expired: boolean) =>
      `${ROLES[role]}. ${expired ? 'Caducó' : 'Caduca'} el ${dateTime.format(new Date(iso))}.`,
    revoke: 'Anular',
    revokeOf: (email: string) => `Anular la invitación de ${email}`,
  },

  hosts: {
    title: 'Equipos conectados',
    body: 'Ordenadores emparejados con esta organización. Su conector avisa de que sigue en marcha cada pocos segundos.',
    empty: 'Todavía no hay ningún equipo emparejado.',
    emptyPair: 'Genera un código y sigue los pasos en el ordenador donde trabajan tus agentes.',
    viewer: 'Tu rol es de solo lectura: no permite emparejar ni revocar equipos.',
    ownOnly:
      'Puedes revocar tus equipos. Los de otras personas, solo quien tenga rol de administración.',
    passwords:
      'Cambiar o restablecer una contraseña no desconecta los equipos de esa persona. Si has perdido uno, revócalo aquí.',
    online: 'En línea',
    offline: 'Sin conexión',
    lastSeen: (iso: string, now: number, online: boolean) =>
      // An offline host has been silent for a while, although less than a minute.
      `Última señal: ${online ? ago(iso, now) : notNowAgo(iso, now)}`,
    seen: (iso: string, now: number, online: boolean) =>
      `Visto ${online ? ago(iso, now) : notNowAgo(iso, now)}`,
    panelFailed: 'No se ha podido actualizar la lista de equipos.',
    noAgentsHere: 'Ningún agente suyo en las tareas de este tablero.',
    agentsUnknown: 'No se sabe si hay agentes suyos en este tablero.',
    neverSeen: 'Aún no ha enviado ninguna señal',
    offlineHint: 'No significa que sus agentes se hayan detenido. Esto es lo último que se supo:',
    detail: ({ os, connectorVersion, pairedAt }: Host) =>
      `${HOST_SYSTEMS[os]}, conector ${connectorVersion}. Emparejado el ${day.format(new Date(pairedAt))}.`,
    owner: (name: string) => `De ${name}.`,
    mode: (mode: HostMode) => HOST_MODES[mode],
    noAdapters: 'No ha informado de ninguna herramienta de agentes.',
    adapter: ({ adapterType, availability }: AdapterStatus) => {
      const name = `${adapterType}${availability.version ? ` ${availability.version}` : ''}`;
      if (!availability.available) return `${name}: ${UNAVAILABLE[availability.reason]}.`;
      const { capabilities, versionTested } = availability;
      const can = (Object.keys(CAPABILITIES) as (keyof typeof CAPABILITIES)[])
        .filter((key) => capabilities[key])
        .map((key) => CAPABILITIES[key]);
      return `${name}: ${can.length > 0 ? `permite ${can.join(', ')}` : 'disponible, sin acciones permitidas'}${versionTested ? '' : ' (versión no probada)'}.`;
    },
    noControl: 'Ningún repositorio admite acciones desde Crewboard.',
    control: ({ repositoryRef, allowed, agentTypes }: HostRepositoryControl) =>
      `${repositoryRef}: permite ${actions(allowed)}.${agentTypes.length > 0 ? ` Agentes: ${agentTypes.join(', ')}.` : ''}`,
    allowedToMe: (kinds: readonly CommandKind[]) =>
      kinds.length > 0 ? `Tú puedes ${actions(kinds)}.` : 'Tú no puedes pedir nada en él.',
    pairTitle: 'Emparejar un equipo',
    pairBody:
      'Se genera un código de un solo uso. Generar otro anula el anterior que tengas en esta organización.',
    generate: 'Generar código',
    generating: 'Generando…',
    generateAgain: 'Generar otro código',
    code: 'Código de emparejamiento',
    codeBody:
      'No se volverá a mostrar. No lo compartas: quien lo use añade su ordenador a tu nombre.',
    expires: (iso: string, now: number) =>
      Date.parse(iso) <= now
        ? `Caducó a las ${time.format(new Date(iso))}: genera otro.`
        : `Caduca a las ${time.format(new Date(iso))}.`,
    stepsTitle: 'En el ordenador que quieres emparejar, desde la carpeta de Crewboard:',
    stepBuild: 'Compila el conector (hace falta haber ejecutado antes «pnpm install»):',
    stepPair: 'Empareja. Te pedirá el código:',
    stepStart: 'Conéctalo. Funciona mientras la terminal siga abierta:',
    stepsEnd: 'El equipo aparece en la lista al emparejarlo, y en línea al conectarlo.',
    generateUncertain:
      'No llegó la respuesta. Si el código se creó, se ha perdido: genera otro, que anula el anterior.',
    revoke: 'Revocar',
    revokeOf: (label: string) => `Revocar «${label}»`,
    revoking: 'Revocando…',
    revokeConfirm: (label: string) => `¿Revocar «${label}»?`,
    revokeBody:
      'Deja de conectarse con esta organización y se anulan sus comandos pendientes. No detiene los agentes: los que estén en marcha en ese equipo siguen trabajando. Para volver a conectarlo hay que emparejarlo de nuevo.',
    revokeUncertain:
      'No sabemos si se revocó: no llegó la respuesta. Hemos vuelto a cargar la lista: si sigue aquí, puedes repetirlo sin riesgo.',
  },

  grants: {
    title: 'Permisos de otras personas',
    policy:
      'Qué permite cada repositorio solo se decide en ese equipo, con las órdenes «crewboard control» y «crewboard start --control». Aquí se ve, pero no se cambia. Un permiso nunca va más allá de lo que el equipo permita.',
    owner: (name: string | undefined) => `Los permisos los da solo ${name ?? 'quien es su dueño'}.`,
    empty: 'Nadie más tiene permisos en este equipo.',
    item: (repositoryRef: string, kinds: readonly CommandKind[]) =>
      `${repositoryRef}: ${actions(kinds)}`,
    give: 'Dar permisos',
    giveOf: (label: string) => `Dar permisos en «${label}»`,
    noRepositories:
      'Para dar permisos, el equipo tiene que haber informado de algún repositorio que admita acciones.',
    change: 'Cambiar',
    changeOf: (name: string) => `Cambiar los permisos de ${name}`,
    remove: 'Quitar',
    removeOf: (name: string) => `Quitar los permisos de ${name}`,
    removeConfirm: (name: string) => `¿Quitar todos los permisos de ${name} en este equipo?`,
    removeBody:
      'Se anulan sus peticiones que no hayan empezado. Los agentes que ya estén en marcha no se detienen.',
    removing: 'Quitando…',
    person: 'Persona',
    choosePerson: 'Elige a una persona',
    personMissing: 'Elige a quién le das permisos.',
    nobody: 'No hay nadie más en la organización a quien dar permisos.',
    kind: (kind: CommandKind) => {
      const name = ACTIONS[kind];
      return `${name[0]!.toUpperCase()}${name.slice(1)}`;
    },
    notAllowedNow: 'el equipo no lo permite ahora',
    nothingChosen: 'Elige al menos una acción.',
    warningTitle: 'Podrá ejecutar agentes en tu ordenador',
    warning:
      'Esa persona decide qué instrucciones reciben. Dale permiso solo si confías en ella. Puedes quitárselo cuando quieras, pero eso no detiene lo que ya esté en marcha.',
    save: 'Guardar permisos',
    saving: 'Guardando…',
    limit: `El equipo ha llegado al máximo de ${LIMITS.grantsPerHost} permisos.`,
    forbidden: 'Solo quien es dueño del equipo puede dar permisos.',
    uncertain:
      'No sabemos si el cambio se guardó: no llegó la respuesta. Se ha vuelto a cargar la lista; repetirlo es seguro.',
  },

  settings: {
    title: 'Ajustes del proyecto',
    board: 'Volver al tablero',
    details: 'Datos',
    save: 'Guardar cambios',
    saving: 'Guardando…',
    saved: 'Cambios guardados.',
    changedTitle: 'Alguien cambió estos datos mientras los editabas',
    changedBody: (name: string, description: string) =>
      `Ahora son: «${name}»${description ? `, con la descripción «${description}»` : ', sin descripción'}.`,
    keep: 'Guardar mis cambios encima',
    take: 'Descartar los míos',
    conflict: 'El proyecto cambió mientras tanto. Lo hemos vuelto a cargar: compruébalo y repite.',
    uncertain:
      'No sabemos si el cambio se hizo: no llegó la respuesta. Hemos vuelto a cargar el proyecto: compruébalo antes de repetir.',
    columns: 'Columnas',
    columnsBody:
      'Cada columna corresponde a un estado, que no se puede cambiar. Cada estado necesita al menos una columna.',
    columnName: 'Nombre de la columna',
    columnNameInvalid: `Escribe un nombre de hasta ${LIMITS.columnName} caracteres, en una sola línea.`,
    kind: 'Estado',
    addColumn: 'Añadir columna',
    adding: 'Añadiendo…',
    addHint: 'Se añade al final. Después puedes subirla.',
    columnLimit: `El proyecto ha llegado al máximo de ${LIMITS.columnsPerProject} columnas.`,
    rename: 'Renombrar',
    renameOf: (name: string) => `Renombrar «${name}»`,
    cancel: 'Cancelar',
    up: 'Subir',
    upOf: (name: string) => `Subir «${name}»`,
    down: 'Bajar',
    downOf: (name: string) => `Bajar «${name}»`,
    remove: 'Borrar',
    removeOf: (name: string) => `Borrar «${name}»`,
    removeConfirm: (name: string) => `¿Borrar la columna «${name}»?`,
    hasTasks: 'Tiene tareas: muévelas para poder borrarla.',
    lastOfKind: 'Es la única de su estado: no se puede borrar.',
    archiveTitle: 'Archivar',
    archiveBody: 'El tablero queda en solo lectura. Se puede volver a activar.',
    archive: 'Archivar proyecto',
    archivedBody: 'El proyecto está archivado y no admite cambios.',
    unarchive: 'Volver a activar',
  },

  form: {
    limit: `El tablero o la organización ha llegado a su máximo de tareas.`,
    createTitle: 'Nueva tarea',
    editTitle: 'Editar tarea',
    viewTitle: 'Tarea',
    close: 'Cerrar',
    title: 'Título',
    description: 'Descripción',
    descriptionHint: 'Qué hay que hacer y cómo sabremos que está terminado.',
    priority: 'Prioridad',
    assignee: 'Responsable',
    column: 'Columna',
    membersFailed: 'No se ha podido cargar la lista de personas.',
    formerMember: 'Persona que ya no está en el equipo',
    updated: (iso: string) => `Última actualización: ${dateTime.format(new Date(iso))}`,
    create: 'Crear tarea',
    creating: 'Creando…',
    save: 'Guardar cambios',
    saving: 'Guardando…',
    cancel: 'Cancelar',
    titleEmpty: 'Escribe un título.',
    titleTooLong: (max: number) => `El título admite ${max} caracteres como máximo.`,
    titleInvalid: 'El título contiene caracteres que no se admiten.',
    descriptionInvalid: (max: number) => `La descripción admite ${max} caracteres como máximo.`,
    discardTitle: 'Hay cambios sin guardar',
    discard: 'Descartar',
    keepEditing: 'Seguir editando',
    loadFailed: 'No se ha podido cargar la tarea.',
    conflictTitle: 'Alguien cambió esta tarea mientras la editabas',
    conflictBody: 'Ahora mismo está así:',
    conflictSame: 'Cambió de columna o de posición, no de contenido.',
    conflictKeep: 'Guardar mis cambios encima',
    conflictTake: 'Descartar los míos',
    createUncertain:
      'No sabemos si la tarea se creó: no llegó la respuesta. Antes de repetirlo hay que cargar de nuevo el tablero.',
    createUncertainMissing:
      'El tablero ya está al día y no aparece ninguna tarea con este título. Puedes volver a crearla.',
    createUncertainFound:
      'El tablero ya está al día y hay una tarea con este título: seguramente se creó. Compruébalo antes de repetir.',
    createAgain: 'Crear de todas formas',
    signedOut:
      'Tu sesión ha terminado y no se ha guardado. Vuelve a entrar en otra pestaña y repítelo aquí: lo que has escrito sigue en su sitio.',
    saveUncertain:
      'No sabemos si los cambios se guardaron: no llegó la respuesta. Guardar otra vez es seguro: si ya se aplicaron, te avisaremos.',
  },
} as const;
