import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { VerifyBaseline } from '../shared/types.ts';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  '.parcel-cache',
  '.venv',
  'venv',
  'vendor',
  'target',
  '__pycache__',
  '.idea',
  '.vscode',
]);

const MAX_FILES = 4_000;
const MAX_DEPTH = 12;

interface CommandHints {
  files: Set<string>;
  dirs: string[];
}

export interface BaselineDrift {
  workdirChanged: boolean;
  changed: string[];
  added: string[];
  removed: string[];
  drift: boolean;
}

function normalizeRel(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

function comparableWorkdir(value: string): string {
  const normalized = resolve(value).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** Files or directories explicitly named by the acceptance command (e.g. `node scripts/verify.js`). */
function commandHints(workdir: string, command: string): CommandHints {
  const files = new Set<string>();
  const dirs: string[] = [];
  const root = resolve(workdir);
  const tokens = command
    .split(/[\s"'`;|&()<>]+/)
    .map(token => (token.includes('=') ? token.slice(token.lastIndexOf('=') + 1) : token))
    .filter(Boolean);
  for (let token of tokens) {
    if (token === '' || token.startsWith('-') || token.includes('*') || token.includes('$')) continue;
    if (token.startsWith('--')) continue;
    const absolute = isAbsolute(token) ? resolve(token) : resolve(root, token);
    const rel = relative(root, absolute);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue;
    let stat;
    try {
      stat = statSync(absolute);
    } catch {
      continue;
    }
    const relPosix = normalizeRel(rel);
    if (stat.isDirectory()) dirs.push(`${relPosix}/`);
    else if (stat.isFile()) files.add(relPosix);
  }
  return { files, dirs };
}

/** Whether a file is a test, test fixture, or build/test configuration whose modification could weaken verification. */
function isProtectedFile(rel: string, hints: CommandHints): boolean {
  if (hints.files.has(rel)) return true;
  if (hints.dirs.some(prefix => rel.startsWith(prefix))) return true;
  const lower = rel.toLowerCase();
  const segments = lower.split('/');
  const base = segments[segments.length - 1] ?? '';
  if (segments.some(seg => seg === 'test' || seg === 'tests' || seg === '__tests__' || seg === 'spec' || seg === 'specs' || seg === 'e2e')) {
    return true;
  }
  if (/\.(test|spec)\.[^.]+$/.test(base)) return true;
  if (/^test_.+\.\w+$/.test(base) || /_test\.\w+$/.test(base) || /_spec\.(rb|js|ts)$/.test(base)) return true;
  if (base === 'package.json' || base === 'package-lock.json' || base === 'pnpm-lock.yaml' || base === 'yarn.lock' || base === 'bun.lock' || base === 'bun.lockb') {
    return true;
  }
  if (
    base === 'tsconfig.json'
    || base === 'jsconfig.json'
    || base === 'pytest.ini'
    || base === 'pyproject.toml'
    || base === 'setup.cfg'
    || base === 'tox.ini'
    || base === 'go.mod'
    || base === 'go.sum'
    || base === 'cargo.toml'
    || base === 'cargo.lock'
    || base === 'makefile'
    || base === 'justfile'
  ) {
    return true;
  }
  if (/^(vitest|jest|vite|playwright|cypress|karma|mocha|ava|web-test-runner)\.config\.[^.]+$/.test(base)) return true;
  if (base === 'babel.config.js' || base === '.babelrc' || base === '.babelrc.js' || base === '.babelrc.json') return true;
  if (base.startsWith('.eslintrc') || /^eslint\.config\.[^.]+$/.test(base)) return true;
  if (lower.startsWith('.github/workflows/')) return true;
  return false;
}

function walkProtected(
  dir: string,
  relDir: string,
  depth: number,
  hints: CommandHints,
  files: Record<string, string>,
  state: { count: number },
): void {
  if (depth > MAX_DEPTH || state.count >= MAX_FILES) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (state.count >= MAX_FILES) return;
    const name = entry.name;
    const rel = relDir === '' ? name : `${relDir}/${name}`;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue;
      if (name.startsWith('.') && !(relDir === '' && name === '.github')) continue;
      walkProtected(join(dir, name), rel, depth + 1, hints, files, state);
    } else if (entry.isFile()) {
      if (!isProtectedFile(rel, hints)) continue;
      try {
        files[rel] = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
      } catch {
        files[rel] = 'unreadable';
      }
      state.count += 1;
    }
  }
}

function findGitDir(start: string): string | null {
  let dir = resolve(start);
  // A missing workdir must not inherit the HEAD of an unrelated ancestor repository
  // (on POSIX a relative-looking path such as "C:/repo" resolves under the process cwd).
  try {
    if (!statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  for (let depth = 0; depth < 16; depth += 1) {
    const candidate = join(dir, '.git');
    if (existsSync(candidate)) {
      try {
        const stat = statSync(candidate);
        if (stat.isDirectory()) return candidate;
        const text = readFileSync(candidate, 'utf8');
        const match = /^gitdir:\s*(.+)$/m.exec(text);
        if (match?.[1]) return resolve(dir, match[1].trim());
      } catch {
        return null;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function readGitHead(workdir: string): string | null {
  try {
    const gitDir = findGitDir(workdir);
    if (!gitDir) return null;
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return /^[0-9a-f]{7,64}$/i.test(head) ? head : null;
    const ref = head.slice(4).trim();
    const refFile = join(gitDir, ref);
    if (existsSync(refFile)) {
      const sha = readFileSync(refFile, 'utf8').trim();
      return /^[0-9a-f]{7,64}$/i.test(sha) ? sha : null;
    }
    const packed = join(gitDir, 'packed-refs');
    if (existsSync(packed)) {
      for (const line of readFileSync(packed, 'utf8').split(/\r?\n/)) {
        if (line.startsWith('#') || line.startsWith('^')) continue;
        const [sha, name] = line.split(/\s+/);
        if (name === ref && sha && /^[0-9a-f]{7,64}$/i.test(sha)) return sha;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Freeze the protected test/config files, working directory and git HEAD for one goal. */
export function captureBaseline(workdir: string, command: string, now: number = Date.now()): VerifyBaseline {
  const root = resolve(workdir);
  const hints = commandHints(root, command);
  const files: Record<string, string> = {};
  const state = { count: 0 };
  try {
    if (existsSync(root) && statSync(root).isDirectory()) {
      walkProtected(root, '', 0, hints, files, state);
    }
  } catch {
    /* keep the partial manifest; drift comparison stays fail-closed on any unreadable file entry */
  }
  return {
    capturedAt: now,
    workdir: root,
    gitHead: readGitHead(root),
    files,
  };
}

/** Compare the current working tree with a frozen baseline. */
export function diffBaseline(
  baseline: VerifyBaseline,
  workdir: string,
  command: string,
  now: number = Date.now(),
): BaselineDrift {
  const current = captureBaseline(workdir, command, now);
  const workdirChanged = comparableWorkdir(baseline.workdir) !== comparableWorkdir(current.workdir);
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const [file, hash] of Object.entries(baseline.files)) {
    const nextHash = current.files[file];
    if (nextHash === undefined) removed.push(file);
    else if (nextHash !== hash) changed.push(file);
  }
  for (const file of Object.keys(current.files)) {
    if (!Object.hasOwn(baseline.files, file)) added.push(file);
  }
  changed.sort();
  added.sort();
  removed.sort();
  return {
    workdirChanged,
    changed,
    added,
    removed,
    drift: workdirChanged || changed.length > 0 || added.length > 0 || removed.length > 0,
  };
}

export function describeBaselineDrift(baseline: VerifyBaseline, workdir: string, drift: BaselineDrift, limit = 20): string[] {
  const items: string[] = [];
  if (drift.workdirChanged) items.push(`workdir: ${baseline.workdir} -> ${resolve(workdir)}`);
  for (const file of drift.changed) items.push(`modified: ${file}`);
  for (const file of drift.added) items.push(`added: ${file}`);
  for (const file of drift.removed) items.push(`removed: ${file}`);
  return items.slice(0, limit);
}
