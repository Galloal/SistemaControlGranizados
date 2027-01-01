import { useMemo, useState } from 'react';
import { businessDay } from '../domain/business-date.ts';
import { candyPerformance, liquidYield } from '../domain/performance-report.ts';
import { candies } from '../domain/v4-catalog.ts';
import { presentations } from '../domain/v5-inventory.ts';
import {
  appCupsPerBag,
  appCupsText,
  candyNumber,
  candyYieldRows,
  dayRangeLabel,
  defaultYieldChoice,
  weekRangeLabel,
  yieldBand,
  yieldBar,
  yieldChoiceKey,
  yieldChoiceTitle,
  yieldChoices,
  yieldDifferenceText,
  yieldFacts,
  yieldHeadline,
  yieldHistoryRows,
  yieldIsEqual,
  yieldNumber,
  yieldPeriodRows,
  yieldRowLabel,
  yieldStatus,
  yieldSummary,
  yieldTone,
  YIELD_BAR_SCALE,
} from '../domain/yield-view.ts';
import { useApp } from '../lib/store.tsx';
import { Badge, Empty, Panel, Stat } from './components.tsx';

/** Semanas que caben en el detalle de un sabor sin alargar la pantalla. */
const DETAIL_WEEKS = 8;
const ticks = [-YIELD_BAR_SCALE, -YIELD_BAR_SCALE / 2, 0, YIELD_BAR_SCALE / 2, YIELD_BAR_SCALE];
const tickText = (value: number) =>
  (value > 0 ? '+' : value < 0 ? '−' : '') +
  Math.abs(value).toLocaleString('es-CO', { maximumFractionDigits: 1 });

/**
 * Rendimiento: cuánto rinde una bolsa de cada sabor con todo el histórico, y cada semana o mes contra
 * ese histórico, en bolsas de más o de menos. Es de sabores, bolsas y semanas; aquí no se decide nada.
 * Todo sale del estado ya cargado.
 */
