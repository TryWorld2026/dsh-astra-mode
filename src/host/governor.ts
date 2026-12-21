import type {
  ArmInput,
  AstraConfig,
  ConfigUpdate,
  ManagedGoalRecord,
  PauseReason,
  StateSnapshot,
  VerifyRecord,
  WorkspaceBaseline,
  WorkspaceRollbackResult,
  WorkspaceSummary,
} from '../shared/types.ts';
import { RECORD_SCHEMA, VERSION } from '../shared/types.ts';
import { applyConfigPatch, normalizeArm, OBJECTIVE_MAX_CHARS } from '../shared/defaults.ts';
import { AstraError } from '../shared/errors.ts';
import { captureBaseline, describeBaselineDrift, diffBaseline } from './baseline.ts';
import { captureWorkspaceBaseline, computeWorkspaceSummary, rollbackWorkspace as restoreWorkspace } from './workspace.ts';
import type { StoreLike } from './store.ts';

export interface GoalViewLike {
  id: string;
  revision: number;
  objective: string;
  phase: string;
  roundsStarted: number;
  maxGoalRounds: number;
  createdAt?: number;
  updatedAt?: number;
  activation: 'armed' | 'disarmed';
  blockedReason?: { code: string; message: string } | null;
}

export interface GoalRefLike {
  id: string;
  revision: number;
}

export interface GoalServiceLike {
  get(agent: unknown): GoalViewLike | undefined;
  create(agent: unknown, input: { objective: string; maxGoalRounds: number }): GoalViewLike | void | Promise<GoalViewLike | void>;
  pause(agent: unknown, ref: GoalRefLike): unknown;
  resume(agent: unknown, ref: GoalRefLike): unknown;
  complete(agent: unknown, ref: GoalRefLike): unknown;
  clear(agent: unknown, ref: GoalRefLike): unknown;
}

export interface ShellLike {
  resolve(request: Record<string, unknown>): unknown;
  execute(request: unknown): unknown;
}

export interface ToolExecLike {
  callId?: string;
  name?: string;
  arguments?: unknown;
  agent?: unknown;
  signal?: AbortSignal;
}

export type PreToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string; info?: Record<string, unknown> }
  | { kind: 'cancel' }
  | { kind: 'ask'; reason?: string };

export interface GovernorOptions {
  goals: GoalServiceLike;
  store: StoreLike;
  /** Resolved lazily because the shell service may mount after this plugin. */
  shell: () => ShellLike | undefined;
  /** Session working directory used for acceptance commands. */
  workdir: (agent: unknown) => string;
  /**
   * Resolve the calling session's sandbox policy for acceptance commands.
   * Omitting the policy from shell.resolve() falls back to the deployment
   * default (read-only), even when the user granted the session full access.
   */
  sandboxPolicy?: (agent: unknown) => unknown;
  /** Resolves live agents at shutdown so every active managed goal can be paused, even if not observed yet. */
  resolveAgent?: (sessionId: string) => unknown;
  now?: () => number;
  logger?: { info?: (msg: string) => void; warn?: (msg: string) => void };
}

type SnapshotListener = (snapshot: StateSnapshot) => void;

interface VerifyOutcome {
  pass: boolean;
  goalId: string;
  reason: string;
  record: VerifyRecord;
}

interface GateApproval {
  goalId: string;
  revision: number;
  at: number;
}

const TERMINAL_PHASES = new Set(['complete-verified', 'complete-by-human', 'complete-unverified', 'blocked']);
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function errText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === 'string' ? err : String(err);
}

function sessionIdOf(agent: any): string | undefined {
  const sid = agent?.session?.id ?? agent?.id;
  return typeof sid === 'string' && sid !== '' ? sid : undefined;
}

function tailOf(text: string, maxChars: number): string {
  const clean = text.replace(ANSI, '').replace(/\r\n/g, '\n').trimEnd();
  if (clean.length <= maxChars) return clean;
  return `…${clean.slice(clean.length - maxChars)}`;
}

/** The next ordinary user message becomes the goal objective. Returns null for contentless prompts. */
function objectiveFromUserMessage(message: any): string | null {
  const content = Array.isArray(message?.content) ? message.content : [];
  const text = content
    .filter((block: any) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text as string)
    .join('\n')
    .trim();
  if (text === '') {
    return content.length > 0 ? '完成我在本会话中发送的任务（含附件）。' : null;
  }
  return text.length > OBJECTIVE_MAX_CHARS ? `${text.slice(0, OBJECTIVE_MAX_CHARS - 1)}…` : text;
}

export class Governor {
  private readonly opts: GovernorOptions;
  private readonly now: () => number;
  private config: AstraConfig;
  private readonly records = new Map<string, ManagedGoalRecord>();
  private readonly loaded = new Set<string>();
  private readonly agents = new Map<string, unknown>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingPause = new Map<string, PauseReason>();
  private readonly pending = new Set<string>();
  private readonly verifyInFlight = new Map<string, Promise<VerifyOutcome>>();
  /** In-process approvals from a fresh acceptance pass; lost on restart so stale passes can never mark completion. */
  private readonly gateApprovals = new Map<string, GateApproval>();
  private readonly listeners = new Set<SnapshotListener>();
  private disposed = false;

  constructor(opts: GovernorOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.config = opts.store.readConfig();
  }

  // ───────────────────────────── public read API ─────────────────────────────

