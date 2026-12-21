import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Governor, type ShellLike } from '../../src/host/governor.ts';
import { FileStore, MemoryStore } from '../../src/host/store.ts';
import { ValidationError } from '../../src/shared/defaults.ts';
import { FakeClock, FakeGoals, FakeShell, allowNext, makeAgent, setup, type Harness, type ShellReply } from '../helpers/fakes.ts';

const SID = 'session-1';

function arm(h: Harness, extra: Record<string, unknown> = {}) {
  return h.governor.arm(h.agent, {
    sessionId: SID,
    objective: 'make the test suite pass',
    verifyCommand: 'npm test',
    maxWallMinutes: 0,
    maxStallRounds: 0,
    ...extra,
  });
}

function gateCall(h: Harness, args: Record<string, unknown> = {}) {
  return {
    callId: 'call-1',
    name: 'update_goal',
    agent: h.agent,
    arguments: { goal_id: 'goal-1', revision: 1, action: 'complete', ...args },
  };
}

async function runGate(h: Harness, args: Record<string, unknown> = {}) {
  const box = allowNext();
  const result: any = await h.governor.gate(gateCall(h, args), box.next as never);
  return { result, nextCalled: box.called };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length) cleanups.pop()!();
});

describe('arm / clear lifecycle', () => {
  it('creates a native goal and a running managed record', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    const snap = await arm(h);
    expect(snap.sessionId).toBe(SID);
    expect(snap.liveGoal).toMatchObject({ id: 'goal-1', phase: 'active', activation: 'armed', roundsStarted: 0 });
    expect(snap.record).toMatchObject({
      schema: 4,
      sessionId: SID,
      goalId: 'goal-1',
      objective: 'make the test suite pass',
      verify: { command: 'npm test', timeoutMs: 600_000 },
      baseline: { capturedAt: h.clock.t, workdir: expect.any(String), gitHead: null, files: expect.any(Object) },
      workspace: { available: false, capturedAt: h.clock.t, reason: 'not-a-git-repository' },
      maxWallMinutes: 0,
      maxStallRounds: 0,
      maxGoalRounds: 64,
      maxVerifyFailures: 3,
      phase: 'running',
      armedAt: h.clock.t,
      verifyFailures: 0,
      consecutiveVerifyFailures: 0,
      verifiedBy: null,
      lastVerify: null,
      pauseReason: null,
    });
    expect(h.goals.calls).toEqual(['create']);
    expect(h.store.readRecord(SID)?.goalId).toBe('goal-1');
  });

  it('refuses a second managed goal in the same session', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    await expect(arm(h)).rejects.toMatchObject({ code: 'ALREADY_MANAGED', status: 409 });
    expect(h.goals.calls).toEqual(['create']);
  });

  it('refuses to arm over an unmanaged native goal, but can replace a completed one', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    const native = h.goals.create(h.agent, { objective: 'native goal', maxGoalRounds: 5 });
    await expect(arm(h)).rejects.toMatchObject({ code: 'GOAL_EXISTS', status: 409 });
    expect(h.governor.snapshot(h.agent).record).toBeNull();

    h.goals.complete(h.agent, { id: native.id, revision: native.revision });
    const snap = await arm(h);
    expect(snap.liveGoal?.id).toBe('goal-2');
    expect(snap.record?.goalId).toBe('goal-2');
    expect(snap.liveGoal?.objective).toBe('make the test suite pass');
  });

  it('validates the objective before touching the goal service', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await expect(arm(h, { objective: '   ' })).rejects.toBeInstanceOf(ValidationError);
    await expect(arm(h, { verifyCommand: 'a\nb' })).rejects.toBeInstanceOf(ValidationError);
    expect(h.goals.calls).toEqual([]);
    expect(h.governor.snapshot(h.agent).record).toBeNull();
  });

  it('surfaces goal service failures without leaving a record behind', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    h.goals.failNext('create', 'storage offline');
    await expect(arm(h)).rejects.toMatchObject({ code: 'GOAL_API_ERROR', status: 500, message: expect.stringContaining('storage offline') });
    expect(h.governor.snapshot(h.agent).record).toBeNull();
    const snap = await arm(h);
    expect(snap.record?.phase).toBe('running');
  });

  it('clear removes the native goal and the managed record', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    const cleared = await h.governor.clear(h.agent);
    expect(cleared.record).toBeNull();
    expect(cleared.liveGoal).toBeNull();
    expect(h.goals.goal).toBeUndefined();
    expect(h.store.readRecord(SID)).toBeNull();
    expect(h.goals.calls).toEqual(['create', 'clear']);
    const again = await arm(h);
    expect(again.record?.goalId).toBe('goal-2');
  });

  it('keeps the record when clear fails for a real reason', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.goals.failNext('clear', 'disk full');
    await expect(h.governor.clear(h.agent)).rejects.toMatchObject({ code: 'GOAL_API_ERROR' });
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('running');
    await h.governor.clear(h.agent);
    expect(h.governor.snapshot(h.agent).record).toBeNull();
  });

  it('drops the record when the native goal disappears externally', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.goals.clear(h.agent, { id: 'goal-1', revision: 1 });
    h.governor.handleGoalChanged({ agent: h.agent, change: { operation: 'clear' } });
    const snap = h.governor.snapshot(h.agent);
    expect(snap.record).toBeNull();
    expect(snap.liveGoal).toBeNull();
    expect(h.store.readRecord(SID)).toBeNull();
    // A fresh goal can be armed after the stale record was discarded.
    expect((await arm(h)).record?.goalId).toBe('goal-2');
  });
});

