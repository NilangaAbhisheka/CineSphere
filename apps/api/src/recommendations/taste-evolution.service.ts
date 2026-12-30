import {
  ForbiddenException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import type { TasteProfile, TasteSnapshot } from '@cinesphere/shared';
import { PrismaService } from '../database/prisma.service.js';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { tasteInputs } from './taste-profile.service.js';
import { buildTasteProfile } from './taste-profile.js';

@Injectable()
export class TasteEvolutionService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TasteEvolutionService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly owner: SingleUserBootstrap,
    private readonly config: ConfigService,
  ) {}

  private local(): boolean {
    return this.config.get<string>('HOSTED_MODE', 'false') === 'false';
  }

  public async onApplicationBootstrap(): Promise<void> {
    await this.capture();
  }

  @Cron('0 0 0 * * *', { timeZone: 'UTC', waitForCompletion: true })
  public async capture(): Promise<void> {
    if (!this.local() || this.config.get<string>('TASTE_SNAPSHOTS_ENABLED') !== 'true') return;
    try {
      const userId = this.owner.getUserId();
      const data = await this.db.$transaction(
        async (tx) => {
          const createdAt = new Date();
          const snapshotDay = new Date(createdAt.toISOString().slice(0, 10));
          if (
            await tx.tasteProfileSnapshot.findUnique({
              where: { userId_snapshotDay: { userId, snapshotDay } },
              select: { id: true },
            })
          )
            return null;
          const libraryCount = await tx.userLibraryEntry.count({ where: { userId } });
          const profile = buildTasteProfile(await tasteInputs(tx, userId), createdAt);
          return {
            userId,
            createdAt,
            snapshotDay,
            libraryCount,
            profileData: profile as unknown as Prisma.InputJsonObject,
          };
        },
        { isolationLevel: 'RepeatableRead', timeout: 15000 },
      );
      // First writer wins even if two instances start together.
      if (data)
        await this.db.tasteProfileSnapshot.createMany({ data: [data], skipDuplicates: true });
    } catch {
      this.logger.error('Taste snapshot failed. Check the local database and pending migrations.');
    }
  }

  public async history(): Promise<TasteSnapshot[]> {
    if (!this.local()) throw new ForbiddenException();
    try {
      const rows = await this.db.tasteProfileSnapshot.findMany({
        where: { userId: this.owner.getUserId() },
        orderBy: { snapshotDay: 'desc' },
        take: 90,
        select: { profileData: true, libraryCount: true },
      });
      return rows.map(({ profileData, libraryCount }) => {
        const profile = profileData as unknown as TasteProfile;
        if (profile.algorithmVersion !== 'taste-v1') throw new Error('Unsupported snapshot');
        return { profile, libraryCount };
      });
    } catch {
      throw new ServiceUnavailableException('Taste evolution unavailable');
    }
  }
}
