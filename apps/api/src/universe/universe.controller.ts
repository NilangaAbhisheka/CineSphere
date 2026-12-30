import { Controller, Get, Header, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { UniverseLegend, UniversePage, UniverseNeighbours } from '@cinesphere/shared';
import { UniverseQuery, UniverseVersionQuery } from './universe-query.dto.js';
import { UniverseService } from './universe.service.js';

@Controller('universe')
export class UniverseController {
  constructor(private readonly service: UniverseService) {}
  @Get('items')
  @Header('Cache-Control', 'private, no-store')
  items(@Query() query: UniverseQuery): Promise<UniversePage> {
    return this.service.items(query);
  }
  @Get('clusters')
  clusters(@Query() query: UniverseVersionQuery): Promise<UniverseLegend> {
    return this.service.clusters(query.version);
  }
  @Get('item/:id/neighbours')
  @Header('Cache-Control', 'private, no-store')
  neighbours(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: UniverseVersionQuery,
  ): Promise<UniverseNeighbours> {
    return this.service.neighbours(id.toLowerCase(), query.version);
  }
}
