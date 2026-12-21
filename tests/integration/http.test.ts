import { afterEach, describe, expect, it } from 'vitest';
import { createServer, get as httpGet, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Governor } from '../../src/host/governor.ts';
import { createBridge, type Bridge } from '../../src/host/http.ts';
import { setup, type Harness } from '../helpers/fakes.ts';

const SID = 'session-1';
const PREFIX = '/api/plugins/astra-mode';

interface Ctx {
  h: Harness;
  bridge: Bridge;
  server: Server;
  base: string;
}

const open: Ctx[] = [];
const tempDirs: string[] = [];

async function start(overrides?: Parameters<typeof setup>[0]): Promise<Ctx> {
  const h = setup(overrides);
  const agents = new Map<string, unknown>([[SID, h.agent]]);
  const bridge = createBridge({ governor: h.governor, resolveAgent: id => agents.get(id) });
  const server = createServer((req, res) => { void bridge.handler(req, res); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const ctx: Ctx = { h, bridge, server, base: `http://127.0.0.1:${port}${PREFIX}` };
  open.push(ctx);
  return ctx;
}

afterEach(async () => {
  while (open.length) {
    const ctx = open.pop()!;
    ctx.bridge.dispose();
    ctx.server.closeAllConnections?.();
    await new Promise<void>(resolve => ctx.server.close(() => resolve()));
    ctx.h.governor.dispose();
  }
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function call(ctx: Ctx, path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${ctx.base}${path}`, init);
  const text = await res.text();
  let body: any;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

function post(ctx: Ctx, path: string, payload: unknown): Promise<{ status: number; body: any }> {
  return call(ctx, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
}

function postRaw(ctx: Ctx, path: string, raw: string): Promise<{ status: number; body: any }> {
  return call(ctx, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitUntil timed out');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

interface SseClient {
  status: number;
  headers: Record<string, any>;
  events: any[];
  waitFor: (predicate: (event: any) => boolean, timeoutMs?: number) => Promise<any>;
  closed: () => boolean;
  end: () => void;
}

function openSse(ctx: Ctx, path: string): Promise<SseClient> {
  return new Promise<SseClient>((resolve, reject) => {
    const req = httpGet(`${ctx.base}${path}`, res => {
      res.setEncoding('utf8');
      let buffer = '';
      const events: any[] = [];
      const waiters: Array<{ predicate: (event: any) => boolean; wake: (event: any) => void }> = [];
      let ended = false;
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let index: number;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            const event = JSON.parse(line.slice(6));
            events.push(event);
            for (const waiter of [...waiters]) {
              if (waiter.predicate(event)) waiter.wake(event);
            }
          }
        }
      });
      res.on('close', () => {
        ended = true;
        for (const waiter of [...waiters]) waiter.wake(undefined);
      });
      resolve({
        status: res.statusCode ?? 0,
        headers: res.headers as Record<string, any>,
        events,
        waitFor(predicate, timeoutMs = 3_000) {
          const existing = events.find(predicate);
          if (existing) return Promise.resolve(existing);
          return new Promise((resolveEvent, rejectEvent) => {
            const timer = setTimeout(() => rejectEvent(new Error(`timed out waiting for SSE event; got ${JSON.stringify(events)}`)), timeoutMs);
            waiters.push({
              predicate,
              wake(event) {
                if (event === undefined) {
                  clearTimeout(timer);
                  rejectEvent(new Error('SSE stream closed while waiting'));
                } else {
                  clearTimeout(timer);
                  resolveEvent(event);
                }
              },
            });
          });
        },
        closed: () => ended,
        end() {
          res.destroy();
          req.destroy();
        },
      });
    });
    req.on('error', reject);
  });
}

describe('HTTP bridge: state, validation and routing', () => {
  it('serves state, validates queries and creates goals through /arm', async () => {
    const ctx = await start();
    let res = await call(ctx, '/state');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ ok: false, error: { code: 'VALIDATION', message: 'sessionId is required' } });

    res = await call(ctx, '/state?sessionId=ghost');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('AGENT_NOT_FOUND');

    res = await call(ctx, '/state?sessionId=session-1');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.data).toMatchObject({ sessionId: SID, version: '0.4.0', record: null, liveGoal: null });
    expect(res.body.data.config.defaultMaxWallMinutes).toBe(90);

    res = await post(ctx, '/arm', { sessionId: SID, objective: '  ', verifyCommand: 'npm test' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');

    res = await post(ctx, '/arm', { sessionId: SID, objective: 'ship it', verifyCommand: 'npm test', maxWallMinutes: 5, maxStallRounds: 2, maxGoalRounds: 12, maxVerifyFailures: 4 });
    expect(res.status).toBe(200);
    expect(res.body.data.record).toMatchObject({
      goalId: 'goal-1', phase: 'running', objective: 'ship it', maxWallMinutes: 5, maxStallRounds: 2, maxGoalRounds: 12, maxVerifyFailures: 4,
      verify: { command: 'npm test', timeoutMs: 600_000 },
    });
    expect(res.body.data.liveGoal).toMatchObject({ phase: 'active', activation: 'armed' });

    res = await post(ctx, '/arm', { sessionId: SID, objective: 'again' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_MANAGED');

    res = await post(ctx, '/arm', { sessionId: 'ghost', objective: 'x' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('AGENT_NOT_FOUND');

    res = await call(ctx, '/state?sessionId=session-1');
    expect(res.body.data.record.phase).toBe('running');
    expect(res.body.data.record.verify.command).toBe('npm test');
  });

  it('rejects malformed and oversized bodies without killing the server', async () => {
    const ctx = await start();
    let res = await postRaw(ctx, '/arm', '{not json');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_JSON');

    res = await postRaw(ctx, '/arm', '[1,2,3]');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');

    res = await postRaw(ctx, '/arm', 'null');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');

    res = await postRaw(ctx, '/arm', 'x'.repeat(1_100_000));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION', message: 'request body is too large' });

    res = await postRaw(ctx, '/arm', '');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('sessionId is required');

    // Still healthy afterwards.
    res = await call(ctx, '/config');
    expect(res.status).toBe(200);
  });

  it('enforces methods and returns structured 404/405 errors', async () => {
    const ctx = await start();
    let res = await call(ctx, '/arm');
    expect(res.status).toBe(405);
    expect(res.body.error.code).toBe('METHOD_NOT_ALLOWED');

    res = await call(ctx, '/state?sessionId=session-1', { method: 'PUT' });
    expect(res.status).toBe(405);

    res = await call(ctx, '/events', { method: 'POST' });
    expect(res.status).toBe(405);

    res = await call(ctx, '/config', { method: 'DELETE' });
    expect(res.status).toBe(405);

    res = await post(ctx, '/nope', { sessionId: SID });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');

    res = await call(ctx, '/events');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');

    res = await call(ctx, '/events?sessionId=ghost');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('AGENT_NOT_FOUND');
  });

  it('reads and patches configuration', async () => {
    const ctx = await start();
    let res = await call(ctx, '/config');
    expect(res.status).toBe(200);
    expect(res.body.data.config).toMatchObject({ defaultMaxWallMinutes: 90, defaultMaxStallRounds: 3, defaultMaxGoalRounds: 64, defaultMaxVerifyFailures: 3, verifyTimeoutMs: 600_000 });

    res = await post(ctx, '/config', { patch: { defaultMaxWallMinutes: 42, defaultMaxStallRounds: 9, defaultMaxVerifyFailures: 6, progressTools: ['write', 'edit', ''], promptHint: false } });
    expect(res.status).toBe(200);
    expect(res.body.data.config).toMatchObject({ defaultMaxWallMinutes: 42, defaultMaxStallRounds: 9, defaultMaxVerifyFailures: 6, progressTools: ['write', 'edit'], promptHint: false, verifyTimeoutMs: 600_000 });

    res = await post(ctx, '/config', { patch: 'garbage' });
    expect(res.status).toBe(200);
    expect(res.body.data.config.defaultMaxWallMinutes).toBe(42);

    res = await call(ctx, '/config');
    expect(res.body.data.config).toMatchObject({ defaultMaxWallMinutes: 42, promptHint: false });
  });

  it('drives pause, resume, force-complete and clear over HTTP', async () => {
    const ctx = await start();
    await post(ctx, '/arm', { sessionId: SID, objective: 'ship it', verifyCommand: 'npm test' });

    let res = await post(ctx, '/pause', { sessionId: SID });
    expect(res.status).toBe(200);
    expect(res.body.data.record.phase).toBe('paused');
    expect(res.body.data.record.pauseReason.code).toBe('user');

    res = await post(ctx, '/resume', { sessionId: SID });
    expect(res.status).toBe(200);
    expect(res.body.data.record.phase).toBe('running');
    expect(res.body.data.record.pauseReason).toBeNull();

    res = await post(ctx, '/force-complete', { sessionId: SID });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION', message: 'force-complete requires confirm=true' });

    res = await post(ctx, '/force-complete', { sessionId: SID, confirm: true });
    expect(res.status).toBe(200);
    expect(res.body.data.record.phase).toBe('complete-by-human');
    expect(res.body.data.liveGoal.phase).toBe('complete');

    res = await post(ctx, '/pause', { sessionId: SID });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('GOAL_NOT_ACTIVE');

    res = await post(ctx, '/clear', { sessionId: SID });
    expect(res.status).toBe(200);
    expect(res.body.data.record).toBeNull();
    expect(res.body.data.liveGoal).toBeNull();

    res = await post(ctx, '/pause', { sessionId: SID });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_MANAGED');
  });

  it('maps goal service failures to a 500 GOAL_API_ERROR', async () => {
    const ctx = await start();
    ctx.h.goals.failNext('create', 'native goal exploded');
    const res = await post(ctx, '/arm', { sessionId: SID, objective: 'ship it', verifyCommand: 'npm test' });
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('GOAL_API_ERROR');
    expect(res.body.error.message).toContain('native goal exploded');
  });
});

describe('HTTP bridge: one-click pending mode', () => {
  it('toggles pending and auto-starts a managed goal from the next user message', async () => {
    const ctx = await start();
    let res = await post(ctx, '/pending', { sessionId: SID, enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.data.pending).toBe(true);
    expect(res.body.data.record).toBeNull();

    await ctx.h.governor.handleInboxInserted({
      agent: ctx.h.agent,
      message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'fix the flaky test' }] },
    });
    res = await call(ctx, `/state?sessionId=${SID}`);
    expect(res.status).toBe(200);
    expect(res.body.data.pending).toBe(false);
    expect(res.body.data.record).toMatchObject({ objective: 'fix the flaky test', phase: 'running' });
  });

  it('requires a boolean enabled flag and validates JSON and session ids', async () => {
    const ctx = await start();
    let res = await post(ctx, '/pending', { sessionId: SID });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });

    res = await post(ctx, '/pending', { sessionId: SID, enabled: 'true' });
    expect(res.status).toBe(400);
    res = await post(ctx, '/pending', { enabled: false });
    expect(res.status).toBe(400);
    res = await post(ctx, '/pending', { sessionId: 'ghost', enabled: true });
    expect(res.status).toBe(404);
  });

  it('can cancel pending and reports conflicts as HTTP 409', async () => {
    const ctx = await start();
    await post(ctx, '/pending', { sessionId: SID, enabled: true });
    const cancelled = await post(ctx, '/pending', { sessionId: SID, enabled: false });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.pending).toBe(false);

    await post(ctx, '/arm', { sessionId: SID, objective: 'managed goal' });
    const conflict = await post(ctx, '/pending', { sessionId: SID, enabled: true });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('ALREADY_MANAGED');
  });
});

describe('HTTP bridge: workspace summary and rollback', () => {
  it('reports unavailable snapshots, validates rollback confirmation, and rejects non-git sessions', async () => {
    const ctx = await start();
    let res = await call(ctx, '/workspace?sessionId=session-1');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_MANAGED');

    await post(ctx, '/arm', { sessionId: SID, objective: 'ship it', verifyCommand: 'npm test', maxWallMinutes: 0 });
    res = await call(ctx, '/workspace?sessionId=session-1');
    expect(res.status).toBe(200);
    expect(res.body.data.workspace).toMatchObject({ available: false, changes: [] });

    res = await post(ctx, '/rollback', { sessionId: SID });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION', message: 'rollback requires confirm=true' });

    res = await post(ctx, '/rollback', { sessionId: SID, confirm: true });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_WORKSPACE_BASELINE');
    expect(res.body.error.code).not.toBe('ROLLBACK_FAILED');
  });

  it('summarizes and rolls back changes in a git session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'astra-http-git-'));
    tempDirs.push(dir);
    const git = (args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore', windowsHide: true });
    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    writeFileSync(join(dir, 'a.txt'), 'base\n');
    git(['add', '.']);
    git(['commit', '-qm', 'init']);

    const ctx = await start({ workdir: dir });
    await post(ctx, '/arm', { sessionId: SID, objective: 'edit a', verifyCommand: '', maxWallMinutes: 0 });
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    writeFileSync(join(dir, 'new.txt'), 'added\n');

    let res = await call(ctx, '/workspace?sessionId=session-1');
    expect(res.status).toBe(200);
    expect(res.body.data.workspace.changes.map((c: any) => `${c.status}:${c.path}`).sort()).toEqual([
      'added:new.txt',
      'modified:a.txt',
    ]);

    res = await post(ctx, '/rollback', { sessionId: SID, confirm: true });
    expect(res.status).toBe(200);
    expect(res.body.data.rollback).toMatchObject({ ok: true });
    expect(res.body.data.snapshot.liveGoal).toMatchObject({ phase: 'paused', activation: 'disarmed' });
    expect(res.body.data.snapshot.record.pauseReason).toMatchObject({ code: 'user' });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('base\n');

    res = await call(ctx, '/workspace?sessionId=session-1');
    expect(res.body.data.workspace.changes).toEqual([]);
  });
});

describe('HTTP bridge: SSE stream', () => {
  it('pushes the initial snapshot, stays open, and broadcasts changes', async () => {
    const ctx = await start();
    const sse = await openSse(ctx, '/events?sessionId=session-1');
    expect(sse.status).toBe(200);
    expect(String(sse.headers['content-type'])).toContain('text/event-stream');
    expect(String(sse.headers['cache-control'])).toContain('no-cache');

    const first = await sse.waitFor(event => event.sessionId === SID);
    expect(first.record).toBeNull();
    expect(first.liveGoal).toBeNull();

    // The old bug: listening to req 'close' killed the stream right after the GET body finished.
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(sse.closed()).toBe(false);
    expect(ctx.bridge.clientCount()).toBe(1);

    const armed = await post(ctx, '/arm', { sessionId: SID, objective: 'ship it', verifyCommand: 'npm test', maxWallMinutes: 0 });
    expect(armed.status).toBe(200);
    const running = await sse.waitFor(event => event.record?.phase === 'running');
    expect(running.liveGoal).toMatchObject({ id: 'goal-1', phase: 'active', activation: 'armed' });

    const paused = await post(ctx, '/pause', { sessionId: SID });
    expect(paused.status).toBe(200);
    const pausedEvent = await sse.waitFor(event => event.record?.phase === 'paused');
    expect(pausedEvent.record.pauseReason.code).toBe('user');
    expect(ctx.bridge.clientCount()).toBe(1);

    sse.end();
    await waitUntil(() => ctx.bridge.clientCount() === 0);
  });

  it('drops the stream when the client disconnects', async () => {
    const ctx = await start();
    const sse = await openSse(ctx, '/events?sessionId=session-1');
    await sse.waitFor(event => event.sessionId === SID);
    expect(ctx.bridge.clientCount()).toBe(1);
    sse.end();
    await waitUntil(() => ctx.bridge.clientCount() === 0);
    // Broadcasting after the client left must not throw.
    const res = await post(ctx, '/arm', { sessionId: SID, objective: 'after disconnect', verifyCommand: 'npm test', maxWallMinutes: 0 });
    expect(res.status).toBe(200);
    expect(ctx.bridge.clientCount()).toBe(0);
  });

  it('dispose ends open streams', async () => {
    const ctx = await start();
    const sse = await openSse(ctx, '/events?sessionId=session-1');
    await sse.waitFor(event => event.sessionId === SID);
    ctx.bridge.dispose();
    await sse.waitFor(() => false, 150).catch(() => undefined);
    await waitUntil(() => sse.closed());
    expect(ctx.bridge.clientCount()).toBe(0);
  });
});
