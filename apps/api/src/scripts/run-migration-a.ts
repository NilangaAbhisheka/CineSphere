import * as fs from 'fs';
import { createInterface } from 'readline/promises';
import { executeMigrationA, MigrationAOptions } from './migration-a-execution.js';

async function main(): Promise<void> {
  if (process.argv.length !== 3 || !process.env.CINESPHERE_MIGRATION_A_DATABASE_URL) {
    throw new Error('Explicit package file and CINESPHERE_MIGRATION_A_DATABASE_URL required');
  }
  const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) as Omit<
    MigrationAOptions,
    'databaseUrl' | 'confirm'
  >;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const result = await executeMigrationA({
      ...input,
      databaseUrl: process.env.CINESPHERE_MIGRATION_A_DATABASE_URL,
      confirm: async (challenge: string): Promise<string> =>
        terminal.question(`Type exactly to execute on the disposable target:\n${challenge}\n> `),
    });
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = result.outcome === 'CLI_ACKNOWLEDGED_REQUIRES_INSPECTION' ? 0 : 1;
  } finally {
    terminal.close();
  }
}
if (require.main === module) {
  void main().catch(() => {
    process.stderr.write(
      'Migration A stopped. Inspect retained evidence; do not infer rollback.\n',
    );
    process.exitCode = 1;
  });
}
