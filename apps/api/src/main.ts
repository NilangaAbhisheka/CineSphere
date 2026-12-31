import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { hostedModule } from './portfolio/portfolio.module.js';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  // Explicit hosted launches never load the personal application's environment files.
  const local = process.env.HOSTED_MODE === 'true' ? undefined : await import('./app.module.js');
  if (local) await ConfigModule.envVariablesLoaded;
  const mode = process.env.HOSTED_MODE ?? 'false';
  if (mode !== 'true' && mode !== 'false') throw new Error('Invalid HOSTED_MODE');
  const hosted = mode === 'true';
  if (!hosted && process.env.NEXT_PUBLIC_HOSTED_MODE === 'true') {
    throw new Error('Hosted frontend requires hosted API');
  }
  const app = await NestFactory.create(hosted ? hostedModule() : local!.AppModule);
  const port = process.env.PORT || 4000;
  const appUrl = process.env.APP_URL || 'http://localhost:3000';

  // Global API route prefix
  app.setGlobalPrefix('api');

  // Input validation pipe adhering to security guidelines
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  if (hosted) {
    app.enableCors({ origin: appUrl, methods: ['GET', 'HEAD'], credentials: false });
    await app.listen(port, '127.0.0.1');
    logger.log('Read-only portfolio API ready');
    return;
  }

  // Enable CORS for local Next.js frontend
  app.enableCors({
    origin: [appUrl, 'http://localhost:3000'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  });

  // Enable graceful shutdown hooks for Prisma
  app.enableShutdownHooks();

  // Swagger / OpenAPI documentation
  const swaggerConfig = new DocumentBuilder()
    .setTitle('CineSphere REST API')
    .setDescription(
      'CineSphere backend API for personal entertainment tracking, hybrid content recommendations, and Movie Universe.',
    )
    .setVersion('0.1.0')
    .addTag('Health', 'System diagnostics, database connectivity, and pgvector extension status')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  await app.listen(port);
  logger.log(`CineSphere API running on: http://localhost:${port}/api`);
  logger.log(`Health check endpoint: http://localhost:${port}/api/health`);
  logger.log(`Swagger documentation: http://localhost:${port}/api/docs`);
}

bootstrap();
