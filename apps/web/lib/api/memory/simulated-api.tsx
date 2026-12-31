'use client';

import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { text } from '../../text';
import { ApiProvider } from '../context';
import { MemoryApi, type Scenario, SCENARIOS } from './memory-api';

const STORAGE_KEY = 'crewboard:simulated-scenario';

function createApi(): MemoryApi {
  const api = new MemoryApi();
  // Kept on reload: loading and first-load errors can only be seen that way.
  const stored = sessionStorage.getItem(STORAGE_KEY);
  api.scenario = SCENARIOS.find((scenario) => scenario === stored) ?? 'normal';
  return api;
}

/** Only for the browser and for development: app/providers.tsx never loads it in production. */
export default function SimulatedApi({ children }: { children: ReactNode }) {
  const [api] = useState(createApi);
  return (
    <ApiProvider api={api}>
      <SimulatedBar api={api} />
      {children}
    </ApiProvider>
  );
}

function SimulatedBar({ api }: { api: MemoryApi }) {
  const queryClient = useQueryClient();
  const [scenario, setScenario] = useState(api.scenario);
  const choose = (next: Scenario) => {
    api.scenario = next;
    setScenario(next);
    sessionStorage.setItem(STORAGE_KEY, next);
  };
  useEffect(() => {
    api.onScenarioSpent = () => choose('normal');
  });
  return (
    <aside
      aria-label={text.simulated.label}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-signal/60 bg-signal-wash px-4 py-1 text-sm xl:px-6"
    >
      <p>
        <strong className="font-semibold text-signal">{text.simulated.label}.</strong>{' '}
        {text.simulated.detail}
      </p>
      <label className="flex items-center gap-2">
        {text.simulated.scenario}
        <select
          value={scenario}
          onChange={(event) => {
            const next = event.target.value as Scenario;
            choose(next);
            // The ones that wait for a change must find the board as it is.
            if (next !== 'collision' && next !== 'lost') void queryClient.invalidateQueries();
          }}
          className="rounded-xs border border-edge bg-ground px-1 py-0.5"
        >
          {SCENARIOS.map((value) => (
            <option key={value} value={value}>
              {text.simulated.scenarios[value]}
            </option>
          ))}
        </select>
      </label>
    </aside>
  );
}