describe('acceptance gate', () => {
  it('allows completion after the verify command exits 0 and records the pass', async () => {
    const h = setup({ workdir: 'C:/my repo' });
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.shell.replies.push({ exitCode: 0, stdout: '\u001b[32m3 tests passed\u001b[0m\n' });
    const { result, nextCalled } = await runGate(h);
    expect(result).toEqual({ kind: 'allow' });
    expect(nextCalled).toBe(1);
    expect(h.shell.calls).toEqual([{ command: 'npm test', workdir: 'C:/my repo', timeoutMs: 600_000, onExpiry: 'kill', signal: undefined }]);
    const rec = h.governor.snapshot(h.agent).record!;
    expect(rec.verifiedBy).toBe('gate');
    expect(rec.verifyFailures).toBe(0);
    expect(rec.lastVerify).toMatchObject({ verdict: 'pass', exitCode: 0, timedOut: false, aborted: false, round: 0 });

    // The built-in update_goal tool now completes the goal.
    h.goals.complete(h.agent, { id: 'goal-1', revision: 1 });
    h.governor.handleGoalChanged({ agent: h.agent, change: { operation: 'complete' } });
    const done = h.governor.snapshot(h.agent);
    expect(done.liveGoal?.phase).toBe('complete');
    expect(done.record?.phase).toBe('complete-verified');
  });

  it('denies completion with the output tail when the command fails, keeping the goal active', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.shell.replies.push({
      exitCode: 2,
      stdout: '\u001b[31mFAIL test/foo.test.ts\u001b[0m\n',
      stderr: 'AssertionError: expected 1 to be 2\n',
    });
    const { result, nextCalled } = await runGate(h);
    expect(nextCalled).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.info).toEqual({ name: 'AstraVerifyError', code: 'ASTRA_VERIFY_FAILED' });
    expect(result.reason).toContain('退出码 2');
    expect(result.reason).toContain('AssertionError: expected 1 to be 2');
    expect(result.reason).toContain('FAIL test/foo.test.ts');
    expect(result.reason).not.toContain('\u001b[');
    expect(result.reason).toContain('目标仍保持 active');

    const snap = h.governor.snapshot(h.agent);
    expect(snap.liveGoal?.phase).toBe('active');
    expect(snap.record?.phase).toBe('running');
    expect(snap.record?.verifiedBy).toBeNull();
    expect(snap.record?.verifyFailures).toBe(1);
    expect(snap.record?.lastVerify).toMatchObject({ verdict: 'fail', exitCode: 2, timedOut: false, aborted: false });
    expect(snap.record?.lastVerify?.tail).toBe('FAIL test/foo.test.ts\nAssertionError: expected 1 to be 2');
  });

  it('allows the retry to pass and keeps counting earlier failures', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.shell.replies.push({ exitCode: 1, stderr: 'first failure' }, { exitCode: 0, stdout: 'green' });
    expect((await runGate(h)).result.kind).toBe('deny');
    expect((await runGate(h)).result).toEqual({ kind: 'allow' });
    const rec = h.governor.snapshot(h.agent).record!;
    expect(rec.verifyFailures).toBe(1);
    expect(rec.consecutiveVerifyFailures).toBe(0);
    expect(rec.verifiedBy).toBe('gate');
    expect(rec.lastVerify?.verdict).toBe('pass');
    expect(h.shell.calls).toHaveLength(2);
  });

  it('truncates very long output to the configured tail size', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.shell.replies.push({ exitCode: 1, stdout: `${'A'.repeat(4_000)}THE-END`, stderr: '' });
    const { result } = await runGate(h);
    const rec = h.governor.snapshot(h.agent).record!;
    expect(rec.lastVerify?.tail.startsWith('…')).toBe(true);
    expect(rec.lastVerify?.tail.endsWith('THE-END')).toBe(true);
    expect(rec.lastVerify?.tail.length).toBe(2_001);
    expect(result.reason).toContain('THE-END');
  });

  it('treats a timed-out command as a failure', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { verifyTimeoutMs: 12_000 });
    h.shell.replies.push({ exitCode: null, timedOut: true, stdout: 'still running' });
    const { result, nextCalled } = await runGate(h);
    expect(nextCalled).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.reason).toContain('验收超时');
    expect(result.reason).toContain('12000 ms');
    const rec = h.governor.snapshot(h.agent).record!;
    expect(rec.lastVerify).toMatchObject({ verdict: 'fail', exitCode: null, timedOut: true });
    expect(h.shell.calls[0]!.timeoutMs).toBe(12_000);
  });

  it('treats an aborted command as a failure', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.shell.replies.push({ exitCode: null, aborted: true });
    const { result } = await runGate(h);
    expect(result.kind).toBe('deny');
    expect(result.reason).toContain('验收被取消');
    expect(h.governor.snapshot(h.agent).record?.lastVerify?.aborted).toBe(true);
  });

  it('reports infrastructure errors instead of completing', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.shell.replies.push({ throw: 'spawn exploded' });
    const { result, nextCalled } = await runGate(h);
    expect(nextCalled).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.reason).toContain('验收无法执行：spawn exploded');
    const rec = h.governor.snapshot(h.agent).record!;
    expect(rec.lastVerify).toMatchObject({ verdict: 'fail', exitCode: null, error: 'spawn exploded' });
    expect(rec.verifyFailures).toBe(1);
  });

  it('fails closed when no shell service is available', async () => {
    const clock = new FakeClock();
    const goals = new FakeGoals(clock.now);
    const store = new MemoryStore();
    const governor = new Governor({
      goals, store, shell: () => undefined as unknown as ShellLike, workdir: () => 'C:/repo', now: clock.now, logger: { warn: () => {} },
    });
    cleanups.push(() => governor.dispose());
    const agent = makeAgent();
    await governor.arm(agent, { sessionId: SID, objective: 'x', verifyCommand: 'npm test', maxWallMinutes: 0, maxStallRounds: 0 });
    const box = allowNext();
    const result: any = await governor.gate({ name: 'update_goal', agent, arguments: { goal_id: 'goal-1', action: 'complete' } }, box.next as never);
    expect(box.called).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.reason).toContain('没有可用的 shell 服务');
    expect(governor.snapshot(agent).record?.lastVerify).toMatchObject({ verdict: 'fail', exitCode: null, error: 'NO_SHELL' });
  });

  it('passes unrelated tools and actions straight through', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    const box = allowNext();
    expect(await h.governor.gate({ name: 'write', agent: h.agent, arguments: { action: 'complete' } }, box.next as never)).toEqual({ kind: 'allow' });
    expect(await h.governor.gate({ name: 'update_goal', agent: h.agent, arguments: { action: 'pause' } }, box.next as never)).toEqual({ kind: 'allow' });
    expect(await h.governor.gate({ name: 'update_goal', agent: h.agent, arguments: { action: 'edit', goal_id: 'goal-1' } }, box.next as never)).toEqual({ kind: 'allow' });
    expect(await h.governor.gate({ name: 'update_goal', agent: h.agent, arguments: { goal_id: 'other-goal', action: 'complete' } }, box.next as never)).toEqual({ kind: 'allow' });
    expect(await h.governor.gate({ name: 'update_goal', arguments: { goal_id: 'goal-1', action: 'complete' } }, box.next as never)).toEqual({ kind: 'allow' });
    expect(box.called).toBe(5);
    expect(h.shell.calls).toHaveLength(0);
  });

  it('allows completion without verification when no command was configured', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    const snap = await arm(h, { verifyCommand: '   ' });
    expect(snap.record?.verify).toBeNull();
    const { result, nextCalled } = await runGate(h);
    expect(result).toEqual({ kind: 'allow' });
    expect(nextCalled).toBe(1);
    expect(h.shell.calls).toHaveLength(0);
    expect(h.governor.snapshot(h.agent).record?.verifiedBy).toBeNull();
    h.goals.complete(h.agent, { id: 'goal-1', revision: 1 });
    h.governor.handleGoalChanged({ agent: h.agent, change: { operation: 'complete' } });
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('complete-unverified');
  });

  it('refuses completion attempts while the goal is paused', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    await h.governor.pause(h.agent);
    const { result, nextCalled } = await runGate(h);
    expect(nextCalled).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.info).toEqual({ name: 'AstraGoalNotActive', code: 'ASTRA_GOAL_NOT_ACTIVE' });
    expect(h.shell.calls).toHaveLength(0);
    await h.governor.resume(h.agent);
    h.shell.replies.push({ exitCode: 0 });
    expect((await runGate(h)).result).toEqual({ kind: 'allow' });
  });

  it('tells the model not to complete again once the goal is already finished', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.shell.replies.push({ exitCode: 0 });
    expect((await runGate(h)).result).toEqual({ kind: 'allow' });
    h.goals.complete(h.agent, { id: 'goal-1', revision: 1 });
    h.governor.handleGoalChanged({ agent: h.agent, change: { operation: 'complete' } });
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('complete-verified');
    const callsBefore = h.shell.calls.length;
    const again = await runGate(h);
    expect(again.nextCalled).toBe(0);
    expect(again.result).toMatchObject({
      kind: 'deny',
      info: { name: 'AstraGoalAlreadyComplete', code: 'ASTRA_GOAL_ALREADY_COMPLETE' },
    });
    expect(h.shell.calls).toHaveLength(callsBefore);
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('complete-verified');
  });

  it('coalesces concurrent completion attempts into one verification run', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    let release!: (reply: ShellReply) => void;
    let entered!: () => void;
    const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
    h.shell.handler = async () => {
      entered();
      return await new Promise<ShellReply>(resolve => { release = resolve; });
    };
    const box1 = allowNext();
    const box2 = allowNext();
    const p1 = h.governor.gate(gateCall(h), box1.next as never);
    const p2 = h.governor.gate(gateCall(h), box2.next as never);
    await enteredPromise;
    expect(h.shell.calls).toHaveLength(1);
    release({ exitCode: 0 });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ kind: 'allow' });
    expect(r2).toEqual({ kind: 'allow' });
    expect(box1.called).toBe(1);
    expect(box2.called).toBe(1);
    expect(h.shell.calls).toHaveLength(1);
    expect(h.governor.snapshot(h.agent).record?.verifyFailures).toBe(0);
    // A later, sequential attempt runs the command again.
    h.shell.handler = undefined;
    h.shell.replies.push({ exitCode: 0 });
    expect((await runGate(h)).result).toEqual({ kind: 'allow' });
    expect(h.shell.calls).toHaveLength(2);
  });
});

