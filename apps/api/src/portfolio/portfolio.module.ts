import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  BadRequestException,
  Controller,
  Get,
  Module,
  NotFoundException,
  type DynamicModule,
} from '@nestjs/common';
import type {
  Portfolio,
  UniverseItem,
  UniverseLegend,
  UniverseNeighbours,
  UniversePage,
} from '@cinesphere/shared';
import { UniverseController } from '../universe/universe.controller.js';
import type { UniverseQuery } from '../universe/universe-query.dto.js';
import { UniverseService } from '../universe/universe.service.js';

// Only the owner-reviewed archive can supply data to these public endpoints.
const digest = '0bcd30c8fc1f36051214fb6b1980da5ed58c9cf1412830c7abc5403b32a4508a';
const version = '0bcd30c8-fc1f-4605-9214-fb6b1980da5e';

interface Fixture {
  catalogue: {
    embeddingId: string;
    mediaId: string;
    mediaType: 'MOVIE' | 'TV';
    title: string;
    genres: string[];
    year: number;
    overview: string;
  }[];
  fictionalFavourites: string[];
  similarPicks: { sourceId: string; embeddingId: string }[];
  points: { embeddingId: string; x: number; y: number }[];
  assignments: { embeddingId: string; clusterId: number | null }[];
  clusters: { clusterId: number; size: number; label: string; description: string }[];
  neighbours: Record<string, { embeddingId: string; score: number; rank: number }[]>;
}

export function approvedFixture(archive: Buffer): Fixture {
  if (createHash('sha256').update(archive).digest('hex') !== digest)
    throw new Error('Unapproved portfolio fixture');
  return JSON.parse(gunzipSync(archive).toString('utf8')) as Fixture;
}

export class PortfolioData implements Pick<UniverseService, 'items' | 'clusters' | 'neighbours'> {
  readonly display: Portfolio;
  private readonly map = new Map<string, UniverseItem>();
  private readonly legend: UniverseLegend;
  private readonly edges: Fixture['neighbours'];

  constructor(data: Fixture) {
    const points = new Map(data.points.map((p) => [p.embeddingId, p]));
    const groups = new Map(data.assignments.map((a) => [a.embeddingId, a.clusterId]));
    const titles = data.catalogue.map((row) => {
      const id = row.embeddingId;
      const point = points.get(id)!;
      const mediaType: UniverseItem['mediaType'] = row.mediaType === 'MOVIE' ? 'movie' : 'tv';
      const { title, genres, overview, year } = row;
      this.map.set(id, {
        id,
        mediaId: row.mediaId,
        title,
        genres,
        mediaType,
        posterPath: null,
        cluster: groups.get(id) ?? null,
        x: point.x / 1_000_000,
        y: point.y / 1_000_000,
      });
      return { id, title, genres, mediaType, year, overview };
    });
    this.display = {
      titles,
      favourites: data.fictionalFavourites,
      picks: data.similarPicks.map(({ sourceId, embeddingId }) => ({ sourceId, id: embeddingId })),
    };
    this.legend = {
      version,
      noise: {
        size: data.assignments.filter((a) => a.clusterId === null).length,
        colour: '#94a3b8',
      },
      clusters: data.clusters.map(({ clusterId: number, label, description, size }) => ({
        number,
        label,
        description,
        size,
        colour: `hsl(${Math.round(number * 137.508) % 360} 70% 60%)`,
      })),
    };
    this.edges = data.neighbours;
  }

  private check(requested?: string): void {
    if (requested !== undefined && requested !== version)
      throw new NotFoundException('Map unavailable');
  }

  async clusters(requested?: string): Promise<UniverseLegend> {
    this.check(requested);
    return this.legend;
  }

  async items(query: UniverseQuery): Promise<UniversePage> {
    this.check(query.version);
    const { page, limit, cluster, mediaType } = query;
    const q = query.q?.trim().toLowerCase();
    const genre = query.genre?.trim().toLowerCase();
    const box = query.bbox?.split(',').map(Number);
    if (box && (box[0] > box[2] || box[1] > box[3]))
      throw new BadRequestException('Inverted viewport');
    const matches = [...this.map.values()].filter(
      (p) =>
        (!mediaType || mediaType === p.mediaType) &&
        (cluster === undefined || cluster === (p.cluster ?? 0)) &&
        (!q || p.title.toLowerCase().includes(q)) &&
        (!genre || p.genres.some((g) => g.toLowerCase() === genre)) &&
        (!box || (p.x >= box[0] && p.y >= box[1] && p.x <= box[2] && p.y <= box[3])),
    );
    return {
      version,
      page,
      limit,
      total: matches.length,
      items: matches.slice((page - 1) * limit, page * limit),
    };
  }

  async neighbours(id: string, requested?: string): Promise<UniverseNeighbours> {
    this.check(requested);
    const source = this.map.get(id);
    if (!source) throw new NotFoundException('Item unavailable');
    return {
      version,
      source,
      neighbours: this.edges[id].map(({ embeddingId, rank, score }) => ({
        ...this.map.get(embeddingId)!,
        rank,
        cosineSimilarity: score,
      })),
    };
  }
}

@Controller('portfolio')
class PortfolioController {
  constructor(private readonly data: PortfolioData) {}
  @Get()
  display(): Portfolio {
    return this.data.display;
  }
}

@Module({})
export class PortfolioModule {
  static register(data: PortfolioData): DynamicModule {
    return {
      module: PortfolioModule,
      controllers: [PortfolioController, UniverseController],
      providers: [
        { provide: PortfolioData, useValue: data },
        { provide: UniverseService, useExisting: PortfolioData },
      ],
    };
  }
}

export function hostedModule(): DynamicModule {
  const path = resolve(__dirname, '../../../../data/temp/portfolio-v1.json.gz');
  return PortfolioModule.register(new PortfolioData(approvedFixture(readFileSync(path))));
}
