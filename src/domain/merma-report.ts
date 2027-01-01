import { addDays, businessDay } from './business-date.ts';
import { summarizeSales } from './dashboard.ts';
import { articles } from './engine.ts';
import { COOLER_SIZE_ID } from './initial.ts';
import { hasPricedPurchase, purchaseArticle } from './loss-valuation.ts';
import { currentMerma, lossOrigin, lostSaleValue, mermaDate } from './mermas.ts';
import { recordBusinessDate } from './operating-day.ts';
import { cupsPerBag, REFERENCE_CUP_OUNCES } from './v5-inventory.ts';
import { isSale } from './payment-methods.ts';
import type { State } from './types.ts';
import type { Merma } from './v4-types.ts';

/** Las dos medidas de una merma van siempre juntas. */
export interface MermaMeasures {
  /** A precio de venta. */
  sale: number;
  /** A costo. */
  cost: number;
}

/** Aviso sobre el costo de un componente: es estimado o falta. */
export interface MermaCostNote {
  /** «Vaso», «Líquido», «Bolsa», «Paquete» o el nombre del artículo. */
  component: string;
  /** El mismo componente después de «el costo»: «del vaso», «de la bolsa». */
  of: string;
  /** El componente es el artículo de la fila y no algo que iba dentro. */
  own: boolean;
  source: 'estimated' | 'missing';
  /** Días de las compras posteriores que dieron el costo estimado. Vacío si salió del catálogo. */
  purchaseDays: string[];
}

export interface MermaReportRow extends MermaMeasures {
  id: string;
  article: string;
  name: string;
  /** Lo que sigue perdido: la cantidad de la merma menos lo recuperado. */
  quantity: number;
  unit: string;
  /** Día operativo. */
  day: string;
  /** Momento original de la pérdida. Solo ordena las filas del mismo día. */
  at: string;
  shiftId?: string;
  /** Sin decidir: la pérdida sigue abierta. */
  open: boolean;
  /** Motivo del daño. Vacío en el cuadre. */
  reason: string;
  /** No hay costo de ningún componente. */
  costMissing: boolean;
  costNotes: MermaCostNote[];
  /** Bolsa sellada que faltó: los vasos que habría dado, que son la base de su precio de venta. */
  saleCups?: { cups: number; size: string };
  /** No tiene precio de venta: vale su costo de mercancía en las dos medidas. */
  saleAtCost?: boolean;
  /** Es plata: `quantity` son pesos y vale lo mismo en las dos medidas. */
  cash?: boolean;
}

export interface MermaTypeRow extends MermaMeasures {
  origin: string;
  /** Casos: un reporte de daño cuenta una vez aunque tenga varios componentes. */
  cases: number;
  /** Faltante de efectivo: el mismo importe en las dos medidas. No suma en el total. */
  cash: boolean;
}

export interface MermaMonthReport {
  month: string;
  /** Cuadre, daños y efectivo (MR-24). */
  total: MermaMeasures;
  /** Ventas del mes operativo, sumadas como en el Panel. */
  sales: number;
  cuadre: MermaMeasures & {
    rows: MermaReportRow[];
    /** Vasos que faltaron. */
    cups: number;
    /** Filas del cuadre que no son vasos. */
    others: number;
  };
  damages: MermaMeasures & { rows: MermaReportRow[]; cases: number };
  /** MR-24: la plata que faltó. Es una sola medida: vale lo mismo a precio de venta y a costo. */
  cash: MermaMeasures & { rows: MermaReportRow[] };
  /** Un elemento por cada día operativo del mes. */
  days: { day: string; cuadre: MermaMeasures; damages: MermaMeasures; cash: MermaMeasures }[];
  types: MermaTypeRow[];
  /** Filas con algún costo estimado y filas a las que les falta algún costo. */
  estimated: number;
  missing: number;
}

