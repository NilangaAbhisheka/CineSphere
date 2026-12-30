import { useState, useEffect } from 'react';
import type {
  DiversityMode,
  DiscoveryCategory,
  RecommendationBatchDTO,
  StoredRecommendation,
  RecommendationFeedbackType,
} from '@cinesphere/shared';
import { apiClient, ApiClientError, type GenerationOptions } from '../../lib/api-client';

const modes: Record<DiversityMode, string> = {
  safe: 'Familiar',
  balanced: 'Balanced',
  experimental: 'Experimental',
};
const categories: Record<DiscoveryCategory, string> = {
  similar_to_favourites: 'Similar to Favourites',
  hidden_gems: 'Hidden Gems',
  unexpected_discoveries: 'Unexpected Discoveries',
};
const feedback: Record<RecommendationFeedbackType, string> = {
  interested: 'Interested',
  not_interested: 'Not interested',
  already_watched: 'Already watched',
  not_my_type: 'Not my type',
  watched_and_loved: 'Watched and loved',
  watched_and_disappointed: 'Watched and disappointed',
};
const selectStyle =
  'mt-1 block w-full min-w-0 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 disabled:opacity-60';
const action =
  'rounded-lg border border-sky-500/40 px-3 py-2 text-sm font-semibold text-sky-200 hover:bg-sky-500/10 disabled:opacity-50';
type Lock = { setBusy: (value: boolean) => void };

export function GenerationControls({
  onGenerated,
  setBusy,
}: Lock & { onGenerated: (batch: RecommendationBatchDTO) => void }) {
  const [saved, setSaved] = useState<DiversityMode>();
  const [mode, setMode] = useState<DiversityMode>();
  const [category, setCategory] = useState<DiscoveryCategory | ''>('');
  const [mood, setMood] = useState<GenerationOptions['mood']>();
  const [limit, setLimit] = useState('10');
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [uncertain, setUncertain] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    apiClient
      .getRecommendationPreference(controller.signal)
      .then(({ diversityMode }) => {
        if (controller.signal.aborted) return;
        setMode(diversityMode);
        setSaved(diversityMode);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Could not load your saved diversity preference.');
      });
    return () => controller.abort();
  }, [attempt]);
  if (!mode || !saved)
    return error ? (
      <div role="alert" className="my-4">
        {error}{' '}
        <button
          className={action}
          onClick={() => {
            setError('');
            setAttempt(attempt + 1);
          }}
        >
          Retry preference
        </button>
      </div>
    ) : (
      <p className="my-4">Loading preferences…</p>
    );
  const valid = Number.isInteger(Number(limit)) && Number(limit) >= 1 && Number(limit) <= 50;
  const run = async (save: boolean): Promise<void> => {
    if (!save && (!valid || uncertain)) return;
    setBusy(true);
    setError('');
    setMessage(save ? 'Saving preference…' : 'Generating recommendations…');
    try {
      if (save) {
        const next = await apiClient.saveRecommendationPreference(mode);
        setSaved(next.diversityMode);
        setMessage('Default saved.');
      } else {
        const next = await apiClient.generateRecommendations({
          diversityMode: mode,
          limit: Number(limit),
          ...(category ? { category } : {}),
          ...(mood ? { mood } : {}),
        });
        onGenerated(next);
        setMessage('List saved in History.');
      }
    } catch (e) {
      setMessage('');
      if (save) setError('Could not confirm the default. Reload to check your preference.');
      else if (e instanceof ApiClientError && e.status === 409)
        setError('Generation conflicted with another change. Check History before trying again.');
      else {
        setUncertain(true);
        setError('Could not confirm generation. Check History and reload before generating again.');
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label="New list"
      className="my-6 rounded-2xl border border-slate-700 bg-slate-900/70 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="font-semibold">Build a new list</strong>
        <span className="text-sm text-slate-400">Default: {modes[saved]}</span>
      </div>
      <div className="my-4 grid gap-3 text-sm text-slate-300 sm:grid-cols-2 lg:grid-cols-[1fr_1.5fr_1fr_7rem]">
        <label>
          Diversity
          <select
            className={selectStyle}
            value={mode}
            onChange={(e) => setMode(e.target.value as DiversityMode)}
          >
            {Object.entries(modes).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Discovery
          <select
            className={selectStyle}
            value={category}
            onChange={(e) => setCategory(e.target.value as DiscoveryCategory | '')}
          >
            <option value="">All eligible picks</option>
            {Object.entries(categories).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Mood
          <select
            className={selectStyle}
            value={mood ?? ''}
            onChange={(e) => setMood((e.target.value || undefined) as GenerationOptions['mood'])}
          >
            <option value="">Any mood</option>
            {['Light', 'Tense', 'Adventurous', 'Romantic', 'Reflective'].map((m) => (
              <option key={m} value={m.toLowerCase()}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label>
          Max picks
          <input
            className={selectStyle}
            type="number"
            min={1}
            max={50}
            step={1}
            value={limit}
            aria-invalid={!valid}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
      </div>
      <p className="mb-3 text-sm text-slate-400">
        {!valid
          ? 'Choose a whole number from 1 to 50.'
          : 'Generating saves a new list in History. Filters may return fewer picks. Save your diversity default separately.'}
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          className="rounded-lg bg-sky-300 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-sky-200 disabled:opacity-50"
          disabled={!valid || uncertain}
          onClick={() => void run(false)}
        >
          Generate recommendations
        </button>
        <button
          disabled={saved === mode || uncertain}
          className={action}
          onClick={() => void run(true)}
        >
          Save diversity default
        </button>
      </div>
      {message && (
        <p role="status" className="mt-2 text-sm text-sky-200">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-amber-200">
          {error}
        </p>
      )}
    </section>
  );
}

export function FeedbackControls({ item, setBusy }: Lock & { item: StoredRecommendation }) {
  const [saved, setSaved] = useState(item.feedbackType);
  const [choice, setChoice] = useState(item.feedbackType);
  const [pending, setPending] = useState<string>();
  const [failed, setFailed] = useState(false);
  const submit = async (): Promise<void> => {
    if (!choice) return;
    setBusy(true);
    setFailed(false);
    try {
      const id = pending ?? crypto.randomUUID();
      setPending(id);
      await apiClient.submitRecommendationFeedback(item.id, id, choice);
      setSaved(choice);
      setPending(undefined);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 border-t border-slate-800 pt-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 basis-48 text-sm text-slate-300">
          Feedback<span className="sr-only"> for {item.title}</span>
          <select
            className={selectStyle}
            disabled={!!pending}
            value={choice ?? ''}
            onChange={(e) => setChoice(e.target.value as RecommendationFeedbackType)}
          >
            <option disabled value="">
              Choose a response
            </option>
            {Object.entries(feedback).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <button
          className={action}
          disabled={!choice || choice === saved}
          onClick={() => void submit()}
        >
          {failed ? 'Retry feedback' : 'Save feedback'}
        </button>
      </div>
      <p aria-live="polite" className="mt-2 text-xs text-slate-400">
        {failed
          ? 'Could not confirm feedback. Retry or reload to check.'
          : pending
            ? 'Saving…'
            : saved
              ? 'Saved: ' + feedback[saved]
              : 'Feedback affects future lists.'}
      </p>
    </div>
  );
}
