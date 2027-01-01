import { expect, it } from 'vitest';
import { dashboardData } from '../src/domain/dashboard.ts';
import { applyCommand, redactState } from '../src/domain/engine.ts';
import { employeeView } from '../src/domain/employee-view.ts';
import { lossCostBreakdown, totalLossCost } from '../src/domain/loss-valuation.ts';
import {
  componentNoun,
  mermaCalendar,
  mermaMonthReport,
  missingLossCosts,
  writtenLossCosts,
} from '../src/domain/merma-report.ts';
import type { Actor, Order, Request, State } from '../src/domain/types.ts';
import { admin, cashier, cmd, fixture, ids, NOW, order, run, support } from './support/fixture.ts';

// El turno de prueba abre el 23 de octubre de 2026 y NOW cae ese mismo día operativo.
const MONTH = '2026-10';
const DAY = '2026-10-23';
const [twelve, sixteen] = fixture().sizes;
const cup = 'cup:' + twelve.id;
const liquor = 'liquid:' + ids.flavor;
const plain = 'liquid:' + ids.plain;
const sealed = 'sealed_bag:' + ids.flavor;

function ready() {
  const state = fixture();
  state.settings[0].v4Enabled = true;
  return state;
}

/** Sin turno ni conteo, el día operativo de la pérdida sale de su fecha. */
function loss(state: State, article: string, data: Partial<NonNullable<Request['merma']>> = {}, at = NOW) {
  const request: Request = {
    id: crypto.randomUUID(),
    by: admin.id,
    at,
    type: 'difference',
    status: 'approved',
    notes: 'Pérdida ficticia',
    merma: {
      type: 'Cierre',
      article,
      quantity: 1,
      sourceId: crypto.randomUUID(),
      unitCost: 0,
      saleValue: 0,
      state: 'lost',
      accountingAt: at,
      recoveries: [],
      history: [],
      ...data,
    },
  };
  state.requests.push(request);
  return request;
}

function purchase(state: State, article: string, unitCost: number, at: string) {
  state.shipments.push({
    id: crypto.randomUUID(),
    by: admin.id,
    from: 'Tarazá',
    at,
    supplier: 'Prueba',
    items: [{ article, quantity: 10, unitCost }],
    status: 'received',
    notes: '',
  });
}

function sale(extra: Partial<Order> = {}): Order {
  const { order: created } = order(fixture());
  return { ...created, id: crypto.randomUUID(), status: 'paid', paidAt: NOW, ...extra };
}

/** Un daño reportado por el cajero y aprobado por un admin, por el camino real de la app. */
function reported(state: State, input: Record<string, unknown>) {
  let clock = NOW;
  const step = (
    s: State,
    type: Parameters<typeof cmd>[0],
    payload: Record<string, unknown>,
    actor: Actor,
  ) => {
    clock = new Date(Date.parse(clock) + 600e3).toISOString();
    const applied = applyCommand(
      s,
      cmd(type, payload, actor, { configVersion: s.settings[0].version, at: clock }),
      actor,
      clock,
    );
    expect(applied.result.status, applied.result.message).toBe('accepted');
    return applied;
  };
  const report = step(
    state,
    'report_damage',
    {
      loss: {
        reasonType: 'Derrame',
        from: NOW,
        until: NOW,
        notes: 'Se regó',
        evidenceId: ids.photo,
        ...input,
      },
    },
    cashier,
  );
  return step(report.state, 'resolve_request', { requestId: report.result.referenceId, approve: true }, admin)
    .state;
}

