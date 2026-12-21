import type {
  ArmInput,
  AstraConfig,
  ConfigUpdate,
  VerifyConfig,
} from './types.ts';

export const DEFAULT_CONFIG: AstraConfig = {
  defaultMaxWallMinutes: 90,
  defaultMaxStallRounds: 3,
  defaultMaxGoalRounds: 64,
  defaultMaxVerifyFailures: 3,
  defaultVerifyCommand: '',
  verifyTimeoutMs: 600_000,
  verifyOutputTailChars: 2_000,
  progressTools: ['write', 'edit', 'apply_patch', 'str_replace_editor'],
  promptHint: true,
  maxWallMinutesCeil: 1_440,
  maxStallRoundsCeil: 50,
  maxGoalRoundsCeil: 256,
  maxVerifyFailuresCeil: 20,
  verifyTimeoutCeilMs: 3_600_000,
};

export const VERIFY_MIN_TIMEOUT_MS = 5_000;
export const TAIL_MIN_CHARS = 200;
export const TAIL_MAX_CHARS = 20_000;

function normalizeDefaultVerifyCommand(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const singleLine = value.replace(/[\r\n]+/g, ' ').trim();
  return singleLine.length > 4_000 ? singleLine.slice(0, 4_000) : singleLine;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Accepts anything (saved config, partial patch) and returns a complete, clamped config. */
export function normalizeConfig(raw: unknown, base: AstraConfig = DEFAULT_CONFIG): AstraConfig {
  const r = isRecord(raw) ? raw : {};
  const ceilings = {
    maxWallMinutesCeil: DEFAULT_CONFIG.maxWallMinutesCeil,
    maxStallRoundsCeil: DEFAULT_CONFIG.maxStallRoundsCeil,
    maxGoalRoundsCeil: DEFAULT_CONFIG.maxGoalRoundsCeil,
    maxVerifyFailuresCeil: DEFAULT_CONFIG.maxVerifyFailuresCeil,
    verifyTimeoutCeilMs: DEFAULT_CONFIG.verifyTimeoutCeilMs,
  };
  const tools = Array.isArray(r.progressTools)
    ? r.progressTools.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim())
    : base.progressTools;
  return {
    ...ceilings,
    defaultMaxWallMinutes: clampInt(r.defaultMaxWallMinutes, base.defaultMaxWallMinutes, 0, ceilings.maxWallMinutesCeil),
    defaultMaxStallRounds: clampInt(r.defaultMaxStallRounds, base.defaultMaxStallRounds, 0, ceilings.maxStallRoundsCeil),
    defaultMaxGoalRounds: clampInt(r.defaultMaxGoalRounds, base.defaultMaxGoalRounds, 1, ceilings.maxGoalRoundsCeil),
    defaultMaxVerifyFailures: clampInt(r.defaultMaxVerifyFailures, base.defaultMaxVerifyFailures, 0, ceilings.maxVerifyFailuresCeil),
    defaultVerifyCommand: normalizeDefaultVerifyCommand(r.defaultVerifyCommand, base.defaultVerifyCommand),
    verifyTimeoutMs: clampInt(r.verifyTimeoutMs, base.verifyTimeoutMs, VERIFY_MIN_TIMEOUT_MS, ceilings.verifyTimeoutCeilMs),
    verifyOutputTailChars: clampInt(r.verifyOutputTailChars, base.verifyOutputTailChars, TAIL_MIN_CHARS, TAIL_MAX_CHARS),
    progressTools: [...new Set(tools)].slice(0, 32),
    promptHint: typeof r.promptHint === 'boolean' ? r.promptHint : base.promptHint,
  };
}

const EDITABLE_KEYS = [
  'defaultMaxWallMinutes',
  'defaultMaxStallRounds',
  'defaultMaxGoalRounds',
  'defaultMaxVerifyFailures',
  'defaultVerifyCommand',
  'verifyTimeoutMs',
  'verifyOutputTailChars',
  'progressTools',
  'promptHint',
] as const;

/** Applies only the user-editable keys of a patch on top of the current config. */
export function applyConfigPatch(current: AstraConfig, patch: unknown): AstraConfig {
  if (!isRecord(patch)) return normalizeConfig({}, current);
  const next: Record<string, unknown> = { ...current };
  for (const key of EDITABLE_KEYS) {
    if (key in patch) next[key] = patch[key];
  }
  return normalizeConfig(next, current);
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export interface NormalizedArm {
  objective: string;
  verify: VerifyConfig | null;
  maxWallMinutes: number;
  maxStallRounds: number;
  maxGoalRounds: number;
  maxVerifyFailures: number;
}

export const OBJECTIVE_MAX_CHARS = 8_000;
export const COMMAND_MAX_CHARS = 4_000;

/** Validates and clamps an arm request against the plugin config. Throws ValidationError. */
export function normalizeArm(input: ArmInput, config: AstraConfig): NormalizedArm {
  const objective = typeof input.objective === 'string' ? input.objective.trim() : '';
  if (objective === '') throw new ValidationError('objective must not be empty');
  if (objective.length > OBJECTIVE_MAX_CHARS) throw new ValidationError(`objective is longer than ${OBJECTIVE_MAX_CHARS} characters`);

  const command = typeof input.verifyCommand === 'string' ? input.verifyCommand.trim() : '';
  if (command.length > COMMAND_MAX_CHARS) throw new ValidationError(`verify command is longer than ${COMMAND_MAX_CHARS} characters`);
  if (/[\r\n]/.test(command)) throw new ValidationError('verify command must be a single line');

  const verify: VerifyConfig | null = command === ''
    ? null
    : {
        command,
        timeoutMs: clampInt(input.verifyTimeoutMs, config.verifyTimeoutMs, VERIFY_MIN_TIMEOUT_MS, config.verifyTimeoutCeilMs),
      };

  return {
    objective,
    verify,
    maxWallMinutes: clampInt(input.maxWallMinutes, config.defaultMaxWallMinutes, 0, config.maxWallMinutesCeil),
    maxStallRounds: clampInt(input.maxStallRounds, config.defaultMaxStallRounds, 0, config.maxStallRoundsCeil),
    maxGoalRounds: clampInt(input.maxGoalRounds, config.defaultMaxGoalRounds, 1, config.maxGoalRoundsCeil),
    maxVerifyFailures: clampInt(input.maxVerifyFailures, config.defaultMaxVerifyFailures, 0, config.maxVerifyFailuresCeil),
  };
}
