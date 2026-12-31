/* eslint-disable @typescript-eslint/no-explicit-any -- API answers are asserted here, not typed. */
// PROJECT.md §17 «Prueba de aceptación integral», walked through two browsers and two connectors.
// The agents are SIMULATED (adapter-mock): nothing here counts as an integration with Orca.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type Browser,
  chromium,
  expect,
  type Page,
  request as playwrightRequest,
  test,
} from '@playwright/test';
import { CANARY, createStack, databaseUrl, pg, sql } from './stack';

type Stack = Awaited<ReturnType<typeof createStack>>;
type Machine = Awaited<ReturnType<Stack['machine']>>;

interface Person {
  name: string;
  email: string;
  password: string;
  browser: Browser;
  page: Page;
}

let stack: Stack;
let ana: Person;
let pablo: Person;
let carla: Person;
let anaPc: Machine;
let pabloPc: Machine;

/** Org A (Ana and Pablo) and org B (Carla). */
const ids = {
  orgA: '',
  orgB: '',
  project: '',
  tasks: {} as Record<string, string>,
  hosts: {} as Record<string, string>,
};
const columns: Record<string, string> = {};
const SLUG = 'faro';
const password = () => randomBytes(12).toString('base64url');
const measured = (what: string, ms: number) => console.log(`    [medido] ${what}: ${ms} ms`);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  stack = await createStack();
});

test.afterAll(async () => {
  await Promise.all([ana, pablo, carla].map((person) => person?.browser.close()));
  await stack?.destroy();
});

async function person(name: string): Promise<Person> {
  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL: stack.origin, locale: 'es-ES' });
  context.setDefaultTimeout(15_000);
  return {
    name,
    email: `${name.toLowerCase()}@example.test`,
    password: password(),
    browser,
    page: await context.newPage(),
  };
}

async function api<T = any>(
  who: Person,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: object,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const response = await who.page.request.fetch(`${stack.origin}/api/v1${path}`, {
    method,
    headers: { ...(method !== 'GET' && { origin: stack.origin }), ...headers },
    ...(body && { data: { schemaVersion: 1, ...body } }),
  });
  const text = await response.text();
  return { status: response.status(), body: (text ? JSON.parse(text) : null) as T };
}

const org = (path: string, orgId = ids.orgA) => `/organizations/${orgId}${path}`;
const get = async <T = any>(who: Person, path: string) => {
  const reply = await api<T>(who, 'GET', org(path));
  expect(reply.status, path).toBe(200);
  return reply.body;
};
const code = (reply: { status: number; body: any }) =>
  `${reply.status} ${reply.body?.error?.code ?? ''}`.trim();

async function register(who: Person, link: string) {
  const { page } = who;
  await page.goto(link);
  await page.getByLabel('Tu nombre').fill(who.name);
  await page.getByLabel('Contraseña', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: 'Crear cuenta y unirme' }).click();
  await page.waitForURL(/\/org\//);
}

async function ownerLink(slug: string, name: string, email: string) {
  const out = await stack.operator(stack.database, [
    'create-organization',
    '--name',
    name,
    '--slug',
    slug,
    '--owner-email',
    email,
  ]);
  const link = out.match(/https?:\/\/\S+/)?.[0];
  expect(link, 'operator link').toBeTruthy();
  return link as string;
}

const orgIdOf = async (who: Person) =>
  (await api(who, 'GET', '/organizations')).body.organizations[0].id as string;

const boardUrl = () => `/org/${SLUG}/project/${ids.project}/board`;
const card = (page: Page, title: string) =>
  page
    .locator('[data-card]')
    .filter({ has: page.getByRole('button', { name: title, exact: true }) });
const openTask = async (page: Page, title: string, region: string) => {
  await page.getByRole('button', { name: title, exact: true }).click();
  return page.getByRole('dialog').getByRole('region', { name: region });
};
async function moveTo(who: Person, title: string, kind: string) {
  const { task: current } = await get(who, `/tasks/${ids.tasks[title]}`);
  return api(who, 'POST', org(`/tasks/${ids.tasks[title]}/move`), {
    expectedVersion: current.version,
    columnId: columns[kind],
    previousTaskId: null,
    nextTaskId: await get(who, `/projects/${ids.project}/board`).then(
      (board) =>
        board.tasks.find((t: any) => t.columnId === columns[kind] && t.id !== current.id)?.id ??
        null,
    ),
  });
}

