import { expect, type Locator, type Page, test } from '@playwright/test';
import { DEMO_ORG_SLUG, DEMO_PROJECT_ID } from '../lib/api/memory/demo-data';
import { boardPath } from '../lib/routes';
import { text } from '../lib/text';

const BOARD = boardPath(DEMO_ORG_SLUG, DEMO_PROJECT_ID);
const CSV = 'Exportar el parte diario en CSV';
const BUOYS = 'Unificar los nombres de las boyas entre el mapa y los informes';
const TIDE = 'Avisar cuando una lectura de marea llega con más de 10 minutos de retraso';
const COORDS = 'Rechazar coordenadas fuera del puerto';
const BACKUP = 'Documentar cómo restaurar una copia de seguridad';

const column = (page: Page, name: string) =>
  page.getByRole('region', { name: new RegExp(`^${name}`) });
const titles = (scope: Locator) => scope.locator('[data-card] [data-control="open"]');
const card = (page: Page, title: string) =>
  page
    .locator('[data-card]')
    .filter({ has: page.getByRole('button', { name: title, exact: true }) });
const grip = (page: Page, title: string) =>
  page.getByRole('button', { name: text.card.drag(title), exact: true });
const menu = (page: Page, title: string) =>
  page.getByRole('button', { name: text.card.actions(title), exact: true });
/** From the menu of the top bar. */
async function openProject(page: Page, name: string) {
  await page.getByRole('button', { name: /^Proyecto:/ }).click();
  await page.getByRole('menuitem', { name }).click();
}
const simulate = (page: Page, name: string) =>
  page.getByLabel(text.simulated.scenario).selectOption({ label: name });

/** Moves the mouse in steps, as a person does. */
async function dragTo(page: Page, from: Locator, x: number, y: number) {
  const box = (await from.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 20, { steps: 3 });
  await page.mouse.move(x, y, { steps: 8 });
}

/**
 * Picks a card up. dnd-kit starts to listen to the keyboard in a task after the one that announces
 * it, so on a slow machine the next key could be lost. The task of this timer comes after that one.
 */
async function pickUp(page: Page, title: string, key: 'Space' | 'Enter' = 'Space') {
  await grip(page, title).focus();
  await page.keyboard.press(key);
  await expect(page.locator('[data-announcer]')).toContainText(`Has cogido «${title}»`);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
}

let pageErrors: string[];

test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  await page.goto(BOARD);
  await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, CSV, BUOYS]);
});

test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

test('labels the simulated data', async ({ page }) => {
  await expect(page.getByRole('complementary', { name: 'Datos simulados' })).toContainText(
    'Nada se guarda',
  );
});

