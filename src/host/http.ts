import type { IncomingMessage, ServerResponse } from 'node:http';
import type { StateSnapshot } from '../shared/types.ts';
import { API_PREFIX } from '../shared/types.ts';
import { AstraError, statusForCode } from '../shared/errors.ts';
import { ValidationError } from '../shared/defaults.ts';
import type { Governor } from './governor.ts';

export interface BridgeDeps {
  governor: Governor;
  resolveAgent: (sessionId: string) => unknown;
}

export interface Bridge {
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  dispose: () => void;
  clientCount: () => number;
}

const MAX_BODY_BYTES = 1_000_000;
const HEARTBEAT_MS = 25_000;

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function ok(res: ServerResponse, data: unknown, status = 200): void {
  sendJson(res, status, { ok: true, data });
}

function fail(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { ok: false, error: { code, message } });
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    // Keep draining an oversized body instead of aborting the iterator: aborting
    // destroys the request stream (and the socket) before the 400 can be sent.
    if (total > MAX_BODY_BYTES) tooLarge = true;
    else chunks.push(buf);
  }
  if (tooLarge) throw new AstraError('VALIDATION', 'request body is too large', 400);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AstraError('BAD_JSON', 'request body is not valid JSON', 400);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AstraError('VALIDATION', 'request body must be a JSON object', 400);
  }
  return parsed as Record<string, unknown>;
}

function requireSessionId(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AstraError('VALIDATION', 'sessionId is required', 400);
  }
  return value.trim();
}

function relativePath(rawUrl: string | undefined): { pathname: string; url: URL } {
  const url = new URL(rawUrl ?? '/', 'http://astra-mode.local');
  let pathname = url.pathname;
  if (pathname === API_PREFIX) pathname = '/';
  else if (pathname.startsWith(`${API_PREFIX}/`)) pathname = pathname.slice(API_PREFIX.length);
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  return { pathname, url };
}

/**
 * HTTP + SSE bridge mounted under /api/plugins/astra-mode.
 * Routes: GET /state, GET /events, GET|POST /config, POST /pending|/arm|/pause|/resume|/clear|/force-complete.
 */
