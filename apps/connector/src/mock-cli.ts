import { readFileSync } from 'node:fs';
import type { AgentAdapter } from '@crewboard/adapter-core';
import { MockAdapter, type MockScenario } from '@crewboard/adapter-mock';
import type { Config } from './config.js';
import { runCli } from './run-cli.js';

// Development only: the same command line with simulated agents instead of Orca. The mock adapter is
// a development dependency and refuses to run in production.

/**
 * One agent at work in each configured repository or, if CREWBOARD_MOCK_SCENARIO names a JSON file,
 * what it says: `sessions`, `omissions`, `unavailable`, `launchOutcome` and `requestOutcome`. It is
 * applied when it changes, so that the agents launched meanwhile stay. Launching only creates a simulated session.
 */
function createMockAdapters({ repositories }: Config): AgentAdapter[] {
  const capabilities = { listSessions: true, launch: true, sendMessage: true, cancel: true };
  const mock = new MockAdapter({
    capabilities,
    sessions: repositories.map(({ localRef }) => ({
      externalId: `mock-${localRef}`,
      kind: 'chat',
      agentType: 'claude',
      state: 'working',
      repositoryRef: localRef,
    })),
  });
  const file = process.env['CREWBOARD_MOCK_SCENARIO'];
  let applied = '';
  const refresh = () => {
    if (!file) return;
    const text = readFileSync(file, 'utf8');
    if (text === applied) return;
    const scenario = JSON.parse(text) as Partial<MockScenario>;
    mock.update({
      unavailable: undefined,
      omissions: [],
      launchOutcome: 'started',
      requestOutcome: 'accepted',
      ...scenario,
    });
    applied = text;
  };
  return [
    {
      id: mock.id,
      simulated: mock.simulated,
      probe: async () => {
        refresh();
        return mock.probe();
      },
      listSessions: async () => {
        refresh();
        return mock.listSessions();
      },
      launch: (input) => mock.launch(input),
      sendMessage: (input) => mock.sendMessage(input),
      cancel: (input) => mock.cancel(input),
    },
  ];
}

await runCli(createMockAdapters);