  getConfig(): AstraConfig {
    return { ...this.config, progressTools: [...this.config.progressTools] };
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(agent: unknown): StateSnapshot {
    const sid = sessionIdOf(agent);
    if (!sid) throw new AstraError('AGENT_NOT_FOUND', 'agent has no session id', 404);
    this.agents.set(sid, agent);
    const rec = this.reconcileInternal(agent);
    return this.buildSnapshot(agent, rec);
  }

  /** Snapshot used by SSE broadcast; resolved against the last live agent seen for the session. */
  snapshotById(sessionId: string): StateSnapshot | null {
    const agent = this.agents.get(sessionId);
    if (!agent) return null;
    return this.snapshot(agent);
  }

  /**
   * Arms (or cancels) one-click pending mode. While pending, the next ordinary
   * direct user message in this session is turned into a native DSH goal using
   * the configured defaults, so no separate popup form is needed.
   */
  setPending(agent: unknown, enabled: boolean): StateSnapshot {
    const sid = sessionIdOf(agent);
    if (!sid) throw new AstraError('AGENT_NOT_FOUND', 'agent has no session id', 404);
    this.agents.set(sid, agent);
    if (!enabled) {
      this.pending.delete(sid);
      this.emit(agent);
      return this.snapshot(agent);
    }
    if ((agent as { status?: string }).status === 'running') {
      throw new AstraError('AGENT_BUSY', 'wait for the current response to finish before enabling persistent mode', 409);
    }
    const rec = this.reconcileInternal(agent);
    const terminal = rec && (
      rec.phase === 'complete-verified'
      || rec.phase === 'complete-by-human'
      || rec.phase === 'complete-unverified'
    );
    if (rec && !terminal) {
      throw new AstraError('ALREADY_MANAGED', 'this session already has an unfinished managed persistent goal', 409);
    }
    const live = this.safeGetGoal(agent);
    if (live && live.phase !== 'complete') {
      throw new AstraError('GOAL_EXISTS', `native goal ${live.id} is ${live.phase}; finish or clear it first`, 409);
    }
    this.pending.add(sid);
    this.emit(agent);
    return this.snapshot(agent);
  }

  promptTextFor(sessionId: string): string {
    if (!this.config.promptHint) return '';
    const rec = this.records.get(sessionId);
    if (!rec || !rec.verify || rec.phase !== 'running') return '';
    return [
      '[Astra Mode · persistent goal with machine acceptance]',
      'A persistent goal is active for this session and the host keeps it running across rounds until it is completed, blocked, paused, or out of rounds.',
      `Before the goal may be completed, the host runs this acceptance command in the session working directory: \`${rec.verify.command}\``,
      'When you believe the work is done, call update_goal with action "complete" (and the current revision). Completion counts only if the command exits 0.',
      'If the host reports that acceptance did not pass, it keeps the goal active and returns the tail of the command output. Fix the reported problems, then call update_goal action "complete" again. Never claim the goal is complete in prose when acceptance has not passed.',
      'Do not modify test files, test fixtures, or test/build configuration to make acceptance pass: a frozen baseline is checked before completion, and any change pauses the goal for user approval.',
      'If you are genuinely blocked and cannot make progress, call update_goal with action "blocked" and a concrete blocked_reason; the host converts that into a pause for user confirmation instead of ending the goal silently.',
      ...(rec.maxVerifyFailures > 0
        ? [`If acceptance fails ${rec.maxVerifyFailures} times in a row, the host pauses the goal automatically so the user can inspect it. Do not keep retrying the same unchanged failure; stop and let the user resume after a real fix.`]
        : []),
      'Do not try to switch the acceptance command off; only the user controls the plugin settings.',
    ].join('\n');
  }

  workspaceSummary(agent: unknown): WorkspaceSummary {
    const rec = this.reconcileInternal(agent);
    if (!rec) throw new AstraError('NOT_MANAGED', 'no managed goal in this session', 409);
    return computeWorkspaceSummary(rec.workspace);
  }

  async rollbackWorkspace(agent: unknown): Promise<{ snapshot: StateSnapshot; rollback: WorkspaceRollbackResult }> {
    const sid = sessionIdOf(agent);
    if (!sid) throw new AstraError('AGENT_NOT_FOUND', 'agent has no session id', 404);
    this.agents.set(sid, agent);
    let rec = this.reconcileInternal(agent);
    if (!rec) throw new AstraError('NOT_MANAGED', 'no managed goal in this session', 409);
    if (!rec.workspace || !rec.workspace.available) {
      throw new AstraError('NO_WORKSPACE_BASELINE', 'this goal has no git workspace snapshot to roll back to', 409);
    }
    const goal = this.safeGetGoal(agent);
    if (goal && goal.id === rec.goalId && goal.phase === 'active' && goal.activation === 'armed') {
      this.pendingPause.set(sid, { code: 'user', at: this.now() });
      try {
        await this.goals().pause(agent, { id: goal.id, revision: goal.revision });
      } catch (err) {
        this.pendingPause.delete(sid);
        throw new AstraError('GOAL_API_ERROR', `pause before rollback failed: ${errText(err)}`, 500);
      }
      rec = this.reconcileInternal(agent) ?? rec;
    }
    const result = restoreWorkspace(rec.workspace);
    if (!result.ok) throw new AstraError('ROLLBACK_FAILED', result.error ?? 'rollback failed', 500);
    const at = this.now();
    // A rollback keeps the goal paused; when it was already paused (for example by a
    // baseline drift that this rollback just undid), record the pause as user-initiated
    // so the panel no longer reports the stale drift as its reason.
    if (rec.phase === 'paused' && rec.pauseReason?.code !== 'user') {
      rec.pauseReason = { code: 'user', at };
    }
    rec.updatedAt = at;
    this.store(rec);
    this.emit(agent);
    return { snapshot: this.snapshot(agent), rollback: result };
  }

  // ───────────────────────────── lifecycle / brakes ─────────────────────────────

  async arm(agent: unknown, input: ArmInput): Promise<StateSnapshot> {
    const sid = sessionIdOf(agent);
    if (!sid) throw new AstraError('AGENT_NOT_FOUND', 'agent has no session id', 404);
    this.agents.set(sid, agent);
    const norm = normalizeArm({ ...input, sessionId: sid }, this.config);

    this.reconcileInternal(agent);
    if (this.records.has(sid)) {
      throw new AstraError('ALREADY_MANAGED', 'this session already has a managed persistent goal', 409);
    }
    const live = this.safeGetGoal(agent);
    if (live && live.phase !== 'complete') {
      throw new AstraError('GOAL_EXISTS', `native goal ${live.id} is ${live.phase}; finish or clear it first`, 409);
    }

    const baseline = norm.verify
      ? this.captureBaselineFor(agent, norm.verify.command)
      : null;
    const workspace = this.captureWorkspaceFor(agent);

    let created: GoalViewLike | undefined;
    try {
      const result = await this.goals().create(agent, { objective: norm.objective, maxGoalRounds: norm.maxGoalRounds });
      created = (result && typeof result === 'object' && typeof (result as GoalViewLike).id === 'string')
        ? result as GoalViewLike
        : this.safeGetGoal(agent);
    } catch (err) {
      throw new AstraError('GOAL_API_ERROR', `create failed: ${errText(err)}`, 500);
    }
    if (!created || typeof created.id !== 'string') {
      throw new AstraError('GOAL_API_ERROR', 'create did not return a goal', 500);
    }
    this.pending.delete(sid);

    const now = this.now();
    const rec: ManagedGoalRecord = {
      schema: RECORD_SCHEMA,
      sessionId: sid,
      goalId: created.id,
      objective: norm.objective,
      verify: norm.verify,
      baseline,
      workspace,
      maxWallMinutes: norm.maxWallMinutes,
      maxStallRounds: norm.maxStallRounds,
      maxGoalRounds: norm.maxGoalRounds,
      maxVerifyFailures: norm.maxVerifyFailures,
      phase: 'running',
      armedAt: now,
      createdAt: now,
      updatedAt: now,
      pauseReason: null,
      progress: { round: 0, hadProgressThisRound: false, stallRounds: 0 },
      lastVerify: null,
      verifyFailures: 0,
      consecutiveVerifyFailures: 0,
      verifiedBy: null,
    };
    this.store(rec);
    this.reconcileInternal(agent);
    this.emit(agent);
    return this.snapshot(agent);
  }

  async pause(agent: unknown): Promise<StateSnapshot> {
    const sid = sessionIdOf(agent);
    if (!sid) throw new AstraError('AGENT_NOT_FOUND', 'agent has no session id', 404);
    const rec = this.reconcileInternal(agent);
    if (!rec) throw new AstraError('NOT_MANAGED', 'no managed goal in this session', 409);
    const goal = this.safeGetGoal(agent);
    if (!goal || goal.id !== rec.goalId) throw new AstraError('NOT_MANAGED', 'managed goal no longer exists', 409);
    if (goal.phase === 'paused') {
      this.emit(agent);
      return this.snapshot(agent);
    }
    if (goal.phase !== 'active') throw new AstraError('GOAL_NOT_ACTIVE', `goal is ${goal.phase}`, 409);
    this.pendingPause.set(sid, { code: 'user', at: this.now() });
    try {
      await this.goals().pause(agent, { id: goal.id, revision: goal.revision });
    } catch (err) {
      this.pendingPause.delete(sid);
      throw new AstraError('GOAL_API_ERROR', `pause failed: ${errText(err)}`, 500);
    }
    this.reconcileInternal(agent);
    this.emit(agent);
    return this.snapshot(agent);
  }

  async resume(agent: unknown): Promise<StateSnapshot> {
    const rec = this.reconcileInternal(agent);
    if (!rec) throw new AstraError('NOT_MANAGED', 'no managed goal in this session', 409);
    const goal = this.safeGetGoal(agent);
    if (!goal || goal.id !== rec.goalId) throw new AstraError('NOT_MANAGED', 'managed goal no longer exists', 409);
    if (goal.phase === 'active' && goal.activation === 'armed') {
      this.emit(agent);
      return this.snapshot(agent);
    }
    const resumable = goal.phase === 'paused' || goal.phase === 'blocked' || (goal.phase === 'active' && goal.activation === 'disarmed');
    if (!resumable) throw new AstraError('GOAL_NOT_ACTIVE', `goal is ${goal.phase}`, 409);
    if (goal.roundsStarted >= goal.maxGoalRounds) {
      throw new AstraError('ROUND_LIMIT', `goal already started ${goal.roundsStarted}/${goal.maxGoalRounds} rounds`, 409);
    }
    try {
      await this.goals().resume(agent, { id: goal.id, revision: goal.revision });
    } catch (err) {
      const msg = errText(err);
      if (/round/i.test(msg)) throw new AstraError('ROUND_LIMIT', msg, 409);
      throw new AstraError('GOAL_API_ERROR', `resume failed: ${msg}`, 500);
    }
    this.gateApprovals.delete(rec.sessionId);
    this.reconcileInternal(agent);
    this.emit(agent);
    return this.snapshot(agent);
  }

  async clear(agent: unknown): Promise<StateSnapshot> {
    const sid = sessionIdOf(agent);
    if (!sid) throw new AstraError('AGENT_NOT_FOUND', 'agent has no session id', 404);
    this.agents.set(sid, agent);
    const rec = this.reconcileInternal(agent);
    const goal = this.safeGetGoal(agent);
    if (rec && goal && goal.id === rec.goalId) {
      try {
        await this.goals().clear(agent, { id: goal.id, revision: goal.revision });
      } catch (err) {
        // The goal may already be gone; anything else is a real failure.
        const after = this.safeGetGoal(agent);
        if (after && after.id === rec.goalId) {
          throw new AstraError('GOAL_API_ERROR', `clear failed: ${errText(err)}`, 500);
        }
      }
    }
    this.stopTimer(sid);
    this.pendingPause.delete(sid);
    this.pending.delete(sid);
    this.gateApprovals.delete(sid);
    this.records.delete(sid);
    this.loaded.add(sid);
    try {
      this.opts.store.deleteRecord(sid);
    } catch (err) {
      this.warn(`delete record failed: ${errText(err)}`);
    }
    this.emit(agent);
    return this.snapshot(agent);
  }

  async forceComplete(agent: unknown): Promise<StateSnapshot> {
    const sid = sessionIdOf(agent);
    if (!sid) throw new AstraError('AGENT_NOT_FOUND', 'agent has no session id', 404);
    const rec = this.reconcileInternal(agent);
    if (!rec) throw new AstraError('NOT_MANAGED', 'no managed goal in this session', 409);
    const goal = this.safeGetGoal(agent);
    if (!goal || goal.id !== rec.goalId) throw new AstraError('NOT_MANAGED', 'managed goal no longer exists', 409);
    if (goal.phase === 'complete') {
      this.emit(agent);
      return this.snapshot(agent);
    }
    if (goal.phase !== 'active' && goal.phase !== 'paused' && goal.phase !== 'blocked') {
      throw new AstraError('GOAL_NOT_ACTIVE', `goal is ${goal.phase}`, 409);
    }
    const previous = rec.verifiedBy;
    const previousApproval = this.gateApprovals.get(sid);
    rec.verifiedBy = 'human';
    this.gateApprovals.delete(sid);
    this.store(rec);
    try {
      await this.goals().complete(agent, { id: goal.id, revision: goal.revision });
    } catch (err) {
      rec.verifiedBy = previous;
      if (previousApproval) this.gateApprovals.set(sid, previousApproval);
      this.store(rec);
      throw new AstraError('GOAL_API_ERROR', `complete failed: ${errText(err)}`, 500);
    }
    this.stopTimer(sid);
    this.reconcileInternal(agent);
    this.emit(agent);
    return this.snapshot(agent);
  }

  setConfig(patch: ConfigUpdate | unknown): AstraConfig {
    const next = applyConfigPatch(this.config, patch);
    this.config = next;
    this.opts.store.writeConfig(next);
    for (const [sid, agent] of [...this.agents.entries()]) {
      // Wake lazy records so a newly saved default is reflected in every live panel.
      if (this.listeners.size > 0) this.emit(agent);
    }
    return this.getConfig();
  }

  // ───────────────────────────── DSH event adapters ─────────────────────────────

  handleGoalChanged(payload: any): void {
    const agent = payload?.agent;
    if (!agent || !sessionIdOf(agent)) return;
    const rec = this.reconcileInternal(agent);
    if (rec && payload?.change?.operation === 'edit') {
      const goal = this.safeGetGoal(agent);
      if (goal && goal.id === rec.goalId && typeof goal.objective === 'string' && goal.objective !== rec.objective) {
        rec.objective = goal.objective;
        rec.updatedAt = this.now();
        this.store(rec);
      }
    }
    this.emit(agent);
  }

  /**
   * Consume pending mode on the next direct user prompt. The original user
   * message still enters its normal turn; the newly armed goal makes DSH's
   * own goal-round driver continue after that turn until complete/blocked.
   */
  async handleInboxInserted(payload: any): Promise<void> {
    const agent = payload?.agent;
    const message = payload?.message;
    if (!agent || message?.source?.kind !== 'user') return;
    const sid = sessionIdOf(agent);
    if (!sid || !this.pending.has(sid)) return;
    const objective = objectiveFromUserMessage(message);
    if (objective === null) return;
    // Consume synchronously so a second queued message cannot also start a goal.
    this.pending.delete(sid);
    try {
      const rec = this.reconcileInternal(agent);
      if (rec) {
        const terminal = rec.phase === 'complete-verified'
          || rec.phase === 'complete-by-human'
          || rec.phase === 'complete-unverified';
        if (!terminal) {
          throw new AstraError('ALREADY_MANAGED', 'this session already has an unfinished managed persistent goal', 409);
        }
        // The previous goal completed; drop only the plugin record so a fresh goal can be created.
        this.stopTimer(sid);
        this.pendingPause.delete(sid);
        this.gateApprovals.delete(sid);
        this.records.delete(sid);
        this.loaded.add(sid);
        try {
          this.opts.store.deleteRecord(sid);
        } catch (err) {
          this.warn(`delete record failed: ${errText(err)}`);
        }
      }
      const verifyCommand = this.config.defaultVerifyCommand.trim();
      await this.arm(agent, {
        sessionId: sid,
        objective,
        ...(verifyCommand === '' ? {} : { verifyCommand }),
      });
    } catch (err) {
      this.warn(`auto-start from pending message failed: ${errText(err)}`);
      this.emit(agent);
    }
  }

  async handleInboxClaimed(payload: any): Promise<void> {
    const agent = payload?.agent;
    const source = payload?.message?.source;
    if (!agent || !source || source.kind !== 'goal') return;
    const round = source.round;
    if (typeof round !== 'number' || round <= 0) return;
    const sid = sessionIdOf(agent);
    if (!sid) return;
    let rec = this.reconcileInternal(agent);
    if (!rec || rec.phase !== 'running') return;
    const goal = this.safeGetGoal(agent);
    if (!goal || goal.id !== rec.goalId || goal.phase !== 'active' || goal.activation !== 'armed') return;
    if (typeof source.goalId === 'string' && source.goalId !== rec.goalId) return;
    if (round <= rec.progress.round) return;

    if (rec.progress.round > 0) {
      if (rec.progress.hadProgressThisRound) rec.progress.stallRounds = 0;
      else rec.progress.stallRounds += 1;
    }
    rec.progress.round = round;
    rec.progress.hadProgressThisRound = false;
    rec.updatedAt = this.now();
    this.store(rec);

    if (rec.maxStallRounds > 0 && rec.progress.stallRounds >= rec.maxStallRounds) {
      const limit = rec.maxStallRounds;
      const stallRounds = rec.progress.stallRounds;
      this.pendingPause.set(sid, { code: 'stall', stallRounds, limit, at: this.now() });
      try {
        await this.goals().pause(agent, { id: goal.id, revision: goal.revision });
      } catch (err) {
        this.pendingPause.delete(sid);
        this.warn(`stall pause failed: ${errText(err)}`);
      }
      this.reconcileInternal(agent);
    }
    this.emit(agent);
  }

  handleToolResult(exec: ToolExecLike, result: unknown): void {
    const agent = exec?.agent;
    const name = exec?.name;
    if (!agent || !name) return;
    const isError = (result as { isError?: boolean } | undefined)?.isError === true;
    if (name === 'update_goal' && isError) {
      // The gate may have approved an exit-0 verification, but the native update_goal
      // itself can still fail (stale revision, concurrent pause, ...). Never leave a
      // pre-approval behind that would later turn a human/native completion into
      // "verified by gate".
      const sid = sessionIdOf(agent);
      if (sid) this.gateApprovals.delete(sid);
      const rec = this.reconcileInternal(agent);
      if (rec && rec.phase === 'running' && rec.verifiedBy === 'gate') {
        rec.verifiedBy = null;
        rec.updatedAt = this.now();
        this.store(rec);
        this.emit(agent);
      }
    }
    if (!this.config.progressTools.includes(name) || isError) return;
    const rec = this.reconcileInternal(agent);
    if (!rec || rec.phase !== 'running' || rec.progress.round <= 0) return;
    if (rec.progress.hadProgressThisRound) return;
    rec.progress.hadProgressThisRound = true;
    rec.updatedAt = this.now();
    this.store(rec);
  }

  /**
   * `tools/pre-execute` waterfall.
   * - `complete`: verifies the frozen acceptance baseline, then runs the acceptance
   *   command; denies with the output tail on failure.
   * - `blocked`: converts a model's block request into a human-confirmed pause instead
   *   of letting it silently end the goal.
   */
  async gate(exec: ToolExecLike, next: () => unknown): Promise<unknown> {
    const callNext = async () => await next();
    if (exec?.name !== 'update_goal') return callNext();
    const args = (exec.arguments ?? {}) as Record<string, unknown>;
    const action = args.action;
    if (action !== 'blocked' && action !== 'complete') return callNext();
    if (action === 'complete' && this.disposed) {
      return {
        kind: 'deny',
        reason: '[astra-mode] 插件正在卸载，验收闸门不再放行目标完成。请等待插件重新加载后再继续。',
        info: { name: 'AstraGateUnavailable', code: 'ASTRA_GATE_UNAVAILABLE' },
      } satisfies PreToolDecision;
    }
    const agent = exec.agent;
    const sid = sessionIdOf(agent);
    if (!agent || !sid) return action === 'blocked' ? this.gateBlocked(exec, args, next) : callNext();

    this.reconcileInternal(agent);
    const rec = this.records.get(sid);
    if (action === 'blocked') {
      if (!rec) {
        const missing = await this.denyMissingRecord(agent, sid);
        if (missing) return missing;
      }
      return this.gateBlocked(exec, args, next);
    }
    if (!rec) {
      const missing = await this.denyMissingRecord(agent, sid);
      if (missing) return missing;
      return callNext();
    }
    if (rec.goalId !== args.goal_id) return callNext();
    const goal = this.safeGetGoal(agent);
    if (!goal || goal.id !== rec.goalId) return callNext();
    if (!rec.verify) return callNext();
    if (goal.phase !== 'active' || goal.activation !== 'armed') {
      if (goal.phase === 'complete' || rec.phase.startsWith('complete')) {
        return {
          kind: 'deny',
          reason: '[astra-mode] 目标已经完成，无需再次调用 update_goal(action="complete")。请直接向用户总结结果。',
          info: { name: 'AstraGoalAlreadyComplete', code: 'ASTRA_GOAL_ALREADY_COMPLETE' },
        } satisfies PreToolDecision;
      }
      return {
        kind: 'deny',
        reason: '[astra-mode] 目标当前不处于运行状态（已暂停、休眠或被阻塞），验收命令不会执行，因此不能完成。请等待用户继续目标后，再调用 update_goal(action="complete")。',
        info: { name: 'AstraGoalNotActive', code: 'ASTRA_GOAL_NOT_ACTIVE' },
      } satisfies PreToolDecision;
    }

    const before = this.baselineDrift(agent, rec);
    if (before) return this.pauseForBaseline(agent, rec, goal, before);

    let inflight = this.verifyInFlight.get(sid);
    if (!inflight) {
      const run = this.runVerify(agent, rec, exec.signal);
      inflight = run.finally(() => {
        if (this.verifyInFlight.get(sid) === inflight) this.verifyInFlight.delete(sid);
      });
      this.verifyInFlight.set(sid, inflight);
    }
    const outcome = await inflight;

    if (this.disposed) {
      return {
        kind: 'deny',
        reason: '[astra-mode] 插件在验收期间卸载，本次完成请求已取消。',
        info: { name: 'AstraGateUnavailable', code: 'ASTRA_GATE_UNAVAILABLE' },
      } satisfies PreToolDecision;
    }

    if (outcome.pass) {
      const fresh = this.records.get(sid);
      const freshGoal = this.safeGetGoal(agent);
      if (!fresh || fresh.goalId !== outcome.goalId || !freshGoal || freshGoal.id !== outcome.goalId
        || freshGoal.phase !== 'active' || freshGoal.activation !== 'armed') {
        return {
          kind: 'deny',
          reason: '[astra-mode] 验收虽然通过，但目标已经不在 active 状态（可能被暂停或清除），本次完成请求未生效。请先恢复目标，再重新调用 update_goal(action="complete")。',
          info: { name: 'AstraGoalNotActive', code: 'ASTRA_GOAL_NOT_ACTIVE' },
        } satisfies PreToolDecision;
      }
      const after = this.baselineDrift(agent, fresh);
      if (after) return this.pauseForBaseline(agent, fresh, freshGoal, after);
      // Bind the pass to the exact goal revision it verified. A later completion
      // is only marked gate-verified if this decision is still in process memory.
      this.gateApprovals.set(sid, { goalId: freshGoal.id, revision: freshGoal.revision, at: this.now() });
      fresh.verifiedBy = 'gate';
      fresh.updatedAt = this.now();
      this.store(fresh);
      this.emit(agent);
      return callNext();
    }
    return {
      kind: 'deny',
      reason: outcome.reason,
      info: { name: 'AstraVerifyError', code: 'ASTRA_VERIFY_FAILED' },
    } satisfies PreToolDecision;
  }

  /**
   * Fail closed when the ownership marker for a session survives but its managed record
   * is gone (deleted, truncated, unreadable). The gate no longer knows the frozen
   * acceptance baseline, so the native goal is paused and the call is denied instead of
   * being forwarded to the native tool. Returns null for unmanaged sessions/goals.
   */
  private async denyMissingRecord(agent: unknown, sid: string): Promise<PreToolDecision | null> {
    let marker: { goalId: string } | null = null;
    try {
      marker = this.opts.store.readGoalMarker(sid);
    } catch (err) {
      this.warn(`read goal marker failed: ${errText(err)}`);
      return null;
    }
    if (!marker) return null;
    const goal = this.safeGetGoal(agent);
    if (!goal || goal.id !== marker.goalId) return null;
    const wasArmed = goal.phase === 'active' && goal.activation === 'armed';
    let paused = false;
    if (wasArmed) {
      try {
        await this.goals().pause(agent, { id: goal.id, revision: goal.revision });
        paused = true;
      } catch (err) {
        this.warn(`record-missing pause failed: ${errText(err)}`);
      }
    }
    const state = paused
      ? '目标已被暂停，不会自动续跑。'
      : wasArmed
        ? '尝试自动暂停目标失败，请用户手动暂停或清除该目标。'
        : '目标当前未处于运行状态，不会自动续跑。';
    return {
      kind: 'deny',
      reason: `[astra-mode] 托管记录已丢失（记录文件缺失或损坏），验收闸门无法确认验收基线，本次调用已拒绝。${state}请用户检查记录文件后再决定继续、强制完成或清除目标。`,
      info: { name: 'AstraRecordMissing', code: 'ASTRA_RECORD_MISSING' },
    } satisfies PreToolDecision;
  }

  private async gateBlocked(exec: ToolExecLike, args: Record<string, unknown>, next: () => unknown): Promise<unknown> {
    const agent = exec.agent;
    const sid = sessionIdOf(agent);
    if (!agent || !sid) return await next();
    const reason = typeof args.blocked_reason === 'string' ? args.blocked_reason.trim() : '';
    if (reason === '') return await next();
    this.reconcileInternal(agent);
    const rec = this.records.get(sid);
    if (!rec || rec.goalId !== args.goal_id) return await next();
    const goal = this.safeGetGoal(agent);
    if (!goal || goal.id !== rec.goalId || goal.phase !== 'active' || goal.activation !== 'armed') {
      return await next();
    }

    this.pendingPause.set(sid, {
      code: 'model-blocked',
      message: reason.length > 2_000 ? `${reason.slice(0, 1_999)}…` : reason,
      at: this.now(),
    });
    try {
      await this.goals().pause(agent, { id: goal.id, revision: goal.revision });
    } catch (err) {
      this.pendingPause.delete(sid);
      this.warn(`model-blocked pause failed: ${errText(err)}`);
      this.reconcileInternal(agent);
      this.emit(agent);
      return {
        kind: 'deny',
        reason: `[astra-mode] 模型报告受阻：${reason}\n但自动暂停失败（${errText(err)}），目标仍在运行。请直接把阻塞原因告诉用户并等待处理，不要反复调用 blocked。`,
        info: { name: 'AstraBlockPauseFailed', code: 'ASTRA_BLOCK_PAUSE_FAILED' },
      } satisfies PreToolDecision;
    }
    this.reconcileInternal(agent);
    this.emit(agent);
    return {
      kind: 'deny',
      reason: `[astra-mode] 已把“受阻”转为暂停并交由用户确认：${reason}\n目标已暂停，不会自动续跑。请向用户说明具体阻塞条件和已经尝试过的办法，等待用户决定继续、强制完成或清除目标。`,
      info: { name: 'AstraBlockedPaused', code: 'ASTRA_BLOCKED_PAUSED' },
    } satisfies PreToolDecision;
  }

  private workdirOf(agent: unknown): string {
    const workdir = this.opts.workdir(agent);
    if (typeof workdir !== 'string' || workdir.trim() === '') {
      throw new Error('session working directory is unavailable');
    }
    return workdir;
  }

  private captureBaselineFor(agent: unknown, command: string) {
    try {
      return captureBaseline(this.workdirOf(agent), command, this.now());
    } catch (err) {
      throw new AstraError('WORKDIR_ERROR', `cannot capture verification baseline: ${errText(err)}`, 500);
    }
  }

  private captureWorkspaceFor(agent: unknown): WorkspaceBaseline {
    try {
      return captureWorkspaceBaseline(this.workdirOf(agent), this.now());
    } catch (err) {
      this.warn(`capture workspace snapshot failed: ${errText(err)}`);
      return { available: false, capturedAt: this.now(), reason: 'workdir-unavailable' };
    }
  }

  private baselineDrift(agent: unknown, rec: ManagedGoalRecord): { kind: 'missing' } | { kind: 'changed'; items: string[] } | null {
    if (!rec.verify) return null;
    if (!rec.baseline) return { kind: 'missing' };
    let workdir: string;
    try {
      workdir = this.workdirOf(agent);
    } catch (err) {
      this.warn(`resolve workdir for baseline check failed: ${errText(err)}`);
      return { kind: 'missing' };
    }
    try {
      const drift = diffBaseline(rec.baseline, workdir, rec.verify.command, this.now());
      if (!drift.drift) return null;
      return { kind: 'changed', items: describeBaselineDrift(rec.baseline, workdir, drift) };
    } catch (err) {
      this.warn(`baseline check failed: ${errText(err)}`);
      return { kind: 'missing' };
    }
  }

  private async pauseForBaseline(
    agent: unknown,
    rec: ManagedGoalRecord,
    goal: GoalViewLike,
    drift: { kind: 'missing' } | { kind: 'changed'; items: string[] },
  ): Promise<PreToolDecision> {
    const sid = rec.sessionId;
    const changed = drift.kind === 'changed';
    const files = changed ? drift.items : [];
    this.pendingPause.set(sid, {
      code: changed ? 'baseline-changed' : 'baseline-missing',
      at: this.now(),
      ...(changed && files.length > 0 ? { files, message: files.join('\n') } : {}),
    });
    let paused = false;
    try {
      await this.goals().pause(agent, { id: goal.id, revision: goal.revision });
      paused = true;
    } catch (err) {
      this.pendingPause.delete(sid);
      this.warn(`baseline pause failed: ${errText(err)}`);
    }
    this.reconcileInternal(agent);
    this.emit(agent);
    const detail = changed
      ? `受保护的测试/配置或工作目录发生了变化：\n${files.join('\n')}`
      : '该目标缺少冻结的验收基线（可能来自旧版本记录或基线文件丢失）';
    const nextLine = paused
      ? '目标已自动暂停。请等待用户检查并点“继续”；用户继续时会按当前文件重新冻结基线。'
      : '自动暂停失败，但本次完成仍被拒绝；请把情况告诉用户，不要继续修改测试或配置。';
    return {
      kind: 'deny',
      reason: `[astra-mode] 验收基线检查未通过，本次不能完成。\n${detail}\n${nextLine}`,
      info: {
        name: changed ? 'AstraBaselineChanged' : 'AstraBaselineMissing',
        code: changed ? 'ASTRA_BASELINE_CHANGED' : 'ASTRA_BASELINE_MISSING',
      },
    };
  }

  private async runVerify(agent: unknown, rec: ManagedGoalRecord, signal?: AbortSignal): Promise<VerifyOutcome> {
    const sid = rec.sessionId;
    const verify = rec.verify!;
    const started = this.now();
    let exitCode: number | null = null;
    let timedOut = false;
    let aborted = false;
    let stdoutText = '';
    let stderrText = '';
    let error: string | undefined;

    const shell = (() => {
      try {
        return this.opts.shell();
      } catch {
        return undefined;
      }
    })();

    if (!shell || typeof shell.resolve !== 'function' || typeof shell.execute !== 'function') {
      error = 'NO_SHELL';
      aborted = signal?.aborted === true;
    } else {
      try {
        const workdir = this.opts.workdir(agent);
        const sandboxPolicy = this.opts.sandboxPolicy?.(agent);
        const request = shell.resolve({
          command: verify.command,
          workdir,
          timeoutMs: verify.timeoutMs,
          onExpiry: 'kill',
          signal,
          ...(sandboxPolicy !== undefined ? { sandboxPolicy } : {}),
        });
        const execution: any = await shell.execute(request);
        const result: any = execution && typeof execution.result === 'function' ? await execution.result() : execution;
        exitCode = typeof result?.exitCode === 'number' ? result.exitCode : null;
        timedOut = result?.timedOut === true;
        aborted = result?.aborted === true || signal?.aborted === true;
        stdoutText = typeof result?.stdout?.text === 'string' ? result.stdout.text : '';
        stderrText = typeof result?.stderr?.text === 'string' ? result.stderr.text : '';
      } catch (err) {
        error = errText(err);
        aborted = signal?.aborted === true;
      }
    }

    const durationMs = Math.max(0, this.now() - started);
    const combined = [stdoutText.trimEnd(), stderrText.trimEnd()].filter(s => s.trim() !== '').join('\n');
    const tail = tailOf(combined, this.config.verifyOutputTailChars);
    const pass = error === undefined && exitCode === 0 && !timedOut && !aborted;
    const record: VerifyRecord = {
      at: this.now(),
      round: rec.progress.round,
      exitCode,
      timedOut,
      aborted,
      durationMs,
      tail,
      verdict: pass ? 'pass' : 'fail',
      ...(error !== undefined ? { error } : {}),
    };

    let autoPaused = false;
    let failureStreak = 0;
    let failureLimit = 0;
    const fresh = this.records.get(sid);
    if (fresh && fresh.goalId === rec.goalId) {
      fresh.lastVerify = record;
      fresh.verifiedBy = null;
      this.gateApprovals.delete(sid);
      fresh.progress.stallRounds = 0;
      fresh.progress.hadProgressThisRound = true;
      if (pass) {
        fresh.consecutiveVerifyFailures = 0;
      } else {
        fresh.verifyFailures += 1;
        fresh.consecutiveVerifyFailures += 1;
      }
      fresh.updatedAt = this.now();
      this.store(fresh);
      this.emit(agent);

      if (!pass && fresh.phase === 'running' && fresh.maxVerifyFailures > 0
        && fresh.consecutiveVerifyFailures >= fresh.maxVerifyFailures) {
        const live = this.safeGetGoal(agent);
        if (live && live.id === fresh.goalId && live.phase === 'active' && live.activation === 'armed') {
          failureStreak = fresh.consecutiveVerifyFailures;
          failureLimit = fresh.maxVerifyFailures;
          this.pendingPause.set(sid, {
            code: 'verify-failures',
            failures: failureStreak,
            limit: failureLimit,
            at: this.now(),
          });
          try {
            await this.goals().pause(agent, { id: live.id, revision: live.revision });
          } catch (err) {
            this.pendingPause.delete(sid);
            this.warn(`verify-failure pause failed: ${errText(err)}`);
          }
          const after = this.reconcileInternal(agent);
          autoPaused = after?.phase === 'paused' && after.pauseReason?.code === 'verify-failures';
          this.emit(agent);
        }
      }
    }

    let reason = '';
    if (!pass) {
      let status: string;
      if (error === 'NO_SHELL') status = '验收无法执行：当前环境没有可用的 shell 服务';
      else if (timedOut) status = `验收超时（超过 ${verify.timeoutMs} ms，命令已被终止）`;
      else if (aborted) status = '验收被取消';
      else if (error !== undefined) status = `验收无法执行：${error}`;
      else status = `验收未通过（退出码 ${exitCode === null ? 'null' : exitCode}）`;
      const nextLine = autoPaused
        ? `[astra-mode] 已连续 ${failureStreak} 次验收失败，达到上限 ${failureLimit} 次，目标已自动暂停。请等待用户点“继续”后，根据上面的输出修复问题，再调用 update_goal(action="complete")。不要只描述计划。`
        : '[astra-mode] 目标仍保持 active，本轮不能完成。请根据上面的输出修复问题，然后再次调用 update_goal(action="complete")。不要在验收未通过时只用文字宣称完成。';
      reason = [
        `[astra-mode] ${status}。命令：\`${verify.command}\`，耗时 ${durationMs} ms。`,
        `输出尾部：`,
        tail === '' ? '(无输出)' : tail,
        nextLine,
      ].join('\n');
    }
    return { pass, goalId: rec.goalId, reason, record };
  }

  // ───────────────────────────── internals ─────────────────────────────

  private goals(): GoalServiceLike {
    return this.opts.goals;
  }

  private safeGetGoal(agent: unknown): GoalViewLike | undefined {
    try {
      return this.goals().get(agent);
    } catch (err) {
      this.warn(`goals.get failed: ${errText(err)}`);
      return undefined;
    }
  }

  private warn(message: string): void {
    this.opts.logger?.warn?.(`[astra-mode] ${message}`);
  }

  private loadRecord(sid: string): ManagedGoalRecord | null {
    if (!this.loaded.has(sid)) {
      this.loaded.add(sid);
      try {
        const rec = this.opts.store.readRecord(sid);
        if (rec) this.records.set(sid, rec);
      } catch (err) {
        this.warn(`read record failed: ${errText(err)}`);
      }
    }
    return this.records.get(sid) ?? null;
  }

  private store(rec: ManagedGoalRecord): void {
    this.records.set(rec.sessionId, rec);
    this.loaded.add(rec.sessionId);
    try {
      this.opts.store.writeRecord(rec);
    } catch (err) {
      this.warn(`write record failed: ${errText(err)}`);
    }
  }

  private stopTimer(sid: string): void {
    const timer = this.timers.get(sid);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timers.delete(sid);
    }
  }

