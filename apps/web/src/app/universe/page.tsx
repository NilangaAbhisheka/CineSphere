'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import type { UniverseItem, UniverseNeighbours } from '@cinesphere/shared';
import { apiClient } from '../../lib/api-client';
import { getTmdbImageUrl } from '../../lib/tmdb-image';
import { loadLayout, type Layout } from './map';
import type { MapControls } from './renderer';

const control =
  'rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 hover:border-sky-500 focus-visible:outline-sky-400 min-w-0';
const kind = (p: UniverseItem): string => (p.mediaType === 'movie' ? 'Movie' : 'TV show');

function Preview({ item }: { item: UniverseItem }) {
  const url = getTmdbImageUrl(item.posterPath, 'w154');
  return (
    <div className="flex items-center gap-3">
      {url && <Image alt="" width={52} height={78} unoptimized src={url} className="rounded-md" />}
      <div className="min-w-0">
        <strong className="block break-words text-white">{item.title}</strong>
        <div className="mt-1 text-xs text-slate-300">
          {[kind(item), ...item.genres.slice(0, 3)].join(' · ')}
        </div>
        {item.libraryStatus && (
          <div className="mt-1 text-xs capitalize text-cyan-300">
            {item.libraryStatus.toLowerCase().replaceAll('_', ' ')}
          </div>
        )}
      </div>
    </div>
  );
}