it('muestra cada merma con las dos medidas y suma los totales del mes', () => {
  const state = ready();
  loss(state, cup, { quantity: 2, unitCost: 3000, saleValue: 14000, shiftId: ids.shift });
  loss(state, sealed, { unitCost: 32000, shiftId: ids.shift, state: 'open' });
  loss(
    state,
    'cup:' + sixteen.id,
    { type: 'Daños', quantity: 3, unitCost: 200, reason: 'Llegó dañado' },
    '2026-10-10T16:00:00.000Z',
  );
  state.orders = [sale(), sale(), sale({ businessDate: '2026-11-02' }), sale({ status: 'voided' })];
  const report = mermaMonthReport(state, MONTH);
  // MR-21: la bolsa sellada vale en venta los vasos de 16 oz que da su líquido.
  const bag = (sixteen.alcoholPrice! / sixteen.ounces) * state.settings[0].bagOunces;

  expect(report.total.cost).toBe(6000 + 32000 + 600);
  expect(report.total.sale).toBeCloseTo(28000 + bag + 600, 6);
  expect(report.cuadre).toMatchObject({ cost: 38000, cups: 2, others: 1 });
  expect(report.cuadre.sale).toBeCloseTo(28000 + bag, 6);
  // MR-22: el vaso dañado vale su costo de mercancía en las dos medidas.
  expect(report.damages).toMatchObject({ sale: 600, cost: 600, cases: 1 });
  expect(report.cuadre.rows).toMatchObject([
    {
      article: cup,
      name: 'Vasos · 12 oz',
      quantity: 2,
      unit: 'unidades',
      day: DAY,
      shiftId: ids.shift,
      open: false,
      sale: 28000,
      cost: 6000,
      costMissing: false,
      costNotes: [],
    },
    { article: sealed, name: 'Bolsas · Sabor de prueba con licor', open: true, cost: 32000 },
  ]);
  expect(report.cuadre.rows[1].sale).toBeCloseTo(bag, 6);
  expect(report.cuadre.rows[1].saleCups).toEqual({
    cups: state.settings[0].bagOunces / sixteen.ounces,
    size: sixteen.name,
  });
  expect(report.damages.rows).toMatchObject([
    { name: 'Vasos · 16 oz', quantity: 3, day: '2026-10-10', reason: 'Llegó dañado', sale: 600, cost: 600 },
  ]);
  expect(report.types).toEqual([
    { origin: 'Faltante de conteo', cases: 2, cash: false, sale: 28000 + bag, cost: 38000 },
    { origin: 'Daño reportado', cases: 1, cash: false, sale: 600, cost: 600 },
  ]);

  // Por día: una entrada por cada día operativo del mes, con el cuadre y los daños aparte.
  expect(report.days.map((day) => day.day)).toEqual(
    Array.from({ length: 31 }, (_, index) => `2026-10-${String(index + 1).padStart(2, '0')}`),
  );
  expect(report.days.find((day) => day.day === DAY)).toEqual({
    day: DAY,
    cuadre: { sale: 28000 + bag, cost: 38000 },
    damages: { sale: 0, cost: 0 },
    cash: { sale: 0, cost: 0 },
  });
  expect(report.days.find((day) => day.day === '2026-10-10')).toMatchObject({
    cuadre: { sale: 0, cost: 0 },
    damages: { sale: 600, cost: 600 },
  });
  const sum = (key: 'sale' | 'cost') =>
    report.days.reduce((total, day) => total + day.cuadre[key] + day.damages[key], 0);
  expect({ sale: sum('sale'), cost: sum('cost') }).toEqual(report.total);

  // El calendario: el mes en semanas de lunes a domingo. El 1 de octubre de 2026 fue jueves.
  const weeks = mermaCalendar(report);
  expect(weeks.map((week) => week.days.map((day) => (day ? Number(day.day.slice(8)) : 0)))).toEqual([
    [0, 0, 0, 1, 2, 3, 4],
    [5, 6, 7, 8, 9, 10, 11],
    [12, 13, 14, 15, 16, 17, 18],
    [19, 20, 21, 22, 23, 24, 25],
    [26, 27, 28, 29, 30, 31, 0],
  ]);
  const inCalendar = (day: string) => weeks.flatMap((week) => week.days).find((item) => item?.day === day);
  // Cada día lleva cuántas mermas tiene de cada clase: así se marca aunque todavía no tenga valor.
  expect(inCalendar(DAY)).toMatchObject({ cuadreRows: 2, damageRows: 0, cuadre: { cost: 38000 } });
  expect(inCalendar('2026-10-10')).toMatchObject({ cuadreRows: 0, damageRows: 1, damages: { cost: 600 } });
  expect(inCalendar('2026-10-20')).toMatchObject({ cuadreRows: 0, damageRows: 0 });
  // El total de cada semana es la suma de sus días, y las semanas suman el mes.
  for (const week of weeks)
    expect(week.cost).toBeCloseTo(
      week.days.reduce((total, day) => total + (day ? day.cuadre.cost + day.damages.cost : 0), 0),
      6,
    );
  expect(weeks.reduce((total, week) => total + week.sale, 0)).toBeCloseTo(report.total.sale, 6);
  expect(weeks.reduce((total, week) => total + week.cost, 0)).toBeCloseTo(report.total.cost, 6);

  // Las ventas del mes son las mismas del Panel: dos ventas pagadas de octubre.
  expect(report.sales).toBe(2 * 14000);
  expect(report.sales).toBe(
    dashboardData(state, { from: '2026-10-01', to: '2026-10-31', shiftId: '' }).amount,
  );
});

