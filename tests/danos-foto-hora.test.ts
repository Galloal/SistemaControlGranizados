import { describe, expect, it } from 'vitest';
import { applyCommand } from '../src/domain/engine.ts';
import { lossPreview, lossReasons, prepareReportedLoss } from '../src/domain/reported-loss.ts';
import type { State } from '../src/domain/types.ts';
import { cashier, cmd, fixture, ids } from './support/fixture.ts';

// AC-06 (decidido por Gallo el 29-dic): al reportar un daño la foto es obligatoria, pero hay casos en
// que no hay foto; entonces la nota es obligatoria. La hora aproximada de lo sucedido, siempre.

const at = '2027-01-04T22:00:00.000Z'; // 5 pm en Colombia
const sealedBag = (extra: Record<string, unknown> = {}) => ({
  kind: 'sealed_bag',
  flavorId: ids.flavor,
  quantity: 1,
  reasonType: 'Llegó dañado',
  occurredOn: '2027-01-04',
  occurredTime: '16:30',
  notes: '',
  ...extra,
});
const cups = (extra: Record<string, unknown> = {}) => ({
  ...sealedBag(),
  kind: 'cups',
  flavorId: undefined,
  sizeId: fixture().sizes[0].id,
  ...extra,
});
const report = (state: State, loss: Record<string, unknown>) =>
  applyCommand(state, cmd('report_damage', { loss }, cashier, { at }), cashier, at);

describe('AC-06 · foto o nota, y hora aproximada', () => {
  it('una pérdida grande sin foto se acepta con nota (antes exigía foto sí o sí)', () => {
    const state = fixture();
    // La bolsa sellada es de las que antes exigían foto.
    expect(lossPreview(state, sealedBag(), at).photoRequired).toBe(true);
    const loss = prepareReportedLoss(
      state,
      sealedBag({ notes: 'Se rompió y se botó antes de tomar la foto' }),
      at,
    );
    expect(loss).toMatchObject({
      notes: 'Se rompió y se botó antes de tomar la foto',
      evidenceId: undefined,
    });

    // Por el motor (como en el servidor) también queda pendiente de aprobar.
    const applied = report(state, sealedBag({ notes: 'El celular no tenía batería' }));
    expect(applied.result.status, applied.result.message).toBe('accepted');
    expect(applied.state.requests.at(-1)).toMatchObject({
      status: 'pending',
      reportedLoss: { notes: 'El celular no tenía batería' },
    });
  });

  it('sin foto y sin nota no se acepta, sea grande o pequeña', () => {
    const state = fixture();
    for (const loss of [sealedBag(), cups()])
      expect(() => prepareReportedLoss(state, loss, at)).toThrow('Escribe una nota si no adjuntas foto.');
    expect(() => report(state, cups())).toThrow('Escribe una nota si no adjuntas foto.');
  });

  it('solo texto cuenta como nota: un objeto, false, 0 o una lista no reemplazan la foto', () => {
    const state = fixture();
    for (const notes of [{}, false, 0, [], ['nota'], null])
      expect(() => prepareReportedLoss(state, sealedBag({ notes }), at), JSON.stringify(notes)).toThrow(
        'Escribe una nota si no adjuntas foto.',
      );
    expect(() => report(state, sealedBag({ notes: {} }))).toThrow('Escribe una nota si no adjuntas foto.');
    // Con foto, lo que no es texto se guarda como nota vacía (nunca «[object Object]»).
    expect(prepareReportedLoss(state, sealedBag({ notes: {}, evidenceId: ids.photo }), at).notes).toBe('');
  });

  it('con foto la nota es opcional (salvo el motivo Otro)', () => {
    const state = fixture();
    expect(prepareReportedLoss(state, sealedBag({ evidenceId: ids.photo }), at)).toMatchObject({
      evidenceId: ids.photo,
      notes: '',
    });
    expect(() => prepareReportedLoss(state, cups({ evidenceId: ids.photo, reasonType: 'Otro' }), at)).toThrow(
      'Escribe una nota para el motivo Otro.',
    );
  });

  it('la hora aproximada de lo sucedido es obligatoria y no puede ser futura', () => {
    const state = fixture();
    expect(() => prepareReportedLoss(state, cups({ evidenceId: ids.photo, occurredTime: '' }), at)).toThrow(
      'Indica una hora de Colombia entre 00:00 y 23:59.',
    );
    expect(() =>
      prepareReportedLoss(state, cups({ evidenceId: ids.photo, occurredTime: '17:30' }), at),
    ).toThrow('La hora de la pérdida no puede estar en el futuro.');
    expect(prepareReportedLoss(state, cups({ evidenceId: ids.photo }), at).occurredAt).toBe(
      '2027-01-04T21:30:00.000Z',
    );
  });
});

// Decisión de Gallo (31-dic): si el cliente devuelve el producto o reclama, se reporta como daño con el
// motivo «Devolución de cliente». Es un daño como cualquier otro: vale su costo de mercancía (MR-23).
describe('motivo «Devolución de cliente»', () => {
  const served = (extra: Record<string, unknown> = {}) => ({
    ...sealedBag(),
    kind: 'served',
    flavorId: undefined,
    flavorIds: [ids.flavor],
    sizeId: fixture().sizes[0].id,
    reasonType: 'Devolución de cliente',
    notes: 'No le gustó el sabor',
    ...extra,
  });
  const values = (kind: string, article?: string) => lossReasons(kind, article).map((reason) => reason.value);

  it('solo se ofrece para un granizado servido, antes de «Otro»', () => {
    expect(values('served').slice(-2)).toEqual(['Devolución de cliente', 'Otro']);
    for (const kind of ['open_bag', 'sealed_bag', 'cups', 'candy', 'other'])
      expect(values(kind), kind).not.toContain('Devolución de cliente');
    expect(values('other', 'liquid:' + ids.flavor)).not.toContain('Devolución de cliente');
    // Los demás motivos del granizado servido siguen con su ejemplo de siempre.
    expect(lossReasons('served').map((reason) => reason.label)).toEqual([
      'Llegó dañado · Envase o ingrediente dañado al recibirlo',
      'Defecto de fábrica · Vaso que gotea por un defecto',
      'Mal almacenamiento · Producto al que le faltó frío',
      'Accidente al manipular o servir · Se volcó al servir',
      'Falla de máquina · La máquina dejó de enfriar',
      'Devolución de cliente · No le gustó o hubo un reclamo',
      'Otro',
    ]);
  });

  it('el reporte lo guarda como motivo y no lleva precio de venta', () => {
    const state = fixture();
    const loss = prepareReportedLoss(state, served(), at);
    expect(loss).toMatchObject({ reasonType: 'Devolución de cliente', reason: 'Devolución de cliente' });
    expect(loss.saleValue).toBeUndefined();
    const applied = report(state, served());
    expect(applied.result.status, applied.result.message).toBe('accepted');
    expect(applied.state.requests.at(-1)).toMatchObject({
      status: 'pending',
      reportedLoss: { kind: 'served', reasonType: 'Devolución de cliente' },
    });
  });

  it('no vale para vasos vacíos ni para una bolsa', () => {
    const state = fixture();
    for (const loss of [
      cups({ reasonType: 'Devolución de cliente', notes: 'x' }),
      sealedBag({ reasonType: 'Devolución de cliente', notes: 'x' }),
    ])
      expect(() => prepareReportedLoss(state, loss, at)).toThrow(
        'Selecciona un motivo válido para este artículo.',
      );
  });
});
