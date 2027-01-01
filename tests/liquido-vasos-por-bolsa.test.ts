import { expect, it } from 'vitest';
import { stockBalances } from '../src/domain/engine.ts';
import { mermaMonthReport } from '../src/domain/merma-report.ts';
import { lossPreview } from '../src/domain/reported-loss.ts';
import type { Request, State } from '../src/domain/types.ts';
import { servedCupLoss } from '../src/domain/v4-runtime.ts';
import { cupsPerBag, netBagOunces, servedOunces } from '../src/domain/v5-inventory.ts';
import { admin, approveChange, fixture, ids, NOW, order, run } from './support/fixture.ts';

const liquid = 'liquid:' + ids.flavor;

/** Local con el ajuste «vasos de 16 oz que da una bolsa» puesto. */
function calibrated(cups = 15) {
  const state = fixture();
  state.settings[0].v4Enabled = true;
  state.settings[0].v5 = { activatedAt: '2026-10-01T05:00:00.000Z', bagLossOunces: 2.9, cupsPerBag: cups };
  return state;
}

it('LQ-08 sin el ajuste, la venta descuenta las onzas del tamaño, como antes', () => {
  const plain = fixture();
  expect(cupsPerBag(plain)).toBe(0);
  expect(servedOunces(plain, 16)).toBe(16);
  const { state, order: created } = order(plain);
  expect(created.lines[0].recipe).toEqual({ ounces: 12, cups: 1, beers: expect.any(Number) });
  const delivered = run(state, 'pay', { orderId: created.id, deliver: true }).state;
  expect(stockBalances(delivered)[liquid]).toBe(-12);
});

it('LQ-08 una bolsa da 15 vasos de 16 oz: abrirla y venderlos deja el libro en cero', () => {
  const state = calibrated();
  const net = netBagOunces(state);
  expect(servedOunces(state, 16) * 15).toBeCloseTo(net, 2);
  // Los demás tamaños van en proporción.
  expect(servedOunces(state, 12) / servedOunces(state, 16)).toBeCloseTo(12 / 16, 4);
  expect(servedOunces(state, 24) / servedOunces(state, 16)).toBeCloseTo(24 / 16, 4);
  // Con otro número cambia el descuento.
  expect(servedOunces(calibrated(12.5), 16)).toBeCloseTo(net / 12.5, 3);
});

it('LQ-08 la venta guarda y descuenta el líquido real, y la anulación devuelve lo mismo', () => {
  const sixteen = fixture().sizes.findIndex((size) => size.ounces === 16);
  let { state, order: created } = order(calibrated(), 2, ids.flavor, sixteen);
  const real = servedOunces(state, 16);
  expect(real).toBeLessThan(16);
  // El tamaño del vaso se conserva; el líquido real va aparte.
  expect(created.lines[0].recipe).toMatchObject({ ounces: 16, liquid: real });
  state = run(state, 'pay', { orderId: created.id, deliver: true }).state;
  expect(stockBalances(state)[liquid]).toBeCloseTo(-2 * real, 6);

  state = run(state, 'request_void', {
    voidReason: 'Otro',
    orderId: created.id,
    notes: 'Error de registro',
    evidenceId: ids.photo,
  }).state;
  const request = state.requests.find((item) => item.type === 'void' || item.referenceId === created.id)!;
  state = run(state, 'resolve_request', { requestId: request.id, approve: true }, admin).state;
  expect(stockBalances(state)[liquid]).toBeCloseTo(0, 6);
});

it('LQ-08 una venta hecha antes del ajuste devuelve lo que descontó, no el número nuevo', () => {
  let { state, order: created } = order(fixture());
  state = run(state, 'pay', { orderId: created.id, deliver: true }).state;
  expect(stockBalances(state)[liquid]).toBe(-12);
  // El ajuste se pone después de la venta.
  state.settings[0].v5 = { ...state.settings[0].v5, cupsPerBag: 15 };
  state = run(state, 'request_void', {
    voidReason: 'Otro',
    orderId: created.id,
    notes: 'Error de registro',
    evidenceId: ids.photo,
  }).state;
  const request = state.requests.find((item) => item.referenceId === created.id)!;
  state = run(state, 'resolve_request', { requestId: request.id, approve: true }, admin).state;
  expect(stockBalances(state)[liquid]).toBe(0);
});

it('LQ-08 el vaso que falta y el granizado que se riega llevan el líquido real', () => {
  const state = calibrated();
  const size = state.sizes.find((item) => item.ounces === 16)!;
  const real = servedOunces(state, 16);
  const count = { id: crypto.randomUUID(), at: NOW } as Parameters<typeof servedCupLoss>[1];
  const missing = servedCupLoss(state, count, 'cup:' + size.id, 1)!;
  const flavors = state.flavors.filter((flavor) => flavor.active);
  const liquidTotal = flavors.reduce((sum, flavor) => sum + missing.components['liquid:' + flavor.id], 0);
  expect(liquidTotal).toBeCloseTo(real, 6);

  const spilled = lossPreview(state, { kind: 'served', sizeId: size.id, flavorIds: [ids.flavor] }, NOW);
  expect(spilled.components[liquid]).toBeCloseTo(real, 6);
});

it('LQ-08 un admin cambia el número en Ajustes y otro lo aprueba', () => {
  let state: State = fixture();
  state.settings[0].v4Enabled = true;
  state.settings[0].v5 = { activatedAt: '2026-10-01T05:00:00.000Z' };
  state = approveChange(run(state, 'v4', { action: 'inventory_configure', cupsPerBag: 15 }, admin)).state;
  expect(state.settings[0].v5?.cupsPerBag).toBe(15);
  expect(() => run(state, 'v4', { action: 'inventory_configure', cupsPerBag: 61 }, admin)).toThrow();
  expect(() => run(state, 'v4', { action: 'inventory_configure', cupsPerBag: -1 }, admin)).toThrow();
  // Con 0 vuelve a descontar las onzas del tamaño.
  state = approveChange(run(state, 'v4', { action: 'inventory_configure', cupsPerBag: 0 }, admin)).state;
  expect(servedOunces(state, 16)).toBe(16);
});

it('LQ-08 la bolsa sellada que falta en el cuadre vale en venta los vasos que da', () => {
  const state = calibrated();
  const sixteen = state.sizes.find((item) => item.ounces === 16)!;
  const loss = (article: string): Request => ({
    id: crypto.randomUUID(),
    by: admin.id,
    at: NOW,
    type: 'difference',
    status: 'approved',
    notes: 'Pérdida ficticia',
    merma: {
      type: 'Cierre',
      article,
      quantity: 1,
      sourceId: crypto.randomUUID(),
      unitCost: 32000,
      saleValue: 0,
      state: 'lost',
      accountingAt: NOW,
      recoveries: [],
      history: [],
    },
  });
  state.requests.push(loss('sealed_bag:' + ids.flavor), loss('sealed_bag:' + ids.plain));
  const rows = mermaMonthReport(state, NOW.slice(0, 7)).cuadre.rows;
  expect(rows.map((row) => row.sale).sort((a, b) => a - b)).toEqual([
    15 * sixteen.plainPrice!,
    15 * sixteen.alcoholPrice!,
  ]);
  expect(rows[0].saleCups).toEqual({ cups: 15, size: sixteen.name });
});