it('toma el mes por día operativo: la madrugada cuenta para el día anterior', () => {
  const state = ready();
  // 4 a. m. del 1 de noviembre en Colombia: antes del corte, sigue siendo 31 de octubre.
  const night = loss(state, cup, { type: 'Daños', unitCost: 100 }, '2026-11-01T09:00:00.000Z');
  // 7 a. m. del 1 de noviembre: ya es noviembre.
  const morning = loss(state, cup, { type: 'Daños', unitCost: 200 }, '2026-11-01T12:00:00.000Z');
  // 4 a. m. del 1 de octubre: todavía es 30 de septiembre.
  loss(state, cup, { type: 'Daños', unitCost: 400 }, '2026-10-01T09:00:00.000Z');

  const october = mermaMonthReport(state, MONTH);
  expect(october.damages.rows.map((row) => [row.id, row.day])).toEqual([[night.id, '2026-10-31']]);
  expect(october.total.cost).toBe(100);
  expect(october.days.at(-1)).toMatchObject({ day: '2026-10-31', damages: { cost: 100 } });

  const november = mermaMonthReport(state, '2026-11');
  expect(november.damages.rows.map((row) => row.id)).toEqual([morning.id]);
  expect(november.days).toHaveLength(30);
  expect(mermaMonthReport(state, '2026-09').total.cost).toBe(400);
});

it('dice de qué compra salió el costo estimado', () => {
  const state = ready();
  // El vaso se compró después de la pérdida; la bolsa, antes.
  purchase(state, 'package:' + twelve.id, 10200, '2026-10-25T15:00:00.000Z');
  purchase(state, sealed, 32000, '2026-10-20T15:00:00.000Z');
  const breakdown = lossCostBreakdown(state, { [cup]: 1, [liquor]: 12, coronita: 1 }, NOW);
  // Estimado sin compra: el costo salió del catálogo.
  breakdown.coronita = { quantity: 1, unitCost: 45, source: 'estimated' };
  loss(state, cup, {
    shiftId: ids.shift,
    saleValue: 14000,
    components: { [liquor]: 12, coronita: 1 },
    costBreakdown: breakdown,
    unitCost: totalLossCost(breakdown),
  });
  loss(state, 'coronita', { type: 'Daños', unitCost: 45, costBreakdown: { coronita: breakdown.coronita } });
  const report = mermaMonthReport(state, MONTH);

  expect(report.cuadre.rows[0]).toMatchObject({
    cost: 10200 / state.settings[0].cupPackageUnits + (12 * 32000) / state.settings[0].bagOunces + 45,
    costMissing: false,
    costNotes: [
      { component: 'Vaso', of: 'del vaso', own: true, source: 'estimated', purchaseDays: ['2026-10-25'] },
      { component: 'Coronitas', of: 'de Coronitas', own: false, source: 'estimated', purchaseDays: [] },
    ],
  });
  expect(report.damages.rows[0].costNotes).toEqual([
    { component: 'Coronitas', of: 'de Coronitas', own: true, source: 'estimated', purchaseDays: [] },
  ]);
  expect(report).toMatchObject({ estimated: 2, missing: 0 });
});

