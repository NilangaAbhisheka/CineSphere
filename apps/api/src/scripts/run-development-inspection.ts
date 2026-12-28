import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import {
  authorizeInspection,
  durableInspectionFile,
  inspectionDigest,
  inspectionNoLinks,
  InspectionRequest,
} from './inspection-policy.js';
import {
  inspectDevelopment,
  InspectionResult,
  INSPECTION_SEQUENCE,
  verifyInspectionEvidence,
} from './development-inspection.js';

export interface OperatorOutcome {
  status: 'REFUSED' | 'UNVERIFIED' | 'RETAINED_FAILURE' | 'VERIFIED_COMPLETE';
  exitCode: number;
  retentionSha256: string | null;
}

interface OperatorEnvelope {
  version: 1;
  request: InspectionRequest;
  resultDirectory: string;
  wrapperHashes: { source: string; runtime: string };
}
const HASH = /^[a-f0-9]{64}$/;
const REASONS = new Set([
  'AUTHORIZATION',
  'EXPIRED',
  'CLOCK',
  'REPLAY',
  'FILESYSTEM',
  'RUNTIME_CHANGED',
  'TARGET_MISMATCH',
  'VISIBILITY',
  'HISTORY',
  'ACTIVITY',
  'LEASES',
  'COORDINATION',
  'PIPELINE',
  'INVENTORY',
  'RESULT_SHAPE',
  'RESULT_LIMIT',
  'QUERY_FORBIDDEN',
  'CONNECTION',
  'QUERY_FAILED',
  'CLEANUP',
  'EVIDENCE_INTEGRITY',
]);
function requireCondition(value: unknown): asserts value {
  if (!value) throw new Error('OPERATOR_REFUSED');
}
function record(value: unknown): asserts value is Record<string, unknown> {
  requireCondition(value !== null && typeof value === 'object' && !Array.isArray(value));
}
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  record(value);
  requireCondition(Object.keys(value).sort().join('|') === keys.sort().join('|'));
}
function sha(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
function readFile(file: string, limit: number): Buffer {
  inspectionNoLinks(file);
  const stat = fs.statSync(file);
  requireCondition(stat.isFile() && stat.size <= limit);
  const bytes = fs.readFileSync(file);
  requireCondition(bytes.length <= limit);
  return bytes;
}
function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
  );
}
function verifyWrapper(hashes: OperatorEnvelope['wrapperHashes']): void {
  exact(hashes, ['source', 'runtime']);
  const source = path.resolve(__dirname, '../../src/scripts/run-development-inspection.ts');
  for (const [key, file] of [
    ['source', source],
    ['runtime', __filename],
  ] as const) {
    requireCondition(typeof hashes[key] === 'string' && HASH.test(hashes[key]));
    requireCondition(sha(readFile(file, 1024 * 1024)) === hashes[key]);
  }
}
function validateResult(value: unknown): InspectionResult {
  exact(value, ['outcome', 'reason', 'evidenceComplete', 'manifestSha256']);
  requireCondition(
    typeof value.outcome === 'string' &&
      ['INSPECTION_COMPLETE', 'FAILED', 'INCOMPLETE'].includes(value.outcome),
  );
  requireCondition(
    value.reason === null || (typeof value.reason === 'string' && REASONS.has(value.reason)),
  );
  requireCondition(typeof value.evidenceComplete === 'boolean');
  requireCondition(
    value.manifestSha256 === null ||
      (typeof value.manifestSha256 === 'string' && HASH.test(value.manifestSha256)),
  );
  requireCondition(value.evidenceComplete === (value.manifestSha256 !== null));
  if (value.outcome === 'INSPECTION_COMPLETE')
    requireCondition(value.reason === null && value.evidenceComplete);
  else requireCondition(value.reason !== null);
  // Copy primitive fields; no mutable collector object crosses the retention boundary.
  return {
    outcome: value.outcome,
    reason: value.reason,
    evidenceComplete: value.evidenceComplete,
    manifestSha256: value.manifestSha256,
  } as InspectionResult;
}
function verifyResult(request: InspectionRequest, result: InspectionResult): void {
  if (result.manifestSha256 === null) return;
  const directory = request.package.evidenceDirectory;
  verifyInspectionEvidence(directory, result.manifestSha256);
  const bytes = readFile(path.join(directory, 'manifest.json'), 1024 * 1024);
  requireCondition(sha(bytes) === result.manifestSha256);
  const manifest: unknown = JSON.parse(bytes.toString('utf8'));
  record(manifest);
  requireCondition(
    manifest.grantId === request.grant.id &&
      manifest.grantDigest === inspectionDigest(request.grant) &&
      manifest.packageDigest === inspectionDigest(request.package) &&
      manifest.contractDigest === request.package.contractDigest,
  );
  if (result.outcome === 'INSPECTION_COMPLETE') {
    requireCondition(
      Array.isArray(manifest.entries) && manifest.entries.length === INSPECTION_SEQUENCE.length,
    );
    manifest.entries.forEach((entry: unknown, index: number) => {
      record(entry);
      requireCondition(entry.id === INSPECTION_SEQUENCE[index]);
    });
  }
}

