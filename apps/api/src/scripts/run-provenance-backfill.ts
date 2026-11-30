import * as fs from 'fs';
import { PrismaService } from '../database/prisma.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import {
  BackfillPlan,
  ProvenanceBackfillService,
  readJournal,
} from '../catalogue/provenance-backfill.service.js';

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function required(name: string): string {
  const value = flag(name);
  if (!value || value.startsWith('--')) throw new Error(`Missing ${name}.`);
  return value;
}

function loadPlan(file: string): BackfillPlan {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as BackfillPlan;
}

async function main(): Promise<void> {
  const operation = process.argv[2];
  if (!['plan', 'verify', 'execute', 'recover', 'status'].includes(operation)) {
    throw new Error(
      'Usage: provenance-backfill <plan|verify|execute|recover|status> --plan FILE [--journal FILE]',
    );
  }
  if (operation === 'status') {
    console.log(JSON.stringify(readJournal(required('--journal')), null, 2));
    return;
  }
  // Never import the developer .env file. Writes require a dedicated, explicitly provided URL.
  if (
    (operation === 'execute' || operation === 'recover') &&
    (!process.env.CINESPHERE_E2E_DATABASE_URL ||
      process.env.CINESPHERE_ALLOW_PROVENANCE_BACKFILL_TEST !== 'true' ||
      !process.argv.includes('--execute'))
  ) {
    throw new Error(
      'Write mode requires --execute, an explicit E2E URL, and the test-only enable variable.',
    );
  }
  if (!process.env.CINESPHERE_E2E_DATABASE_URL && !process.env.DATABASE_URL) {
    throw new Error('An explicit database URL is required.');
  }
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const service = new ProvenanceBackfillService(prisma, new PipelineTrackingService(prisma));
    const fixtures = flag('--fixtures');
    if (operation === 'plan') {
      const plan = await service.plan(fixtures);
      const file = required('--plan');
      fs.writeFileSync(file, JSON.stringify(plan, null, 2), { flag: 'wx', mode: 0o600 });
      console.log(
        JSON.stringify(
          {
            planFile: file,
            digest: plan.digest,
            candidates: plan.candidates.length,
            exclusions: plan.exclusions,
          },
          null,
          2,
        ),
      );
    } else if (operation === 'verify') {
      const plan = loadPlan(required('--plan'));
      await service.verify(plan, fixtures);
      console.log(JSON.stringify({ verified: true, digest: plan.digest }));
    } else if (operation === 'execute') {
      const journal = await service.execute(
        loadPlan(required('--plan')),
        required('--journal'),
        required('--approved-digest'),
        required('--expected-db'),
        true,
        fixtures,
      );
      console.log(JSON.stringify(journal, null, 2));
    } else {
      const journal = await service.recover(
        loadPlan(required('--plan')),
        required('--journal'),
        required('--expected-db'),
        true,
      );
      console.log(JSON.stringify(journal, null, 2));
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    `PROVENANCE_BACKFILL_FAILED: ${error instanceof Error ? error.message : 'unknown error'}`,
  );
  process.exitCode = 1;
});