it('marca el costo que falta, entero o de un componente', () => {
  const state = ready();
  purchase(state, sealed, 32000, '2026-10-20T15:00:00.000Z');
  // Nunca se ha comprado ese vaso.
  const alone = lossCostBreakdown(state, { [cup]: 1 }, NOW);
  loss(state, cup, { type: 'Daños', costMissing: true, costBreakdown: alone });
  const served = lossCostBreakdown(state, { [cup]: 1, [liquor]: 12 }, NOW);
  loss(state, cup, {
    shiftId: ids.shift,
    saleValue: 14000,
    costMissing: true,
    costBreakdown: served,
    unitCost: totalLossCost(served),
  });
  // Pérdida vieja: sin desglose, solo la marca de que falta el costo.
  loss(state, sealed, { type: 'Transporte', costMissing: true });
  const report = mermaMonthReport(state, MONTH);
  const missingCup = { component: 'Vaso', of: 'del vaso', own: true, source: 'missing', purchaseDays: [] };

  expect(report.damages.rows[0]).toMatchObject({ cost: 0, costMissing: true, costNotes: [missingCup] });
  expect(report.cuadre.rows[0].cost).toBeCloseTo((12 * 32000) / state.settings[0].bagOunces, 6);
  expect(report.cuadre.rows[0]).toMatchObject({ costMissing: false, costNotes: [missingCup] });
  expect(report.damages.rows[1]).toMatchObject({
    reason: 'Daño o faltante de transporte',
    costMissing: true,
    costNotes: [{ component: 'Bolsa', of: 'de la bolsa', own: true, source: 'missing' }],
  });
  expect(report).toMatchObject({ estimated: 0, missing: 3 });
});

it('MR-23 el líquido regado y la bolsa rota valen su costo; la bolsa que falta, los vasos que da', () => {
  // 80 oz de un sabor sin licor reportadas por el camino real, con costo de compra.
  const stocked = ready();
  purchase(stocked, plain, 50, '2026-10-20T15:00:00.000Z');
  const state = reported(stocked, { kind: 'other', what: 'Falla de máquina', article: plain, quantity: 80 });
  // Un reporte anterior a la regla que guardó precio de venta: tampoco cuenta como venta.
  loss(
    state,
    liquor,
    { type: 'Reportadas', quantity: 32, unitCost: 100, saleValue: 1000 },
    '2026-10-23T18:00:00.000Z',
  );
  // Una bolsa sellada rota y una que faltó en el cuadre.
  loss(
    state,
    sealed,
    { type: 'Reportadas', unitCost: 32000, reason: 'Se rompió' },
    '2026-10-23T19:00:00.000Z',
  );
  loss(state, sealed, { unitCost: 32000, shiftId: ids.shift });
  const before = structuredClone(state);
  const report = mermaMonthReport(state, MONTH);

  expect(report.damages.rows.map((row) => [row.article, row.sale, row.cost, row.saleCups])).toEqual([
    [plain, 4000, 4000, undefined],
    [liquor, 3200, 3200, undefined],
    [sealed, 32000, 32000, undefined],
  ]);
  expect(report.damages.rows.every((row) => row.saleAtCost)).toBe(true);
  expect(report.damages).toMatchObject({ sale: 39200, cost: 39200 });
  // La bolsa que desapareció sí se mide a precio de venta: los vasos de 16 oz que da.
  const bag = (sixteen.alcoholPrice! / sixteen.ounces) * state.settings[0].bagOunces;
  expect(report.cuadre.rows).toHaveLength(1);
  expect(report.cuadre.rows[0].sale).toBeCloseTo(bag, 6);
  expect(report.cuadre.rows[0]).toMatchObject({ article: sealed, cost: 32000 });
  expect(report.cuadre.rows[0].saleAtCost).toBeUndefined();
  expect(report.cuadre.rows[0].saleCups).toEqual({
    cups: state.settings[0].bagOunces / sixteen.ounces,
    size: sixteen.name,
  });
  expect(state).toEqual(before);
});

