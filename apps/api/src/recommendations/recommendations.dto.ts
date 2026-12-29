import { IsIn, IsInt, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Mood, moods } from '../library/baseline-scoring.js';
import type { DiversityMode } from '@cinesphere/shared';
import { diversityModes } from '../library/diversity.js';

export class GenerateRecommendationsDto {
  @ApiPropertyOptional({ enum: Object.keys(diversityModes), default: 'balanced' })
  @ValidateIf((_, v) => v !== undefined)
  @IsIn(Object.keys(diversityModes))
  diversityMode?: DiversityMode;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 50 })
  @ValidateIf((_, v) => v !== undefined)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional({ enum: Object.keys(moods) })
  @ValidateIf((_, v) => v !== undefined)
  @IsIn(Object.keys(moods))
  mood?: Mood;
}

export class ImpressionDto {
  @ApiProperty({ description: 'Client UUID for this display event. Reuse only for a retry.' })
  @IsUUID('4')
  eventId!: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(2147483647)
  position!: number;
}
