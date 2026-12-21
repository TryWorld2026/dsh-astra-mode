import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ClientError,
  armGoal,
  clearGoal,
  fetchConfig,
  fetchState,
  fetchWorkspace,
  forceCompleteGoal,
  pauseGoal,
  resumeGoal,
  rollbackWorkspace,
  saveConfig,
  setPendingMode,
  subscribeState,
} from '../../src/client/api.ts';
import type { StateSnapshot } from '../../src/shared/types.ts';

const PREFIX = '/api/plugins/astra-mode';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  close() { this.closed = true; }
  emit(data: unknown) { this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) }); }
}

const SNAPSHOT: StateSnapshot = {
  sessionId: 's1',
  version: '0.3.0',
  record: null,
  liveGoal: null,
  pending: false,
  config: {
    defaultMaxWallMinutes: 90, defaultMaxStallRounds: 3, defaultMaxGoalRounds: 64, defaultMaxVerifyFailures: 3, defaultVerifyCommand: '',
    verifyTimeoutMs: 600_000,
    verifyOutputTailChars: 2_000, progressTools: ['write'], promptHint: true,
    maxWallMinutesCeil: 1_440, maxStallRoundsCeil: 50, maxGoalRoundsCeil: 256, maxVerifyFailuresCeil: 20, verifyTimeoutCeilMs: 3_600_000,
  },
};

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  FakeEventSource.instances = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('api request helpers', () => {
  it('fetchState GETs the state endpoint with an encoded session id', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, data: SNAPSHOT }));
    const result = await fetchState('a b/c');
    expect(result).toEqual(SNAPSHOT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${PREFIX}/state?sessionId=a%20b%2Fc`);
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
    expect(init.cache).toBe('no-store');
  });

  it('throws a ClientError carrying the server code and message', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: false, error: { code: 'AGENT_NOT_FOUND', message: 'gone' } }, 404));
    const err = await fetchState('s1').catch(e => e);
    expect(err).toBeInstanceOf(ClientError);
    expect(err).toMatchObject({ name: 'ClientError', code: 'AGENT_NOT_FOUND', message: 'gone' });
  });

  it('maps non-JSON responses to a NETWORK ClientError with the HTTP status', async () => {
    fetchMock.mockResolvedValue(new Response('<html>bad gateway</html>', { status: 502 }));
    await expect(fetchState('s1')).rejects.toMatchObject({ code: 'NETWORK', message: 'HTTP 502' });
  });

  it('maps transport failures to a NETWORK ClientError', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed: offline'));
    await expect(fetchState('s1')).rejects.toMatchObject({ code: 'NETWORK', message: 'fetch failed: offline' });
  });

  it('posts JSON bodies to the control endpoints', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ ok: true, data: SNAPSHOT }));

    await armGoal({ sessionId: 's1', objective: 'ship it', verifyCommand: 'npm test', maxWallMinutes: 5 });
    let [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${PREFIX}/arm`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ sessionId: 's1', objective: 'ship it', verifyCommand: 'npm test', maxWallMinutes: 5 });

    await pauseGoal('s 1');
    [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe(`${PREFIX}/pause`);
    expect(JSON.parse(init.body)).toEqual({ sessionId: 's 1' });

    await resumeGoal('s1');
    expect(fetchMock.mock.calls[2]![0]).toBe(`${PREFIX}/resume`);
    expect(JSON.parse(fetchMock.mock.calls[2]![1].body)).toEqual({ sessionId: 's1' });

    await setPendingMode('s1', true);
    expect(fetchMock.mock.calls[3]![0]).toBe(`${PREFIX}/pending`);
    expect(JSON.parse(fetchMock.mock.calls[3]![1].body)).toEqual({ sessionId: 's1', enabled: true });

    await clearGoal('s1');
    expect(fetchMock.mock.calls[4]![0]).toBe(`${PREFIX}/clear`);
    expect(JSON.parse(fetchMock.mock.calls[4]![1].body)).toEqual({ sessionId: 's1' });

    await forceCompleteGoal('s1');
    expect(fetchMock.mock.calls[5]![0]).toBe(`${PREFIX}/force-complete`);
    expect(JSON.parse(fetchMock.mock.calls[5]![1].body)).toEqual({ sessionId: 's1', confirm: true });
  });

  it('fetches workspace changes and rolls back with explicit confirmation', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ ok: true, data: { workspace: { available: true, changes: [] }, snapshot: SNAPSHOT, rollback: { ok: true, changes: [] } } }));
    const workspace = await fetchWorkspace('s 1');
    expect(workspace.workspace.available).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toBe(`${PREFIX}/workspace?sessionId=s%201`);
    expect(fetchMock.mock.calls[0]![1].method).toBe('GET');

    await rollbackWorkspace('s1');
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe(`${PREFIX}/rollback`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ sessionId: 's1', confirm: true });
  });

  it('reads and writes configuration', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ ok: true, data: { config: SNAPSHOT.config } }));
    const loaded = await fetchConfig();
    expect(loaded.config.defaultMaxWallMinutes).toBe(90);
    expect(fetchMock.mock.calls[0]![0]).toBe(`${PREFIX}/config`);
    expect(fetchMock.mock.calls[0]![1].method).toBe('GET');

    await saveConfig({ defaultMaxWallMinutes: 30, promptHint: false });
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe(`${PREFIX}/config`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ patch: { defaultMaxWallMinutes: 30, promptHint: false } });
  });
});

describe('subscribeState', () => {
  it('opens an EventSource per session and forwards only matching snapshots', () => {
    class TestEventSource extends FakeEventSource {}
    vi.stubGlobal('EventSource', TestEventSource);
    const snapshots: StateSnapshot[] = [];
    const statuses: string[] = [];
    const unsubscribe = subscribeState('s 1', s => snapshots.push(s), status => statuses.push(status));

    expect(FakeEventSource.instances).toHaveLength(1);
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe(`${PREFIX}/events?sessionId=s%201`);
    expect(source instanceof TestEventSource).toBe(true);

    source.onopen?.();
    source.onerror?.();
    expect(statuses).toEqual(['open', 'reconnecting']);

    const forMe = { ...SNAPSHOT, sessionId: 's 1' };
    source.emit(forMe);
    source.emit({ ...SNAPSHOT, sessionId: 'other-session' });
    source.emit('{not json');
    source.emit('null');
    expect(snapshots).toEqual([forMe]);

    unsubscribe();
    expect(source.closed).toBe(true);
  });

  it('degrades to a no-op unsubscribe when EventSource is unavailable', () => {
    vi.stubGlobal('EventSource', undefined);
    const onSnapshot = vi.fn();
    const unsubscribe = subscribeState('s1', onSnapshot);
    expect(typeof unsubscribe).toBe('function');
    expect(() => unsubscribe()).not.toThrow();
    expect(onSnapshot).not.toHaveBeenCalled();
  });
});
