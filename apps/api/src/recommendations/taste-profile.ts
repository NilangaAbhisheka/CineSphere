import type { TasteDimension, TasteProfile, TasteSignal } from '@cinesphere/shared';

export interface TasteInput {
  rating: number | null;
  genres: string[];
  keywords: string[];
}

// Only exact catalogue keywords support these interpretations. No plot or title guesses.
const vocabulary: Record<Exclude<TasteDimension, 'genres'>, Record<string, string[]>> = {
  themes: {
    'Family bonds': [
      'family',
      'family relationships',
      'family drama',
      'father son relationship',
      'mother daughter relationship',
      'siblings',
    ],
    Friendship: ['friendship', 'best friend', 'unlikely friendship'],
    Love: ['love', 'romance', 'first love', 'forbidden love'],
    Survival: ['survival', 'survival horror'],
    Identity: ['identity', 'self discovery', 'double life', 'identity crisis'],
    Justice: ['justice', 'vigilantism', 'corruption'],
    'Loss and grief': ['loss', 'grief', 'bereavement'],
    'Time travel': ['time travel', 'time machine', 'time loop'],
    'Space exploration': ['space travel', 'space exploration', 'outer space'],
    War: ['war', 'world war ii', 'civil war'],
    'Artificial intelligence': ['artificial intelligence', 'sentient machine'],
    'Organized crime': ['organized crime', 'mafia', 'drug cartel'],
  },
  storytellingStyles: {
    'Nonlinear storytelling': [
      'nonlinear timeline',
      'non-linear narrative',
      'nonlinear narrative',
      'flashback',
    ],
    'Ensemble storytelling': ['ensemble cast', 'multiple storylines', 'ensemble'],
    Anthology: ['anthology', 'anthology series'],
    'Found footage': ['found footage'],
    Mockumentary: ['mockumentary'],
    Satire: ['satire', 'political satire', 'parody'],
    'First-person narration': ['first person narration'],
  },
  tones: {
    'Darkly comic': ['black comedy', 'dark comedy', 'dark humor'],
    Suspenseful: ['suspense', 'tense', 'suspenseful'],
    Lighthearted: ['lighthearted', 'feel good', 'heartwarming'],
    Bleak: ['bleak', 'grim'],
    Melancholic: ['melancholy', 'melancholic', 'bittersweet'],
    Humorous: ['humor', 'slapstick', 'witty'],
    Atmospheric: ['atmospheric', 'eerie'],
  },
  characterTypes: {
    Antiheroes: ['antihero', 'anti hero'],
    Detectives: ['detective', 'private investigator', 'police detective'],
    Superheroes: ['superhero', 'superhero team'],
    Spies: ['spy', 'secret agent'],
    Outsiders: ['outsider', 'misfit', 'outcast'],
    Assassins: ['assassin', 'hitman'],
    'Police officers': ['police officer', 'cop'],
    Vigilantes: ['vigilante'],
    Robots: ['robot', 'android'],
  },
  narrativePreferences: {
    'Coming of age': ['coming of age', 'growing up'],
    Revenge: ['revenge', 'vengeance'],
    Redemption: ['redemption', 'second chance'],
    Investigations: ['investigation', 'murder investigation', 'whodunit', 'murder mystery'],
    Heists: ['heist', 'bank robbery'],
    Quests: ['quest', 'treasure hunt', "hero's journey"],
    'Road trips': ['road trip', 'road movie'],
    'Plot twists': ['plot twist', 'twist ending', 'surprise ending'],
    'Enemies to lovers': ['enemies to lovers'],
  },
};

function normalize(tag: string): string {
  return tag
    .trim()
    .toLowerCase()
    .replace(/[-_\s]+/g, ' ');
}
const tagsByDimension = Object.entries(vocabulary).map(([dimension, groups]) => ({
  dimension: dimension as TasteDimension,
  groups: Object.entries(groups).map(([label, aliases]) => ({
    label,
    aliases: aliases.map(normalize),
  })),
}));
const confidence = (count: number): number => count / (count + 5);

export function buildTasteProfile(inputs: TasteInput[], now: Date): TasteProfile {
  const dimensions: TasteProfile['dimensions'] = {
    genres: { positive: [], negative: [] },
    themes: { positive: [], negative: [] },
    storytellingStyles: { positive: [], negative: [] },
    tones: { positive: [], negative: [] },
    characterTypes: { positive: [], negative: [] },
    narrativePreferences: { positive: [], negative: [] },
  };
  const profile: TasteProfile = {
    algorithmVersion: 'taste-v1',
    generatedAt: now.toISOString(),
    positiveTitles: 0,
    negativeTitles: 0,
    neutralTitles: 0,
    classifiedTitles: 0,
    confidenceScore: 0,
    dimensions,
  };
  const totals = { positive: 0, negative: 0 };
  for (const { rating, genres, keywords } of inputs) {
    if (rating === null || (rating > 4 && rating < 7)) {
      profile.neutralTitles++;
      continue;
    }
    const side = rating >= 7 ? 'positive' : 'negative';
    const strength = rating >= 7 ? rating : 11 - rating;
    if (side === 'positive') profile.positiveTitles++;
    else profile.negativeTitles++;
    totals[side] += strength;
    let classified = false;
    const add = (dimension: TasteDimension, label: string): void => {
      classified = true;
      const list = dimensions[dimension][side];
      let signal = list.find((s) => s.label === label);
      if (!signal) {
        signal = { label, titles: 0, weight: 0, confidence: 0 };
        list.push(signal);
      }
      signal.titles++;
      signal.weight += strength;
      signal.confidence = confidence(signal.titles);
    };
    for (const genre of new Set(genres.map((g) => g.trim().toLowerCase()).filter(Boolean))) {
      add('genres', genre.charAt(0).toUpperCase() + genre.slice(1));
    }
    const tags = new Set(keywords.map(normalize));
    for (const { dimension, groups } of tagsByDimension) {
      for (const { label, aliases } of groups) {
        if (aliases.some((tag) => tags.has(tag))) add(dimension, label);
      }
    }
    if (classified) profile.classifiedTitles++;
  }
  profile.confidenceScore = confidence(profile.classifiedTitles);
  for (const group of Object.values(dimensions)) {
    for (const side of ['positive', 'negative'] as const) {
      const list: TasteSignal[] = group[side];
      for (const signal of list) signal.weight /= totals[side];
      list.sort(
        (a, b) =>
          b.weight - a.weight || b.titles - a.titles || a.label.localeCompare(b.label, 'en'),
      );
    }
  }
  return profile;
}
