import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AstraConfig, ManagedGoalRecord } from '../shared/types.ts';
import { RECORD_SCHEMA } from '../shared/types.ts';
import { isRecord, normalizeConfig } from '../shared/defaults.ts';

export interface StoreLike {
  readConfig(): AstraConfig;
  writeConfig(config: AstraConfig): void;
  readRecord(sessionId: string): ManagedGoalRecord | null;
  writeRecord(record: ManagedGoalRecord): void;
  deleteRecord(sessionId: string): void;
}

const PHASES = new Set([
  'running',
  'paused',
  'complete-verified',
  'complete-by-human',
  'complete-unverified',
  'blocked',
]);

function isValidRecord(v: unknown, sessionId: string): v is ManagedGoalRecord {
  if (!isRecord(v)) return false;
  if (v.schema !== RECORD_SCHEMA) return false;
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
  return true;
}

/**
 * File-backed store: one JSON file per session plus config.json, written atomically (tmp + rename).
 * Corrupted files are moved aside so a bad write can never brick the plugin or a session.
 */
export class FileStore implements StoreLike {
  readonly dir: string;
  readonly recordsDir: string;
  private readonly configPath: string;
  private readonly now: () => number;

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir;
    this.recordsDir = join(dir, 'records');
    this.configPath = join(dir, 'config.json');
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.quarantine(path);
      return null;
    }
    if (!isValidRecord(parsed, sessionId)) {
      this.quarantine(path);
      return null;
    }
    return parsed;
  }

  writeRecord(record: ManagedGoalRecord): void {
    this.atomicWrite(this.recordPath(record.sessionId), JSON.stringify(record, null, 2));
  }

  deleteRecord(sessionId: string): void {
    try {
      unlinkSync(this.recordPath(sessionId));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}

/** In-memory store used by tests and as a fallback when no data directory is available. */
export class MemoryStore implements StoreLike {
  private config: AstraConfig;
  private readonly records = new Map<string, ManagedGoalRecord>();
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
  writeRecord(record: ManagedGoalRecord): void {
    this.records.set(record.sessionId, structuredClone(record));
  }
  deleteRecord(sessionId: string): void {
    this.records.delete(sessionId);
  }
}