test.describe('create', () => {
  test('with the keyboard only', async ({ page }) => {
    await page.getByRole('button', { name: 'Nueva tarea' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Título', { exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByText('Escribe un título.')).toBeVisible();
    await page.keyboard.type('Calibrar el mareógrafo');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Alta');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Nadia');
    await page.getByLabel('Título', { exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeHidden();
    const created = card(page, 'Calibrar el mareógrafo');
    await expect(created).toContainText('Prioridad alta');
    await expect(created).toContainText('Nadia Benali');
    await expect(titles(column(page, 'Por hacer')).last()).toHaveText('Calibrar el mareógrafo');
    await expect(page.getByRole('button', { name: 'Nueva tarea' })).toBeFocused();
  });

  test('with the mouse, and says so when the filters hide it', async ({ page }) => {
    await page.getByLabel('Prioridad').selectOption('Urgente');
    await page.getByRole('button', { name: 'Nueva tarea' }).click();
    await page.getByLabel('Título', { exact: true }).fill('Oculta');
    await page.getByRole('button', { name: 'Crear tarea' }).click();
    await expect(page.getByText('se ha creado, pero los filtros la ocultan')).toBeVisible();
    await page.getByRole('button', { name: 'Quitar filtros' }).first().click();
    await expect(card(page, 'Oculta')).toBeVisible();
  });

  test('asks before losing what was written', async ({ page }) => {
    await page.getByRole('button', { name: 'Nueva tarea' }).click();
    await page.keyboard.type('A medias');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Seguir editando' }).click();
    await expect(page.getByLabel('Título', { exact: true })).toHaveValue('A medias');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Descartar' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('does not repeat it when the answer is lost', async ({ page }) => {
    await simulate(page, 'Se pierde la respuesta (1 vez)');
    await page.getByRole('button', { name: 'Nueva tarea' }).click();
    await page.keyboard.type('Quizá creada');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Requiere reconciliación');
    await expect(dialog).toContainText('hay una tarea con este título');
    await expect(titles(column(page, 'Por hacer')).filter({ hasText: 'Quizá creada' })).toHaveCount(
      1,
    );
  });
});

test.describe('move with the keyboard', () => {
  test('inside its column, keeping the focus', async ({ page }) => {
    await pickUp(page, TIDE);
    await expect(page.locator('[data-announcer]')).toContainText('posición 1 de 3');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('[data-announcer]')).toContainText('posición 2 de 3');
    await page.keyboard.press('Space');
    await expect(titles(column(page, 'Por hacer'))).toHaveText([CSV, TIDE, BUOYS]);
    await expect(card(page, TIDE)).not.toHaveAttribute('aria-busy');
    await expect(grip(page, TIDE)).toBeFocused();
  });

  test('to another column, skipping the ones it cannot reach', async ({ page }) => {
    const review = 'Reintentar el envío del parte si falla el correo';
    await pickUp(page, review, 'Enter');
    // From review: back to "En curso", over "Bloqueada" and "Espera respuesta".
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('[data-announcer]')).toContainText('En curso, posición 1 de 3');
    await page.keyboard.press('Enter');
    await expect(titles(column(page, 'En curso')).first()).toHaveText(review);
    await expect(card(page, review)).not.toHaveAttribute('aria-busy');
    await expect(grip(page, review)).toBeFocused();
  });

  test('and Escape leaves everything as it was', async ({ page }) => {
    await pickUp(page, CSV);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-announcer]')).toContainText('Movimiento cancelado');
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, CSV, BUOYS]);
    await expect(grip(page, CSV)).toBeFocused();
  });

  test('from the menu, saying what is not possible', async ({ page }) => {
    await menu(page, CSV).focus();
    await page.keyboard.press('Enter');
    const items = page.getByRole('menuitem');
    await expect(items.filter({ hasText: 'Hecha' })).toHaveAttribute('aria-disabled', 'true');
    await expect(
      page.getByText('No se puede pasar directamente desde «Por hacer» a:'),
    ).toBeVisible();
    // Three options start with "l". The menu moves the focus a tick after the key, so each press
    // waits for it: otherwise, on a slow machine, two presses count as one.
    for (const option of ['Llevar al principio', 'Llevar al final', 'Lista para empezar']) {
      await page.keyboard.press('l');
      await expect(items.filter({ hasText: option })).toBeFocused();
    }
    await page.keyboard.press('Enter');
    await expect(titles(column(page, 'Lista para empezar'))).toHaveText([COORDS, BACKUP, CSV]);
    await expect(card(page, CSV)).not.toHaveAttribute('aria-busy');
    await expect(menu(page, CSV)).toBeFocused();
  });
});

test.describe('move with the mouse', () => {
  test('between two cards of another column', async ({ page }) => {
    const below = (await card(page, BACKUP).boundingBox())!;
    await dragTo(page, card(page, CSV), below.x + 60, below.y + 10);
    await expect(column(page, 'Lista para empezar').locator('[data-drop-line]')).toHaveCount(1);
    await page.mouse.up();
    await expect(titles(column(page, 'Lista para empezar'))).toHaveText([COORDS, CSV, BACKUP]);
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, BUOYS]);
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('refuses a state it cannot reach and says why', async ({ page }) => {
    const target = (await column(page, 'En curso').boundingBox())!;
    await dragTo(page, card(page, CSV), target.x + 60, target.y + 200);
    await expect(page.getByText('No se puede pasar de «Por hacer» a «En curso».')).toBeVisible();
    await page.mouse.up();
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, CSV, BUOYS]);
  });

  test('from the menu', async ({ page }) => {
    await menu(page, BUOYS).click();
    await page.getByRole('menuitem', { name: 'Llevar al principio' }).click();
    await expect(titles(column(page, 'Por hacer'))).toHaveText([BUOYS, TIDE, CSV]);
  });

  test('several in a row, without waiting for the answers', async ({ page }) => {
    for (const title of [BUOYS, CSV]) {
      await menu(page, title).click();
      await page.getByRole('menuitem', { name: 'Llevar al principio' }).click();
    }
    await expect(titles(column(page, 'Por hacer'))).toHaveText([CSV, BUOYS, TIDE]);
    await expect(page.locator('[data-card][aria-busy]')).toHaveCount(0);
    await expect(titles(column(page, 'Por hacer'))).toHaveText([CSV, BUOYS, TIDE]);
    await expect(page.getByRole('alert').filter({ hasText: 'No se ha movido' })).toHaveCount(0);
  });
});

