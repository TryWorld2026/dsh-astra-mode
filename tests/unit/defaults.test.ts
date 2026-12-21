import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  ValidationError,
  applyConfigPatch,
  clampInt,
  normalizeArm,
  normalizeConfig,
} from '../../src/shared/defaults.ts';

describe('normalizeConfig', () => {
  it('returns the documented defaults for garbage input', () => {
    expect(normalizeConfig(undefined)).toEqual(DEFAULT_CONFIG);
    expect(normalizeConfig('nope')).toEqual(DEFAULT_CONFIG);
    expect(normalizeConfig([1, 2, 3])).toEqual(DEFAULT_CONFIG);
  });

  it('clamps numeric fields into their legal ranges', () => {
    const low = normalizeConfig({ defaultMaxWallMinutes: -5, defaultMaxStallRounds: -1, defaultMaxGoalRounds: 0, defaultMaxVerifyFailures: -2, verifyTimeoutMs: 10, verifyOutputTailChars: 1 });
    expect(low.defaultMaxWallMinutes).toBe(0);
    expect(low.defaultMaxStallRounds).toBe(0);
    expect(low.defaultMaxGoalRounds).toBe(1);
    expect(low.defaultMaxVerifyFailures).toBe(0);
    expect(low.verifyTimeoutMs).toBe(5_000);
    expect(low.verifyOutputTailChars).toBe(200);

    const high = normalizeConfig({ defaultMaxWallMinutes: 99_999, defaultMaxStallRounds: 500, defaultMaxGoalRounds: 10_000, defaultMaxVerifyFailures: 999, verifyTimeoutMs: 99_999_999, verifyOutputTailChars: 1_000_000 });
    expect(high.defaultMaxWallMinutes).toBe(1_440);
    expect(high.defaultMaxStallRounds).toBe(50);
    expect(high.defaultMaxGoalRounds).toBe(256);
    expect(high.defaultMaxVerifyFailures).toBe(20);
    expect(high.verifyTimeoutMs).toBe(3_600_000);
    expect(high.verifyOutputTailChars).toBe(20_000);
  });

  it('rounds fractional numbers and falls back on non-numeric values', () => {
    expect(clampInt(12.6, 1, 0, 100)).toBe(13);
    expect(clampInt('42', 7, 0, 100)).toBe(7);
    expect(clampInt(Number.NaN, 7, 0, 100)).toBe(7);
    expect(clampInt(Number.POSITIVE_INFINITY, 7, 0, 100)).toBe(7);
    const cfg = normalizeConfig({ defaultMaxWallMinutes: 'abc', defaultMaxGoalRounds: null, promptHint: 'yes' });
    expect(cfg.defaultMaxWallMinutes).toBe(DEFAULT_CONFIG.defaultMaxWallMinutes);
    expect(cfg.defaultMaxGoalRounds).toBe(DEFAULT_CONFIG.defaultMaxGoalRounds);
    expect(cfg.promptHint).toBe(true);
  });

  it('normalises, deduplicates and caps progressTools', () => {
    const cfg = normalizeConfig({ progressTools: [' write ', 'edit', 'write', '', 42, null, 'apply_patch'] });
    expect(cfg.progressTools).toEqual(['write', 'edit', 'apply_patch']);
    const many = Array.from({ length: 100 }, (_, i) => `tool_${i}`);
    expect(normalizeConfig({ progressTools: many }).progressTools).toHaveLength(32);
    // Non-array keeps the base value.
    expect(normalizeConfig({ progressTools: 'write' }, { ...DEFAULT_CONFIG, progressTools: ['x'] }).progressTools).toEqual(['x']);
  });
});