/** No grant creation, retry, environment loading, or execution-entrypoint imports. */
export async function runInspectionOperator(
  argv: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
  execArgv: readonly string[] = process.execArgv,
): Promise<OperatorOutcome> {
  let reserved = false;
  let invoked = false;
  let envelope: OperatorEnvelope;
  let bindings: Record<string, unknown>;
  try {
    requireCondition(argv.length === 2 && path.isAbsolute(argv[0]) && HASH.test(argv[1]));
    const parsed: unknown = JSON.parse(readFile(argv[0], 2 * 1024 * 1024).toString('utf8'));
    requireCondition(inspectionDigest(parsed) === argv[1]);
    exact(parsed, ['version', 'request', 'resultDirectory', 'wrapperHashes']);
    requireCondition(parsed.version === 1);
    record(parsed.request);
    record(parsed.request.package);
    record(parsed.request.grant);
    envelope = parsed as unknown as OperatorEnvelope;
    // These checks cannot undo code injected before startup. Launch must also be trusted.
    requireCondition(execArgv.length === 0);
    for (const key of Object.keys(environment)) {
      if (/^(PG|NODE_OPTIONS$|NODE_PATH$)/i.test(key)) requireCondition(!environment[key]);
    }
    verifyWrapper(envelope.wrapperHashes);
    const destination = envelope.resultDirectory;
    requireCondition(typeof destination === 'string' && path.isAbsolute(destination));
    inspectionNoLinks(destination);
    requireCondition(
      fs.statSync(destination).isDirectory() && fs.readdirSync(destination).length === 0,
    );
    for (const other of [
      envelope.request.package.evidenceDirectory,
      envelope.request.package.receiptDirectory,
    ]) {
      requireCondition(typeof other === 'string' && path.isAbsolute(other));
      inspectionNoLinks(other);
      requireCondition(!contains(destination, other) && !contains(other, destination));
    }
    bindings = {
      version: 1,
      envelopeDigest: argv[1],
      requestDigest: inspectionDigest(envelope.request),
      packageDigest: inspectionDigest(envelope.request.package),
      grantDigest: inspectionDigest(envelope.request.grant),
      wrapperHashes: envelope.wrapperHashes,
    };
    // Set before IO: failed/partial reservation is uncertain, never safely reusable.
    reserved = true;
    durableInspectionFile(
      path.join(destination, 'started.json'),
      JSON.stringify({ ...bindings, status: 'STARTED_UNVERIFIED' }),
    );
  } catch {
    return {
      status: reserved ? 'UNVERIFIED' : 'REFUSED',
      exitCode: reserved ? 2 : 1,
      retentionSha256: null,
    };
  }

  let status: OperatorOutcome['status'] = 'REFUSED';
  let result: InspectionResult | null = null;
  let failure: string | null = null;
  try {
    const capability = authorizeInspection(envelope.request);
    requireCondition(
      environment.CINESPHERE_INSPECTION_CREDENTIAL_REFERENCE ===
        envelope.request.package.credentialReference,
    );
    const password = environment.CINESPHERE_INSPECTION_PASSWORD;
    requireCondition(typeof password === 'string' && password.length > 0);
    verifyWrapper(envelope.wrapperHashes);
    invoked = true;
    result = validateResult(await inspectDevelopment(capability, password));
    verifyResult(envelope.request, result);
    status = result.outcome === 'INSPECTION_COMPLETE' ? 'VERIFIED_COMPLETE' : 'RETAINED_FAILURE';
  } catch {
    status = invoked ? 'UNVERIFIED' : 'REFUSED';
    failure = invoked ? 'COLLECTION_OR_VERIFICATION_FAILED' : 'AUTHORIZATION_OR_INPUT_REFUSED';
  }
  try {
    const file = path.join(envelope.resultDirectory, 'result.json');
    // Only the separately captured return value/hash certifies completed retention.
    // A file can exist even when fsync/close subsequently fails or the process crashes.
    const bytes = JSON.stringify({
      ...bindings,
      status: 'UNCERTIFIED_RETENTION',
      assessment: status,
      failure,
      result,
    });
    durableInspectionFile(file, bytes);
    const digest = sha(bytes);
    requireCondition(sha(readFile(file, 2 * 1024 * 1024)) === digest);
    return { status, exitCode: status === 'VERIFIED_COMPLETE' ? 0 : 1, retentionSha256: digest };
  } catch {
    return { status: 'UNVERIFIED', exitCode: 2, retentionSha256: null };
  }
}

if (require.main === module) {
  void runInspectionOperator(process.argv.slice(2))
    .then((result) => {
      process.exitCode = result.exitCode;
      process.stdout.write(JSON.stringify(result) + '\n');
    })
    .catch(() => {
      process.exitCode = 2;
      process.stderr.write('INSPECTION_OPERATOR_UNVERIFIED\n');
    });
}
