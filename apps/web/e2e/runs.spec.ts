import { expect, type Page, test } from '@playwright/test';
import { DEMO_ORG_SLUG, DEMO_PROJECT_ID } from '../lib/api/memory/demo-data';
import { boardPath, paths } from '../lib/routes';
import { text } from '../lib/text';

const CSV = 'Exportar el parte diario en CSV';
const HISTORY = 'Migrar las lecturas históricas a la tabla particionada';
const WAVES = 'Elegir qué umbral de oleaje cierra la bocana';
const DIKE = 'Leer el sensor nuevo del dique sur';

const runOf = (page: Page, title: string) =>
  page
    .locator('[data-card]')
    .filter({ has: page.getByRole('button', { name: title, exact: true }) })
    .getByRole('group', { name: 'Ejecución' });
const simulate = (page: Page, name: string) =>
  page.getByLabel(text.simulated.scenario).selectOption({ label: name });
const open = async (page: Page, title: string) => {
  await page.getByRole('button', { name: title, exact: true }).click();
  return page.getByRole('dialog').getByRole('region', { name: 'Ejecuciones' });
};

test.describe('runs of a task', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(boardPath(DEMO_ORG_SLUG, DEMO_PROJECT_ID));
    await expect(runOf(page, DIKE)).toContainText('Requiere reconciliación');
    await expect(runOf(page, DIKE)).toContainText('Simulado');
  });

  test('asks for one after showing the exact text, and repeats a lost request without a second one', async ({
    page,
  }) => {
    // Set before opening the task: the panel is modal. It only affects the first change.
    await simulate(page, 'Se pierde la respuesta (1 vez)');
    const runs = await open(page, CSV);
    await runs.getByRole('button', { name: 'Pedir una ejecución' }).press('Enter');
    await expect(runs.getByLabel('Equipo')).toBeFocused();
    await expect(
      runs.getByRole('option', { name: /servidor-pruebas: sin conexión/ }),
    ).toBeDisabled();
    await runs.getByRole('button', { name: 'Revisar la petición' }).click();
    await expect(runs).toContainText('el ordenador de Irene Salvatierra');
    await expect(runs.getByRole('group', { name: 'Descripción' })).toContainText(CSV);
    await expect(runs).toContainText('no se iniciará ningún agente real');
    await runs.getByRole('button', { name: 'Iniciar agente' }).click();
    // It was made although the answer was lost: it shows up on its own, once.
    await expect(runs).toContainText('En cola');
    await expect(runs.getByText(/Anteriores/)).toHaveCount(0);
    await expect(runs.getByRole('button', { name: 'Pedir una ejecución' })).toHaveCount(0);
    await runs.getByRole('button', { name: 'Anular la petición' }).click();
    await runs.getByRole('alert').getByRole('button', { name: 'Anular la petición' }).click();
    await expect(runs).toContainText('Cancelada');
    await expect(runs.getByRole('button', { name: 'Pedir una ejecución' })).toBeVisible();
  });

  test('an uncertain one is never repeated: a person says which agent it is', async ({ page }) => {
    const runs = await open(page, DIKE);
    await expect(runs).toContainText('puede estar en marcha');
    await expect(runs.getByRole('button', { name: 'Pedir una ejecución' })).toHaveCount(0);
    await runs.getByRole('button', { name: 'Indicar su agente' }).click();
    await runs.getByRole('radio', { name: /Ha terminado/ }).check();
    await runs.getByRole('button', { name: 'Es este' }).click();
    await expect(runs.getByRole('heading', { name: 'Ejecuciones' })).toBeFocused();
    await expect(runs).toContainText('En marcha');
    await expect(page.getByRole('dialog').getByRole('region', { name: 'Agente' })).toContainText(
      'Ha terminado su turno',
    );
  });

  test('closing one warns that the agent does not stop', async ({ page }) => {
    const runs = await open(page, DIKE);
    await runs.getByRole('button', { name: 'Cerrar la ejecución' }).click();
    await expect(runs.getByRole('alert')).toContainText('el agente no se detiene');
    await runs.getByRole('alert').getByRole('button', { name: 'Falló' }).click();
    await expect(runs.getByRole('strong').first()).toHaveText('Falló');
    await expect(runOf(page, DIKE)).toHaveCount(0);
  });

  test('a launch shows up on its own, without asking for a person meanwhile', async ({ page }) => {
    await page.clock.install();
    await page.reload();
    const runs = await open(page, CSV);
    await runs.getByRole('button', { name: 'Pedir una ejecución' }).click();
    await runs.getByRole('button', { name: 'Revisar la petición' }).click();
    await runs.getByRole('button', { name: 'Iniciar agente' }).click();
    await expect(runs).toContainText('En cola');
    await page.clock.runFor(31_000);
    await expect(runs).toContainText('se espera a que aparezca');
    await expect(runs.getByText('Requiere reconciliación')).toHaveCount(0);
    await expect(runs.getByRole('button', { name: 'Indicar su agente' })).toBeVisible();
    await page.clock.runFor(31_000);
    await expect(runs).toContainText('En marcha');
    await expect(page.getByRole('dialog').getByRole('region', { name: 'Agente' })).toContainText(
      'Trabajando',
    );
  });

  test('a message is delivered, not answered, and a lost request is not sent twice', async ({
    page,
  }) => {
    await simulate(page, 'Se pierde la respuesta (1 vez)');
    const runs = await open(page, HISTORY);
    await runs.getByRole('button', { name: 'Enviar un mensaje' }).press('Enter');
    const message = runs.getByLabel('Mensaje para el agente');
    await expect(message).toBeFocused();
    await runs.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(runs).toContainText('Escribe un mensaje');
    await message.fill('Empieza por 2019.\nDespués, 2020.');
    await runs.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(runs.getByRole('alert')).toContainText('no se envía dos veces');
    await runs.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(message).toHaveCount(0);
    await expect(runs.getByRole('heading', { name: 'Ejecuciones' })).toBeFocused();
    await expect(runs.getByRole('listitem').filter({ hasText: 'Mensaje de' })).toHaveCount(1);
    await expect(runs).toContainText('entregado al agente. No significa que haya respondido');
  });

  test('stopping an agent is asked for after a warning, and does not end the run', async ({
    page,
  }) => {
    const runs = await open(page, HISTORY);
    await runs.getByRole('button', { name: 'Detener el agente' }).click();
    await expect(runs.getByRole('alert')).toContainText('La ejecución sigue abierta');
    await runs.getByRole('alert').getByRole('button', { name: 'Detener el agente' }).click();
    await expect(runs).toContainText('Petición de detenerlo de Irene Salvatierra');
    await expect(runs.getByRole('strong').first()).toHaveText('En marcha');
    await expect(page.getByRole('dialog').getByRole('region', { name: 'Agente' })).toContainText(
      'Ha terminado su turno',
    );
  });

  test('what an agent does not take is not offered, and says why', async ({ page }) => {
    const runs = await open(page, WAVES);
    await expect(runs).toContainText(
      'No puedes enviarle mensajes ni detenerlo desde aquí: la configuración local',
    );
    await expect(runs.getByRole('button', { name: 'Enviar un mensaje' })).toHaveCount(0);
    await expect(runs.getByRole('button', { name: 'Detener el agente' })).toHaveCount(0);
    await expect(runs.getByRole('button', { name: 'Cerrar la ejecución' })).toBeVisible();
  });

  test('a viewer sees it and why nothing can be done, on a narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await simulate(page, 'Rol de solo lectura');
    await expect(page.getByText('Tu rol en esta organización no permite')).toBeVisible();
    const runs = await open(page, DIKE);
    await expect(runs).toContainText('Requiere reconciliación');
    await expect(runs).toContainText('no permite pedir ni cerrar');
    await expect(runs.getByRole('button')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  });
});

