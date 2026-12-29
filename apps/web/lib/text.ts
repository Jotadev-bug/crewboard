import type { ErrorCode, TaskPriority, TaskState } from '@crewboard/protocol';
import type { Scenario } from './api/memory/memory-api';

// Every text of the interface. Names of projects, columns and people come from the API.

const TASK_STATES: Record<TaskState, string> = {
  Todo: 'Por hacer',
  Ready: 'Lista',
  InProgress: 'En curso',
  NeedsInput: 'Necesita respuesta',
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

/** Only the codes that the routes of the board can return. */
const ERRORS: Partial<Record<ErrorCode, string>> = {
  forbidden: 'Tu rol no permite hacer este cambio.',
  not_found: 'Ya no existe o has perdido el acceso.',
  version_conflict: 'Alguien la cambió antes que tú.',
  stale_neighbors: 'Las tarjetas de alrededor cambiaron de sitio.',
  resource_archived: 'Está archivada y no admite cambios.',
  limit_reached: 'El tablero ha llegado al máximo de tareas y no admite más.',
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

const tasks = (count: number) => (count === 1 ? '1 tarea' : `${count} tareas`);

export const text = {
  site: {
    name: 'Crewboard',
    notConnectedTitle: 'Esta instalación todavía no tiene API',
    notConnectedBody:
      'La página está lista, pero el servidor de Crewboard aún no está conectado. No hay datos que mostrar.',
    homeBody: 'El tablero de tu equipo, con las personas y los agentes que trabajan en él.',
    openDemo: 'Abrir el tablero con datos simulados',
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

  error: {
    byCode: (code: string) => ERRORS[code as ErrorCode] ?? 'Ha ocurrido un error inesperado.',
    noResponse: 'El servidor no responde.',
    unexpected: 'Ha ocurrido un error inesperado.',
    reference: (requestId: string) => `Referencia: ${requestId}`,
    dismiss: 'Entendido',
    retry: 'Reintentar ahora',
  },

  load: {
    failedTitle: 'No se ha podido cargar el tablero',
    retrying: 'Se vuelve a intentar automáticamente.',
    signedOutTitle: 'Tu sesión ha terminado',
    signedOutBody: 'Vuelve a entrar para ver el tablero.',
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
    stale: (loadedAt: number) =>
      `Ves los datos de las ${time.format(loadedAt)} y pueden estar anticuados. Se vuelve a intentar automáticamente.`,
  },

  projects: {
    title: 'Proyectos',
    close: 'Cerrar la lista de proyectos',
    archived: 'Archivados',
    empty:
      'Esta organización aún no tiene proyectos. Los crea una persona con rol de administración.',
    failed: 'No se ha podido cargar la lista de proyectos.',
  },

  filters: {
    title: 'Filtrar tareas',
    toggle: (active: number) => (active === 0 ? 'Filtros' : `Filtros (${active})`),
    search: 'Buscar por título',
    assignee: 'Responsable',
    priority: 'Prioridad',
    state: 'Estado',
    anyAssignee: 'Cualquier responsable',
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

  form: {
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