describe('pause / resume / force-complete', () => {
  it('pauses by user request and resumes with a fresh wall-clock budget', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.clock.advance(5_000);
    const paused = await h.governor.pause(h.agent);
    expect(paused.liveGoal).toMatchObject({ phase: 'paused', activation: 'disarmed' });
    expect(paused.record?.phase).toBe('paused');
    expect(paused.record?.pauseReason).toEqual({ code: 'user', at: h.clock.t });

    const again = await h.governor.pause(h.agent);
    expect(again.record?.phase).toBe('paused');
    expect(h.goals.calls.filter(c => c === 'pause')).toHaveLength(1);

    h.clock.advance(10_000);
    const resumed = await h.governor.resume(h.agent);
    expect(resumed.liveGoal).toMatchObject({ phase: 'active', activation: 'armed' });
    expect(resumed.record?.phase).toBe('running');
    expect(resumed.record?.pauseReason).toBeNull();
    expect(resumed.record?.armedAt).toBe(h.clock.t);
    const already = await h.governor.resume(h.agent);
    expect(already.record?.phase).toBe('running');
    expect(h.goals.calls.filter(c => c === 'resume')).toHaveLength(1);
  });

  it('propagates pause and resume failures from the native goal service', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.goals.failNext('pause', 'cannot pause');
    await expect(h.governor.pause(h.agent)).rejects.toMatchObject({ code: 'GOAL_API_ERROR', message: expect.stringContaining('cannot pause') });
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('running');
    await h.governor.pause(h.agent);
    h.goals.failNext('resume', 'cannot resume');
    await expect(h.governor.resume(h.agent)).rejects.toMatchObject({ code: 'GOAL_API_ERROR' });
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('paused');
  });

  it('refuses to resume a goal that already exhausted its round budget', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxGoalRounds: 2 });
    await h.governor.pause(h.agent);
    h.goals.goal!.roundsStarted = 2;
    await expect(h.governor.resume(h.agent)).rejects.toMatchObject({ code: 'ROUND_LIMIT', status: 409 });
    expect(h.goals.calls).not.toContain('resume');
  });

  it('maps a round-budget error raised by the goal service to ROUND_LIMIT', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxGoalRounds: 4 });
    await h.governor.pause(h.agent);
    h.goals.failNext('resume', 'goal exhausted 4 goal rounds; increase maxGoalRounds before resuming');
    await expect(h.governor.resume(h.agent)).rejects.toMatchObject({ code: 'ROUND_LIMIT' });
  });

  it('reports pauses and resumes that originate from the native goal as external', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.goals.pause(h.agent, { id: 'goal-1', revision: 1 });
    h.governor.handleGoalChanged({ agent: h.agent, change: { operation: 'pause' } });
    let snap = h.governor.snapshot(h.agent);
    expect(snap.record?.phase).toBe('paused');
    expect(snap.record?.pauseReason).toMatchObject({ code: 'external' });

    const pausedGoal = h.goals.goal!;
    h.goals.resume(h.agent, { id: pausedGoal.id, revision: pausedGoal.revision });
    h.governor.handleGoalChanged({ agent: h.agent, change: { operation: 'resume' } });
    snap = h.governor.snapshot(h.agent);
    expect(snap.record?.phase).toBe('running');
    expect(snap.record?.pauseReason).toBeNull();
  });

  it('mirrors a blocked goal and allows resuming it', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.goals.block(h.agent, { id: 'goal-1', revision: 1 }, { code: 'round-limit', message: 'no more rounds' });
    h.governor.handleGoalChanged({ agent: h.agent, change: { operation: 'block' } });
    const blocked = h.governor.snapshot(h.agent);
    expect(blocked.record?.phase).toBe('blocked');
    expect(blocked.liveGoal?.blockedReason).toEqual({ code: 'round-limit', message: 'no more rounds' });
    const resumed = await h.governor.resume(h.agent);
    expect(resumed.record?.phase).toBe('running');
    expect(resumed.liveGoal?.phase).toBe('active');
  });

  it('force-complete marks the goal as completed by a human and restores state on failure', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.goals.failNext('complete', 'disk full');
    await expect(h.governor.forceComplete(h.agent)).rejects.toMatchObject({ code: 'GOAL_API_ERROR' });
    let snap = h.governor.snapshot(h.agent);
    expect(snap.record?.phase).toBe('running');
    expect(snap.record?.verifiedBy).toBeNull();
    // A failed force-complete must not let a model completion masquerade as gate-verified.
    expect((await runGate(h)).result).toEqual({ kind: 'allow' });
    expect(h.governor.snapshot(h.agent).record?.verifiedBy).toBe('gate');

    const done = await h.governor.forceComplete(h.agent);
    expect(done.liveGoal?.phase).toBe('complete');
    expect(done.record?.phase).toBe('complete-by-human');
    expect(done.record?.verifiedBy).toBe('human');
    const again = await h.governor.forceComplete(h.agent);
    expect(again.record?.phase).toBe('complete-by-human');
  });

  it('reports an unverified completion when the goal was completed outside the gate', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.goals.complete(h.agent, { id: 'goal-1', revision: 1 });
    h.governor.handleGoalChanged({ agent: h.agent, change: { operation: 'complete' } });
    const snap = h.governor.snapshot(h.agent);
    expect(snap.liveGoal?.phase).toBe('complete');
    expect(snap.record?.phase).toBe('complete-unverified');
    expect(snap.record?.verifiedBy).toBeNull();
    await expect(arm(h)).rejects.toMatchObject({ code: 'ALREADY_MANAGED' });
  });
});

describe('wall-clock brake', () => {
  it('pauses the goal when the budget is exceeded and restarts it on resume', async () => {
    vi.useFakeTimers();
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxWallMinutes: 1 });
    const t0 = h.clock.t;

    h.clock.advance(59_000);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('running');

    h.clock.advance(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    let snap = h.governor.snapshot(h.agent);
    expect(h.goals.goal?.phase).toBe('paused');
    expect(snap.record?.phase).toBe('paused');
    expect(snap.record?.pauseReason).toEqual({ code: 'wall-time', minutes: 1, at: t0 + 60_000 });

    // A timer that fires slightly early re-arms itself instead of pausing.
    const resumed = await h.governor.resume(h.agent);
    expect(resumed.record?.phase).toBe('running');
    expect(resumed.record?.armedAt).toBe(t0 + 60_000);
    h.clock.advance(59_500);
    await vi.advanceTimersByTimeAsync(60_000);
    snap = h.governor.snapshot(h.agent);
    expect(snap.record?.phase).toBe('running');

    h.clock.advance(1_000);
    await vi.advanceTimersByTimeAsync(60_000);
    snap = h.governor.snapshot(h.agent);
    expect(snap.record?.phase).toBe('paused');
    expect(snap.record?.pauseReason).toMatchObject({ code: 'wall-time', minutes: 1 });
  });

  it('a failed wall-clock pause keeps the goal running and logs the failure', async () => {
    vi.useFakeTimers();
    const warnings: string[] = [];
    const h = setup({ onWarn: msg => warnings.push(msg) });
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxWallMinutes: 1 });
    h.goals.failNext('pause', 'temporary failure');
    h.clock.advance(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    const snap = h.governor.snapshot(h.agent);
    expect(snap.record?.phase).toBe('running');
    expect(h.goals.goal?.phase).toBe('active');
    expect(warnings.some(w => w.includes('wall-clock pause failed') && w.includes('temporary failure'))).toBe(true);
  });

  it('disabling the wall brake leaves the goal running', async () => {
    vi.useFakeTimers();
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxWallMinutes: 0 });
    h.clock.advance(10_000_000);
    await vi.advanceTimersByTimeAsync(10_000_000);
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('running');
    expect(h.goals.goal?.phase).toBe('active');
  });
});

describe('stall brake', () => {
  function claim(h: Harness, round: number, extra: Record<string, unknown> = {}) {
    return h.governor.handleInboxClaimed({
      agent: h.agent,
      message: { source: { kind: 'goal', goalId: 'goal-1', revision: 1, round, ...extra } },
    });
  }
  function tool(h: Harness, name: string, isError = false) {
    return h.governor.handleToolResult({ name, agent: h.agent }, { isError });
  }

  it('counts productive rounds and pauses after consecutive rounds without progress', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxStallRounds: 2 });

    await claim(h, 1);
    expect(h.governor.snapshot(h.agent).record?.progress).toEqual({ round: 1, hadProgressThisRound: false, stallRounds: 0 });
    tool(h, 'write'); // successful file write inside round 1 = progress
    expect(h.governor.snapshot(h.agent).record?.progress.hadProgressThisRound).toBe(true);

    await claim(h, 2); // round 1 had progress -> stall counter resets, round 2 starts clean
    expect(h.governor.snapshot(h.agent).record?.progress).toEqual({ round: 2, hadProgressThisRound: false, stallRounds: 0 });
    tool(h, 'write', true); // failed write does not count
    tool(h, 'read'); // not a progress tool
    expect(h.governor.snapshot(h.agent).record?.progress.hadProgressThisRound).toBe(false);

    await claim(h, 2); // duplicate claim for the same round is ignored
    await claim(h, 3); // round 2 made no progress -> stall 1
    let rec = h.governor.snapshot(h.agent).record!;
    expect(rec.progress).toEqual({ round: 3, hadProgressThisRound: false, stallRounds: 1 });
    expect(h.goals.goal?.phase).toBe('active');

    await claim(h, 4); // round 3 made no progress -> stall 2 == limit -> pause
    rec = h.governor.snapshot(h.agent).record!;
    expect(rec.progress.stallRounds).toBe(2);
    expect(rec.phase).toBe('paused');
    expect(rec.pauseReason).toMatchObject({ code: 'stall', stallRounds: 2, limit: 2 });
    expect(h.goals.goal?.phase).toBe('paused');
    expect(h.goals.calls.filter(c => c === 'pause')).toHaveLength(1);

    // Claims that arrive after the pause are ignored.
    await claim(h, 5);
    expect(h.governor.snapshot(h.agent).record?.progress.round).toBe(4);

    const resumed = await h.governor.resume(h.agent);
    expect(resumed.record?.phase).toBe('running');
    expect(resumed.record?.progress.stallRounds).toBe(0);
    expect(resumed.record?.progress.hadProgressThisRound).toBe(false);
  });

  it('ignores claims from other sources, other goals and non-positive rounds', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxStallRounds: 1 });
    await h.governor.handleInboxClaimed({ agent: h.agent, message: { source: { kind: 'user' } } });
    await claim(h, 1, { goalId: 'other' });
    await claim(h, 0);
    await claim(h, -1);
    expect(h.governor.snapshot(h.agent).record?.progress).toEqual({ round: 0, hadProgressThisRound: false, stallRounds: 0 });
    await h.governor.handleInboxClaimed({ message: { source: { kind: 'goal', round: 3 } } });
    expect(h.governor.snapshot(h.agent).record?.progress.round).toBe(0);
  });

  it('tool results are ignored outside a goal round', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxStallRounds: 1 });
    tool(h, 'write');
    expect(h.governor.snapshot(h.agent).record?.progress.hadProgressThisRound).toBe(false);
  });

  it('a failed acceptance attempt counts as activity and resets the stall counter', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxStallRounds: 2 });
    await claim(h, 1);
    await claim(h, 2); // round 1 no progress -> stall 1
    expect(h.governor.snapshot(h.agent).record?.progress.stallRounds).toBe(1);
    h.shell.replies.push({ exitCode: 1, stderr: 'nope' });
    expect((await runGate(h)).result.kind).toBe('deny');
    let rec = h.governor.snapshot(h.agent).record!;
    expect(rec.progress).toEqual({ round: 2, hadProgressThisRound: true, stallRounds: 0 });
    expect(rec.verifyFailures).toBe(1);
    await claim(h, 3); // round 2 had a verification attempt -> stall stays 0
    rec = h.governor.snapshot(h.agent).record!;
    expect(rec.progress).toMatchObject({ round: 3, stallRounds: 0 });
    expect(h.goals.goal?.phase).toBe('active');
  });

  it('a failed stall pause leaves the goal running until the next claim', async () => {
    const warnings: string[] = [];
    const h = setup({ onWarn: msg => warnings.push(msg) });
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxStallRounds: 1 });
    await claim(h, 1);
    h.goals.failNext('pause', 'pause refused');
    await claim(h, 2);
    expect(h.goals.goal?.phase).toBe('active');
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('running');
    expect(warnings.some(w => w.includes('stall pause failed'))).toBe(true);
    await claim(h, 3);
    expect(h.goals.goal?.phase).toBe('paused');
    expect(h.governor.snapshot(h.agent).record?.pauseReason).toMatchObject({ code: 'stall' });
  });
});

