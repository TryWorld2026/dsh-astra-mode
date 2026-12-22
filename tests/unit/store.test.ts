import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore, MemoryStore } from '../../src/host/store.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/defaults.ts';
import type { ManagedGoalRecord } from '../../src/shared/types.ts';

function sampleRecord(sid = 'session-1'): ManagedGoalRecord {
  return {
    schema: 4,
    sessionId: sid,
    goalId: 'goal-1',
    objective: 'ship it',
    verify: { command: 'npm test', timeoutMs: 600_000 },
    baseline: { capturedAt: 1_700_000_000_000, workdir: 'C:/repo', gitHead: null, files: { 'tests/a.test.ts': 'abc' } },
    workspace: { available: true, capturedAt: 1_700_000_000_000, repoRoot: 'C:/repo', workdirPrefix: '.', head: 'abc', tree: 'def', commit: 'ghi' },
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
    expect(store.listRecords()).toHaveLength(1);
    expect(store.listRecords()[0]?.sessionId).toBe('session-1');
    expect(store.readGoalMarker('session-1')).toEqual({ goalId: 'goal-1' });
    expect(store.readGoalMarker('missing')).toBeNull();
    expect(store.listGoalMarkers()).toEqual([{ sessionId: 'session-1', goalId: 'goal-1' }]);
    const marker = store.readGoalMarker('session-1')!;
    marker.goalId = 'mutated';
    expect(store.readGoalMarker('session-1')?.goalId).toBe('goal-1');
    store.deleteRecord('session-1');
    expect(store.listRecords()).toHaveLength(0);
    expect(store.readRecord('session-1')).toBeNull();
    expect(store.readGoalMarker('session-1')).toBeNull();
    expect(store.listGoalMarkers()).toEqual([]);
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
    expect(readdirSync(join(dir, 'records')).filter(f => !f.endsWith('.tmp'))).toHaveLength(2);
    expect(existsSync(join(dir, 'records', 'session_with_weird_chars.json.bak'))).toBe(true);
    store.deleteRecord('session/with:weird*chars');
    expect(store.readRecord('session/with:weird*chars')).toBeNull();
    expect(readdirSync(join(dir, 'records')).filter(f => !f.endsWith('.tmp'))).toHaveLength(0);
    expect(() => store.deleteRecord('does-not-exist')).not.toThrow();
  });

  it('recovers a corrupt primary record from the backup copy and rewrites the primary file', () => {
    const store = new FileStore(dir, () => 555);
    store.writeRecord(sampleRecord());
    const primary = join(dir, 'records', 'session-1.json');
    writeFileSync(primary, '{broken', 'utf8');

    const recovered = new FileStore(dir, () => 556).readRecord('session-1');
    expect(recovered).toMatchObject({ schema: 4, sessionId: 'session-1', goalId: 'goal-1', phase: 'running', verifyFailures: 1 });
    expect(JSON.parse(readFileSync(primary, 'utf8')).goalId).toBe('goal-1');
    expect(readdirSync(join(dir, 'records')).some(n => n.startsWith('session-1.json.corrupt-'))).toBe(true);
    expect(new FileStore(dir).readGoalMarker('session-1')).toEqual({ goalId: 'goal-1' });
  });

  it('restores a deleted primary record from the backup copy', () => {
    const store = new FileStore(dir);
    store.writeRecord(sampleRecord());
    const primary = join(dir, 'records', 'session-1.json');
    rmSync(primary);
    expect(store.readRecord('session-1')).toMatchObject({ goalId: 'goal-1', phase: 'running' });
    expect(existsSync(primary)).toBe(true);
    expect(store.readRecord('session-1')).toMatchObject({ goalId: 'goal-1' });
  });

  it('returns null but keeps the ownership marker when primary and backup are both unusable', () => {
    const store = new FileStore(dir, () => 999);
    store.writeRecord(sampleRecord());
    const primary = join(dir, 'records', 'session-1.json');
    writeFileSync(primary, '{broken', 'utf8');
    writeFileSync(`${primary}.bak`, JSON.stringify({ schema: 99, sessionId: 'session-1', goalId: 'goal-1' }), 'utf8');

    expect(new FileStore(dir, () => 1000).readRecord('session-1')).toBeNull();
    expect(existsSync(primary)).toBe(false);
    const fresh = new FileStore(dir);
    expect(fresh.readGoalMarker('session-1')).toEqual({ goalId: 'goal-1' });
    expect(fresh.listGoalMarkers()).toEqual([{ sessionId: 'session-1', goalId: 'goal-1' }]);
    expect(fresh.listRecords()).toEqual([]);
  });

  it('deleteRecord removes the record, the backup copy and the ownership marker', () => {
    const store = new FileStore(dir);
    store.writeRecord(sampleRecord('session-1'));
    store.writeRecord(sampleRecord('session-2'));
    expect(store.listGoalMarkers()).toEqual([
      { sessionId: 'session-1', goalId: 'goal-1' },
      { sessionId: 'session-2', goalId: 'goal-1' },
    ]);

    store.deleteRecord('session-1');
    expect(existsSync(join(dir, 'records', 'session-1.json'))).toBe(false);
    expect(existsSync(join(dir, 'records', 'session-1.json.bak'))).toBe(false);
    expect(store.readGoalMarker('session-1')).toBeNull();
    expect(store.readRecord('session-1')).toBeNull();
    expect(store.listGoalMarkers()).toEqual([{ sessionId: 'session-2', goalId: 'goal-1' }]);
    expect(store.readRecord('session-2')?.goalId).toBe('goal-1');
  });

  it('replaces the ownership marker when the session starts a new goal and quarantines a corrupt index', () => {
    const store = new FileStore(dir, () => 31337);
    store.writeRecord(sampleRecord('session-1'));
    store.writeRecord({ ...sampleRecord('session-1'), goalId: 'goal-2' });
    expect(new FileStore(dir).listGoalMarkers()).toEqual([{ sessionId: 'session-1', goalId: 'goal-2' }]);

    writeFileSync(join(dir, 'managed-goals.json'), 'not json', 'utf8');
    expect(new FileStore(dir, () => 31338).listGoalMarkers()).toEqual([]);
    expect(readdirSync(dir).some(n => n.startsWith('managed-goals.json.corrupt-'))).toBe(true);
    expect(new FileStore(dir).readRecord('session-1')?.goalId).toBe('goal-2');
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
    const rec = { ...sampleRecord(), schema: 99 } as unknown as ManagedGoalRecord;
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
      schema: 4,
      goalId: 'goal-1',
      verifyFailures: 1,
      consecutiveVerifyFailures: 0,
      maxVerifyFailures: 2,
      baseline: null,
      workspace: null,
    });
    const persisted = JSON.parse(readFileSync(join(dir, 'records', 'session-1.json'), 'utf8'));
    expect(persisted).toMatchObject({ schema: 4, maxVerifyFailures: 2, consecutiveVerifyFailures: 0, baseline: null, workspace: null });
    expect(readdirSync(join(dir, 'records')).some(name => name.includes('.corrupt-'))).toBe(false);
    expect(readdirSync(join(dir, 'records')).some(name => name.endsWith('.tmp'))).toBe(false);
    expect(new FileStore(dir).readRecord('session-1')?.schema).toBe(4);
    expect(existsSync(join(dir, 'records', 'session-1.json.bak'))).toBe(true);
  });

  it('migrates schema 2 and 3 records to schema 4 and lists them', () => {
    const store = new FileStore(dir);
    const legacy2 = sampleRecord() as any;
    legacy2.schema = 2;
    delete legacy2.baseline;
    delete legacy2.workspace;
    mkdirSync(join(dir, 'records'), { recursive: true });
    writeFileSync(join(dir, 'records', 'session-1.json'), JSON.stringify(legacy2), 'utf8');
    const loaded2 = store.readRecord('session-1');
    expect(loaded2).toMatchObject({ schema: 4, goalId: 'goal-1', baseline: null, workspace: null, maxVerifyFailures: 3 });
    expect(store.listRecords()).toHaveLength(1);

    const legacy3 = sampleRecord('session-3') as any;
    legacy3.schema = 3;
    delete legacy3.workspace;
    writeFileSync(join(dir, 'records', 'session-3.json'), JSON.stringify(legacy3), 'utf8');
    const loaded3 = store.readRecord('session-3');
    expect(loaded3).toMatchObject({ schema: 4, goalId: 'goal-1', workspace: null });
    expect(loaded3?.baseline?.workdir).toBe('C:/repo');
    expect(JSON.parse(readFileSync(join(dir, 'records', 'session-1.json'), 'utf8')).schema).toBe(4);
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
