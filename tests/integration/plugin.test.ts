import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../../src/index.ts';
import { FakeGoals, makeAgent } from '../helpers/fakes.ts';

const dirs: string[] = [];
const originalHome = process.env.DSH_HOME;

afterEach(() => {
  if (originalHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = originalHome;
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function mount() {
  const dir = mkdtempSync(join(tmpdir(), 'astra-plugin-'));
  dirs.push(dir);
  process.env.DSH_HOME = dir;
  const goals = new FakeGoals();
  const agent = makeAgent();
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const disposers: Array<() => unknown> = [];
  const services: Record<string, unknown> = {
    goals,
    shell: { resolve: (r: unknown) => r, execute: async () => ({ exitCode: 0, stdout: { text: '' }, stderr: { text: '' } }) },
    workingDirectory: { get: () => 'C:/repo' },
    agents: { get: (id: string) => (id === 'session-1' ? agent : undefined) },
  };
  const ctx = {
    logger: { info: vi.fn(), warn: vi.fn() },
    get: (key: string) => services[key],
    effect: (fn: () => unknown) => {
      const disposer = fn();
      if (typeof disposer === 'function') disposers.push(disposer as () => unknown);
      return disposer;
    },
    on: (event: string, fn: (...args: unknown[]) => unknown) => {
      listeners.set(event, fn);
      return () => listeners.delete(event);
    },
    inject: () => undefined,
  };
  apply(ctx);
  return { goals, agent, listeners, disposers: disposers.map(d => () => { void d(); }) };
}

describe('plugin entry wiring', () => {
  it('fails closed when the pre-execute gate throws instead of calling next', async () => {
    const mounted = mount();
    const listener = mounted.listeners.get('tools/pre-execute');
    expect(listener).toBeTypeOf('function');
    const next = vi.fn(async () => ({ kind: 'allow' }));
    const hostileExec = {
      name: 'update_goal',
      agent: mounted.agent,
      get arguments(): unknown {
        throw new Error('malformed arguments');
      },
    };
    const result: any = await listener!(hostileExec, next);
    expect(next).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      kind: 'deny',
      info: { name: 'AstraGateError', code: 'ASTRA_GATE_ERROR' },
    });
    expect(result.reason).toContain('malformed arguments');
  });
});