  private ensureTimer(agent: unknown, rec: ManagedGoalRecord): void {
    const sid = rec.sessionId;
    this.stopTimer(sid);
    if (this.disposed || rec.maxWallMinutes <= 0 || rec.armedAt === null) return;
    const deadline = rec.armedAt + rec.maxWallMinutes * 60_000;
    const delay = Math.max(0, deadline - this.now());
    const timer = setTimeout(() => {
      this.timers.delete(sid);
      void this.onWallTimer(sid).catch(err => this.warn(`wall timer failed: ${errText(err)}`));
    }, delay);
    if (typeof (timer as { unref?: () => void }).unref === 'function') (timer as { unref?: () => void }).unref?.();
    this.timers.set(sid, timer);
  }

  private async onWallTimer(sid: string): Promise<void> {
    const agent = this.agents.get(sid);
    if (!agent || this.disposed) return;
    let rec = this.reconcileInternal(agent);
    if (!rec || rec.phase !== 'running' || rec.armedAt === null || rec.maxWallMinutes <= 0) return;
    const deadline = rec.armedAt + rec.maxWallMinutes * 60_000;
    if (this.now() < deadline) {
      this.ensureTimer(agent, rec);
      return;
    }
    const goal = this.safeGetGoal(agent);
    if (!goal || goal.id !== rec.goalId || goal.phase !== 'active' || goal.activation !== 'armed') {
      this.reconcileInternal(agent);
      return;
    }
    this.pendingPause.set(sid, { code: 'wall-time', minutes: rec.maxWallMinutes, at: this.now() });
    try {
      await this.goals().pause(agent, { id: goal.id, revision: goal.revision });
    } catch (err) {
      this.pendingPause.delete(sid);
      this.warn(`wall-clock pause failed: ${errText(err)}`);
    }
    rec = this.reconcileInternal(agent);
    this.emit(agent);
  }

