import type {
  AgentSession,
  BoardColumn,
  Host,
  HostGrant,
  Member,
  Organization,
  Project,
  Repository,
  RunDetail,
  Task,
  TaskReference,
  TaskReviewResponse,
} from '@crewboard/protocol';

// Invented people and work, only for development and tests.

/** Valid UUIDs that are easy to recognise: the first digit says what they name. */
const id = (kind: number, n: number) =>
  `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const DEMO_ORG_SLUG = 'faro-norte';
export const DEMO_PROJECT_ID = id(2, 1);

export interface DemoProject {
  project: Project;
  columns: BoardColumn[];
}

/** Its host and its task are looked up when it is read. */
export interface DemoSession extends Omit<AgentSession, 'host' | 'adapter' | 'task'> {
  hostId: string;
  taskId: string | null;
}

/** Its host is looked up when it is read. */
export interface DemoRun extends Omit<RunDetail, 'host' | 'adapter'> {
  hostId: string;
}

/** Its repository and its link are looked up when it is read. */
export type DemoReference = (TaskReference extends infer One
  ? One extends TaskReference
    ? Omit<One, 'canonicalRemote' | 'url'>
    : never
  : never) & { taskId: string };

export interface DemoRepository extends Repository {
  projectId: string;
}

/** Reserved for examples: a link of the demo leads nowhere. */
export const DEMO_GIT_HOST = 'github.example';

export interface DemoGrant extends HostGrant {
  hostId: string;
  userId: string;
}

export interface DemoData {
  organization: Organization;
  members: Member[];
  projects: DemoProject[];
  /** In board order. */
  tasks: Task[];
  hosts: Host[];
  sessions: DemoSession[];
  /** Newest first. */
  runs: DemoRun[];
  grants: DemoGrant[];
  repositories: DemoRepository[];
  /** Oldest first. */
  references: DemoReference[];
  /** By task. */
  decisions: Record<string, NonNullable<TaskReviewResponse['lastDecision']>>;
}

const PEOPLE = ['Irene Salvatierra', 'Mateo Quiroga', 'Nadia Benali', 'Tomás Arrieta'];

const COLUMNS: [string, BoardColumn['kind']][] = [
  ['Por hacer', 'Todo'],
  ['Lista para empezar', 'Ready'],
  ['En curso', 'InProgress'],
  ['Espera respuesta', 'NeedsInput'],
  ['Bloqueada', 'Blocked'],
  ['En revisión', 'InReview'],
  ['Hecha', 'Done'],
];

/** [column, title, priority, person or null, description] */
const TASKS: [number, string, Task['priority'], number | null, string?][] = [
  [0, 'Avisar cuando una lectura de marea llega con más de 10 minutos de retraso', 'high', null],
  [0, 'Exportar el parte diario en CSV', 'low', 1],
  [0, 'Unificar los nombres de las boyas entre el mapa y los informes', 'medium', 2],
  [
    1,
    'Rechazar coordenadas fuera del puerto',
    'medium',
    0,
    'Hoy se aceptan puntos en tierra.\n\nCriterios:\n- El formulario indica qué coordenada falla.\n- La API responde 400 con el campo.',
  ],
  [1, 'Documentar cómo restaurar una copia de seguridad', 'low', null],
  [2, 'Migrar las lecturas históricas a la tabla particionada', 'urgent', 2],
  [2, 'Mostrar el viento en nudos y en km/h', 'low', 3],
  [3, 'Elegir qué umbral de oleaje cierra la bocana', 'high', 0],
  [4, 'Leer el sensor nuevo del dique sur', 'medium', 3],
  [5, 'Reintentar el envío del parte si falla el correo', 'medium', 1],
  [5, 'Quitar la dependencia de la hora local del servidor', 'high', 2],
  [6, 'Paginar el histórico de alertas', 'medium', 0],
];

export function createDemoData(now = Date.now()): DemoData {
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const project = (n: number, name: string, description = '', archived = false): DemoProject => ({
    project: {
      id: id(2, n),
      name,
      description,
      version: 1,
      createdAt: ago(60 * 24 * 40),
      archivedAt: archived ? ago(60 * 24 * 5) : null,
    },
    columns: COLUMNS.map(([columnName, kind], index) => ({
      id: id(3, n * 100 + index),
      name: columnName,
      kind,
    })),
  });
  const members = PEOPLE.map((displayName, index) => ({
    userId: id(4, index + 1),
    displayName,
    email: null,
    role: index === 0 ? ('owner' as const) : ('member' as const),
    joinedAt: ago(60 * 24 * 39),
  }));
  const projects = [
    project(1, 'Partes de marea', 'Lecturas, avisos e informes de marea del puerto.'),
    project(2, 'Web pública del puerto'),
    project(3, 'Migración a sensores LoRa', '', true),
  ];
  const task = (
    n: number,
    projectId: string,
    columnId: string,
    title: string,
    rest: Partial<Task> = {},
  ): Task => ({
    id: id(5, n),
    projectId,
    columnId,
    title,
    description: '',
    priority: 'medium',
    assigneeUserId: null,
    version: 1,
    createdAt: ago(60 * 24 * 10),
    updatedAt: ago(n * 47),
    archivedAt: null,
    ...rest,
  });
  const hosts: Host[] = [
    {
      id: id(6, 1),
      label: 'portatil-irene',
      os: 'windows',
      ownerUserId: id(4, 1),
      status: 'online',
      lastSeenAt: ago(0),
      mode: 'control',
      control: [
        {
          repositoryRef: 'partes-marea',
          allowed: ['launch_agent', 'send_message', 'cancel_agent'],
          agentTypes: ['claude', 'codex'],
          allowedToMe: ['launch_agent', 'send_message', 'cancel_agent'],
        },
        {
          repositoryRef: 'avisos-oleaje',
          allowed: ['launch_agent'],
          agentTypes: ['codex'],
          allowedToMe: ['launch_agent'],
        },
      ],
      connectorVersion: '0.0.0',
      pairedAt: ago(60 * 24 * 6),
      adapters: [
        {
          adapterType: 'mock',
          simulated: true,
          availability: {
            available: true,
            version: '0.0.0',
            versionTested: true,
            capabilities: { listSessions: true, launch: true, sendMessage: true, cancel: true },
          },
        },
      ],
    },
    {
      id: id(6, 2),
      label: 'servidor-pruebas',
      os: 'linux',
      ownerUserId: id(4, 2),
      status: 'offline',
      lastSeenAt: ago(60 * 3),
      mode: 'monitor',
      connectorVersion: '0.0.0',
      pairedAt: ago(60 * 24 * 12),
      adapters: [
        {
          adapterType: 'mock',
          simulated: true,
          availability: { available: false, reason: 'runtime_unreachable' },
        },
      ],
    },
    {
      id: id(6, 3),
      label: 'sobremesa-nadia',
      os: 'macos',
      ownerUserId: id(4, 3),
      status: 'offline',
      lastSeenAt: null,
      mode: null,
      connectorVersion: '0.0.0',
      pairedAt: ago(60 * 24),
      adapters: [],
    },
  ];
  const session = (
    n: number,
    host: number,
    agentType: string,
    state: AgentSession['state'],
    taskNumber: number | null,
    rest: Partial<DemoSession> = {},
  ): DemoSession => ({
    id: id(7, n),
    hostId: id(6, host),
    taskId: taskNumber === null ? null : id(5, taskNumber),
    kind: 'chat',
    agentType,
    state,
    observedAt: ago(0),
    listed: true,
    repositoryRef: 'partes-marea',
    ...rest,
  });
  const run = (
    n: number,
    taskNumber: number,
    state: DemoRun['state'],
    minutes: number,
    launch: Partial<DemoRun['commands'][number]>,
    rest: Partial<DemoRun> = {},
  ): DemoRun => {
    const requestedBy = { userId: id(4, 1), displayName: PEOPLE[0]! };
    return {
      id: id(8, n),
      taskId: id(5, taskNumber),
      attempt: 1,
      state,
      hostId: id(6, 1),
      repositoryRef: 'partes-marea',
      agentType: 'claude',
      requestedBy,
      sessionId: null,
      createdAt: ago(minutes),
      startedAt: null,
      finishedAt: null,
      commands: [
        {
          id: id(9, n),
          kind: 'launch_agent',
          state: 'succeeded',
          requestedBy,
          createdAt: ago(minutes),
          expiresAt: ago(minutes - 5),
          ...launch,
        },
      ],
      ...rest,
    };
  };
  const repository = (n: number, name: string): DemoRepository => ({
    id: `a0000000-0000-4000-8000-00000000000${n}`,
    projectId: DEMO_PROJECT_ID,
    canonicalRemote: `${DEMO_GIT_HOST}/faro-norte/${name}`,
  });
  const repositories = [repository(1, 'avisos-oleaje'), repository(2, 'partes-marea')];
  const reference = (n: number, taskNumber: number, minutes: number) => ({
    id: `b0000000-0000-4000-8000-00000000000${n}`,
    taskId: id(5, taskNumber),
    repositoryId: repositories[1]!.id,
    createdAt: ago(minutes),
  });
  const decision = (
    person: number,
    decided: 'accepted' | 'changes_requested',
    minutes: number,
  ) => ({
    decision: decided,
    reviewer: { userId: id(4, person), displayName: PEOPLE[person - 1]! },
    decidedAt: ago(minutes),
  });
  return {
    repositories,
    references: [
      { ...reference(1, 10, 300), kind: 'branch', branch: 'fix/reintento-correo' },
      {
        ...reference(2, 10, 290),
        kind: 'commit',
        commitSha: '4f1c9a7be2d05836a1c4e7f90b2d6385c7e1fa04',
      },
      {
        ...reference(3, 10, 280),
        kind: 'pull_request',
        number: 41,
        reported: { state: 'merged', updatedAt: ago(35) },
      },
      { ...reference(4, 11, 200), kind: 'pull_request', number: 43, reported: null },
    ],
    decisions: {
      [id(5, 11)]: decision(2, 'changes_requested', 60 * 26),
      [id(5, 12)]: decision(1, 'accepted', 60 * 50),
    },
    runs: [
      run(1, 9, 'UNKNOWN', 25, { state: 'unknown', reason: 'timeout' }),
      run(2, 6, 'RUNNING', 90, {}, { attempt: 2, sessionId: id(7, 1), startedAt: ago(89) }),
      // Its repository does not take messages.
      run(
        4,
        8,
        'WAITING_INPUT',
        70,
        {},
        {
          repositoryRef: 'avisos-oleaje',
          agentType: 'codex',
          sessionId: id(7, 2),
          startedAt: ago(69),
        },
      ),
      run(
        3,
        6,
        'REJECTED',
        120,
        { state: 'rejected', reason: 'concurrency_limit' },
        { finishedAt: ago(120) },
      ),
    ],
    grants: [
      {
        hostId: id(6, 1),
        userId: id(4, 2),
        repositoryRef: 'partes-marea',
        allowed: ['launch_agent'],
      },
    ],
    hosts,
    sessions: [
      session(1, 1, 'claude', 'working', 6, { branch: 'feat/lecturas-particionadas' }),
      session(2, 1, 'codex', 'waiting_input', 8, {
        branch: 'feat/umbral-bocana',
        repositoryRef: 'avisos-oleaje',
      }),
      session(3, 2, 'claude', 'working', 10, {
        branch: 'fix/reintento-correo',
        observedAt: ago(60 * 3),
      }),
      session(4, 1, 'codex', 'done', null, {
        branch: 'feat/exportar-csv',
        lastTurnOutcome: 'succeeded',
      }),
      session(5, 1, 'claude', 'idle', null, { kind: 'terminal', lastTurnOutcome: 'failed' }),
      session(6, 2, 'codex', 'idle', null, { observedAt: ago(60 * 3) }),
    ],
    organization: { id: id(1, 1), name: 'Faro Norte', slug: DEMO_ORG_SLUG, role: 'owner' },
    members,
    projects,
    tasks: [
      ...TASKS.map(([column, title, priority, person, description = ''], index) =>
        task(index + 1, id(2, 1), id(3, 100 + column), title, {
          priority,
          description,
          assigneeUserId: person === null ? null : id(4, person + 1),
        }),
      ),
      task(90, id(2, 3), id(3, 306), 'Retirar las pasarelas antiguas'),
    ],
  };
}
