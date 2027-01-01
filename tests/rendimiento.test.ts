import { expect, it } from 'vitest';
import {
  liquidIntervals,
  liquidYield,
  YIELD_MIN_BAGS,
  YIELD_TOLERANCE_BAGS,
} from '../src/domain/performance-report.ts';
import type { Count, State, StockMovement } from '../src/domain/types.ts';
import { machines, netBagOunces } from '../src/domain/v5-inventory.ts';
import { admin, cashier, fixture, order } from './support/fixture.ts';

// RD-01 y RD-02: el histórico dice cuántos vasos de 16 oz rinde una bolsa de cada sabor; la semana y el
// mes se comparan contra ese histórico en bolsas de más o de menos.

function ready() {
  const state = fixture();
  state.settings[0].v4Enabled = true;
  state.settings[0].v5 = { activatedAt: '2026-12-01T05:00:00.000Z' };
  // Una bolsa deja 200 oz en el tanque: cuentas redondas.
  state.settings[0].bagOunces = 202.9;
  expect(netBagOunces(state)).toBeCloseTo(200, 6);
  return state;
}
const flavorOf = (state: State) => machines(state)[0].flavorId;
const move = (article: string, quantity: number, reason: string, at: string, referenceId?: string) =>
  ({
    id: crypto.randomUUID(),
    eventId: crypto.randomUUID(),
    by: admin.id,
    article,
    quantity,
    reason,
    at,
    referenceId: referenceId ?? crypto.randomUUID(),
  }) satisfies StockMovement;
/** Lectura del tanque: siempre 3 litros, así lo gastado entre dos lecturas es lo que entró. */
function reading(state: State, at: string): Count {
  const machine = machines(state)[0];
  return {
    id: crypto.randomUUID(),
    kind: 'opening',
    by: cashier.id,
    at,
    items: {},
    notes: '',
    morningReadings: {
      tanks: [
        {
          machineId: machine.id,
          flavorId: machine.flavorId,
          zoneId: 'below_minimum',
          liters: 3,
          ounces: 3 * 33.8140227,
          uncertaintyOunces: 5,
          marksVersion: '1',
          capacityLiters: 12,
          belowMinimum: true,
        },
      ],
      openBagLevels: { [machine.flavorId]: 0 },
    },
  };
}
/** Las bolsas salen de dividir onzas: se comparan con margen de redondeo. */
const near = (value: number) => expect.closeTo(value, 6);
const MONDAY = '2026-12-07',
  NEXT_MONDAY = '2026-12-14';
const noon = (day: string) => day + 'T17:00:00.000Z';
/** Dos semanas: en la primera entran `first` bolsas y en la segunda `second`. */
function twoWeeks(state: State, first: number, second: number) {
  const liquid = 'liquid:' + flavorOf(state);
  state.counts = [
    reading(state, noon(MONDAY)),
    reading(state, noon('2026-12-10')),
    reading(state, noon('2026-12-17')),
  ];
  state.stock = [
    move(liquid, 200 * first, 'open_bag', noon('2026-12-08')),
    move(liquid, 200 * second, 'open_bag', noon('2026-12-15')),
  ];
  return liquid;
}

it('el histórico sale en vasos de 16 oz por bolsa y cada semana en bolsas de más o de menos', () => {
  const state = ready();
  const liquid = twoWeeks(state, 4, 5);
  // 60 vasos de 16 oz la primera semana y 30 la segunda.
  state.stock.push(
    move(liquid, -60 * 16, 'delivery', noon('2026-12-09')),
    move(liquid, -30 * 16, 'delivery', noon('2026-12-16')),
  );

  const { rows, total, tolerance } = liquidYield(state);
  expect(tolerance).toBe(YIELD_TOLERANCE_BAGS);
  expect(rows).toHaveLength(1);
  const [row] = rows;
  // 90 vasos con 9 bolsas: una bolsa rinde 10 vasos de 16 oz.
  expect(row).toMatchObject({ flavorId: flavorOf(state), cups: 90, bags: near(9), perBag: near(10) });
  // Con ese histórico la primera semana debía gastar 6 bolsas y gastó 4; la segunda, 3 y gastó 5.
  expect(row.weeks).toEqual([
    { start: MONDAY, cups: 60, bags: near(4), expected: near(6), difference: near(-2), outside: true },
    { start: NEXT_MONDAY, cups: 30, bags: near(5), expected: near(3), difference: near(2), outside: true },
  ]);
  // El mes completo es el histórico: no hay diferencia.
  expect(row.months).toEqual([
    { start: '2026-12-01', cups: 90, bags: near(9), expected: near(9), difference: near(0), outside: false },
  ]);
  // Con un solo sabor medido, el total del negocio es ese sabor.
  expect(total).toMatchObject({ flavorId: 'total', cups: 90, bags: near(9), perBag: near(10) });
  expect(total.weeks).toEqual(row.weeks);
});

it('dentro de la tolerancia la semana es normal', () => {
  const state = ready();
  const liquid = twoWeeks(state, 4, 4);
  state.stock.push(
    move(liquid, -70 * 16, 'delivery', noon('2026-12-09')),
    move(liquid, -50 * 16, 'delivery', noon('2026-12-16')),
  );
  const [row] = liquidYield(state).rows;
  expect(row.perBag).toBeCloseTo(15, 6);
  // 70 vasos pedían 4,67 bolsas y gastó 4: 0,67 de menos. Está dentro de 1,5.
  expect(row.weeks[0].difference).toBeCloseTo(-2 / 3, 6);
  expect(row.weeks[1].difference).toBeCloseTo(2 / 3, 6);
  expect(row.weeks.map((week) => week.outside)).toEqual([false, false]);
});

