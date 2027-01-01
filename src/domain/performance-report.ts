import { countsOutsideRejectedShifts } from './effective-counts.ts';
import { effectiveOpeningMovements } from './opening-void.ts';
import { recordBusinessDate } from './operating-day.ts';
import type { Count, State, StockMovement } from './types.ts';
import {
  machines,
  isGlobalCountApproved,
  netBagOunces,
  presentations as getPresentations,
  recipeLiquid,
  REFERENCE_CUP_OUNCES,
} from './v5-inventory.ts';
import { legacyTankReading } from './tank-levels.ts';
import { businessDay, periodStart } from './business-date.ts';
import { countProcessIds } from './count-process.ts';
type Reading = {
  businessDate: string;
  at: string;
  ounces: number;
  error: number;
  id: string;
  beforeBag: boolean;
  stockEventIds: Set<string>;
};
export interface LiquidInterval {
  businessDate: string;
  flavorId: string;
  from: string;
  to: string;
  initial: number;
  final: number;
  bags: number;
  sold: number;
  /** Lo vendido en onzas del vaso. Con LQ-08 `sold` es el líquido que descontó la venta. */
  nominal: number;
  tastings: number;
  explained: number;
  unexplained: number;
  error: number;
  removed: number;
}
const SOLD = new Set([
  'delivery',
  'replacement_delivery',
  'closing_sale',
  // Cambio de tamaño o sabor aplicado en un cierre: devuelve las onzas del tamaño registrado y saca las
  // del que de verdad salió.
  'closing_product_change',
  // Venta anulada en un cierre: devuelve su líquido, como `void_return`.
  'closing_void',
  'recipe_correction',
  'void_return',
]);
/**
 * Líquido que ya tiene explicación: el daño reportado y el del vaso que faltó en un cuadre
 * (`merma_served`), que ya está valorado como merma. Sin este último el mismo vaso se contaría dos
 * veces: en Mermas y como líquido gastado de más.
 */
const EXPLAINED = new Set(['reported_loss', 'approved_damage', 'merma_served', 'merma_served_reversed']);
const CORRECTIONS = new Set([
  'inventory_correction',
  'audit_adjustment',
  'posterior_review',
  'tank_capacity_correction',
  'open_bag_void',
  'open_candy_void',
  'approved_employee_count',
]);
function moveTime(state: State, m: StockMovement) {
  return m.reason === 'reported_loss'
    ? (state.requests.find((r) => r.id === m.referenceId)?.reportedLoss?.until ?? m.at)
    : m.at;
}
function after(state: State, m: StockMovement, r: Reading) {
  const at = moveTime(state, m);
  if (Date.parse(at) !== Date.parse(r.at)) return Date.parse(at) > Date.parse(r.at);
  return r.beforeBag || !r.stockEventIds.has(m.eventId);
}
/**
 * Onzas del vaso por cada onza de líquido que descontó una venta. Con LQ-08 la venta descuenta el líquido
 * que de verdad gasta el vaso y lo guarda en la línea; el rendimiento se mide contra las onzas del vaso.
 * Todo movimiento de venta lleva el pedido en `referenceId`.
 */
