import { test, expect, type Page } from '@playwright/test';

async function login(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Administrador', exact: true }).click();
  await page.getByLabel('Correo electrónico').fill('admin@test.invalid');
  await page.getByLabel('Contraseña', { exact: true }).fill('test-password-only');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hagamos un gran día.' })).toBeVisible();
}
async function nav(page: Page, name: string) {
  await expect(page.locator('.app-shell')).toBeVisible();
  const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible()) {
    await menu.click();
    await expect(page.locator('.sidebar')).toHaveClass(/mobile-open/);
  }
  await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
}
/** Cabe en la pantalla sin moverla de lado. */
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:5180/reset', { data: { v4: true } });
});

test('«Mermas y rendimiento» se parte en dos pantallas: Mermas y Rendimiento', async ({ page }) => {
  test.setTimeout(90000);
  await login(page);
  await nav(page, 'Inventario');
  await page.getByRole('tab', { name: 'Mermas y rendimiento' }).click();

  // Entra en «Mermas»: el informe del mes y sus tres informes de siempre.
  const views = page.getByRole('group', { name: 'Qué ver' });
  const mermas = views.getByRole('button', { name: 'Mermas', exact: true });
  const rendimiento = views.getByRole('button', { name: 'Rendimiento', exact: true });
  await expect(mermas).toHaveAttribute('aria-pressed', 'true');
  await expect(rendimiento).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('heading', { name: 'Mermas', exact: true })).toBeVisible();
  for (const name of [
    'Correcciones de bolsas y paquetes',
    'Pérdidas reportadas por artículo y motivo',
    'Lo que no cuadra',
  ])
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect(page.locator('#diferencias')).toContainText('El líquido se mira en Rendimiento.');
  // Lo del líquido ya no va en «Mermas», y los informes que reemplazó «Rendimiento» ya no salen.
  await expect(page.getByRole('heading', { name: 'Rendimiento', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Lecturas de tanques', exact: true })).toHaveCount(0);
  for (const text of [
    'Líquido por sabor',
    'Rendimiento de bolsas',
    'Merma sin explicación',
    'Fecha de la quincena',
  ])
    await expect(page.getByText(text)).toHaveCount(0);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // «Rendimiento»: su informe y las lecturas de tanques.
  await rendimiento.click();
  await expect(rendimiento).toHaveAttribute('aria-pressed', 'true');
  await expect(mermas).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('heading', { name: 'Rendimiento', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mermas', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Lo que no cuadra', exact: true })).toHaveCount(0);
  // El local de prueba no tiene lecturas de tanque: no hay con qué medir todavía.
  await expect(
    page.getByRole('heading', { name: 'Sin lecturas de tanque para medir el rendimiento' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Lecturas de tanques', exact: true })).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // En tableta tampoco se mueve de lado, en ninguna de las dos pantallas.
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(page.getByRole('heading', { name: 'Rendimiento', exact: true })).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // Un enlace a uno de los informes vuelve a «Mermas» y lo deja enfocado.
  await page.evaluate(() => {
    window.location.hash = '#inventory?seccion=loss&informe=reportadas';
  });
  await expect(mermas).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#reportadas')).toBeFocused();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});
