'use client';

import { useState, useTransition } from 'react';
import { saveIngredients, type IngredientInput } from '@/app/(dashboard)/dashboard/_actions/products';
import { importIngredients, parsePercent } from '@/lib/pif/csv';
import type { IngredientRow } from '@/lib/pif/records';

type Row = IngredientInput & { key: string; concentration_text: string };

let seq = 0;
const key = () => `k${++seq}`;

type Loose = {
  id?: string;
  inci_name?: string | null;
  trade_name?: string | null;
  cas_no?: string | null;
  concentration_value?: number | string | null;
  concentration_original?: string | null;
  function?: string | null;
  supplier_name?: string | null;
};

function toRow(i: Loose): Row {
  const original = i.concentration_original ?? (i.concentration_value != null ? String(i.concentration_value) : '');
  return {
    key: key(),
    id: i.id,
    inci_name: i.inci_name ?? null,
    trade_name: i.trade_name ?? null,
    cas_no: i.cas_no ?? null,
    concentration_value: i.concentration_value == null ? null : Number(i.concentration_value),
    concentration_unit: '%',
    concentration_original: i.concentration_original ?? null,
    function: i.function ?? null,
    supplier_name: i.supplier_name ?? null,
    concentration_text: original,
  };
}

const cell = 'w-full rounded border border-line bg-white px-2 py-1 text-sm disabled:bg-ivory';

