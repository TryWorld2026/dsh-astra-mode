import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore, MemoryStore } from '../../src/host/store.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/defaults.ts';
import type { ManagedGoalRecord } from '../../src/shared/types.ts';

function sampleRecord(sid = 'session-1'): ManagedGoalRecord {
  return {
    schema: 2,
    sessionId: sid,
    goalId: 'goal-1',
    objective: 'ship it',
    verify: { command: 'npm test', timeoutMs: 600_000 },
    maxWallMinutes: 90,
    maxStallRounds: 3,
    maxGoalRounds: 64,
    maxVerifyFailures: 3,
    phase: 'running',
    armedAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    pauseReason: null,
    progress: { round: 2, hadProgressThisRound: false, stallRounds: 1 },
    lastVerify: { at: 1_700_000_000_000, round: 2, exitCode: 1, timedOut: false, aborted: false, durationMs: 12, tail: 'boom', verdict: 'fail' },
    verifyFailures: 1,
    consecutiveVerifyFailures: 1,
    verifiedBy: null,
  };
}

describe('MemoryStore', () => {
  it('clones records and config so callers cannot mutate stored state', () => {
    const store = new MemoryStore();
    const rec = sampleRecord();
    store.writeRecord(rec);
    rec.objective = 'mutated';
    rec.progress.round = 99;
    const read = store.readRecord('session-1');
    expect(read?.objective).toBe('ship it');
    expect(read?.progress.round).toBe(2);
    read!.objective = 'changed again';
    expect(store.readRecord('session-1')?.objective).toBe('ship it');
    expect(store.readRecord('missing')).toBeNull();
    store.deleteRecord('session-1');
    expect(store.readRecord('session-1')).toBeNull();
    const cfg = store.readConfig();
    expect(cfg).toEqual(DEFAULT_CONFIG);
  });
});

describe('FileStore', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'astra-store-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips config and records through disk', () => {
    const store = new FileStore(dir);
    expect(store.readConfig()).toEqual(DEFAULT_CONFIG);
    const custom = normalizeConfig({ defaultMaxWallMinutes: 12, promptHint: false });
    store.writeConfig(custom);
    expect(new FileStore(dir).readConfig()).toEqual(custom);

    const rec = sampleRecord('session/with:weird*chars');
    store.writeRecord(rec);
    expect(new FileStore(dir).readRecord('session/with:weird*chars')).toEqual(rec);
    expect(readdirSync(join(dir, 'records')).filter(f => !f.endsWith('.tmp'))).toHaveLength(1);
    store.deleteRecord('session/with:weird*chars');
    expect(store.readRecord('session/with:weird*chars')).toBeNull();
    expect(() => store.deleteRecord('does-not-exist')).not.toThrow();
  });

  it('quarantines a corrupt config file and falls back to defaults', () => {
    const store = new FileStore(dir, () => 424242);
    writeFileSync(join(dir, 'config.json'), '{not json', 'utf8');
    expect(store.readConfig()).toEqual(DEFAULT_CONFIG);
    const names = readdirSync(dir);
    expect(names.some(n => n.startsWith('config.json.corrupt-'))).toBe(true);
  });

  it('rejects records with an invalid shape without throwing', () => {
    const store = new FileStore(dir, () => 777);
    mkdirSync(join(dir, 'records'), { recursive: true });
    const path = join(dir, 'records', 'session-9.json');
    writeFileSync(path, JSON.stringify({ schema: 2, sessionId: 'session-9', goalId: '' }), 'utf8');
    expect(store.readRecord('session-9')).toBeNull();
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(join(dir, 'records')).some(n => n.startsWith('session-9.json.corrupt-'))).toBe(true);
  });

  it('treats version-mismatched records as corrupt', () => {
    const store = new FileStore(dir, () => 888);
    const rec = { ...sampleRecord(), schema: 3 } as unknown as ManagedGoalRecord;
    store.writeRecord(rec);
    expect(store.readRecord('session-1')).toBeNull();
  });

  it('migrates schema 1 records atomically and preserves the old failure total', () => {
    const store = new FileStore(dir);
    store.writeConfig(normalizeConfig({ defaultMaxVerifyFailures: 2 }));
    const legacy = sampleRecord() as any;
    delete legacy.maxVerifyFailures;
    delete legacy.consecutiveVerifyFailures;
    legacy.schema = 1;
    mkdirSync(join(dir, 'records'), { recursive: true });
    writeFileSync(join(dir, 'records', 'session-1.json'), JSON.stringify(legacy), 'utf8');

    const loaded = store.readRecord('session-1');
    expect(loaded).toMatchObject({
      schema: 2,
      goalId: 'goal-1',
      verifyFailures: 1,
      consecutiveVerifyFailures: 0,
      maxVerifyFailures: 2,
    });
    const persisted = JSON.parse(readFileSync(join(dir, 'records', 'session-1.json'), 'utf8'));
    expect(persisted).toMatchObject({ schema: 2, maxVerifyFailures: 2, consecutiveVerifyFailures: 0 });
    expect(readdirSync(join(dir, 'records')).some(name => name.includes('.corrupt-'))).toBe(false);
    expect(readdirSync(join(dir, 'records')).some(name => name.endsWith('.tmp'))).toBe(false);
  });

  it('writes atomically leaving no temp files behind', () => {
    const store = new FileStore(dir);
    store.writeConfig(DEFAULT_CONFIG);
    store.writeRecord(sampleRecord());
    const all = [...readdirSync(dir), ...readdirSync(join(dir, 'records'))];
    expect(all.some(n => n.endsWith('.tmp'))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'records', 'session-1.json'), 'utf8')).goalId).toBe('goal-1');
  });
});
