import { readFileSync } from 'node:fs';
import type { AgentAdapter } from '@crewboard/adapter-core';
import { MockAdapter, type MockScenario } from '@crewboard/adapter-mock';
import type { Config } from './config.js';
import { runCli } from './run-cli.js';

// Development only: the same command line with simulated agents instead of Orca. The mock adapter is
// a development dependency and refuses to run in production.

/**
 * One agent at work in each configured repository or, if CREWBOARD_MOCK_SCENARIO names a JSON file,
 * what it says each time it is read: `sessions`, `omissions` and `unavailable`.
 */
function createMockAdapters({ repositories }: Config): AgentAdapter[] {
  const mock = new MockAdapter({
    sessions: repositories.map(({ localRef }) => ({
      externalId: `mock-${localRef}`,
      kind: 'chat',
      agentType: 'claude',
      state: 'working',
      repositoryRef: localRef,
    })),
  });
  const file = process.env['CREWBOARD_MOCK_SCENARIO'];
  const refresh = () => {
    if (!file) return;
    const scenario = JSON.parse(readFileSync(file, 'utf8')) as Partial<MockScenario>;
    mock.update({ unavailable: undefined, omissions: [], ...scenario });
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
    },
  ];
}

await runCli(createMockAdapters);