export function IngredientEditor({
  formulationId,
  revision: initialRevision,
  initial,
  editable,
}: {
  formulationId: string;
  revision: number;
  initial: IngredientRow[];
  editable: boolean;
}) {
  const [rows, setRows] = useState<Row[]>(() => initial.map(toRow));
  const [revision, setRevision] = useState(initialRevision);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error' | 'conflict'; text: string } | null>(null);
  const [pending, start] = useTransition();

  const update = (k: string, patch: Partial<Row>) => {
    setRows((rs) => rs.map((r) => (r.key === k ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  const move = (i: number, d: number) => {
    setRows((rs) => {
      const j = i + d;
      if (j < 0 || j >= rs.length) return rs;
      const copy = [...rs];
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    });
    setDirty(true);
  };

  const total = rows.reduce((s, r) => s + (r.concentration_value ?? 0), 0);

  function save() {
    start(async () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the client-only key is dropped
      const items = rows.map(({ key: _k, concentration_text, ...r }) => ({
        ...r,
        concentration_original: concentration_text.trim() || null,
        concentration_value: parsePercent(concentration_text),
      }));
      const res = await saveIngredients({ formulationId, revision, items });
      if (res.ok) {
        setRevision(res.revision);
        setDirty(false);
        setStatus({ kind: 'ok', text: 'Ingredients saved.' });
      } else setStatus({ kind: res.conflict ? 'conflict' : 'error', text: res.error });
    });
  }

  async function onImport(file: File | undefined) {
    if (!file) return;
    if (file.size > 1_000_000) return setStatus({ kind: 'error', text: 'The CSV file is too large (1 MB maximum).' });
    const { rows: imported, error } = importIngredients(await file.text());
    if (error) return setStatus({ kind: 'error', text: error });
    setRows((rs) => [...rs, ...imported.map(toRow)]);
    setDirty(true);
    setStatus({ kind: 'ok', text: `${imported.length} row(s) added from the CSV. Check them, then save.` });
  }

  return (
    <section className="rounded-lg border border-line bg-white p-6" aria-label="Ingredients">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-medium">Ingredients</h2>
        <span className="text-xs text-muted" data-testid="concentration-total">
          Total of numeric concentrations: {total.toFixed(4).replace(/\.?0+$/, '')}%
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-left text-sm" data-testid="ingredients-table">
          <thead className="text-xs text-muted">
            <tr>
              <th className="w-8">#</th>
              <th>INCI name</th>
              <th>Trade name</th>
              <th>CAS no.</th>
              <th className="w-28">Concentration (%)</th>
              <th>Function</th>
              <th>Supplier</th>
              {editable && <th className="w-28" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key} className="align-top">
                <td className="py-1 text-muted">{i + 1}</td>
                {(['inci_name', 'trade_name', 'cas_no'] as const).map((f) => (
                  <td key={f} className="p-1">
                    <input
                      aria-label={`${f.replace('_', ' ')} ${i + 1}`}
                      className={cell}
                      value={r[f] ?? ''}
                      maxLength={300}
                      disabled={!editable}
                      onChange={(e) => update(r.key, { [f]: e.target.value || null })}
                    />
                  </td>
                ))}
                <td className="p-1">
                  <input
                    aria-label={`concentration ${i + 1}`}
                    className={cell}
                    value={r.concentration_text}
                    maxLength={100}
                    disabled={!editable}
                    onChange={(e) =>
                      update(r.key, {
                        concentration_text: e.target.value,
                        concentration_value: parsePercent(e.target.value),
                      })
                    }
                  />
                  {r.concentration_text && parsePercent(r.concentration_text) === null && (
                    <span className="text-xs text-amber-800">Kept as typed; not a number</span>
                  )}
                </td>
                {(['function', 'supplier_name'] as const).map((f) => (
                  <td key={f} className="p-1">
                    <input
                      aria-label={`${f.replace('_', ' ')} ${i + 1}`}
                      className={cell}
                      value={r[f] ?? ''}
                      maxLength={200}
                      disabled={!editable}
                      onChange={(e) => update(r.key, { [f]: e.target.value || null })}
                    />
                  </td>
                ))}
                {editable && (
                  <td className="flex gap-1 p-1">
                    <button
                      type="button"
                      className="px-1 text-muted"
                      aria-label={`Move row ${i + 1} up`}
                      onClick={() => move(i, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="px-1 text-muted"
                      aria-label={`Move row ${i + 1} down`}
                      onClick={() => move(i, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="px-1 text-red-800"
                      aria-label={`Remove row ${i + 1}`}
                      onClick={() => {
                        setRows((rs) => rs.filter((x) => x.key !== r.key));
                        setDirty(true);
                      }}
                    >
                      ✕
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="py-3 text-sm text-muted">No ingredients yet.</p>}
      </div>
      {editable && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="rounded-md border border-line-strong px-3 py-1.5 text-sm hover:bg-plum-50"
            onClick={() => {
              setRows((rs) => [...rs, toRow({})]);
              setDirty(true);
            }}
          >
            Add ingredient
          </button>
          <label className="cursor-pointer rounded-md border border-line-strong px-3 py-1.5 text-sm hover:bg-plum-50">
            Import CSV
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(e) => onImport(e.target.files?.[0])}
            />
          </label>
          <button
            type="button"
            disabled={pending || !dirty || status?.kind === 'conflict'}
            onClick={save}
            className="rounded-md bg-plum-700 px-4 py-1.5 text-sm text-white disabled:opacity-60"
          >
            {pending ? 'Saving…' : 'Save ingredients'}
          </button>
          {dirty && <span className="text-xs text-muted">Unsaved changes</span>}
        </div>
      )}
      {status && (
        <p
          role={status.kind === 'ok' ? 'status' : 'alert'}
          className={`mt-3 text-sm ${status.kind === 'ok' ? 'text-sage-800' : 'text-red-700'}`}
        >
          {status.text}
          {status.kind === 'conflict' && (
            <button type="button" className="ml-2 underline" onClick={() => window.location.reload()}>
              Reload
            </button>
          )}
        </p>
      )}
      <p className="mt-3 text-xs text-muted">
        CSV import: a header row with “INCI name” and optionally “Trade name”, “CAS no”, “Concentration”, “Function” and
        “Supplier”. Nothing is sent anywhere until you save.
      </p>
    </section>
  );
}
