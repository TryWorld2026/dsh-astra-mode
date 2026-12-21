import { homedir } from 'node:os';
import { join } from 'node:path';
import { Governor } from './host/governor.ts';
import type { GoalServiceLike, ShellLike } from './host/governor.ts';
import { FileStore } from './host/store.ts';
import { createBridge } from './host/http.ts';
import { PLUGIN_ID, API_PREFIX } from './shared/types.ts';

export const name = 'astra-mode';
export const inject = ['agents', 'tools', 'goals'] as const;

function resolveDataDir(): string {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh');
  return join(home, 'plugin-data', PLUGIN_ID);
}

function makeLogger(ctx: any): { info: (m: string) => void; warn: (m: string) => void } {
  const write = (level: 'info' | 'warn', msg: string) => {
    try {
      const logger = ctx?.logger;
      if (logger && typeof logger[level] === 'function') logger[level](`[astra-mode] ${msg}`);
      else if (level === 'warn') console.warn(`[astra-mode] ${msg}`);
    } catch {
      /* logging must never break the plugin */
    }
  };
  return { info: m => write('info', m), warn: m => write('warn', m) };
}

/**
 * DSH plugin entry. A governance layer on top of the native goal loop:
 * - arms native goals through ctx.goals (DSH's own round driver keeps them going),
 * - gates update_goal(complete) behind an acceptance command run through ctx.shell,
 * - pauses runaway goals on a wall-clock limit or repeated rounds without file writes,
 * - exposes an HTTP + SSE bridge for the bundled web client (∞ dock + settings page).
 */
export function apply(ctx: any): void {
  const logger = makeLogger(ctx);
  const store = new FileStore(resolveDataDir(), Date.now);
  const getService = (key: string): any => {
    try {
      const fromGet = typeof ctx?.get === 'function' ? ctx.get(key) : undefined;
      return fromGet ?? ctx?.[key];
    } catch {
      return ctx?.[key];
    }
  };
  const goals = getService('goals') as GoalServiceLike;
  if (!goals || typeof goals.get !== 'function' || typeof goals.create !== 'function') {
    logger.warn('goal service is unavailable; astra-mode stays idle');
    return;
  }

  const governor = new Governor({
    goals,
    store,
    logger,
    shell: () => getService('shell') as ShellLike | undefined,
    workdir: (agent: any) => {
      try {
        const wd = getService('workingDirectory');
        const fromService = wd && typeof wd.get === 'function' ? wd.get(agent?.session) : undefined;
        if (typeof fromService === 'string' && fromService !== '') return fromService;
      } catch {
        /* fall through to the session header */
      }
      const fromHeader = agent?.session?.header?.cwd;
      return typeof fromHeader === 'string' && fromHeader !== '' ? fromHeader : process.cwd();
    },
    sandboxPolicy: (agent: any) => {
      const policy = getService('sandboxPolicy');
      if (!policy || typeof policy.resolve !== 'function') return undefined;
      return policy.resolve({ session: agent?.session });
    },
    resolveAgent: (sessionId: string) => {
      const agents = getService('agents');
      return agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined;
    },
  });

  ctx.effect(() => () => governor.dispose(), 'astra-mode: governor');

  // ── native goal + tool lifecycle hooks ──────────────────────────────────────
  ctx.on('goal/changed', (payload: unknown) => {
    try {
      governor.handleGoalChanged(payload);
    } catch (err) {
      logger.warn(`goal/changed handling failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  ctx.on('agent/inbox/claimed', (payload: unknown) => {
    void governor.handleInboxClaimed(payload).catch(err => {
      logger.warn(`inbox handling failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  });
  ctx.on('agent/inbox/inserted', (payload: unknown) => {
    void governor.handleInboxInserted(payload).catch(err => {
      logger.warn(`pending message handling failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  });
  ctx.on('tools/result', (exec: unknown, result: unknown) => {
    try {
      governor.handleToolResult(exec as any, result);
    } catch (err) {
      logger.warn(`tools/result handling failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  ctx.on('tools/pre-execute', async (exec: unknown, next: () => unknown) => {
    try {
      return await governor.gate(exec as any, next);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`acceptance gate failed closed: ${message}`);
      return {
        kind: 'deny',
        reason: `[astra-mode] 验收闸门内部错误，已拒绝本次操作：${message}`,
        info: { name: 'AstraGateError', code: 'ASTRA_GATE_ERROR' },
      };
    }
  });

  // ── optional: tell the model about the gate (system prompt section) ─────────
  try {
    ctx.inject(['systemPrompt'], (spCtx: any) => {
      const sp = typeof spCtx.get === 'function' ? spCtx.get('systemPrompt') : undefined;
      const service = sp ?? spCtx.systemPrompt;
      if (!service || typeof service.section !== 'function') return;
      spCtx.effect(() => service.section({
        name: 'astra-mode:policy',
        order: 1500,
        retirement: 'Astra Mode acceptance gate is no longer active. Its instructions no longer apply.',
        text: (context: any) => {
          const sid = context?.agent?.session?.id ?? context?.agent?.id;
          return typeof sid === 'string' ? governor.promptTextFor(sid) : '';
        },
      }), 'astra-mode: prompt policy');
    });
  } catch (err) {
    logger.warn(`systemPrompt hook unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }

  // ── optional: HTTP + SSE bridge for the bundled web client ──────────────────
  try {
    ctx.inject(['webServer'], (webCtx: any) => {
      const webServer = (typeof webCtx.get === 'function' ? webCtx.get('webServer') : undefined) ?? webCtx.webServer;
      if (!webServer || typeof webServer.register !== 'function') {
        logger.warn('webServer service is unavailable; UI bridge not mounted');
        return;
      }
      const bridge = createBridge({
        governor,
        resolveAgent: (sessionId: string) => {
          const agents = getService('agents');
          return agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined;
        },
      });
      webCtx.effect(() => {
        const disposeRoute = webServer.register({ kind: 'prefix', path: API_PREFIX, handler: bridge.handler });
        return () => {
          try {
            disposeRoute?.();
          } finally {
            bridge.dispose();
          }
        };
      }, 'astra-mode: web bridge');
    });
  } catch (err) {
    logger.warn(`web server hook unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
}