describe('native goal mirroring', () => {
  it('mirrors an objective edit made through the native goal', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.goals.edit(h.agent, { id: 'goal-1', revision: 1 }, { objective: 'a sharper objective', maxGoalRounds: 10 });
    h.governor.handleGoalChanged({ agent: h.agent, change: { operation: 'edit' } });
    const snap = h.governor.snapshot(h.agent);
    expect(snap.record?.objective).toBe('a sharper objective');
    expect(snap.liveGoal?.objective).toBe('a sharper objective');
    expect(snap.liveGoal?.maxGoalRounds).toBe(10);
    expect(snap.record?.maxGoalRounds).toBe(64);
  });

  it('ignores malformed goal change payloads', () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    expect(() => h.governor.handleGoalChanged(undefined)).not.toThrow();
    expect(() => h.governor.handleGoalChanged({ change: { operation: 'edit' } })).not.toThrow();
  });
});

describe('prompt policy and configuration', () => {
  it('exposes the acceptance policy to the model only while a verified goal is running', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    expect(h.governor.promptTextFor(SID)).toBe('');
    await arm(h);
    const text = h.governor.promptTextFor(SID);
    expect(text).toContain('npm test');
    expect(text).toContain('update_goal');
    expect(text).toContain('exits 0');

    h.governor.setConfig({ promptHint: false });
    expect(h.governor.promptTextFor(SID)).toBe('');
    h.governor.setConfig({ promptHint: true });
    expect(h.governor.promptTextFor(SID)).toContain('npm test');

    await h.governor.pause(h.agent);
    expect(h.governor.promptTextFor(SID)).toBe('');
    await h.governor.resume(h.agent);
    expect(h.governor.promptTextFor(SID)).toContain('npm test');
    await h.governor.clear(h.agent);
    expect(h.governor.promptTextFor(SID)).toBe('');
  });

  it('omits the prompt policy when the goal has no verify command', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { verifyCommand: '' });
    expect(h.governor.promptTextFor(SID)).toBe('');
  });

  it('updates and persists config, clamping values and notifying subscribers', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    const seen: any[] = [];
    const unsubscribe = h.governor.subscribe(snap => seen.push(snap));
    const cfg = h.governor.setConfig({
      defaultMaxWallMinutes: 99_999,
      defaultMaxGoalRounds: 12,
      progressTools: ['write', ' write ', 'edit'],
      promptHint: false,
      maxWallMinutesCeil: 1,
    });
    expect(cfg).toMatchObject({ defaultMaxWallMinutes: 1_440, defaultMaxGoalRounds: 12, progressTools: ['write', 'edit'], promptHint: false });
    expect(cfg.maxWallMinutesCeil).toBe(1_440);
    expect(h.store.readConfig()).toEqual(cfg);
    expect(seen.at(-1).config).toEqual(cfg);
    expect(h.governor.getConfig()).toEqual(cfg);
    unsubscribe();
    h.governor.setConfig({ defaultMaxWallMinutes: 30 });
    expect(seen).toHaveLength(1);
    expect(h.governor.getConfig().defaultMaxWallMinutes).toBe(30);
  });

  it('uses the configured progress tool list', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    h.governor.setConfig({ progressTools: ['custom_writer'] });
    await arm(h, { maxStallRounds: 2 });
    await h.governor.handleInboxClaimed({ agent: h.agent, message: { source: { kind: 'goal', goalId: 'goal-1', round: 1 } } });
    h.governor.handleToolResult({ name: 'write', agent: h.agent }, { isError: false });
    expect(h.governor.snapshot(h.agent).record?.progress.hadProgressThisRound).toBe(false);
    h.governor.handleToolResult({ name: 'custom_writer', agent: h.agent }, { isError: false });
    expect(h.governor.snapshot(h.agent).record?.progress.hadProgressThisRound).toBe(true);
  });
});

describe('persistence across a host restart', () => {
  let dir: string;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('reloads the record, reparks a disarmed native goal, and resumes with a fresh budget', async () => {
    dir = mkdtempSync(join(tmpdir(), 'astra-gov-'));
    const clock = new FakeClock();
    const agent = makeAgent();
    const goals1 = new FakeGoals(clock.now);
    const gov1 = new Governor({
      goals: goals1, store: new FileStore(dir), shell: () => new FakeShell(), workdir: () => 'C:/repo', now: clock.now, logger: { warn: () => {} },
    });
    await gov1.arm(agent, { sessionId: SID, objective: 'survive a restart', verifyCommand: 'npm test', maxWallMinutes: 30, maxStallRounds: 2 });
    gov1.dispose();

    // New host process: same native goal id, but session start leaves it disarmed until a human resumes.
    clock.advance(120_000);
    const goals2 = new FakeGoals(clock.now);
    const fresh = goals2.create(agent, { objective: 'survive a restart', maxGoalRounds: 64 });
    expect(fresh.id).toBe('goal-1');
    goals2.goal!.activation = 'disarmed';
    const shell2 = new FakeShell();
    const gov2 = new Governor({
      goals: goals2, store: new FileStore(dir), shell: () => shell2, workdir: () => 'C:/repo', now: clock.now, logger: { warn: () => {} },
    });
    cleanups.push(() => gov2.dispose());

    const parked = gov2.snapshot(agent);
    expect(parked.record).toMatchObject({ goalId: 'goal-1', phase: 'paused', objective: 'survive a restart', verifyFailures: 0 });
    expect(parked.record?.pauseReason).toMatchObject({ code: 'host' });
    expect(parked.record?.armedAt).toBe(clock.t - 120_000);
    expect(new FileStore(dir).readRecord(SID)?.phase).toBe('paused');

    const resumed = await gov2.resume(agent);
    expect(resumed.record?.phase).toBe('running');
    expect(resumed.record?.armedAt).toBe(clock.t);
    expect(resumed.liveGoal).toMatchObject({ phase: 'active', activation: 'armed' });
    expect(resumed.record?.verify).toEqual({ command: 'npm test', timeoutMs: 600_000 });
    expect(resumed.record?.verifyFailures).toBe(0);
  });

  it('keeps the configured defaults on disk for the next host process', () => {
    dir = mkdtempSync(join(tmpdir(), 'astra-gov-cfg-'));
    const store = new FileStore(dir);
    const gov1 = new Governor({
      goals: new FakeGoals(), store, shell: () => new FakeShell(), workdir: () => 'C:/repo', now: () => 1, logger: { warn: () => {} },
    });
    gov1.setConfig({ defaultMaxWallMinutes: 25, defaultMaxStallRounds: 4, promptHint: false });
    gov1.dispose();
    const gov2 = new Governor({
      goals: new FakeGoals(), store: new FileStore(dir), shell: () => new FakeShell(), workdir: () => 'C:/repo', now: () => 1, logger: { warn: () => {} },
    });
    cleanups.push(() => gov2.dispose());
    expect(gov2.getConfig()).toMatchObject({ defaultMaxWallMinutes: 25, defaultMaxStallRounds: 4, promptHint: false });
  });
});

