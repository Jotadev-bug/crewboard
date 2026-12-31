// Captures Orca CLI output with read-only commands and writes ANONYMIZED fixtures.
// Raw output stays in memory: it is never written to disk or printed.
//
//   node docs/spikes/orca/capture-fixtures.mjs <path-to-orca-executable>
//
// Anonymization is an allowlist. A string survives only if its key is listed in
// ENUMS and its value is one of the values listed there; everything else is
// replaced. An unknown enum value aborts the run instead of leaking.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const exe = process.argv[2]
if (!exe || !isAbsolute(exe)) throw new Error('Pass the absolute path to the Orca executable')

const AGENT_STATES = ['working', 'blocked', 'waiting', 'done']
const OUTCOMES = ['success', 'failure', 'cancellation', 'superseded', 'interruption', 'unconfirmed']
const LIST_STATUSES = [
  'working', 'monitoring', 'blocked', 'waiting', 'interrupted', 'failed',
  'done', 'idle', 'unverifiable', 'unconfirmed', 'permission'
]
const WORKTREE_STATUSES = [
  'active', 'working', 'monitoring', 'permission', 'failed',
  'interrupted', 'unconfirmed', 'done', 'inactive'
]
const RUNTIME_STATES = ['not_running', 'starting', 'ready', 'graph_not_ready', 'stale_bootstrap']
const AGENTS = ['claude', 'codex', 'opencode']
const PLATFORMS = ['win32', 'linux', 'darwin', 'unknown']

// Dotted suffix of the path (array indexes removed) -> values allowed through.
const ENUMS = {
  'agents.state': AGENT_STATES,
  'mainAgent.state': AGENT_STATES,
  'mainAgent.outcome': OUTCOMES,
  'failure.error': ['rate_limit'],
  'programStatus.state': ['working', 'idle', 'done', 'blocked'],
  'programStatus.kind': ['permission', 'question'],
  'activity.status': LIST_STATUSES,
  'agents.kind': ['chat', 'terminal'],
  'agents.agent': AGENTS,
  'agents.agentType': AGENTS,
  'agents.subagentObservation': ['live', 'unverifiable'],
  'worktrees.status': WORKTREE_STATUSES,
  'worktrees.sidebarStatus': WORKTREE_STATUSES,
  'worktrees.terminalVerdict': ['live', 'unverifiable', 'none'],
  'worktrees.workspaceKind': ['git', 'folder-workspace'],
  'worktrees.workspaceStatus': ['in-progress'],
  'worktrees.terminalPlatform': PLATFORMS,
  'worktrees.hostId': ['local'],
  'agents.hostId': ['local'],
  'environment.id': ['local'],
  'environment.name': ['local'],
  'address.environment': ['local'],
  'identity.executionHostId': ['local'],
  'parent.state': ['known'],
  'creatorProvenance.kind': ['host'],
  'botOwner.how': ['created'],
  'terminals.executionHostId': ['local'],
  'terminals.verdict': ['live', 'unverifiable', 'exited'],
  'hostScope.hostIds': ['local'],
  'hosts.kind': ['local', 'ssh', 'environment'],
  'hosts.platform': PLATFORMS,
  'target.kind': ['local'],
  'app.desktopWindowStatus': ['available', 'openable', 'initializing', 'blocked'],
  'runtime.state': RUNTIME_STATES,
  'runtime.connectionState': ['connected', 'workspace-window-closed'],
  'graph.state': ['ready', 'reloading', 'unavailable', 'not_running', 'starting'],
  'remoteUpdateSupport.installMode': ['interactive'],
  'remoteUpdateSupport.reason': ['available'],
  'error.code': [
    'invalid_argument', 'agent_unknown', 'selector_not_found',
    'runtime_unavailable', 'runtime_access_denied', 'incompatible_runtime'
  ]
}
const AGENT_NAMES = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' }
const PRODUCT_CAPABILITIES = [
  'agent.launch.v2', 'agent.launch.replay.v1', 'agent.launch.surface.v1',
  'agent-session.conversation-stop.v1', 'agent-session.prompt-cancel.v1'
]
const MISSING_AGENT = 'orca_session_id:00000000-0000-4000-8000-000000000000'
// Error text is only kept when it matches a message known to be free of local data.
const SAFE_MESSAGES = [
  '--state must be one of: working, blocked, waiting, done.',
  `No agent ${MISSING_AGENT} on this Orca. If it runs on another host, run this there or add \`--environment <host>\`.`,
  'Orca is not running: the process that last served this profile has exited.'
]
const PATH_MESSAGES = [
  ['Could not read Orca runtime metadata at ', 'C:\\Users\\dev\\AppData\\Roaming\\orca\\orca-runtime.json.'],
  ['No Orca workspace contains the current directory: ', 'C:\\Users\\dev\\outside-any-workspace']
]