export interface MermaCalendarDay {
  day: string;
  cuadre: MermaMeasures;
  damages: MermaMeasures;
  cash: MermaMeasures;
  /** Cuántas mermas hay de cada clase ese día. Una merma puede no tener valor todavía. */
  cuadreRows: number;
  damageRows: number;
  cashRows: number;
}

export interface MermaCalendarWeek extends MermaMeasures {
  /** De lunes a domingo. Sin valor: el día es de otro mes. */
  days: (MermaCalendarDay | undefined)[];
}

/** El mes del informe partido en semanas de lunes a domingo, cada una con su total. */
export function mermaCalendar(report: Pick<MermaMonthReport, 'days' | 'cuadre' | 'damages' | 'cash'>) {
  const perDay = (rows: MermaReportRow[]) => {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.day, (counts.get(row.day) ?? 0) + 1);
    return counts;
  };
  const cuadreRows = perDay(report.cuadre.rows);
  const damageRows = perDay(report.damages.rows);
  const cashRows = perDay(report.cash.rows);
  const weeks: MermaCalendarWeek[] = [];
  for (const entry of report.days) {
    const weekday = (new Date(entry.day + 'T12:00:00Z').getUTCDay() + 6) % 7;
    if (!weeks.length || weekday === 0) weeks.push({ days: Array(7).fill(undefined), ...zero() });
    const week = weeks[weeks.length - 1];
    week.days[weekday] = {
      ...entry,
      cuadreRows: cuadreRows.get(entry.day) ?? 0,
      damageRows: damageRows.get(entry.day) ?? 0,
      cashRows: cashRows.get(entry.day) ?? 0,
    };
    add(week, entry.cuadre);
    add(week, entry.damages);
    add(week, entry.cash);
  }
  return weeks;
}

/** Artículo de compra al que un admin le escribe el costo porque nunca se ha comprado. */
export interface LossCostArticle {
  /** Paquete, bolsa o el artículo mismo: la llave de `v5.referenceCosts`. */
  article: string;
  name: string;
  /** Lo que vale ese costo: «1 paquete de 20 vasos», «1 bolsa», «1 coronita». */
  unit: string;
}

export interface MissingLossCost extends LossCostArticle {
  /** Mermas vigentes a las que les falta ese costo. */
  losses: number;
  /** Ya tiene una compra con precio: no se le escribe costo, sus mermas toman el de la compra. */
  purchased: boolean;
}

export interface WrittenLossCost extends LossCostArticle {
  cost: number;
}

const EPSILON = 1e-9;
const zero = (): MermaMeasures => ({ sale: 0, cost: 0 });
const add = (total: MermaMeasures, row: MermaMeasures) => {
  total.sale += row.sale;
  total.cost += row.cost;
};

/**
 * MR-21 y LQ-08: una bolsa sellada vale, en venta, los vasos de 16 oz que da, al precio de su tipo (con
 * o sin licor). Con el ajuste «vasos por bolsa» son esos vasos; sin él, las onzas de la bolsa entre 16.
 * Devuelve el precio de un vaso, cuántos da una bolsa y el tamaño de referencia, o nada si no hay precio.
 */
function bagCupSale(state: State, flavorId: string) {
  const liquor = !!state.flavors.find((flavor) => flavor.id === flavorId)?.alcohol;
  const reference = state.sizes
    .filter((size) => size.active && size.id !== COOLER_SIZE_ID && size.cups > 0 && size.ounces > 0)
    .sort((a, b) => Math.abs(a.ounces - REFERENCE_CUP_OUNCES) - Math.abs(b.ounces - REFERENCE_CUP_OUNCES))[0];
  const price = reference && ((liquor ? reference.alcoholPrice : reference.plainPrice) ?? 0);
  if (!price) return undefined;
  const yielded = cupsPerBag(state);
  return {
    price: price / reference.cups,
    cups:
      yielded > 0
        ? (yielded * REFERENCE_CUP_OUNCES) / reference.ounces
        : state.settings[0].bagOunces / reference.ounces,
    name: reference.name,
  };
}