function nominalFactors(state: State) {
  const orders = new Map(state.orders.map((order) => [order.id, order]));
  const factors = new Map<string, number>();
  return (movement: StockMovement) => {
    let factor = factors.get(movement.referenceId);
    if (factor === undefined) {
      let nominal = 0,
        liquid = 0;
      for (const line of orders.get(movement.referenceId)?.lines ?? [])
        if (line.recipe) {
          nominal += line.recipe.ounces * line.quantity;
          liquid += recipeLiquid(line.recipe) * line.quantity;
        }
      factor = liquid > 0 ? nominal / liquid : 1;
      factors.set(movement.referenceId, factor);
    }
    return factor;
  };
}
export function liquidIntervals(state: State): LiquidInterval[] {
  const activated = state.settings[0].v5?.activatedAt;
  if (!activated) return [];
  const result: LiquidInterval[] = [];
  const nominalFactor = nominalFactors(state);
  const counts = countsOutsideRejectedShifts(state);
  for (const flavor of state.flavors) {
    const article = 'liquid:' + flavor.id,
      readings: Reading[] = [];
    for (const c of counts) {
      if (c.revisesId || Date.parse(c.cutoffAt ?? c.at) < Date.parse(activated)) continue;
      const global = isGlobalCountApproved(state, c),
        morning = c.kind === 'opening' ? c.morningReadings : undefined;
      if (!global && !morning) continue;
      const levels = global
        ? (c.tankReadings ??
          Object.entries(c.machineLevels ?? {}).flatMap(([id, fraction]) => {
            const machine = machines(state).find((m) => m.id === id);
            return machine
              ? [
                  legacyTankReading(
                    { ...machine, liters: c.machineCapacities?.[id] ?? machine.liters },
                    fraction,
                  ),
                ]
              : [];
          }))
        : morning!.tanks;
      const own = levels.filter((r) => r.flavorId === flavor.id);
      if (!own.length) continue;
      const rest = (global ? c.openBagLevels : morning?.openBagLevels)?.[flavor.id];
      if (rest === undefined && !global) continue;
      const measured = global
        ? c.items[article]
        : own.reduce((n, r) => n + r.ounces, 0) +
          (morning?.openBagOunces?.[flavor.id] ?? (rest ?? 0) * state.settings[0].bagOunces);
      if (measured === undefined) continue;
      const capacityFix = state.stock
        .filter(
          (m) => m.referenceId === c.id && m.article === article && m.reason === 'tank_capacity_correction',
        )
        .reduce((n, m) => n + m.quantity, 0);
      readings.push({
        at: c.cutoffAt ?? c.at,
        businessDate: recordBusinessDate(state, c),
        ounces: measured + capacityFix,
        error: own.reduce((n, r) => n + r.uncertaintyOunces, 0),
        id: c.id,
        beforeBag: false,
        stockEventIds: new Set(c.stockEventIds ?? []),
      });
    }
    for (const b of state.bags.filter(
      (b) =>
        b.flavorId === flavor.id &&
        !b.voidedAt &&
        b.source !== 'count' &&
        b.levelBefore === 'below_minimum' &&
        Date.parse(b.openedAt) >= Date.parse(activated),
    )) {
      const tank = machines(state).find((m) => m.flavorId === flavor.id),
        minimum = tank?.minLiters ?? 1.5;
      readings.push({
        at: b.openedAt,
        businessDate: recordBusinessDate(state, b),
        ounces: b.tankReading?.ounces ?? (minimum / 2) * 33.8140227,
        error: b.tankReading?.uncertaintyOunces ?? (minimum / 2) * 33.8140227,
        id: b.id,
        beforeBag: true,
        stockEventIds: new Set(),
      });
    }
    readings.sort((a, b) => a.at.localeCompare(b.at));
    const moves = effectiveOpeningMovements(state).filter((m) => m.article === article);
    for (let i = 1; i < readings.length; i++) {
      const first = readings[i - 1],
        last = readings[i];
      if (Date.parse(last.at) <= Date.parse(first.at)) continue;
      const window = moves.filter((m) => after(state, m, first) && !after(state, m, last));
      if (
        state.bags.some(
          (b) =>
            b.flavorId === flavor.id &&
            b.source === 'count' &&
            !b.voidedAt &&
            Date.parse(b.openedAt) >= Date.parse(first.at) &&
            Date.parse(b.openedAt) < Date.parse(last.at),
        )
      )
        continue;
      if (
        window.some(
          (m) =>
            CORRECTIONS.has(m.reason) &&
            Date.parse(m.at) > Date.parse(first.at) &&
            Date.parse(m.at) < Date.parse(last.at),
        )
      )
        continue;
      const sum = (reasons: Set<string>) =>
        window.filter((m) => reasons.has(m.reason)).reduce((n, m) => n + m.quantity, 0);
      const entered = sum(new Set(['open_bag', 'closing_opening']));
      const bags = state.bags.filter(
        (b) =>
          b.flavorId === flavor.id &&
          !b.voidedAt &&
          Date.parse(b.openedAt) >= Date.parse(first.at) &&
          Date.parse(b.openedAt) < Date.parse(last.at),
      ).length;
      const sold = -sum(SOLD),
        nominal = -window
          .filter((m) => SOLD.has(m.reason))
          .reduce((n, m) => n + m.quantity * nominalFactor(m), 0),
        tastings = -sum(new Set(['tasting', 'tasting_correction'])),
        explained = -sum(EXPLAINED);
      const removed = first.ounces + entered - last.ounces;
      result.push({
        flavorId: flavor.id,
        businessDate: last.businessDate,
        from: first.at,
        to: last.at,
        initial: first.ounces,
        final: last.ounces,
        bags,
        sold,
        nominal,
        tastings,
        explained,
        removed,
        unexplained: removed - sold - tastings - explained,
        error: first.error + last.error,
      });
    }
  }
  return result;
}
export function liquidPerformanceReport(state: State, day: string, period = 'week') {
  const intervals = liquidIntervals(state).filter(
    (i) => periodStart(i.businessDate, period) === periodStart(day, period),
  );
  const rows = state.flavors
    .filter((f) => f.active || intervals.some((i) => i.flavorId === f.id))
    .map((f) => {
      const own = intervals.filter((i) => i.flavorId === f.id);
      const sum = (key: 'sold' | 'bags' | 'unexplained' | 'error' | 'removed') =>
        own.reduce((n, i) => n + i[key], 0);
      const counts = state.counts.filter(
        (c) =>
          periodStart(recordBusinessDate(state, c), period) === periodStart(day, period) &&
          !c.revisesId &&
          !(
            c.blindAttempt === 1 &&
            state.counts.some((next) => next.blindAttempt === 2 && countProcessIds(state, next).has(c.id))
          ),
      );
      return {
        flavorId: f.id,
        name: f.name,
        intervals: own,
        sold: sum('sold'),
        bags: sum('bags'),
        unexplained: sum('unexplained'),
        error: sum('error'),
        removed: sum('removed'),
        cups: counts.reduce(
          (n, c) =>
            n +
            Object.entries(c.differences ?? {})
              .filter(([id]) => id.startsWith('cup:'))
              .reduce((a, [, d]) => a + d, 0),
          0,
        ),
      };
    });
  const total = {
    flavorId: 'total',
    name: 'Total del negocio',
    intervals,
    sold: 0,
    bags: 0,
    unexplained: 0,
    error: 0,
    removed: 0,
    cups: rows[0]?.cups ?? 0,
  };
  for (const row of rows)
    for (const key of ['sold', 'bags', 'unexplained', 'error', 'removed'] as const) total[key] += row[key];
  return [...rows, total].map((r) => ({
    ...r,
    perBag: r.bags ? r.unexplained / r.bags : null,
    percent: r.removed > 0 ? (r.unexplained / r.removed) * 100 : null,
  }));
}
/** RD-02, provisional: bolsas de más o de menos contra el histórico desde las que un período se sale de lo normal. */
export const YIELD_TOLERANCE_BAGS = 1.5;
/** Con menos bolsas gastadas el histórico todavía no dice cuánto rinde un sabor. */
export const YIELD_MIN_BAGS = 3;