function createAnonymizer() {
  const ids = new Map()
  const words = new Map()
  const numberFor = (map, value) => {
    if (!map.has(value)) map.set(value, map.size + 1)
    return map.get(value)
  }
  const uuid = (value) =>
    `00000000-0000-4000-8000-${String(numberFor(ids, value)).padStart(12, '0')}`
  const demo = (label, value) => `${label}-${numberFor(words, value)}`
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
  const BASE_TIME = 1767225600000 // 2026-01-01T00:00:00Z
  const times = new Map()

  const path = (value) => {
    const slash = value.includes('/')
    const synthetic = `C:\\Users\\dev\\projects\\${demo('demo', value.replace(/\\/g, '/').toLowerCase())}`
    return slash ? synthetic.replace(/\\/g, '/') : synthetic
  }
  // Only the listed prefixes and separators survive; each UUID maps consistently.
  const compositeId = (value) => {
    const [head, ...rest] = value.split('::')
    if (rest.length) return `${compositeId(head)}::${path(rest.join('::'))}`
    const prefix = /^(structured-agent-session-|folder-workspace:|folder:|orca_session_id:|term_)/.exec(value)?.[0] ?? ''
    const parts = value.slice(prefix.length).split(':')
    return prefix + parts.map((part) => uuid(part)).join(':')
  }
  const selector = (value) => {
    const kind = /^(folder|identity|id):/.exec(value)?.[1]
    if (kind === 'folder') return compositeId(value)
    if (kind === 'id') return `id:${compositeId(value.slice(3))}`
    if (kind === 'identity') return `identity:${identityKey(value.slice(9))}`
    throw new Error('Unknown selector form')
  }
  const identityKey = (value) => {
    const found = value.match(UUID) ?? []
    return `${uuid(value.slice(0, value.indexOf(':')))}:local:${uuid(found.at(-1) ?? value)}`
  }
  const branch = (value) =>
    value === '' ? '' : (value.startsWith('refs/heads/') ? 'refs/heads/' : '') + `feat/${demo('demo', value)}`

  const text = (value, key, trail) => {
    for (const [suffix, allowed] of Object.entries(ENUMS)) {
      if (trail === suffix || trail.endsWith(`.${suffix}`)) {
        if (allowed.includes(value)) return value
        throw new Error(`Unlisted value for ${suffix}: review it before allowing it`)
      }
    }
    if (value === '') return ''
    if (trail === 'id' || trail === '_meta.runtimeId') {
      return ['local', 'local-status', 'none'].includes(value) ? value : uuid(value)
    }
    if (trail === 'error.message') {
      if (SAFE_MESSAGES.includes(value)) return value
      const known = PATH_MESSAGES.find(([start]) => value.startsWith(start))
      if (known) return known.join('')
      throw new Error('Unknown error message: review it before allowing it')
    }
    if (key === 'path' || key === 'worktreePath') return path(value)
    if (key === 'branch') return branch(value)
    if (trail.endsWith('identity.key')) return identityKey(value)
    if (trail.endsWith('address.worktree') || trail.endsWith('parent.selector')) return selector(value)
    if (/(^|[a-z])(Id|Key|handle)$/.test(key) || ['childOf', 'parentPaneKey', 'handle'].includes(key)) return compositeId(value)
    if (key === 'address') return compositeId(value)
    if (key === 'url') return 'https://github.com/example-org/demo/pull/1'
    if (key === 'toolName') return 'ExampleTool'
    return `Synthetic ${key}`
  }
  const number = (value, key) => {
    if (value === 0) return 0
    if (/At$/.test(key)) {
      if (!times.has(value)) times.set(value, BASE_TIME + times.size * 1000)
      return times.get(value)
    }
    return key === 'generation' ? 1 : /order$/i.test(key) ? numberFor(words, `order:${value}`) : 1
  }
  const visit = (value, trail) => {
    const key = trail.slice(trail.lastIndexOf('.') + 1)
    if (Array.isArray(value)) return value.map((item) => visit(item, trail))
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([name, item]) => {
          if (!/^[A-Za-z_]+$/.test(name)) throw new Error(`Dynamic key under ${trail}`)
          const next = trail ? `${trail}.${name}` : name
          return [name, visit(item, next)]
        })
      )
    }
    if (typeof value === 'string') return text(value, key, trail)
    if (typeof value === 'number') return number(value, key)
    return value
  }
  const run = (value) => {
    const out = visit(value, '')
    // Keep the shell-ready line consistent with its own parts.
    for (const row of out.result?.worktrees ?? []) {
      for (const place of [row.address, row.parent?.address]) {
        if (place) place.line = `--environment local --worktree ${place.worktree}`
      }
    }
    return out
  }
  return { run }
}