it('las pérdidas reportadas y las degustaciones no cuentan como gasto de la venta', () => {
  const state = ready();
  const liquid = twoWeeks(state, 4, 5);
  state.stock.push(
    move(liquid, -60 * 16, 'delivery', noon('2026-12-09')),
    move(liquid, -30 * 16, 'delivery', noon('2026-12-16')),
    // Media bolsa regada y reportada, y media en degustaciones, la segunda semana.
    move(liquid, -100, 'approved_damage', noon('2026-12-15')),
    move(liquid, -100, 'tasting', noon('2026-12-16')),
  );
  const [row] = liquidYield(state).rows;
  expect(row).toMatchObject({ cups: 90, bags: near(8), perBag: near(11.25) });
  expect(row.weeks[1]).toMatchObject({ bags: near(4) });
});

it('el cambio de tamaño en un cierre cuenta como venta y el vaso que faltó en el cuadre ya está explicado', () => {
  const state = ready();
  const liquid = twoWeeks(state, 4, 5);
  state.stock.push(
    move(liquid, -60 * 16, 'delivery', noon('2026-12-09')),
    move(liquid, -29 * 16 - 12, 'delivery', noon('2026-12-16')),
    // Un vaso cobrado de 12 oz que salió de 16 oz: el cierre devuelve las 12 y saca las 16.
    move(liquid, 12, 'closing_product_change', noon('2026-12-16')),
    move(liquid, -16, 'closing_product_change', noon('2026-12-16')),
    // Un vaso de 16 oz que faltó en el cuadre: ya es una merma valorada.
    move(liquid, -16, 'merma_served', noon('2026-12-16')),
  );
  const second = liquidIntervals(state)[1];
  expect(second.sold).toBe(30 * 16);
  expect(second.explained).toBe(16);
  const [row] = liquidYield(state).rows;
  // 90 vasos vendidos; de las 9 bolsas, 16 oz se fueron en el vaso que faltó.
  expect(row.cups).toBe(90);
  expect(row.bags).toBeCloseTo(9 - 16 / 200, 6);

  // Si el vaso aparece, la merma se devuelve y deja de explicar ese líquido.
  state.stock.push(move(liquid, 16, 'merma_served_reversed', noon('2026-12-16')));
  expect(liquidIntervals(state)[1].explained).toBeCloseTo(0, 6);
  // Una venta anulada en el cierre devuelve su líquido.
  state.stock.push(move(liquid, 16, 'closing_void', noon('2026-12-16')));
  expect(liquidIntervals(state)[1].sold).toBe(29 * 16);
});

it('con pocas bolsas medidas todavía no hay histórico ni comparación', () => {
  const state = ready();
  const liquid = twoWeeks(state, 1, 1);
  state.stock.push(move(liquid, -30 * 16, 'delivery', noon('2026-12-09')));
  const [row] = liquidYield(state).rows;
  expect(row.bags).toBeLessThan(YIELD_MIN_BAGS);
  expect(row.perBag).toBeNull();
  expect(row.weeks).toEqual([
    { start: MONDAY, cups: 30, bags: near(1), expected: null, difference: null, outside: false },
    { start: NEXT_MONDAY, cups: 0, bags: near(1), expected: null, difference: null, outside: false },
  ]);
  // Sin lecturas no hay nada que mostrar.
  state.counts = [];
  expect(liquidYield(state).rows).toEqual([]);
  expect(liquidYield(state).total).toMatchObject({ cups: 0, bags: 0, perBag: null, weeks: [], months: [] });
});

it('con LQ-08 la venta descuenta el líquido real, y el rendimiento sigue saliendo de las onzas del vaso', () => {
  const state = ready();
  const liquid = twoWeeks(state, 4, 2);
  // La venta ya descuenta 13,3333 oz por vaso de 16 oz (una bolsa de 200 oz da 15 vasos) y lo guarda
  // en la línea del pedido.
  const sale = (cups: number, at: string) => {
    const made = order(state, cups).order;
    made.lines[0].recipe = { ounces: 16, cups: 1, beers: 0, liquid: 200 / 15 };
    state.orders.push(made);
    state.stock.push(move(liquid, (-cups * 200) / 15, 'delivery', at, made.id));
  };
  sale(60, noon('2026-12-09'));
  sale(30, noon('2026-12-16'));

  const intervals = liquidIntervals(state);
  expect(intervals.map((interval) => interval.sold)).toEqual([800, 400].map((n) => expect.closeTo(n, 6)));
  expect(intervals.map((interval) => interval.nominal)).toEqual([960, 480].map((n) => expect.closeTo(n, 6)));
  const [row] = liquidYield(state).rows;
  // 90 vasos con 6 bolsas: 15 por bolsa, lo mismo que descuenta la app. Nada queda sin explicar.
  expect(row.cups).toBeCloseTo(90, 6);
  expect(row.bags).toBeCloseTo(6, 6);
  expect(row.perBag).toBeCloseTo(15, 6);
  expect(row.weeks.map((week) => week.difference)).toEqual([0, 0].map((n) => expect.closeTo(n, 6)));
  expect(intervals.map((interval) => interval.unexplained)).toEqual([0, 0].map((n) => expect.closeTo(n, 6)));
});
