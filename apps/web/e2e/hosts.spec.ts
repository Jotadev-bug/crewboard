import { expect, type Page, test } from '@playwright/test';
import { DEMO_ORG_SLUG } from '../lib/api/memory/demo-data';
import { paths } from '../lib/routes';
import { text } from '../lib/text';

const simulate = (page: Page, name: string) =>
  page.getByLabel(text.simulated.scenario).selectOption({ label: name });
const host = (page: Page, label: string) =>
  page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: label }) });

test.beforeEach(async ({ page }) => {
  await page.goto(paths.hosts(DEMO_ORG_SLUG));
  await expect(host(page, 'portatil-irene')).toBeVisible();
});

test('tells apart online, offline and never seen, and labels what is simulated', async ({
  page,
}) => {
  await expect(page.getByRole('complementary', { name: 'Datos simulados' })).toBeVisible();
  await expect(host(page, 'portatil-irene')).toContainText('En línea · Última señal: ahora mismo');
  await expect(host(page, 'portatil-irene')).toContainText('Simulado');
  await expect(host(page, 'servidor-pruebas')).toContainText('Sin conexión · Última señal: hace 3');
  await expect(host(page, 'servidor-pruebas')).toContainText('No significa que sus agentes');
  await expect(host(page, 'sobremesa-nadia')).toContainText('Aún no ha enviado ninguna señal');
});

test('shows a pairing code with the steps, on a narrow screen too', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByRole('button', { name: 'Generar código' }).click();
  await expect(page.getByText('DEM0-DEM0-DEM0')).toBeVisible();
  await expect(page.getByText(`pair --server ${new URL(page.url()).origin}`)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Generar código' })).toBeVisible();
  await expect(page.getByText('DEM0-DEM0-DEM0')).toBeHidden();
});

test('revokes after warning that the agents keep running', async ({ page }) => {
  await page.getByRole('button', { name: 'Revocar «servidor-pruebas»' }).click();
  const warning = page.getByRole('alert').filter({ hasText: '¿Revocar «servidor-pruebas»?' });
  await expect(warning).toContainText('No detiene los agentes');
  await warning.getByRole('button', { name: 'Revocar' }).click();
  await expect(host(page, 'servidor-pruebas')).toHaveCount(0);
  await expect(host(page, 'portatil-irene')).toBeVisible();
});

test('a viewer sees the hosts and why nothing can be changed', async ({ page }) => {
  await simulate(page, 'Rol de solo lectura');
  await expect(page.getByText('no permite emparejar ni revocar')).toBeVisible();
  await expect(host(page, 'portatil-irene')).toBeVisible();
  await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);
});