function orca(args, env = {}) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('ORCA_'))
  )
  const result = spawnSync(exe, args, {
    encoding: 'utf8', env: { ...inherited, ...env }, maxBuffer: 32 * 1024 * 1024,
    shell: false, timeout: 30_000, windowsHide: true
  })
  if (result.error) throw new Error(`Orca did not run: ${result.error.code}`)
  return { exitCode: result.status, stdout: result.stdout }
}

/** Keep one row per distinct shape-and-state so counts of real sessions do not leak either. */
function sample(rows, keyOf) {
  const seen = new Set()
  return rows.filter((row) => !seen.has(keyOf(row)) && seen.add(keyOf(row)))
}
const agentKey = (a) =>
  [a.agentType ?? a.agent, a.kind, a.state, a.mainAgent?.outcome, a.interrupted, Boolean(a.mainAgent?.failure),
    a.lastAssistantMessage === null, a.activity?.listed].join()

const REDUCE = {
  status: (r) => {
    if (r.runtime.capabilities) {
      r.runtime.capabilities = r.runtime.capabilities.filter((c) => PRODUCT_CAPABILITIES.includes(c))
    }
  },
  'agent-list': (r) => { r.agents = sample(r.agents, agentKey) },
  'agent-installed': (r) => {
    r.agents = r.agents.filter((a) => AGENTS.includes(a.id))
      .map((a, i) => ({ ...a, name: AGENT_NAMES[a.id], default: i === 0 }))
  },
  'worktree-ps': (r) => {
    for (const w of r.worktrees) w.agents = sample(w.agents, agentKey)
    r.worktrees = sample(r.worktrees, (w) =>
      [w.workspaceKind, w.sidebarStatus, w.agents.map(agentKey).join('/')].join('|')).slice(0, 12)
    r.totalCount = r.worktrees.length
  },
  'terminal-list': (r) => {
    r.terminals = r.terminals.slice(0, 2)
    r.totalCount = r.terminals.length
    r.topologyRevisions = {}
  },
  'host-list': (r) => { r.hosts = sample(r.hosts, (h) => h.kind) }
}
// Values the generic rules cannot know are safe product constants.
const RESTORE = {
  status: (r, raw) => {
    if (raw.runtime.capabilities) r.runtime.capabilities = raw.runtime.capabilities
    if (raw.runtime.appVersion) r.runtime.appVersion = raw.runtime.appVersion
  },
  'agent-installed': (r, raw) => { r.agents = raw.agents },
  'worktree-ps': (r) => {
    r.totalCount = r.worktrees.length
    for (const w of r.worktrees) if (w.linkedPR) w.linkedPR.state = 'merged'
    for (const w of r.worktrees) {
      if (w.linkedPR?.checksStatus) w.linkedPR.checksStatus = 'success'
      if (w.linkedPR?.checksSummary) w.linkedPR.checksSummary.state = 'success'
    }
  },
  'terminal-list': (r) => { r.totalCount = r.terminals.length },
  'host-list': (r) => {
    for (const h of r.hosts) {
      const local = h.kind === 'local'
      h.name = local ? 'this machine' : 'demo-ssh-target'
      h.id = local ? 'local' : 'ssh-demo-1'
      h.selector = local ? '--host local' : '--host ssh:ssh-demo-1'
      if (h.machineName) h.machineName = 'demo-machine'
    }
  }
}

