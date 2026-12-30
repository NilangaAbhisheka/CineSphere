import { useEffect, useState } from 'react';
import type { TasteDimension, TasteSnapshot } from '@cinesphere/shared';
import { apiClient } from '../../../lib/api-client';

type Labels = Record<TasteDimension, string>;

export function TasteEvolution({ dimensions }: { dimensions: Labels }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="mb-6 rounded-xl border border-slate-700 bg-slate-900 p-5">
      <button
        className="font-semibold text-sky-300"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Hide' : 'Show'} Taste Evolution
      </button>
      {open && <History dimensions={dimensions} />}
    </section>
  );
}

function History({ dimensions }: { dimensions: Labels }) {
  const [rows, setRows] = useState<TasteSnapshot[]>();
  const [failed, setFailed] = useState(false);
  const [start, setStart] = useState(1);
  const [end, setEnd] = useState(0);
  const [key, setKey] = useState<TasteDimension>('genres');
  const [side, setSide] = useState<'positive' | 'negative'>('positive');
  useEffect(() => {
    const controller = new AbortController();
    apiClient
      .getTasteEvolution(controller.signal)
      .then(setRows)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  if (failed) return <p role="alert">Could not load snapshots. Close and reopen to retry.</p>;
  if (!rows) return <p role="status">Loading snapshots…</p>;
  if (rows.length < 2)
    return (
      <p>
        Saved days: {rows.length}. Two daily snapshots are needed. Local snapshot capture is
        optional.
      </p>
    );
  const before = rows[start].profile,
    after = rows[end].profile;
  const list = (row: TasteSnapshot) =>
    new Map(row.profile.dimensions[key][side].map((s) => [s.label, s]));
  const a = list(rows[start]),
    b = list(rows[end]);
  const labels = [...new Set([...a.keys(), ...b.keys()])];
  const change = (label: string) => (b.get(label)?.weight ?? 0) - (a.get(label)?.weight ?? 0);
  labels.sort((x, y) => Math.abs(change(y)) - Math.abs(change(x)) || x.localeCompare(y, 'en'));
  const enough = [before, after].every(
    (p) => (side === 'positive' ? p.positiveTitles : p.negativeTitles) >= 5,
  );
  return (
    <div className="mt-4 space-y-4 text-sm">
      <div className="flex flex-wrap gap-3 [&_select]:rounded [&_select]:bg-slate-800 [&_select]:p-2">
        {(['From', 'To'] as const).map((which) => (
          <label key={which}>
            {which} (UTC){' '}
            <select
              value={which === 'From' ? start : end}
              onChange={(e) => (which === 'From' ? setStart : setEnd)(Number(e.target.value))}
            >
              {rows.map(({ profile }, i) => (
                <option
                  key={profile.generatedAt}
                  value={i}
                  disabled={which === 'From' ? i <= end : i >= start}
                >
                  {profile.generatedAt.slice(0, 10)}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label>
          Dimension{' '}
          <select value={key} onChange={(e) => setKey(e.target.value as TasteDimension)}>
            {Object.entries(dimensions).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Signal{' '}
          <select
            value={side}
            onChange={() => setSide(side === 'positive' ? 'negative' : 'positive')}
          >
            <option value="positive">Positive</option>
            <option value="negative">Negative</option>
          </select>
        </label>
      </div>
      <p>
        Library size {rows[start].libraryCount} → {rows[end].libraryCount}. Bars compare earlier and
        later weighted shares. Ratings, feedback and catalogue tags can all change these shares.
      </p>
      {!labels.length && <p>No matching evidence on either date.</p>}
      {labels.map((label) => {
        const left = a.get(label),
          right = b.get(label);
        const supported = enough && Math.min(left?.titles ?? 0, right?.titles ?? 0) >= 3;
        const delta = Math.round(change(label) * 1000) / 10;
        return (
          <div key={label}>
            <div className="flex flex-wrap justify-between gap-2">
              <strong>{label}</strong>
              <span>
                {supported ? (delta > 0 ? '+' : '') + delta + ' pp' : 'Insufficient evidence'}
              </span>
            </div>
            {[left, right].map((s, i) => (
              <div className="flex items-center gap-3" key={i}>
                <span className="w-12">{i ? 'Later' : 'Earlier'}</span>
                <div className="h-2 flex-1 rounded bg-slate-700">
                  <div
                    className={i ? 'h-full rounded bg-sky-400' : 'h-full rounded bg-slate-400'}
                    style={{ width: (s?.weight ?? 0) * 100 + '%' }}
                  />
                </div>
                <span>
                  {s ? (s.weight * 100).toFixed(1) + '% · ' + s.titles + ' titles' : 'No signal'}
                </span>
              </div>
            ))}
          </div>
        );
      })}
      <p className="text-slate-400">
        Percentage point changes require five titles on the selected side and three supporting the
        label on both dates. This is a guide, not a statistical test.
      </p>
    </div>
  );
}
