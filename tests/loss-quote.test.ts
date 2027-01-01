import { expect, it } from 'vitest';
import { lossPreview } from '../src/domain/reported-loss.ts';
import { NOW, fixture, ids } from './support/fixture.ts';

const state = fixture();
const size = state.sizes[0].id;

it('la vista previa de una pérdida rechaza lo que llega incompleto', () => {
  const preview = (input: Record<string, unknown>) => () =>
    lossPreview(state, { candyMode: 'closed', ...input }, NOW);
  const complete: Record<string, unknown>[] = [
    { kind: 'served', sizeId: size, flavorIds: [ids.flavor] },
    { kind: 'open_bag', flavorId: ids.flavor, fraction: 0.5 },
    { kind: 'sealed_bag', flavorId: ids.flavor },
    { kind: 'cups', sizeId: size, quantity: 2 },
    { kind: 'other', what: 'Vaso roto', article: 'cup:' + size, quantity: 1 },
  ];
  for (const input of complete) expect(preview(input), JSON.stringify(input)).not.toThrow();
  const incomplete: Record<string, unknown>[] = [
    { kind: 'served', flavorIds: [ids.flavor] },
    { kind: 'served', sizeId: size, flavorIds: [] },
    { kind: 'open_bag', fraction: 0.5 },
    { kind: 'open_bag', flavorId: ids.flavor, fraction: '0.3' },
    { kind: 'sealed_bag' },
    { kind: 'cups', quantity: 2 },
    { kind: 'candy' },
    { kind: 'other', what: '   ', article: 'cup:' + size, quantity: 1 },
    { kind: 'other', what: 'Vaso roto', quantity: 1 },
    { kind: 'desconocido', what: 'Algo' },
    // La cantidad, cuando viene, debe ser un número mayor que cero y razonable.
    ...['', '0', '-1', 'abc', 200000].map((quantity) => ({ kind: 'cups', sizeId: size, quantity })),
  ];
  for (const input of incomplete) expect(preview(input), JSON.stringify(input)).toThrow();
});

it('lo escrito en «¿Qué?» no cambia el costo, la foto obligatoria ni los costos pendientes', () => {
  for (const article of ['cup:' + size, 'liquid:' + ids.flavor])
    for (const quantity of [1, 3, 40]) {
      const written = { what: 'Se cayó la caneca del mostrador', article, quantity };
      const original = lossPreview(state, { ...written, kind: 'other', candyMode: 'closed' }, NOW);
      const brief = lossPreview(state, { ...written, what: 'V', kind: 'other', candyMode: 'closed' }, NOW);
      expect({
        estimatedCost: brief.estimatedCost,
        costMissing: brief.costMissing,
        photoRequired: brief.photoRequired,
      }).toEqual({
        estimatedCost: original.estimatedCost,
        costMissing: original.costMissing,
        photoRequired: original.photoRequired,
      });
    }
  // Lo único que importa de lo escrito es que no esté vacío.
  expect(() =>
    lossPreview(state, { kind: 'other', what: '  ', article: 'cup:' + size, quantity: 1 }, NOW),
  ).toThrow(/Describe qué se perdió/);
});

it('MR-23 ningún daño reportado lleva precio de venta: vale su costo de mercancía', () => {
  const previews = [
    lossPreview(state, { kind: 'served', sizeId: size, flavorIds: [ids.flavor] }, NOW),
    lossPreview(state, { kind: 'served', sizeId: size, flavorIds: [ids.flavor], keptCup: true }, NOW),
    lossPreview(state, { kind: 'open_bag', flavorId: ids.flavor, fraction: 0.5 }, NOW),
    lossPreview(state, { kind: 'sealed_bag', flavorId: ids.flavor, quantity: 2 }, NOW),
    lossPreview(state, { kind: 'cups', sizeId: size, quantity: 2 }, NOW),
    lossPreview(
      state,
      { kind: 'other', what: 'Falla de máquina', article: 'liquid:' + ids.plain, quantity: 80 },
      NOW,
    ),
  ];
  for (const preview of previews) {
    expect(preview).not.toHaveProperty('saleArticle');
    expect(preview).not.toHaveProperty('saleValue');
    expect(preview).not.toHaveProperty('saleBasis');
    expect(Object.keys(preview.components).length).toBeGreaterThan(0);
  }
});
