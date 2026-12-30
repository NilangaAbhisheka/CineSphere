import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  CurrentRecommendations,
  RecommendationHistoryBatch,
  RecommendationEvaluation,
  RecommendationBatchDTO,
  RecommendationPreference,
} from '@cinesphere/shared';
import {
  GenerateRecommendationsDto,
  FeedbackDto,
  ImpressionDto,
  RecommendationPreferenceDto,
} from './recommendations.dto.js';
import { RecommendationsService } from './recommendations.service.js';

@ApiTags('Recommendations')
@Controller('recommendations')
export class RecommendationsController {
  constructor(private readonly service: RecommendationsService) {}

  @Get('history')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'List all saved batches with retained library outcomes' })
  public history(): Promise<RecommendationHistoryBatch[]> {
    return this.service.history();
  }

  @Get('evaluation')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Evaluate saved rankings and compare algorithm versions' })
  public evaluation(): Promise<RecommendationEvaluation> {
    return this.service.evaluation();
  }

  @Get('preference')
  @Header('Cache-Control', 'private, no-store')
  public preference(): Promise<RecommendationPreference> {
    return this.service.preference();
  }

  @Put('preference')
  @Header('Cache-Control', 'private, no-store')
  public savePreference(
    @Body() input: RecommendationPreferenceDto,
  ): Promise<RecommendationPreference> {
    return this.service.savePreference(input);
  }

  @Post('generate')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Score and save a new personal recommendation list' })
  public generate(@Body() input: GenerateRecommendationsDto): Promise<RecommendationBatchDTO> {
    return this.service.generate(input);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Read the latest saved list without generating or tracking views' })
  public current(): Promise<CurrentRecommendations> {
    return this.service.current();
  }

  @Post(':id/feedback')
  @HttpCode(204)
  @ApiOperation({ summary: 'Record feedback for a saved recommendation' })
  public feedback(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: FeedbackDto,
  ): Promise<void> {
    return this.service.feedback(id.toLowerCase(), input);
  }

  @Post(':id/impressions')
  @HttpCode(204)
  @ApiOperation({ summary: 'Acknowledge one displayed recommendation' })
  public impression(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: ImpressionDto,
  ): Promise<void> {
    return this.service.impression(id.toLowerCase(), input);
  }
}
