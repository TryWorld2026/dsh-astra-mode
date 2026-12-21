import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AstraConfig, ManagedGoalRecord } from '../shared/types.ts';
import { RECORD_SCHEMA } from '../shared/types.ts';
import { DEFAULT_CONFIG, isRecord, normalizeConfig } from '../shared/defaults.ts';

export interface StoreLike {
  readConfig(): AstraConfig;
  writeConfig(config: AstraConfig): void;
  readRecord(sessionId: string): ManagedGoalRecord | null;
  listRecords(): ManagedGoalRecord[];
  writeRecord(record: ManagedGoalRecord): void;
  deleteRecord(sessionId: string): void;
  readGoalMarker(sessionId: string): { goalId: string } | null;
  listGoalMarkers(): Array<{ sessionId: string; goalId: string }>;
}

type GoalMarker = { goalId: string };
type LoadedRecord = { record: ManagedGoalRecord; migrated: boolean };

const PHASES = new Set([
  'running',
  'paused',
  'complete-verified',
  'complete-by-human',
  'complete-unverified',
  'blocked',
]);

function hasValidRecordBase(v: unknown, sessionId: string): v is Record<string, any> {
  if (!isRecord(v)) return false;
  if (v.sessionId !== sessionId) return false;
  if (typeof v.goalId !== 'string' || v.goalId === '') return false;
  if (typeof v.objective !== 'string') return false;
  if (typeof v.phase !== 'string' || !PHASES.has(v.phase)) return false;
  if (typeof v.createdAt !== 'number' || typeof v.updatedAt !== 'number') return false;
  if (v.armedAt !== null && typeof v.armedAt !== 'number') return false;
  if (typeof v.maxWallMinutes !== 'number' || typeof v.maxStallRounds !== 'number' || typeof v.maxGoalRounds !== 'number') return false;
  if (!isRecord(v.progress) || typeof v.progress.round !== 'number' || typeof v.progress.hadProgressThisRound !== 'boolean' || typeof v.progress.stallRounds !== 'number') return false;
  if (typeof v.verifyFailures !== 'number') return false;
  if (v.verifiedBy !== null && v.verifiedBy !== 'gate' && v.verifiedBy !== 'human') return false;
  if (v.verify !== null) {
    if (!isRecord(v.verify) || typeof v.verify.command !== 'string' || typeof v.verify.timeoutMs !== 'number') return false;
  }
  if (v.pauseReason !== null && !isRecord(v.pauseReason)) return false;
  if (v.lastVerify !== null && !isRecord(v.lastVerify)) return false;
  if (v.baseline !== undefined && v.baseline !== null) {
    if (!isRecord(v.baseline)) return false;
    if (typeof v.baseline.capturedAt !== 'number' || typeof v.baseline.workdir !== 'string') return false;
    if (v.baseline.gitHead !== null && typeof v.baseline.gitHead !== 'string') return false;
    if (!isRecord(v.baseline.files)) return false;
    const entries = Object.entries(v.baseline.files);
    if (entries.length > 5_000) return false;
    if (entries.some(([, hash]) => typeof hash !== 'string')) return false;
  }
  if (v.workspace !== undefined && v.workspace !== null) {
    if (!isRecord(v.workspace)) return false;
    if (typeof v.workspace.available !== 'boolean' || typeof v.workspace.capturedAt !== 'number') return false;
    if (v.workspace.repoRoot !== undefined && typeof v.workspace.repoRoot !== 'string') return false;
    if (v.workspace.workdirPrefix !== undefined && typeof v.workspace.workdirPrefix !== 'string') return false;
    if (v.workspace.head !== undefined && v.workspace.head !== null && typeof v.workspace.head !== 'string') return false;
    if (v.workspace.tree !== undefined && typeof v.workspace.tree !== 'string') return false;
    if (v.workspace.commit !== undefined && typeof v.workspace.commit !== 'string') return false;
    if (v.workspace.reason !== undefined && typeof v.workspace.reason !== 'string') return false;
  }
  return true;
}

function isValidRecord(v: unknown, sessionId: string): v is ManagedGoalRecord {
  if (!hasValidRecordBase(v, sessionId)) return false;
  return v.schema === RECORD_SCHEMA
    && typeof v.maxVerifyFailures === 'number'
    && typeof v.consecutiveVerifyFailures === 'number'
    && (v.baseline === null || isRecord(v.baseline))
    && (v.workspace === null || isRecord(v.workspace));
}