describe('one-click pending mode', () => {
  function userMessage(text?: string, blocks?: unknown[]) {
    return {
      source: { kind: 'user', rpcId: 'rpc-1' },
      content: blocks ?? (text === undefined ? [] : [{ type: 'text', text }]),
    };
  }

  it('turns the next direct user message into a goal with the configured default verify command', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    h.governor.setConfig({ defaultVerifyCommand: '  npm   test  ' });
    expect(h.governor.setPending(h.agent, true).pending).toBe(true);
    expect(h.goals.calls).toEqual([]);

    // Other message sources (goal rounds, retries, other agents) never consume pending mode.
    await h.governor.handleInboxInserted({ agent: h.agent, message: { source: { kind: 'goal', round: 1 }, content: [{ type: 'text', text: 'internal' }] } });
    await h.governor.handleInboxInserted({ agent: makeAgent('other'), message: userMessage('wrong session') });
    expect(h.governor.snapshot(h.agent).pending).toBe(true);
    expect(h.goals.calls).toEqual([]);

    await h.governor.handleInboxInserted({ agent: h.agent, message: userMessage('修复登录并跑通全部测试') });
    expect(h.goals.calls).toEqual(['create']);
    const snap = h.governor.snapshot(h.agent);
    expect(snap.pending).toBe(false);
    expect(snap.record).toMatchObject({
      goalId: 'goal-1',
      objective: '修复登录并跑通全部测试',
      verify: { command: 'npm   test', timeoutMs: 600_000 },
      maxWallMinutes: 90,
      maxStallRounds: 3,
      maxGoalRounds: 64,
      phase: 'running',
    });
  });

  it('leaves pending on for contentless prompts and consumes only one text prompt', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    h.governor.setPending(h.agent, true);
    await h.governor.handleInboxInserted({ agent: h.agent, message: userMessage(undefined, []) });
    expect(h.governor.snapshot(h.agent).pending).toBe(true);
    expect(h.goals.calls).toEqual([]);

    await h.governor.handleInboxInserted({ agent: h.agent, message: userMessage('first task') });
    await h.governor.handleInboxInserted({ agent: h.agent, message: userMessage('second task') });
    expect(h.goals.calls).toEqual(['create']);
    expect(h.governor.snapshot(h.agent).record?.objective).toBe('first task');
  });

  it('uses a fallback objective for attachment-only prompts and truncates oversized text', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    h.governor.setPending(h.agent, true);
    await h.governor.handleInboxInserted({
      agent: h.agent,
      message: userMessage(undefined, [{ type: 'image', source: 'attachment-1' }]),
    });
    expect(h.governor.snapshot(h.agent).record?.objective).toBe('完成我在本会话中发送的任务（含附件）。');

    const h2 = setup({ agent: makeAgent('session-2') });
    cleanups.push(() => h2.governor.dispose());
    const long = 'x'.repeat(9_000);
    h2.governor.setPending(h2.agent, true);
    await h2.governor.handleInboxInserted({ agent: h2.agent, message: userMessage(long) });
    const objective = h2.governor.snapshot(h2.agent).record!.objective;
    expect(objective.length).toBe(8_000);
    expect(objective.endsWith('…')).toBe(true);
  });

  it('cancels pending on demand and refuses to arm over an existing unfinished goal', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    h.governor.setPending(h.agent, true);
    expect(h.governor.setPending(h.agent, false).pending).toBe(false);

    await arm(h);
    expect(() => h.governor.setPending(h.agent, true)).toThrowError(/unfinished managed persistent goal/);

    const native = setup({ agent: makeAgent('session-native') });
    cleanups.push(() => native.governor.dispose());
    native.goals.create(native.agent, { objective: 'native goal', maxGoalRounds: 10 });
    expect(() => native.governor.setPending(native.agent, true)).toThrowError(/native goal/);
  });

  it('can start a fresh goal after a terminal managed goal and keeps pending memory-only', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    await h.governor.forceComplete(h.agent);
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('complete-by-human');

    expect(h.governor.setPending(h.agent, true).pending).toBe(true);
    await h.governor.handleInboxInserted({ agent: h.agent, message: userMessage('a brand new task') });
    const snap = h.governor.snapshot(h.agent);
    expect(snap.pending).toBe(false);
    expect(snap.record).toMatchObject({ goalId: 'goal-2', objective: 'a brand new task', phase: 'running', verifyFailures: 0 });
    expect(h.goals.calls.filter(c => c === 'create')).toHaveLength(2);
  });

  it('refuses to arm pending while the agent is still replying', () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    Object.assign(h.agent, { status: 'running' });
    expect(() => h.governor.setPending(h.agent, true)).toThrowError(/current response/);
    expect(h.governor.snapshot(h.agent).pending).toBe(false);

    Object.assign(h.agent, { status: 'idle' });
    expect(h.governor.setPending(h.agent, true).pending).toBe(true);
  });
});

describe('consecutive acceptance-failure brake', () => {
  it('pauses on the configured failure streak and resets the streak after a human resume', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxVerifyFailures: 2 });
    h.shell.replies.push(
      { exitCode: 1, stderr: 'first broken test' },
      { exitCode: 2, stdout: 'second broken test' },
      { exitCode: 0, stdout: 'finally green' },
    );

    const first = await runGate(h);
    expect(first.nextCalled).toBe(0);
    expect(first.result.kind).toBe('deny');
    expect(h.governor.snapshot(h.agent).record).toMatchObject({
      phase: 'running', verifyFailures: 1, consecutiveVerifyFailures: 1, verifiedBy: null,
    });
    expect(h.governor.snapshot(h.agent).liveGoal?.phase).toBe('active');

    const second = await runGate(h);
    expect(second.nextCalled).toBe(0);
    expect(second.result).toMatchObject({
      kind: 'deny',
      info: { name: 'AstraVerifyError', code: 'ASTRA_VERIFY_FAILED' },
    });
    expect(second.result.reason).toContain('连续 2 次验收失败，达到上限 2 次');
    expect(second.result.reason).toContain('自动暂停');
    expect(second.result.reason).toContain('second broken test');

    const paused = h.governor.snapshot(h.agent);
    expect(paused.liveGoal?.phase).toBe('paused');
    expect(paused.record).toMatchObject({
      phase: 'paused',
      pauseReason: { code: 'verify-failures', failures: 2, limit: 2 },
      verifyFailures: 2,
      consecutiveVerifyFailures: 2,
      verifiedBy: null,
    });
    expect(paused.record?.lastVerify).toMatchObject({ exitCode: 2, verdict: 'fail', round: 0 });
    expect(h.goals.calls.filter(c => c === 'pause')).toHaveLength(1);

    h.clock.advance(1_000);
    const resumed = await h.governor.resume(h.agent);
    expect(resumed.record).toMatchObject({
      phase: 'running',
      armedAt: h.clock.t,
      consecutiveVerifyFailures: 0,
      verifyFailures: 2,
    });
    expect(resumed.record?.pauseReason).toBeNull();
    expect(resumed.liveGoal).toMatchObject({ phase: 'active', activation: 'armed' });

    const third = await runGate(h);
    expect(third.nextCalled).toBe(1);
    expect(third.result).toEqual({ kind: 'allow' });
    expect(h.governor.snapshot(h.agent).record).toMatchObject({
      phase: 'running', verifyFailures: 2, consecutiveVerifyFailures: 0, verifiedBy: 'gate',
    });
  });

  it('clears the provisional gate approval when the native complete update reports an error', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.shell.replies.push({ exitCode: 0, stdout: 'green' });

    const passed = await runGate(h);
    expect(passed.nextCalled).toBe(1);
    expect(h.governor.snapshot(h.agent).record?.verifiedBy).toBe('gate');

    h.governor.handleToolResult(
      { name: 'update_goal', agent: h.agent },
      { content: [{ type: 'text', text: 'Error: native complete failed' }], isError: true },
    );
    expect(h.governor.snapshot(h.agent).record).toMatchObject({
      phase: 'running', verifiedBy: null, consecutiveVerifyFailures: 0,
    });

    h.goals.complete(h.agent, { id: 'goal-1', revision: 1 });
    h.governor.handleGoalChanged({
      agent: h.agent,
      change: { operation: 'complete', ref: { id: 'goal-1', revision: 2 } },
    });
    const finished = h.governor.snapshot(h.agent).record;
    expect(finished).toMatchObject({ phase: 'complete-unverified', verifiedBy: null });
  });

  it('does not mislabel the native goal as verified when completion happened after the gate but without the gate flag', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    // Terminal update observed by goal events without a prior gate pass or human force-complete.
    h.goals.complete(h.agent, { id: 'goal-1', revision: 1 });
    h.governor.handleGoalChanged({
      agent: h.agent,
      change: { operation: 'complete', ref: { id: 'goal-1', revision: 2 } },
    });
    expect(h.governor.snapshot(h.agent).record).toMatchObject({
      phase: 'complete-unverified', verifiedBy: null,
    });
  });

  it('a successful verification resets a one-failure streak before the limit is reached', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxVerifyFailures: 2 });
    h.shell.replies.push(
      { exitCode: 1, stderr: 'flaky first' },
      { exitCode: 0, stdout: 'ok now' },
      { exitCode: 1, stderr: 'later regression' },
    );
    await runGate(h);
    expect(h.governor.snapshot(h.agent).record?.consecutiveVerifyFailures).toBe(1);
    const passed = await runGate(h);
    expect(passed.nextCalled).toBe(1);
    expect(h.governor.snapshot(h.agent).record).toMatchObject({
      phase: 'running', consecutiveVerifyFailures: 0, verifyFailures: 1,
    });
    await runGate(h);
    expect(h.governor.snapshot(h.agent).record).toMatchObject({
      phase: 'running', consecutiveVerifyFailures: 1, verifyFailures: 2,
    });
  });

  it('zero disables automatic pausing while still reporting failed verifications', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxVerifyFailures: 0 });
    h.shell.replies.push(
      { exitCode: 1, stderr: 'bad one' },
      { exitCode: 1, stderr: 'bad two' },
      { exitCode: 1, stderr: 'bad three' },
    );
    for (let i = 0; i < 3; i += 1) {
      const outcome = await runGate(h);
      expect(outcome.nextCalled).toBe(0);
      expect(outcome.result.kind).toBe('deny');
      expect(outcome.result.reason).toContain('目标仍保持 active');
    }
    const snap = h.governor.snapshot(h.agent);
    expect(snap.liveGoal?.phase).toBe('active');
    expect(snap.record).toMatchObject({
      phase: 'running', maxVerifyFailures: 0, verifyFailures: 3,
      consecutiveVerifyFailures: 3, pauseReason: null,
    });
    expect(h.goals.calls.filter(c => c === 'pause')).toHaveLength(0);
  });

  it('keeps the goal running when the automatic pause itself fails or times out the gate', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxVerifyFailures: 1, maxWallMinutes: 1 });
    h.governor.setConfig({}); // keep config path exercised
    h.shell.replies.push({ exitCode: 1, stderr: 'still broken' });
    h.goals.failNext('pause', 'native pause unavailable');
    const outcome = await runGate(h);
    expect(outcome.nextCalled).toBe(0);
    expect(outcome.result.kind).toBe('deny');
    expect(outcome.result.reason).toContain('still broken');
    expect(h.governor.snapshot(h.agent).liveGoal?.phase).toBe('active');
    expect(h.governor.snapshot(h.agent).record).toMatchObject({
      phase: 'running', pauseReason: null, consecutiveVerifyFailures: 1,
    });
  });

  it('does not double-pause or lose the failed-attempt count when native pause resolves after another closer', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxVerifyFailures: 1 });
    h.shell.replies.push({ exitCode: 1, stderr: 'needs repair' });
    await runGate(h);
    expect(h.governor.snapshot(h.agent).record?.phase).toBe('paused');
    // A duplicate native pause observation must not fire a second pause or reset the audit trail.
    expect(h.goals.calls.filter(c => c === 'pause')).toHaveLength(1);
    expect(h.governor.snapshot(h.agent).record).toMatchObject({
      phase: 'paused', verifyFailures: 1, consecutiveVerifyFailures: 1,
      pauseReason: { code: 'verify-failures', failures: 1, limit: 1 },
    });
  });

  it('runs acceptance under the calling session sandbox policy rather than the deployment default', async () => {
    const agent = makeAgent();
    const policy = { mode: 'danger-full-access', workspaceRoot: 'C:/repo', sessionId: SID };
    const calls: unknown[] = [];
    const h = setup({
      agent,
      sandboxPolicy: (who) => {
        calls.push(who);
        return policy;
      },
    });
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxVerifyFailures: 0 });
    h.shell.replies.push({ exitCode: 0, stdout: 'ok' });
    const outcome = await runGate(h);
    expect(outcome.nextCalled).toBe(1);
    expect(calls).toEqual([agent]);
    expect(h.shell.calls[0]?.sandboxPolicy).toEqual(policy);
  });

  it('reports a sandbox-policy resolution failure as a failed verification without spawning a shell', async () => {
    const h = setup({
      sandboxPolicy: () => {
        throw new Error('sandbox policy unavailable');
      },
    });
    cleanups.push(() => h.governor.dispose());
    await arm(h, { maxVerifyFailures: 0 });
    const outcome = await runGate(h);
    expect(outcome.nextCalled).toBe(0);
    expect(outcome.result.kind).toBe('deny');
    expect(outcome.result.reason).toContain('验收无法执行：sandbox policy unavailable');
    expect(h.shell.calls).toHaveLength(0);
    expect(h.governor.snapshot(h.agent).record).toMatchObject({
      phase: 'running', verifyFailures: 1, consecutiveVerifyFailures: 1,
    });
  });
});

