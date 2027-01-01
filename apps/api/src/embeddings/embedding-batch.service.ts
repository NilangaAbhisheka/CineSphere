import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import { PipelineRunStatus, PipelineTriggerType } from '@prisma/client';
import {
  EmbeddingInput,
  EmbeddingOutput,
  EMBEDDING_MODEL_NAME,
  EMBEDDING_MODEL_VERSION,
} from '@cinesphere/shared';
import { PrismaService } from '../database/prisma.service.js';
import { VectorRepository } from '../database/vector.repository.js';
import {
  DisposableEmbeddingTarget,
  EmbeddingCapability,
  EmbeddingLease,
  InferenceAttempt,
  validateAttemptOutput,
} from '../database/vector-embedding.repository.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import {
  authorizeDevelopmentGeneration,
  checkDevelopmentGenerationPermit,
} from './development-generation.js';

const MAX_LINE_BYTES = 1024 * 1024;
export const DEFAULT_MAX_CANDIDATES = 16;
export const DEFAULT_PYTHON_BATCH_SIZE = 4;
export const MAX_CANDIDATES = 32;
const MAX_DAILY_COHORTS = 16;

/** Bounded byte reader: readline would accumulate an arbitrarily large line. */
export async function* boundedLines(file: string): AsyncGenerator<string> {
  let pending = Buffer.alloc(0);
  const handle = await fs.promises.open(file, 'r');
  const chunk = Buffer.allocUnsafe(65536);
  try {
    while (true) {
      const { bytesRead } = await handle.read(chunk);
      if (!bytesRead) break;
      pending = Buffer.concat([pending, chunk.subarray(0, bytesRead)]);
      let end: number;
      while ((end = pending.indexOf(10)) >= 0) {
        if (end > MAX_LINE_BYTES) throw new Error('JSONL_LINE_TOO_LARGE');
        yield pending.subarray(0, end).toString('utf8');
        pending = pending.subarray(end + 1);
      }
      if (pending.length > MAX_LINE_BYTES) throw new Error('JSONL_LINE_TOO_LARGE');
    }
    if (pending.length) throw new Error('JSONL_INCOMPLETE_LINE');
  } finally {
    await handle.close();
  }
}

export function parseEmbeddingOutput(line: string): EmbeddingOutput {
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new Error('JSONL_LINE_TOO_LARGE');
  const v: unknown = JSON.parse(line);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('INVALID_OUTPUT_CONTRACT');
  const r = v as Record<string, unknown>;
  if (
    typeof r.runId !== 'string' ||
    typeof r.mediaId !== 'string' ||
    !['MOVIE', 'TV'].includes(String(r.mediaType)) ||
    !Number.isInteger(r.metadataRevision) ||
    typeof r.contentHash !== 'string' ||
    typeof r.modelName !== 'string' ||
    typeof r.modelVersion !== 'string' ||
    r.dimension !== 768 ||
    typeof r.generatedAt !== 'string' ||
    !['COMPLETED', 'FAILED'].includes(String(r.status)) ||
    (r.status === 'COMPLETED'
      ? !Array.isArray(r.embedding) || r.error !== null
      : r.embedding !== null || typeof r.error !== 'string' || !/^[A-Z_]{1,80}$/.test(r.error))
  )
    throw new Error('INVALID_OUTPUT_CONTRACT');
  return r as unknown as EmbeddingOutput;
}

export interface EmbeddingRunOptions {
  target: DisposableEmbeddingTarget;
  python: string;
  script: string;
  reportPath: string;
  batchSize?: number;
  maxCandidates?: number;
  signal?: AbortSignal;
}
type CompletionWarning =
  | 'COMPLETION_JOURNAL_UNCONFIRMED'
  | 'LEASE_RELEASE_UNCONFIRMED_RECONCILE_OR_AWAIT_EXPIRY'
  | 'TEMP_CLEANUP_UNCONFIRMED';

export interface EmbeddingRunSummary {
  maxCandidates: number;
  selected: number;
  deferredAtSelection: number;
  catalogueCompletion: 'not_asserted';
  warnings?: CompletionWarning[];
  runId: string;
  discovered: number;
  missing: number;
  stale: number;
  current: number;
  ineligible: number;
  insufficient: number;
  generated: number;
  failed: number;
  conflicts: number;
  concurrentCurrent: number;
  durationMs: number;
}