export interface YieldPeriod {
  /** Primer día del período: el lunes de la semana o el día 1 del mes. */
  start: string;
  /** Vasos de 16 oz vendidos en el período. */
  cups: number;
  /** Bolsas que gastó. */
  bags: number;
  /** Bolsas que debía gastar con el histórico del sabor. Sin histórico no hay con qué comparar. */
  expected: number | null;
  /** Bolsas de más (+) o de menos (−) contra el histórico. */
  difference: number | null;
  /** Se salió de la tolerancia. */
  outside: boolean;
}
export interface YieldRow {
  flavorId: string;
  name: string;
  /** Histórico: todo lo medido desde que se activó el inventario. */
  cups: number;
  bags: number;
  /** Vasos de 16 oz que rinde una bolsa. Sin valor: todavía hay pocas bolsas medidas. */
  perBag: number | null;
  weeks: YieldPeriod[];
  months: YieldPeriod[];
}

/**
 * RD-01 y RD-02: cuánto rinde una bolsa de cada sabor, en vasos de 16 oz, con todo el histórico; y cada
 * semana y cada mes contra ese histórico, en bolsas de más o de menos. La semana no se mide en vasos por
 * bolsa: con pocas bolsas ese número brinca solo (una bolsa abierta el domingo cambia todo).
 *
 * Una bolsa es lo que entra al tanque al abrirla. Lo gastado es lo que salió del tanque entre dos
 * lecturas, menos las pérdidas reportadas y las degustaciones.
 */