it('MR-23 un granizado que se riega vale su mercancía: vaso, líquido y dulces, sin precio de venta', () => {
  const served = { kind: 'served', sizeId: twelve.id, flavorIds: [ids.flavor], quantity: 1, withCandy: true };
  const stocked = ready();
  for (const article of [cup, liquor, 'supply:bombones'])
    purchase(stocked, article, 100, '2026-10-20T15:00:00.000Z');
  const report = mermaMonthReport(reported(stocked, served), MONTH);

  expect(report.damages.rows.length).toBeGreaterThan(2);
  expect(report.damages.rows.map((row) => row.article)).toEqual(expect.arrayContaining([cup, liquor]));
  expect(report.damages.cost).toBeGreaterThan(0);
  expect(report.damages.sale).toBe(report.damages.cost);
  expect(report.damages.rows.every((row) => row.sale === row.cost)).toBe(true);
  expect(report.damages.cases).toBe(1);
  expect(report.total).toEqual({ sale: report.damages.cost, cost: report.damages.cost });
  expect(report.types).toMatchObject([{ origin: 'Daño reportado', cases: 1, sale: report.damages.cost }]);

  // Si el vaso se conservó, el vaso no se pierde: quedan el líquido y los dulces, a su costo.
  const keptStocked = ready();
  for (const article of [cup, liquor, 'supply:bombones'])
    purchase(keptStocked, article, 100, '2026-10-20T15:00:00.000Z');
  const kept = mermaMonthReport(reported(keptStocked, { ...served, keptCup: true }), MONTH);
  expect(kept.damages.rows.some((row) => row.article === cup)).toBe(false);
  expect(kept.damages.cost).toBeGreaterThan(0);
  expect(kept.damages.sale).toBe(kept.damages.cost);
});

it('MR-24: la plata que faltó suma en el total y sale en el calendario, igual en las dos medidas', () => {
  const state = ready();
  loss(state, 'cash', { type: 'Efectivo', quantity: 5000, unitCost: 1, saleValue: 1, shiftId: ids.shift });
  // Entregado sin pagar: llega como merma de cierre, pero es plata.
  loss(state, 'cash', { type: 'Cierre', quantity: 14000, unitCost: 1, saleValue: 1, shiftId: ids.shift });
  const report = mermaMonthReport(state, MONTH);

  expect(report.types).toEqual([
    { origin: 'Faltante de efectivo', cases: 2, cash: true, sale: 19000, cost: 19000 },
  ]);
  // No es mercancía: no entra al cuadre ni a los daños, ni cuenta como vaso.
  expect(report.cuadre.rows).toEqual([]);
  expect(report.damages.rows).toEqual([]);
  expect(report.cuadre).toMatchObject({ cups: 0, others: 0 });
  // Sí es merma: suma en el total, con el mismo importe en las dos medidas.
  expect(report.cash).toMatchObject({ sale: 19000, cost: 19000 });
  expect(report.cash.rows).toMatchObject([
    {
      name: 'Efectivo',
      cash: true,
      day: DAY,
      sale: 5000,
      cost: 5000,
      shiftId: ids.shift,
      costMissing: false,
    },
    { name: 'Efectivo', cash: true, day: DAY, sale: 14000, cost: 14000 },
  ]);
  expect(report.total).toEqual({ sale: 19000, cost: 19000 });
  expect(report.missing).toBe(0);
  expect(report.estimated).toBe(0);
  // Y sale el día en que pasó, aparte del cuadre y de los daños.
  expect(report.days.find((day) => day.day === DAY)).toEqual({
    day: DAY,
    cuadre: { sale: 0, cost: 0 },
    damages: { sale: 0, cost: 0 },
    cash: { sale: 19000, cost: 19000 },
  });
  const weeks = mermaCalendar(report);
  const inCalendar = weeks.flatMap((week) => week.days).find((item) => item?.day === DAY);
  expect(inCalendar).toMatchObject({ cashRows: 2, cuadreRows: 0, damageRows: 0, cash: { cost: 19000 } });
  expect(weeks.reduce((total, week) => total + week.cost, 0)).toBe(19000);

  // Lo recuperado ya no es merma: si la plata aparece, deja de contar.
  const found = state.requests.find((request) => request.merma?.quantity === 5000)!.merma!;
  found.recoveries.push({
    id: crypto.randomUUID(),
    by: admin.id,
    at: NOW,
    kind: 'cash',
    amount: 5000,
    notes: '',
    quantity: 5000,
  });
  expect(mermaMonthReport(state, MONTH).total).toEqual({ sale: 14000, cost: 14000 });
});