const version = orca(['--version']).stdout.trim()
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Unexpected version output')
const outDir = join(
  dirname(fileURLToPath(import.meta.url)), '../../../packages/adapter-orca/fixtures', version, process.platform
)
mkdirSync(outDir, { recursive: true })

const emptyProfile = mkdtempSync(join(tmpdir(), 'crewboard-orca-'))
const staleProfile = mkdtempSync(join(tmpdir(), 'crewboard-orca-'))
// Synthetic metadata naming a dead process: makes the real CLI answer "stale_bootstrap".
writeFileSync(join(staleProfile, 'orca-runtime.json'), JSON.stringify({
  runtimeId: '00000000-0000-4000-8000-000000000000', pid: 4194300, startedAt: 1767225600000,
  authToken: 'synthetic', transports: [{ kind: 'named-pipe', endpoint: '\\\\.\\pipe\\crewboard-none' }]
}))

const off = { ORCA_USER_DATA_PATH: emptyProfile }
const stale = { ORCA_USER_DATA_PATH: staleProfile }
const CASES = [
  ['status-ready', 'status', ['status']],
  ['status-not-running', 'status', ['status'], off],
  ['status-stale-bootstrap', 'status', ['status'], stale],
  ['agent-installed', 'agent-installed', ['agent', 'installed']],
  ['agent-list-done', 'agent-list', ['agent', 'list', '--state', 'done']],
  ['agent-list-empty', 'agent-list', ['agent', 'list', '--state', 'blocked']],
  ['agent-list-invalid-state', 'error', ['agent', 'list', '--state', 'bogus']],
  ['agent-list-runtime-off', 'error', ['agent', 'list'], off],
  ['agent-list-runtime-stale', 'error', ['agent', 'list'], stale],
  ['agent-show-unknown', 'error', ['agent', 'show', MISSING_AGENT]],
  ['worktree-ps', 'worktree-ps', ['worktree', 'ps', '--limit', '10000']],
  ['worktree-current-outside', 'error', ['worktree', 'current']],
  ['terminal-list-exited', 'terminal-list', ['terminal', 'list']],
  ['host-list', 'host-list', ['host', 'list']],
  ['host-list-runtime-off', 'host-list', ['host', 'list'], off]
]
try {
  for (const [name, kind, args, env] of CASES) {
    const { exitCode, stdout } = orca([...args, '--json'], env)
    const raw = JSON.parse(stdout)
    if (raw.ok) REDUCE[kind]?.(raw.result)
    const reduced = structuredClone(raw)
    const clean = createAnonymizer().run(raw)
    if (clean.ok) RESTORE[kind]?.(clean.result, reduced.result)
    const fixture = {
      meta: { orcaVersion: version, platform: process.platform, args: [...args, '--json'], exitCode, anonymized: true },
      stdout: clean
    }
    writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(fixture, null, 2)}\n`)
    console.log(`${name}: exit ${exitCode}`)
  }
  writeFileSync(join(outDir, 'version-not-json.txt'), `${version}\n`)
} finally {
  rmSync(emptyProfile, { recursive: true, force: true })
  rmSync(staleProfile, { recursive: true, force: true })
}