const hostSessions = async (who: Person, host: string) =>
  (await get(who, `/sessions?hostId=${ids.hosts[host]}`)).sessions as any[];
const runsOf = async (who: Person, title: string) =>
  (await get(who, `/runs?taskId=${ids.tasks[title]}`)).runs as any[];
const launch = async (who: Person, title: string, host: string, repo: string, key: string) => {
  const { task: current } = await get(who, `/tasks/${ids.tasks[title]}`);
  return api(
    who,
    'POST',
    org(`/tasks/${ids.tasks[title]}/runs`),
    {
      expectedVersion: current.version,
      hostId: ids.hosts[host],
      adapterType: 'mock',
      repositoryRef: repo,
      agentType: 'codex',
    },
    { 'idempotency-key': key },
  );
};

const hostOf = async (who: Person, label: string) =>
  (await get(who, '/hosts')).hosts.find((host: any) => host.label === label);

test('1. distinct identities: invitation, no third party', async () => {
  [ana, pablo, carla] = await Promise.all([person('Ana'), person('Pablo'), person('Carla')]);
  await register(ana, await ownerLink(SLUG, 'Faro Norte', ana.email));
  ids.orgA = await orgIdOf(ana);

  await ana.page.goto(`/org/${SLUG}/settings/members`);
  await ana.page.getByLabel('Correo').fill(pablo.email);
  await ana.page.getByRole('button', { name: 'Invitar', exact: true }).click();
  const link = await ana.page.getByLabel('Enlace de invitación').inputValue();
  await register(pablo, link);
  expect(await orgIdOf(pablo)).toBe(ids.orgA);

  // The link works once.
  const stranger = await person('Extraño');
  await stranger.page.goto(link);
  await expect(stranger.page.getByText('Esta invitación no sirve')).toBeVisible();
  const anonymous = await playwrightRequest.newContext();
  expect((await anonymous.get(`${stack.origin}/api/v1${org('/members')}`)).status()).toBe(401);
  await anonymous.dispose();
  await stranger.browser.close();

  await register(carla, await ownerLink('otra', 'Otra Cofradía', carla.email));
  ids.orgB = await orgIdOf(carla);
  expect(ids.orgB).not.toBe(ids.orgA);
  expect(code(await api(carla, 'GET', org('/members')))).toBe('404 not_found');
  const members = await get(ana, '/members');
  expect(members.members.map((m: any) => m.displayName).sort()).toEqual(['Ana', 'Pablo']);
});

test('setup: project, columns and tasks', async () => {
  const created = await api(ana, 'POST', org('/projects'), { name: 'Partes' });
  expect(created.status).toBe(201);
  ids.project = created.body.project.id;
  for (const column of created.body.columns) columns[column.kind] ??= column.id;
  for (const title of ['Vinculada', 'Lanzada', 'Incierta', 'Revisada']) {
    const reply = await api(ana, 'POST', org(`/projects/${ids.project}/tasks`), { title });
    expect(reply.status).toBe(201);
    ids.tasks[title] = reply.body.task.id;
  }
  await Promise.all([ana.page.goto(boardUrl()), pablo.page.goto(boardUrl())]);
  await expect(card(pablo.page, 'Vinculada')).toBeVisible();
});