/** Cómo se nombra un componente en los avisos de costo. */
export function componentNoun(article: string, name: string) {
  if (article.startsWith('cup:')) return { component: 'Vaso', of: 'del vaso' };
  if (article.startsWith('liquid:')) return { component: 'Líquido', of: 'del líquido' };
  if (article.startsWith('sealed_bag:')) return { component: 'Bolsa', of: 'de la bolsa' };
  if (article.startsWith('package:')) return { component: 'Paquete', of: 'del paquete' };
  return { component: name, of: 'de ' + name };
}

function costNotes(loss: Merma, name: (article: string) => string) {
  const notes = new Map<string, MermaCostNote>();
  const note = (article: string, source: MermaCostNote['source'], purchaseAt?: string) => {
    const noun = componentNoun(article, name(article));
    const key = source + ':' + noun.component;
    const entry = notes.get(key) ?? { ...noun, own: false, source, purchaseDays: [] };
    entry.own ||= article === loss.article;
    const day = purchaseAt && businessDay(purchaseAt);
    if (day && !entry.purchaseDays.includes(day)) entry.purchaseDays.push(day);
    notes.set(key, entry);
  };
  let lacksCost = false;
  for (const [article, row] of Object.entries(loss.costBreakdown ?? {})) {
    if (row.source === 'real' || !(row.quantity > 0)) continue;
    lacksCost ||= row.source === 'missing';
    note(article, row.source, row.purchaseAt);
  }
  // Pérdidas viejas sin desglose: solo guardan que les falta el costo.
  if (loss.costMissing && !lacksCost) note(loss.article, 'missing');
  return [...notes.values()].map((entry) => ({ ...entry, purchaseDays: entry.purchaseDays.sort() }));
}

/**
 * Informe de mermas de un mes operativo, solo de lectura. Cada merma lleva las dos medidas: a precio
 * de venta y a costo. Usa el estado ya cargado y no cambia nada. No agrupa por persona.
 */
