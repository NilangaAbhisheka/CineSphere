import { PrismaService } from '../database/prisma.service.js';
import { VectorEmbeddingRepository } from '../database/vector-embedding.repository.js';

async function main(): Promise<void> {
  const db = new PrismaService();
  try {
    const { since, binding } = await new VectorEmbeddingRepository(db).dailySettings();
    console.log(`CATALOGUE_EMBEDDINGS_SINCE=${since}`);
    console.log(`CATALOGUE_EMBEDDINGS_BINDING=${binding}`);
  } finally {
    await db.$disconnect();
  }
}

void main().catch(() => {
  console.error(
    'Cannot read daily embedding settings. Check the local catalogue and database configuration.',
  );
  process.exitCode = 1;
});