test('2. each one pairs their own host, from the web', async () => {
  anaPc = await stack.machine('pc-ana');
  pabloPc = await stack.machine('pc-pablo');
  for (const [who, pc, repo] of [
    [ana, anaPc, 'repo-ana'],
    [pablo, pabloPc, 'repo-pablo'],
  ] as const) {
    await who.page.goto(`/org/${SLUG}/hosts`);
    await who.page.getByRole('button', { name: 'Generar código' }).click();
    const pairing = (await who.page.locator('p.font-mono').textContent()) as string;
    const paired = await pc.cli(
      ['pair', '--server', stack.origin, '--label', pc.name],
      `${pairing}\n`,
    );
    expect(paired.code, paired.output).toBe(0);
    expect(paired.output).toContain(`as a host of ${who.name}`);
    // The code is spent.
    const again = await stack.machine(`${pc.name}-again`);
    const second = await again.cli(['pair', '--server', stack.origin], `${pairing}\n`);
    expect(second.code, second.output).toBe(1);

    for (const args of [
      ['repositories', 'add', pc.repository, '--ref', repo],
      [
        'control',
        repo,
        '--allow',
        'launch_agent,send_message,cancel_agent',
        '--agents',
        'claude,codex',
      ],
      ['control', '--max-agents', '10'],
    ]) {
      const result = await pc.cli(args);
      expect(result.code, result.output).toBe(0);
    }
    // Monitor by default, even with a control policy written.
    await pc.connect();
  }
  await expect
    .poll(async () => (await get(ana, '/hosts')).hosts.map((h: any) => `${h.status} ${h.mode}`))
    .toEqual(['online monitor', 'online monitor']);
  for (const host of (await get(ana, '/hosts')).hosts) ids.hosts[host.label] = host.id;

  await ana.page.reload();
  await expect(ana.page.getByText('pc-pablo').first()).toBeVisible();
  await expect(ana.page.getByText('Simulado').first()).toBeVisible();
});

test('3. two distinct sessions (simulated) and one linked to a task', async () => {
  await expect.poll(async () => (await hostSessions(ana, 'pc-ana')).length).toBe(1);
  await expect.poll(async () => (await hostSessions(ana, 'pc-pablo')).length).toBe(1);
  const [mine] = await hostSessions(ana, 'pc-ana');
  const [theirs] = await hostSessions(ana, 'pc-pablo');
  expect(mine.id).not.toBe(theirs.id);
  // Only the owner of the host links its sessions.
  expect(
    code(await api(ana, 'PUT', org(`/tasks/${ids.tasks['Vinculada']}/sessions/${theirs.id}`))),
  ).toBe('403 forbidden');

  await Promise.all([ana.page.goto(boardUrl()), pablo.page.goto(boardUrl())]);
  await expect(card(pablo.page, 'Vinculada')).toBeVisible();
  const agent = await openTask(ana.page, 'Vinculada', 'Agente');
  await agent.getByRole('button', { name: 'Vincular un agente' }).click();
  await agent.getByLabel('Equipo').selectOption(ids.hosts['pc-ana'] as string);
  await agent.getByRole('radio').first().check();
  const linkedAt = Date.now();
  await agent.getByRole('button', { name: 'Vincular', exact: true }).click();
  const seen = card(pablo.page, 'Vinculada').getByRole('group', { name: 'Agente vinculado' });
  await expect(seen).toContainText('claude en pc-ana');
  measured('vínculo de Ana visible para Pablo (incluye su clic)', Date.now() - linkedAt);
  await expect(seen).toContainText('Simulado');
  await ana.page.keyboard.press('Escape');
});

test('4. the other one sees the change within the latency target', async () => {
  const times: number[] = [];
  let title = 'Revisada';
  for (let i = 1; i <= 10; i += 1) {
    const { task: current } = await get(ana, `/tasks/${ids.tasks['Revisada']}`);
    const next = `Revisada ${i}`;
    const reply = await api(ana, 'PATCH', org(`/tasks/${current.id}`), {
      expectedVersion: current.version,
      title: next,
    });
    expect(reply.status).toBe(200);
    const accepted = Date.now();
    await expect(card(pablo.page, next)).toBeVisible();
    times.push(Date.now() - accepted);
    title = next;
  }
  ids.tasks[title] = ids.tasks['Revisada'] as string;
  measured(
    `10 cambios vistos en el otro navegador, máximo (${times.join(', ')})`,
    Math.max(...times),
  );
  expect(Math.max(...times)).toBeLessThanOrEqual(2_000);

  // What happens while a browser is offline is recovered when it comes back.
  await pablo.page.context().setOffline(true);
  const { task: current } = await get(ana, `/tasks/${ids.tasks['Revisada']}`);
  await api(ana, 'PATCH', org(`/tasks/${current.id}`), {
    expectedVersion: current.version,
    title: 'Revisada',
  });
  await pablo.page.context().setOffline(false);
  await expect(card(pablo.page, 'Revisada')).toBeVisible();

  const changedAt = Date.now();
  await anaPc.scenario({
    sessions: [
      {
        externalId: 'mock-repo-ana',
        kind: 'chat',
        agentType: 'claude',
        state: 'waiting_input',
        repositoryRef: 'repo-ana',
      },
    ],
  });
  await expect(card(pablo.page, 'Vinculada')).toContainText('Pide una respuesta');
  const discovered = Date.now() - changedAt;
  measured('cambio de estado del agente simulado visible para Pablo', discovered);
  expect(discovered).toBeLessThanOrEqual(7_000);
});

