import type {
  GoalRefLike,
  GoalServiceLike,
  GoalViewLike,
  GovernorOptions,
  ShellLike,
} from '../../src/host/governor.ts';
import { Governor } from '../../src/host/governor.ts';
import { MemoryStore, type StoreLike } from '../../src/host/store.ts';

export class FakeClock {
  t = 1_700_000_000_000;
  now = (): number => this.t;
  advance(ms: number): void {
    this.t += ms;
  }
}

export function makeAgent(id = 'session-1') {
  return { id, session: { id }, header: { cwd: 'C:/repo' } };
}

type GoalOp = 'create' | 'pause' | 'resume' | 'complete' | 'block' | 'clear' | 'edit';

/**
 * In-memory stand-in that mirrors the real dsh-goal GoalService transition rules
 * (create = active/armed, pause = paused/disarmed, resume = active/armed, ...).
 */
export class FakeGoals implements GoalServiceLike {
  goal: (GoalViewLike & { blockedReason?: { code: string; message: string } | null }) | undefined;
  calls: GoalOp[] = [];
  private seq = 0;
  private failures = new Map<GoalOp, string>();
  now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  failNext(op: GoalOp, message: string): void {
    this.failures.set(op, message);
  }

  private maybeFail(op: GoalOp): void {
    const message = this.failures.get(op);
    if (message !== undefined) {
      this.failures.delete(op);
      throw new Error(message);
    }
  }

  private clone(): GoalViewLike | undefined {
    return this.goal ? { ...this.goal, blockedReason: this.goal.blockedReason ? { ...this.goal.blockedReason } : null } : undefined;
  }

  private expect(ref: GoalRefLike): NonNullable<FakeGoals['goal']> {
    if (!this.goal) throw new Error('no current goal');
    if (this.goal.id !== ref.id || this.goal.revision !== ref.revision) {
      throw new Error(`stale goal ref ${ref.id} revision ${ref.revision}`);
    }
    return this.goal;
  }

  get(_agent: unknown): GoalViewLike | undefined {
    return this.clone();
  }

  create(_agent: unknown, input: { objective: string; maxGoalRounds: number }): GoalViewLike {
    this.maybeFail('create');
    if (this.goal && this.goal.phase !== 'complete') throw new Error(`goal already exists with phase "${this.goal.phase}"`);
    this.calls.push('create');
    const now = this.now();
    this.goal = {
      id: `goal-${++this.seq}`,
      revision: 1,
      objective: input.objective,
      phase: 'active',
      activation: 'armed',
      roundsStarted: 0,
      maxGoalRounds: input.maxGoalRounds,
      createdAt: now,
      updatedAt: now,
    };
    return this.clone()!;
  }

  edit(_agent: unknown, ref: GoalRefLike, request: { objective?: string; maxGoalRounds?: number }): GoalViewLike {
    const goal = this.expect(ref);
    this.calls.push('edit');
    if (request.objective !== undefined) goal.objective = request.objective;
    if (request.maxGoalRounds !== undefined) goal.maxGoalRounds = request.maxGoalRounds;
    goal.revision += 1;
    goal.updatedAt = this.now();
    return this.clone()!;
  }

  pause(_agent: unknown, ref: GoalRefLike): GoalViewLike {
    const goal = this.expect(ref);
    this.maybeFail('pause');
    if (goal.phase !== 'active') throw new Error(`invalid pause from ${goal.phase}`);
    this.calls.push('pause');
    goal.phase = 'paused';
    goal.activation = 'disarmed';
    goal.revision += 1;
    goal.updatedAt = this.now();
    return this.clone()!;
  }

  resume(_agent: unknown, ref: GoalRefLike): GoalViewLike {
    const goal = this.expect(ref);
    this.maybeFail('resume');
    if (!['active', 'paused', 'blocked'].includes(goal.phase)) throw new Error(`invalid resume from ${goal.phase}`);
    if (goal.phase === 'active' && goal.activation === 'armed') throw new Error('already active and armed');
    if (goal.roundsStarted >= goal.maxGoalRounds) {
      throw new Error(`goal "${goal.id}" exhausted ${goal.maxGoalRounds} goal rounds; increase maxGoalRounds before resuming`);
    }
    this.calls.push('resume');
    goal.phase = 'active';
    goal.activation = 'armed';
    goal.revision += 1;
    goal.updatedAt = this.now();
    return this.clone()!;
  }