export function YieldReport() {
  const { state, actor } = useApp().data!;
  const admin = actor.role === 'admin';
  const report = useMemo(() => (admin ? liquidYield(state) : undefined), [state, admin]);
  const candy = useMemo(() => (admin ? candyYieldRows(candyPerformance(state)) : []), [state, admin]);
  const candyUnits = useMemo(() => {
    const units = new Map(candies(state).map((item) => [item.id, item.unit]));
    return new Map(presentations(state).map((item) => [item.id, units.get(item.candyId) ?? '']));
  }, [state]);
  const choices = useMemo(() => yieldChoices(report?.rows ?? []), [report]);
  // El período y el sabor que se tocan. Sin tocar nada: la semana más reciente y el sabor que más se alejó.
  const [pickedChoice, setPickedChoice] = useState('');
  const [pickedFlavor, setPickedFlavor] = useState('');
  if (!report) return null;

  const { rows, total, tolerance } = report;
  const app = appCupsPerBag(state);
  const choice = choices.find((item) => yieldChoiceKey(item) === pickedChoice) ?? defaultYieldChoice(choices);
  const periodRows = choice ? yieldPeriodRows(rows, choice) : [];
  const selected = periodRows.find((row) => row.flavorId === pickedFlavor) ?? periodRows[0];
  const selectedWeeks = rows.find((row) => row.flavorId === selected?.flavorId)?.weeks.slice(-DETAIL_WEEKS);
  const status = selected && yieldStatus(selected.period);
  const band = yieldBand(tolerance);
  const history = yieldHistoryRows(rows);
  const meterScale = Math.max(app.cups, ...history.map((row) => row.perBag ?? 0));
  // Los vasos por bolsa con su barra; la raya marca lo que descuenta la app.
  const perBagCell = (perBag: number | null) =>
    perBag === null ? (
      'Pocas bolsas medidas'
    ) : (
      <span className="per">
        <span className="meter" aria-hidden="true">
          <i style={{ width: `${(perBag / meterScale) * 100}%` }} />
          <b style={{ left: `${(app.cups / meterScale) * 100}%` }} />
        </span>
        {yieldNumber(perBag)}
      </span>
    );
  const candyAmount = (value: number, presentationId: string) => {
    const unit = candyUnits.get(presentationId);
    return unit === 'oz' || unit === 'g' ? `${candyNumber(value)} ${unit}` : candyNumber(value);
  };

  return (
    <Panel title="Rendimiento">
      <div className="merma-report yield-report">
        {rows.length === 0 ? (
          <Empty title="Sin lecturas de tanque para medir el rendimiento" />
        ) : (
          <>
            <p className="merma-report-headline">{yieldHeadline(total.perBag, app)}</p>
            <div className="stats-grid">
              <Stat
                label="Histórico de todos los sabores"
                value={total.perBag === null ? '—' : yieldNumber(total.perBag)}
                note={total.perBag === null ? 'Pocas bolsas medidas' : 'vasos de 16 oz por bolsa'}
              />
              <Stat
                label="Lo que descuenta la app"
                value={appCupsText(app)}
                note={app.configured ? 'vasos de 16 oz por bolsa' : 'el vaso completo'}
              />
              <Stat
                label="Tolerancia"
                value={`± ${yieldNumber(tolerance)} bolsas`}
                note="por sabor, semana o mes · provisional"
              />
              <Stat label="Bolsas medidas" value={yieldNumber(total.bags)} note="en todo el histórico" />
            </div>
            {choice && (
              <section className="merma-report-block">
                <div className="section-heading merma-report-heading">
                  <h3>La semana contra el histórico</h3>
                  <div className="segmented yield-periods" role="group" aria-label="Período">
                    {choices.map((item) => {
                      const key = yieldChoiceKey(item);
                      const active = key === yieldChoiceKey(choice);
                      return (
                        <button
                          key={key}
                          type="button"
                          className={active ? 'active' : ''}
                          aria-pressed={active}
                          onClick={() => setPickedChoice(key)}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <p className="yield-summary">{yieldSummary(periodRows)}</p>
                <div className="yield-layout">
                  <div className="merma-report-block">
                    <div className="yield-chart">
                      <div className="yield-axis" aria-hidden="true">
                        <span className="ticks">
                          {ticks.map((tick) => (
                            <span key={tick} style={{ left: `${50 + (tick / YIELD_BAR_SCALE) * 50}%` }}>
                              {tickText(tick)}
                            </span>
                          ))}
                        </span>
                      </div>
                      {periodRows.map((row) => {
                        const { difference } = row.period;
                        const bar =
                          difference === null || yieldIsEqual(difference) ? null : yieldBar(difference);
                        return (
                          <button
                            key={row.flavorId}
                            type="button"
                            className="yield-row"
                            aria-pressed={row.flavorId === selected?.flavorId}
                            aria-label={yieldRowLabel(row)}
                            onClick={() => setPickedFlavor(row.flavorId)}
                          >
                            <span className="name">{row.name}</span>
                            <span className="yield-track" aria-hidden="true">
                              <i
                                className="band"
                                style={{ left: `${band.left}%`, width: `${band.width}%` }}
                              />
                              <i className="zero" />
                              {bar && (
                                <i
                                  className={`bar ${difference! > 0 ? 'up' : 'down'} ${yieldTone(row.period)}${bar.clipped ? ' clipped' : ''}`}
                                  style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
                                />
                              )}
                            </span>
                            <span className="value">
                              {yieldDifferenceText(difference)}
                              {row.period.outside && <Badge tone="orange">Fuera de lo normal</Badge>}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="merma-report-legend">
                      <span>
                        <i aria-hidden="true" />
                        De más
                      </span>
                      <span>
                        <i aria-hidden="true" className="damage" />
                        De menos
                      </span>
                      <span>
                        <i aria-hidden="true" className="band" />
                        Tolerancia: ± {yieldNumber(tolerance)} bolsas
                      </span>
                    </p>
                  </div>
                  {selected && (
                    <aside className="yield-detail" aria-live="polite">
                      <div className="merma-report-block">
                        <h4>{selected.name}</h4>
                        <p className="merma-report-note">
                          Histórico ·{' '}
                          {selected.perBag === null
                            ? 'Pocas bolsas medidas'
                            : `${yieldNumber(selected.perBag)} vasos de 16 oz por bolsa`}
                        </p>
                        <p className="yield-result">
                          <strong>{yieldChoiceTitle(choice)}</strong>
                          <span>{yieldDifferenceText(selected.period.difference)}</span>
                          {status && <Badge tone={status.tone}>{status.text}</Badge>}
                        </p>
                        <dl className="yield-facts">
                          {yieldFacts(selected.period).map(([label, value]) => (
                            <div key={label}>
                              <dt>{label}</dt>
                              <dd>{value}</dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                      {selectedWeeks && selectedWeeks.length > 0 && (
                        <div className="merma-report-block">
                          <h5>Semana por semana</h5>
                          <ul className="yield-weeks">
                            {selectedWeeks.map((week) => (
                              <li
                                key={week.start}
                                aria-current={
                                  choice.kind === 'week' && week.start === choice.start ? 'true' : undefined
                                }
                              >
                                <span>{weekRangeLabel(week.start)}</span>
                                <span>
                                  {yieldDifferenceText(week.difference)}
                                  {week.outside && <Badge tone="orange">Fuera de lo normal</Badge>}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </aside>
                  )}
                </div>
              </section>
            )}
          </>
        )}
        {(rows.length > 0 || candy.length > 0) && (
          <div className="yield-lists">
            {rows.length > 0 && (
              <section className="merma-report-block">
                <h3>El histórico por sabor</h3>
                <div className="table-wrap">
                  <table className="yield-history">
                    <thead>
                      <tr>
                        <th scope="col">Sabor</th>
                        <th scope="col" className="v">
                          Vasos de 16 oz por bolsa
                        </th>
                        <th scope="col" className="v bags">
                          Bolsas medidas
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map((row) => (
                        <tr key={row.flavorId}>
                          <th scope="row">{row.name}</th>
                          <td className="v">{perBagCell(row.perBag)}</td>
                          <td className="v bags">{yieldNumber(row.bags)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th scope="row">{total.name}</th>
                        <td className="v">{perBagCell(total.perBag)}</td>
                        <td className="v bags">{yieldNumber(total.bags)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <p className="merma-report-legend yield-app-legend">
                  <span>
                    <i aria-hidden="true" className="app" />
                    Lo que descuenta la app: {appCupsText(app)}
                  </span>
                </p>
              </section>
            )}
            {candy.length > 0 && (
              <section className="merma-report-block">
                <h3>Dulces por paquete</h3>
                <div className="table-wrap">
                  <table className="merma-report-table yield-candy">
                    <thead>
                      <tr>
                        <th scope="col">Dulce</th>
                        <th scope="col" className="v">
                          Contenido
                        </th>
                        <th scope="col" className="v">
                          Consumo en recetas
                        </th>
                        <th scope="col" className="v">
                          Pérdida explicada
                        </th>
                        <th scope="col" className="v">
                          Diferencia
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {candy.map((row) => (
                        <tr key={row.presentationId}>
                          <td>
                            <strong>{row.name}</strong>
                            <small>
                              {row.packages} {row.packages === 1 ? 'paquete medido' : 'paquetes medidos'}
                            </small>
                          </td>
                          <td className="v">{candyAmount(row.contents, row.presentationId)}</td>
                          <td className="v">{candyAmount(row.sold, row.presentationId)}</td>
                          <td className="v">{candyAmount(row.explained, row.presentationId)}</td>
                          <td className="v">
                            {candyAmount(row.difference, row.presentationId)}
                            {row.share !== null && <small>{candyNumber(row.share * 100)} %</small>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="merma-report-note">Promedio por paquete medido.</p>
                <details className="yield-candy-detail">
                  <summary>Paquete por paquete</summary>
                  {candy.map((row) => (
                    <div key={row.presentationId} className="merma-report-block">
                      <h4>{row.name}</h4>
                      <div className="table-wrap">
                        <table className="merma-report-table yield-candy">
                          <thead>
                            <tr>
                              <th scope="col">Fechas</th>
                              <th scope="col" className="v">
                                Contenido
                              </th>
                              <th scope="col" className="v">
                                Consumo en recetas
                              </th>
                              <th scope="col" className="v">
                                Pérdida explicada
                              </th>
                              <th scope="col" className="v">
                                Diferencia
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {row.intervals.map((interval) => (
                              <tr key={interval.to}>
                                <td>
                                  <strong>
                                    {dayRangeLabel(businessDay(interval.from), businessDay(interval.to))}
                                  </strong>
                                  {interval.portions !== null && (
                                    <small>
                                      {interval.portions} {interval.portions === 1 ? 'porción' : 'porciones'}
                                    </small>
                                  )}
                                </td>
                                <td className="v">{candyAmount(interval.contents, row.presentationId)}</td>
                                <td className="v">{candyAmount(interval.sold, row.presentationId)}</td>
                                <td className="v">{candyAmount(interval.explained, row.presentationId)}</td>
                                <td className="v">{candyAmount(interval.difference, row.presentationId)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </details>
              </section>
            )}
          </div>
        )}
        {rows.length > 0 && (
          <p className="merma-report-note">
            La tolerancia es provisional: baja cuando el tanque tenga sus líneas nuevas.
          </p>
        )}
      </div>
    </Panel>
  );
}
