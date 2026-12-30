import { Controller, Get, Header } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { TasteEvolutionService } from './taste-evolution.service.js';
import type { TasteProfile, TasteSnapshot } from '@cinesphere/shared';
import { TasteProfileService } from './taste-profile.service.js';

@ApiTags('Profile')
@Controller('profile')
export class TasteProfileController {
  constructor(
    private readonly service: TasteProfileService,
    private readonly evolution: TasteEvolutionService,
  ) {}
  @Get('taste/evolution')
  @Header('Cache-Control', 'private, no-store')
  public history(): Promise<TasteSnapshot[]> {
    return this.evolution.history();
  }
  @Get('taste')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Describe current taste signals from ratings and recommendation feedback',
  })
  public taste(): Promise<TasteProfile> {
    return this.service.current();
  }
}
