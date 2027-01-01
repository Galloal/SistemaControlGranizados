import { expect, it } from 'vitest';
import type { YieldPeriod, YieldRow } from '../src/domain/performance-report.ts';
import {
  appCupsPerBag,
  appCupsText,
  candyNumber,
  candyYieldRows,
  dayRangeLabel,
  defaultYieldChoice,
  monthLabel,
  weekRangeLabel,
  yieldBand,
  yieldBar,
  yieldChoices,
  yieldChoiceTitle,
  yieldDifferenceText,
  yieldFacts,
  yieldHeadline,
  yieldHistoryRows,
  yieldNumber,
  yieldPeriodRows,
  yieldRowLabel,
  yieldStatus,
  yieldSummary,
  yieldTone,
} from '../src/domain/yield-view.ts';
import { netBagOunces } from '../src/domain/v5-inventory.ts';
import { fixture } from './support/fixture.ts';

// La pantalla «Rendimiento»: qué períodos ofrece, cómo los nombra, en qué orden van los sabores y qué
// dice cada línea. Los números vienen de `liquidYield` (tests/rendimiento.test.ts).

/** Un período con histórico de 10 vasos por bolsa: debía gastar `cups / 10` y gastó `difference` más. */
const period = (start: string, difference: number | null, cups = 100): YieldPeriod => ({
  start,
  cups,
  bags: cups / 10 + (difference ?? 0),
  expected: difference === null ? null : cups / 10,
  difference,
  outside: difference !== null && Math.abs(difference) > 1.5,
});
const flavor = (name: string, weeks: YieldPeriod[], months: YieldPeriod[] = [], perBag: number | null = 10) =>
  ({ flavorId: name, name, cups: 900, bags: 90, perBag, weeks, months }) satisfies YieldRow;

it('la semana se nombra por su rango, de lunes a domingo', () => {
  expect(weekRangeLabel('2026-12-07')).toBe('7–13 dic');
  expect(weekRangeLabel('2026-12-28')).toBe('28 dic – 3 ene');
  expect(weekRangeLabel('2026-11-30')).toBe('30 nov – 6 dic');
  expect(monthLabel('2026-12-01')).toBe('Diciembre');
  expect(monthLabel('2027-01-01')).toBe('Enero');
  // Lo mismo para cualquier par de días: un paquete de dulces de una apertura a la siguiente.
  expect(dayRangeLabel('2026-12-01', '2026-12-08')).toBe('1–8 dic');
  expect(dayRangeLabel('2026-12-26', '2027-01-04')).toBe('26 dic – 4 ene');
  expect(dayRangeLabel('2026-12-05', '2026-12-05')).toBe('5 dic');
});

it('los números van con coma, con un decimal fijo en bolsas y sin «-0»', () => {
  expect(yieldNumber(17.64)).toBe('17,6');
  expect(yieldNumber(15)).toBe('15,0');
  expect(yieldNumber(1234.56)).toBe('1.234,6');
  expect(yieldNumber(-0.04)).toBe('0,0');
  expect(yieldNumber(-0.3, 0)).toBe('0');
  expect(candyNumber(520)).toBe('520');
  expect(candyNumber(35.27)).toBe('35,3');
  expect(candyNumber(-0)).toBe('0');
  expect(candyNumber(-13)).toBe('-13');
});

it('ofrece las últimas cuatro semanas con datos y los dos últimos meses, y abre en la semana más nueva', () => {
  const rows = [
    flavor(
      'Mango Biche',
      ['2026-11-16', '2026-11-23', '2026-12-07', '2026-12-14'].map((start) => period(start, 0)),
      [period('2026-11-01', 0), period('2026-12-01', 0)],
    ),
    // Otro sabor trae una semana que el primero no tiene y el mes siguiente.
    flavor(
      'Fresa Boom',
      ['2026-11-30', '2026-12-28'].map((start) => period(start, 0)),
      [period('2026-12-01', 0), period('2027-01-01', 0)],
    ),
  ];
  const choices = yieldChoices(rows);
  expect(choices).toEqual([
    { kind: 'week', start: '2026-11-30', label: '30 nov – 6 dic' },
    { kind: 'week', start: '2026-12-07', label: '7–13 dic' },
    { kind: 'week', start: '2026-12-14', label: '14–20 dic' },
    { kind: 'week', start: '2026-12-28', label: '28 dic – 3 ene' },
    // El mes que acaba de cerrar sigue a la mano cuando el nuevo apenas empieza.
    { kind: 'month', start: '2026-12-01', label: 'Diciembre' },
    { kind: 'month', start: '2027-01-01', label: 'Enero' },
  ]);
  expect(defaultYieldChoice(choices)).toMatchObject({ kind: 'week', start: '2026-12-28' });
  expect(yieldChoiceTitle(choices[1])).toBe('Semana del 7–13 dic');
  expect(yieldChoiceTitle(choices[4])).toBe('Diciembre');
  expect(yieldChoiceTitle(choices[5])).toBe('Enero');
  // Sin lecturas no hay nada que ofrecer.
  expect(yieldChoices([])).toEqual([]);
  expect(defaultYieldChoice([])).toBeUndefined();
});