export function createBridge(deps: BridgeDeps): Bridge {
  const { governor, resolveAgent } = deps;
  const streams = new Set<{ res: ServerResponse; timer: ReturnType<typeof setInterval>; send: (snap: StateSnapshot) => void }>();

  const requireAgent = (sessionId: string): unknown => {
    let agent: unknown;
    try {
      agent = resolveAgent(sessionId);
    } catch {
      agent = undefined;
    }
    if (!agent) throw new AstraError('AGENT_NOT_FOUND', `no live agent for session ${sessionId}`, 404);
    return agent;
  };

  async function handleStream(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const sessionId = requireSessionId(url.searchParams.get('sessionId'));
    const agent = requireAgent(sessionId);
    const initial = governor.snapshot(agent);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    const send = (snap: StateSnapshot) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`data: ${JSON.stringify(snap)}\n\n`);
      } catch {
        /* the close handler tears the stream down */
      }
    };
    const entry = {
      res,
      timer: setInterval(() => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.write(': ping\n\n');
        } catch {
          /* ignore */
        }
      }, HEARTBEAT_MS),
      send,
    };
    streams.add(entry);
    send(initial);

    await new Promise<void>((resolve) => {
      let done = false;
      const cleanup = () => {
        if (done) return;
        done = true;
        clearInterval(entry.timer);
        streams.delete(entry);
        resolve();
      };
      // Do NOT listen on req 'close': since Node 16 it fires as soon as the
      // request body is consumed, which for a GET SSE stream is immediately.
      res.on('close', cleanup);
      res.on('error', cleanup);
      if (res.destroyed || res.writableEnded) cleanup();
    });
  }

  const unsubscribe = governor.subscribe((snapshot) => {
    for (const entry of [...streams]) entry.send(snapshot);
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const { pathname, url } = relativePath(req.url);

      if (pathname === '/events') {
        if (method !== 'GET') throw new AstraError('METHOD_NOT_ALLOWED', 'GET required', 405);
        await handleStream(req, res, url);
        return;
      }

      if (pathname === '/state') {
        if (method !== 'GET') throw new AstraError('METHOD_NOT_ALLOWED', 'GET required', 405);
        const sessionId = requireSessionId(url.searchParams.get('sessionId'));
        const agent = requireAgent(sessionId);
        ok(res, governor.snapshot(agent));
        return;
      }

      if (pathname === '/workspace') {
        if (method !== 'GET') throw new AstraError('METHOD_NOT_ALLOWED', 'GET required', 405);
        const sessionId = requireSessionId(url.searchParams.get('sessionId'));
        const agent = requireAgent(sessionId);
        ok(res, { workspace: governor.workspaceSummary(agent) });
        return;
      }

      if (pathname === '/config') {
        if (method === 'GET') {
          ok(res, { config: governor.getConfig() });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const config = governor.setConfig(body.patch);
          ok(res, { config });
          return;
        }
        throw new AstraError('METHOD_NOT_ALLOWED', 'GET or POST required', 405);
      }

      if (method !== 'POST') throw new AstraError('METHOD_NOT_ALLOWED', `${method} is not supported here`, 405);
      const body = await readJsonBody(req);
      const sessionId = requireSessionId(body.sessionId);
      const agent = requireAgent(sessionId);

      switch (pathname) {
        case '/pending': {
          if (typeof body.enabled !== 'boolean') {
            throw new AstraError('VALIDATION', 'pending requires enabled=true|false', 400);
          }
          ok(res, governor.setPending(agent, body.enabled));
          return;
        }
        case '/arm': {
          const snapshot = await governor.arm(agent, {
            sessionId,
            objective: typeof body.objective === 'string' ? body.objective : '',
            verifyCommand: typeof body.verifyCommand === 'string' ? body.verifyCommand : undefined,
            verifyTimeoutMs: body.verifyTimeoutMs as number | undefined,
            maxWallMinutes: body.maxWallMinutes as number | undefined,
            maxStallRounds: body.maxStallRounds as number | undefined,
            maxGoalRounds: body.maxGoalRounds as number | undefined,
            maxVerifyFailures: body.maxVerifyFailures as number | undefined,
          });
          ok(res, snapshot);
          return;
        }
        case '/pause': {
          ok(res, await governor.pause(agent));
          return;
        }
        case '/resume': {
          ok(res, await governor.resume(agent));
          return;
        }
        case '/clear': {
          ok(res, await governor.clear(agent));
          return;
        }
        case '/force-complete': {
          if (body.confirm !== true) throw new AstraError('VALIDATION', 'force-complete requires confirm=true', 400);
          ok(res, await governor.forceComplete(agent));
          return;
        }
        case '/rollback': {
          if (body.confirm !== true) throw new AstraError('VALIDATION', 'rollback requires confirm=true', 400);
          ok(res, await governor.rollbackWorkspace(agent));
          return;
        }
        default:
          throw new AstraError('NOT_FOUND', `no route ${pathname}`, 404);
      }
    } catch (err) {
      if (res.writableEnded) return;
      if (err instanceof AstraError) {
        fail(res, err.status || statusForCode(err.code), err.code, err.message);
      } else if (err instanceof ValidationError) {
        fail(res, 400, 'VALIDATION', err.message);
      } else {
        const message = err instanceof Error ? err.message : String(err);
        fail(res, statusForCode('INTERNAL'), 'INTERNAL', message);
      }
    }
  }

  return {
    handler: handle,
    clientCount: () => streams.size,
    dispose: () => {
      unsubscribe();
      for (const entry of [...streams]) {
        clearInterval(entry.timer);
        streams.delete(entry);
        try {
          entry.res.end();
        } catch {
          /* ignore */
        }
      }
    },
  };
}