function Details({
  item,
  layout,
  select,
  close,
}: {
  item: UniverseItem;
  layout: Layout;
  select: (p: UniverseItem) => void;
  close: () => void;
}) {
  const [data, setData] = useState<UniverseNeighbours>();
  const [failed, setFailed] = useState(false);
  const cluster = layout.legend.clusters.find((c) => c.number === item.cluster);
  useEffect(() => {
    const request = new AbortController();
    apiClient
      .universeNeighbours(item.id, layout.legend.version, request.signal)
      .then((result) => {
        if (result.version !== layout.legend.version || result.source.id !== item.id)
          throw new Error('Stale selection');
        if (!request.signal.aborted) setData(result);
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [item.id, layout.legend.version]);
  return (
    <>
      <button className="mb-4 text-sm text-sky-300" onClick={close}>
        ← Back to results
      </button>
      <Preview item={item} />
      <p className="mt-4 text-sm font-semibold" style={{ color: cluster?.colour }}>
        {cluster?.label ?? 'Unassigned'}
      </p>
      {cluster && <p className="mt-1 text-xs leading-5 text-slate-400">{cluster.description}</p>}
      <h2 className="mt-5 border-t border-slate-800 pt-4 font-semibold">Semantic neighbours</h2>
      <p className="my-2 text-xs text-slate-400">Ranked by cosine similarity across the map</p>
      {failed ? (
        <p role="alert">Could not load neighbours. Reopen this title to retry.</p>
      ) : !data ? (
        <p role="status">Loading neighbours…</p>
      ) : !data.neighbours.length ? (
        <p>No mapped neighbours available.</p>
      ) : (
        data.neighbours.map((n) => (
          <button
            key={n.id}
            onClick={() => select(n)}
            className="flex w-full items-center gap-3 rounded-lg p-2 text-left text-sm hover:bg-slate-800"
          >
            <span className="text-slate-400">{n.rank}</span>
            <span className="flex-1">
              {n.title}
              <small className="block text-slate-400">{kind(n)}</small>
            </span>
            <span className="font-mono text-xs text-sky-300">{n.cosineSimilarity.toFixed(3)}</span>
          </button>
        ))
      )}
    </>
  );
}

function Explorer({ layout }: { layout: Layout }) {
  const { legend, items } = layout;
  const host = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapControls>();
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<UniverseItem>();
  const [hover, setHover] = useState<UniverseItem>();
  const [overlay, setOverlay] = useState(true);
  const [q, setQ] = useState('');
  const [genre, setGenre] = useState('');
  const [type, setType] = useState('');
  const [cluster, setCluster] = useState('');
  const [limit, setLimit] = useState(40);
  const genres = useMemo(() => Array.from(new Set(items.flatMap((p) => p.genres))).sort(), [items]);
  const labels = useMemo(() => new Map(legend.clusters.map((c) => [c.number, c])), [legend]);
  const visible = useMemo(
    () =>
      items.filter(
        (p) =>
          (!genre || p.genres.includes(genre)) &&
          (!type || type === p.mediaType) &&
          (!cluster || String(p.cluster ?? 0) === cluster),
      ),
    [items, genre, type, cluster],
  );
  const results = useMemo(
    () =>
      visible
        .filter((p) => p.title.toLowerCase().includes(q.trim().toLowerCase()))
        .sort((a, b) => a.title.localeCompare(b.title)),
    [visible, q],
  );
  useEffect(() => {
    let cancelled = false,
      controls: MapControls | undefined;
    const node = host.current!;
    import('./renderer')
      .then(async ({ mountMap }) => {
        if (cancelled) return;
        controls = await mountMap(node, layout, setSelected, setHover);
        if (cancelled) controls.dispose();
        else setMap(controls);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      controls?.dispose();
    };
  }, [layout]);
  useEffect(() => {
    map?.update({
      visible,
      selected,
      overlay,
      matches: q.trim() ? new Set(results.map((p) => p.id)) : null,
    });
  }, [visible, selected, overlay, q, results, map]);
  function clear(): void {
    setQ('');
    setGenre('');
    setCluster('');
    setType('');
    setSelected(undefined);
    setLimit(40);
  }
  function follow(p: UniverseItem): void {
    const next = items.find((i) => i.id === p.id);
    if (next) {
      clear();
      setSelected(next);
    }
  }
  return (
    <>
      <div
        className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-[2fr_1fr_1fr_1.5fr_auto]"
        onChange={() => {
          setSelected(undefined);
          setLimit(40);
        }}
      >
        <input
          className={control}
          type="search"
          aria-label="Search titles"
          placeholder="Highlight a title…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          className={control}
          aria-label="Media type"
          value={type}
          onChange={(e) => setType(e.target.value)}
        >
          <option value="">Movies & TV</option>
          <option value="movie">Movies</option>
          <option value="tv">TV shows</option>
        </select>
        <select
          className={control}
          aria-label="Genre"
          value={genre}
          onChange={(e) => setGenre(e.target.value)}
        >
          <option value="">All genres</option>
          {genres.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <select
          className={control}
          aria-label="Cluster"
          value={cluster}
          onChange={(e) => setCluster(e.target.value)}
        >
          <option value="">All clusters</option>
          <option value="0">Unassigned</option>
          {legend.clusters.map((c) => (
            <option key={c.number} value={c.number}>
              {c.label}
            </option>
          ))}
        </select>
        <button
          className={control}
          onClick={() => {
            clear();
            map?.reset();
          }}
        >
          Reset
        </button>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section
          aria-label="Interactive map"
          className="relative h-[55vh] min-h-[360px] overflow-hidden rounded-2xl border border-slate-800 bg-[radial-gradient(ellipse_at_center,#122342,#030712)] lg:h-[68vh]"
        >
          <div ref={host} className="absolute inset-0" />
          {!map && (
            <p role="status" className="absolute inset-x-6 top-1/2 text-center text-sm">
              {failed ? 'Graphics unavailable. Browse the title list instead.' : 'Drawing map…'}
            </p>
          )}
          <div className="absolute left-3 top-3 flex gap-1">
            <button className={control} aria-label="Zoom in" onClick={() => map?.zoomBy(1.5)}>
              +
            </button>
            <button className={control} aria-label="Zoom out" onClick={() => map?.zoomBy(1 / 1.5)}>
              −
            </button>
            <button className={control} onClick={() => map?.reset()}>
              Fit map
            </button>
          </div>
          {items.some((p) => 'libraryStatus' in p) && (
            <label className="absolute bottom-3 left-3 flex items-center gap-2 rounded-lg bg-slate-950/90 px-3 py-2 text-xs">
              <input
                type="checkbox"
                checked={overlay}
                onChange={(e) => setOverlay(e.target.checked)}
              />
              <span className="h-3 w-3 rounded-full border border-cyan-300" />
              My library
            </label>
          )}
          {hover && (
            <div className="pointer-events-none absolute right-3 top-16 max-w-[75%] rounded-xl border border-slate-700 bg-slate-950/95 p-3 shadow-xl">
              <Preview item={hover} />
              <div className="mt-2 text-xs text-sky-200">
                {labels.get(hover.cluster ?? 0)?.label ?? 'Unassigned'}
              </div>
            </div>
          )}
        </section>
        <aside
          key={selected?.id ?? 'list'}
          className="h-[52vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900/50 p-4 lg:h-[68vh]"
        >
          {selected ? (
            <Details
              item={selected}
              layout={layout}
              select={follow}
              close={() => setSelected(undefined)}
            />
          ) : (
            <>
              <h2 className="mb-3 font-semibold" aria-live="polite">
                {results.length.toLocaleString()} {q ? 'matches' : 'titles'}
              </h2>
              {!results.length && (
                <p className="text-sm text-slate-400">
                  No matches. Try another title or reset filters.
                </p>
              )}
              {results.slice(0, limit).map((p) => {
                const group = labels.get(p.cluster ?? 0);
                return (
                  <button
                    key={p.id}
                    onClick={() => setSelected(p)}
                    className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-slate-800"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: group?.colour ?? legend.noise.colour }}
                    />
                    <span className="min-w-0 text-sm">
                      {p.title}
                      <small className="block truncate text-slate-400">
                        {kind(p)} · {group?.label ?? 'Unassigned'}
                      </small>
                    </span>
                  </button>
                );
              })}
              {limit < results.length && (
                <button className={control} onClick={() => setLimit(limit + 40)}>
                  Show more
                </button>
              )}
            </>
          )}
        </aside>
      </div>
      <p className="mt-3 text-xs leading-5 text-slate-400">
        Drag to pan · Scroll to zoom · Select a point or title to explore. Colours show clusters,
        grey points are unassigned. Map distance approximates similarity.
      </p>
    </>
  );
}

export default function UniversePage() {
  const [layout, setLayout] = useState<Layout>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    loadLayout(request.signal)
      .then((result) => {
        if (!request.signal.aborted) setLayout(result);
      })
      .catch(() => {
        if (!request.signal.aborted) setError(true);
      });
    return () => request.abort();
  }, [attempt]);
  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-7 sm:px-6 lg:px-8">
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-3xl font-bold tracking-tight">
          Movie <span className="text-sky-400">Universe</span>
        </h1>
        {layout && (
          <p className="text-sm text-slate-400">
            {layout.items.length.toLocaleString()} titles · {layout.legend.clusters.length} clusters
          </p>
        )}
      </div>
      {error ? (
        <div role="alert">
          Could not load a complete map.{' '}
          <button
            className={control}
            onClick={() => {
              setError(false);
              setAttempt(attempt + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : !layout ? (
        <p role="status">Loading Movie Universe…</p>
      ) : layout.items.length ? (
        <Explorer layout={layout} />
      ) : (
        <p>No titles available on this map yet.</p>
      )}
    </main>
  );
}
