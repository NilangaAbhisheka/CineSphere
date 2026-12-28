import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import * as policy from './inspection-policy';
import * as collector from './development-inspection';
import { runInspectionOperator } from './run-development-inspection';

jest.mock('./development-inspection', () => ({
  inspectDevelopment: jest.fn(),
  verifyInspectionEvidence: jest.fn(),
  INSPECTION_SEQUENCE: ['Q01', 'Q15'],
}));

const sha = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');
describe('offline inspection operator', () => {
  let root: string;
  let file: string;
  let envelope: {
    version: number;
    request: policy.InspectionRequest;
    resultDirectory: string;
    wrapperHashes: { source: string; runtime: string };
  };
  let environment: NodeJS.ProcessEnv;
  let authorize: jest.SpyInstance;
  const complete: collector.InspectionResult = {
    outcome: 'INSPECTION_COMPLETE',
    reason: null,
    evidenceComplete: true,
    manifestSha256: 'a'.repeat(64),
  };
  function save(): string[] {
    fs.writeFileSync(file, JSON.stringify(envelope));
    return [file, policy.inspectionDigest(envelope)];
  }
  function retained(): Record<string, unknown> {
    return JSON.parse(
      fs.readFileSync(path.join(envelope.resultDirectory, 'result.json'), 'utf8'),
    ) as Record<string, unknown>;
  }
  beforeEach(() => {
    jest.resetAllMocks();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cinesphere-wrapper-offline-'));
    for (const name of ['evidence', 'receipts', 'external']) fs.mkdirSync(path.join(root, name));
    file = path.join(root, 'envelope.json');
    // Deliberately non-authorizable fixture. Authorization is mocked; no real grant exists.
    const request = {
      package: {
        evidenceDirectory: path.join(root, 'evidence'),
        receiptDirectory: path.join(root, 'receipts'),
        credentialReference: 'offline-fixture',
        contractDigest: policy.INSPECTION_CONTRACT_DIGEST,
      },
      grant: {
        id: 'OFFLINE-NOT-A-GRANT',
        packageDigest: 'fixture',
        issuedAt: 'invalid',
        expiresAt: 'invalid',
      },
    } as policy.InspectionRequest;
    const source = path.join(__dirname, 'run-development-inspection.ts');
    envelope = {
      version: 1,
      request,
      resultDirectory: path.join(root, 'external'),
      wrapperHashes: {
        source: sha(fs.readFileSync(source)),
        runtime: sha(fs.readFileSync(source)),
      },
    };
    environment = {
      CINESPHERE_INSPECTION_PASSWORD: 'offline-secret',
      CINESPHERE_INSPECTION_CREDENTIAL_REFERENCE: 'offline-fixture',
    };
    authorize = jest
      .spyOn(policy, 'authorizeInspection')
      .mockReturnValue({ kind: 'READ_ONLY_INSPECTION' });
    fs.writeFileSync(
      path.join(request.package.evidenceDirectory, 'manifest.json'),
      JSON.stringify({
        grantId: request.grant.id,
        grantDigest: policy.inspectionDigest(request.grant),
        packageDigest: policy.inspectionDigest(request.package),
        contractDigest: request.package.contractDigest,
        entries: [{ id: 'Q01' }, { id: 'Q15' }],
      }),
    );
    complete.manifestSha256 = sha(
      fs.readFileSync(path.join(request.package.evidenceDirectory, 'manifest.json')),
    );
    jest.mocked(collector.inspectDevelopment).mockResolvedValue({ ...complete });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('retains the exact returned result and external hash after one invocation', async () => {
    const output = await runInspectionOperator(save(), environment, []);
    expect(output.status).toBe('VERIFIED_COMPLETE');
    expect(output.exitCode).toBe(0);
    expect(retained().result).toEqual(complete);
    expect(output.retentionSha256).toBe(
      sha(fs.readFileSync(path.join(envelope.resultDirectory, 'result.json'))),
    );
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(collector.inspectDevelopment).toHaveBeenCalledTimes(1);
    expect(collector.inspectDevelopment).toHaveBeenCalledWith(
      { kind: 'READ_ONLY_INSPECTION' },
      'offline-secret',
    );
    expect(
      fs.readFileSync(path.join(envelope.resultDirectory, 'result.json'), 'utf8'),
    ).not.toContain('offline-secret');
  });
  it('never labels the on-disk record certified without the externally retained return value', async () => {
    await runInspectionOperator(save(), environment, []);
    expect(retained().status).toBe('UNCERTIFIED_RETENTION');
    expect(retained().assessment).toBe('VERIFIED_COMPLETE');
  });
  it('rejects a non-primitive outcome even if its string coercion matches', async () => {
    jest.mocked(collector.inspectDevelopment).mockResolvedValue({
      outcome: ['FAILED'],
      reason: 'CLEANUP',
      evidenceComplete: false,
      manifestSha256: null,
    } as unknown as collector.InspectionResult);
    expect((await runInspectionOperator(save(), environment, [])).status).toBe('UNVERIFIED');
    expect(retained().result).toBeNull();
  });
  it('rejects a changed envelope before reading a secret or authorizing', async () => {
    const args = save();
    envelope.resultDirectory += '-changed';
    save();
    const secret = jest.fn(() => {
      throw Error('secret read');
    });
    Object.defineProperty(environment, 'CINESPHERE_INSPECTION_PASSWORD', { get: secret });
    expect((await runInspectionOperator(args, environment, [])).status).toBe('REFUSED');
    expect(authorize).not.toHaveBeenCalled();
    expect(secret).not.toHaveBeenCalled();
  });
  it.each(['PGHOST', 'pghost', 'NODE_OPTIONS', 'NODE_PATH'])(
    'rejects injected %s before authorizing',
    async (key) => {
      environment[key] = 'unsafe';
      expect((await runInspectionOperator(save(), environment, [])).status).toBe('REFUSED');
      expect(authorize).not.toHaveBeenCalled();
    },
  );
  it('rejects custom runtime arguments', async () => {
    expect((await runInspectionOperator(save(), environment, ['--require=x'])).exitCode).not.toBe(
      0,
    );
    expect(authorize).not.toHaveBeenCalled();
  });
  it.each(['source', 'runtime'] as const)('rejects changed wrapper %s', async (field) => {
    envelope.wrapperHashes[field] = '0'.repeat(64);
    expect((await runInspectionOperator(save(), environment, [])).status).toBe('REFUSED');
    expect(authorize).not.toHaveBeenCalled();
  });
  it.each(['CINESPHERE_INSPECTION_PASSWORD', 'CINESPHERE_INSPECTION_CREDENTIAL_REFERENCE'])(
    'refuses missing %s',
    async (key) => {
      delete environment[key];
      expect((await runInspectionOperator(save(), environment, [])).exitCode).not.toBe(0);
      expect(collector.inspectDevelopment).not.toHaveBeenCalled();
    },
  );
  it('refuses a credential reference mismatch', async () => {
    environment.CINESPHERE_INSPECTION_CREDENTIAL_REFERENCE = 'other';
    expect((await runInspectionOperator(save(), environment, [])).exitCode).not.toBe(0);
    expect(collector.inspectDevelopment).not.toHaveBeenCalled();
  });
  it.each(['evidence', 'receipts'])('refuses retention inside %s', async (name) => {
    envelope.resultDirectory = path.join(root, name, 'external');
    fs.mkdirSync(envelope.resultDirectory);
    expect((await runInspectionOperator(save(), environment, [])).exitCode).not.toBe(0);
    expect(authorize).not.toHaveBeenCalled();
  });
  it('refuses a reused external directory without a second collector call', async () => {
    const args = save();
    await runInspectionOperator(args, environment, []);
    const before = fs.readFileSync(path.join(envelope.resultDirectory, 'result.json'));
    expect((await runInspectionOperator(args, environment, [])).exitCode).not.toBe(0);
    expect(collector.inspectDevelopment).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(path.join(envelope.resultDirectory, 'result.json'))).toEqual(before);
  });
  it.each(['EXPIRED', 'REPLAY', 'TARGET_MISMATCH'] as const)(
    'retains sanitized policy refusal %s',
    async (reason) => {
      authorize.mockImplementation(() => {
        throw new policy.InspectionError(reason);
      });
      expect((await runInspectionOperator(save(), environment, [])).exitCode).not.toBe(0);
      expect(retained().result).toBeNull();
      expect(collector.inspectDevelopment).not.toHaveBeenCalled();
    },
  );
  it('retains an uncertain thrown collector failure without disclosing messages or retrying', async () => {
    jest.mocked(collector.inspectDevelopment).mockRejectedValue(Error('offline-secret'));
    const output = await runInspectionOperator(save(), environment, []);
    expect(output.status).toBe('UNVERIFIED');
    expect(retained().result).toBeNull();
    expect(JSON.stringify(retained())).not.toContain('offline-secret');
    expect(collector.inspectDevelopment).toHaveBeenCalledTimes(1);
  });
  it.each(['FAILED', 'INCOMPLETE'] as const)(
    'retains %s without converting evidence completeness to success',
    async (outcome) => {
      const result: collector.InspectionResult = { ...complete, outcome, reason: 'CLEANUP' };
      jest.mocked(collector.inspectDevelopment).mockResolvedValue(result);
      const output = await runInspectionOperator(save(), environment, []);
      expect(output.status).toBe('RETAINED_FAILURE');
      expect(output.exitCode).not.toBe(0);
      expect(retained().result).toEqual(result);
    },
  );
  it('retains returned result but marks altered evidence unverified', async () => {
    jest.mocked(collector.verifyInspectionEvidence).mockImplementation(() => {
      throw Error('corruption');
    });
    expect((await runInspectionOperator(save(), environment, [])).status).toBe('UNVERIFIED');
    expect(retained().result).toEqual(complete);
  });
  it('rechecks the hash of manifest bytes used for owner binding after evidence verification', async () => {
    jest.mocked(collector.verifyInspectionEvidence).mockImplementation(() => {
      fs.appendFileSync(
        path.join(envelope.request.package.evidenceDirectory, 'manifest.json'),
        ' ',
      );
    });
    expect((await runInspectionOperator(save(), environment, [])).status).toBe('UNVERIFIED');
    expect(retained().result).toEqual(complete);
  });
  it.each([
    { outcome: 'OTHER' },
    { reason: 'offline-secret' },
    { manifestSha256: null },
    { evidenceComplete: false },
    { extra: 'offline-secret' },
  ])('refuses malformed returned tuple %j', async (change) => {
    jest
      .mocked(collector.inspectDevelopment)
      .mockResolvedValue({ ...complete, ...change } as collector.InspectionResult);
    expect((await runInspectionOperator(save(), environment, [])).status).toBe('UNVERIFIED');
    expect(retained().result).toBeNull();
    expect(JSON.stringify(retained())).not.toContain('offline-secret');
  });
  it('retains a failed result with no evidence without inventing a hash', async () => {
    const result: collector.InspectionResult = {
      outcome: 'INCOMPLETE',
      reason: 'FILESYSTEM',
      evidenceComplete: false,
      manifestSha256: null,
    };
    jest.mocked(collector.inspectDevelopment).mockResolvedValue(result);
    expect((await runInspectionOperator(save(), environment, [])).status).toBe('RETAINED_FAILURE');
    expect(retained().result).toEqual(result);
    expect(collector.verifyInspectionEvidence).not.toHaveBeenCalled();
  });
  it('refuses a simulated link destination before authorizing', async () => {
    const original = fs.lstatSync;
    jest.spyOn(fs, 'lstatSync').mockImplementation((...args) => {
      const stat = original(...args);
      if (String(args[0]) === envelope.resultDirectory)
        Object.defineProperty(stat, 'isSymbolicLink', { value: () => true });
      return stat;
    });
    expect((await runInspectionOperator(save(), environment, [])).status).toBe('REFUSED');
    expect(authorize).not.toHaveBeenCalled();
  });
  it('preserves a failed reservation and never invokes the collector', async () => {
    const args = save();
    jest.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw Error('reservation failure');
    });
    expect((await runInspectionOperator(args, environment, [])).status).toBe('UNVERIFIED');
    expect(authorize).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(envelope.resultDirectory, 'started.json'))).toBe(true);
  });
  it('rejects an altered external result on readback', async () => {
    const original = fs.closeSync;
    let calls = 0;
    jest.spyOn(fs, 'closeSync').mockImplementation((fd) => {
      original(fd);
      const target = path.join(envelope.resultDirectory, 'result.json');
      if (fs.existsSync(target) && calls++ === 0) fs.appendFileSync(target, ' ');
    });
    expect((await runInspectionOperator(save(), environment, [])).status).toBe('UNVERIFIED');
  });
  it.each(['grantId', 'grantDigest', 'packageDigest', 'contractDigest', 'entries'])(
    'rejects manifest %s mismatch',
    async (field) => {
      const manifest = path.join(envelope.request.package.evidenceDirectory, 'manifest.json');
      const data = JSON.parse(fs.readFileSync(manifest, 'utf8')) as Record<string, unknown>;
      data[field] = field === 'entries' ? [{ id: 'Q01' }] : 'wrong';
      fs.writeFileSync(manifest, JSON.stringify(data));
      expect((await runInspectionOperator(save(), environment, [])).status).toBe('UNVERIFIED');
    },
  );
  it.each(['open', 'write', 'fsync', 'close'] as const)(
    'external result %s failure cannot produce success',
    async (operation) => {
      const args = save();
      const open = fs.openSync;
      const write = fs.writeFileSync;
      const sync = fs.fsyncSync;
      const close = fs.closeSync;
      let target = -1;
      jest.spyOn(fs, 'openSync').mockImplementation((...params) => {
        const isResult = String(params[0]).endsWith('result.json');
        if (isResult && operation === 'open') throw Error('offline-secret');
        const fd = open(...params);
        if (isResult) target = fd;
        return fd;
      });
      jest.spyOn(fs, 'writeFileSync').mockImplementation((...params) => {
        if (params[0] === target && operation === 'write') throw Error('offline-secret');
        return write(...params);
      });
      jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
        if (fd === target && operation === 'fsync') throw Error('offline-secret');
        return sync(fd);
      });
      jest.spyOn(fs, 'closeSync').mockImplementation((fd) => {
        close(fd);
        if (fd === target && operation === 'close') throw Error('offline-secret');
      });
      const output = await runInspectionOperator(args, environment, []);
      expect(output).toEqual({ status: 'UNVERIFIED', exitCode: 2, retentionSha256: null });
      expect(collector.inspectDevelopment).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(path.join(envelope.resultDirectory, 'started.json'))).toBe(true);
    },
  );
});