test.describe('filter', () => {
  test('with the keyboard, and keeps it in the address', async ({ page }) => {
    await page.getByLabel(text.filters.search).focus();
    await page.keyboard.type('PARTE');
    await expect(page.getByText('2 de 12 tareas')).toBeVisible();
    await page.keyboard.press('Tab');
    await page.keyboard.type('Mateo');
    await expect(page).toHaveURL(/q=PARTE&assignee=/);
    await page.reload();
    await expect(page.getByText('2 de 12 tareas')).toBeVisible();
    await page.getByRole('button', { name: 'Quitar filtros' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('12 tareas', { exact: true })).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
  });

  test('with the mouse, by state, and says when nothing matches', async ({ page }) => {
    await page.getByLabel('Estado').selectOption('Bloqueada');
    await expect(column(page, 'Bloqueada')).toBeVisible();
    await expect(column(page, 'Por hacer')).toBeHidden();
    await page.getByLabel('Prioridad').selectOption('Urgente');
    await expect(page.getByText('Ninguna tarea coincide con los filtros.')).toBeVisible();
  });

  test('and moving keeps the hidden cards in order', async ({ page }) => {
    // CSV does not match and stays hidden between the other two.
    await page.getByLabel(text.filters.search).fill('re');
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, BUOYS]);
    await menu(page, BUOYS).click();
    await page.getByRole('menuitem', { name: 'Subir una posición' }).click();
    await expect(titles(column(page, 'Por hacer'))).toHaveText([BUOYS, TIDE]);
    await page.getByRole('button', { name: 'Quitar filtros' }).click();
    await expect(titles(column(page, 'Por hacer'))).toHaveText([BUOYS, TIDE, CSV]);
  });
});

