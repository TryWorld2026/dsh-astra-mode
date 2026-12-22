export const PLUGIN_ID = 'dsh-astra-mode';
export const API_PREFIX = '/api/plugins/astra-mode';
export const VERSION = '0.4.0';
export const RECORD_SCHEMA = 4;

/** Lifecycle of a goal that was armed through Astra Mode. The real phase always lives in DSH goals; this mirrors it. */
export type AstraPhase =
  | 'running'
  | 'paused'
  | 'complete-verified'
  | 'complete-by-human'
  | 'complete-unverified'
  | 'blocked';

export type PauseCode =
  | 'wall-time'
  | 'stall'
  | 'verify-failures'
  | 'model-blocked'
  | 'baseline-changed'
  | 'baseline-missing'
  | 'user'
  | 'host'
  | 'external';

export interface PauseReason {
  code: PauseCode;
  at: number;
  minutes?: number;
  stallRounds?: number;
  failures?: number;
  limit?: number;
  /** Human-readable detail, e.g. the model's blocked reason or the drifted protected files. */
  message?: string;
  files?: string[];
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

/**
 * Non-invasive git snapshot of the working tree when a goal is armed or a human
 * resumes it. Built with a temporary index, so the user's index and working tree
 * are untouched. Used for change summaries and explicit rollback.
 */
export interface WorkspaceBaseline {
  available: boolean;
  capturedAt: number;
  repoRoot?: string;
  workdirPrefix?: string;
  head?: string | null;
  /** Git tree hash of the working tree at capture time. */
  tree?: string;
  /** Dangling commit object pointing at the tree, for traceability. */
  commit?: string;
  reason?: string;
}

export interface WorkspaceChange {
  status: 'added' | 'modified' | 'deleted';
  path: string;
}

export interface WorkspaceSummary {
  available: boolean;
  repoRoot?: string;
  capturedAt?: number;
  changes: WorkspaceChange[];
  truncated?: boolean;
  error?: string;
}

export interface WorkspaceRollbackResult {
  ok: boolean;
  changes: WorkspaceChange[];
  error?: string;
}

/**
 * Frozen verification inputs captured when a goal is armed (or when a human
 * resumes and thereby approves the current state). The acceptance gate refuses
 * to complete a goal if the working directory or any protected test/config file
 * drifts from this snapshot.
 */
export interface VerifyBaseline {
  capturedAt: number;
  workdir: string;
  gitHead: string | null;
  /** Relative posix path -> sha256 of the protected test/config file. */
  files: Record<string, string>;
}

export interface ManagedGoalRecord {
  schema: number;
  sessionId: string;
  goalId: string;
  objective: string;
  verify: VerifyConfig | null;
  /** Frozen acceptance inputs; null when no verification command is configured. */
  baseline: VerifyBaseline | null;
  /** Git working-tree snapshot for change summary and rollback; null for legacy records. */
  workspace: WorkspaceBaseline | null;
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
