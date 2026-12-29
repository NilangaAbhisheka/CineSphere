import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { CurrentRecommendations, RecommendationBatchDTO } from '@cinesphere/shared';
import { GenerateRecommendationsDto, ImpressionDto } from './recommendations.dto.js';
import { RecommendationsService } from './recommendations.service.js';

@ApiTags('Recommendations')
@Controller('recommendations')
export class RecommendationsController {
  constructor(private readonly service: RecommendationsService) {}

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