/**
 * Upgrade a 0.1.x (schema 1) record in place of the old file format.
 * Existing failures remain visible in `verifyFailures`; only the new streak starts at zero.
 */
function upgradeRecord(v: unknown, sessionId: string, defaultMaxVerifyFailures: number): ManagedGoalRecord | null {
  if (!hasValidRecordBase(v, sessionId)) return null;
  if (v.schema === RECORD_SCHEMA) return isValidRecord(v, sessionId) ? v : null;
  if (v.schema === 3) {
    return { ...(v as ManagedGoalRecord), schema: RECORD_SCHEMA, workspace: null };
  }
  if (v.schema === 2) {
    return { ...(v as ManagedGoalRecord), schema: RECORD_SCHEMA, baseline: null, workspace: null };
  }
  if (v.schema === 1) {
    const legacy = v as Omit<ManagedGoalRecord, 'schema' | 'maxVerifyFailures' | 'consecutiveVerifyFailures' | 'baseline' | 'workspace'>;
    return {
      ...legacy,
      schema: RECORD_SCHEMA,
      maxVerifyFailures: defaultMaxVerifyFailures,
      consecutiveVerifyFailures: 0,
      baseline: null,
      workspace: null,
    };
  }
  return null;
}

/**
 * File-backed store: one JSON file per session plus config.json, written atomically (tmp + rename).
 * Corrupted files are moved aside so a bad write can never brick the plugin or a session.
 */
