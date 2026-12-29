// @vitest-environment happy-dom
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { ApiProvider, useResetSession } from './context';
import { MemoryApi } from './memory/memory-api';

afterEach(cleanup);

it('forgets everything about the previous person when the session changes', async () => {
  const user = userEvent.setup();
  const people = ['Irene', 'Nadia'];
  let lateAnswer = () => undefined as unknown;

  function Page() {
    const queryClient = useQueryClient();
    const reset = useResetSession();
    const [draft, setDraft] = useState('');
    const { data } = useQuery({ queryKey: ['me'], queryFn: () => people.shift()! });
    if (data === 'Irene') lateAnswer = () => queryClient.setQueryData(['private'], 'de Irene');
    return (
      <>
        <p>{data}</p>
        <p>{queryClient.getQueryData<string>(['private']) ?? 'nada'}</p>
        <input value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button onClick={reset}>Salir</button>
      </>
    );
  }

  render(
    <ApiProvider api={new MemoryApi()}>
      <Page />
    </ApiProvider>,
  );
  await screen.findByText('Irene');
  await user.type(screen.getByRole('textbox'), 'borrador');
  await user.click(screen.getByRole('button'));
  lateAnswer();
  await screen.findByText('Nadia');
  expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('');
  expect(screen.getByText('nada')).toBeTruthy();
});
