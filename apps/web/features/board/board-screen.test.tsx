// @vitest-environment happy-dom
import { focusManager } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../lib/api/context';
import { DEMO_ORG_SLUG, DEMO_PROJECT_ID } from '../../lib/api/memory/demo-data';
import { ApiError, NoResponseError } from '../../lib/api/errors';
import { MemoryApi } from '../../lib/api/memory/memory-api';
import { text } from '../../lib/text';
import { BoardScreen } from './board-screen';
import { BoardNoticesProvider } from './notices';

// The browser tests in e2e/ cover the pointer, the layout and the focus. These run in every check.

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: React.ComponentProps<'a'>) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));

const TIDE = 'Avisar cuando una lectura de marea llega con más de 10 minutos de retraso';
const CSV = 'Exportar el parte diario en CSV';
const BUOYS = 'Unificar los nombres de las boyas entre el mapa y los informes';
let api: MemoryApi;

const titles = (column: string) =>
  within(screen.getByRole('region', { name: new RegExp(`^${column}`) }))
    .queryAllByRole('listitem')
    .map((item) => within(item).getAllByRole('button')[0]!.textContent);

const taskId = async (title: string) => {
  const { organizations } = await api.listOrganizations();
  const board = await api.getBoard(organizations[0]!.id, DEMO_PROJECT_ID);
  return board.tasks.find((task) => task.title === title)!.id;
};

/** As on returning to the tab, but without its event, which also cancels a drag. */
const loadAgain = () =>
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });

const pickUp = async (user: UserEvent, title: string) => {
  screen.getByRole('button', { name: text.card.drag(title) }).focus();
  await user.keyboard(' ');
  // The sensor starts to listen in the next task.
  await new Promise((resolve) => setTimeout(resolve));
};

/** As the API answers when the session ends. */
const endSession = () => {
  const methods = ['listOrganizations', 'getBoard', 'getTask', 'createTask', 'updateTask'] as const;
  const spies = methods.map((method) =>
    vi.spyOn(api, method).mockRejectedValue(new ApiError('unauthenticated')),
  );
  return () => spies.forEach((spy) => spy.mockRestore());
};

beforeEach(async () => {
  window.history.replaceState(null, '', '/');
  api = new MemoryApi({ latencyMs: 0 });
  render(
    <ApiProvider api={api}>
      <BoardNoticesProvider>
        <BoardScreen slug={DEMO_ORG_SLUG} projectId={DEMO_PROJECT_ID} />
      </BoardNoticesProvider>
    </ApiProvider>,
  );
  await screen.findByRole('button', { name: CSV });
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
});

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

describe('a card dropped where it was', () => {
  it('sends nothing when a filter hides the card above it', async () => {
    const user = userEvent.setup();
    const move = vi.spyOn(api, 'moveTask');
    // CSV stays hidden between the other two.
    await user.type(screen.getByLabelText(text.filters.search), 're');
    expect(titles('Por hacer')).toEqual([TIDE, BUOYS]);
    await pickUp(user, BUOYS);
    await user.keyboard(' ');
    await screen.findByText(text.drag.unchanged(BUOYS));
    expect(move).not.toHaveBeenCalled();
  });

  it('sends nothing when the cards around it changed meanwhile', async () => {
    const user = userEvent.setup();
    const [{ organizations }, id] = [await api.listOrganizations(), await taskId(TIDE)];
    const { columns } = await api.getBoard(organizations[0]!.id, DEMO_PROJECT_ID);
    await pickUp(user, CSV);
    const last = await taskId('Documentar cómo restaurar una copia de seguridad');
    await api.moveTask(organizations[0]!.id, id, {
      schemaVersion: 1,
      expectedVersion: 1,
      columnId: columns[1]!.id,
      previousTaskId: last,
      nextTaskId: null,
    });
    const move = vi.spyOn(api, 'moveTask');
    loadAgain();
    await waitFor(() => expect(titles('Por hacer')).toEqual([CSV, BUOYS]));
    await user.keyboard(' ');
    await screen.findByText(text.drag.unchanged(CSV));
    expect(move).not.toHaveBeenCalled();
  });
});

