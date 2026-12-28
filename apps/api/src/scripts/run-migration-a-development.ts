import * as fs from 'fs';
import { createInterface } from 'readline/promises';
import { executeAuthorizedDevelopmentMigrationA } from './migration-a-execution.js';
import type { DevelopmentMigrationARequest } from './migration-a-development-policy.js';

async function main(): Promise<void> {
  if (process.argv.length !== 4 || !process.env.CINESPHERE_MIGRATION_A_DEVELOPMENT_DATABASE_URL)
    throw new Error('Explicit package, reviewed digest and datasource required');
  const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) as Omit<
    DevelopmentMigrationARequest,
    'databaseUrl' | 'confirm'
  >;
  if (input.packageSha256 !== process.argv[3]) throw new Error('Reviewed package digest mismatch');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const result = await executeAuthorizedDevelopmentMigrationA({
      ...input,
      databaseUrl: process.env.CINESPHERE_MIGRATION_A_DEVELOPMENT_DATABASE_URL,
      confirm: async (challenge: string): Promise<string> =>
        terminal.question(
          `${input.package.classification}: type exactly to authorize this one attempt:\n${challenge}\n> `,
        ),
    });
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = result.outcome === 'CLI_ACKNOWLEDGED_REQUIRES_INSPECTION' ? 0 : 1;
  } finally {
    terminal.close();
  }
}
if (require.main === module)
  void main().catch(() => {
    process.stderr.write(
      'Migration A stopped. Preserve evidence and inspect actual state; do not infer rollback.\n',
    );
    process.exitCode = 1;
  });