export function liquidYield(state: State): { rows: YieldRow[]; total: YieldRow; tolerance: number } {
  const bag = netBagOunces(state);
  const intervals = liquidIntervals(state);
  const measure = (list: LiquidInterval[]) => ({
    cups: list.reduce((n, i) => n + i.nominal, 0) / REFERENCE_CUP_OUNCES,
    bags: list.reduce((n, i) => n + i.removed - i.explained - i.tastings, 0) / bag,
  });
  const row = (flavorId: string, name: string, own: LiquidInterval[]): YieldRow => {
    const history = measure(own);
    const perBag = history.bags >= YIELD_MIN_BAGS && history.cups > 0 ? history.cups / history.bags : null;
    const periods = (period: 'week' | 'month') => {
      const groups = new Map<string, LiquidInterval[]>();
      for (const interval of own) {
        const start = periodStart(interval.businessDate, period);
        groups.set(start, [...(groups.get(start) ?? []), interval]);
      }
      return [...groups]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([start, list]): YieldPeriod => {
          const { cups, bags } = measure(list);
          const expected = perBag === null ? null : cups / perBag;
          const difference = expected === null ? null : bags - expected;
          return {
            start,
            cups,
            bags,
            expected,
            difference,
            outside: difference !== null && Math.abs(difference) > YIELD_TOLERANCE_BAGS,
          };
        });
    };
    return { flavorId, name, ...history, perBag, weeks: periods('week'), months: periods('month') };
  };
  return {
    rows: state.flavors
      .filter((flavor) => intervals.some((interval) => interval.flavorId === flavor.id))
      .map((flavor) =>
        row(
          flavor.id,
          flavor.name,
          intervals.filter((interval) => interval.flavorId === flavor.id),
        ),
      ),
    total: row('total', 'Todos los sabores', intervals),
    tolerance: YIELD_TOLERANCE_BAGS,
  };
}
export function candyPerformance(state: State) {
  const from = state.settings[0].v5?.activatedAt;
  if (!from) return [];
  const presentations = getPresentations(state);
  const ids = [...new Set(state.bags.flatMap((b) => (b.candyLot ? [b.candyLot.presentationId] : [])))];
  return ids.map((id) => {
    const lots = state.bags
      .filter(
        (b) => !b.voidedAt && b.candyLot?.presentationId === id && Date.parse(b.openedAt) >= Date.parse(from),
      )
      .sort((a, b) => a.openedAt.localeCompare(b.openedAt));
    const intervals: {
      from: string;
      to: string;
      businessDate: string;
      contents: number;
      sold: number;
      explained: number;
      difference: number;
      portions: number | null;
    }[] = [];
    for (let i = 1; i < lots.length; i++) {
      const a = lots[i - 1],
        b = lots[i],
        candy = a.candyLot!.candyId;
      if (
        a.source === 'count' ||
        b.source === 'count' ||
        a.voidedAt ||
        b.voidedAt ||
        a.openedAt === b.openedAt
      )
        continue;
      const overlapping = state.bags.some(
        (x) =>
          !x.voidedAt &&
          x.candyLot?.candyId === candy &&
          x.id !== a.id &&
          x.id !== b.id &&
          x.openedAt >= a.openedAt &&
          x.openedAt <= b.openedAt,
      );
      if (overlapping) continue;
      const moves = effectiveOpeningMovements(state).filter(
        (m) => m.article === candy && moveTime(state, m) > a.openedAt && moveTime(state, m) <= b.openedAt,
      );
      if (
        moves.some(
          (m) =>
            CORRECTIONS.has(m.reason) ||
            m.reason.includes('correction') ||
            (m.reason === 'open_candy' && m.referenceId !== b.id),
        )
      ) {
        // Opening the next package is an endpoint; its entry must not invalidate a clean interval.
        const corrections = moves.filter((m) => !(m.reason === 'open_candy' && m.at === b.openedAt));
        if (
          corrections.some(
            (m) => CORRECTIONS.has(m.reason) || m.reason.includes('correction') || m.reason === 'open_candy',
          )
        )
          continue;
      }
      const sold = -moves
        .filter((m) => ['candy_sale', 'closing_sale', 'closing_candy_correction'].includes(m.reason))
        .reduce((n, m) => n + m.quantity, 0);
      const explained = -moves
        .filter((m) => ['reported_loss', 'approved_damage'].includes(m.reason))
        .reduce((n, m) => n + m.quantity, 0);
      const saleMoves = moves.filter((m) => m.reason === 'candy_sale');
      const portions = saleMoves.every((m) => m.soldPortions !== undefined)
        ? saleMoves.reduce((n, m) => n + (m.soldPortions ?? 0), 0)
        : null;
      intervals.push({
        businessDate: recordBusinessDate(state, b),
        from: a.openedAt,
        to: b.openedAt,
        contents: a.ounces,
        sold,
        explained,
        difference: a.ounces - sold - explained,
        portions,
      });
    }
    return { presentationId: id, name: presentations.find((p) => p.id === id)?.name ?? id, intervals };
  });
}
