import { mermaDate } from './mermas.ts';
import { operatingDay, recordBusinessDate } from './operating-day.ts';
import type { Request, State } from './types.ts';
import { candies } from './v4-catalog.ts';
import { presentations } from './v5-inventory.ts';
import type { Merma } from './v4-types.ts';

type Cost = NonNullable<Merma['costBreakdown']>[string];

/** Compras que dan costo: ni anuladas ni con el gasto sin aprobar. */
const validPurchases = (state: State) =>
  state.shipments.filter(
    (item) =>
      item.status !== 'voided' &&
      (!item.expenseId ||
        state.expenses.some((expense) => expense.id === item.expenseId && expense.status === 'approved')),
  );

/**
 * Artículos cuya compra da el costo de uno, con las unidades que trae cada uno: el artículo mismo, el
 * paquete del vaso, la bolsa del líquido y los paquetes cerrados del dulce.
 */
function costSources(state: State, article: string) {
  const settings = state.settings[0];
  const candy = candies(state).find((item) => item.id === article);
  const sources = new Map([[article, candy?.perBag ?? 1]]);
  if (article.startsWith('cup:')) sources.set(article.replace('cup:', 'package:'), settings.cupPackageUnits);
  if (article.startsWith('liquid:'))
    sources.set(article.replace('liquid:', 'sealed_bag:'), settings.bagOunces);
  for (const item of presentations(state).filter((item) => item.candyId === article))
    sources.set('candy_pack:' + item.id, item.contents);
  return sources;
}

/**
 * Artículo de compra: el vaso se compra por paquete, el líquido por bolsa y el dulce por paquete
 * cerrado. A ese artículo se le escribe el costo de referencia (`v5.referenceCosts`).
 */
export function purchaseArticle(state: State, article: string) {
  if (article.startsWith('cup:')) return article.replace('cup:', 'package:');
  if (article.startsWith('liquid:')) return article.replace('liquid:', 'sealed_bag:');
  const packs = presentations(state).filter((item) => item.candyId === article);
  const pack = packs.find((item) => item.active) ?? packs[0];
  return pack ? 'candy_pack:' + pack.id : article;
}

/** Ya hay una compra válida de ese artículo con precio: su costo sale de la compra. */
export function hasPricedPurchase(state: State, article: string) {
  return validPurchases(state).some((shipment) =>
    shipment.items.some((item) => item.article === article && item.unitCost > 0),
  );
}

/** Costo que escribió un admin, llevado a una unidad del artículo. Nada si no se le ha escrito. */
function writtenCost(state: State, article: string, sources = costSources(state, article)) {
  const written = state.settings[0].v5?.referenceCosts;
  for (const [source, contents] of sources) {
    const cost = written?.[source]?.cost;
    if (cost && cost > 0) return cost / contents;
  }
  return undefined;
}

// MR-15: toda merma lleva costo. Sin compra anterior se usa la primera compra posterior y queda
// como «estimado», con la fecha de esa compra. Si nunca se ha comprado, vale el costo que escribió un
// admin y, si no, el del catálogo: los dos son estimados sin fecha de compra, es decir, provisionales.
// `later: false` reproduce la regla anterior y sirve para reconstruir el desglose de pérdidas viejas
// que no lo guardaron.
function componentValue(
  state: State,
  article: string,
  at: string,
  { later = true }: { later?: boolean } = {},
): Omit<Cost, 'quantity'> {
  const settings = state.settings[0];
  if (article === 'cash') return { unitCost: 1, source: 'real' };
  const candy = candies(state).find((item) => item.id === article);
  const configured = presentations(state);
  const portion = configured.find((item) => 'candy_pack:' + item.id === article);
  const candidates = costSources(state, article);
  const purchases = validPurchases(state);
  const priced = (shipment: State['shipments'][number]) =>
    shipment.items.find((item) => candidates.has(item.article) && item.unitCost > 0);
  for (const shipment of purchases.filter((item) => item.at <= at).sort((a, b) => b.at.localeCompare(a.at))) {
    const row = priced(shipment);
    if (row) return { unitCost: row.unitCost / candidates.get(row.article)!, source: 'real' };
  }
  if (later) {
    for (const shipment of purchases
      .filter((item) => item.at > at)
      .sort((a, b) => a.at.localeCompare(b.at))) {
      const row = priced(shipment);
      if (row)
        return {
          unitCost: row.unitCost / candidates.get(row.article)!,
          source: 'estimated',
          purchaseAt: shipment.at,
        };
    }
    const written = writtenCost(state, article, candidates);
    if (written) return { unitCost: written, source: 'estimated' };
  }
  const reference = configured.find((item) => item.candyId === article && item.active && item.cost > 0);
  const supply = settings.v5?.supplyCatalog?.find((item) => item.id === article && item.cost > 0);
  const estimate =
    portion?.cost ||
    (reference && reference.cost / reference.contents) ||
    (candy && candy.cost / candy.perBag) ||
    (supply && supply.cost / supply.contents) ||
    0;
  return { unitCost: estimate, source: estimate ? 'estimated' : 'missing' };
}

/** Sin costo, o con un costo que no salió de una compra: lo reemplaza la compra cuando llega. */
const provisional = (row: Pick<Cost, 'source' | 'purchaseAt'>) =>
  row.source === 'missing' || (row.source === 'estimated' && !row.purchaseAt);

