import type {
  ArmInput,
  AstraConfig,
  ConfigUpdate,
  ManagedGoalRecord,
  PauseReason,
  StateSnapshot,
  VerifyRecord,
} from '../shared/types.ts';
import { RECORD_SCHEMA, VERSION } from '../shared/types.ts';
import { applyConfigPatch, normalizeArm, OBJECTIVE_MAX_CHARS } from '../shared/defaults.ts';
import { AstraError } from '../shared/errors.ts';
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
      ...(rec.maxVerifyFailures > 0
        ? [`If acceptance fails ${rec.maxVerifyFailures} times in a row, the host pauses the goal automatically so the user can inspect it. Do not keep retrying the same unchanged failure; stop and let the user resume after a real fix.`]
        : []),
      'Do not try to switch the acceptance command off; only the user controls the plugin settings.',
    ].join('\n');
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
    rec.verifiedBy = 'human';
    this.store(rec);
    try {
      await this.goals().complete(agent, { id: goal.id, revision: goal.revision });
    } catch (err) {
      rec.verifiedBy = previous;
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
   * `tools/pre-execute` waterfall. Runs the acceptance command before a model-issued
   * update_goal(action="complete") is allowed through; denies with the output tail on failure.
   */
  async gate(exec: ToolExecLike, next: () => unknown): Promise<unknown> {
    const callNext = async () => await next();
    if (exec?.name !== 'update_goal') return callNext();
    const args = (exec.arguments ?? {}) as Record<string, unknown>;
    if (args.action !== 'complete') return callNext();
    const agent = exec.agent;
    const sid = sessionIdOf(agent);
    if (!agent || !sid) return callNext();

    this.reconcileInternal(agent);
    const rec = this.records.get(sid);
    if (!rec || rec.goalId !== args.goal_id) return callNext();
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

    let inflight = this.verifyInFlight.get(sid);
    if (!inflight) {
      const run = this.runVerify(agent, rec, exec.signal);
      inflight = run.finally(() => {
        if (this.verifyInFlight.get(sid) === inflight) this.verifyInFlight.delete(sid);
      });
      this.verifyInFlight.set(sid, inflight);
    }
    const outcome = await inflight;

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
      return callNext();
    }
    return {
      kind: 'deny',
      reason: outcome.reason,
      info: { name: 'AstraVerifyError', code: 'ASTRA_VERIFY_FAILED' },
    } satisfies PreToolDecision;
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
      fresh.verifiedBy = pass ? 'gate' : null;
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
      try {
        this.opts.store.deleteRecord(sid);
      } catch (err) {
        this.warn(`delete stale record failed: ${errText(err)}`);
      }
      return null;
    }

    switch (goal.phase) {
      case 'complete': {
        const next = rec.verifiedBy === 'gate'
          ? 'complete-verified'
          : rec.verifiedBy === 'human'
            ? 'complete-by-human'
            : 'complete-unverified';
        if (rec.phase !== next || rec.pauseReason !== null) {
          rec.phase = next as ManagedGoalRecord['phase'];
          rec.pauseReason = null;
          touch();
        }
        this.stopTimer(sid);
        this.pendingPause.delete(sid);
        break;
      }
      case 'blocked': {
        if (rec.phase !== 'blocked' || rec.pauseReason !== null) {
          rec.phase = 'blocked';
          rec.pauseReason = null;
          touch();
        }
        this.stopTimer(sid);
        this.pendingPause.delete(sid);
        break;
      }
      case 'paused': {
        if (rec.phase !== 'paused') {
          rec.phase = 'paused';
          rec.pauseReason = this.pendingPause.get(sid) ?? { code: 'external', at: this.now() };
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
            touch();
          } else if (rec.armedAt === null) {
            rec.armedAt = this.now();
            touch();
          }
          this.ensureTimer(agent, rec);
        } else {
          if (rec.phase !== 'paused' || rec.pauseReason?.code !== 'host') {
            rec.phase = 'paused';
            rec.pauseReason = this.pendingPause.get(sid) ?? { code: 'host', at: this.now() };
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
    this.disposed = true;
    for (const sid of [...this.timers.keys()]) this.stopTimer(sid);
    this.listeners.clear();
    this.agents.clear();
    this.pendingPause.clear();
    this.pending.clear();
  }
}

export { TERMINAL_PHASES };