test('5. a disconnected host shows how old the data is; reconnecting duplicates nothing', async () => {
  const before = await hostSessions(ana, 'pc-ana');
  await anaPc.disconnect();
  const seen = card(pablo.page, 'Vinculada').getByRole('group', { name: 'Agente vinculado' });
  const lostAt = Date.now();
  await expect(seen).toContainText('Último conocido:', { timeout: 60_000 });
  measured('host caído marcado como antiguo (umbral 30 s)', Date.now() - lostAt);
  await expect(seen).toContainText('Equipo sin conexión');
  await expect(seen).toContainText('Pide una respuesta');
  // Disconnected is not stopped, nor is it an empty inventory.
  expect((await hostSessions(ana, 'pc-ana')).map((s) => s.id)).toEqual(before.map((s) => s.id));

  await anaPc.connect();
  await expect(seen).not.toContainText('Último conocido:', { timeout: 30_000 });
  expect((await hostSessions(ana, 'pc-ana')).map((s) => s.id)).toEqual(before.map((s) => s.id));

  // An inventory that cannot be read is not an empty list either.
  await anaPc.scenario({ unavailable: 'runtime_unreachable' });
  await expect(seen).toContainText('Herramienta no disponible', { timeout: 30_000 });
  expect((await hostSessions(ana, 'pc-ana')).map((s) => s.id)).toEqual(before.map((s) => s.id));
  await anaPc.scenario({});
  await expect(seen).not.toContainText('Último conocido:', { timeout: 30_000 });
});

test('6. remote control needs the backend and the machine to allow it', async () => {
  // Monitor: not even the owner.
  const monitor = await launch(ana, 'Lanzada', 'pc-ana', 'repo-ana', randomUUID());
  expect([409, 422]).toContain(monitor.status);
  console.log(`    [observado] lanzar en modo monitor: ${code(monitor)}`);

  await anaPc.connect(['--control']);
  await expect.poll(async () => (await hostOf(ana, 'pc-ana')).mode).toBe('control');
  await expect.poll(async () => (await hostOf(ana, 'pc-ana')).status).toBe('online');

  // Without a grant, another member cannot, whatever the machine allows.
  expect(code(await launch(pablo, 'Lanzada', 'pc-ana', 'repo-ana', randomUUID()))).toBe(
    '403 forbidden',
  );
  const pabloId = (await get(ana, '/members')).members.find(
    (m: any) => m.displayName === 'Pablo',
  ).userId;
  // Only the owner of the host gives grants.
  expect(
    code(
      await api(pablo, 'PUT', org(`/hosts/${ids.hosts['pc-ana']}/grants/${pabloId}`), {
        grants: [{ repositoryRef: 'repo-ana', allowed: ['launch_agent'] }],
      }),
    ),
  ).toBe('403 forbidden');
  expect(
    (
      await api(ana, 'PUT', org(`/hosts/${ids.hosts['pc-ana']}/grants/${pabloId}`), {
        grants: [{ repositoryRef: 'repo-ana', allowed: ['launch_agent', 'send_message'] }],
      })
    ).status,
  ).toBe(204);

  // The local policy wins: taken away on the machine, with the server still allowing it.
  expect((await anaPc.cli(['control', 'repo-ana', '--off'])).code).toBe(0);
  const refused = await launch(pablo, 'Lanzada', 'pc-ana', 'repo-ana', randomUUID());
  if (refused.status === 202) {
    await expect.poll(async () => (await runsOf(pablo, 'Lanzada'))[0]?.state).toBe('REJECTED');
  }
  console.log(`    [observado] orden tras «control --off»: ${code(refused)}`);
  expect(await hostSessions(ana, 'pc-ana')).toHaveLength(1);

  expect(
    (
      await anaPc.cli([
        'control',
        'repo-ana',
        '--allow',
        'launch_agent,send_message,cancel_agent',
        '--agents',
        'claude,codex',
      ])
    ).code,
  ).toBe(0);
  await anaPc.connect(['--control']);
  await expect
    .poll(async () => (await hostOf(ana, 'pc-ana')).control.length, { timeout: 30_000 })
    .toBe(1);
});

