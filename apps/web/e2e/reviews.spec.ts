import { expect, type Page, test } from '@playwright/test';
import { DEMO_ORG_SLUG, DEMO_PROJECT_ID } from '../lib/api/memory/demo-data';
import { boardPath, paths } from '../lib/routes';
import { text } from '../lib/text';

const MAIL = 'Reintentar el envío del parte si falla el correo';
const CLOCK = 'Quitar la dependencia de la hora local del servidor';

const simulate = (page: Page, name: string) =>
  page.getByLabel(text.simulated.scenario).selectOption({ label: name });
const open = async (page: Page, title: string) => {
  await page.getByRole('button', { name: title, exact: true }).click();
  return page.getByRole('dialog').getByRole('region', { name: 'Revisión y Git' });
};

test.describe('the review of a task', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(boardPath(DEMO_ORG_SLUG, DEMO_PROJECT_ID));
  });

  test('a merged pull request does not accept it: a person does, once', async ({ page }) => {
    const review = await open(page, MAIL);
    await expect(review).toContainText('Integrado según GitHub');
    await expect(review).toContainText('Nadie la ha revisado todavía');
    const link = review.getByRole('link', {
      name: /github\.example\/faro-norte\/partes-marea #41/,
    });
    await expect(link).toHaveAttribute(
      'href',
      'https://github.example/faro-norte/partes-marea/pull/41',
    );
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    const description = page.getByRole('dialog').getByLabel('Descripción');
    await description.fill('Sin guardar');
    await review.getByRole('button', { name: 'Aceptar' }).press('Enter');
    await expect(review).toContainText('Aceptada por Irene Salvatierra');
    await expect(review.getByRole('heading', { name: 'Revisión y Git' })).toBeFocused();
    await expect(review.getByRole('button', { name: 'Aceptar' })).toHaveCount(0);
    // What was being written can still be saved.
    await expect(description).toHaveValue('Sin guardar');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(
      page
        .getByRole('region', { name: /^Hecha/ })
        .getByRole('listitem')
        .last(),
    ).toContainText(MAIL);
  });

  test('asks again if someone changed the task meanwhile', async ({ page }) => {
    await simulate(page, 'Otra persona se adelanta (1 vez)');
    const review = await open(page, CLOCK);
    await expect(review).toContainText('Cambios pedidos por Mateo Quiroga');
    await expect(review).toContainText('Estado desconocido');
    await review.getByRole('button', { name: 'Aceptar' }).click();
    await expect(review.getByRole('alert')).toContainText('no se ha guardado tu decisión');
    await expect(page.getByRole('dialog').getByLabel('Título')).toHaveValue(/\(revisado\)$/);
    await review.getByRole('button', { name: 'Aceptar' }).click();
    await expect(review).toContainText('Aceptada por Irene Salvatierra');
  });

  test('of a link, only the repository and the number leave the page', async ({ page }) => {
    const review = await open(page, CLOCK);
    await review.getByRole('button', { name: 'Añadir una referencia' }).click();
    const field = review.getByLabel('Enlace del pull request');
    await field.fill('javascript:alert(1)');
    await field.press('Enter');
    await expect(review).toContainText('Pega un enlace como');
    await field.fill('https://evil.example/faro-norte/partes-marea/pull/7');
    await field.press('Enter');
    await expect(review).toContainText('no está entre los repositorios de este proyecto');
    await field.fill('https://github.example/faro-norte/partes-marea/pull/7/files?token=secret#x');
    await expect(review).toContainText('Se guardará github.example/faro-norte/partes-marea #7');
    await field.press('Enter');
    await expect(review.getByRole('link', { name: /partes-marea #7/ })).toHaveAttribute(
      'href',
      'https://github.example/faro-norte/partes-marea/pull/7',
    );

    await review.getByRole('button', { name: 'Añadir una referencia' }).click();
    await review.getByLabel('Tipo').selectOption({ label: 'Rama' });
    await review.getByLabel('Nombre de la rama').fill('fix/hora');
    await review.getByRole('button', { name: 'Añadir', exact: true }).click();
    await expect(review.getByRole('link', { name: /fix\/hora/ })).toBeVisible();
    await review.getByRole('button', { name: 'Quitar fix/hora' }).click();
    await expect(review.getByRole('link', { name: /fix\/hora/ })).toHaveCount(0);
  });

  test('a viewer only reads, on a narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await simulate(page, 'Rol de solo lectura');
    await expect(page.getByText('Tu rol en esta organización no permite')).toBeVisible();
    const review = await open(page, MAIL);
    await expect(review.getByRole('link')).toHaveCount(3);
    await expect(review.getByRole('button')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  });
});

test('an admin registers repositories and sees the data of their webhook on asking', async ({
  page,
}) => {
  await page.goto(paths.projectSettings(DEMO_ORG_SLUG, DEMO_PROJECT_ID));
  const field = page.getByLabel('Repositorio', { exact: true });
  await field.fill('una cosa');
  await field.press('Enter');
  await expect(page.getByText('Escribe servidor/organización/repositorio')).toBeVisible();
  await field.fill('https://github.example/Faro-Norte/web.git');
  await field.press('Enter');
  await expect(page.getByText('github.example/faro-norte/web añadido')).toBeVisible();
  await page.getByRole('button', { name: 'Borrar github.example/faro-norte/web' }).click();
  await expect(page.getByText('github.example/faro-norte/web borrado')).toBeVisible();
  await page.getByRole('button', { name: 'Borrar github.example/faro-norte/partes-marea' }).click();
  await expect(page.getByText('no se puede borrar')).toBeVisible();

  await expect(page.getByLabel('Secret', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /^Ver el webhook de .*partes-marea/ }).click();
  await expect(page.getByLabel('Secret', { exact: true })).toHaveValue(/^simulado/);
  await expect(page.getByText('Content type: application/json')).toBeVisible();
  await page.getByRole('button', { name: /^Ocultar el webhook/ }).click();
  await expect(page.getByLabel('Secret', { exact: true })).toHaveCount(0);
});
