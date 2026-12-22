import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type {
  WorkspaceBaseline,
  WorkspaceChange,
  WorkspaceRollbackResult,
  WorkspaceSummary,
} from '../shared/types.ts';

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function execGit(repoRoot: string, args: string[], env?: NodeJS.ProcessEnv): GitResult {
  try {
    const stdout = execFileSync('git', args, {
      cwd: repoRoot,
      env: env ?? process.env,
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout, stderr: '' };
  } catch (err) {
    const detail = err as { stdout?: unknown; stderr?: unknown; message?: unknown };
    return {
      ok: false,
      stdout: typeof detail.stdout === 'string' ? detail.stdout : '',
      stderr: typeof detail.stderr === 'string' && detail.stderr.trim() !== ''
        ? detail.stderr.trim()
        : (typeof detail.message === 'string' ? detail.message : 'git failed'),
    };
  }
}

function gitText(repoRoot: string, args: string[], env?: NodeJS.ProcessEnv): string | null {
  const result = execGit(repoRoot, args, env);
  return result.ok ? result.stdout.trim() : null;
}

function gitRaw(repoRoot: string, args: string[], env?: NodeJS.ProcessEnv): string | null {
  const result = execGit(repoRoot, args, env);
  return result.ok ? result.stdout : null;
}

export function findRepoRoot(workdir: string): string | null {
  let dir: string;
  try {
    dir = resolve(workdir);
    if (!statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  for (let depth = 0; depth < 32; depth += 1) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

const HASH = /^[0-9a-f]{40,64}$/i;

/**
 * Run `fn` with a throwaway git index populated from the current working tree
 * (`git add -A`). Never touches the user's index, refs, stash, or hooks.
 */
function withTempTree<T>(
  repoRoot: string,
  fn: (env: NodeJS.ProcessEnv, head: string | null, tree: string) => T,
): T | null {
  const tmpIndex = join(tmpdir(), `astra-git-${process.pid}-${randomBytes(6).toString('hex')}.index`);
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: tmpIndex };
  try {
    const headRaw = gitText(repoRoot, ['rev-parse', '--verify', 'HEAD'], env);
    const head = headRaw !== null && HASH.test(headRaw) ? headRaw : null;
    const init = gitText(repoRoot, head !== null ? ['read-tree', 'HEAD'] : ['read-tree', '--empty'], env);
    if (init === null) return null;
    if (gitText(repoRoot, ['add', '-A', '--', '.'], env) === null) return null;
    const tree = gitText(repoRoot, ['write-tree'], env);
    if (tree === null || !HASH.test(tree)) return null;
    return fn(env, head, tree);
  } catch {
    return null;
  } finally {
    try {
      rmSync(tmpIndex, { force: true });
    } catch {
      /* best effort */
    }
    try {
      rmSync(`${tmpIndex}.lock`, { force: true });
    } catch {
      /* best effort */
    }
  }
}

/** Capture the repository working tree (tracked + untracked non-ignored files). */
export function captureWorkspaceBaseline(workdir: string, now: number = Date.now()): WorkspaceBaseline {
  const repoRoot = findRepoRoot(workdir);
  if (!repoRoot) {
    return { available: false, capturedAt: now, reason: 'not-a-git-repository' };
  }
  const snapshot = withTempTree(repoRoot, (env, head, tree) => {
    const args = [
      '-c', 'user.name=dsh-astra-mode',
      '-c', 'user.email=astra-mode@local',
      '-c', 'commit.gpgsign=false',
      'commit-tree', tree,
      ...(head !== null ? ['-p', head] : []),
      '-m', `dsh-astra-mode checkpoint ${now}`,
    ];
    const commit = gitText(repoRoot, args, env);
    if (commit === null || !HASH.test(commit)) return null;
    return { head, tree, commit };
  });
  if (!snapshot) {
    return { available: false, capturedAt: now, repoRoot, reason: 'git-snapshot-failed' };
  }
  const rel = relative(repoRoot, resolve(workdir)).replace(/\\/g, '/');
  return {
    available: true,
    capturedAt: now,
    repoRoot,
    workdirPrefix: rel === '' ? '.' : rel,
    head: snapshot.head,
    tree: snapshot.tree,
    commit: snapshot.commit,
  };
}

function currentTree(repoRoot: string): string | null {
  return withTempTree(repoRoot, (_env, _head, tree) => tree);
}

function parseNameStatus(raw: string): WorkspaceChange[] {
  const tokens = raw.split('\0');
  const changes: WorkspaceChange[] = [];
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const code = tokens[index] ?? '';
    const path = tokens[index + 1] ?? '';
    if (code === '' || path === '') continue;
    const status = code.startsWith('A') ? 'added' : code.startsWith('D') ? 'deleted' : 'modified';
    changes.push({ status, path });
  }
  return changes;
}

function diffFromBaseline(baseline: WorkspaceBaseline): { changes: WorkspaceChange[] } | { error: string } {
  if (!baseline.available || !baseline.repoRoot || !baseline.tree) {
    return { error: baseline.reason ?? 'baseline-unavailable' };
  }
  const repoRoot = baseline.repoRoot;
  if (!existsSync(repoRoot)) return { error: 'repository-missing' };
  const tree = currentTree(repoRoot);
  if (tree === null) return { error: 'git-snapshot-failed' };
  const raw = gitRaw(repoRoot, ['diff', '--name-status', '--no-renames', '-z', baseline.tree, tree]);
  if (raw === null) return { error: 'git-diff-failed' };
  return { changes: parseNameStatus(raw) };
}

const SUMMARY_LIMIT = 500;

/** Change summary relative to the last accepted workspace snapshot. */
export function computeWorkspaceSummary(baseline: WorkspaceBaseline | null): WorkspaceSummary {
  if (!baseline || !baseline.available) {
    return {
      available: false,
      changes: [],
      ...(baseline?.capturedAt !== undefined ? { capturedAt: baseline.capturedAt } : {}),
      ...(baseline?.repoRoot !== undefined ? { repoRoot: baseline.repoRoot } : {}),
      ...(baseline?.reason !== undefined ? { error: baseline.reason } : {}),
    };
  }
  const diff = diffFromBaseline(baseline);
  if ('error' in diff) {
    return { available: false, changes: [], repoRoot: baseline.repoRoot, capturedAt: baseline.capturedAt, error: diff.error };
  }
  const truncated = diff.changes.length > SUMMARY_LIMIT;
  return {
    available: true,
    repoRoot: baseline.repoRoot,
    capturedAt: baseline.capturedAt,
    changes: truncated ? diff.changes.slice(0, SUMMARY_LIMIT) : diff.changes,
    ...(truncated ? { truncated: true } : {}),
  };
}

function safeRepoPath(repoRoot: string, rel: string): string | null {
  const absolute = resolve(repoRoot, rel);
  const back = relative(repoRoot, absolute);
  if (back === '' || back.startsWith('..') || isAbsolute(back)) return null;
  return absolute;
}

/** Restore the working tree to the snapshot. Never deletes ignored files, refs, or history. */
export function rollbackWorkspace(baseline: WorkspaceBaseline | null): WorkspaceRollbackResult {
  if (!baseline || !baseline.available || !baseline.repoRoot || !baseline.tree) {
    return { ok: false, changes: [], error: baseline?.reason ?? 'baseline-unavailable' };
  }
  const diff = diffFromBaseline(baseline);
  if ('error' in diff) return { ok: false, changes: [], error: diff.error };
  const changes = diff.changes;
  if (changes.length === 0) return { ok: true, changes: [] };

  const repoRoot = baseline.repoRoot;
  const added = changes.filter(change => change.status === 'added');
  const restore = changes.filter(change => change.status !== 'added');

  for (const change of added) {
    const absolute = safeRepoPath(repoRoot, change.path);
    if (!absolute) return { ok: false, changes, error: `unsafe path: ${change.path}` };
    try {
      unlinkSync(absolute);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        return { ok: false, changes, error: `remove ${change.path} failed: ${err instanceof Error ? err.message : String(err)}` };
      }
    }
  }
  for (let offset = 0; offset < restore.length; offset += 100) {
    const batch = restore.slice(offset, offset + 100).map(change => change.path);
    const result = execGit(repoRoot, ['restore', `--source=${baseline.tree}`, '--worktree', '--', ...batch]);
    if (!result.ok) return { ok: false, changes, error: result.stderr };
  }
  return { ok: true, changes };
}