export function mermaMonthReport(state: State, month: string): MermaMonthReport {
  const catalog = new Map(articles(state).map((item) => [item.id, item]));
  const name = (article: string) => catalog.get(article)?.name ?? 'Artículo archivado';
  const requests = new Map(state.requests.map((request) => [request.id, request]));
  const days = new Map<string, MermaMonthReport['days'][number]>();
  if (/^\d{4}-\d{2}$/.test(month))
    for (let day = `${month}-01`; day.startsWith(month); day = addDays(day, 1))
      days.set(day, { day, cuadre: zero(), damages: zero(), cash: zero() });
  const cuadre: MermaMonthReport['cuadre'] = { ...zero(), rows: [], cups: 0, others: 0 };
  const damages: MermaMonthReport['damages'] = { ...zero(), rows: [], cases: 0 };
  const cashLosses: MermaMonthReport['cash'] = { ...zero(), rows: [] };
  const types = new Map<string, MermaTypeRow & { ids: Set<string>; rank: number }>();
  const damageCases = new Set<string>();
  let estimated = 0,
    missing = 0;
  for (const request of state.requests) {
    const loss = request.merma;
    if (!loss || loss.superseded) continue;
    const day = recordBusinessDate(state, request);
    if (day.slice(0, 7) !== month || !currentMerma(state, request)) continue;
    // Lo recuperado ya no es merma: cuenta solo lo que sigue perdido.
    const quantity = loss.quantity - loss.recoveries.reduce((sum, row) => sum + row.quantity, 0);
    if (!(quantity > EPSILON)) continue;
    const share = quantity / loss.quantity;
    const cash = loss.article === 'cash' || loss.type === 'Efectivo';
    const inCuadre = !cash && loss.type === 'Cierre';
    const cost = loss.unitCost * quantity;
    const report = loss.reportedLossId ? requests.get(loss.reportedLossId)?.reportedLoss : undefined;
    // MR-19 y MR-23: solo lo que faltó en el cuadre se mide como venta. `lostSaleValue` ya deja en
    // cero el daño y el vaso reclasificado como vacío.
    let sale = cash ? cost : lostSaleValue(request) * share;
    let saleCups: MermaReportRow['saleCups'];
    // MR-21 al mostrar: la bolsa sellada que faltó vale los vasos que da su líquido, y el paquete
    // cerrado, un granizado con licor por cada vaso. El cierre no guarda ese precio.
    if (inCuadre && !sale && loss.article.startsWith('sealed_bag:')) {
      const cup = bagCupSale(state, loss.article.slice(11));
      if (cup) {
        sale = cup.price * cup.cups * quantity;
        saleCups = { cups: cup.cups * quantity, size: cup.name };
      }
    }
    if (inCuadre && !sale && loss.article.startsWith('package:')) {
      const size = state.sizes.find((item) => item.id === loss.article.slice(8));
      const price = size && (size.alcoholPrice ?? size.plainPrice ?? 0) / (size.cups || 1);
      if (price) sale = price * state.settings[0].cupPackageUnits * quantity;
    }
    // MR-21 a MR-23: lo demás vale su costo de mercancía en las dos medidas: todo daño (vaso roto,
    // líquido regado, bolsa rota, granizado que se riega) y lo que no tiene precio de venta propio
    // (coronita, nevera, dulces, insumos).
    const saleAtCost = !cash && !sale;
    if (saleAtCost) sale = cost;
    const origin = lossOrigin(loss);
    const type = types.get(origin) ?? {
      origin,
      cases: 0,
      cash,
      ...zero(),
      ids: new Set<string>(),
      rank: cash ? 2 : inCuadre ? 0 : 1,
    };
    type.ids.add(loss.reportedLossId ?? request.id);
    type.cases = type.ids.size;
    add(type, { sale, cost });
    types.set(origin, type);
    if (cash) {
      // MR-24: la plata que faltó suma en el total y sale en el calendario, con una sola medida.
      const row: MermaReportRow = {
        id: request.id,
        article: 'cash',
        name: 'Efectivo',
        quantity,
        unit: '',
        day,
        at: mermaDate(state, request),
        shiftId: loss.shiftId,
        open: loss.state === 'open' || loss.state === 'partial',
        reason: '',
        sale,
        cost,
        costMissing: false,
        costNotes: [],
        cash: true,
      };
      cashLosses.rows.push(row);
      add(cashLosses, row);
      const bucket = days.get(day);
      if (bucket) add(bucket.cash, row);
      continue;
    }
    const notes = costNotes(loss, name);
    const lacksCost = notes.some((entry) => entry.source === 'missing');
    if (lacksCost) missing++;
    if (notes.some((entry) => entry.source === 'estimated')) estimated++;
    const row: MermaReportRow = {
      id: request.id,
      article: loss.article,
      name: name(loss.article),
      quantity,
      unit: catalog.get(loss.article)?.unit ?? '',
      day,
      at: mermaDate(state, request),
      shiftId: loss.shiftId,
      open: loss.state === 'open' || loss.state === 'partial',
      reason: inCuadre
        ? ''
        : report?.reasonType ||
          report?.reason ||
          loss.reason ||
          (loss.type === 'Transporte' || loss.type === 'Dulces' ? origin : ''),
      sale,
      cost,
      costMissing: lacksCost && !cost,
      costNotes: notes,
      ...(saleCups && { saleCups }),
      ...(saleAtCost && { saleAtCost }),
    };
    const group = inCuadre ? cuadre : damages;
    group.rows.push(row);
    add(group, row);
    if (inCuadre) {
      if (loss.article.startsWith('cup:')) cuadre.cups += quantity;
      else cuadre.others++;
    } else damageCases.add(loss.reportedLossId ?? request.id);
    const bucket = days.get(day);
    if (bucket) add(inCuadre ? bucket.cuadre : bucket.damages, row);
  }
  damages.cases = damageCases.size;
  const chronological = (a: MermaReportRow, b: MermaReportRow) =>
    a.day.localeCompare(b.day) || a.at.localeCompare(b.at);
  cuadre.rows.sort(chronological);
  damages.rows.sort(chronological);
  cashLosses.rows.sort(chronological);
  const sales = summarizeSales(
    state.orders.filter((order) => isSale(order) && recordBusinessDate(state, order).slice(0, 7) === month),
  ).amount;
  return {
    month,
    total: {
      sale: cuadre.sale + damages.sale + cashLosses.sale,
      cost: cuadre.cost + damages.cost + cashLosses.cost,
    },
    sales,
    cuadre,
    damages,
    cash: cashLosses,
    days: [...days.values()],
    types: [...types.values()]
      .sort((a, b) => a.rank - b.rank || a.origin.localeCompare(b.origin, 'es'))
      .map(({ origin, cases, cash, sale, cost }) => ({ origin, cases, cash, sale, cost })),
    estimated,
    missing,
  };
}

