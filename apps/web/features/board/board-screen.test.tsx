// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../lib/api/context';
import { DEMO_ORG_SLUG, DEMO_PROJECT_ID } from '../../lib/api/memory/demo-data';
import { MemoryApi } from '../../lib/api/memory/memory-api';
import { text } from '../../lib/text';
import { BoardScreen } from './board-screen';

// The browser tests in e2e/ cover the pointer, the layout and the focus. These run in every check.

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const CSV = 'Exportar el parte diario en CSV';
let api: MemoryApi;

const titles = (column: string) =>
  within(screen.getByRole('region', { name: new RegExp(`^${column}`) }))
    .queryAllByRole('listitem')
    .map((item) => within(item).getAllByRole('button')[0]!.textContent);

beforeEach(async () => {
  window.history.replaceState(null, '', '/');
  api = new MemoryApi({ latencyMs: 0 });
  render(
    <ApiProvider api={api}>
      <BoardScreen slug={DEMO_ORG_SLUG} projectId={DEMO_PROJECT_ID} />
    </ApiProvider>,
  );
  await screen.findByRole('button', { name: CSV });
});

afterEach(cleanup);

describe('board', () => {
  it('creates a task with the keyboard', async () => {
    const user = userEvent.setup();
    screen.getByRole('button', { name: text.board.newTask }).focus();
    await user.keyboard('{Enter}');
    await user.type(screen.getByLabelText(text.form.title), 'Nueva boya{Enter}');
    await waitFor(() => expect(titles('Por hacer').at(-1)).toBe('Nueva boya'));
  });

  it('moves a card with the arrows, only to a state it can reach', async () => {
    const user = userEvent.setup();
    const move = vi.spyOn(api, 'moveTask');
    screen.getByRole('button', { name: text.card.drag(CSV) }).focus();
    await user.keyboard(' ');
    // The sensor starts to listen in the next task.
    await new Promise((resolve) => setTimeout(resolve));
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowDown} ');
    await waitFor(() => expect(titles('Lista para empezar').at(-1)).toBe(CSV));
    expect(move).toHaveBeenCalledTimes(1);
    expect(move.mock.calls[0]![2]).toMatchObject({ expectedVersion: 1, nextTaskId: null });
  });

  it('moves a card from the menu', async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: text.card.actions(CSV) }));
    await user.click(await screen.findByRole('menuitem', { name: text.menu.first }));
    await waitFor(() => expect(titles('Por hacer')[0]).toBe(CSV));
  });

  it('filters and says how many are left', async () => {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(text.filters.search), 'csv');
    expect(titles('Por hacer')).toEqual([CSV]);
    expect(screen.getByText('1 de 12 tareas')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: text.filters.clear }));
    expect(titles('Por hacer')).toHaveLength(3);
  });

  it('reloads after a collision and does not move the card by itself', async () => {
    const user = userEvent.setup();
    const move = vi.spyOn(api, 'moveTask');
    api.scenario = 'collision';
    await user.click(screen.getByRole('button', { name: text.card.actions(CSV) }));
    await user.click(await screen.findByRole('menuitem', { name: 'Lista para empezar' }));
    await screen.findByText(new RegExp(text.change.reloaded));
    expect(titles('Por hacer')[1]).toBe(`${CSV} (revisado)`);
    expect(move).toHaveBeenCalledTimes(1);
  });
});