it('deja fuera lo reemplazado, lo recuperado y lo anterior al reinicio de mermas', () => {
  const state = ready();
  const recovery = { id: crypto.randomUUID(), by: admin.id, at: NOW, kind: 'product', amount: 0, notes: '' };
  loss(state, cup, { unitCost: 3000, saleValue: 14000, shiftId: ids.shift, superseded: true });
  loss(state, cup, {
    unitCost: 3000,
    saleValue: 14000,
    shiftId: ids.shift,
    state: 'reconciled',
    recoveries: [{ ...recovery, quantity: 1 }],
  });
  // De tres vasos volvió uno: siguen perdidos dos.
  const partial = loss(state, cup, {
    quantity: 3,
    unitCost: 3000,
    saleValue: 14000,
    shiftId: ids.shift,
    state: 'partial',
    recoveries: [{ ...recovery, quantity: 1 }],
  });
  const report = mermaMonthReport(state, MONTH);
  expect(report.cuadre.rows).toMatchObject([
    { id: partial.id, quantity: 2, sale: 28000, cost: 6000, open: true },
  ]);
  expect(report.total).toEqual({ sale: 28000, cost: 6000 });
  expect(report.cuadre.cups).toBe(2);

  state.settings[0].v4 = { lossTrackingFrom: '2026-10-24' };
  expect(mermaMonthReport(state, MONTH).cuadre.rows).toEqual([]);
});

it('no lleva personas: ni quién registró ni de quién era el turno', () => {
  const state = reported(ready(), { kind: 'served', sizeId: twelve.id, flavorIds: [ids.flavor] });
  loss(state, cup, { unitCost: 3000, saleValue: 14000, shiftId: ids.shift });
  const report = mermaMonthReport(state, MONTH);
  expect(report.cuadre.rows).toHaveLength(1);
  expect(report.damages.rows.length).toBeGreaterThan(0);
  const text = JSON.stringify(report);
  for (const person of [ids.admin, ids.other, ids.cashier, ids.support, ids.owner])
    expect(text).not.toContain(person);
});

it('nombra el componente en los avisos de costo', () => {
  expect(componentNoun(cup, 'Vasos · 12 oz')).toEqual({ component: 'Vaso', of: 'del vaso' });
  expect(componentNoun(liquor, 'Líquido · Sabor')).toEqual({ component: 'Líquido', of: 'del líquido' });
  expect(componentNoun(sealed, 'Bolsas · Sabor')).toEqual({ component: 'Bolsa', of: 'de la bolsa' });
  expect(componentNoun('package:x', 'Paquetes · 12 oz')).toEqual({
    component: 'Paquete',
    of: 'del paquete',
  });
  expect(componentNoun('coronita', 'Coronitas')).toEqual({ component: 'Coronitas', of: 'de Coronitas' });
});

it('MR-21 lo que no tiene precio de venta propio vale su costo en las dos medidas', () => {
  const state = ready();
  const candy = 'supply:bombones';
  loss(state, candy, { type: 'Reportadas', quantity: 40, unitCost: 25, reason: 'Se mojaron' });
  // El paquete cerrado que faltó en el cuadre vale un granizado con licor por cada vaso.
  loss(state, 'package:' + sixteen.id, { unitCost: 9000, shiftId: ids.shift });
  // MR-22: un vaso dañado no es un vaso que faltó. Vale solo su costo de mercancía.
  loss(state, cup, { type: 'Reportadas', unitCost: 250, reason: 'Defecto de fábrica' });
  loss(state, 'package:' + twelve.id, { type: 'Reportadas', unitCost: 9000, reason: 'Se mojó' });
  const report = mermaMonthReport(state, MONTH);

  expect(report.damages.rows).toMatchObject([
    { article: candy, sale: 1000, cost: 1000, saleAtCost: true },
    { article: cup, sale: 250, cost: 250, saleAtCost: true },
    { article: 'package:' + twelve.id, sale: 9000, cost: 9000, saleAtCost: true },
  ]);
  expect(report.cuadre.rows).toMatchObject([
    { sale: (sixteen.alcoholPrice ?? sixteen.plainPrice!) * state.settings[0].cupPackageUnits, cost: 9000 },
  ]);
});