describe('model-reported blocked governance', () => {
  function blockCall(h: Harness, extra: Record<string, unknown> = {}) {
    return {
      callId: 'block-1',
      name: 'update_goal',
      agent: h.agent,
      arguments: { goal_id: 'goal-1', revision: 1, action: 'blocked', blocked_reason: '缺少生产环境 API key', ...extra },
    };
  }

  it('converts blocked into a human-confirmed pause instead of ending the goal', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    const box = allowNext();
    const result: any = await h.governor.gate(blockCall(h), box.next as never);
    expect(box.called).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.info).toEqual({ name: 'AstraBlockedPaused', code: 'ASTRA_BLOCKED_PAUSED' });
    expect(result.reason).toContain('缺少生产环境 API key');
    expect(h.goals.calls).toEqual(['create', 'pause']);
    expect(h.goals.calls).not.toContain('block');
    const snap = h.governor.snapshot(h.agent);
    expect(snap.liveGoal?.phase).toBe('paused');
    expect(snap.record?.phase).toBe('paused');
    expect(snap.record?.pauseReason).toMatchObject({ code: 'model-blocked', message: '缺少生产环境 API key' });
    expect(snap.record?.verifiedBy).toBeNull();

    const resumed = await h.governor.resume(h.agent);
    expect(resumed.record).toMatchObject({ phase: 'running', pauseReason: null });
    expect(resumed.liveGoal).toMatchObject({ phase: 'active', activation: 'armed' });
  });

  it('keeps the goal active and denies when the automatic pause fails', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.goals.failNext('pause', 'native pause refused');
    const box = allowNext();
    const result: any = await h.governor.gate(blockCall(h), box.next as never);
    expect(box.called).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.info).toEqual({ name: 'AstraBlockPauseFailed', code: 'ASTRA_BLOCK_PAUSE_FAILED' });
    expect(result.reason).toContain('native pause refused');
    const snap = h.governor.snapshot(h.agent);
    expect(snap.liveGoal?.phase).toBe('active');
    expect(snap.record).toMatchObject({ phase: 'running', pauseReason: null });
  });

  it('passes malformed or unmanaged blocked calls through to the native tool', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    const emptyReason = allowNext();
    expect(await h.governor.gate(blockCall(h, { blocked_reason: '' }), emptyReason.next as never)).toEqual({ kind: 'allow' });
    expect(emptyReason.called).toBe(1);

    const otherGoal = allowNext();
    expect(await h.governor.gate(blockCall(h, { goal_id: 'other-goal' }), otherGoal.next as never)).toEqual({ kind: 'allow' });
    expect(otherGoal.called).toBe(1);
    expect(h.goals.calls).toEqual(['create']);
  });
});