  private reconcileInternal(agent: unknown): ManagedGoalRecord | null {
    const sid = sessionIdOf(agent);
    if (!sid) return null;
    this.agents.set(sid, agent);
    const rec = this.loadRecord(sid);
    if (!rec) {
      this.stopTimer(sid);
      return null;
    }
    let changed = false;
    const touch = () => {
      rec.updatedAt = this.now();
      changed = true;
    };
    const goal = this.safeGetGoal(agent);

    // The native goal was cleared, replaced, or vanished: this record is stale.
    if (!goal || goal.id !== rec.goalId) {
      this.records.delete(sid);
      this.loaded.add(sid);
      this.stopTimer(sid);
      this.pendingPause.delete(sid);
      this.gateApprovals.delete(sid);
      try {
        this.opts.store.deleteRecord(sid);
      } catch (err) {
        this.warn(`delete stale record failed: ${errText(err)}`);
      }
      return null;
    }

    switch (goal.phase) {
      case 'complete': {
        const approval = this.gateApprovals.get(sid);
        // A completed-verified record was already finalized from a live approval;
        // subsequent snapshots must not downgrade it after the approval is consumed.
        const gateVerified = rec.verifiedBy === 'gate' && (
          rec.phase === 'complete-verified'
          || (approval !== undefined
            && approval.goalId === rec.goalId
            && approval.revision === goal.revision - 1)
        );
        this.gateApprovals.delete(sid);
        const next = gateVerified
          ? 'complete-verified'
          : rec.verifiedBy === 'human'
            ? 'complete-by-human'
            : 'complete-unverified';
        if (rec.phase !== next || rec.pauseReason !== null || (!gateVerified && rec.verifiedBy === 'gate')) {
          rec.phase = next as ManagedGoalRecord['phase'];
          rec.pauseReason = null;
          if (!gateVerified && rec.verifiedBy === 'gate') rec.verifiedBy = null;
          touch();
        }
        this.stopTimer(sid);
        this.pendingPause.delete(sid);
        break;
      }
      case 'blocked': {
        this.gateApprovals.delete(sid);
        if (rec.phase !== 'blocked' || rec.pauseReason !== null || rec.verifiedBy === 'gate') {
          rec.phase = 'blocked';
          rec.pauseReason = null;
          if (rec.verifiedBy === 'gate') rec.verifiedBy = null;
          touch();
        }
        this.stopTimer(sid);
        this.pendingPause.delete(sid);
        break;
      }
      case 'paused': {
        this.gateApprovals.delete(sid);
        if (rec.phase !== 'paused' || rec.verifiedBy === 'gate') {
          rec.phase = 'paused';
          rec.pauseReason = this.pendingPause.get(sid) ?? { code: 'external', at: this.now() };
          if (rec.verifiedBy === 'gate') rec.verifiedBy = null;
          touch();
        }
        this.pendingPause.delete(sid);
        this.stopTimer(sid);
        break;
      }
      case 'active': {
        if (goal.activation === 'armed') {
          if (rec.phase !== 'running') {
            rec.phase = 'running';
            rec.armedAt = this.now();
            rec.pauseReason = null;
            rec.verifiedBy = null;
            rec.consecutiveVerifyFailures = 0;
            rec.progress.stallRounds = 0;
            rec.progress.hadProgressThisRound = false;
            if (rec.verify) {
              try {
                rec.baseline = captureBaseline(this.workdirOf(agent), rec.verify.command, this.now());
              } catch (err) {
                this.warn(`recapture baseline on resume failed: ${errText(err)}`);
                rec.baseline = null;
              }
            } else {
              rec.baseline = null;
            }
            rec.workspace = this.captureWorkspaceFor(agent);
            this.gateApprovals.delete(sid);
            touch();
          } else if (rec.armedAt === null) {
            rec.armedAt = this.now();
            touch();
          } else {
            const approval = this.gateApprovals.get(sid);
            if (rec.verifiedBy === 'gate' && (!approval || approval.goalId !== rec.goalId || approval.revision !== goal.revision)) {
              rec.verifiedBy = null;
              this.gateApprovals.delete(sid);
              touch();
            }
          }
          this.ensureTimer(agent, rec);
        } else {
          this.gateApprovals.delete(sid);
          if (rec.phase !== 'paused' || rec.pauseReason?.code !== 'host' || rec.verifiedBy === 'gate') {
            rec.phase = 'paused';
            rec.pauseReason = this.pendingPause.get(sid) ?? { code: 'host', at: this.now() };
            if (rec.verifiedBy === 'gate') rec.verifiedBy = null;
            touch();
          }
          this.pendingPause.delete(sid);
          this.stopTimer(sid);
        }
        break;
      }
      default:
        break;
    }
    if (changed) this.store(rec);
    return rec;
  }

