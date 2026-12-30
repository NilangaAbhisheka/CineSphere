'use client';

import { TasteEvolution } from './taste-evolution';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { TasteDimension, TasteProfile, TasteSignal } from '@cinesphere/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';

const dimensions: Record<TasteDimension, string> = {
  genres: 'Genres',
  themes: 'Themes',
  storytellingStyles: 'Storytelling styles',
  tones: 'Tone',
  characterTypes: 'Character types',
  narrativePreferences: 'Narrative patterns',
};
const pct = (value: number): string => Math.round(value * 100) + '%';

function Signals({ signals, positive }: { signals: TasteSignal[]; positive: boolean }) {
  const row = ({ label, titles, weight }: TasteSignal) => (
    <li key={label} className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="break-words text-sm font-medium text-slate-100">{label}</span>
        <span className="shrink-0 text-xs tabular-nums text-slate-400">
          {titles} {titles === 1 ? 'title' : 'titles'} · {pct(weight)}
        </span>
      </div>
      <div aria-hidden="true" className="h-1.5 rounded-full bg-slate-800">
        <div
          style={{ width: weight * 100 + '%' }}
          className={'h-full rounded-full ' + (positive ? 'bg-sky-400' : 'bg-amber-400')}
        />
      </div>
    </li>
  );
  return (
    <div>
      <h3
        className={
          'mb-3 text-xs font-semibold uppercase tracking-wider ' +
          (positive ? 'text-sky-300' : 'text-amber-300')
        }
      >
        {positive ? 'Positive signals' : 'Negative signals'}
      </h3>
      {signals.length ? (
        <ul className="space-y-4">{signals.slice(0, 4).map(row)}</ul>
      ) : (
        <p className="text-sm text-slate-400">No matching evidence yet.</p>
      )}
      {signals.length > 4 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-slate-300">
            Show {signals.length - 4} more
          </summary>
          <ul className="mt-3 space-y-4">{signals.slice(4).map(row)}</ul>
        </details>
      )}
    </div>
  );
}

function Profile({ profile: p }: { profile: TasteProfile }) {
  const count = p.positiveTitles + p.negativeTitles;
  return (
    <>
      <section
        aria-label="Evidence"
        className="my-6 rounded-2xl border border-slate-700 bg-gradient-to-br from-sky-950 to-slate-900 p-5 sm:p-7"
      >
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
          {(
            [
              ['Positive titles', p.positiveTitles],
              ['Negative titles', p.negativeTitles],
              ['Neutral titles', p.neutralTitles],
              ['Confidence', pct(p.confidenceScore)],
            ] as const
          ).map(([name, value]) => (
            <div key={name}>
              <p className="text-sm text-slate-300">{name}</p>
              <p className="mt-1 text-3xl font-bold tabular-nums">{value}</p>
            </div>
          ))}
        </div>
        <p className="mt-5 text-sm leading-relaxed text-slate-300">
          {count === 0
            ? 'Rate a few titles or leave feedback on recommendations to start your profile.'
            : !p.classifiedTitles
              ? 'Your titles have no matching genres or keywords yet.'
              : `Matched genres or keywords on ${p.classifiedTitles} of ${count} titles with a clear preference. Confidence reflects the amount of evidence, not prediction accuracy.`}
        </p>
      </section>
      {p.classifiedTitles > 0 && (
        <>
          <p className="mb-5 text-sm leading-relaxed text-slate-400">
            Each bar shows a share of the positive or negative rating weight. A title can support
            several labels. One title is an early signal.
          </p>
          <div className="grid items-start gap-5 lg:grid-cols-2">
            {(Object.keys(dimensions) as TasteDimension[]).map((key) => {
              const { positive, negative } = p.dimensions[key];
              return (
                <section
                  key={key}
                  className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5"
                >
                  <h2 className="mb-5 text-lg font-semibold">{dimensions[key]}</h2>
                  {!positive.length && !negative.length ? (
                    <p className="text-sm text-slate-400">No matching evidence yet.</p>
                  ) : (
                    <div className="grid gap-6 sm:grid-cols-2">
                      <Signals signals={positive} positive />
                      <Signals signals={negative} positive={false} />
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}

export default function TastePage() {
  const [profile, setProfile] = useState<TasteProfile | null>(null);
  const [state, setState] = useState<'loading' | 'hosted' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    apiClient
      .getTasteProfile(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setProfile(data);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setState(error instanceof ApiClientError && error.status === 403 ? 'hosted' : 'failed');
      });
    return () => controller.abort();
  }, [attempt]);
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
      <Link href="/recommendations" className="text-sm font-semibold text-sky-300 hover:underline">
        ← For You
      </Link>
      <h1 className="mb-2 mt-5 text-3xl font-bold tracking-tight">Taste Profile</h1>
      <p className="mb-5 text-sm text-slate-400">
        Based on your ratings and latest feedback for verified TMDB movies and series. Your ratings
        take priority.
      </p>
      {profile ? (
        <>
          <TasteEvolution dimensions={dimensions} />
          <Profile profile={profile} />
        </>
      ) : state === 'loading' ? (
        <p role="status">Loading your profile…</p>
      ) : state === 'hosted' ? (
        <p role="alert">Taste Profile is only available in local mode.</p>
      ) : (
        <div role="alert">
          Could not load your taste profile.{' '}
          <button
            className="text-sky-300 underline"
            onClick={() => {
              setState('loading');
              setAttempt((n) => n + 1);
            }}
          >
            Retry
          </button>
        </div>
      )}
    </main>
  );
}