it('en un período van primero los sabores que más se alejaron y al final los que no tienen histórico', () => {
  const week = '2026-12-14';
  const rows = [
    flavor('Mango Biche', [period(week, 0.4)]),
    flavor('Sin histórico', [period(week, null)], [], null),
    flavor('Ojo de Diablo', [period(week, 2.2)]),
    flavor('Fresa Boom', [period(week, -1.8)]),
    // No tiene esa semana: no sale.
    flavor('Cool Blue', [period('2026-12-07', 3)]),
  ];
  const [choice] = yieldChoices(rows).filter((item) => item.start === week);
  const list = yieldPeriodRows(rows, choice);
  expect(list.map((row) => row.name)).toEqual([
    'Ojo de Diablo',
    'Fresa Boom',
    'Mango Biche',
    'Sin histórico',
  ]);
  expect(list[0]).toMatchObject({ flavorId: 'Ojo de Diablo', perBag: 10, period: { start: week } });
  expect(yieldSummary(list)).toBe('Se salieron 2 sabores: Ojo de Diablo y Fresa Boom.');
  expect(yieldSummary(list.slice(1))).toBe('Se salió 1 sabor: Fresa Boom.');
  expect(yieldSummary(list.slice(2))).toBe('Todo dentro de lo normal.');
  expect(yieldSummary(list.slice(3))).toBe('Todavía no hay histórico para comparar.');
  const three = yieldPeriodRows(
    ['Uno', 'Dos', 'Tres'].map((name, index) => flavor(name, [period(week, 3 - index * 0.1)])),
    choice,
  );
  expect(yieldSummary(three)).toBe('Se salieron 3 sabores: Uno, Dos y Tres.');
});

it('cada línea se arma por piezas: qué, cuánto y cómo quedó', () => {
  expect(yieldDifferenceText(2.2)).toBe('2,2 bolsas de más');
  expect(yieldDifferenceText(-0.74)).toBe('0,7 bolsas de menos');
  expect(yieldDifferenceText(1)).toBe('1,0 bolsas de más');
  // Con un decimal no se alcanza a ver.
  expect(yieldDifferenceText(0.04)).toBe('igual');
  expect(yieldDifferenceText(-0.04)).toBe('igual');
  expect(yieldDifferenceText(null)).toBe('Pocas bolsas medidas');

  const row = (name: string, difference: number | null) => ({
    flavorId: name,
    name,
    perBag: 10,
    period: period('2026-12-14', difference, 390),
  });
  expect(yieldRowLabel(row('Ojo de Diablo', 2.2))).toBe(
    'Ojo de Diablo · 2,2 bolsas de más · Fuera de lo normal',
  );
  expect(yieldRowLabel(row('Mango Biche', -0.7))).toBe('Mango Biche · 0,7 bolsas de menos');
  expect(yieldRowLabel(row('Cool Blue', 0))).toBe('Cool Blue · igual');
  expect(yieldRowLabel(row('Santorini', null))).toBe('Santorini · Pocas bolsas medidas');

  expect(yieldStatus(period('2026-12-14', 2.2))).toEqual({ text: 'Fuera de lo normal', tone: 'orange' });
  expect(yieldStatus(period('2026-12-14', -1.5))).toEqual({ text: 'Dentro de lo normal', tone: 'neutral' });
  expect(yieldStatus(period('2026-12-14', null))).toBeNull();
  expect(yieldTone(period('2026-12-14', 2.2))).toBe('more');
  expect(yieldTone(period('2026-12-14', -2.2))).toBe('less');
  expect(yieldTone(period('2026-12-14', 1.2))).toBe('normal');
  expect(yieldTone(period('2026-12-14', null))).toBe('normal');

  expect(yieldFacts(period('2026-12-14', 2.2, 390))).toEqual([
    ['Vendió', '390 vasos de 16 oz'],
    ['Debía gastar', '39,0 bolsas'],
    ['Gastó', '41,2 bolsas'],
  ]);
  // Sin histórico no hay «Debía gastar»; un solo vaso va en singular y medio vaso de devolución no deja «-0».
  expect(yieldFacts(period('2026-12-14', null, 1))).toEqual([
    ['Vendió', '1 vaso de 16 oz'],
    ['Gastó', '0,1 bolsas'],
  ]);
  expect(yieldFacts(period('2026-12-14', null, -0.4))[0]).toEqual(['Vendió', '0 vasos de 16 oz']);
  expect(yieldFacts(period('2026-12-14', 0, 1234.4))[0]).toEqual(['Vendió', '1.234 vasos de 16 oz']);
});

