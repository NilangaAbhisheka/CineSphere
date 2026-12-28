/** Independent read-result oracle. Does not call discovery, serialization or persistence. */
export interface ExpectedEmbedding {
  embeddingId?: string;
  lifecycle?: 'ACTIVE' | 'STAGED' | 'HISTORICAL';
  mediaId: string;
  mediaType: 'MOVIE' | 'TV';
  sourceRevision: number;
  contentHash: string;
  modelName: string;
  modelVersion: string;
  runId: string;
  vector: number[];
  stale: boolean;
}

export interface StoredEmbedding {
  embeddingId?: string;
  mediaId: string;
  mediaType: string;
  provenance: string;
  sourceRevision: number;
  contentHash: string;
  modelName: string;
  modelVersion: string;
  runId: string | null;
  dimensions: number;
  vector: number[];
  stale: boolean;
  lifecycle: string;
  status: string;
}

export interface EmbeddingReconciliation {
  expected: number;
  actual: number;
  matched: number;
  missing: number;
  unexpected: number;
  duplicates: number;
  invalidDimensions: number;
  nonFinite: number;
  normalizationFailures: number;
  modelMismatches: number;
  sourceRevisionMismatches: number;
  inputHashMismatches: number;
  currentnessMismatches: number;
  provenanceMismatches: number;
  runMismatches: number;
  vectorMismatches: number;
  passed: boolean;
}

export function reconcileEmbeddings(
  expected: ExpectedEmbedding[],
  stored: StoredEmbedding[],
): EmbeddingReconciliation {
  const report: EmbeddingReconciliation = {
    expected: expected.length,
    actual: stored.length,
    matched: 0,
    missing: 0,
    unexpected: 0,
    duplicates: 0,
    invalidDimensions: 0,
    nonFinite: 0,
    normalizationFailures: 0,
    modelMismatches: 0,
    sourceRevisionMismatches: 0,
    inputHashMismatches: 0,
    currentnessMismatches: 0,
    provenanceMismatches: 0,
    runMismatches: 0,
    vectorMismatches: 0,
    passed: false,
  };
  for (const row of expected) {
    if (
      !Array.isArray(row.vector) ||
      row.vector.length !== 768 ||
      Array.from(row.vector).some((v) => typeof v !== 'number' || !Number.isFinite(v)) ||
      Math.abs(Math.hypot(...row.vector) - 1) > 0.001
    )
      throw new Error('INVALID_EXPECTED_VECTOR');
  }
  const key = (row: {
    embeddingId?: string;
    mediaId: string;
    mediaType: string;
    lifecycle?: string;
  }): string =>
    row.embeddingId
      ? `id:${row.embeddingId}`
      : `${row.mediaType}:${row.mediaId}:${row.lifecycle ?? 'ACTIVE'}`;
  const desired = new Map(expected.map((row) => [key(row), row]));
  if (desired.size !== expected.length) throw new Error('DUPLICATE_EXPECTED_IDENTITY');
  const expectedActive = expected.filter((row) => (row.lifecycle ?? 'ACTIVE') === 'ACTIVE');
  if (
    new Set(expectedActive.map((row) => `${row.mediaType}:${row.mediaId}`)).size !==
    expectedActive.length
  )
    throw new Error('DUPLICATE_EXPECTED_ACTIVE');
  const seen = new Set<string>();
  const active = new Set<string>();
  for (const row of stored) {
    const id = key(row),
      oracle = desired.get(id);
    if (row.lifecycle === 'ACTIVE') {
      const parent = `${row.mediaType}:${row.mediaId}`;
      if (active.has(parent)) {
        report.duplicates++;
        continue;
      }
      active.add(parent);
    }
    if (seen.has(id)) {
      report.duplicates++;
      continue;
    }
    seen.add(id);
    if (!oracle) {
      report.unexpected++;
      continue;
    }
    const faults: Array<keyof Omit<EmbeddingReconciliation, 'passed'>> = [];
    if (row.dimensions !== 768 || row.vector.length !== 768) faults.push('invalidDimensions');
    if (
      Array.from(row.vector).some((value) => typeof value !== 'number' || !Number.isFinite(value))
    )
      faults.push('nonFinite');
    const norm = Math.hypot(...row.vector);
    if (!Number.isFinite(norm) || Math.abs(norm - 1) > 0.001) faults.push('normalizationFailures');
    if (row.modelName !== oracle.modelName || row.modelVersion !== oracle.modelVersion)
      faults.push('modelMismatches');
    if (row.sourceRevision !== oracle.sourceRevision) faults.push('sourceRevisionMismatches');
    if (row.contentHash !== oracle.contentHash) faults.push('inputHashMismatches');
    if (
      row.stale !== oracle.stale ||
      row.lifecycle !== (oracle.lifecycle ?? 'ACTIVE') ||
      row.status !== 'COMPLETED' ||
      row.mediaId !== oracle.mediaId ||
      row.mediaType !== oracle.mediaType
    )
      faults.push('currentnessMismatches');
    if (row.provenance !== 'TMDB') faults.push('provenanceMismatches');
    if (row.runId !== oracle.runId) faults.push('runMismatches');
    // Float32 storage and different batching can produce small arithmetic differences.
    if (
      row.vector.length !== oracle.vector.length ||
      Array.from(row.vector).some(
        (v, i) =>
          typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v - oracle.vector[i]) > 0.00001,
      )
    )
      faults.push('vectorMismatches');
    for (const fault of faults) report[fault]++;
    if (!faults.length) report.matched++;
  }
  report.missing = expected.filter((row) => !seen.has(key(row))).length;
  report.passed =
    report.matched === expected.length &&
    report.actual === expected.length &&
    report.duplicates === 0;
  return report;
}