test('7. a launch from the web; a repeated order creates no second attempt', async () => {
  await pablo.page.reload();
  const runs = await openTask(pablo.page, 'Lanzada', 'Ejecuciones');
  await runs.getByRole('button', { name: 'Pedir una ejecución' }).click();
  await runs.getByLabel('Equipo').selectOption(ids.hosts['pc-ana'] as string);
  await runs.getByRole('button', { name: 'Revisar la petición' }).click();
  await expect(runs).toContainText('el ordenador de Ana');
  await expect(runs).toContainText('no se iniciará ningún agente real');
  await runs.getByRole('button', { name: 'Iniciar agente' }).click();
  await expect(runs).toContainText('En marcha', { timeout: 30_000 });
  await pablo.page.keyboard.press('Escape');
  await expect.poll(async () => (await hostSessions(ana, 'pc-ana')).length).toBe(2);

  // Same key twice: same run. Another key while it is open: refused.
  const [launched] = await runsOf(pablo, 'Lanzada');
  const second = await launch(pablo, 'Lanzada', 'pc-ana', 'repo-ana', randomUUID());
  expect(code(second)).toBe('409 active_run_exists');
  const message = () =>
    api(
      pablo,
      'POST',
      org(`/runs/${launched.id}/messages`),
      { message: 'Añade una prueba' },
      { 'idempotency-key': 'acceptance-message-000001' },
    );
  const first = await message();
  expect(first.status, code(first)).toBe(202);
  expect((await message()).status).toBe(202);
  const detail = (await get(pablo, `/runs/${launched.id}`)).run;
  expect(detail.commands.filter((c: any) => c.kind === 'send_message')).toHaveLength(1);
  // Cancelling was not granted to him.
  expect(
    code(
      await api(pablo, 'POST', org(`/runs/${launched.id}/cancel`), undefined, {
        'idempotency-key': randomUUID(),
      }),
    ),
  ).toBe('403 forbidden');
  expect(await hostSessions(ana, 'pc-ana')).toHaveLength(2);
});

test('8. no confirmation means UNKNOWN, and it is never launched again', async () => {
  await anaPc.scenario({ launchOutcome: 'unknown' });
  await expect.poll(async () => (await hostOf(ana, 'pc-ana')).status).toBe('online');
  // The scenario is read with the inventory.
  await ana.page.waitForTimeout(16_000);
  const key = randomUUID();
  const reply = await launch(ana, 'Incierta', 'pc-ana', 'repo-ana', key);
  expect(reply.status, code(reply)).toBe(202);
  await expect
    .poll(async () => (await runsOf(ana, 'Incierta'))[0]?.state, { timeout: 30_000 })
    .toBe('UNKNOWN');
  await expect(card(pablo.page, 'Incierta')).toContainText('Requiere reconciliación');

  // Restarting the connector does not repeat it, nor does asking again with the same key.
  await anaPc.connect(['--control']);
  await ana.page.waitForTimeout(20_000);
  const again = await launch(ana, 'Incierta', 'pc-ana', 'repo-ana', key);
  expect(again.status, code(again)).toBe(202);
  expect(code(await launch(ana, 'Incierta', 'pc-ana', 'repo-ana', randomUUID()))).toBe(
    '409 active_run_exists',
  );
  const all = await runsOf(ana, 'Incierta');
  expect(all).toHaveLength(1);
  expect(all[0].state).toBe('UNKNOWN');
  const detail = (await get(ana, `/runs/${all[0].id}`)).run;
  expect(detail.commands.map((c: any) => `${c.kind} ${c.state}`)).toEqual(['launch_agent unknown']);
  // Includes the ones that the host no longer lists: the simulated agents die with the process.
  console.log(
    `    [observado] sesiones de pc-ana tras reiniciar: ${(await hostSessions(ana, 'pc-ana')).length}`,
  );

  // A person settles it. It stops nothing.
  const closed = await api(ana, 'POST', org(`/runs/${all[0].id}/close`), { outcome: 'FAILED' });
  expect(closed.status, code(closed)).toBe(200);
  await anaPc.scenario({});
});

