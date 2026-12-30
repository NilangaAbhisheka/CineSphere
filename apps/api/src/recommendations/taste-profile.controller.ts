import { Controller, Get, Header } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import type { TasteProfile } from '@cinesphere/shared';
import { TasteProfileService } from './taste-profile.service.js';

@ApiTags('Profile')
@Controller('profile')
export class TasteProfileController {
  constructor(private readonly service: TasteProfileService) {}
  @Get('taste')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Describe current taste signals from ratings and recommendation feedback',
  })
  public taste(): Promise<TasteProfile> {
    return this.service.current();
  }
}