it('lista lo que nunca se ha comprado, de las mermas de cualquier mes, por artículo de compra', () => {
  const state = ready();
  const pack = 'package:' + twelve.id;
  const bag = 'sealed_bag:' + ids.plain;
  purchase(state, sealed, 32000, '2026-10-20T15:00:00.000Z');
  const missing = (article: string, quantity = 1) => ({
    quantity,
    costMissing: true,
    costBreakdown: lossCostBreakdown(state, { [article]: quantity }, NOW),
  });
  const recovery = { id: crypto.randomUUID(), by: admin.id, at: NOW, kind: 'product', amount: 0, notes: '' };
  // El vaso y su paquete comparten costo: el del paquete. Una es de octubre y la otra de septiembre.
  loss(state, cup, { type: 'Daños', ...missing(cup) });
  loss(state, pack, missing(pack), '2026-09-10T16:00:00.000Z');
  // Vaso servido: falta el costo del vaso; el líquido sí tiene compra.
  const served = lossCostBreakdown(state, { [cup]: 1, [liquor]: 12 }, NOW);
  loss(state, cup, {
    shiftId: ids.shift,
    costMissing: true,
    costBreakdown: served,
    unitCost: totalLossCost(served),
  });
  loss(state, 'coronita', { type: 'Daños', ...missing('coronita', 2) }, '2026-08-05T16:00:00.000Z');
  // Pérdida vieja sin desglose: solo la marca de que falta el costo.
  loss(state, plain, { type: 'Transporte', quantity: 24, costMissing: true });
  // No cuentan: lo reemplazado, lo recuperado, el efectivo y lo que ya tiene costo.
  loss(state, 'nevera', { ...missing('nevera'), superseded: true });
  loss(state, 'nevera', {
    ...missing('nevera'),
    state: 'reconciled',
    recoveries: [{ ...recovery, quantity: 1 }],
  });
  loss(state, 'cash', { type: 'Efectivo', quantity: 5000, unitCost: 1, saleValue: 1 });
  loss(state, sealed, { unitCost: 32000, costBreakdown: lossCostBreakdown(state, { [sealed]: 1 }, NOW) });
  const before = structuredClone(state);

  const list = missingLossCosts(state);
  expect(list).toEqual([
    {
      article: bag,
      name: 'Bolsas · Sabor de prueba sin licor',
      unit: '1 bolsa',
      losses: 1,
      purchased: false,
    },
    { article: 'coronita', name: 'Coronitas', unit: '1 coronita', losses: 1, purchased: false },
    {
      article: pack,
      name: 'Paquetes · 12 oz',
      unit: `1 paquete de ${state.settings[0].cupPackageUnits} vasos`,
      losses: 3,
      purchased: false,
    },
  ]);
  expect(writtenLossCosts(state)).toEqual([]);
  // Solo lectura y sin personas.
  expect(state).toEqual(before);
  for (const person of [ids.admin, ids.other, ids.cashier, ids.support, ids.owner])
    expect(JSON.stringify(list)).not.toContain(person);

  // Al escribir el costo del paquete, sus tres mermas quedan valoradas y salen de la lista.
  const saved = run(state, 'v4', { action: 'reference_cost', article: pack, cost: 10000 }, admin).state;
  expect(missingLossCosts(saved).map((item) => item.article)).toEqual([bag, 'coronita']);
  expect(writtenLossCosts(saved)).toEqual([
    {
      article: pack,
      name: 'Paquetes · 12 oz',
      unit: `1 paquete de ${state.settings[0].cupPackageUnits} vasos`,
      cost: 10000,
    },
  ]);
  const october = mermaMonthReport(saved, MONTH);
  expect(mermaMonthReport(state, MONTH)).toMatchObject({ missing: 3, estimated: 0 });
  expect(october).toMatchObject({ missing: 1, estimated: 2 });
  expect(october.damages.rows[0]).toMatchObject({
    article: cup,
    cost: 10000 / state.settings[0].cupPackageUnits,
    costMissing: false,
    costNotes: [{ component: 'Vaso', own: true, source: 'estimated', purchaseDays: [] }],
  });
  // Con la primera compra con precio, el costo escrito deja de valer.
  purchase(saved, pack, 9000, NOW);
  expect(writtenLossCosts(saved)).toEqual([]);
});

