'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import type { Portfolio, PortfolioTitle } from '@cinesphere/shared';
import { apiClient } from '../lib/api-client';

const pages = [
  ['/', 'Discover'],
  ['/recommendations', 'Similar picks'],
  ['/universe', 'Universe'],
  ['/library', 'Demo library'],
  ['/statistics', 'Statistics'],
];

function Card({ item, source }: { item: PortfolioTitle; source?: string }): JSX.Element {
  return (
    <article className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
      {source && <p className="text-sm text-sky-300">Because you liked {source}</p>}
      <div className="text-xs font-semibold uppercase tracking-widest text-slate-400">
        {item.mediaType === 'movie' ? 'Movie' : 'TV show'} · {item.year}
      </div>
      <h2 className="text-xl font-bold">{item.title}</h2>
      <p className="text-sm text-sky-300">{item.genres.join(' · ')}</p>
      <p className="text-sm leading-6 text-slate-300">{item.overview}</p>
    </article>
  );
}

function Collection({ data, path }: { data: Portfolio; path: string }): JSX.Element {
  const [query, setQuery] = useState('');
  const titles = new Map(data.titles.map((t) => [t.id, t]));
  const library = path === '/library';
  const picks = path === '/recommendations';
  if (path === '/statistics') {
    const movies = data.titles.filter((t) => t.mediaType === 'movie').length;
    return (
      <>
        <h1 className="text-3xl font-bold">Catalogue statistics</h1>
        <dl className="mt-8 grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Object.entries({
            Movies: movies,
            'TV shows': data.titles.length - movies,
            Genres: new Set(data.titles.flatMap((t) => t.genres)).size,
            'Demo favourites': data.favourites.length,
          }).map(([label, count]) => (
            <div key={label} className="rounded-xl bg-slate-900 p-6">
              <dt className="text-slate-300">{label}</dt>
              <dd className="mt-2 text-4xl font-bold text-sky-300">{count}</dd>
            </div>
          ))}
        </dl>
      </>
    );
  }
  const matches = data.titles.filter((t) =>
    [t.title, ...t.genres].some((s) => s.toLowerCase().includes(query.trim().toLowerCase())),
  );
  return (
    <>
      <h1 className="text-3xl font-bold">
        {library ? 'Demo library' : picks ? 'Similar picks' : 'Explore the catalogue'}
      </h1>
      {library || picks ? (
        <p className="mt-3 text-slate-300">
          {library
            ? 'Favourites chosen for a fictional viewer.'
            : 'Two precomputed matches per fictional favourite, based on semantic similarity.'}
        </p>
      ) : (
        <div className="mt-5 flex flex-wrap items-center gap-4">
          <input
            type="search"
            aria-label="Search demo titles or genres"
            placeholder="Search by title or genre"
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-4 py-3 sm:max-w-md"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <span role="status" className="text-sm text-slate-300">
            {matches.length} of {data.titles.length} titles
          </span>
        </div>
      )}
      <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {picks
          ? data.picks.map(({ id, sourceId }) => (
              <Card key={id} item={titles.get(id)!} source={titles.get(sourceId)!.title} />
            ))
          : (library ? data.favourites.map((id) => titles.get(id)!) : matches).map((item) => (
              <Card key={item.id} item={item} />
            ))}
      </div>
    </>
  );
}

export function PortfolioShell({ children }: { children: ReactNode }): JSX.Element {
  const path = usePathname();
  const [data, setData] = useState<Portfolio>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    apiClient
      .portfolio(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  const available = path === '/discover' || pages.some(([url]) => url === path);
  return (
    <>
      <header className="border-b border-slate-800 bg-slate-950">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-5 px-5 py-4">
          <Link href="/" className="text-xl font-bold">
            Cine<span className="text-sky-400">Sphere</span>
          </Link>
          <span className="rounded-full bg-sky-950 px-3 py-1 text-xs text-sky-200">
            Read-only demo
          </span>
          <nav className="flex flex-wrap gap-4 text-sm md:ml-auto">
            {pages.map(([url, label]) => (
              <Link
                key={url}
                href={url}
                aria-current={path === url ? 'page' : undefined}
                className="text-slate-300 hover:text-white aria-[current]:text-sky-300"
              >
                {label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      {data && path === '/universe' ? (
        children
      ) : (
        <main className="mx-auto w-full max-w-7xl flex-1 px-5 py-10">
          {!available ? (
            <p>This page is unavailable in the public demo.</p>
          ) : failed ? (
            <p role="alert">Demo catalogue unavailable.</p>
          ) : data ? (
            <Collection key={path} path={path} data={data} />
          ) : (
            <p role="status">Loading demo catalogue…</p>
          )}
        </main>
      )}
      <footer className="border-t border-slate-800 p-6 text-center text-xs text-slate-400">
        This product uses the TMDB API but is not endorsed or certified by TMDB.
      </footer>
    </>
  );
}
