import { Module } from '@nestjs/common';
import { UniverseService } from './universe.service.js';
import { UniverseController } from './universe.controller.js';

@Module({ controllers: [UniverseController], providers: [UniverseService] })
export class UniverseModule {}