export function lossCostBreakdown(state: State, items: Record<string, number>, at: string) {
  return Object.fromEntries(
    Object.entries(items).map(([article, quantity]) => [
      article,
      { quantity, ...componentValue(state, article, at) },
    ]),
  );
}

export function totalLossCost(breakdown: NonNullable<Merma['costBreakdown']>) {
  return Object.values(breakdown).reduce((total, item) => total + item.quantity * item.unitCost, 0);
}

export function revalueCurrentMonthLosses(before: State, state: State, at: string, by: string) {
  const month = operatingDay(state.settings[0], at).slice(0, 7);
  const oldIds = new Set(before.requests.filter((request) => request.merma).map((request) => request.id));
  for (const request of state.requests) {
    const loss = request.merma;
    if (!loss || loss.superseded || !oldIds.has(request.id)) continue;
    // El costo que salió de una compra solo cambia dentro del mes operativo. Lo que quedó sin costo, o
    // con un costo de catálogo o escrito por un admin, es provisional: se ajusta con la compra aunque
    // sea de un mes anterior (MR-15).
    const currentMonth = recordBusinessDate(state, request).startsWith(month);
    if (!currentMonth && !loss.costMissing && !Object.values(loss.costBreakdown ?? {}).some(provisional))
      continue;
    const lossAt = mermaDate(state, request);
    const items = { [loss.article]: loss.quantity, ...(loss.emptyCup ? {} : loss.components) };
    const breakdown =
      loss.costBreakdown ??
      Object.fromEntries(
        Object.entries(items).map(([article, quantity]) => [
          article,
          { quantity, ...componentValue(before, article, lossAt, { later: false }) },
        ]),
      );
    if (
      !loss.costBreakdown &&
      Math.abs(totalLossCost(breakdown) - loss.unitCost * loss.quantity) > 0.000001
    ) {
      // Pérdida vieja sin desglose cuyo total guardado no se puede reconstruir: sus componentes se
      // valoraron por otro camino. Si lo que quedó en cero fue su propio artículo y ahora tiene costo, se
      // le suma ese costo y el resto del total queda como está. No se guarda desglose, porque los demás
      // componentes no se pueden reconstruir. Pasa una sola vez: deja de estar «sin costo» y no vuelve a
      // entrar aquí. Por eso mismo no sigue los cambios posteriores de ese costo: ni la corrección de un
      // costo escrito ni la compra que lo reemplaza.
      const filled = componentValue(state, loss.article, lossAt);
      if (
        loss.costMissing === true &&
        breakdown[loss.article].source === 'missing' &&
        filled.source !== 'missing'
      ) {
        const previousTotal = loss.unitCost * loss.quantity;
        loss.unitCost += filled.unitCost;
        loss.costMissing = false;
        for (const recovery of loss.recoveries)
          if (recovery.kind === 'product' || recovery.kind === 'surplus')
            recovery.amount = recovery.quantity * loss.unitCost;
        loss.history.push({
          by,
          at,
          notes: `Costo actualizado de $${previousTotal} a $${loss.unitCost * loss.quantity} COP · ${loss.article}`,
        });
      }
      continue;
    }
    const changed: string[] = [];
    for (const [article, row] of Object.entries(breakdown)) {
      if (row.source === 'real') continue;
      let next: Omit<Cost, 'quantity'> | undefined;
      if (currentMonth) {
        const previous = componentValue(before, article, at);
        const now = componentValue(state, article, at);
        const hadPresentation = before.settings[0].v5?.presentations?.some(
          (item) => (item.candyId === article || 'candy_pack:' + item.id === article) && item.cost > 0,
        );
        const hasPresentation = state.settings[0].v5?.presentations?.some(
          (item) => (item.candyId === article || 'candy_pack:' + item.id === article) && item.cost > 0,
        );
        if (
          (now.source === 'real' && previous.source !== 'real') ||
          (now.source === 'estimated' &&
            (previous.source === 'missing' || (!hadPresentation && hasPresentation)))
        )
          next = now;
      }
      if (!next && provisional(row)) {
        const filled = componentValue(state, article, lossAt);
        const fromPurchase = filled.source === 'real' || !!filled.purchaseAt;
        // El costo que escribió un admin también es provisional: si lo escribe o lo corrige, la pérdida
        // toma el nuevo. El de catálogo sigue como estaba: solo lo reemplaza una compra.
        const rewritten =
          filled.source === 'estimated' && writtenCost(before, article) !== writtenCost(state, article);
        if (row.source === 'missing' ? filled.source !== 'missing' : fromPurchase || rewritten) next = filled;
      }
      // Sin un cambio real no se toca la pérdida ni su historial.
      if (
        !next ||
        (next.source === row.source && next.purchaseAt === row.purchaseAt && next.unitCost === row.unitCost)
      )
        continue;
      breakdown[article] = { quantity: row.quantity, ...next };
      changed.push(article);
    }
    if (!changed.length) continue;
    const previousTotal = loss.unitCost * loss.quantity;
    const nextTotal = totalLossCost(breakdown);
    loss.costBreakdown = breakdown;
    loss.unitCost = nextTotal / loss.quantity;
    loss.costMissing = Object.values(breakdown).some((entry) => entry.source === 'missing');
    for (const recovery of loss.recoveries)
      if (recovery.kind === 'product' || recovery.kind === 'surplus')
        recovery.amount = recovery.quantity * loss.unitCost;
    loss.history.push({
      by,
      at,
      notes: `Costo actualizado de $${previousTotal} a $${nextTotal} COP · ${changed.join(', ')}`,
    });
  }
}
