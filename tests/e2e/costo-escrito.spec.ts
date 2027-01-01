import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { admin, other, cmd } from '../support/fixture.ts';
import type { CommandType } from '../../src/domain/types.ts';
import { addDays, businessDay } from '../../src/domain/business-date.ts';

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
const cupLoss = async (request: APIRequestContext) =>
  (await snapshot(request)).state.requests.find((r: any) => r.merma?.article === 'cup:' + SIZE)?.merma;

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:5180/reset', { data: { v4: true } });
});

test('un admin escribe el costo de lo que nunca se ha comprado y la merma queda valorada', async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  // Un vaso dañado de un tamaño que nunca se ha comprado: la merma nace sin costo.
  await execute(request, 'report_damage', {
    loss: {
      kind: 'cups',
      sizeId: SIZE,
      quantity: 2,
      reasonType: 'Llegó dañado',
      occurredOn: addDays(businessDay(new Date().toISOString()), -1),
      occurredTime: '12:00',
      notes: 'Vasos rotos de prueba',
    },
  });
  const report = (await snapshot(request)).state.requests.find((r: any) => r.reportedLoss);
  if (report.status === 'pending')
    await execute(request, 'resolve_request', { requestId: report.id, approve: true }, other);
  expect((await cupLoss(request)).costMissing).toBe(true);

  await login(page);
  await nav(page, 'Hoy');
  const notice = page.locator('.notice').filter({ hasText: 'Falta el costo de' });
  await expect(notice).toContainText('hay 1 merma sin valorar');
  await notice.getByRole('button', { name: 'Ver Mermas', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Mermas y rendimiento' })).toHaveAttribute(
    'aria-selected',
    'true',
  );

  const missing = page.locator('.list-row').filter({ hasText: 'Falta el costo de' });
  await expect(missing).toContainText('Hay 1 merma sin valorar');
  await missing.getByRole('button', { name: 'Escribir costo', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Es provisional: se ajusta con la próxima compra')).toBeVisible();
  await dialog.getByLabel(/Costo de 1 paquete de \d+ vasos/).fill('10000');
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  // Lo guarda un solo admin: la merma queda valorada de una vez, sin propuesta por aprobar.
  await expect.poll(async () => (await cupLoss(request)).costMissing).toBe(false);
  const state = (await snapshot(request)).state;
  expect((await cupLoss(request)).unitCost).toBe(10000 / state.settings[0].cupPackageUnits);
  expect(state.requests.some((r: any) => r.type === 'change' && r.status === 'pending')).toBe(false);
  await expect(page.locator('.list-row').filter({ hasText: 'Falta el costo de' })).toHaveCount(0);
  const written = page.locator('.list-row').filter({ hasText: 'Costo escrito de' });
  await expect(written).toContainText('Se ajusta con la próxima compra');
  await expect(written.getByRole('button', { name: 'Cambiar', exact: true })).toBeVisible();

  // La compra con precio reemplaza el costo escrito.
  await execute(request, 'create_shipment', {
    from: 'Medellín',
    supplier: 'Costos de prueba',
    notes: 'Costos',
    items: [{ article: 'package:' + SIZE, quantity: 1, unitCost: 8000 }],
  });
  await expect
    .poll(async () => (await cupLoss(request)).unitCost)
    .toBe(8000 / state.settings[0].cupPackageUnits);
});