export class FileStore implements StoreLike {
  readonly dir: string;
  readonly recordsDir: string;
  private readonly configPath: string;
  private readonly markerPath: string;
  private readonly now: () => number;

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir;
    this.recordsDir = join(dir, 'records');
    this.configPath = join(dir, 'config.json');
    this.markerPath = join(dir, 'managed-goals.json');
    this.now = now;
  }

  private ensureDirs(): void {
    mkdirSync(this.recordsDir, { recursive: true });
  }

  private atomicWrite(path: string, data: string): void {
    this.ensureDirs();
    const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, data, 'utf8');
    renameSync(tmp, path);
  }

  private quarantine(path: string): void {
    try {
      if (existsSync(path)) renameSync(path, `${path}.corrupt-${this.now()}`);
    } catch {
      /* best effort */
    }
  }

  private recordPath(sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 160);
    return join(this.recordsDir, `${safe}.json`);
  }

  private backupPath(sessionId: string): string {
    return `${this.recordPath(sessionId)}.bak`;
  }

  /** Ownership index: survives record loss so a missing record still pauses its native goal. */
  private readMarkerIndex(): Record<string, GoalMarker> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.markerPath, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.quarantine(this.markerPath);
      return {};
    }
    const index: Record<string, GoalMarker> = {};
    if (isRecord(parsed)) {
      for (const [sid, value] of Object.entries(parsed)) {
        if (isRecord(value) && typeof value.goalId === 'string' && value.goalId !== '') {
          index[sid] = { goalId: value.goalId };
        }
      }
    }
    return index;
  }

  private setGoalMarker(sessionId: string, goalId: string): void {
    const index = this.readMarkerIndex();
    if (index[sessionId]?.goalId === goalId) return;
    index[sessionId] = { goalId };
    this.atomicWrite(this.markerPath, JSON.stringify(index, null, 2));
  }

  private deleteGoalMarker(sessionId: string): void {
    const index = this.readMarkerIndex();
    if (!(sessionId in index)) return;
    delete index[sessionId];
    this.atomicWrite(this.markerPath, JSON.stringify(index, null, 2));
  }

  readGoalMarker(sessionId: string): { goalId: string } | null {
    const marker = this.readMarkerIndex()[sessionId];
    return marker ? { goalId: marker.goalId } : null;
  }

  listGoalMarkers(): Array<{ sessionId: string; goalId: string }> {
    return Object.entries(this.readMarkerIndex()).map(([sessionId, marker]) => ({ sessionId, goalId: marker.goalId }));
  }

  private loadRecordFile(path: string, sessionId: string): LoadedRecord | null {
    let raw: string;
    try {
      raw = readFileSync(path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.quarantine(path);
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.quarantine(path);
      return null;
    }
    const maxVerifyFailures = parsed && isRecord(parsed) && parsed.schema === 1
      ? this.readConfig().defaultMaxVerifyFailures
      : DEFAULT_CONFIG.defaultMaxVerifyFailures;
    const upgraded = upgradeRecord(parsed, sessionId, maxVerifyFailures);
    if (!upgraded) {
      this.quarantine(path);
      return null;
    }
    return { record: upgraded, migrated: upgraded !== parsed };
  }

  private persistMigrated(path: string, loaded: LoadedRecord): ManagedGoalRecord {
    if (loaded.migrated) {
      try {
        const data = JSON.stringify(loaded.record, null, 2);
        this.atomicWrite(path, data);
        this.atomicWrite(`${path}.bak`, data);
      } catch {
        /* The migrated record is still usable in memory; retry persistence on the next write. */
      }
    }
    return loaded.record;
  }

  readConfig(): AstraConfig {
    try {
      const raw = readFileSync(this.configPath, 'utf8');
      return normalizeConfig(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.quarantine(this.configPath);
      return normalizeConfig({});
    }
  }

  writeConfig(config: AstraConfig): void {
    this.atomicWrite(this.configPath, JSON.stringify(config, null, 2));
  }

  readRecord(sessionId: string): ManagedGoalRecord | null {
    const path = this.recordPath(sessionId);
    const main = this.loadRecordFile(path, sessionId);
    if (main) return this.persistMigrated(path, main);

    // The primary record is missing or unusable (a corrupt file was quarantined above):
    // recover from the backup copy. A failed recovery keeps the ownership marker intact.
    const backup = this.loadRecordFile(this.backupPath(sessionId), sessionId);
    if (!backup) return null;
    try {
      this.atomicWrite(path, JSON.stringify(backup.record, null, 2));
    } catch {
      /* The recovered record is still usable in memory; the next write restores the primary file. */
    }
    return backup.record;
  }

  listRecords(): ManagedGoalRecord[] {
    const records: ManagedGoalRecord[] = [];
    let names: string[];
    try {
      names = readdirSync(this.recordsDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return records;
      throw err;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const parsed: unknown = JSON.parse(readFileSync(join(this.recordsDir, name), 'utf8'));
        if (!isRecord(parsed) || typeof parsed.sessionId !== 'string') continue;
        const maxVerifyFailures = parsed.schema === 1
          ? this.readConfig().defaultMaxVerifyFailures
          : DEFAULT_CONFIG.defaultMaxVerifyFailures;
        const upgraded = upgradeRecord(parsed, parsed.sessionId, maxVerifyFailures);
        if (upgraded) records.push(upgraded);
      } catch {
        /* unreadable records are quarantined when their session is first accessed */
      }
    }
    return records;
  }

  writeRecord(record: ManagedGoalRecord): void {
    const data = JSON.stringify(record, null, 2);
    this.atomicWrite(this.recordPath(record.sessionId), data);
    this.atomicWrite(this.backupPath(record.sessionId), data);
    this.setGoalMarker(record.sessionId, record.goalId);
  }

  deleteRecord(sessionId: string): void {
    for (const path of [this.recordPath(sessionId), this.backupPath(sessionId)]) {
      try {
        unlinkSync(path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    this.deleteGoalMarker(sessionId);
  }
}

/** In-memory store used by tests and as a fallback when no data directory is available. */
export class MemoryStore implements StoreLike {
  private config: AstraConfig;
  private readonly records = new Map<string, ManagedGoalRecord>();
  private readonly markers = new Map<string, GoalMarker>();
  constructor(config?: Partial<AstraConfig>) {
    this.config = normalizeConfig(config ?? {});
  }
  readConfig(): AstraConfig {
    return { ...this.config, progressTools: [...this.config.progressTools] };
  }
  writeConfig(config: AstraConfig): void {
    this.config = { ...config, progressTools: [...config.progressTools] };
  }
  readRecord(sessionId: string): ManagedGoalRecord | null {
    const rec = this.records.get(sessionId);
    return rec ? structuredClone(rec) : null;
  }
  listRecords(): ManagedGoalRecord[] {
    return [...this.records.values()].map(rec => structuredClone(rec));
  }
  writeRecord(record: ManagedGoalRecord): void {
    this.records.set(record.sessionId, structuredClone(record));
    this.markers.set(record.sessionId, { goalId: record.goalId });
  }
  deleteRecord(sessionId: string): void {
    this.records.delete(sessionId);
    this.markers.delete(sessionId);
  }
  readGoalMarker(sessionId: string): { goalId: string } | null {
    const marker = this.markers.get(sessionId);
    return marker ? { goalId: marker.goalId } : null;
  }
  listGoalMarkers(): Array<{ sessionId: string; goalId: string }> {
    return [...this.markers.entries()].map(([sessionId, marker]) => ({ sessionId, goalId: marker.goalId }));
  }
}
