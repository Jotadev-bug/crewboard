import { expect, type Page, test } from '@playwright/test';
import { DEMO_ORG_SLUG, DEMO_PROJECT_ID } from '../lib/api/memory/demo-data';
import { boardPath } from '../lib/routes';
import { text } from '../lib/text';

const CSV = 'Exportar el parte diario en CSV';
const RETRY = 'Reintentar el envío del parte si falla el correo';

const card = (page: Page, title: string) =>
  page
    .locator('[data-card]')
    .filter({ has: page.getByRole('button', { name: title, exact: true }) });
const agentOf = (page: Page, title: string) =>
  card(page, title).getByRole('group', { name: 'Agente vinculado' });

test.beforeEach(async ({ page }) => {
  await page.goto(boardPath(DEMO_ORG_SLUG, DEMO_PROJECT_ID));
  await expect(agentOf(page, RETRY)).toBeVisible();
});

test('the card tells the present state from the last known one, and labels the simulated', async ({
  page,
}) => {
  const working = agentOf(page, 'Migrar las lecturas históricas a la tabla particionada');
  await expect(working).toContainText('Trabajando');
  await expect(working).toContainText('claude en portatil-irene');
  await expect(working).toContainText('Simulado');
  await expect(working).not.toContainText('Último conocido');
  await expect(agentOf(page, RETRY)).toContainText('Último conocido: Trabajando');
  await expect(agentOf(page, RETRY)).toContainText('Equipo sin conexión, hace 3 h');
  await expect(card(page, CSV).getByRole('group')).toHaveCount(0);
});

test('links with the keyboard and unlinks, without closing the task', async ({ page }) => {
  await page.getByRole('button', { name: CSV, exact: true }).click();
  const agent = page.getByRole('dialog').getByRole('region', { name: 'Agente' });
  await agent.getByRole('button', { name: 'Vincular un agente' }).press('Enter');
  await expect(agent.getByLabel('Equipo')).toBeFocused();
  await expect(agent.getByRole('radio', { name: /Trabajando/ })).toBeDisabled();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(agent.getByRole('radio', { name: /Ha terminado/ })).toBeChecked();
  // It must not save and close the form.
  await page.keyboard.press('Enter');
  await agent.getByRole('button', { name: 'Vincular', exact: true }).press('Enter');
  await expect(agent.getByRole('heading', { name: 'Agente' })).toBeFocused();
  await expect(agent).toContainText('No significa que la tarea esté hecha');
  await expect(agentOf(page, CSV)).toContainText('Ha terminado su turno');
  await agent.getByRole('button', { name: 'Desvincular' }).click();
  await expect(agent.getByRole('alert')).toContainText('El agente no se detiene');
  await agent.getByRole('alert').getByRole('button', { name: 'Desvincular' }).click();
  await expect(agent).toContainText('Ningún agente vinculado');
  await expect(agentOf(page, CSV)).toHaveCount(0);
});

test('a viewer sees the agent and why it cannot be changed, on a narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByLabel(text.simulated.scenario).selectOption({ label: 'Rol de solo lectura' });
  await expect(page.getByText('Tu rol en esta organización no permite')).toBeVisible();
  await page.getByRole('button', { name: RETRY, exact: true }).click();
  const agent = page.getByRole('dialog').getByRole('region', { name: 'Agente' });
  await expect(agent).toContainText('No significa que el agente se haya detenido');
  await expect(agent).toContainText('no permite vincular');
  await expect(agent.getByRole('button')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});
