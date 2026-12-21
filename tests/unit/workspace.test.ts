import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureWorkspaceBaseline, computeWorkspaceSummary, rollbackWorkspace } from '../../src/host/workspace.ts';

const dirs: string[] = [];

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore', windowsHide: true });
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'astra-workspace-'));
  dirs.push(dir);
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  writeFileSync(join(dir, 'a.txt'), 'base\n');
  writeFileSync(join(dir, '.gitignore'), '*.ignored\n');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'b.txt'), 'base-b\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'init']);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('workspace snapshot and rollback', () => {
  it('returns unavailable outside a git repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'astra-no-git-'));
    dirs.push(dir);
    const baseline = captureWorkspaceBaseline(dir, 42);
    expect(baseline).toMatchObject({ available: false, capturedAt: 42, reason: 'not-a-git-repository' });
    expect(computeWorkspaceSummary(baseline)).toMatchObject({ available: false, changes: [], error: 'not-a-git-repository' });
    expect(rollbackWorkspace(baseline)).toMatchObject({ ok: false, error: 'not-a-git-repository' });
  });

  it('snapshots without touching the real index or refs', () => {
    const dir = makeRepo();
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const baseline = captureWorkspaceBaseline(dir, 100);
    expect(baseline).toMatchObject({ available: true, repoRoot: expect.any(String), head: headBefore });
    expect(baseline.tree).toMatch(/^[0-9a-f]{40,64}$/);
    expect(baseline.commit).toMatch(/^[0-9a-f]{40,64}$/);
    expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()).toBe(headBefore);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })).toBe('');
  });

  it('summarizes modifications, additions and deletions and rolls them back', () => {
    const dir = makeRepo();
    // Pre-existing uncommitted change is part of the arm-time snapshot.
    writeFileSync(join(dir, 'a.txt'), 'dirty-at-arm\n');
    const baseline = captureWorkspaceBaseline(dir, 1);
    expect(computeWorkspaceSummary(baseline)).toMatchObject({ available: true, changes: [] });

    writeFileSync(join(dir, 'a.txt'), 'changed-by-model\n');
    writeFileSync(join(dir, 'new.txt'), 'added\n');
    rmSync(join(dir, 'src', 'b.txt'));
    writeFileSync(join(dir, 'keep.ignored'), 'ignored\n');
    // Ignored files are not part of the snapshot diff and must survive rollback.
    git(dir, ['check-ignore', 'keep.ignored']);
    const summary = computeWorkspaceSummary(baseline);
    expect(summary.changes.map(change => `${change.status}:${change.path}`).sort()).toEqual([
      'added:new.txt',
      'deleted:src/b.txt',
      'modified:a.txt',
    ]);

    const result = rollbackWorkspace(baseline);
    expect(result.ok).toBe(true);
    expect(result.changes).toHaveLength(3);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('dirty-at-arm\n');
    expect(readFileSync(join(dir, 'src', 'b.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('base-b\n');
    expect(existsSync(join(dir, 'new.txt'))).toBe(false);
    expect(existsSync(join(dir, 'keep.ignored'))).toBe(true);
    expect(computeWorkspaceSummary(baseline).changes).toEqual([]);
  });

  it('supports an empty repository without commits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'astra-empty-git-'));
    dirs.push(dir);
    git(dir, ['init', '-q']);
    writeFileSync(join(dir, 'a.txt'), 'one\n');
    const baseline = captureWorkspaceBaseline(dir, 5);
    expect(baseline).toMatchObject({ available: true, head: null });
    writeFileSync(join(dir, 'a.txt'), 'two\n');
    expect(computeWorkspaceSummary(baseline).changes).toEqual([{ status: 'modified', path: 'a.txt' }]);
    expect(rollbackWorkspace(baseline).ok).toBe(true);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('one\n');
  });
});
