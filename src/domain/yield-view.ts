import { addDays } from './business-date.ts';
import type { candyPerformance, YieldPeriod, YieldRow } from './performance-report.ts';
import type { State } from './types.ts';
import { cupsPerBag, netBagOunces, REFERENCE_CUP_OUNCES } from './v5-inventory.ts';

// Lo que la pantalla «Rendimiento» decide antes de pintar: qué períodos ofrece, cómo se llaman, en qué
// orden van los sabores y qué frase resume cada cosa. Los números salen de `liquidYield`.

/** Semanas que se ofrecen para comparar: las últimas con datos. */
export const YIELD_WEEKS_OFFERED = 4;
/** La barra va de −3 a +3 bolsas. Lo que pase de ahí se recorta y el número lo dice el texto. */
export const YIELD_BAR_SCALE = 3;

const SHORT_MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];
const nameList = new Intl.ListFormat('es', { type: 'conjunction' });

/** Redondea antes de escribir, para que un valor casi en cero no salga como «-0». */
const rounded = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits || 0;
/** Bolsas y vasos por bolsa van siempre con un decimal: «17,6», «15,0». */
export const yieldNumber = (value: number, digits = 1) =>
  rounded(value, digits).toLocaleString('es-CO', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
/** Cantidades de dulces: con un decimal solo si lo tienen («520», «35,3»). */
export const candyNumber = (value: number) =>
  rounded(value, 1).toLocaleString('es-CO', { maximumFractionDigits: 1 });

/** De un día a otro: «7–13 dic»; si cruza de mes, «28 dic – 3 ene»; el mismo día, «7 dic». */
export function dayRangeLabel(from: string, to: string) {
  const day = (value: string) => Number(value.slice(8, 10));
  const month = (value: string) => SHORT_MONTHS[Number(value.slice(5, 7)) - 1];
  if (from.slice(0, 10) === to.slice(0, 10)) return `${day(to)} ${month(to)}`;
  return from.slice(0, 7) === to.slice(0, 7)
    ? `${day(from)}–${day(to)} ${month(to)}`
    : `${day(from)} ${month(from)} – ${day(to)} ${month(to)}`;
}
/** La semana por su rango, de lunes a domingo. `start` es el lunes. */
export const weekRangeLabel = (start: string) => dayRangeLabel(start, addDays(start, 6));
/** «Diciembre». `start` es el día 1 del mes. */
export const monthLabel = (start: string) => MONTHS[Number(start.slice(5, 7)) - 1];

export interface YieldChoice {
  kind: 'week' | 'month';
  start: string;
  /** Lo que dice el botón: «7–13 dic» o «Diciembre». */
  label: string;
}
export const yieldChoiceKey = (choice: YieldChoice) => `${choice.kind}:${choice.start}`;

/** Meses que se ofrecen: el más reciente con datos y el anterior, para no perder el mes que acaba de cerrar. */
export const YIELD_MONTHS_OFFERED = 2;

/** Los períodos que se pueden mirar: las últimas semanas con datos y los últimos meses, de lo más viejo a lo más nuevo. */
export function yieldChoices(rows: YieldRow[]): YieldChoice[] {
  const starts = (key: 'weeks' | 'months') =>
    [...new Set(rows.flatMap((row) => row[key].map((period) => period.start)))].sort();
  return [
    ...starts('weeks')
      .slice(-YIELD_WEEKS_OFFERED)
      .map((start): YieldChoice => ({ kind: 'week', start, label: weekRangeLabel(start) })),
    ...starts('months')
      .slice(-YIELD_MONTHS_OFFERED)
      .map((start): YieldChoice => ({ kind: 'month', start, label: monthLabel(start) })),
  ];
}
/** Al entrar se mira la semana más reciente. */
export const defaultYieldChoice = (choices: YieldChoice[]) =>
  choices.filter((choice) => choice.kind === 'week').at(-1) ?? choices[0];
/** Cómo se nombra el período en una frase: «Semana del 7–13 dic», «Diciembre». */
export const yieldChoiceTitle = (choice: YieldChoice) =>
  choice.kind === 'week' ? `Semana del ${choice.label}` : choice.label;

export interface YieldPeriodRow {
  flavorId: string;
  name: string;
  /** Histórico del sabor: vasos de 16 oz por bolsa. */
  perBag: number | null;
  period: YieldPeriod;
}
const magnitude = (row: YieldPeriodRow) =>
  row.period.difference === null ? -1 : Math.abs(row.period.difference);
/** Los sabores que tienen ese período, primero el que más se alejó de su histórico. Sin histórico van al final. */
export function yieldPeriodRows(rows: YieldRow[], choice: YieldChoice): YieldPeriodRow[] {
  const key = choice.kind === 'week' ? 'weeks' : 'months';
  return rows
    .flatMap((row): YieldPeriodRow[] => {
      const period = row[key].find((candidate) => candidate.start === choice.start);
      return period ? [{ flavorId: row.flavorId, name: row.name, perBag: row.perBag, period }] : [];
    })
    .sort((a, b) => magnitude(b) - magnitude(a) || a.name.localeCompare(b.name, 'es'));
}

/** «Todo dentro de lo normal.», «Se salió 1 sabor: Ojo de Diablo.», «Se salieron 2 sabores: A y B.» */
export function yieldSummary(rows: YieldPeriodRow[]) {
  const outside = rows.filter((row) => row.period.outside).map((row) => row.name);
  if (outside.length)
    return `${outside.length === 1 ? 'Se salió 1 sabor' : `Se salieron ${outside.length} sabores`}: ${nameList.format(outside)}.`;
  return rows.some((row) => row.period.difference !== null)
    ? 'Todo dentro de lo normal.'
    : 'Todavía no hay histórico para comparar.';
}

/** Con un decimal no se alcanza a ver: menos de 0,05 bolsas. */
export const yieldIsEqual = (difference: number) => Math.round(Math.abs(difference) * 10) === 0;
/** «2,2 bolsas de más», «0,7 bolsas de menos», «igual». Sin histórico: «Pocas bolsas medidas». */
export function yieldDifferenceText(difference: number | null) {
  if (difference === null) return 'Pocas bolsas medidas';
  if (yieldIsEqual(difference)) return 'igual';
  return `${yieldNumber(Math.abs(difference))} bolsas de ${difference > 0 ? 'más' : 'menos'}`;
}
/** Cómo quedó el período. Sin histórico no hay con qué decirlo. */
export function yieldStatus(period: YieldPeriod) {
  if (period.difference === null) return null;
  return period.outside
    ? { text: 'Fuera de lo normal', tone: 'orange' as const }
    : { text: 'Dentro de lo normal', tone: 'neutral' as const };
}
/** Una fila leída de corrido: qué · cuánto · cómo quedó. Lo normal no se dice. */
export function yieldRowLabel(row: YieldPeriodRow) {
  return [row.name, yieldDifferenceText(row.period.difference), row.period.outside && 'Fuera de lo normal']
    .filter(Boolean)
    .join(' · ');
}
/** Las cuentas del período, por piezas. Sin histórico no hay «Debía gastar». */
export function yieldFacts(period: YieldPeriod): [label: string, value: string][] {
  const cups = yieldNumber(period.cups, 0);
  return [
    ['Vendió', `${cups} ${cups === '1' ? 'vaso' : 'vasos'} de 16 oz`],
    ...(period.expected === null
      ? []
      : [['Debía gastar', `${yieldNumber(period.expected)} bolsas`] as [string, string]]),
    ['Gastó', `${yieldNumber(period.bags)} bolsas`],
  ];
}

export type YieldTone = 'more' | 'less' | 'normal';
/** El color solo marca lo que se salió: de más o de menos. Dentro de la tolerancia la barra es neutra. */
export const yieldTone = (period: YieldPeriod): YieldTone =>
  !period.outside || period.difference === null ? 'normal' : period.difference > 0 ? 'more' : 'less';

/** Dónde va la barra, en % del ancho de la pista: el cero queda en el centro. */
export function yieldBar(difference: number) {
  const width = (Math.min(Math.abs(difference), YIELD_BAR_SCALE) / YIELD_BAR_SCALE) * 50;
  return {
    left: difference < 0 ? 50 - width : 50,
    width,
    /** Pasa de la escala: la barra llega al borde y el número lo dice el texto. */
    clipped: Math.abs(difference) > YIELD_BAR_SCALE,
  };
}
/** La franja de la tolerancia en la misma pista. */
export function yieldBand(tolerance: number) {
  const half = (Math.min(tolerance, YIELD_BAR_SCALE) / YIELD_BAR_SCALE) * 50;
  return { left: 50 - half, width: half * 2 };
}

/** El histórico por sabor: primero el que más rinde. Con pocas bolsas medidas van al final. */
export function yieldHistoryRows(rows: YieldRow[]): YieldRow[] {
  return [...rows].sort(
    (a, b) => (b.perBag ?? -1) - (a.perBag ?? -1) || b.bags - a.bags || a.name.localeCompare(b.name, 'es'),
  );
}

/** Vasos de 16 oz que la app descuenta por bolsa: el ajuste o, si no está puesto, el vaso completo. */
export function appCupsPerBag(state: State) {
  const cups = cupsPerBag(state);
  return cups > 0
    ? { cups, configured: true }
    : { cups: netBagOunces(state) / REFERENCE_CUP_OUNCES, configured: false };
}
/** Lo que descuenta la app, como se escribe: el ajuste tal cual («15», «14,5») o el vaso completo con un decimal. */
export const appCupsText = (app: { cups: number; configured: boolean }) =>
  app.configured ? app.cups.toLocaleString('es-CO', { maximumFractionDigits: 2 }) : yieldNumber(app.cups);
/** La frase que abre la pantalla. */
export function yieldHeadline(perBag: number | null, app: { cups: number; configured: boolean }) {
  if (perBag === null) return 'Todavía no hay bolsas medidas suficientes para decir cuánto rinde una bolsa.';
  return (
    `Una bolsa rinde ${yieldNumber(perBag)} vasos de 16 oz. ` +
    (app.configured
      ? `La app descuenta ${appCupsText(app)} por bolsa.`
      : `La app todavía descuenta el vaso completo: ${appCupsText(app)} por bolsa.`)
  );
}

type CandyPerformance = ReturnType<typeof candyPerformance>[number];
export interface CandyYieldRow {
  presentationId: string;
  name: string;
  /** Paquetes medidos: de una apertura a la siguiente, sin correcciones en medio. */
  packages: number;
  /** Promedio por paquete de lo que traía, lo que salió en recetas y lo que se reportó como pérdida. */
  contents: number;
  sold: number;
  explained: number;
  /** Lo que traía el paquete y no salió ni en recetas ni en pérdidas. */
  difference: number;
  /** La diferencia como parte de lo que traía el paquete. */
  share: number | null;
  /** Paquete por paquete, del más reciente al más viejo. */
  intervals: CandyPerformance['intervals'];
}
/** Los dulces que ya tienen paquetes medidos, con el promedio por paquete. */
export function candyYieldRows(list: CandyPerformance[]): CandyYieldRow[] {
  return list
    .filter((candy) => candy.intervals.length > 0)
    .map((candy) => {
      const packages = candy.intervals.length;
      const average = (key: 'contents' | 'sold' | 'explained' | 'difference') =>
        candy.intervals.reduce((sum, interval) => sum + interval[key], 0) / packages;
      const contents = average('contents');
      return {
        presentationId: candy.presentationId,
        name: candy.name,
        packages,
        contents,
        sold: average('sold'),
        explained: average('explained'),
        difference: average('difference'),
        share: contents > 0 ? average('difference') / contents : null,
        intervals: [...candy.intervals].sort((a, b) => b.to.localeCompare(a.to)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
