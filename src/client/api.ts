import type {
  ApiResult,
  AstraConfig,
  ConfigUpdate,
  StateSnapshot,
  WorkspaceRollbackResult,
  WorkspaceSummary,
} from '../shared/types.ts';
import { API_PREFIX } from '../shared/types.ts';

export class ClientError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ClientError';
    this.code = code;
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_PREFIX}${path}`, {
      method,
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      cache: 'no-store',
    });
  } catch (err) {
    throw new ClientError('NETWORK', err instanceof Error ? err.message : String(err));
  }
  let parsed: ApiResult<T> | null = null;
  try {
    parsed = await res.json() as ApiResult<T>;
  } catch {
    parsed = null;
  }
  if (parsed && parsed.ok === true) return parsed.data;
  if (parsed && parsed.ok === false) throw new ClientError(parsed.error.code, parsed.error.message);
  throw new ClientError('NETWORK', `HTTP ${res.status}`);
}

export function fetchState(sessionId: string): Promise<StateSnapshot> {
  return request<StateSnapshot>('GET', `/state?sessionId=${encodeURIComponent(sessionId)}`);
}

export interface ArmRequest {
  sessionId: string;
  objective: string;
  verifyCommand?: string;
  verifyTimeoutMs?: number;
  maxWallMinutes?: number;
  maxStallRounds?: number;
  maxGoalRounds?: number;
  maxVerifyFailures?: number;
}

export const armGoal = (body: ArmRequest) => request<StateSnapshot>('POST', '/arm', body);
export const setPendingMode = (sessionId: string, enabled: boolean) => request<StateSnapshot>('POST', '/pending', { sessionId, enabled });
export const pauseGoal = (sessionId: string) => request<StateSnapshot>('POST', '/pause', { sessionId });
export const resumeGoal = (sessionId: string) => request<StateSnapshot>('POST', '/resume', { sessionId });
export const clearGoal = (sessionId: string) => request<StateSnapshot>('POST', '/clear', { sessionId });
export const forceCompleteGoal = (sessionId: string) => request<StateSnapshot>('POST', '/force-complete', { sessionId, confirm: true });

export const fetchWorkspace = (sessionId: string) =>
  request<{ workspace: WorkspaceSummary }>('GET', `/workspace?sessionId=${encodeURIComponent(sessionId)}`);

export const rollbackWorkspace = (sessionId: string) =>
  request<{ snapshot: StateSnapshot; rollback: WorkspaceRollbackResult }>('POST', '/rollback', { sessionId, confirm: true });

export const fetchConfig = () => request<{ config: AstraConfig }>('GET', '/config');
export const saveConfig = (patch: ConfigUpdate) => request<{ config: AstraConfig }>('POST', '/config', { patch });

/** Opens the SSE state stream. Returns an unsubscribe function. EventSource reconnects on its own. */
export function subscribeState(
  sessionId: string,
  onSnapshot: (snapshot: StateSnapshot) => void,
  onStatus?: (status: 'open' | 'reconnecting') => void,
): () => void {
  if (typeof EventSource === 'undefined') return () => undefined;
  const source = new EventSource(`${API_PREFIX}/events?sessionId=${encodeURIComponent(sessionId)}`);
  source.onopen = () => onStatus?.('open');
  source.onerror = () => onStatus?.('reconnecting');
  source.onmessage = (event) => {
    try {
      const snapshot = JSON.parse(event.data) as StateSnapshot;
      if (snapshot && snapshot.sessionId === sessionId) onSnapshot(snapshot);
    } catch {
      /* ignore malformed frames */
    }
  };
  return () => source.close();
}
