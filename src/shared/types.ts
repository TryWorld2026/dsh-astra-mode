export const PLUGIN_ID = 'dsh-astra-mode';
export const API_PREFIX = '/api/plugins/astra-mode';
export const VERSION = '0.2.1';
export const RECORD_SCHEMA = 2;

/** Lifecycle of a goal that was armed through Astra Mode. The real phase always lives in DSH goals; this mirrors it. */
export type AstraPhase =
  | 'running'
  | 'paused'
  | 'complete-verified'
  | 'complete-by-human'
  | 'complete-unverified'
  | 'blocked';

export type PauseCode = 'wall-time' | 'stall' | 'verify-failures' | 'user' | 'host' | 'external';

export interface PauseReason {
  code: PauseCode;
  at: number;
  minutes?: number;
  stallRounds?: number;
  failures?: number;
  limit?: number;
}

export interface VerifyConfig {
  command: string;
  timeoutMs: number;
}

export interface VerifyRecord {
  at: number;
  round: number;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  tail: string;
  verdict: 'pass' | 'fail';
  error?: string;
}

export interface ProgressState {
  /** Last goal round we have seen start; 0 until the first automatic goal round is claimed. */
  round: number;
  hadProgressThisRound: boolean;
  stallRounds: number;
}

export interface ManagedGoalRecord {
  schema: number;
  sessionId: string;
  goalId: string;
  objective: string;
  verify: VerifyConfig | null;
  maxWallMinutes: number;
  maxStallRounds: number;
  maxGoalRounds: number;
  /** Consecutive failed acceptance runs that pause the goal; 0 disables this brake. */
  maxVerifyFailures: number;
  phase: AstraPhase;
  armedAt: number | null;
  createdAt: number;
  updatedAt: number;
  pauseReason: PauseReason | null;
  progress: ProgressState;
  lastVerify: VerifyRecord | null;
  verifyFailures: number;
  consecutiveVerifyFailures: number;
  verifiedBy: 'gate' | 'human' | null;
}

export interface AstraConfig {
  defaultMaxWallMinutes: number;
  defaultMaxStallRounds: number;
  defaultMaxGoalRounds: number;
  defaultMaxVerifyFailures: number;
  defaultVerifyCommand: string;
  verifyTimeoutMs: number;
  verifyOutputTailChars: number;
  progressTools: string[];
  promptHint: boolean;
  maxWallMinutesCeil: number;
  maxStallRoundsCeil: number;
  maxGoalRoundsCeil: number;
  maxVerifyFailuresCeil: number;
  verifyTimeoutCeilMs: number;
}

export type ConfigUpdate = Partial<
  Pick<
    AstraConfig,
    | 'defaultMaxWallMinutes'
    | 'defaultMaxStallRounds'
    | 'defaultMaxGoalRounds'
    | 'defaultMaxVerifyFailures'
    | 'defaultVerifyCommand'
    | 'verifyTimeoutMs'
    | 'verifyOutputTailChars'
    | 'progressTools'
    | 'promptHint'
  >
>;

export interface LiveGoalSummary {
  id: string;
  objective: string;
  phase: string;
  activation: 'armed' | 'disarmed';
  roundsStarted: number;
  maxGoalRounds: number;
  updatedAt: number;
  blockedReason: { code: string; message: string } | null;
}

export interface StateSnapshot {
  sessionId: string;
  version: string;
  record: ManagedGoalRecord | null;
  liveGoal: LiveGoalSummary | null;
  config: AstraConfig;
  /** ∞ was switched on and the next direct user message in this session starts the goal. */
  pending: boolean;
}

export interface ArmInput {
  sessionId: string;
  objective: string;
  verifyCommand?: string;
  verifyTimeoutMs?: number;
  maxWallMinutes?: number;
  maxStallRounds?: number;
  maxGoalRounds?: number;
  maxVerifyFailures?: number;
}

export interface ApiOk<T> {
  ok: true;
  data: T;
}

export interface ApiErr {
  ok: false;
  error: { code: string; message: string };
}

export type ApiResult<T> = ApiOk<T> | ApiErr;