describe('applyConfigPatch', () => {
  it('applies only editable keys and ignores ceilings', () => {
    const next = applyConfigPatch(DEFAULT_CONFIG, {
      defaultMaxWallMinutes: 15,
      defaultMaxGoalRounds: 999,
      maxWallMinutesCeil: 5,
      maxVerifyFailuresCeil: 1,
      verifyTimeoutCeilMs: 1,
      unknown: true,
    });
    expect(next.defaultMaxWallMinutes).toBe(15);
    expect(next.defaultMaxGoalRounds).toBe(256);
    expect(next.maxWallMinutesCeil).toBe(DEFAULT_CONFIG.maxWallMinutesCeil);
    expect(next.maxVerifyFailuresCeil).toBe(20);
    expect(next.verifyTimeoutCeilMs).toBe(DEFAULT_CONFIG.verifyTimeoutCeilMs);
    expect('unknown' in next).toBe(false);
  });

  it('keeps current values when a patch value is invalid', () => {
    const current = { ...DEFAULT_CONFIG, defaultMaxWallMinutes: 20, progressTools: ['write'] };
    const next = applyConfigPatch(current, { defaultMaxWallMinutes: 'oops', promptHint: false });
    expect(next.defaultMaxWallMinutes).toBe(20);
    expect(next.promptHint).toBe(false);
    expect(next.progressTools).toEqual(['write']);
  });

  it('treats a non-object patch as empty', () => {
    const current = { ...DEFAULT_CONFIG, defaultMaxWallMinutes: 20 };
    expect(applyConfigPatch(current, null)).toEqual(current);
    expect(applyConfigPatch(current, 42)).toEqual(current);
  });
});

describe('normalizeArm', () => {
  it('trims the objective and uses plugin defaults', () => {
    const norm = normalizeArm({ objective: '  ship the release  ' } as never, DEFAULT_CONFIG);
    expect(norm).toEqual({
      objective: 'ship the release',
      verify: null,
      maxWallMinutes: 90,
      maxStallRounds: 3,
      maxGoalRounds: 64,
      maxVerifyFailures: 3,
    });
  });

  it('rejects an empty objective', () => {
    expect(() => normalizeArm({ objective: '   ' } as never, DEFAULT_CONFIG)).toThrow(ValidationError);
    expect(() => normalizeArm({} as never, DEFAULT_CONFIG)).toThrow(/objective/);
    expect(() => normalizeArm({ objective: 'x'.repeat(8_001) } as never, DEFAULT_CONFIG)).toThrow(/longer/);
  });

  it('builds a verify config and clamps its timeout', () => {
    const norm = normalizeArm({ objective: 'fix', verifyCommand: '  npm test  ', verifyTimeoutMs: 1 } as never, DEFAULT_CONFIG);
    expect(norm.verify).toEqual({ command: 'npm test', timeoutMs: 5_000 });
    const big = normalizeArm({ objective: 'fix', verifyCommand: 'npm test', verifyTimeoutMs: 123_456_789 } as never, DEFAULT_CONFIG);
    expect(big.verify).toEqual({ command: 'npm test', timeoutMs: 3_600_000 });
    const fallback = normalizeArm({ objective: 'fix', verifyCommand: 'npm test', verifyTimeoutMs: 'soon' } as never, DEFAULT_CONFIG);
    expect(fallback.verify?.timeoutMs).toBe(600_000);
  });

  it('treats a blank command as no gate and rejects multi-line commands', () => {
    expect(normalizeArm({ objective: 'fix', verifyCommand: '   ' } as never, DEFAULT_CONFIG).verify).toBeNull();
    expect(() => normalizeArm({ objective: 'fix', verifyCommand: 'npm test\nrm -rf /' } as never, DEFAULT_CONFIG)).toThrow(/single line/);
    expect(() => normalizeArm({ objective: 'fix', verifyCommand: 'echo hi\r\necho bye' } as never, DEFAULT_CONFIG)).toThrow(/single line/);
    expect(() => normalizeArm({ objective: 'fix', verifyCommand: 'x'.repeat(4_001) } as never, DEFAULT_CONFIG)).toThrow(/longer/);
  });

  it('clamps per-goal brakes', () => {
    const zero = normalizeArm({ objective: 'x', maxWallMinutes: -1, maxStallRounds: -3, maxGoalRounds: 0, maxVerifyFailures: -4 } as never, DEFAULT_CONFIG);
    expect(zero.maxWallMinutes).toBe(0);
    expect(zero.maxStallRounds).toBe(0);
    expect(zero.maxGoalRounds).toBe(1);
    expect(zero.maxVerifyFailures).toBe(0);
    const high = normalizeArm({ objective: 'x', maxWallMinutes: 5_000, maxStallRounds: 5_000, maxGoalRounds: 5_000, maxVerifyFailures: 5_000 } as never, DEFAULT_CONFIG);
    expect(high.maxWallMinutes).toBe(1_440);
    expect(high.maxStallRounds).toBe(50);
    expect(high.maxGoalRounds).toBe(256);
    expect(high.maxVerifyFailures).toBe(20);
  });
});