it('la barra sale del centro, llega hasta ±3 bolsas y la franja marca la tolerancia', () => {
  expect(yieldBar(1.5)).toEqual({ left: 50, width: 25, clipped: false });
  expect(yieldBar(-1.5)).toEqual({ left: 25, width: 25, clipped: false });
  expect(yieldBar(-3)).toEqual({ left: 0, width: 50, clipped: false });
  // Lo que pasa de la escala se recorta.
  expect(yieldBar(4.6)).toEqual({ left: 50, width: 50, clipped: true });
  expect(yieldBar(-7)).toEqual({ left: 0, width: 50, clipped: true });
  expect(yieldBand(1.5)).toEqual({ left: 25, width: 50 });
});

it('el histórico por sabor va del que más rinde al que menos, con los de pocas bolsas al final', () => {
  const rows = [
    { ...flavor('Mango Biche', []), perBag: 14.2 },
    { ...flavor('Santorini', []), perBag: null, bags: 2 },
    { ...flavor('Ojo de Diablo', []), perBag: 17.6 },
    { ...flavor('Cool Blue', []), perBag: null, bags: 2.5 },
  ];
  expect(yieldHistoryRows(rows).map((row) => row.name)).toEqual([
    'Ojo de Diablo',
    'Mango Biche',
    'Cool Blue',
    'Santorini',
  ]);
  // No cambia el orden de lo que recibe.
  expect(rows[0].name).toBe('Mango Biche');
});

it('la frase que abre dice cuánto rinde una bolsa y qué descuenta la app', () => {
  const state = fixture();
  state.settings[0].v5 = { activatedAt: '2026-12-01T05:00:00.000Z' };
  // Sin el ajuste la app descuenta el vaso completo: lo que entra al tanque entre 16 oz.
  const whole = appCupsPerBag(state);
  expect(whole).toEqual({ cups: netBagOunces(state) / 16, configured: false });
  expect(yieldHeadline(17.64, { cups: 12.5, configured: false })).toBe(
    'Una bolsa rinde 17,6 vasos de 16 oz. La app todavía descuenta el vaso completo: 12,5 por bolsa.',
  );

  state.settings[0].v5 = { ...state.settings[0].v5!, cupsPerBag: 15 };
  const set = appCupsPerBag(state);
  expect(set).toEqual({ cups: 15, configured: true });
  expect(appCupsText(set)).toBe('15');
  expect(appCupsText({ cups: 14.5, configured: true })).toBe('14,5');
  expect(yieldHeadline(15, set)).toBe('Una bolsa rinde 15,0 vasos de 16 oz. La app descuenta 15 por bolsa.');
  expect(yieldHeadline(null, set)).toBe(
    'Todavía no hay bolsas medidas suficientes para decir cuánto rinde una bolsa.',
  );
});

it('los dulces salen con el promedio por paquete medido y sin los que no tienen paquetes medidos', () => {
  const interval = (to: string, contents: number, sold: number, explained: number) => ({
    from: '2026-12-01T13:00:00.000Z',
    to,
    businessDate: to.slice(0, 10),
    contents,
    sold,
    explained,
    difference: contents - sold - explained,
    portions: null,
  });
  const rows = candyYieldRows([
    { presentationId: 'sin-medir', name: 'Minichicles', intervals: [] },
    {
      presentationId: 'gusanitos',
      name: 'Gusanitos',
      intervals: [
        interval('2026-12-05T13:00:00.000Z', 100, 90, 4),
        interval('2026-12-09T13:00:00.000Z', 100, 110, 0),
      ],
    },
    {
      presentationId: 'cintas',
      name: 'Cintas',
      intervals: [interval('2026-12-06T13:00:00.000Z', 520, 500, 0)],
    },
  ]);
  expect(rows.map((row) => row.name)).toEqual(['Cintas', 'Gusanitos']);
  expect(rows[1]).toMatchObject({
    presentationId: 'gusanitos',
    packages: 2,
    contents: 100,
    sold: 100,
    explained: 2,
    difference: -2,
    share: -0.02,
  });
  // Paquete por paquete, del más reciente al más viejo.
  expect(rows[1].intervals.map((item) => item.to)).toEqual([
    '2026-12-09T13:00:00.000Z',
    '2026-12-05T13:00:00.000Z',
  ]);
  expect(candyYieldRows([])).toEqual([]);
});
