import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { AstraDock } from '../../src/client/AstraDock.tsx';
import { ClientError } from '../../src/client/api.ts';
import { DEFAULT_CONFIG } from '../../src/shared/defaults.ts';
import type { LiveGoalSummary, ManagedGoalRecord, StateSnapshot, WorkspaceSummary } from '../../src/shared/types.ts';

vi.mock('../../src/client/api.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/client/api.ts')>();
  return {
    ...actual,
    fetchState: vi.fn(),
    subscribeState: vi.fn(),
    armGoal: vi.fn(),
    pauseGoal: vi.fn(),
    resumeGoal: vi.fn(),
    clearGoal: vi.fn(),
    forceCompleteGoal: vi.fn(),
    fetchWorkspace: vi.fn(),
    rollbackWorkspace: vi.fn(),
    setPendingMode: vi.fn(),
  };
});

import * as api from '../../src/client/api.ts';

const fetchStateMock = vi.mocked(api.fetchState);
const subscribeStateMock = vi.mocked(api.subscribeState);
const armGoalMock = vi.mocked(api.armGoal);
const pauseGoalMock = vi.mocked(api.pauseGoal);
const resumeGoalMock = vi.mocked(api.resumeGoal);
const clearGoalMock = vi.mocked(api.clearGoal);
const forceCompleteGoalMock = vi.mocked(api.forceCompleteGoal);
const fetchWorkspaceMock = vi.mocked(api.fetchWorkspace);
const rollbackWorkspaceMock = vi.mocked(api.rollbackWorkspace);
const setPendingModeMock = vi.mocked(api.setPendingMode);

const sse: {
  onSnapshot?: (snapshot: StateSnapshot) => void;
  onStatus?: (status: 'open' | 'reconnecting') => void;
  unsubscribe: ReturnType<typeof vi.fn>;
} = { unsubscribe: vi.fn() };

function record(overrides: Partial<ManagedGoalRecord> = {}): ManagedGoalRecord {
  return {
    schema: 4,
    sessionId: 's1',
    goalId: 'goal-1',
    objective: '修好所有失败的测试',
    verify: { command: 'npm test', timeoutMs: 600_000 },
    baseline: { capturedAt: Date.now(), workdir: 'C:/repo', gitHead: null, files: {} },
    workspace: { available: false, capturedAt: Date.now(), reason: 'not-a-git-repository' },
    maxWallMinutes: 90,
    maxStallRounds: 3,
    maxGoalRounds: 64,
    maxVerifyFailures: 3,
    phase: 'running',
    armedAt: Date.now() - 5_000,
    createdAt: Date.now() - 5_000,
    updatedAt: Date.now(),
    pauseReason: null,
    progress: { round: 0, hadProgressThisRound: false, stallRounds: 0 },
    lastVerify: null,
    verifyFailures: 0,
    consecutiveVerifyFailures: 0,
    verifiedBy: null,
    ...overrides,
  };
}

function live(overrides: Partial<LiveGoalSummary> = {}): LiveGoalSummary {
  return {
    id: 'goal-1',
    objective: '修好所有失败的测试',
    phase: 'active',
    activation: 'armed',
    roundsStarted: 2,
    maxGoalRounds: 64,
    updatedAt: Date.now(),
    blockedReason: null,
    ...overrides,
  };
}

function snap(rec: ManagedGoalRecord | null, goal: LiveGoalSummary | null = null, config = DEFAULT_CONFIG, pending = false): StateSnapshot {
  return { sessionId: 's1', version: '0.3.0', record: rec, liveGoal: goal, config, pending };
}

async function openDock(initial: StateSnapshot): Promise<HTMLButtonElement> {
  fetchStateMock.mockResolvedValue(initial);
  render(<AstraDock sessionId="s1" />);
  const pill = screen.getByRole('button', { name: /Astra 持久模式/ }) as HTMLButtonElement;
  await waitFor(() => expect(fetchStateMock).toHaveBeenCalledWith('s1'));
  const terminal = initial.record?.phase === 'complete-verified'
    || initial.record?.phase === 'complete-by-human'
    || initial.record?.phase === 'complete-unverified';
  if (initial.record && !terminal) fireEvent.click(pill);
  else fireEvent.click(screen.getByRole('button', { name: '高级选项' }));
  return pill;
}

