import { InventorySections, CandyOpeningDialog } from './InventorySections.tsx';
import { AuditLauncher } from './OperationalAudit.tsx';
import { OpeningHistory } from './OpeningVoids.tsx';
import { ReportLoss } from './ReportLoss.tsx';
import { OpenBagDialog } from './OpenBagDialog.tsx';
import { candies } from '../domain/v4-catalog.ts';
import { supplies } from '../domain/supplies.ts';
import { AddPackages } from './AddPackages.tsx';
import { useState } from 'react';
import { Candy, Droplets, PackageOpen, TriangleAlert } from 'lucide-react';
import { canWork } from '../domain/access.ts';
import { articles } from '../domain/engine.ts';
import { operatingShift } from '../domain/employee-view.ts';
import type { CommandType } from '../domain/types.ts';
import { useApp } from '../lib/store.tsx';
import { FieldsForm, Modal, type Field } from './components.tsx';

export function Inventory() {
  const app = useApp();
  const { state, actor } = app.data!;
  const admin = actor.role === 'admin';
  const active = operatingShift(state);
  const canRecord =
    !!active && (admin || active.cashierId === actor.id) && canWork(actor, state, 'inventory', active.id);
  const [form, setForm] = useState<{ title: string; type: CommandType; fields: Field[] } | null>(null);
  const articleOptions = articles(state)
    .filter((item) => !item.id.startsWith('supply:'))
    .map((item) => ({
      value: item.id,
      label: `${item.name} (${item.unit})`,
    }));
  const [addingPackages, setAddingPackages] = useState(false);
  const [candyOpen, setCandyOpen] = useState(false);
  const [query, setQuery] = useState('');
  const availableSupplies = supplies(state).filter(
    (item) =>
      item.initialized && !(state.settings[0].v4Enabled && candies(state).some((c) => c.id === item.id)),
  );
  const openSupply = () =>
    setForm({
      title: 'Abrir insumo',
      type: 'open_supply',
      fields: [
        {
          name: 'article',
          label: 'Unidad cerrada abierta',
          type: 'select',
          required: true,
          options: availableSupplies.map((item) => ({
            value: item.id,
            label: `${item.name} · ${item.unit}`,
          })),
        },
      ],
    });
  const [lossOpen, setLossOpen] = useState(false),
    [bagOpen, setBagOpen] = useState(false);
  const actions = [
    {
      key: 'liquid',
      label: 'Abrir bolsa de líquido',
      text: 'Registra la bolsa sellada que echaste al tanque.',
      Icon: Droplets,
      disabled: !canRecord,
      run: () => setBagOpen(true),
    },
    {
      key: 'cups',
      label: 'Abrir paquete de vasos',
      text: 'Pasa los vasos de un paquete a vasos sueltos.',
      Icon: PackageOpen,
      disabled: !canRecord,
      run: () => setAddingPackages(true),
    },
    {
      key: 'candy',
      label: 'Abrir paquete de dulces',
      text: 'Registra en una sola acción todos los paquetes que abriste.',
      Icon: Candy,
      disabled: !canRecord || !state.settings[0].v5?.activatedAt,
      run: () => setCandyOpen(true),
    },
    {
      key: 'loss',
      label: 'Reportar pérdida',
      text: 'Registra derrames, daños y otras pérdidas para revisión.',
      Icon: TriangleAlert,
      disabled: !admin && !canRecord,
      run: () => setLossOpen(true),
    },
  ];
  const proposeCorrection = () =>
    setForm({
      title: 'Proponer corrección de inventario',
      type: 'correct_inventory',
      fields: [
        { name: 'article', label: 'Artículo', type: 'select', required: true, options: articleOptions },
        {
          name: 'finalQuantity',
          label: 'Cantidad final en inventario',
          type: 'number',
          step: '0.000001',
          min: 0,
          max: 1_000_000,
          required: true,
          hint: 'Escribe el total que debe quedar. Por ejemplo, 15 deja el inventario en 15. Puedes escribir 0.',
        },
        {
          name: 'reasonType',
          label: 'Tipo de corrección',
          type: 'select',
          required: true,
          options: ['Error de carga', 'Error de registro', 'Daño no reportado', 'Merma', 'Otro'].map(
            (label) => ({ value: label, label }),
          ),
        },
        { name: 'notes', label: 'Motivo', type: 'textarea', required: true },
      ],
    });
  return (
    <div className="page-stack">
      <div className="page-toolbar">
        {addingPackages && <AddPackages onClose={() => setAddingPackages(false)} />}
        <div className="inventory-actions">
          {actions.map(({ key, label, text, Icon, disabled, run }) => (
            <div key={key}>
              <button
                className={`button inventory-action inventory-action--${key}`}
                disabled={disabled}
                onClick={run}
                aria-describedby={`inventory-action-${key}`}
              >
                <Icon size={18} aria-hidden="true" />
                {label}
              </button>
              <small id={`inventory-action-${key}`}>{text}</small>
            </div>
          ))}
          {admin && <AuditLauncher inventory />}
        </div>
      </div>
      {!admin && <OpeningHistory shiftOnly />}
      {admin && (
        <>
          <InventorySections key={actor.id + actor.branchId} onCorrect={proposeCorrection} />
        </>
      )}
      {candyOpen && <CandyOpeningDialog onClose={() => setCandyOpen(false)} />}

      {lossOpen && <ReportLoss onClose={() => setLossOpen(false)} />}
      {bagOpen && <OpenBagDialog onClose={() => setBagOpen(false)} />}
      {form && (
        <Modal
          title={form.title}
          onClose={() => {
            setForm(null);
            setQuery('');
          }}
        >
          {form.type === 'open_bag' && (
            <p>Abre una bolsa nueva solo cuando la anterior ya se echó completa.</p>
          )}
          {form.type === 'open_bag' && (
            <p className="modal-intro">
              Al abrir una bolsa, se da por terminada la anterior del mismo sabor.
            </p>
          )}
          {state.settings[0].v4Enabled && ['open_bag', 'open_supply'].includes(form.type) && (
            <input
              className="search"
              aria-label="Buscar artículo para abrir"
              placeholder="Buscar…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          <FieldsForm
            fields={form.fields.map((f) => ({
              ...f,
              options: f.options?.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase())),
            }))}
            submit={form.type === 'correct_inventory' ? 'Proponer corrección' : 'Registrar'}
            onCancel={() => {
              setForm(null);
              setQuery('');
            }}
            onSubmit={async (values) => {
              await app.run(form.type, {
                ...values,
                ...(form.type === 'open_bag' ? { schemaVersion: 6 } : {}),
              });
              if (form.type !== 'correct_inventory') app.toast('Movimiento registrado.');
              setForm(null);
              setQuery('');
            }}
          />
        </Modal>
      )}
    </div>
  );
}
