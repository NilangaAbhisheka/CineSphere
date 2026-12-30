import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type {
  UniverseItem,
  UniverseLegend,
  UniversePage,
  UniverseNeighbours,
} from '@cinesphere/shared';
import { PrismaService } from '../database/prisma.service.js';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { VectorRepository } from '../database/vector.repository.js';
import type { UniverseQuery } from './universe-query.dto.js';

type Tx = Prisma.TransactionClient;
const unit = 1_000_000;

function viewport(bbox?: string): Prisma.UniversePointWhereInput {
  if (!bbox) return {};
  const [left, bottom, right, top] = bbox.split(',').map(Number);
  if (left > right || bottom > top) throw new BadRequestException('Inverted viewport');
  // Round outwards for the integer representation, then check exact bounds.
  const clamp = (n: number): number => Math.min(2147483647, Math.max(-2147483648, n));
  const range = (min: number, max: number): Prisma.IntFilter => ({
    gte: clamp(Math.floor(min * unit)),
    lte: clamp(Math.ceil(max * unit)),
  });
  return { x: range(left, right), y: range(bottom, top) };
}

@Injectable()
export class UniverseService {
  constructor(
    private readonly db: PrismaService,
    private readonly vectors: VectorRepository,
    private readonly owner: SingleUserBootstrap,
    private readonly config: ConfigService,
  ) {}
  private async read<T>(
    version: string | undefined,
    fn: (tx: Tx, id: string) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          const map = await tx.universeProjection.findFirst({
            where: {
              clusterRunId: version,
              pipeline: { status: 'SUCCEEDED' },
              version: { run: { status: 'SUCCEEDED' } },
            },
            orderBy: [{ pipeline: { completedAt: 'desc' } }, { clusterRunId: 'desc' }],
            select: { clusterRunId: true },
          });
          if (!map) throw new NotFoundException('Map unavailable');
          return fn(tx, map.clusterRunId);
        },
        { isolationLevel: 'RepeatableRead', timeout: 15000 },
      );
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw new ServiceUnavailableException('Unable to load Movie Universe');
    }
  }
  clusters(version?: string): Promise<UniverseLegend> {
    return this.read(version, async (tx, id) => {
      const { noiseCount, clusters } = await tx.clusterVersion.findUniqueOrThrow({
        where: { runId: id },
        select: {
          noiseCount: true,
          clusters: {
            orderBy: { number: 'asc' },
            select: { number: true, label: true, description: true, size: true },
          },
        },
      });
      return {
        version: id,
        noise: { size: noiseCount, colour: '#94a3b8' },
        clusters: clusters.map((c) => ({
          ...c,
          colour: `hsl(${Math.round(c.number * 137.508) % 360} 70% 60%)`,
        })),
      };
    });
  }

  async items(query: UniverseQuery): Promise<UniversePage> {
    const { page, limit, cluster, mediaType, bbox } = query;
    const bounds = viewport(bbox);
    return this.read(query.version, async (tx, id) => {
      const matches = await this.visible(
        tx,
        id,
        {
          ...bounds,
          assignment: {
            clusterNumber: cluster === 0 ? null : cluster,
            mediaType: mediaType === 'movie' ? 'MOVIE' : mediaType === 'tv' ? 'TV' : undefined,
          },
        },
        query,
      );
      const start = (page - 1) * limit;
      const items = matches.slice(start, start + limit);
      await this.overlay(tx, items);
      return { version: id, page, limit, total: matches.length, items };
    });
  }

  neighbours(sourceId: string, version?: string): Promise<UniverseNeighbours> {
    return this.read(version, async (tx, id) => {
      const edges = await tx.mediaSimilarity.findMany({
        where: { sourceId },
        orderBy: { rank: 'asc' },
        take: 20,
        select: { targetId: true, rank: true, cosineSimilarity: true },
      });
      const points = await this.visible(tx, id, {
        embeddingId: { in: [sourceId, ...edges.map((e) => e.targetId)] },
      });
      const byId = new Map(points.map((p) => [p.id, p]));
      const source = byId.get(sourceId);
      if (!source) throw new NotFoundException('Item unavailable');
      await this.overlay(tx, points);
      return {
        version: id,
        source,
        neighbours: edges.flatMap(({ targetId, rank, cosineSimilarity }) => {
          const point = byId.get(targetId);
          return point ? [{ ...point, rank, cosineSimilarity }] : [];
        }),
      };
    });
  }

  // Versioned assignments survive removal or replacement of their catalogue records.
  private async visible(
    tx: Tx,
    clusterRunId: string,
    where: Prisma.UniversePointWhereInput,
    query?: UniverseQuery,
  ): Promise<UniverseItem[]> {
    const points = await tx.universePoint.findMany({
      where: { clusterRunId, ...where },
      orderBy: { embeddingId: 'asc' },
      include: { assignment: true },
    });
    if (!points.length) return [];
    const ids = { movies: [] as string[], shows: [] as string[] };
    for (const { assignment: a } of points)
      (a.mediaType === 'MOVIE' ? ids.movies : ids.shows).push(a.mediaId);
    const active = await this.vectors.embeddings.activeVectors(tx, ids);
    const vectors = new Map(active.map((v) => [v.id, v]));
    const select = {
      id: true,
      posterPath: true,
      metadataRevision: true,
      genres: { select: { name: true }, orderBy: { name: 'asc' } },
    } as const;
    const movies = await tx.movie.findMany({
      where: { id: { in: ids.movies }, provenance: 'TMDB' },
      select: { ...select, title: true },
    });
    const shows = await tx.tvShow.findMany({
      where: { id: { in: ids.shows }, provenance: 'TMDB' },
      select: { ...select, name: true },
    });
    const film = new Map(movies.map((m) => [m.id, m]));
    const tv = new Map(shows.map((s) => [s.id, { ...s, title: s.name }]));
    const genre = query?.genre?.trim().toLowerCase();
    const search = query?.q?.trim().toLowerCase();
    const box = query?.bbox?.split(',').map(Number);
    const result: UniverseItem[] = [];
    for (const p of points) {
      const a = p.assignment;
      const v = vectors.get(p.embeddingId);
      const movie = a.mediaType === 'MOVIE';
      const row = (movie ? film : tv).get(a.mediaId);
      if (
        !v ||
        !row ||
        (movie ? v.movieId : v.tvShowId) !== a.mediaId ||
        v.contentHash !== a.contentHash ||
        v.metadataRevision !== a.metadataRevision ||
        row.metadataRevision !== a.metadataRevision
      )
        continue;
      const x = p.x / unit,
        y = p.y / unit;
      if (box && (x < box[0] || y < box[1] || x > box[2] || y > box[3])) continue;
      const genres = row.genres.map((g) => g.name);
      if (genre && !genres.some((g) => g.toLowerCase() === genre)) continue;
      if (search && !row.title.toLowerCase().includes(search)) continue;
      result.push({
        id: p.embeddingId,
        mediaType: movie ? 'movie' : 'tv',
        mediaId: a.mediaId,
        title: row.title,
        posterPath: row.posterPath,
        genres,
        x,
        y,
        cluster: a.clusterNumber,
      });
    }
    return result;
  }

  private async overlay(tx: Tx, items: UniverseItem[]): Promise<void> {
    if (!items.length || this.config.get<string>('HOSTED_MODE', 'false') !== 'false') return;
    const entries = await tx.userLibraryEntry.findMany({
      where: {
        userId: this.owner.getUserId(),
        OR: [
          { movieId: { in: items.filter((p) => p.mediaType === 'movie').map((p) => p.mediaId) } },
          { tvShowId: { in: items.filter((p) => p.mediaType === 'tv').map((p) => p.mediaId) } },
        ],
      },
      select: { movieId: true, tvShowId: true, status: true },
    });
    const status = new Map(
      entries.map((e) => [e.movieId ? 'movie:' + e.movieId : 'tv:' + e.tvShowId, e.status]),
    );
    for (const p of items) p.libraryStatus = status.get(p.mediaType + ':' + p.mediaId) ?? null;
  }
}