  complete(_agent: unknown, ref: GoalRefLike): GoalViewLike {
    const goal = this.expect(ref);
    this.maybeFail('complete');
    if (!['active', 'paused', 'blocked'].includes(goal.phase)) throw new Error(`invalid complete from ${goal.phase}`);
    this.calls.push('complete');
    goal.phase = 'complete';
    goal.activation = 'disarmed';
    goal.revision += 1;
    goal.updatedAt = this.now();
    return this.clone()!;
  }

  block(_agent: unknown, ref: GoalRefLike, reason: { code: string; message: string }): GoalViewLike {
    const goal = this.expect(ref);
    if (goal.phase !== 'active') throw new Error(`invalid block from ${goal.phase}`);
    this.calls.push('block');
    goal.phase = 'blocked';
    goal.activation = 'disarmed';
    goal.blockedReason = reason;
    goal.revision += 1;
    goal.updatedAt = this.now();
    return this.clone()!;
  }

  clear(_agent: unknown, ref: GoalRefLike): GoalRefLike {
    const goal = this.expect(ref);
    this.maybeFail('clear');
    this.calls.push('clear');
    const tombstone = { id: goal.id, revision: goal.revision + 1 };
    this.goal = undefined;
    return tombstone;
  }

  /** Simulate the round driver incrementing the durable round counter. */
  startRound(round: number): void {
    if (!this.goal) throw new Error('no goal');
    this.goal.roundsStarted = round;
  }
}

export interface ShellReply {
  exitCode?: number | null;
  timedOut?: boolean;
  aborted?: boolean;
  stdout?: string;
  stderr?: string;
  throw?: string;
}

export class FakeShell implements ShellLike {
  calls: Record<string, unknown>[] = [];
  replies: ShellReply[] = [];
  handler?: (request: Record<string, unknown>) => Promise<ShellReply> | ShellReply;

  resolve(request: Record<string, unknown>): unknown {
    this.calls.push(request);
    return request;
  }

  async execute(request: unknown): Promise<{ result: () => Promise<unknown> }> {
    return {
      result: async () => {
        const reply = this.handler
          ? await this.handler(request as Record<string, unknown>)
          : (this.replies.shift() ?? {});
        if (reply.throw !== undefined) throw new Error(reply.throw);
        return {
          exitCode: reply.exitCode === undefined ? 0 : reply.exitCode,
          timedOut: reply.timedOut === true,
          aborted: reply.aborted === true,
          stdout: { text: reply.stdout ?? '' },
          stderr: { text: reply.stderr ?? '' },
        };
      },
    };
  }
}

export interface Harness {
  goals: FakeGoals;
  store: MemoryStore;
  shell: FakeShell;
  clock: FakeClock;
  governor: Governor;
  agent: ReturnType<typeof makeAgent>;
}

export function setup(overrides: {
  store?: MemoryStore;
  clock?: FakeClock;
  shell?: FakeShell | undefined;
  workdir?: string;
  sandboxPolicy?: (agent: unknown) => unknown;
  onWarn?: (message: string) => void;
  agent?: ReturnType<typeof makeAgent>;
} = {}): Harness {
  const clock = overrides.clock ?? new FakeClock();
  const goals = new FakeGoals(clock.now);
  const store = overrides.store ?? new MemoryStore();
  const shell = overrides.shell === undefined ? new FakeShell() : overrides.shell;
  const agent = overrides.agent ?? makeAgent();
  const opts: GovernorOptions = {
    goals,
    store: store as StoreLike,
    shell: () => shell,
    workdir: () => overrides.workdir ?? 'C:/repo',
    ...(overrides.sandboxPolicy ? { sandboxPolicy: overrides.sandboxPolicy } : {}),
    now: clock.now,
    logger: { warn: overrides.onWarn ?? (() => {}) },
  };
  const governor = new Governor(opts);
  return { goals, store, shell: shell as FakeShell, clock, governor, agent };
}

export function allowNext(): { called: number; next: () => Promise<{ kind: 'allow' }> } {
  const box = {
    called: 0,
    next: async () => {
      box.called += 1;
      return { kind: 'allow' as const };
    },
  };
  return box;
}