describe('a card that someone changes while it is being moved', () => {
  it('is not moved with the keyboard, and says why', async () => {
    const user = userEvent.setup();
    const move = vi.spyOn(api, 'moveTask');
    await pickUp(user, CSV);
    await user.keyboard('{ArrowRight}');
    api.changeAsSomeoneElse(await taskId(CSV));
    loadAgain();
    await screen.findByRole('button', { name: `${CSV} (revisado)` });
    await user.keyboard(' ');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(text.change.moveFailed(CSV));
    expect(alert.textContent).toContain('Alguien la cambió mientras la movías');
    expect(move).not.toHaveBeenCalled();
    expect(titles('Por hacer')[1]).toBe(`${CSV} (revisado)`);
  });

  it('says so if it disappeared', async () => {
    const user = userEvent.setup();
    await pickUp(user, CSV);
    const load = api.getBoard.bind(api);
    vi.spyOn(api, 'getBoard').mockImplementation(async (...args) => {
      const board = await load(...args);
      return { ...board, tasks: board.tasks.filter(({ title }) => title !== CSV) };
    });
    loadAgain();
    await waitFor(() => expect(titles('Por hacer')).toEqual([TIDE, BUOYS]));
    await user.keyboard(' ');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(text.change.moveFailed(CSV));
    expect(alert.textContent).toContain(text.error.byCode('not_found'));
  });

  it('is moved from the menu with the version seen on opening it', async () => {
    const user = userEvent.setup();
    const move = vi.spyOn(api, 'moveTask');
    await user.click(screen.getByRole('button', { name: text.card.actions(CSV) }));
    const target = await screen.findByRole('menuitem', { name: 'Lista para empezar' });
    const id = await taskId(CSV);
    api.changeAsSomeoneElse(id);
    loadAgain();
    await screen.findByText(`${CSV} (revisado)`);
    api.changeAsSomeoneElse(id);
    loadAgain();
    await screen.findByText(`${CSV} (revisado) (revisado)`);
    await user.click(target);
    await screen.findByText(text.change.moveFailed(CSV));
    expect(move.mock.calls[0]![2]).toMatchObject({ expectedVersion: 1 });
    await waitFor(() => expect(titles('Por hacer')[1]).toBe(`${CSV} (revisado) (revisado)`));
  });
});

describe('the agent of a task', () => {
  const MIGRATE = 'Migrar las lecturas históricas a la tabla particionada';
  const openAgent = async (user: UserEvent, title: string) => {
    await user.click(screen.getByRole('button', { name: title }));
    return within(await screen.findByRole('region', { name: text.agent.title }));
  };
  const choose = async (user: UserEvent, agent: ReturnType<typeof within>) => {
    await user.click(await agent.findByRole('button', { name: text.agent.link }));
    await user.click(await agent.findByRole('radio', { name: /Ha terminado su turno/ }));
    await user.click(agent.getByRole('button', { name: text.agent.linkSubmit }));
  };

  it('when it cannot be read, says that it is not known and keeps the board', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'listSessions').mockRejectedValue(new ApiError('not_found'));
    loadAgain();
    await screen.findByText(text.agent.failedTitle);
    expect(screen.getByRole('button', { name: CSV })).toBeTruthy();
    const agent = await openAgent(user, MIGRATE);
    agent.getByText(text.agent.unknown);
    expect(agent.queryByText(text.agent.none)).toBeNull();
    expect(agent.queryByRole('button')).toBeNull();
  });

  it('says which link prevents a new one and changes nothing by itself', async () => {
    const user = userEvent.setup();
    const [org] = (await api.listOrganizations()).organizations;
    const agent = await openAgent(user, CSV);
    await user.click(await agent.findByRole('button', { name: text.agent.link }));
    await user.click(await agent.findByRole('radio', { name: /Ha terminado su turno/ }));
    const { sessions } = await api.listSessions(org!.id, {});
    const done = sessions.find(({ state }) => state === 'done')!;
    await api.linkSession(org!.id, await taskId(TIDE), done.id);
    const unlink = vi.spyOn(api, 'unlinkSession');
    await user.click(agent.getByRole('button', { name: text.agent.linkSubmit }));
    await agent.findByText(text.agent.sessionTaken(TIDE));
    expect(unlink).not.toHaveBeenCalled();
  });

  it('after a lost answer, finds out by itself whether it was linked', async () => {
    const user = userEvent.setup();
    const agent = await openAgent(user, CSV);
    const link = vi.spyOn(api, 'linkSession').mockRejectedValueOnce(new NoResponseError());
    await choose(user, agent);
    await agent.findByText(text.agent.linkUncertainMissing);
    api.scenario = 'lost';
    await user.click(agent.getByRole('button', { name: text.agent.linkSubmit }));
    await agent.findByRole('button', { name: text.agent.unlink });
    expect(agent.queryByRole('alert')).toBeNull();
    expect(link).toHaveBeenCalledTimes(2);
  });
});