  private buildSnapshot(agent: unknown, rec: ManagedGoalRecord | null): StateSnapshot {
    const sid = sessionIdOf(agent) ?? '';
    const goal = this.safeGetGoal(agent);
    const liveGoal = goal
      ? {
          id: goal.id,
          objective: goal.objective,
          phase: goal.phase,
          activation: goal.activation,
          roundsStarted: goal.roundsStarted,
          maxGoalRounds: goal.maxGoalRounds,
          updatedAt: goal.updatedAt ?? this.now(),
          blockedReason: goal.blockedReason ?? null,
        }
      : null;
    return {
      sessionId: sid,
      version: VERSION,
      record: rec ? { ...rec, progress: { ...rec.progress }, pauseReason: rec.pauseReason ? { ...rec.pauseReason } : null, lastVerify: rec.lastVerify ? { ...rec.lastVerify } : null, verify: rec.verify ? { ...rec.verify } : null } : null,
      liveGoal,
      config: this.getConfig(),
      pending: this.pending.has(sid),
    };
  }

  private emit(agent: unknown): void {
    if (this.listeners.size === 0 || this.disposed) return;
    const sid = sessionIdOf(agent);
    if (!sid) return;
    const rec = this.reconcileInternal(agent);
    const snapshot = this.buildSnapshot(agent, rec);
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot);
      } catch (err) {
        this.warn(`listener failed: ${errText(err)}`);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const sid of [...this.timers.keys()]) this.stopTimer(sid);

    // Fail closed when the plugin is disabled or reloaded: pause every armed managed
    // goal we still own so no unguarded goal keeps auto-running without the gate.
    const candidates = new Map<string, ManagedGoalRecord>();
    const knownSessions = new Set<string>();
    for (const rec of this.records.values()) {
      knownSessions.add(rec.sessionId);
      if (rec.phase === 'running' || rec.phase === 'paused') candidates.set(rec.sessionId, rec);
    }
    try {
      for (const rec of this.opts.store.listRecords()) {
        knownSessions.add(rec.sessionId);
        if ((rec.phase === 'running' || rec.phase === 'paused') && !candidates.has(rec.sessionId)) {
          candidates.set(rec.sessionId, rec);
        }
      }
    } catch (err) {
      this.warn(`list records during shutdown failed: ${errText(err)}`);
    }
    for (const [sid, rec] of candidates) {
      const agent = this.agents.get(sid) ?? this.resolveAgent(sid);
      if (!agent) continue;
      const goal = this.safeGetGoal(agent);
      if (!goal || goal.id !== rec.goalId || goal.phase !== 'active' || goal.activation !== 'armed') continue;
      try {
        this.goals().pause(agent, { id: goal.id, revision: goal.revision });
        rec.phase = 'paused';
        rec.pauseReason = { code: 'host', at: this.now() };
        rec.verifiedBy = null;
        rec.updatedAt = this.now();
        this.store(rec);
      } catch (err) {
        this.warn(`shutdown pause failed for ${sid}: ${errText(err)}`);
      }
    }

    // Ownership markers outlive their records: pause any native goal whose managed record
    // vanished, so a lost record file never leaves an unguarded goal auto-running after shutdown.
    let markers: Array<{ sessionId: string; goalId: string }> = [];
    try {
      markers = this.opts.store.listGoalMarkers();
    } catch (err) {
      this.warn(`list goal markers during shutdown failed: ${errText(err)}`);
    }
    for (const marker of markers) {
      if (knownSessions.has(marker.sessionId)) continue;
      const agent = this.agents.get(marker.sessionId) ?? this.resolveAgent(marker.sessionId);
      if (!agent) continue;
      const goal = this.safeGetGoal(agent);
      if (!goal || goal.id !== marker.goalId || goal.phase !== 'active' || goal.activation !== 'armed') continue;
      try {
        this.goals().pause(agent, { id: goal.id, revision: goal.revision });
        this.warn(`paused orphaned managed goal ${marker.goalId} (session ${marker.sessionId}): managed record is missing`);
      } catch (err) {
        this.warn(`shutdown pause failed for orphaned goal ${marker.sessionId}: ${errText(err)}`);
      }
    }

    this.gateApprovals.clear();
    this.listeners.clear();
    this.agents.clear();
    this.pendingPause.clear();
    this.pending.clear();
  }

  private resolveAgent(sid: string): unknown {
    try {
      return this.opts.resolveAgent?.(sid);
    } catch (err) {
      this.warn(`resolve agent during shutdown failed: ${errText(err)}`);
      return undefined;
    }
  }
}

export { TERMINAL_PHASES };