it('separa lo que ya tiene compra: sus mermas se mandan a valorar con ella, sin escribir costo', () => {
  const state = ready();
  const units = state.settings[0].cupPackageUnits;
  const pack = 'package:' + twelve.id;
  const bigCup = 'cup:' + sixteen.id;
  const bigPack = {
    article: 'package:' + sixteen.id,
    name: 'Paquetes · 16 oz',
    unit: `1 paquete de ${units} vasos`,
  };
  // Nunca se ha comprado: se le escribe el costo.
  loss(state, bigCup, {
    type: 'Daños',
    costMissing: true,
    costBreakdown: lossCostBreakdown(state, { [bigCup]: 1 }, NOW),
  });
  // Caso real de diciembre: dos pérdidas viejas, sin desglose, y la compra del paquete llegó después.
  // Vaso servido con el total parcial de la valoración anterior (líquido y dulces; el vaso en cero).
  const served = loss(
    state,
    cup,
    { costMissing: true, unitCost: 4072, components: { [liquor]: 12 } },
    '2026-10-08T16:00:00.000Z',
  );
  // Vaso vacío guardado en cero.
  const empty = loss(state, cup, { costMissing: true, emptyCup: true }, '2026-10-09T16:00:00.000Z');
  purchase(state, pack, 10200, '2026-10-10T16:00:00.000Z');

  expect(missingLossCosts(state)).toEqual([
    {
      article: pack,
      name: 'Paquetes · 12 oz',
      unit: `1 paquete de ${units} vasos`,
      losses: 2,
      purchased: true,
    },
    { ...bigPack, losses: 1, purchased: false },
  ]);
  expect(mermaMonthReport(state, MONTH)).toMatchObject({ missing: 3 });

  // «Valorar con la compra»: la acción va sin costo y no escribe nada.
  const valued = run(state, 'v4', { action: 'reference_cost', article: pack }, admin);
  expect(valued.result.message).toBe(
    'Paquetes · 12 oz ya tiene una compra con precio: sus mermas toman ese costo.',
  );
  expect(valued.state.settings[0].v5?.referenceCosts).toBeUndefined();
  expect(writtenLossCosts(valued.state)).toEqual([]);
  // Las dos salen de la lista; queda lo que nunca se ha comprado.
  expect(missingLossCosts(valued.state)).toEqual([{ ...bigPack, losses: 1, purchased: false }]);
  const merma = (request: Request) => valued.state.requests.find((row) => row.id === request.id)!.merma!;
  expect(merma(served)).toMatchObject({ unitCost: 4072 + 10200 / units, costMissing: false });
  expect(merma(empty)).toMatchObject({ unitCost: 10200 / units, costMissing: false });
  const report = mermaMonthReport(valued.state, MONTH);
  expect(report).toMatchObject({ missing: 1 });
  expect(report.cuadre.rows.filter((row) => row.article === cup).map((row) => row.cost)).toEqual(
    expect.arrayContaining([4072 + 10200 / units, 10200 / units]),
  );
});

it('el costo escrito por un admin no llega a caja ni a apoyo', () => {
  const state = ready();
  loss(state, 'coronita', {
    type: 'Daños',
    costMissing: true,
    costBreakdown: lossCostBreakdown(state, { coronita: 1 }, NOW),
  });
  const full = run(
    state,
    'v4',
    { action: 'reference_cost', article: 'coronita', cost: 987654321 },
    admin,
  ).state;
  const written = { coronita: { cost: 987654321, by: admin.id, at: NOW } };
  expect(full.settings[0].v5?.referenceCosts).toEqual(written);
  expect(redactState(full, admin, NOW).settings[0].v5?.referenceCosts).toEqual(written);

  for (const actor of [cashier, support])
    for (const view of [redactState(full, actor, NOW), employeeView(full, actor, NOW)]) {
      expect(view.settings[0].v5).toBeDefined();
      expect(view.settings[0].v5?.referenceCosts).toBeUndefined();
      // Lo que viaja: ni la lista, ni el valor, ni la bitácora donde quedó escrito.
      expect(view.audit).toEqual([]);
      expect(JSON.stringify(view)).not.toContain('referenceCosts');
      expect(JSON.stringify(view)).not.toMatch(/987\.?654\.?321/);
      expect(missingLossCosts(view)).toEqual([]);
      expect(writtenLossCosts(view)).toEqual([]);
    }
});