describe('verification baseline freeze', () => {
  function project(): string {
    const dir = mkdtempSync(join(tmpdir(), 'astra-baseline-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'tests'), { recursive: true });
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node tests/a.test.js' } }));
    writeFileSync(join(dir, 'tests', 'a.test.js'), 'assert(1 === 1);\n');
    writeFileSync(join(dir, 'src', 'a.js'), 'module.exports = 1;\n');
    return dir;
  }

  it('allows source edits but pauses when protected tests or config are weakened', async () => {
    const dir = project();
    const h = setup({ workdir: dir });
    cleanups.push(() => h.governor.dispose());
    await arm(h);

    // Normal source edits are expected and do not trip the protected baseline.
    writeFileSync(join(dir, 'src', 'a.js'), 'module.exports = 2;\n');
    h.shell.replies.push({ exitCode: 0 });
    expect((await runGate(h)).result).toEqual({ kind: 'allow' });
    expect(h.governor.snapshot(h.agent).record?.verifyFailures).toBe(0);

    writeFileSync(join(dir, 'tests', 'a.test.js'), '// weakened test\n');
    const box = allowNext();
    const result: any = await h.governor.gate(gateCall(h), box.next as never);
    expect(box.called).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.info).toEqual({ name: 'AstraBaselineChanged', code: 'ASTRA_BASELINE_CHANGED' });
    expect(result.reason).toContain('modified: tests/a.test.js');
    expect(h.shell.calls).toHaveLength(1);
    const paused = h.governor.snapshot(h.agent);
    expect(h.goals.goal?.phase).toBe('paused');
    expect(paused.record).toMatchObject({
      phase: 'paused',
      pauseReason: { code: 'baseline-changed', files: ['modified: tests/a.test.js'] },
    });

    // Resuming is the human approval point and re-freezes the changed baseline.
    const resumed = await h.governor.resume(h.agent);
    expect(resumed.record?.phase).toBe('running');
    expect(resumed.record?.pauseReason).toBeNull();
    h.shell.replies.push({ exitCode: 0 });
    expect((await runGate(h)).result).toEqual({ kind: 'allow' });

    // package.json (npm script source) is protected too.
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }));
    const pkgDrift = await runGate(h);
    expect(pkgDrift.nextCalled).toBe(0);
    expect(pkgDrift.result).toMatchObject({ kind: 'deny', info: { code: 'ASTRA_BASELINE_CHANGED' } });
    expect(pkgDrift.result.reason).toContain('modified: package.json');
  });

  it('rejects completion and pauses when the frozen baseline is missing (legacy record)', async () => {
    const clock = new FakeClock();
    const goals = new FakeGoals(clock.now);
    const agent = makeAgent();
    goals.create(agent, { objective: 'legacy', maxGoalRounds: 64 });
    const store = new MemoryStore();
    store.writeRecord({
      schema: 4,
      sessionId: SID,
      goalId: 'goal-1',
      objective: 'legacy',
      verify: { command: 'npm test', timeoutMs: 600_000 },
      baseline: null,
      workspace: null,
      maxWallMinutes: 0,
      maxStallRounds: 0,
      maxGoalRounds: 64,
      maxVerifyFailures: 3,
      phase: 'running',
      armedAt: clock.t,
      createdAt: clock.t,
      updatedAt: clock.t,
      pauseReason: null,
      progress: { round: 0, hadProgressThisRound: false, stallRounds: 0 },
      lastVerify: null,
      verifyFailures: 0,
      consecutiveVerifyFailures: 0,
      verifiedBy: null,
    });
    const shell = new FakeShell();
    const governor = new Governor({
      goals, store, shell: () => shell, workdir: () => 'C:/repo', now: clock.now, logger: { warn: () => {} },
    });
    cleanups.push(() => governor.dispose());
    const box = allowNext();
    const result: any = await governor.gate({
      name: 'update_goal', agent, arguments: { goal_id: 'goal-1', action: 'complete' },
    }, box.next as never);
    expect(box.called).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.info).toEqual({ name: 'AstraBaselineMissing', code: 'ASTRA_BASELINE_MISSING' });
    expect(result.reason).toContain('缺少冻结的验收基线');
    expect(shell.calls).toHaveLength(0);
    expect(governor.snapshot(agent).record?.pauseReason).toMatchObject({ code: 'baseline-missing' });
  });

  it('keeps denying when the baseline pause itself fails', async () => {
    const dir = project();
    const h = setup({ workdir: dir });
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    writeFileSync(join(dir, 'tests', 'a.test.js'), '// weakened test\n');
    h.goals.failNext('pause', 'pause unavailable');
    const outcome = await runGate(h);
    expect(outcome.nextCalled).toBe(0);
    expect(outcome.result).toMatchObject({ kind: 'deny', info: { code: 'ASTRA_BASELINE_CHANGED' } });
    expect(outcome.result.reason).toContain('自动暂停失败');
    expect(h.governor.snapshot(h.agent).liveGoal?.phase).toBe('active');
    expect(h.shell.calls).toHaveLength(0);
  });

  it('keeps the verify command frozen at arm time even if global defaults change', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    h.governor.setConfig({ defaultVerifyCommand: 'echo weakened' });
    h.shell.replies.push({ exitCode: 0 });
    expect((await runGate(h)).result).toEqual({ kind: 'allow' });
    expect(h.shell.calls[0]?.command).toBe('npm test');
    expect(h.governor.snapshot(h.agent).record?.verify?.command).toBe('npm test');
  });
});

describe('workspace isolation and rollback', () => {
  function gitRepo(): string {
    const dir = mkdtempSync(join(tmpdir(), 'astra-gov-git-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore', windowsHide: true });
    writeFileSync(join(dir, 'a.txt'), 'base\n');
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir, stdio: 'ignore', windowsHide: true });
    return dir;
  }

  it('snapshots at arm, summarizes edits, pauses the goal and rolls back on request', async () => {
    const dir = gitRepo();
    const h = setup({ workdir: dir });
    cleanups.push(() => h.governor.dispose());
    await arm(h, { verifyCommand: '' });
    expect(h.governor.snapshot(h.agent).record?.workspace?.available).toBe(true);
    expect(h.governor.workspaceSummary(h.agent)).toMatchObject({ available: true, changes: [] });

    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    writeFileSync(join(dir, 'new.txt'), 'added\n');
    expect(h.governor.workspaceSummary(h.agent).changes.map(c => `${c.status}:${c.path}`).sort()).toEqual([
      'added:new.txt',
      'modified:a.txt',
    ]);

    const result = await h.governor.rollbackWorkspace(h.agent);
    expect(result.rollback).toMatchObject({ ok: true });
    expect(result.rollback.changes).toHaveLength(2);
    expect(result.snapshot.liveGoal).toMatchObject({ phase: 'paused', activation: 'disarmed' });
    expect(result.snapshot.record).toMatchObject({ phase: 'paused', pauseReason: { code: 'user' } });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('base\n');
    expect(existsSync(join(dir, 'new.txt'))).toBe(false);
    expect(h.governor.workspaceSummary(h.agent)).toMatchObject({ available: true, changes: [] });
  });

  it('refreshes the workspace snapshot when the user resumes', async () => {
    const dir = gitRepo();
    const h = setup({ workdir: dir });
    cleanups.push(() => h.governor.dispose());
    await arm(h, { verifyCommand: '' });
    writeFileSync(join(dir, 'a.txt'), 'accepted change\n');
    await h.governor.pause(h.agent);
    await h.governor.resume(h.agent);
    expect(h.governor.workspaceSummary(h.agent).changes).toEqual([]);

    writeFileSync(join(dir, 'a.txt'), 'later change\n');
    expect(h.governor.workspaceSummary(h.agent).changes).toEqual([{ status: 'modified', path: 'a.txt' }]);
    const result = await h.governor.rollbackWorkspace(h.agent);
    expect(result.rollback.ok).toBe(true);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('accepted change\n');
  });

  it('refuses rollback without touching the goal when there is no git baseline', async () => {
    const h = setup();
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    await expect(h.governor.rollbackWorkspace(h.agent)).rejects.toMatchObject({
      code: 'NO_WORKSPACE_BASELINE',
      status: 409,
    });
    expect(h.goals.goal?.phase).toBe('active');
  });
});

describe('fail-closed shutdown and crash windows', () => {
  it('pauses active managed goals when the plugin shuts down', async () => {
    const h = setup();
    await arm(h);
    h.governor.dispose();
    expect(h.goals.goal?.phase).toBe('paused');
    expect(h.goals.calls).toEqual(['create', 'pause']);
    expect(h.store.readRecord(SID)).toMatchObject({
      phase: 'paused',
      pauseReason: { code: 'host' },
      verifiedBy: null,
    });
    const box = allowNext();
    const result: any = await h.governor.gate(gateCall(h), box.next as never);
    expect(result.kind).toBe('deny');
    expect(result.info).toEqual({ name: 'AstraGateUnavailable', code: 'ASTRA_GATE_UNAVAILABLE' });
    expect(box.called).toBe(0);
  });

  it('pauses disk-listed active goals on shutdown even if this process never saw the agent', async () => {
    const clock = new FakeClock();
    const agent = makeAgent();
    const goals = new FakeGoals(clock.now);
    goals.create(agent, { objective: 'disk-only', maxGoalRounds: 64 });
    const store = new MemoryStore();
    store.writeRecord({
      schema: 4,
      sessionId: SID,
      goalId: 'goal-1',
      objective: 'disk-only',
      verify: { command: 'npm test', timeoutMs: 600_000 },
      baseline: { capturedAt: clock.t, workdir: 'C:/repo', gitHead: null, files: {} },
      workspace: null,
      maxWallMinutes: 0,
      maxStallRounds: 0,
      maxGoalRounds: 64,
      maxVerifyFailures: 3,
      phase: 'running',
      armedAt: clock.t,
      createdAt: clock.t,
      updatedAt: clock.t,
      pauseReason: null,
      progress: { round: 0, hadProgressThisRound: false, stallRounds: 0 },
      lastVerify: null,
      verifyFailures: 0,
      consecutiveVerifyFailures: 0,
      verifiedBy: null,
    });
    const governor = new Governor({
      goals,
      store,
      shell: () => new FakeShell(),
      workdir: () => 'C:/repo',
      resolveAgent: id => (id === SID ? agent : undefined),
      now: clock.now,
      logger: { warn: () => {} },
    });
    governor.dispose();
    expect(goals.goal?.phase).toBe('paused');
    expect(store.readRecord(SID)).toMatchObject({ phase: 'paused', pauseReason: { code: 'host' } });
  });

  it('does not trust a persisted gate approval after a host crash/restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'astra-crash-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const clock = new FakeClock();
    const agent = makeAgent();
    const goals = new FakeGoals(clock.now);
    const shell = new FakeShell();
    const gov1 = new Governor({
      goals, store: new FileStore(dir), shell: () => shell, workdir: () => 'C:/repo', now: clock.now, logger: { warn: () => {} },
    });
    cleanups.push(() => gov1.dispose());
    await gov1.arm(agent, { sessionId: SID, objective: 'survive crash', verifyCommand: 'npm test', maxWallMinutes: 0, maxStallRounds: 0 });
    shell.replies.push({ exitCode: 0 });
    const box = allowNext();
    const allowed: any = await gov1.gate({
      name: 'update_goal', agent, arguments: { goal_id: 'goal-1', revision: 1, action: 'complete' },
    }, box.next as never);
    expect(allowed).toEqual({ kind: 'allow' });
    expect(new FileStore(dir).readRecord(SID)?.verifiedBy).toBe('gate');

    // Simulate a crash: no dispose() on gov1; new host process reuses the same goal and record.
    const gov2 = new Governor({
      goals, store: new FileStore(dir), shell: () => new FakeShell(), workdir: () => 'C:/repo', now: clock.now, logger: { warn: () => {} },
    });
    cleanups.push(() => gov2.dispose());
    expect(gov2.snapshot(agent).record?.verifiedBy).toBeNull();
    goals.complete(agent, { id: 'goal-1', revision: 1 });
    gov2.handleGoalChanged({ agent, change: { operation: 'complete' } });
    expect(gov2.snapshot(agent).record).toMatchObject({
      phase: 'complete-unverified',
      verifiedBy: null,
    });
  });
});