test.describe('edit', () => {
  test('saves and returns the focus to the card', async ({ page }) => {
    await page.getByRole('button', { name: COORDS, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Descripción')).toHaveValue(/Criterios/);
    await dialog.getByLabel('Título', { exact: true }).fill('Validar coordenadas');
    await dialog.getByLabel('Responsable').selectOption('Sin responsable');
    await dialog.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, 'Validar coordenadas')).toContainText('Sin responsable');
    await expect(
      page.getByRole('button', { name: 'Validar coordenadas', exact: true }),
    ).toBeFocused();
  });

  test('shows the other version on a conflict and lets the person decide', async ({ page }) => {
    await page.getByRole('button', { name: CSV, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Prioridad').selectOption('Urgente');
    // The panel is modal, so the scenario is set as the bar would do before opening it.
    await page.evaluate(() => {
      const select = document.querySelector<HTMLSelectElement>('aside select')!;
      select.value = 'collision';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await dialog.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(dialog).toContainText('Alguien cambió esta tarea mientras la editabas');
    await expect(dialog).toContainText(`${CSV} (revisado)`);
    await dialog.getByRole('button', { name: 'Guardar mis cambios encima' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, `${CSV} (revisado)`)).toContainText('Prioridad urgente');
  });
});

test.describe('when something fails', () => {
  test('a collision reloads the board, explains it and does not repeat the move', async ({
    page,
  }) => {
    await simulate(page, 'Otra persona se adelanta (1 vez)');
    await menu(page, CSV).click();
    await page.getByRole('menuitem', { name: 'Lista para empezar' }).click();
    const alert = page.getByRole('alert').filter({ hasText: 'No se ha movido' });
    await expect(alert).toContainText('Hemos vuelto a cargar el tablero');
    const changed = `${CSV} (revisado)`;
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, changed, BUOYS]);
    await menu(page, changed).click();
    await page.getByRole('menuitem', { name: 'Lista para empezar' }).click();
    await expect(titles(column(page, 'Lista para empezar')).last()).toHaveText(changed);
    await alert.getByRole('button', { name: 'Entendido' }).click();
    await expect(alert).toBeHidden();
  });

  test('a lost answer requires reconciliation until the board loads', async ({ page }) => {
    await simulate(page, 'Se pierde la respuesta (1 vez)');
    await menu(page, CSV).click();
    await page.getByRole('menuitem', { name: 'Lista para empezar' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'requiere reconciliación' }),
    ).toContainText('Hemos vuelto a cargar el tablero');
    // It had been applied: the reload shows it.
    await expect(titles(column(page, 'Lista para empezar')).last()).toHaveText(CSV);
  });

  test('without connection keeps the data, marks it as old and recovers', async ({ page }) => {
    await simulate(page, 'Sin conexión');
    const notice = page.getByRole('status').filter({ hasText: 'Sin conexión con el servidor' });
    await expect(notice).toContainText('pueden estar anticuados');
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, CSV, BUOYS]);
    await menu(page, CSV).click();
    await page.getByRole('menuitem', { name: 'Lista para empezar' }).click();
    await expect(card(page, CSV)).toContainText('Requiere reconciliación');
    await notice.getByRole('button', { name: 'Reintentar ahora' }).click();
    await expect(notice).toBeVisible();
    await simulate(page, 'Normal');
    await expect(notice).toBeHidden();
    await expect(card(page, CSV)).not.toContainText('Requiere reconciliación');
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, CSV, BUOYS]);
  });

  test('a first load that fails is not an empty board', async ({ page }) => {
    await simulate(page, 'Servidor caído');
    await page.reload();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'No se ha podido cargar la página',
    );
    await expect(page.getByText('aún no tiene tareas')).toBeHidden();
    await simulate(page, 'Normal');
    await expect(titles(column(page, 'Por hacer'))).toHaveCount(3);
  });

  test('shows that it is loading', async ({ page }) => {
    await simulate(page, 'Red lenta');
    await page.reload();
    await expect(page.getByRole('status').filter({ hasText: 'Cargando' })).toBeVisible();
  });
});