beforeEach(() => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN');
  sse.unsubscribe = vi.fn();
  sse.onSnapshot = undefined;
  sse.onStatus = undefined;
  subscribeStateMock.mockReset();
  subscribeStateMock.mockImplementation((_id, onSnapshot, onStatus) => {
    sse.onSnapshot = onSnapshot;
    sse.onStatus = onStatus;
    return sse.unsubscribe;
  });
  fetchStateMock.mockReset();
  fetchWorkspaceMock.mockReset();
  rollbackWorkspaceMock.mockReset();
  fetchWorkspaceMock.mockResolvedValue({ workspace: { available: false, changes: [] } });
  for (const fn of [armGoalMock, pauseGoalMock, resumeGoalMock, clearGoalMock, forceCompleteGoalMock, setPendingModeMock]) fn.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AstraDock', () => {
  it('arms a goal from the empty state, forwarding the form values', async () => {
    const armed = snap(record({ maxWallMinutes: 30, objective: '修好所有失败的测试' }), live());
    armGoalMock.mockResolvedValue(armed);
    const pill = await openDock(snap(null));

    const objective = await screen.findByLabelText('目标');
    const start = screen.getByRole('button', { name: '开始持久模式' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);

    fireEvent.change(objective, { target: { value: '修好所有失败的测试' } });
    fireEvent.change(screen.getByLabelText('验收命令（可选）'), { target: { value: '  pnpm test  ' } });
    expect(start.disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /高级设置/ }));
    fireEvent.change(screen.getByLabelText('墙钟上限（分钟 · 0 关闭）'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('连续验收失败上限（0 关闭）'), { target: { value: '4' } });
    fireEvent.click(start);

    await waitFor(() => expect(armGoalMock).toHaveBeenCalledTimes(1));
    expect(armGoalMock).toHaveBeenCalledWith({
      sessionId: 's1',
      objective: '修好所有失败的测试',
      verifyCommand: 'pnpm test',
      verifyTimeoutMs: 600_000,
      maxWallMinutes: 30,
      maxStallRounds: 3,
      maxGoalRounds: 64,
      maxVerifyFailures: 4,
    });

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('运行中')).toBeTruthy();
    expect(within(dialog).getByText('验收闸门：退出码 0 才放行“完成”')).toBeTruthy();
    expect(within(dialog).getByText('目标轮次 2 / 64')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '暂停' })).toBeTruthy();
    expect(pill.getAttribute('data-phase')).toBe('running');
  });

  it('pauses, resumes, force-completes with confirmation, and clears', async () => {
    const pill = await openDock(snap(record(), live()));
    const dialog = await screen.findByRole('dialog');

    pauseGoalMock.mockResolvedValue(snap(record({ phase: 'paused', pauseReason: { code: 'user', at: Date.now() } }), live({ activation: 'disarmed' })));
    fireEvent.click(within(dialog).getByRole('button', { name: '暂停' }));
    await within(dialog).findByText('你手动暂停了目标。');
    expect(within(dialog).getByText('已暂停')).toBeTruthy();
    expect(pill.getAttribute('data-phase')).toBe('paused');

    resumeGoalMock.mockResolvedValue(snap(record(), live()));
    fireEvent.click(within(dialog).getByRole('button', { name: '继续' }));
    await within(dialog).findByText('运行中');
    expect(pill.getAttribute('data-phase')).toBe('running');

    // Force-completing needs an explicit second click.
    fireEvent.click(within(dialog).getByRole('button', { name: '强制完成' }));
    expect(within(dialog).getByText(/强制完成会立即让 DSH 把目标标记为完成/)).toBeTruthy();
    expect(forceCompleteGoalMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(within(dialog).queryByText(/强制完成会立即让 DSH/)).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: '强制完成' }));
    forceCompleteGoalMock.mockResolvedValue(snap(record({ phase: 'complete-by-human', verifiedBy: 'human' }), live({ phase: 'complete', activation: 'disarmed' })));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认强制完成（跳过验收）' }));
    await within(dialog).findByText('你在本插件里强制完成了目标，验收命令被跳过。');
    expect(forceCompleteGoalMock).toHaveBeenCalledWith('s1');
    expect(within(dialog).getByText('人工确认完成')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: '强制完成' })).toBeNull();

    clearGoalMock.mockResolvedValue(snap(null));
    fireEvent.click(within(dialog).getByRole('button', { name: '清除' }));
    await within(dialog).findByText('把这个任务挂上持久模式');
    expect(clearGoalMock).toHaveBeenCalledWith('s1');
    expect(pill.getAttribute('data-phase')).toBe('off');
  });

  it('shows a wall-clock pause reason and the last failed verification', async () => {
    const rec = record({
      phase: 'paused',
      pauseReason: { code: 'wall-time', at: Date.now(), minutes: 90 },
      lastVerify: {
        at: Date.now(), round: 3, exitCode: 1, timedOut: false, aborted: false, durationMs: 1234,
        tail: 'FAIL src/a.test.ts\nAssertionError: expected 1 to be 2', verdict: 'fail',
      },
      verifyFailures: 2,
    });
    await openDock(snap(rec, live({ activation: 'disarmed' })));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByText(/已运行 90 分钟，自动暂停/)).toBeTruthy();
    expect(within(dialog).getByText('已暂停')).toBeTruthy();
    expect(within(dialog).getByText('失败')).toBeTruthy();
    expect(dialog.textContent).toContain('退出码 1');
    expect(dialog.textContent).toContain('耗时 1234 ms');
    expect(dialog.textContent).toContain('累计验收失败 2 次');
    expect(dialog.querySelector('pre.astra-tail')?.textContent).toContain('AssertionError: expected 1 to be 2');
    expect(within(dialog).getByRole('button', { name: '继续' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: '暂停' })).toBeNull();
  });

  it('shows the consecutive failure streak and the automatic verify-failures pause', async () => {
    const rec = record({
      phase: 'paused',
      pauseReason: { code: 'verify-failures', at: Date.now(), failures: 3, limit: 3 },
      maxVerifyFailures: 3,
      verifyFailures: 4,
      consecutiveVerifyFailures: 3,
      lastVerify: {
        at: Date.now(), round: 7, exitCode: 1, timedOut: false, aborted: false, durationMs: 3200,
        tail: 'FAIL tests/math.test.ts', verdict: 'fail',
      },
    });
    await openDock(snap(rec, live({ phase: 'paused', activation: 'disarmed' })));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('连续 3 次验收未通过（上限 3 次），已自动暂停');
    expect(dialog.textContent).toContain('当前连续验收失败 3 / 3 次');
    expect(dialog.textContent).toContain('累计验收失败 4 次');
    expect(within(dialog).getByText('已暂停')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '继续' })).toBeTruthy();
  });

  it('shows a passing verification without a failure count', async () => {
    const rec = record({
      phase: 'complete-verified',
      verifiedBy: 'gate',
      lastVerify: { at: Date.now(), round: 4, exitCode: 0, timedOut: false, aborted: false, durationMs: 800, tail: 'all green', verdict: 'pass' },
    });
    await openDock(snap(rec, live({ phase: 'complete', activation: 'disarmed' })));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('已验收完成')).toBeTruthy();
    expect(within(dialog).getByText('通过')).toBeTruthy();
    expect(dialog.textContent).toContain('退出码 0');
    expect(dialog.textContent).not.toContain('累计验收失败');
    expect(within(dialog).queryByRole('button', { name: '继续' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: '清除' })).toBeTruthy();
  });

  it('recovers from a load error and follows live SSE snapshots', async () => {
    fetchStateMock.mockRejectedValue(new ClientError('NETWORK', 'offline'));
    render(<AstraDock sessionId="s1" />);
    const pill = screen.getByRole('button', { name: /Astra 持久模式/ });
    await waitFor(() => expect(fetchStateMock).toHaveBeenCalledWith('s1'));
    await waitFor(() => expect(sse.onSnapshot).toBeTypeOf('function'));
    fireEvent.click(pill);
    expect((await screen.findByRole('alert')).textContent).toContain('无法连接插件后台：offline');

    act(() => sse.onStatus?.('open'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());

    act(() => sse.onSnapshot?.(snap(record(), live())));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('运行中')).toBeTruthy();
    expect(pill.getAttribute('data-phase')).toBe('running');

    act(() => sse.onSnapshot?.(snap(record({ phase: 'complete-unverified' }), live({ phase: 'complete', activation: 'disarmed' }))));
    expect(await within(dialog).findByText(/目标已完成，但最后一次完成没有经过验收命令/)).toBeTruthy();

    act(() => sse.onSnapshot?.(snap(
      record({ phase: 'blocked' }),
      live({ phase: 'blocked', activation: 'disarmed', blockedReason: { code: 'need-user', message: '请提供 API key' } }),
    )));
    expect(await within(dialog).findByText('目标被阻塞：请提供 API key')).toBeTruthy();
    expect(pill.getAttribute('data-phase')).toBe('blocked');
    expect(within(dialog).getByRole('button', { name: '继续' })).toBeTruthy();

    act(() => sse.onSnapshot?.(snap(record({ phase: 'paused', pauseReason: { code: 'stall', at: Date.now(), stallRounds: 3 } }), live({ activation: 'disarmed' }))));
    expect(await within(dialog).findByText(/连续 3 轮没有修改任何文件，疑似原地打转/)).toBeTruthy();
  });

  it('shows model-blocked and baseline drift pause reasons with their details', async () => {
    await openDock(snap(record({ phase: 'paused', pauseReason: { code: 'model-blocked', at: Date.now(), message: '缺少生产环境 API key' } }), live({ activation: 'disarmed' })));
    let dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/模型报告受阻，已转为暂停等待你确认：缺少生产环境 API key/)).toBeTruthy();

    act(() => sse.onSnapshot?.(snap(record({
      phase: 'paused',
      pauseReason: {
        code: 'baseline-changed',
        at: Date.now(),
        message: 'modified: tests/a.test.ts',
        files: ['modified: tests/a.test.ts'],
      },
    }), live({ activation: 'disarmed' }))));
    expect(await within(dialog).findByText(/验收基线发生变化（modified: tests\/a\.test\.ts）/)).toBeTruthy();
  });

  it('shows workspace changes and rolls back after confirmation', async () => {
    const workspace: WorkspaceSummary = {
      available: true,
      changes: [{ status: 'modified', path: 'src/a.ts' }, { status: 'added', path: 'tests/new.test.ts' }],
    };
    fetchWorkspaceMock.mockResolvedValue({ workspace });
    await openDock(snap(record(), live()));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(fetchWorkspaceMock).toHaveBeenCalledWith('s1'));
    expect(await within(dialog).findByText('检测到 2 个文件改动；回滚会先暂停目标，再恢复这些文件。')).toBeTruthy();
    expect(dialog.textContent).toContain('M src/a.ts');
    expect(dialog.textContent).toContain('A tests/new.test.ts');

    fireEvent.click(within(dialog).getByRole('button', { name: '回滚工作区…' }));
    expect(rollbackWorkspaceMock).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/回滚会把工作区恢复到上次开始或继续时的快照/)).toBeTruthy();
    rollbackWorkspaceMock.mockResolvedValue({
      snapshot: snap(record({ phase: 'paused', pauseReason: { code: 'user', at: Date.now() } }), live({ activation: 'disarmed' })),
      rollback: { ok: true, changes: workspace.changes },
    });
    fetchWorkspaceMock.mockResolvedValue({ workspace: { available: true, changes: [] } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认回滚并暂停目标' }));
    await waitFor(() => expect(rollbackWorkspaceMock).toHaveBeenCalledWith('s1'));
    await within(dialog).findByText('你手动暂停了目标。');
    expect(await within(dialog).findByText('没有检测到未提交改动。')).toBeTruthy();
  });

  it('surfaces action failures and releases the busy state', async () => {
    await openDock(snap(record(), live()));
    const dialog = await screen.findByRole('dialog');
    pauseGoalMock.mockRejectedValue(new ClientError('GOAL_NOT_ACTIVE', 'native says no'));
    const pause = within(dialog).getByRole('button', { name: '暂停' }) as HTMLButtonElement;
    fireEvent.click(pause);
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe('目标已不在运行状态，本次操作未生效。请先恢复目标。');
    await waitFor(() => expect(pause.disabled).toBe(false));
    expect(pillPhase()).toBe('running');
  });

  it('closes on Escape, outside click and the close button, and unsubscribes on unmount', async () => {
    fetchStateMock.mockResolvedValue(snap(null));
    const { unmount } = render(<AstraDock sessionId="s1" />);
    const gear = screen.getByRole('button', { name: '高级选项' });
    await waitFor(() => expect(subscribeStateMock).toHaveBeenCalledWith('s1', expect.any(Function), expect.any(Function)));
    fireEvent.click(gear);
    await screen.findByLabelText('目标');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(gear);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(gear);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    unmount();
    expect(sse.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('arms and cancels one-click pending mode on the pill without opening a panel', async () => {
    fetchStateMock.mockResolvedValue(snap(null));
    setPendingModeMock
      .mockResolvedValueOnce(snap(null, null, DEFAULT_CONFIG, true))
      .mockResolvedValueOnce(snap(null));
    render(<AstraDock sessionId="s1" />);
    const pill = screen.getByRole('button', { name: /Astra 持久模式/ });
    await waitFor(() => expect(fetchStateMock).toHaveBeenCalledWith('s1'));

    fireEvent.click(pill);
    await waitFor(() => expect(setPendingModeMock).toHaveBeenCalledWith('s1', true));
    await waitFor(() => expect(pill.getAttribute('data-phase')).toBe('pending'));
    expect(pill.getAttribute('aria-pressed')).toBe('true');
      expect(pill.textContent).toContain('待命中');
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(pill);
    await waitFor(() => expect(setPendingModeMock).toHaveBeenLastCalledWith('s1', false));
    await waitFor(() => expect(pill.getAttribute('data-phase')).toBe('off'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('surfaces a pending toggle failure as an inline alert without opening the panel', async () => {
    fetchStateMock.mockResolvedValue(snap(null));
    setPendingModeMock.mockRejectedValue(new ClientError('GOAL_EXISTS', 'native goal is active'));
    render(<AstraDock sessionId="s1" />);
    const pill = screen.getByRole('button', { name: /Astra 持久模式/ });
    await waitFor(() => expect(fetchStateMock).toHaveBeenCalledWith('s1'));
    fireEvent.click(pill);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('DSH 里已有一个未完成的原生目标'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

function pillPhase(): string | null {
  return screen.getByRole('button', { name: /Astra 持久模式/ }).getAttribute('data-phase');
}
