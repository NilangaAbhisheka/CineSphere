'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { RecommendationHistoryBatch } from '@cinesphere/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';

const date = (iso: string): string => new Date(iso).toLocaleString();

export default function HistoryPage() {
  const [rows, setRows] = useState<RecommendationHistoryBatch[]>();
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    apiClient
      .getRecommendationHistory(c.signal)
      .then((data) => {
        if (!c.signal.aborted) setRows(data);
      })
      .catch((e: unknown) => {
        if (!c.signal.aborted)
          setError(
            e instanceof ApiClientError && e.status === 403
              ? 'History is only available in local mode.'
              : 'Could not load recommendation history.',
          );
      });
    return () => c.abort();
  }, [attempt]);
  return (
    <main className="mx-auto max-w-4xl space-y-5 px-4 py-8">
      <Link className="text-sm text-sky-300" href="/recommendations">
        ← For You
      </Link>
      <h1 className="text-3xl font-bold">Recommendation History</h1>
      <p className="text-sm text-slate-400">
        Saved rankings, newest first. Library outcomes reflect current records and may predate a
        list. Removed entries leave no library evidence here.
      </p>
      {error ? (
        <div role="alert">
          {error}{' '}
          <button
            className="text-sky-300 underline"
            onClick={() => {
              setError('');
              retry(attempt + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : !rows ? (
        <p role="status">Loading history…</p>
      ) : !rows.length ? (
        <p>No saved lists yet.</p>
      ) : (
        rows.map((batch, index) => (
          <details
            key={batch.id}
            open={index === 0}
            className="rounded-xl border border-slate-700 bg-slate-900"
          >
            <summary className="cursor-pointer p-4 font-semibold text-sky-200">
              <time dateTime={batch.generatedAt}>{date(batch.generatedAt)}</time> ·{' '}
              {batch.items.length} picks
              <span className="mt-1 block text-xs font-normal text-slate-400">
                {batch.algorithmVersion} · {batch.diversityMode} ·{' '}
                {batch.source.replaceAll('_', ' ')}
              </span>
            </summary>
            {batch.status === 'NO_POSITIVE_PROFILE' && (
              <p className="p-4">No positive profile at generation.</p>
            )}
            <ol>
              {batch.items.map((item) => (
                <li key={item.id} className="space-y-2 border-t border-slate-800 p-4">
                  <div className="flex flex-wrap justify-between gap-2">
                    <h2 className="font-semibold">
                      #{item.rank} {item.title} · {item.mediaType === 'tv' ? 'TV' : 'Movie'}
                    </h2>
                    <span className="text-sky-300">
                      {(100 * item.score.totalScore).toFixed(1)} / 100
                    </span>
                  </div>
                  <p className="text-sm">{item.reason}</p>
                  <div className="flex flex-wrap gap-2 text-xs [&_span]:rounded [&_span]:bg-slate-800 [&_span]:p-2">
                    <span>
                      {item.libraryAddedAt
                        ? 'Added ' + date(item.libraryAddedAt)
                        : 'Outside library'}
                    </span>
                    <span>{item.watched ? 'Watched' : 'No watch recorded'}</span>
                    <span>
                      {item.personalRating === null
                        ? 'Unrated'
                        : 'Rated ' + item.personalRating + '/10'}
                    </span>
                    <span>{item.feedbackType?.replaceAll('_', ' ') ?? 'No feedback'}</span>
                  </div>
                  <details className="text-sm text-slate-400">
                    <summary className="cursor-pointer text-sky-300">
                      Saved scores and display
                    </summary>
                    <p>
                      {item.firstShownAt
                        ? 'First display ' + date(item.firstShownAt)
                        : 'No display recorded'}
                    </p>
                    <p>
                      Similarity {item.score.semanticSimilarity.toFixed(3)} · Preference{' '}
                      {item.score.preferenceMatch.toFixed(3)} · Mood{' '}
                      {item.score.moodMatch.toFixed(3)} · Quality{' '}
                      {item.score.qualitySignal.toFixed(3)} · Novelty{' '}
                      {item.score.noveltyScore.toFixed(3)}
                    </p>
                  </details>
                </li>
              ))}
            </ol>
          </details>
        ))
      )}
    </main>
  );
}