describe('lost managed records fail closed by ownership marker', () => {
  type GateDenial = { kind?: string; reason?: string; info?: { name?: string; code?: string } };

  async function armThenLoseRecord() {
    const dir = mkdtempSync(join(tmpdir(), 'astra-lost-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const clock = new FakeClock();
    const agent = makeAgent();
    const goals = new FakeGoals(clock.now);
    const shell = new FakeShell();
    const gov1 = new Governor({
      goals, store: new FileStore(dir), shell: () => shell, workdir: () => 'C:/repo', now: clock.now, logger: { warn: () => {} },
    });
    await gov1.arm(agent, { sessionId: SID, objective: 'survive a lost record', verifyCommand: 'npm test', maxWallMinutes: 0, maxStallRounds: 0 });
    // Simulate record loss on disk while the ownership marker survives: both copies are corrupt.
    writeFileSync(join(dir, 'records', 'session-1.json'), '{broken', 'utf8');
    writeFileSync(join(dir, 'records', 'session-1.json.bak'), '{broken', 'utf8');
    const warns: string[] = [];
    const store2 = new FileStore(dir, () => 4242);
    const gov2 = new Governor({
      goals,
      store: store2,
      shell: () => shell,
      workdir: () => 'C:/repo',
      resolveAgent: id => (id === SID ? agent : undefined),
      now: clock.now,
      logger: { warn: m => warns.push(m) },
    });
    cleanups.push(() => gov2.dispose());
    return { dir, agent, goals, shell, store2, gov2, warns };
  }

  it('denies completion and pauses the native goal when both record copies are corrupt', async () => {
    const ctx = await armThenLoseRecord();
    const box = allowNext();
    const result = (await ctx.gov2.gate({
      name: 'update_goal', agent: ctx.agent, arguments: { goal_id: 'goal-1', revision: 1, action: 'complete' },
    }, box.next as never)) as GateDenial;
    expect(box.called).toBe(0);
    expect(result.kind).toBe('deny');
    expect(result.info).toEqual({ name: 'AstraRecordMissing', code: 'ASTRA_RECORD_MISSING' });
    expect(result.reason).toContain('托管记录已丢失');
    expect(result.reason).toContain('目标已被暂停');
    expect(ctx.goals.goal).toMatchObject({ id: 'goal-1', phase: 'paused', activation: 'disarmed' });
    expect(ctx.goals.calls).toEqual(['create', 'pause']);
    expect(ctx.shell.calls).toHaveLength(0);
    expect(ctx.store2.readRecord(SID)).toBeNull();
    expect(ctx.store2.readGoalMarker(SID)).toEqual({ goalId: 'goal-1' });
  });

  it('denies a blocked request on a lost record and still pauses the native goal', async () => {
    const ctx = await armThenLoseRecord();
    const box = allowNext();
    const result = (await ctx.gov2.gate({
      name: 'update_goal', agent: ctx.agent, arguments: { goal_id: 'goal-1', revision: 1, action: 'blocked', blocked_reason: '缺少生产环境 key' },
    }, box.next as never)) as GateDenial;
    expect(box.called).toBe(0);
    expect(result.info?.code).toBe('ASTRA_RECORD_MISSING');
    expect(ctx.goals.goal?.phase).toBe('paused');
    expect(ctx.store2.readRecord(SID)).toBeNull();
  });

  it('still denies when the record-missing pause itself fails', async () => {
    const ctx = await armThenLoseRecord();
    ctx.goals.failNext('pause', 'pause offline');
    const box = allowNext();
    const result = (await ctx.gov2.gate({
      name: 'update_goal', agent: ctx.agent, arguments: { goal_id: 'goal-1', revision: 1, action: 'complete' },
    }, box.next as never)) as GateDenial;
    expect(box.called).toBe(0);
    expect(result.info?.code).toBe('ASTRA_RECORD_MISSING');
    expect(result.reason).toContain('尝试自动暂停目标失败');
    expect(ctx.goals.goal?.phase).toBe('active');
    expect(ctx.warns.some(m => m.includes('record-missing pause failed'))).toBe(true);
  });

  it('leaves native goals without a matching ownership marker untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'astra-native-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const clock = new FakeClock();
    const agent = makeAgent();
    const goals = new FakeGoals(clock.now);
    goals.create(agent, { objective: 'plain native goal', maxGoalRounds: 10 });
    writeFileSync(join(dir, 'managed-goals.json'), JSON.stringify({ [SID]: { goalId: 'goal-other' } }), 'utf8');
    const governor = new Governor({
      goals, store: new FileStore(dir), shell: () => new FakeShell(), workdir: () => 'C:/repo', now: clock.now, logger: { warn: () => {} },
    });
    cleanups.push(() => governor.dispose());
    for (const action of ['complete', 'blocked']) {
      const box = allowNext();
      await governor.gate({
        name: 'update_goal',
        agent,
        arguments: { goal_id: 'goal-1', revision: 1, action, ...(action === 'blocked' ? { blocked_reason: 'stuck' } : {}) },
      }, box.next as never);
      expect(box.called).toBe(1);
    }
    expect(goals.goal?.phase).toBe('active');
    expect(goals.calls).toEqual(['create']);
  });

  it('pauses an orphaned native goal on shutdown when only the ownership marker survived', () => {
    const dir = mkdtempSync(join(tmpdir(), 'astra-orphan-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const clock = new FakeClock();
    const agent = makeAgent();
    const goals = new FakeGoals(clock.now);
    goals.create(agent, { objective: 'orphan', maxGoalRounds: 64 });
    writeFileSync(join(dir, 'managed-goals.json'), JSON.stringify({ [SID]: { goalId: 'goal-1' } }), 'utf8');
    const warns: string[] = [];
    const governor = new Governor({
      goals,
      store: new FileStore(dir),
      shell: () => new FakeShell(),
      workdir: () => 'C:/repo',
      resolveAgent: id => (id === SID ? agent : undefined),
      now: clock.now,
      logger: { warn: m => warns.push(m) },
    });
    governor.dispose();
    expect(goals.goal).toMatchObject({ id: 'goal-1', phase: 'paused', activation: 'disarmed' });
    expect(goals.calls).toEqual(['create', 'pause']);
    expect(warns.some(m => m.includes('orphaned managed goal goal-1'))).toBe(true);
  });
});

describe('rollback after a baseline-drift pause', () => {
  function gitProject(): string {
    const dir = mkdtempSync(join(tmpdir(), 'astra-rb-drift-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore', windowsHide: true });
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'tests', 'a.test.js'), 'assert(true)\n');
    writeFileSync(join(dir, 'src.js'), 'module.exports = 1\n');
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'add', '.'], { cwd: dir, stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-qm', 'init'], { cwd: dir, stdio: 'ignore', windowsHide: true });
    return dir;
  }

  it('restores the test file and records the pause as user-initiated after a baseline drift', async () => {
    const dir = gitProject();
    const h = setup({ workdir: dir });
    cleanups.push(() => h.governor.dispose());
    await arm(h);
    writeFileSync(join(dir, 'tests', 'a.test.js'), 'assert(true); // weakened\n');
    const denied = await runGate(h);
    expect(denied.nextCalled).toBe(0);
    expect(denied.result).toMatchObject({ kind: 'deny', info: { code: 'ASTRA_BASELINE_CHANGED' } });
    expect(h.governor.snapshot(h.agent).record).toMatchObject({ phase: 'paused', pauseReason: { code: 'baseline-changed' } });

    const rolled = await h.governor.rollbackWorkspace(h.agent);
    expect(rolled.rollback).toMatchObject({ ok: true });
    expect(rolled.snapshot.record).toMatchObject({ phase: 'paused', pauseReason: { code: 'user' } });
    expect(readFileSync(join(dir, 'tests', 'a.test.js'), 'utf8').replace(/\r\n/g, '\n')).toBe('assert(true)\n');
    expect(h.governor.workspaceSummary(h.agent)).toMatchObject({ available: true, changes: [] });
    expect(h.goals.calls).toEqual(['create', 'pause']);
  });
});