export class EmbeddingBatchService {
  private readonly vectors: VectorRepository;
  private readonly tracking: PipelineTrackingService;
  constructor(private readonly prisma: PrismaService) {
    this.vectors = new VectorRepository(prisma);
    this.tracking = new PipelineTrackingService(prisma);
  }

  private async infer(
    options: EmbeddingRunOptions,
    input: string,
    output: string,
    beat: () => Promise<void>,
    runId: string,
  ): Promise<number> {
    const env: NodeJS.ProcessEnv = {
      HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1',
      PYTHONDONTWRITEBYTECODE: '1',
    };
    for (const key of [
      'SystemRoot',
      'WINDIR',
      'PATH',
      'Path',
      'TEMP',
      'TMP',
      'USERPROFILE',
      'HOME',
      'LOCALAPPDATA',
      'APPDATA',
      'HF_HOME',
      'HUGGINGFACE_HUB_CACHE',
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    return new Promise<number>((resolve, reject) => {
      const child = spawn(
        options.python,
        [
          options.script,
          '--run-id',
          runId,
          '--input',
          input,
          '--output',
          output,
          '--batch-size',
          String(options.batchSize ?? DEFAULT_PYTHON_BATCH_SIZE),
        ],
        { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
      );
      child.stderr?.resume(); // Errors are classified; never leak paths, raw model text or credentials.
      let failure: Error | undefined, pendingBeat: Promise<void> | undefined;
      const abort = (): void => {
        failure = new Error('EMBEDDING_CANCELLED');
        child.kill();
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      const timer = setInterval(() => {
        if (pendingBeat) return;
        pendingBeat = beat()
          .catch(() => {
            failure = new Error('HEARTBEAT_OR_LEASE_LOST');
            child.kill();
          })
          .finally(() => {
            pendingBeat = undefined;
          });
      }, 10000);
      const deadline = setTimeout(
        () => {
          failure = new Error('INFERENCE_TIMEOUT');
          child.kill();
        },
        30 * 60 * 1000,
      );
      child.once('error', () => {
        failure = new Error('INFERENCE_START_FAILED');
      });
      child.once('close', async (code) => {
        const finishedAtMs = Date.now();
        clearInterval(timer);
        clearTimeout(deadline);
        await pendingBeat;
        options.signal?.removeEventListener('abort', abort);
        if (failure) reject(failure);
        else if (code !== 0) reject(new Error('INFERENCE_FAILED'));
        else resolve(finishedAtMs);
      });
    });
  }

  async run(options: EmbeddingRunOptions): Promise<EmbeddingRunSummary> {
    return this.runCohort(
      options,
      () => this.vectors.embeddings.verifyDisposable(options.target),
      'disposable_only',
    );
  }

  async runDevelopment(
    request: unknown,
    approvedDigest: string,
    confirmationId: string,
    signal?: AbortSignal,
  ): Promise<EmbeddingRunSummary> {
    const permit = authorizeDevelopmentGeneration(request, approvedDigest, confirmationId);
    return this.runCohort(
      { ...permit.request.run, target: permit.request.target, signal },
      () => this.vectors.embeddings.verifyDevelopment(permit),
      'owner_approved_development_once',
      () => checkDevelopmentGenerationPermit(permit),
    );
  }

  /** Only the scheduler supplies a committed daily run. No caller-supplied
   * interpreter, model, candidate IDs or database target are accepted here. */
  async runDaily(syncRunId: string, signal: AbortSignal): Promise<EmbeddingRunSummary> {
    const root = path.resolve(__dirname, '../../../..');
    const directory = path.join(root, 'data', 'processed', 'daily-embeddings');
    const python = path.join(
      root,
      'ml',
      '.venv-baseline',
      ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']),
    );
    const script = path.join(root, 'ml', 'scripts', 'generate_embeddings.py');
    let limit = MAX_DAILY_COHORTS;
    for (let cohort = 0; ; cohort++) {
      if (signal.aborted) throw new Error('EMBEDDING_CANCELLED');
      const cap = await this.vectors.embeddings.verifyDaily(syncRunId);
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      // The exclusive journal created by runCohort also prevents replay.
      const reportPath = path.join(directory, `${syncRunId}-${cohort}.jsonl`);
      const summary = await this.runCohort(
        { target: cap.target, python, script, reportPath, signal, maxCandidates: MAX_CANDIDATES },
        async () => cap,
        'scheduled_daily',
      );
      // Never loop on failed candidates or chase a moving inventory.
      if (!cohort)
        limit = Math.min(limit, 1 + Math.ceil(summary.deferredAtSelection / MAX_CANDIDATES));
      if (
        !summary.deferredAtSelection ||
        cohort + 1 >= limit ||
        summary.failed ||
        summary.conflicts ||
        summary.warnings?.length
      )
        return summary;
    }
  }

  private async runCohort(
    options: EmbeddingRunOptions,
    authorize: () => Promise<EmbeddingCapability>,
    executionMode: string,
    checkLaunch?: () => void,
  ): Promise<EmbeddingRunSummary> {
    const started = Date.now(),
      size = options.batchSize ?? DEFAULT_PYTHON_BATCH_SIZE,
      maximum =
        options.maxCandidates === undefined ? DEFAULT_MAX_CANDIDATES : options.maxCandidates;
    if (
      !Number.isInteger(size) ||
      size < 1 ||
      size > 32 ||
      !Number.isInteger(maximum) ||
      maximum < 1 ||
      maximum > MAX_CANDIDATES ||
      !path.isAbsolute(options.reportPath)
    )
      throw new Error('INVALID_RUN_OPTIONS');
    // This check precedes telemetry and all database mutations.
    const cap = await authorize();
    const journal = fs.openSync(options.reportPath, 'wx', 0o600);
    const emit = (value: unknown): void => {
      fs.writeSync(journal, JSON.stringify(value) + '\n');
      fs.fsyncSync(journal);
    };
    let lease: EmbeddingLease | undefined,
      runId: string | null = null,
      temp: string | undefined;
    const summary: EmbeddingRunSummary = {
      maxCandidates: maximum,
      selected: 0,
      deferredAtSelection: 0,
      catalogueCompletion: 'not_asserted',
      runId: '',
      discovered: 0,
      missing: 0,
      stale: 0,
      current: 0,
      ineligible: 0,
      insufficient: 0,
      generated: 0,
      failed: 0,
      conflicts: 0,
      concurrentCurrent: 0,
      durationMs: 0,
    };
    let terminalCommitted = false;
    const recordCleanupFailure = (warning: CompletionWarning, error: unknown): void => {
      if (!terminalCommitted) throw error;
      const warnings = (summary.warnings ??= []);
      if (!warnings.includes(warning)) warnings.push(warning);
    };
    const counters = (): {
      recordsRead: number;
      recordsInserted: number;
      recordsSkipped: number;
      recordsRejected: number;
    } => ({
      recordsRead: summary.discovered,
      recordsInserted: summary.generated,
      recordsSkipped:
        summary.current +
        summary.ineligible +
        summary.insufficient +
        summary.concurrentCurrent +
        summary.deferredAtSelection,
      recordsRejected: summary.failed + summary.conflicts,
    });
    try {
      runId = await this.tracking.startRun({
        pipelineName: 'ml_embedding_generation',
        triggerType: cap.window ? PipelineTriggerType.SCHEDULED : PipelineTriggerType.MANUAL,
        metadata: {
          ...(cap.window ? { catalogueRunId: cap.window.syncRunId } : {}),
          modelName: EMBEDDING_MODEL_NAME,
          modelRevision: EMBEDDING_MODEL_VERSION,
          dimensions: 768,
          batchSize: size,
          maxCandidates: maximum,
          completionScope: 'cohort',
          executionMode,
        },
      });
      if (!runId) throw new Error('TELEMETRY_START_FAILED');
      summary.runId = runId;
      lease = await this.vectors.embeddings.acquire(cap, runId);
      const cursor = await this.vectors.embeddings.withCoordination(cap, lease, (tx) =>
        this.tracking.readEmbeddingSelectionCursor(tx),
      );
      emit({
        event: 'started',
        runId,
        target: cap.target,
        model: EMBEDDING_MODEL_NAME,
        revision: EMBEDDING_MODEL_VERSION,
      });
      temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinesphere-embedding-'));
      const input = path.join(temp, 'input.jsonl'),
        output = path.join(temp, 'output.jsonl');
      const fd = fs.openSync(input, 'wx', 0o600);
      // Retain at most two bounded segments; the cursor affects ordering, never eligibility.
      const suffix: EmbeddingInput[] = [],
        prefix: EmbeddingInput[] = [];
      const beat = async (): Promise<void> => {
        if (options.signal?.aborted) throw new Error('EMBEDDING_CANCELLED');
        await this.vectors.embeddings.renew(cap, lease!);
        if (!(await this.tracking.heartbeat(runId))) throw new Error('TELEMETRY_HEARTBEAT_FAILED');
      };
      try {
        for (const mediaType of ['MOVIE', 'TV'] as const) {
          let after: string | null = null;
          while (true) {
            await beat();
            const page = await this.vectors.embeddings.page(mediaType, after, 32, cap.window);
            if (!page.length) break;
            for (const row of page) {
              const { input: record, category } = row;
              summary.discovered++;
              const key = {
                MISSING: 'missing',
                STALE: 'stale',
                CURRENT: 'current',
                INELIGIBLE_PROVENANCE: 'ineligible',
                INSUFFICIENT_METADATA: 'insufficient',
              }[category] as 'missing' | 'stale' | 'current' | 'ineligible' | 'insufficient';
              summary[key]++;
              if (category === 'MISSING' || category === 'STALE') {
                const segment =
                  cursor && `${mediaType}:${record.mediaId}` <= cursor ? prefix : suffix;
                if (segment.length < maximum) segment.push(record);
              } else emit({ event: 'classified', mediaId: record.mediaId, mediaType, category });
            }
            after = page[page.length - 1].input.mediaId;
          }
        }
        const selected = [...suffix, ...prefix].slice(0, maximum);
        summary.selected = selected.length;
        summary.deferredAtSelection = summary.missing + summary.stale - selected.length;
        if (selected.length) {
          const last = selected[selected.length - 1];
          await this.vectors.embeddings.withCoordination(cap, lease, (tx) =>
            this.tracking.recordEmbeddingSelection(
              runId!,
              lease!.token,
              `${last.mediaType}:${last.mediaId}`,
              summary.selected,
              summary.deferredAtSelection,
              tx,
            ),
          );
        }
        // Reject only candidate-specific size failures; serialization and I/O failures stay fatal.
        for (const record of selected) {
          const line = JSON.stringify(record) + '\n';
          if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
            summary.failed++;
            emit({
              event: 'result',
              mediaId: record.mediaId,
              mediaType: record.mediaType,
              metadataRevision: record.metadataRevision,
              outcome: 'FAILED',
              code: 'INPUT_TOO_LARGE',
            });
            continue;
          }
          fs.writeSync(fd, line);
        }
      } finally {
        fs.closeSync(fd);
      }
      if (summary.selected > 0) {
        emit({
          event: 'selected',
          selected: summary.selected,
          maxCandidates: maximum,
          deferredAtSelection: summary.deferredAtSelection,
          catalogueCompletion: 'not_asserted',
        });
        // All-invalid cohorts retain the preparation error and never start a worker.
        if (summary.failed === summary.selected) throw new Error('INPUT_TOO_LARGE');
        checkLaunch?.();
        if (cap.window) await this.vectors.embeddings.assertCapability(cap);
        const startedAtMs = Date.now();
        const finishedAtMs = await this.infer(
          { ...options, batchSize: size },
          input,
          output,
          beat,
          runId,
        );
        const attempt = { runId, startedAtMs, finishedAtMs };
        emit({ event: 'inference', ...attempt });
        // Validate the complete transport before the first vector write. Each pass is bounded.
        await this.outputs(input, output, attempt, beat);
        await this.outputs(input, output, attempt, async (record, result) => {
          await beat();
          let outcome: string;
          if (result.status === 'FAILED') {
            summary.failed++;
            outcome = 'FAILED';
          } else {
            outcome = await this.vectors.embeddings.persist(cap, lease!, record, result, attempt);
            if (outcome === 'GENERATED') summary.generated++;
            else if (outcome === 'CURRENT') summary.concurrentCurrent++;
            else summary.conflicts++;
          }
          emit({
            event: 'result',
            mediaId: record.mediaId,
            mediaType: record.mediaType,
            metadataRevision: record.metadataRevision,
            contentHash: result.contentHash,
            outcome,
          });
        });
      }
      if (
        summary.generated + summary.failed + summary.conflicts + summary.concurrentCurrent !==
        summary.selected
      )
        throw new Error('RECONCILIATION_FAILED');
      if (
        summary.failed + summary.conflicts > 0 &&
        summary.generated + summary.concurrentCurrent === 0
      )
        throw new Error('ALL_GENERATION_ATTEMPTS_FAILED');
      const status =
        summary.failed + summary.conflicts > 0
          ? PipelineRunStatus.PARTIAL_SUCCESS
          : PipelineRunStatus.SUCCEEDED;
      const terminalRunId = runId;
      await this.vectors.embeddings.withCoordination(cap, lease, async (tx) => {
        if (options.signal?.aborted) throw new Error('EMBEDDING_CANCELLED');
        const expected = counters();
        await this.tracking.completeRun(
          terminalRunId,
          {
            ...expected,
            status,
            metadata: {
              reconciliationStatus: 'verified',
              unresolvedCount: summary.failed + summary.conflicts,
              selectedCount: summary.selected,
              deferredAtSelection: summary.deferredAtSelection,
              completionScope: 'cohort',
            },
          },
          tx,
        );
        const terminal = await tx.pipelineRun.findUnique({ where: { id: terminalRunId } });
        if (
          terminal?.status !== status ||
          terminal.recordsInserted !== expected.recordsInserted ||
          terminal.recordsRead !== expected.recordsRead ||
          terminal.recordsRejected !== expected.recordsRejected ||
          terminal.recordsSkipped !== expected.recordsSkipped ||
          terminal.recordsUpdated !== 0
        )
          throw new Error('TELEMETRY_TERMINAL_MISMATCH');
      });
      terminalCommitted = true;
      summary.durationMs = Date.now() - started;
      try {
        emit({ event: 'completed', summary });
      } catch (error) {
        recordCleanupFailure('COMPLETION_JOURNAL_UNCONFIRMED', error);
      }
      return summary;
    } catch (error) {
      await this.tracking.failRun(runId, {
        ...counters(),
        errorCode: 'EMBEDDING_RUN_FAILED',
        errorSummary:
          'Embedding preparation run failed; reconcile committed vectors before restart.',
      });
      emit({ event: 'failed', runId, generated: summary.generated, code: 'EMBEDDING_RUN_FAILED' });
      throw error;
    } finally {
      try {
        if (lease) await this.vectors.embeddings.release(cap, lease);
      } catch (error) {
        recordCleanupFailure('LEASE_RELEASE_UNCONFIRMED_RECONCILE_OR_AWAIT_EXPIRY', error);
      } finally {
        try {
          fs.closeSync(journal);
        } catch (error) {
          recordCleanupFailure('COMPLETION_JOURNAL_UNCONFIRMED', error);
        } finally {
          try {
            if (temp) {
              for (const name of ['input.jsonl', 'output.jsonl']) {
                const file = path.join(temp, name);
                if (fs.existsSync(file)) fs.unlinkSync(file);
              }
              fs.rmdirSync(temp);
            }
          } catch (error) {
            recordCleanupFailure('TEMP_CLEANUP_UNCONFIRMED', error);
          }
        }
      }
    }
  }

  private async outputs(
    inputFile: string,
    outputFile: string,
    attempt: InferenceAttempt,
    consume: (input: EmbeddingInput, output: EmbeddingOutput) => Promise<void>,
  ): Promise<void> {
    const inputs = boundedLines(inputFile)[Symbol.asyncIterator]();
    try {
      for await (const line of boundedLines(outputFile)) {
        const next = await inputs.next();
        if (next.done) throw new Error('EXTRA_OUTPUT_RECORD');
        const input = JSON.parse(next.value) as EmbeddingInput,
          output = parseEmbeddingOutput(line);
        validateAttemptOutput(input, output, attempt);
        await consume(input, output);
      }
      if (!(await inputs.next()).done) throw new Error('MISSING_OUTPUT_RECORD');
    } finally {
      await inputs.return?.(undefined);
    }
  }
}
