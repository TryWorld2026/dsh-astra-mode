import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureBaseline, describeBaselineDrift, diffBaseline } from '../../src/host/baseline.ts';

const dirs: string[] = [];

function makeProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'astra-baseline-unit-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'tests'), { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
  mkdirSync(join(dir, '.git'), { recursive: true });
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(dir, '.git', 'refs', 'heads'), { recursive: true });
  writeFileSync(join(dir, '.git', 'refs', 'heads', 'main'), '0123456789abcdef0123456789abcdef01234567\n');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node tests/a.test.js' } }));
  writeFileSync(join(dir, 'tests', 'a.test.js'), 'assert(1 === 1);\n');
  writeFileSync(join(dir, 'scripts', 'verify.js'), 'process.exit(0);\n');
  writeFileSync(join(dir, 'src', 'a.js'), 'module.exports = 1;\n');
  writeFileSync(join(dir, 'node_modules', 'pkg', 'index.test.js'), '// ignored dependency test\n');
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('verification baseline', () => {
  it('does not borrow an ancestor repository HEAD for a missing workdir', () => {
    const missing = join('.', `astra-missing-workdir-${process.pid}-${Date.now()}`);
    const baseline = captureBaseline(missing, 'npm test', 321);
    expect(baseline.gitHead).toBeNull();
    expect(baseline.files).toEqual({});
  });

  it('captures protected tests, config, command-referenced scripts and git HEAD', () => {
    const dir = makeProject();
    const baseline = captureBaseline(dir, 'node scripts/verify.js', 123);
    expect(baseline).toMatchObject({
      capturedAt: 123,
      workdir: expect.any(String),
      gitHead: '0123456789abcdef0123456789abcdef01234567',
    });
    expect(Object.keys(baseline.files).sort()).toEqual([
      'package.json',
      'scripts/verify.js',
      'tests/a.test.js',
    ]);
  });

  it('ignores ordinary source edits and detects protected file and cwd drift', () => {
    const dir = makeProject();
    const baseline = captureBaseline(dir, 'npm test', 1);

    writeFileSync(join(dir, 'src', 'a.js'), 'module.exports = 2;\n');
    const sourceOnly = diffBaseline(baseline, dir, 'npm test', 2);
    expect(sourceOnly.drift).toBe(false);

    writeFileSync(join(dir, 'tests', 'a.test.js'), '// weakened\n');
    writeFileSync(join(dir, 'tests', 'new.test.js'), '// added\n');
    const drift = diffBaseline(baseline, dir, 'npm test', 3);
    expect(drift.drift).toBe(true);
    expect(drift.changed).toEqual(['tests/a.test.js']);
    expect(drift.added).toEqual(['tests/new.test.js']);
    expect(describeBaselineDrift(baseline, dir, drift, 5)).toEqual([
      'modified: tests/a.test.js',
      'added: tests/new.test.js',
    ]);

    const otherDir = makeProject();
    const cwdDrift = diffBaseline(baseline, otherDir, 'npm test', 4);
    expect(cwdDrift.workdirChanged).toBe(true);
    expect(cwdDrift.drift).toBe(true);
  });

  it('detects removed protected files and changes to command-referenced scripts', () => {
    const dir = makeProject();
    const baseline = captureBaseline(dir, 'node scripts/verify.js', 1);
    writeFileSync(join(dir, 'scripts', 'verify.js'), 'process.exit(1);\n');
    let drift = diffBaseline(baseline, dir, 'node scripts/verify.js', 2);
    expect(drift.changed).toEqual(['scripts/verify.js']);

    rmSync(join(dir, 'tests', 'a.test.js'));
    drift = diffBaseline(baseline, dir, 'node scripts/verify.js', 3);
    expect(drift.removed).toEqual(['tests/a.test.js']);
  });
});
