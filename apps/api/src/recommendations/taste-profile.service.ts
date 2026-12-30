import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { TasteProfile } from '@cinesphere/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { feedbackRating, latestFeedback, mediaKey } from '../database/recommendation-feedback.js';
import { buildTasteProfile, TasteInput } from './taste-profile.js';

const tags = { select: { name: true } };
const select = { id: true, genres: tags, keywords: tags };

export async function tasteInputs(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<TasteInput[]> {
  const entries = await tx.userLibraryEntry.findMany({
    where: { userId },
    select: { movieId: true, tvShowId: true, personalRating: true },
  });
  const feedback = await latestFeedback(tx, userId);
  const ratings = new Map(entries.map((e) => [mediaKey(e), e.personalRating?.toNumber()]));
  const media = [...entries, ...feedback.values()];
  const movies = await tx.movie.findMany({
    where: { id: { in: media.flatMap((e) => (e.movieId ? [e.movieId] : [])) }, provenance: 'TMDB' },
    select,
  });
  const shows = await tx.tvShow.findMany({
    where: {
      id: { in: media.flatMap((e) => (e.tvShowId ? [e.tvShowId] : [])) },
      provenance: 'TMDB',
    },
    select,
  });
  const resolve = (type: 'MOVIE' | 'TV', row: (typeof movies)[number]): TasteInput => {
    const key = type + ':' + row.id;
    return {
      rating: ratings.get(key) ?? feedbackRating(feedback.get(key)?.feedbackType),
      genres: row.genres.map((g) => g.name),
      keywords: row.keywords.map((k) => k.name),
    };
  };
  return [...movies.map((m) => resolve('MOVIE', m)), ...shows.map((s) => resolve('TV', s))];
}

@Injectable()
export class TasteProfileService {
  constructor(
    private readonly db: PrismaService,
    private readonly owner: SingleUserBootstrap,
    private readonly config: ConfigService,
  ) {}
  public async current(): Promise<TasteProfile> {
    if (this.config.get<string>('HOSTED_MODE', 'false') !== 'false') throw new ForbiddenException();
    try {
      const userId = this.owner.getUserId();
      const inputs = await this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          return tasteInputs(tx, userId);
        },
        { isolationLevel: 'RepeatableRead', timeout: 15000 },
      );
      return buildTasteProfile(inputs, new Date());
    } catch {
      throw new ServiceUnavailableException('Taste profile unavailable');
    }
  }
}