test.describe('access', () => {
  test('a viewer reads but is not offered changes', async ({ page }) => {
    await simulate(page, 'Rol de solo lectura');
    await expect(page.getByText('Tu rol en esta organización no permite')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Nueva tarea' })).toBeHidden();
    await expect(grip(page, CSV)).toHaveCount(0);
    await page.getByRole('button', { name: CSV, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Título', { exact: true })).toHaveAttribute('readonly', '');
    await expect(dialog.getByRole('button', { name: 'Guardar cambios' })).toHaveCount(0);
  });

  test('without organizations explains that an invitation is needed', async ({ page }) => {
    await simulate(page, 'Sin organizaciones');
    await expect(page.getByText('necesitas un enlace de invitación')).toBeVisible();
    await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);
  });

  test('projects: another one, empty, archived and missing', async ({ page }) => {
    await openProject(page, 'Web pública del puerto');
    await expect(page.getByText('Este proyecto aún no tiene tareas')).toBeVisible();
    await openProject(page, 'Migración a sensores LoRa');
    await expect(page.getByText('Este proyecto está archivado')).toBeVisible();
    await page.goto(boardPath(DEMO_ORG_SLUG, 'otro'));
    await expect(page.getByText('No encontramos este proyecto')).toBeVisible();
    await page.goto(boardPath('otra', DEMO_PROJECT_ID));
    await expect(page.getByText('No encontramos esta organización')).toBeVisible();
  });
});

test.describe('wide screen', () => {
  test.use({ viewport: { width: 1672, height: 941 } });

  test('shows the hosts beside the board, and every column without scrolling', async ({ page }) => {
    const panel = page.getByRole('complementary', { name: 'Equipos conectados' });
    const host = (label: string) =>
      panel.getByRole('listitem').filter({ has: page.getByRole('heading', { name: label }) });
    await expect(host('portatil-irene')).toContainText('Irene Salvatierra');
    await expect(host('portatil-irene')).toContainText('En línea · Visto ahora mismo');
    await expect(host('portatil-irene')).toContainText('codex · Pide una respuesta');
    await expect(host('portatil-irene')).toContainText('Simulado');
    await expect(host('servidor-pruebas')).toContainText('Sin conexión · Visto hace 3 h');
    await expect(host('servidor-pruebas')).toContainText('claude · Último conocido: Trabajando');
    await expect(host('sobremesa-nadia')).toContainText('Ningún agente suyo');
    await expect(column(page, 'Hecha')).toBeInViewport({ ratio: 1 });
    await simulate(page, 'Sin conexión');
    await expect(host('portatil-irene')).toContainText('Último conocido: En línea');
  });

  test('the sections lead back to the board the person came from', async ({ page }) => {
    const sections = page.getByRole('navigation', { name: 'Secciones' });
    await expect(sections.getByRole('link', { name: 'Tablero' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await sections.getByRole('link', { name: 'Miembros' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Miembros');
    await sections.getByRole('link', { name: 'Tablero' }).click();
    await expect(page).toHaveURL(BOARD);
  });
});

test.describe('narrow screen', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test('projects, filters and moving fit without scrolling the page sideways', async ({ page }) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    await page.getByRole('button', { name: 'Filtros' }).click();
    await page.getByLabel('Prioridad').selectOption('Baja');
    await expect(page.getByRole('button', { name: 'Filtros (1)' })).toBeVisible();
    await menu(page, CSV).tap();
    await page.getByRole('menuitem', { name: 'Lista para empezar' }).tap();
    await expect(titles(column(page, 'Lista para empezar'))).toHaveText([BACKUP, CSV]);
    await openProject(page, 'Web pública del puerto');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Web pública del puerto');
  });

  test('a long press picks up the card, and a short one does not', async ({ page }) => {
    const touch = await page.context().newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number) =>
      touch.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: 80, y }],
      });
    /** From the title of a card to the top of the one above it. */
    const places = async () => {
      const [picked, above] = [
        (await card(page, CSV).boundingBox())!,
        (await card(page, TIDE).boundingBox())!,
      ];
      return [picked.y + 20, above.y + 30] as const;
    };

    let [from, to] = await places();
    await send('touchStart', from);
    await send('touchMove', to);
    await send('touchEnd', to);
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, CSV, BUOYS]);

    // That scrolled the column.
    await titles(column(page, 'Por hacer')).first().scrollIntoViewIfNeeded();
    [from, to] = await places();
    await send('touchStart', from);
    await expect(page.locator('[data-dragging]')).toBeVisible();
    await send('touchMove', from - 20);
    await send('touchMove', to);
    await expect(column(page, 'Por hacer').locator('[data-drop-line]')).toHaveCount(1);
    await send('touchEnd', to);
    await expect(titles(column(page, 'Por hacer'))).toHaveText([CSV, TIDE, BUOYS]);
  });
});