describe('when the session ends', () => {
  it('keeps what was written in a task, and it can be saved after signing in again', async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: CSV }));
    const title = await screen.findByLabelText(text.form.title);
    await user.clear(title);
    await user.type(title, 'Escrito a mano');
    const signIn = endSession();
    await user.click(screen.getByRole('button', { name: text.form.save }));
    await within(screen.getByRole('dialog')).findByText(/Tu sesión ha terminado/);
    loadAgain();
    await screen.findByText(text.load.signedOutTitle);
    expect(screen.getByLabelText<HTMLInputElement>(text.form.title).value).toBe('Escrito a mano');
    signIn();
    await user.click(screen.getByRole('button', { name: text.form.save }));
    await screen.findByRole('button', { name: 'Escrito a mano' });
    await waitFor(() => expect(screen.queryByText(text.load.signedOutTitle)).toBeNull());
  });

  it('keeps a new task', async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: text.board.newTask }));
    await user.type(screen.getByLabelText(text.form.title), 'Sin guardar');
    endSession();
    await user.click(screen.getByRole('button', { name: text.form.create }));
    await screen.findByText(text.load.signedOutTitle);
    expect(screen.getByLabelText<HTMLInputElement>(text.form.title).value).toBe('Sin guardar');
  });
});

it('does not return the focus to a moved card once the move is over', async () => {
  const user = userEvent.setup();
  const load = vi.spyOn(api, 'getBoard');
  await pickUp(user, CSV);
  await user.keyboard('{ArrowUp} ');
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(document.querySelector('[aria-busy]')).toBeNull());
  const grip = screen.getByRole('button', { name: text.card.drag(CSV) });
  expect(document.activeElement).toBe(grip);
  grip.blur();
  api.changeAsSomeoneElse(await taskId(BUOYS));
  loadAgain();
  await screen.findByRole('button', { name: `${BUOYS} (revisado)` });
  expect(document.activeElement).toBe(document.body);
});

it('says on each card when it was last updated', () => {
  // The demo data: the second card changed 94 minutes ago.
  const item = screen.getByRole('button', { name: CSV }).closest('li')!;
  const time = item.querySelector('time')!;
  expect(time.textContent).toContain('hace 1 h');
  expect(time.dateTime).toMatch(/^\d{4}-\d\d-\d\dT/);
});

describe('an assignee who left the team', () => {
  const refused = text.error.byCode('assignee_not_member');

  it('is not reported any more after choosing someone else', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'updateTask').mockRejectedValueOnce(new ApiError('assignee_not_member'));
    await user.click(screen.getByRole('button', { name: CSV }));
    const dialog = within(await screen.findByRole('dialog'));
    const assignee = await dialog.findByLabelText(text.form.assignee);
    await user.selectOptions(assignee, 'Nadia Benali');
    await user.click(dialog.getByRole('button', { name: text.form.save }));
    await dialog.findByText(refused);
    await user.selectOptions(assignee, 'Irene Salvatierra');
    expect(dialog.queryByText(refused)).toBeNull();
    expect(dialog.queryByRole('alert')).toBeNull();
  });

  it('nor when creating a task', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'createTask').mockRejectedValueOnce(new ApiError('assignee_not_member'));
    await user.click(screen.getByRole('button', { name: text.board.newTask }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText(text.form.title), 'Otra');
    const assignee = dialog.getByLabelText(text.form.assignee);
    await user.selectOptions(assignee, 'Nadia Benali');
    await user.click(dialog.getByRole('button', { name: text.form.create }));
    await dialog.findByText(refused);
    await user.selectOptions(assignee, 'Irene Salvatierra');
    expect(dialog.queryByText(refused)).toBeNull();
    expect(dialog.queryByRole('alert')).toBeNull();
  });
});

it('keeps saying why a move failed when the board can no longer be shown', async () => {
  const user = userEvent.setup();
  vi.spyOn(api, 'moveTask').mockRejectedValue(new ApiError('not_found'));
  vi.spyOn(api, 'getBoard').mockRejectedValue(new ApiError('not_found'));
  await user.click(screen.getByRole('button', { name: text.card.actions(CSV) }));
  await user.click(await screen.findByRole('menuitem', { name: text.menu.first }));
  await screen.findByText(text.load.projectMissingTitle);
  expect(screen.getByText(text.change.moveFailed(CSV))).toBeTruthy();
});