test('the owner of a host gives and takes away grants, after a warning', async ({ page }) => {
  await page.goto(paths.hosts(DEMO_ORG_SLUG));
  const host = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'portatil-irene' }) });
  await expect(host).toContainText(
    'partes-marea: permite iniciar agentes, escribirles y detenerlos',
  );
  await host.getByText('Permisos de otras personas').click();
  await expect(host).toContainText('Aquí se ve, pero no se cambia');
  await expect(host).toContainText('Mateo Quiroga');

  await host.getByRole('button', { name: 'Dar permisos en «portatil-irene»' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Podrá ejecutar agentes en tu ordenador');
  await sheet.getByRole('button', { name: 'Guardar permisos' }).click();
  await expect(sheet).toContainText('Elige a quién le das permisos');
  await sheet.getByLabel('Persona').selectOption({ label: 'Nadia Benali' });
  const repository = sheet.getByRole('group', { name: 'partes-marea' });
  await repository.getByRole('checkbox', { name: 'Iniciar agentes' }).check();
  await sheet.getByRole('button', { name: 'Guardar permisos' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(host).toContainText('Nadia Benali');

  await host.getByRole('button', { name: 'Quitar los permisos de Mateo Quiroga' }).click();
  await expect(host.getByRole('alert')).toContainText('no se detienen');
  await host.getByRole('alert').getByRole('button', { name: 'Quitar' }).click();
  await expect(host.getByText('Mateo Quiroga')).toHaveCount(0);
});
