import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { admin, other, cmd } from '../support/fixture.ts';
import type { CommandType } from '../../src/domain/types.ts';
import { businessDay } from '../../src/domain/business-date.ts';
import { operatingDay } from '../../src/domain/operating-day.ts';

const gateway = 'http://127.0.0.1:5180/dexter';
const SIZE = '00000000-0000-4000-8000-000000000016';
const headers = {
  authorization: 'Bearer ' + admin.id,
  'x-device-id': admin.deviceId,
  'x-device-token': 'test-device-token',
};
async function snapshot(request: APIRequestContext) {
  return (await request.get(gateway + '/snapshot', { headers })).json();
}
async function execute(
  request: APIRequestContext,
  type: CommandType,
  payload: Record<string, unknown>,
  actor = admin,
) {
  const s = await snapshot(request);
  const body = await (
    await request.post(gateway + '/commands', {
      headers: { ...headers, authorization: 'Bearer ' + actor.id, 'x-device-id': actor.deviceId },
      data: {
        commands: [
          cmd(type, payload, actor, {
            at: new Date().toISOString(),
            branchId: s.branch.id,
            configVersion: s.state.settings[0].version,
          }),
        ],
      },
    })
  ).json();
  expect(body.results[0].status, JSON.stringify(body)).toBe('accepted');
  return body.results[0];
}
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

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:5180/reset', { data: { v4: true } });
});

test('el calendario de Mermas marca el día del daño y al tocarlo muestra qué pasó', async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  // Una compra con precio, para que el daño tenga costo.
  await execute(request, 'create_shipment', {
    from: 'Medellín',
    supplier: 'Costos de prueba',
    notes: 'Costos',
    items: [{ article: 'package:' + SIZE, quantity: 1, unitCost: 8000 }],
  });
  // Dos vasos dañados hace un minuto: así la prueba vale a cualquier hora y cualquier día del mes.
  const occurred = new Date(Date.now() - 60000);
  await execute(request, 'report_damage', {
    loss: {
      kind: 'cups',
      sizeId: SIZE,
      quantity: 2,
      reasonType: 'Llegó dañado',
      occurredOn: businessDay(occurred.toISOString()),
      occurredTime: new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: 'America/Bogota',
      }).format(occurred),
      notes: 'Vasos rotos de prueba',
    },
  });
  const state = (await snapshot(request)).state;
  const report = state.requests.find((r: any) => r.reportedLoss);
  if (report.status === 'pending')
    await execute(request, 'resolve_request', { requestId: report.id, approve: true }, other);
  const cost = (2 * 8000) / state.settings[0].cupPackageUnits;
  const day = operatingDay(state.settings[0], occurred);
  const long = new Intl.DateTimeFormat('es-CO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(day + 'T12:00:00Z'));
  const title = long[0].toUpperCase() + long.slice(1);

  await login(page);
  await nav(page, 'Inventario');
  await page.getByRole('tab', { name: 'Mermas y rendimiento' }).click();
  await expect(page.getByRole('heading', { name: 'Cuándo pasó' })).toBeVisible();

  // Es el único día con mermas: sale marcado y con su detalle al lado, sin tocar nada.
  const calendar = page.locator('.merma-calendar');
  const marked = calendar.getByRole('button');
  await expect(marked).toHaveCount(1);
  await expect(marked).toHaveAttribute('aria-pressed', 'true');
  await expect(marked).toHaveAttribute('aria-label', new RegExp('^' + title + ': .*' + cost + '.*a costo$'));
  await expect(marked.locator('.pill.damage')).toHaveCount(1);
  await expect(marked.locator('.pill:not(.damage)')).toHaveCount(0);
  const detail = page.locator('.merma-calendar-day');
  await expect(detail.getByRole('heading', { name: title })).toBeVisible();
  await expect(detail).toContainText('Daño · Llegó dañado');
  await expect(detail).toContainText(/Vasos · .* · 2/);
  // La semana de ese día lleva el total; las demás, cero o una raya si todavía no llegan.
  await expect(calendar.locator('.week').filter({ hasText: '$' + cost })).toHaveCount(1);

  // Las dos medidas: un daño vale su costo en ambas.
  await page.getByRole('button', { name: 'A costo', exact: true }).click();
  await expect(calendar.locator('.week').filter({ hasText: '$' + cost })).toHaveCount(1);
  await marked.click();
  await expect(marked).toHaveAttribute('aria-pressed', 'true');

  // Cabe en la pantalla sin moverla de lado, también en una tablet.
  const overflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(detail.getByRole('heading', { name: title })).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
});