const singular: Record<string, string> = { paquetes: 'paquete', bolsas: 'bolsa', unidades: 'unidad' };

function lossCostArticles(state: State) {
  const catalog = new Map(articles(state).map((item) => [item.id, item]));
  return (article: string): LossCostArticle | undefined => {
    const item = catalog.get(article);
    if (!item) return undefined;
    const unit = article.startsWith('package:')
      ? `paquete de ${state.settings[0].cupPackageUnits} vasos`
      : article.startsWith('sealed_bag:')
        ? 'bolsa'
        : article === 'coronita' || article === 'nevera'
          ? article
          : (singular[item.unit] ?? (item.unit || 'unidad'));
    return { article, name: item.name, unit: '1 ' + unit };
  };
}

/**
 * Artículos a los que les falta el costo en alguna merma vigente, de cualquier mes. Un admin escribe
 * el costo de su unidad de compra (acción `reference_cost`) y esas mermas quedan valoradas. Si el
 * artículo ya se compró (`purchased`), la misma acción sin costo hace que tomen el de la compra. No
 * agrupa por persona.
 */
export function missingLossCosts(state: State): MissingLossCost[] {
  const describe = lossCostArticles(state);
  const losses = new Map<string, number>();
  for (const request of state.requests) {
    const loss = request.merma;
    if (!loss || loss.superseded || loss.article === 'cash' || loss.type === 'Efectivo') continue;
    const missing = Object.entries(loss.costBreakdown ?? {})
      .filter(([, row]) => row.source === 'missing' && row.quantity > 0)
      .map(([article]) => article);
    // Pérdidas viejas sin desglose: solo guardan que les falta el costo.
    if (loss.costMissing && !missing.length) missing.push(loss.article);
    if (!missing.length || !currentMerma(state, request)) continue;
    // Lo recuperado ya no es merma.
    const lost = loss.quantity - loss.recoveries.reduce((sum, row) => sum + row.quantity, 0);
    if (!(lost > EPSILON)) continue;
    for (const article of new Set(missing.map((item) => purchaseArticle(state, item))))
      losses.set(article, (losses.get(article) ?? 0) + 1);
  }
  return [...losses]
    .flatMap(([article, count]) => {
      const item = describe(article);
      return item ? [{ ...item, losses: count, purchased: hasPricedPurchase(state, article) }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

/** Costos escritos por un admin que siguen valiendo: todavía no hay una compra con precio. */
export function writtenLossCosts(state: State): WrittenLossCost[] {
  const describe = lossCostArticles(state);
  return Object.entries(state.settings[0].v5?.referenceCosts ?? {})
    .flatMap(([article, { cost }]) => {
      const item = hasPricedPurchase(state, article) ? undefined : describe(article);
      return item ? [{ ...item, cost }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
