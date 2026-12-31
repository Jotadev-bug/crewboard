import { readFileSync } from 'node:fs';
import type { CommandOutput } from '../src/process.js';

/** Real answers of Herdr 0.9.5, with synthetic paths and names. */
export const recorded = JSON.parse(
  readFileSync(new URL('../fixtures/0.9.5/win32/responses.json', import.meta.url), 'utf8'),
);

export const ok = (answer: unknown): CommandOutput => ({
  exitCode: 0,
  stdout: JSON.stringify(answer),
  stderr: '',
});
export const refusal = (code: string): CommandOutput => ({
  exitCode: 1,
  stdout: '',
  stderr: JSON.stringify({ error: { code, message: 'Failed at C:\\Users\\dev\\private' }, id: '' }),
});

interface FakeAgent {
  name: string;
  status: string;
  paneId: string;
  terminalId: string;
  argv: string[];
}

/** A Herdr in memory that understands only the commands that the adapter may use. */
export class FakeHerdr {
  readonly calls: string[][] = [];
  readonly agents: FakeAgent[] = [];
  readonly panes = new Map<string, { cwd: string }>();
  /** State of the agents that start. */
  startsAs = 'working';
  /** Answers instead of the fake. `null` lets it answer. */
  intercept: (args: string[]) => CommandOutput | null | Promise<never> = () => null;

  readonly run = async (args: readonly string[]): Promise<CommandOutput> => {
    const call = [...args];
    this.calls.push(call);
    return (await this.intercept(call)) ?? this.answer(call);
  };

  named = (command: string) => this.calls.filter((call) => call.join(' ').startsWith(command));

  rowOf = ({ name, status, paneId, terminalId }: FakeAgent) => ({
    ...recorded.agentListed,
    name,
    agent_status: status,
    pane_id: paneId,
    terminal_id: terminalId,
  });

  answer(args: string[]): CommandOutput {
    const command = args.slice(0, 2).join(' ');
    const option = (name: string) => args[args.indexOf(name) + 1] ?? '';
    switch (command) {
      case 'status --json':
        return ok(recorded.status);
      case 'agent list':
        return ok({ result: { agents: this.agents.map(this.rowOf) } });
      case 'agent get': {
        const agent = this.agents.find(({ name }) => name === args[2]);
        return agent ? ok({ result: { agent: this.rowOf(agent) } }) : refusal('agent_not_found');
      }
      case 'workspace create': {
        const id = `w${this.panes.size + 1}:p1`;
        this.panes.set(id, { cwd: option('--cwd') });
        const { result } = recorded.workspaceCreated;
        const pane = { ...result.root_pane, pane_id: id, terminal_id: `term_${id}` };
        return ok({ result: { ...result, root_pane: pane } });
      }
      case 'agent start': {
        const paneId = option('--pane');
        this.agents.push({
          name: args[2] ?? '',
          status: this.startsAs,
          paneId,
          terminalId: `term_${paneId}`,
          argv: ['claude.exe', ...args.slice(args.indexOf('--') + 1)],
        });
        return this.startsAs === 'blocked' ? refusal('agent_not_ready') : ok(recorded.ok);
      }
      case 'pane process-info': {
        const { argv } = this.agents.find(({ paneId }) => paneId === option('--pane')) ?? {};
        return ok({ result: { process_info: { foreground_processes: [{ argv: argv ?? null }] } } });
      }
      case 'agent prompt': {
        const agent = this.agents.find(({ name }) => name === args[2]);
        if (!agent) return refusal('agent_not_found');
        if (agent.status === 'blocked') return refusal('agent_blocked');
        agent.status = 'working';
        return ok(recorded.ok);
      }
      case 'pane close': {
        if (!this.panes.delete(args[2] ?? '')) return refusal('pane_not_found');
        const index = this.agents.findIndex(({ paneId }) => paneId === args[2]);
        if (index >= 0) this.agents.splice(index, 1);
        return ok(recorded.ok);
      }
      case 'pane get':
        return this.panes.has(args[2] ?? '') ? ok(recorded.ok) : refusal('pane_not_found');
      default:
        throw new Error(`Herdr command not allowed: ${command}`);
    }
  }
}
