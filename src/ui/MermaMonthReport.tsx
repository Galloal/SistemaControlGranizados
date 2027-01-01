import { Fragment, useMemo, useState, type ReactNode } from 'react';
import {
  mermaCalendar,
  mermaMonthReport,
  missingLossCosts,
  writtenLossCosts,
  type LossCostArticle,
  type MermaCostNote,
  type MermaMeasures,
  type MermaReportRow,
} from '../domain/merma-report.ts';
import { operatingDay, OPERATING_DAY_LABEL } from '../domain/operating-day.ts';
import { useApp } from '../lib/store.tsx';
import { Badge, Empty, FieldsForm, Modal, Panel, Stat, money } from './components.tsx';
import { turnLabel } from './V4Mermas.tsx';

type Measure = keyof MermaMeasures;

const measures: [Measure, string][] = [
  ['sale', 'A precio de venta'],
  ['cost', 'A costo'],
];
const number = (value: number, digits = 0) =>
  value.toLocaleString('es-CO', { maximumFractionDigits: digits });
function plural(count: number, one: string, many: string, digits = 0) {
  const shown = number(count, digits);
  return `${shown} ${shown === '1' ? one : many}`;
}
const validMonth = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const monthName = new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDay = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayText = (day: string) => shortDay.format(new Date(day + 'T12:00:00Z'));
const longDay = new Intl.DateTimeFormat('es-CO', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
const longDayText = (day: string) => {
  const text = longDay.format(new Date(day + 'T12:00:00Z'));
  return text[0].toUpperCase() + text.slice(1);
};
const weekdays = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
/** Cabe en el cuadro de un día: «$850», «$14 mil», «$1,2 M». */
function shortMoney(value: number) {
  if (value < 999.5) return '$' + number(value);
  if (value < 999500) return `$${number(value / 1000, value < 9950 ? 1 : 0)} mil`;
  return `$${number(value / 1e6, 1)} M`;
}
const dayList = (days: string[]) =>
  days.length > 1 ? `${days.slice(0, -1).join(', ')} y ${days[days.length - 1]}` : days[0];
const both = (value: MermaMeasures) => `${money(value.sale)} en venta · ${money(value.cost)} a costo`;
const quantityText = (row: MermaReportRow) =>
  row.unit === 'oz' || row.unit === 'g' ? `${number(row.quantity)} ${row.unit}` : number(row.quantity, 1);
const unvalued = (losses: number) => `${plural(losses, 'merma', 'mermas')} sin valorar`;

function costNoteText(note: MermaCostNote) {
  if (note.source === 'missing') return `Falta el costo ${note.of}`;
  if (!note.purchaseDays.length) return note.own ? 'Costo estimado' : `${note.component} a costo estimado`;
  const purchases = note.purchaseDays.length === 1 ? 'compra' : 'compras';
  return `${note.component} a costo estimado: ${purchases} del ${dayList(note.purchaseDays.map(dayText))}`;
}

function MeasureTable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="table-wrap">
      <table className="merma-report-table">
        <thead>
          <tr>
            <th scope="col">{label}</th>
            <th scope="col" className="v">
              Venta
            </th>
            <th scope="col" className="v">
              Costo
            </th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function LossRow({
  row,
  detail,
  chip,
  costNote,
}: {
  row: MermaReportRow;
  detail: string;
  chip?: ReactNode;
  /** En el cuadre se avisa en la fila cuando algo no lleva precio de venta. En los daños es la regla. */
  costNote?: boolean;
}) {
  return (
    <tr>
      <td>
        <strong>{row.cash ? row.name : `${row.name} · ${quantityText(row)}`}</strong>
        <small>
          {detail}
          {chip && <> {chip}</>}
        </small>
        {row.costNotes.map((note) => (
          <small key={note.source + note.component}>{costNoteText(note)}</small>
        ))}
        {row.saleCups && (
          <small>
            En venta: {plural(row.saleCups.cups, 'vaso', 'vasos', 1)} de {row.saleCups.size}
          </small>
        )}
        {costNote && row.saleAtCost && <small>En venta vale su costo de mercancía</small>}
      </td>
      <td className="v">{row.sale ? money(row.sale) : '—'}</td>
      <td className="v">{row.costMissing ? 'Falta' : money(row.cost)}</td>
    </tr>
  );
}

/** Aviso del admin en «Hoy»: artículos con mermas sin valorar, se hayan comprado o no. */
export function LossCostNotice({ onOpen }: { onOpen: () => void }) {
  const { state, actor } = useApp().data!;
  const missing = useMemo(() => (actor.role === 'admin' ? missingLossCosts(state) : []), [state, actor.role]);
  if (!missing.length) return null;
  return (
    <div className="notice warning">
      <div>
        {missing.map((item) => (
          <div key={item.article}>
            {item.purchased
              ? `Hay ${plural(item.losses, 'merma', 'mermas')} de ${item.name} sin valorar`
              : `Falta el costo de ${item.name}: hay ${unvalued(item.losses)}`}
          </div>
        ))}
      </div>
      <button className="text-button" onClick={onOpen}>
        Ver Mermas
      </button>
    </div>
  );
}

/**
 * Informe de mermas del mes operativo. Cada merma se muestra con las dos medidas, a precio de venta y
 * a costo, por artículo, tipo, día y turno. Aquí no se decide nada sobre las mermas: lo único que se
 * escribe es el costo provisional de lo que nunca se ha comprado, y lo que ya se compró se manda a
 * valorar con esa compra.
 */
export function MermaMonthReport() {
  const app = useApp();
  const { state, actor } = app.data!;
  const current = operatingDay(state.settings[0]).slice(0, 7);
  // Donde el navegador no trae selector de mes, el campo es texto: mientras no sea un mes, vale el actual.
  const [typed, setTyped] = useState(current);
  const month = validMonth(typed) ? typed : current;
  const [measure, setMeasure] = useState<Measure>('sale');
  const report = useMemo(() => mermaMonthReport(state, month), [state, month]);
  const shifts = useMemo(() => new Map(state.shifts.map((shift) => [shift.id, shift])), [state.shifts]);
  const weeks = useMemo(() => mermaCalendar(report), [report]);
  // El día que se toca en el calendario. Sin tocar ninguno se muestra el más alto.
  const [picked, setPicked] = useState('');
  // De todas las mermas vigentes, no solo las del mes elegido.
  const missingCosts = useMemo(() => missingLossCosts(state), [state]);
  const writtenCosts = useMemo(() => writtenLossCosts(state), [state]);
  const [writing, setWriting] = useState<LossCostArticle & { cost?: number }>();
  const [valuing, setValuing] = useState(false);
  if (actor.role !== 'admin') return null;
  // Lo que ya se compró no lleva costo escrito: la misma acción, sin costo, hace que sus mermas tomen
  // el de la compra.
  const valueWithPurchase = async (article: string) => {
    setValuing(true);
    try {
      app.toast((await app.run('v4', { action: 'reference_cost', article })).message);
    } catch (failure) {
      app.toast((failure as Error).message);
    } finally {
      setValuing(false);
    }
  };
  const { cuadre, damages, cash, total, sales } = report;
  const label = monthName.format(new Date(month + '-01T12:00:00Z'));
  const share = (value: number) =>
    sales > 0 ? `${number((value / sales) * 100, 1)} % de las ventas` : 'Sin ventas en el mes';
  const dayTotals = report.days.map((day) => ({
    ...day,
    sale: day.cuadre.sale + day.damages.sale + day.cash.sale,
    cost: day.cuadre.cost + day.damages.cost + day.cash.cost,
    rows: {
      cuadre: cuadre.rows.filter((row) => row.day === day.day),
      damages: damages.rows.filter((row) => row.day === day.day),
      cash: cash.rows.filter((row) => row.day === day.day),
    },
  }));
  const peak = dayTotals.reduce((top, day) => (day[measure] > top[measure] ? day : top), dayTotals[0]);
  const measureLabel = measure === 'sale' ? 'a precio de venta' : 'a costo';
  const peakText =
    peak && peak[measure] > 0
      ? `El día más alto fue el ${dayText(peak.day)}: ${money(peak[measure])} ${measureLabel}.`
      : `Sin valores ${measureLabel} en este mes.`;
  const stateChip = (row: MermaReportRow) => (
    <Badge tone={row.open ? 'orange' : 'neutral'}>{row.open ? 'Sin decidir' : 'Perdido'}</Badge>
  );
  const cashDetail = (row: MermaReportRow) => {
    const shift = row.shiftId ? shifts.get(row.shiftId) : undefined;
    return shift ? 'Turno ' + turnLabel(shift) : dayText(row.day);
  };
  const today = operatingDay(state.settings[0]);
  const elapsed = dayTotals.filter((day) => day.day <= today).length;
  const weeklyText =
    elapsed >= 7 && total[measure] > 0
      ? ` En promedio, ${money((total[measure] * 7) / elapsed)} por semana.`
      : '';
  const weekPeak = Math.max(0, ...weeks.map((week) => week[measure]));
  const marked = dayTotals.filter(
    (day) => day.day <= today && day.rows.cuadre.length + day.rows.damages.length + day.rows.cash.length > 0,
  );
  const selected =
    marked.find((day) => day.day === picked) ?? marked.find((day) => day.day === peak?.day) ?? marked[0];
  const costs = (missingCosts.length > 0 || writtenCosts.length > 0) && (
    <div>
      {missingCosts.map((item) =>
        item.purchased ? (
          <div className="list-row" key={'missing:' + item.article}>
            <div>
              <strong>{item.name} ya tiene compra</strong>
              <small>
                Hay {plural(item.losses, 'merma que no ha', 'mermas que no han')} tomado ese costo
              </small>
            </div>
            <button
              type="button"
              className="button secondary"
              disabled={valuing}
              onClick={() => void valueWithPurchase(item.article)}
            >
              Valorar con la compra
            </button>
          </div>
        ) : (
          <div className="list-row" key={'missing:' + item.article}>
            <div>
              <strong>Falta el costo de {item.name}</strong>
              <small>Hay {unvalued(item.losses)}</small>
            </div>
            <button
              type="button"
              className="button secondary"
              onClick={() =>
                setWriting({
                  ...item,
                  cost: writtenCosts.find((cost) => cost.article === item.article)?.cost,
                })
              }
            >
              Escribir costo
            </button>
          </div>
        ),
      )}
      {writtenCosts.map((item) => (
        <div className="list-row" key={'written:' + item.article}>
          <div>
            <strong>Costo escrito de {item.name}</strong>
            <small>
              {money(item.cost)} por {item.unit}. Se ajusta con la próxima compra.
            </small>
          </div>
          <button type="button" className="button secondary" onClick={() => setWriting(item)}>
            Cambiar
          </button>
        </div>
      ))}
    </div>
  );
  return (
    <Panel title="Mermas" className="merma-report-panel">
      <div className="merma-report">
        <label className="field merma-report-month">
          Mes operativo
          <input
            type="month"
            max={current}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
          <small>{OPERATING_DAY_LABEL}</small>
        </label>
        {cuadre.rows.length + damages.rows.length + cash.rows.length === 0 ? (
          <>
            <Empty title={`Sin mermas en ${label}`} />
            {costs}
          </>
        ) : (
          <>
            <p className="merma-report-headline">
              En {label} las mermas fueron {money(total.sale)} a precio de venta y {money(total.cost)} a
              costo.
            </p>
            <p className="merma-report-note">
              Lo que faltó en el cuadre se mide a precio de venta y a costo; un daño vale su costo en las dos.
            </p>
            <div className="stats-grid">
              <Stat label="A precio de venta" value={money(total.sale)} note={share(total.sale)} />
              <Stat label="A costo" value={money(total.cost)} note={share(total.cost)} />
              <Stat
                label={cuadre.cups === 1 ? 'Vaso que faltó en el cuadre' : 'Vasos que faltaron en el cuadre'}
                value={number(cuadre.cups, 1)}
                note={
                  both(cuadre) +
                  (cuadre.others
                    ? ` · incluye ${plural(cuadre.others, 'faltante de otro artículo', 'faltantes de otros artículos')}`
                    : '')
                }
              />
              <Stat
                label={damages.cases === 1 ? 'Daño reportado' : 'Daños reportados'}
                value={number(damages.cases)}
                note={both(damages)}
              />
              {cash.rows.length > 0 && (
                <Stat
                  label="Efectivo que faltó"
                  value={money(cash.cost)}
                  note={`${plural(cash.rows.length, 'caso', 'casos')} · igual en las dos medidas`}
                />
              )}
            </div>
            {(report.missing > 0 || report.estimated > 0) && (
              <p className="merma-report-note">
                {report.missing > 0 &&
                  `A ${plural(report.missing, 'merma le', 'mermas les')} falta algún costo: el total a costo queda corto. `}
                {report.estimated > 0 &&
                  `${plural(report.estimated, 'merma lleva', 'mermas llevan')} algún costo estimado.`}
              </p>
            )}
            {costs}
            <section className="merma-report-block">
              <div className="section-heading merma-report-heading">
                <h3>Cuándo pasó</h3>
                <div className="segmented" role="group" aria-label="Medida">
                  {measures.map(([key, text]) => (
                    <button
                      key={key}
                      type="button"
                      className={measure === key ? 'active' : ''}
                      aria-pressed={measure === key}
                      onClick={() => setMeasure(key)}
                    >
                      {text}
                    </button>
                  ))}
                </div>
              </div>
              <p className="merma-report-note">Toca un día con color para ver qué pasó.</p>
              <div className="merma-calendar-layout">
                <div className="merma-report-block">
                  <div className="merma-calendar">
                    {weekdays.map((name) => (
                      <span key={name} className="head" title={name}>
                        <span aria-hidden="true">{name[0]}</span>
                      </span>
                    ))}
                    <span className="head week">Semana</span>
                    {weeks.map((week, index) => (
                      <Fragment key={index}>
                        {week.days.map((day, weekday) => {
                          if (!day) return <span key={weekday} className="day empty" />;
                          const dayNumber = Number(day.day.slice(8));
                          if (day.day > today)
                            return (
                              <span key={weekday} className="day future">
                                <span className="number">{dayNumber}</span>
                              </span>
                            );
                          if (!day.cuadreRows && !day.damageRows && !day.cashRows)
                            return (
                              <span key={weekday} className="day">
                                <span className="number">{dayNumber}</span>
                              </span>
                            );
                          const pill = (value: number) => <b>{value > 0 ? shortMoney(value) : 'Falta'}</b>;
                          return (
                            <button
                              key={weekday}
                              type="button"
                              className="day"
                              aria-pressed={day.day === selected?.day}
                              aria-label={`${longDayText(day.day)}: ${both({
                                sale: day.cuadre.sale + day.damages.sale + day.cash.sale,
                                cost: day.cuadre.cost + day.damages.cost + day.cash.cost,
                              })}`}
                              onClick={() => setPicked(day.day)}
                            >
                              <span className="number">{dayNumber}</span>
                              {day.cuadreRows > 0 && (
                                <span className="pill">{pill(day.cuadre[measure])}</span>
                              )}
                              {day.damageRows > 0 && (
                                <span className="pill damage">{pill(day.damages[measure])}</span>
                              )}
                              {day.cashRows > 0 && (
                                <span className="pill cash">{pill(day.cash[measure])}</span>
                              )}
                            </button>
                          );
                        })}
                        <span className="week">
                          {week.days.some((day) => day && day.day <= today) ? (
                            <>
                              <b>{shortMoney(week[measure])}</b>
                              <span className="track" aria-hidden="true">
                                {week[measure] > 0 && (
                                  <i style={{ width: `${(week[measure] / weekPeak) * 100}%` }} />
                                )}
                              </span>
                            </>
                          ) : (
                            <b>—</b>
                          )}
                        </span>
                      </Fragment>
                    ))}
                  </div>
                  <p className="merma-report-legend">
                    <span>
                      <i aria-hidden="true" />
                      Faltó en el cuadre
                    </span>
                    <span>
                      <i aria-hidden="true" className="damage" />
                      Daños reportados
                    </span>
                    <span>
                      <i aria-hidden="true" className="cash" />
                      Efectivo
                    </span>
                    <span>
                      <i aria-hidden="true" className="week" />
                      Total de la semana
                    </span>
                  </p>
                  <p className="merma-report-note">
                    {peakText}
                    {weeklyText}
                  </p>
                </div>
                {selected && (
                  <aside className="merma-calendar-day" aria-live="polite">
                    <h4>{longDayText(selected.day)}</h4>
                    <p className="merma-report-note">{both(selected)}</p>
                    <MeasureTable label="Artículo">
                      {selected.rows.cuadre.map((row) => {
                        const shift = row.shiftId ? shifts.get(row.shiftId) : undefined;
                        return (
                          <LossRow
                            key={row.id}
                            row={row}
                            detail={'Faltó en el cuadre' + (shift ? ' · turno ' + turnLabel(shift) : '')}
                            costNote
                            chip={
                              <Badge tone={row.open ? 'orange' : 'neutral'}>
                                {row.open ? 'Sin decidir' : 'Perdido'}
                              </Badge>
                            }
                          />
                        );
                      })}
                      {selected.rows.damages.map((row) => (
                        <LossRow key={row.id} row={row} detail={`Daño · ${row.reason || 'Sin motivo'}`} />
                      ))}
                      {selected.rows.cash.map((row) => (
                        <LossRow key={row.id} row={row} detail={cashDetail(row)} chip={stateChip(row)} />
                      ))}
                    </MeasureTable>
                  </aside>
                )}
              </div>
            </section>
            <div className="merma-report-lists">
              <section className="merma-report-block">
                <h3>Faltó en el cuadre</h3>
                {cuadre.rows.length ? (
                  <MeasureTable label="Artículo">
                    {cuadre.rows.map((row) => {
                      const shift = row.shiftId ? shifts.get(row.shiftId) : undefined;
                      return (
                        <LossRow
                          key={row.id}
                          row={row}
                          detail={shift ? 'Turno ' + turnLabel(shift) : dayText(row.day)}
                          costNote
                          chip={
                            <Badge tone={row.open ? 'orange' : 'neutral'}>
                              {row.open ? 'Sin decidir' : 'Perdido'}
                            </Badge>
                          }
                        />
                      );
                    })}
                  </MeasureTable>
                ) : (
                  <p className="merma-report-note">Nada faltó en el cuadre este mes.</p>
                )}
                <p className="merma-report-note">
                  En venta, un vaso vale un granizado con licor de su tamaño, y una bolsa, los vasos que da.
                </p>
              </section>
              <section className="merma-report-block">
                <h3>Daños reportados</h3>
                {damages.rows.length ? (
                  <MeasureTable label="Artículo">
                    {damages.rows.map((row) => (
                      <LossRow
                        key={row.id}
                        row={row}
                        detail={`${dayText(row.day)} · ${row.reason || 'Sin motivo'}`}
                      />
                    ))}
                  </MeasureTable>
                ) : (
                  <p className="merma-report-note">Sin daños reportados este mes.</p>
                )}
              </section>
              {cash.rows.length > 0 && (
                <section className="merma-report-block">
                  <h3>Efectivo</h3>
                  <MeasureTable label="Qué faltó">
                    {cash.rows.map((row) => (
                      <LossRow key={row.id} row={row} detail={cashDetail(row)} chip={stateChip(row)} />
                    ))}
                  </MeasureTable>
                </section>
              )}
            </div>
          </>
        )}
        {report.types.length > 0 && (
          <section className="merma-report-block">
            <h3>Por tipo</h3>
            <MeasureTable label="Tipo">
              {report.types.map((type) => (
                <tr key={type.origin}>
                  <td>
                    <strong>{type.origin}</strong>
                    <small>{plural(type.cases, 'caso', 'casos')}</small>
                  </td>
                  <td className="v">{type.sale ? money(type.sale) : '—'}</td>
                  <td className="v">{money(type.cost)}</td>
                </tr>
              ))}
            </MeasureTable>
          </section>
        )}
      </div>
      {writing && (
        <Modal title={`Costo de ${writing.name}`} onClose={() => setWriting(undefined)}>
          <FieldsForm
            fields={[
              {
                name: 'cost',
                label: `Costo de ${writing.unit}`,
                type: 'money',
                min: 1,
                required: true,
                value: writing.cost,
                hint: 'Es provisional: se ajusta con la próxima compra',
              },
            ]}
            onSubmit={async ({ cost }) => {
              const result = await app.run('v4', {
                action: 'reference_cost',
                article: writing.article,
                cost,
              });
              app.toast(result.message);
              setWriting(undefined);
            }}
          />
        </Modal>
      )}
    </Panel>
  );
}
