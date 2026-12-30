'use client';

import { useEffect, useState } from 'react';
import { GenerationControls, FeedbackControls } from './controls';
import Image from 'next/image';
import Link from 'next/link';
import type { CurrentRecommendations, StoredRecommendation } from '@cinesphere/shared';
import { apiClient, ApiClientError } from '../../lib/api-client';
import { getTmdbImageUrl } from '../../lib/tmdb-image';

const points = (value: number): string => (100 * value).toFixed(1);

function RecommendationCard({
  item,
  setBusy,
}: {
  item: StoredRecommendation;
  setBusy: (busy: boolean) => void;
}) {
  const poster = getTmdbImageUrl(item.posterPath, 'w185');
  return (
    <li className="min-w-0">
      <article className="h-full rounded-2xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
        <div className="flex gap-4">
          <div className="relative aspect-[2/3] w-20 self-start shrink-0 overflow-hidden rounded-lg bg-slate-800 sm:w-24">
            {poster ? (
              <Image src={poster} alt="" fill unoptimized className="object-cover" />
            ) : (
              <div
                aria-hidden="true"
                className="flex h-full items-end bg-gradient-to-br from-sky-900 to-indigo-950 p-2 text-4xl font-black text-sky-200/50"
              >
                {item.title.slice(0, 1)}
              </div>
            )}
            <span className="absolute left-1.5 top-1.5 rounded-md bg-slate-950/90 px-2 py-1 text-xs font-bold text-white">
              #{item.rank}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
              <span className="font-semibold uppercase tracking-widest text-slate-400">
                {item.mediaType === 'movie' ? 'Movie' : 'TV series'}
              </span>
              <span className="font-medium tabular-nums text-sky-300">
                {points(item.score.totalScore)} / 100
              </span>
            </div>
            <h2 className="mt-2 break-words text-lg font-bold leading-tight text-slate-50">
              {item.title}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">
              {item.explanation?.summary ?? item.reason}
            </p>
          </div>
        </div>
        {item.explanation && (
          <details className="mt-4 border-t border-slate-800 pt-3">
            <summary className="cursor-pointer text-sm font-semibold text-sky-300 hover:text-sky-200">
              Score breakdown
            </summary>
            <dl className="mt-4 space-y-3">
              {item.explanation.factors.map(({ label, contribution }) => (
                <div key={label} className="relative flex justify-between gap-3 pb-2.5 text-sm">
                  <dt className="text-slate-300">{label}</dt>
                  <dd className="shrink-0 tabular-nums text-sky-200">
                    {points(contribution)} pts
                    <div
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-1 rounded-full bg-slate-800"
                    >
                      <div
                        className="h-full rounded-full bg-sky-400"
                        style={{ width: points(contribution) + '%' }}
                      />
                    </div>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 text-xs text-slate-400">
              Weighted points out of 100, rounded individually.
            </p>
          </details>
        )}
        <FeedbackControls item={item} setBusy={setBusy} />
      </article>
    </li>
  );
}

export default function RecommendationsPage() {
  const [batch, setBatch] = useState<CurrentRecommendations | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    apiClient
      .getRecommendations(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setBatch(data);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted)
          setError(
            err instanceof ApiClientError && err.status === 403
              ? 'Personal recommendations are available in local mode only.'
              : 'Could not load saved recommendations.',
          );
      });
    return () => controller.abort();
  }, [attempt]);
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-bold tracking-tight text-slate-50">For You</h1>
        <Link
          href="/recommendations/history"
          className="text-sm font-semibold text-sky-300 hover:underline"
        >
          History →
        </Link>
        <Link
          href="/profile/taste"
          className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-2 text-sm font-semibold text-sky-200 hover:bg-sky-500/20"
        >
          Taste Profile →
        </Link>
      </div>
      <fieldset disabled={busy} className="min-w-0">
        {batch && <GenerationControls onGenerated={setBatch} setBusy={setBusy} />}
        {error ? (
          <div role="alert" className="mt-6 text-slate-300">
            {error}{' '}
            <button
              type="button"
              className="ml-2 text-sky-300 underline"
              onClick={() => {
                setError(null);
                setAttempt((n) => n + 1);
              }}
            >
              Retry
            </button>
          </div>
        ) : !batch ? (
          <p role="status" className="mt-6 text-slate-300">
            Loading recommendations…
          </p>
        ) : batch.status !== 'READY' || !batch.items.length ? (
          <p className="mt-6 text-slate-300">
            {batch.status === 'NOT_GENERATED'
              ? 'No saved recommendations yet.'
              : batch.status === 'NO_POSITIVE_PROFILE'
                ? 'Rate a few favourites to help CineSphere learn what you like.'
                : 'No eligible titles matched this list.'}
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm text-slate-400">
              Saved{' '}
              {new Date(batch.generatedAt).toLocaleDateString('en-GB', {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })}{' '}
              ·{' '}
              {
                { safe: 'Familiar', balanced: 'Balanced', experimental: 'Experimental' }[
                  batch.diversityMode
                ]
              }
              {batch.category ? ' · ' + batch.category.replaceAll('_', ' ') : ''}
            </p>
            <p className="mt-3 mb-6 text-sm text-slate-300">
              Scores reflect the preferences used when this list was saved. Diversity can move a
              lower-scoring title higher in the list.
            </p>
            <ol className="grid items-start gap-4 lg:grid-cols-2">
              {batch.items.map((item) => (
                <RecommendationCard key={item.id} item={item} setBusy={setBusy} />
              ))}
            </ol>
          </>
        )}
      </fieldset>
    </main>
  );
}