test.describe('regressions', () => {
  const notMoved = (page: Page) => page.getByRole('alert').filter({ hasText: 'No se ha movido' });

  test('dropping a card where it was, with a filter, leaves the hidden ones in place', async ({
    page,
  }) => {
    await page.getByLabel(text.filters.search).fill('re');
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, BUOYS]);
    const box = (await card(page, BUOYS).boundingBox())!;
    await dragTo(page, card(page, BUOYS), box.x + 60, box.y + box.height - 6);
    await expect(page.locator('[data-drop-line]')).toHaveCount(1);
    await page.mouse.up();
    await pickUp(page, BUOYS);
    await expect(page.locator('[data-announcer]')).toContainText('posición 2 de 2');
    await page.keyboard.press('Space');
    await expect(page.locator('[data-announcer]')).toContainText('sigue en su sitio');
    await page.getByRole('button', { name: 'Quitar filtros' }).click();
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, CSV, BUOYS]);
  });

  test('changing project keeps the data and the notices', async ({ page }) => {
    await simulate(page, 'Otra persona se adelanta (1 vez)');
    await menu(page, CSV).click();
    await page.getByRole('menuitem', { name: 'Lista para empezar' }).click();
    await expect(notMoved(page)).toBeVisible();
    await openProject(page, 'Web pública del puerto');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Web pública del puerto');
    await expect(notMoved(page)).toContainText('Partes de marea');
    await openProject(page, 'Partes de marea');
    await expect(card(page, `${CSV} (revisado)`)).toBeVisible();
    await notMoved(page).getByRole('button', { name: 'Entendido' }).click();
    await expect(notMoved(page)).toHaveCount(0);
  });

  test('says that a move failed also after leaving its project', async ({ page }) => {
    await simulate(page, 'Red lenta');
    await expect(page.locator('[data-announcer]')).toBeAttached();
    await menu(page, CSV).click();
    await page.getByRole('menuitem', { name: 'Lista para empezar' }).click();
    await simulate(page, 'Sin conexión');
    await openProject(page, 'Web pública del puerto');
    const alert = page.getByRole('alert').filter({ hasText: 'requiere reconciliación' });
    await expect(alert).toContainText('Partes de marea');
    await simulate(page, 'Normal');
    await openProject(page, 'Partes de marea');
    await expect(card(page, CSV)).not.toContainText('Requiere reconciliación');
    await expect(titles(column(page, 'Por hacer'))).toHaveText([TIDE, CSV, BUOYS]);
  });

  test('the filters follow the address', async ({ page }) => {
    const search = page.getByLabel(text.filters.search);
    await search.fill('csv');
    await expect(page.getByText('1 de 12 tareas')).toBeVisible();
    await page.getByRole('link', { name: 'Tablero' }).click();
    await expect(page).toHaveURL(BOARD);
    await expect(search).toHaveValue('');
    await expect(page.getByText('12 tareas', { exact: true })).toBeVisible();
    await page.goBack();
    await expect(search).toHaveValue('csv');
    await expect(page.getByText('1 de 12 tareas')).toBeVisible();
  });

  test('typing fast in the search loses nothing', async ({ page }) => {
    const search = page.getByLabel(text.filters.search);
    await search.pressSequentially('exportar el parte', { delay: 5 });
    await expect(page).toHaveURL(/q=exportar\+el\+parte$/);
    await expect(search).toHaveValue('exportar el parte');
  });

  test('a click on nothing does not send the focus back to the moved card', async ({ page }) => {
    await pickUp(page, CSV);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Space');
    await expect(titles(column(page, 'Por hacer')).first()).toHaveText(CSV);
    await expect(grip(page, CSV)).toBeFocused();
    // Before the answer arrives.
    await page.getByRole('heading', { level: 1 }).click();
    await expect(page.locator('[data-card][aria-busy]')).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(600);
    await expect(page.locator('body')).toBeFocused();
  });

  test('the end of the session does not lose what was being written', async ({ page }) => {
    await page.getByRole('button', { name: CSV, exact: true }).click();
    const dialog = page.getByRole('dialog');
    const title = dialog.getByLabel('Título', { exact: true });
    await title.fill('Escrito a mano');
    const choose = (scenario: string) =>
      page.evaluate((value) => {
        const select = document.querySelector<HTMLSelectElement>('aside select')!;
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }, scenario);
    await choose('signed-out');
    await dialog.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(dialog.getByRole('alert')).toContainText('no se ha guardado');
    await expect(page.getByText('Tu sesión ha terminado', { exact: true })).toBeAttached();
    await expect(title).toHaveValue('Escrito a mano');
    await choose('normal');
    await dialog.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, 'Escrito a mano')).toBeVisible();
    await expect(page.getByText('Tu sesión ha terminado', { exact: true })).toHaveCount(0);
  });

  test('sends the security headers', async ({ page }) => {
    const headers = (await page.reload())!.headers();
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('same-origin');
  });
});