test('9. a pull request is linked and only a person completes the task', async () => {
  const added = await api(ana, 'POST', org(`/projects/${ids.project}/repositories`), {
    canonicalRemote: 'github.com/acme/demo',
  });
  expect(added.status, code(added)).toBe(200);
  const repository = added.body.repository.id as string;

  await pablo.page.goto(boardUrl());
  let review = await openTask(pablo.page, 'Revisada', 'Revisión y Git');
  await review.getByRole('button', { name: 'Añadir una referencia' }).click();
  await review
    .getByLabel('Enlace del pull request')
    .fill('https://github.com/acme/demo/pull/7/files?token=do-not-keep');
  await review.getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(review.getByRole('link', { name: /acme\/demo #7/ })).toBeVisible();

  // Closed while the task moves: with it open, the web asks to decide again.
  await pablo.page.keyboard.press('Escape');
  // No shortcut to Done.
  expect((await moveTo(pablo, 'Revisada', 'Done')).status).toBe(422);
  for (const kind of ['Ready', 'InProgress', 'InReview']) {
    expect((await moveTo(pablo, 'Revisada', kind)).status, kind).toBe(200);
  }

  await expect(
    pablo.page.getByRole('region', { name: /^En revisión/ }).getByRole('button', {
      name: 'Revisada',
      exact: true,
    }),
  ).toBeVisible();
  review = await openTask(pablo.page, 'Revisada', 'Revisión y Git');

  // A delivery signed like GitHub does (a fixture: not sent by GitHub).
  const { webhook } = await get(ana, `/projects/${ids.project}/repositories/${repository}/webhook`);
  const body = JSON.stringify({
    repository: { full_name: 'acme/demo' },
    pull_request: {
      number: 7,
      state: 'closed',
      merged: true,
      updated_at: new Date().toISOString(),
    },
  });
  const deliver = (secret: string) =>
    ana.page.request.post(`${stack.origin}/api/v1/webhooks/github/${repository}`, {
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': randomUUID(),
        'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
      },
      data: body,
    });
  expect((await deliver('wrong')).status()).toBe(401);
  expect((await deliver(webhook.secret)).status()).toBe(204);
  expect((await deliver(webhook.secret)).status()).toBe(204);
  await expect(review).toContainText('Integrado según GitHub');
  await expect(review).toContainText('Nadie la ha revisado todavía');
  expect((await get(ana, `/projects/${ids.project}/board`)).tasks).toContainEqual(
    expect.objectContaining({ id: ids.tasks['Revisada'], columnId: columns['InReview'] }),
  );

  await review.getByRole('button', { name: 'Aceptar' }).click();
  await expect(review).toContainText('Aceptada por Pablo');
  await pablo.page.keyboard.press('Escape');
  await ana.page.goto(boardUrl());
  review = await openTask(ana.page, 'Revisada', 'Revisión y Git');
  await expect(review).toContainText('Aceptada por Pablo');
  await ana.page.keyboard.press('Escape');
});

test('10. two organizations see nothing of each other', async () => {
  const [session] = await hostSessions(ana, 'pc-ana');
  const [runOfA] = await runsOf(ana, 'Lanzada');
  const mine = await api(carla, 'POST', org('/projects', ids.orgB), { name: 'Propio' });
  expect(mine.status).toBe(201);
  const reads = [
    '/members',
    '/invitations',
    '/projects',
    `/projects/${ids.project}/board`,
    `/projects/${ids.project}/repositories`,
    `/tasks/${ids.tasks['Revisada']}`,
    `/tasks/${ids.tasks['Revisada']}/comments`,
    `/tasks/${ids.tasks['Revisada']}/review`,
    '/hosts',
    `/hosts/${ids.hosts['pc-ana']}/grants`,
    '/sessions',
    `/runs/${runOfA.id}`,
    '/events',
  ];
  for (const path of reads) {
    expect(code(await api(carla, 'GET', org(path))), path).toBe('404 not_found');
  }
  // Her own organization with identifiers of the other one.
  const foreign = [
    `/projects/${ids.project}/board`,
    `/tasks/${ids.tasks['Revisada']}`,
    `/hosts/${ids.hosts['pc-ana']}/grants`,
    `/runs/${runOfA.id}`,
  ];
  for (const path of foreign) {
    expect(code(await api(carla, 'GET', org(path, ids.orgB))), path).toBe('404 not_found');
  }
  expect(
    code(
      await api(
        carla,
        'PUT',
        org(`/tasks/${ids.tasks['Vinculada']}/sessions/${session.id}`, ids.orgB),
      ),
    ),
  ).toBe('404 not_found');
  expect((await api(carla, 'GET', org('/sessions', ids.orgB))).body.sessions).toEqual([]);
  expect((await api(carla, 'GET', org('/hosts', ids.orgB))).body.hosts).toEqual([]);
  await carla.page.goto(boardUrl());
  await expect(carla.page.getByText('No encontramos esta organización')).toBeVisible();
});

test('11. nothing of the machines that should not leave is stored', async () => {
  const dump = await pg('pg_dump', ['--data-only', '--inserts', databaseUrl(stack.database)]);
  const credentials = await Promise.all(
    [anaPc, pabloPc].map(async (pc) =>
      JSON.parse(await readFile(join(pc.home, 'credentials.json'), 'utf8')),
    ),
  );
  const forbidden: Record<string, string> = {
    'AI credential in the environment': CANARY,
    AUTH_SECRET: stack.secrets.auth,
    'webhook key': stack.secrets.webhook,
    'password of Ana': ana.password,
    'password of Pablo': pablo.password,
    'device token of Ana': credentials[0].deviceToken,
    'device token of Pablo': credentials[1].deviceToken,
    'folder of a repository': 'private-checkout',
    'query of a pull request link': 'do-not-keep',
  };
  for (const [what, value] of Object.entries(forbidden)) {
    expect(value, what).toBeTruthy();
    expect(dump.includes(value), what).toBe(false);
  }
  // The dump does hold what it should, so the absences above mean something.
  expect(dump).toContain('pc-ana');
  expect(dump).toContain('repo-ana');
  const columnsLike = await sql(
    stack.database,
    `SELECT table_name || '.' || column_name FROM information_schema.columns
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        AND column_name ~* '(transcript|terminal|scrollback|conversation|prompt|env)'`,
  );
  expect(columnsLike).toBe('');
});

test('12. backup and restore with pg_dump and pg_restore', async () => {
  const counts = (database: string) =>
    sql(
      database,
      `SELECT n.nspname || '.' || c.relname || '=' ||
         (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname,
           c.relname), false, true, '')))[1]::text
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`,
    );
  const objects = (database: string) =>
    sql(
      database,
      `SELECT 'constraints=' || count(*) FROM pg_constraint UNION ALL
       SELECT 'indexes=' || count(*) FROM pg_indexes UNION ALL
       SELECT 'triggers=' || count(*) FROM pg_trigger`,
    );

  await stack.stopApi();
  await Promise.all([anaPc.disconnect(), pabloPc.connect()]);
  const file = join(stack.folder, 'backup.dump');
  await pg('pg_dump', ['--format=custom', `--file=${file}`, databaseUrl(stack.database)]);
  expect((await stat(file)).size).toBeGreaterThan(10_000);
  await sql('postgres', `CREATE DATABASE ${stack.restored}`);
  await pg('pg_restore', ['--exit-on-error', `--dbname=${databaseUrl(stack.restored)}`, file]);
  expect(await counts(stack.restored)).toBe(await counts(stack.database));
  expect(await objects(stack.restored)).toBe(await objects(stack.database));

  // The restored copy serves the same board.
  await stack.startApi(stack.restored);
  const board = await get(ana, `/projects/${ids.project}/board`);
  expect(board.tasks).toHaveLength(4);

  // What docs tell the operator to run after a restore.
  await stack.stopApi();
  await stack.operator(stack.restored, ['revoke-all-sessions']);
  await stack.operator(stack.restored, ['revoke-all-hosts']);
  await stack.startApi(stack.restored);
  expect((await api(ana, 'GET', '/me')).status).toBe(401);
  await expect.poll(() => pabloPc.connector()?.child.exitCode, { timeout: 60_000 }).not.toBeNull();
  expect(pabloPc.connector()?.child.exitCode).toBe(1);

  await ana.page.goto('/login');
  await ana.page.getByLabel('Correo').fill(ana.email);
  await ana.page.getByLabel('Contraseña', { exact: true }).fill(ana.password);
  await ana.page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await ana.page.waitForURL((url) => !url.pathname.startsWith('/login'));
  await ana.page.goto(boardUrl());
  await expect(card(ana.page, 'Vinculada')).toBeVisible();

  // Back to the original database for the last step.
  await stack.startApi(stack.database);
});

test('13. each one revokes their own host', async () => {
  for (const who of [ana, pablo]) {
    await who.page.goto('/login');
    await who.page.context().clearCookies();
    await who.page.goto('/login');
    await who.page.getByLabel('Correo').fill(who.email);
    await who.page.getByLabel('Contraseña', { exact: true }).fill(who.password);
    await who.page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await who.page.waitForURL((url) => !url.pathname.startsWith('/login'));
  }
  await anaPc.connect();
  await pabloPc.connect();
  await expect
    .poll(async () => (await get(ana, '/hosts')).hosts.map((h: any) => h.status))
    .toEqual(['online', 'online']);

  // A member does not revoke the host of another.
  expect(code(await api(pablo, 'POST', org(`/hosts/${ids.hosts['pc-ana']}/revoke`)))).toBe(
    '403 forbidden',
  );
  await pablo.page.goto(`/org/${SLUG}/hosts`);
  await expect(pablo.page.getByRole('button', { name: 'Revocar «pc-ana»' })).toHaveCount(0);
  await pablo.page.getByRole('button', { name: 'Revocar «pc-pablo»' }).click();
  await pablo.page.getByRole('button', { name: 'Revocar', exact: true }).click();
  await expect.poll(() => pabloPc.connector()?.child.exitCode, { timeout: 60_000 }).toBe(1);
  expect((await get(ana, '/hosts')).hosts.map((h: any) => h.label)).toEqual(['pc-ana']);

  await anaPc.disconnect();
  const unpaired = await anaPc.cli(['unpair']);
  expect(unpaired.code, unpaired.output).toBe(0);
  expect((await get(ana, '/hosts')).hosts).toEqual([]);

  // Out of the organization, out of everything.
  const pabloId = (await get(ana, '/members')).members.find(
    (m: any) => m.displayName === 'Pablo',
  ).userId;
  await pablo.page.goto(boardUrl());
  await expect(card(pablo.page, 'Vinculada')).toBeVisible();
  const removed = await api(ana, 'POST', org(`/members/${pabloId}/remove`), {
    reassignTasksTo: null,
  });
  expect(removed.status, code(removed)).toBe(204);
  expect(code(await api(pablo, 'GET', org(`/projects/${ids.project}/board`)))).toBe(
    '404 not_found',
  );
  await expect(card(pablo.page, 'Vinculada')).toHaveCount(0, { timeout: 30_000 });
});
