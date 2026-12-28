import * as fs from 'fs';
import { PrismaService } from '../database/prisma.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import {
  ProvenanceExecutionService,
  ControlledExecutionOptions,
} from '../catalogue/provenance-execution.service.js';
import {
  assertAuthorization,
  assertExecutionIntent,
  readArtifact,
} from '../catalogue/provenance-authorization.js';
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
  // Never import .env or create an approval. Validate deliberate operator intent before connecting.
  let writeOptions: ControlledExecutionOptions | undefined;
  if (operation === 'execute' || operation === 'recover') {
    writeOptions = {
      policy: required('--target-policy'),
      execute: process.argv.includes('--execute'),
      ownerApprovedRunId: flag('--owner-approved-run-id'),
      authorizationFile: required('--authorization'),
      approvedAuthorizationDigest: required('--approved-authorization-digest'),
      backupManifestFile: required('--backup-manifest'),
      journalFile: required('--journal'),
      fixturesDir: flag('--fixtures'),
    };
    const approval = readArtifact(writeOptions.authorizationFile);
    assertAuthorization(approval, writeOptions.approvedAuthorizationDigest);
    assertExecutionIntent(
      approval,
      writeOptions.policy,
      writeOptions.execute,
      writeOptions.ownerApprovedRunId,
    );
    if (writeOptions.policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE') {
      if (
        !process.env.CINESPHERE_DEVELOPMENT_DATABASE_URL ||
        process.env.CINESPHERE_E2E_DATABASE_URL ||
        process.env.CINESPHERE_ALLOW_PROVENANCE_BACKFILL_TEST === 'true'
      )
        throw new Error(
          'Write mode requires an explicit development URL and no test URL/enable variable.',
        );
      process.env.DATABASE_URL = process.env.CINESPHERE_DEVELOPMENT_DATABASE_URL;
    } else if (
      !process.env.CINESPHERE_E2E_DATABASE_URL ||
      process.env.CINESPHERE_ALLOW_PROVENANCE_BACKFILL_TEST !== 'true'
    )
      throw new Error('Write mode requires an explicit E2E URL and the test-only enable variable.');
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
            totals: plan.totals,
            aggregates: plan.aggregates,
          },
          null,
          2,
        ),
      );
    } else if (operation === 'verify') {
      const plan = loadPlan(required('--plan'));
      await service.verify(plan, fixtures);
      console.log(JSON.stringify({ verified: true, digest: plan.digest }));
    } else if (operation === 'execute' || operation === 'recover') {
      const journal = await new ProvenanceExecutionService(prisma, service).execute(
        loadPlan(required('--plan')),
        writeOptions!,
        operation,
      );
      console.log(JSON.stringify(journal, null, 2));
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // JSON/parser, filesystem and Prisma errors can include input or connection details.
  const message =
    error instanceof Error &&
    /^(Execution authorization refused:|Explicit target|Required exact migration|Approved plan, evidence|Journal |Plan snapshot|Backfill write refused:|Write mode requires|Missing --|Usage:)/.test(
      error.message,
    )
      ? error.message
      : 'Operation refused or failed. Check the plan, authorization, backup evidence, target, and journal.';
  console.error(`PROVENANCE_BACKFILL_FAILED: ${message}`);
  process.exitCode = 1;
});
