import { IsIn, IsInt, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Mood, moods } from '../library/baseline-scoring.js';
import {
  discoveryCategories,
  recommendationFeedbackTypes,
  type RecommendationFeedbackType,
  type DiscoveryCategory,
  type DiversityMode,
  type RecommendationPreference,
} from '@cinesphere/shared';
import { diversityModes } from '../library/diversity.js';

export class RecommendationPreferenceDto implements RecommendationPreference {
  @ApiProperty({ enum: Object.keys(diversityModes) })
  @IsIn(Object.keys(diversityModes))
  diversityMode!: DiversityMode;
}

export class GenerateRecommendationsDto {
  @ApiPropertyOptional({ enum: [...discoveryCategories] })
  @ValidateIf((_, v) => v !== undefined)
  @IsIn(discoveryCategories)
  category?: DiscoveryCategory;

  @ApiPropertyOptional({
    enum: Object.keys(diversityModes),
    description: 'Overrides the saved mode for one request.',
  })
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

export class FeedbackDto {
  @ApiProperty({ description: 'Fresh UUID v4 per decision. Reuse only for identical retries.' })
  @IsUUID('4')
  eventId!: string;

  @ApiProperty({ enum: [...recommendationFeedbackTypes] })
  @IsIn(recommendationFeedbackTypes)
  feedbackType!: RecommendationFeedbackType;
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
